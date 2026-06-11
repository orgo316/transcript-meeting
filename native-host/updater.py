from __future__ import annotations

import hashlib
import json
import os
import shutil
import tempfile
import time
import urllib.request
import zipfile
from pathlib import Path
from typing import Any


PROJECT_DIR = Path(__file__).resolve().parents[1]
VERSION_PATH = PROJECT_DIR / "VERSION"
UPDATE_CONFIG_PATH = PROJECT_DIR / "update-config.json"
UPDATE_CONFIG_EXAMPLE_PATH = PROJECT_DIR / "update-config.example.json"
BACKUPS_DIR = PROJECT_DIR / "backups"
PRESERVED_RELATIVE_PATHS = {
    ".git",
    ".DS_Store",
    "backups",
    "local-service/.venv",
    "local-service/recordings",
    "local-service/service.log",
    "local-service/.service.pid",
    "native-host/generated",
    "update-config.json",
}
REQUIRED_PACKAGE_PATHS = {
    "VERSION",
    "extension/manifest.json",
    "local-service/app.py",
    "native-host/native_host.py",
}


def read_version(path: Path = VERSION_PATH) -> str:
    if not path.exists():
        return "0.0.0"
    return path.read_text(encoding="utf-8").strip() or "0.0.0"


def version_tuple(version: str) -> tuple[int, ...]:
    pieces: list[int] = []
    for piece in version.split("."):
        digits = "".join(char for char in piece if char.isdigit())
        pieces.append(int(digits or "0"))
    return tuple(pieces)


def load_update_config() -> dict[str, Any]:
    manifest_url = os.getenv("MEETING_RECORDER_UPDATE_MANIFEST_URL", "").strip()
    if UPDATE_CONFIG_PATH.exists():
        data = json.loads(UPDATE_CONFIG_PATH.read_text(encoding="utf-8"))
    elif UPDATE_CONFIG_EXAMPLE_PATH.exists():
        data = json.loads(UPDATE_CONFIG_EXAMPLE_PATH.read_text(encoding="utf-8"))
    else:
        data = {}

    if manifest_url:
        data["manifest_url"] = manifest_url
    return data


def fetch_json(url: str) -> dict[str, Any]:
    request = urllib.request.Request(url, headers={"User-Agent": "LocalMeetingRecorderUpdater/1.0"})
    with urllib.request.urlopen(request, timeout=20) as response:
        return json.loads(response.read().decode("utf-8"))


def check_for_update() -> dict[str, Any]:
    config = load_update_config()
    manifest_url = str(config.get("manifest_url") or "").strip()
    current_version = read_version()

    if not manifest_url or manifest_url.startswith("https://example.com/"):
        return {
            "ok": True,
            "configured": False,
            "current_version": current_version,
            "update_available": False,
            "error": "Update manifest URL is not configured. Copy update-config.example.json to update-config.json and set manifest_url.",
        }

    manifest = fetch_json(manifest_url)
    latest_version = str(manifest.get("version") or "0.0.0")
    update_available = version_tuple(latest_version) > version_tuple(current_version)

    return {
        "ok": True,
        "configured": True,
        "current_version": current_version,
        "latest_version": latest_version,
        "update_available": update_available,
        "notes": manifest.get("notes", ""),
        "manifest": manifest if update_available else None,
    }


def download_file(url: str, destination: Path) -> None:
    request = urllib.request.Request(url, headers={"User-Agent": "LocalMeetingRecorderUpdater/1.0"})
    with urllib.request.urlopen(request, timeout=120) as response:
        with destination.open("wb") as output:
            shutil.copyfileobj(response, output)


def sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as file:
        for chunk in iter(lambda: file.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def package_root(extract_dir: Path) -> Path:
    if (extract_dir / "extension" / "manifest.json").exists():
        return extract_dir

    children = [child for child in extract_dir.iterdir() if child.is_dir()]
    if len(children) == 1 and (children[0] / "extension" / "manifest.json").exists():
        return children[0]

    raise RuntimeError("Update package does not contain extension/manifest.json")


def is_preserved(relative_path: Path) -> bool:
    as_posix = relative_path.as_posix()
    return any(as_posix == preserved or as_posix.startswith(f"{preserved}/") for preserved in PRESERVED_RELATIVE_PATHS)


def validate_package(root: Path) -> None:
    missing = [path for path in REQUIRED_PACKAGE_PATHS if not (root / path).exists()]
    if missing:
        raise RuntimeError(f"Update package is missing required files: {', '.join(missing)}")


def backup_current_tree() -> Path:
    BACKUPS_DIR.mkdir(parents=True, exist_ok=True)
    target = BACKUPS_DIR / time.strftime("update-%Y%m%d-%H%M%S")

    def ignore(directory: str, names: list[str]) -> set[str]:
        current = Path(directory).resolve()
        ignored: set[str] = set()
        for name in names:
            relative = (current / name).resolve().relative_to(PROJECT_DIR.resolve())
            if is_preserved(relative):
                ignored.add(name)
        return ignored

    shutil.copytree(PROJECT_DIR, target, ignore=ignore)
    return target


def copy_update_tree(source: Path) -> None:
    for item in source.rglob("*"):
        relative = item.relative_to(source)
        if is_preserved(relative):
            continue

        destination = PROJECT_DIR / relative
        if item.is_dir():
            destination.mkdir(parents=True, exist_ok=True)
            continue

        destination.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(item, destination)


def install_update(manifest: dict[str, Any] | None = None) -> dict[str, Any]:
    if manifest is None:
        check = check_for_update()
        if not check.get("ok"):
            return check
        if not check.get("update_available"):
            return {
                **check,
                "status": "up-to-date",
            }
        manifest = check.get("manifest") or {}

    package_url = str(manifest.get("package_url") or "").strip()
    expected_sha256 = str(manifest.get("sha256") or "").strip().lower()
    latest_version = str(manifest.get("version") or "").strip()

    if not package_url:
        raise RuntimeError("Update manifest does not include package_url")
    if not expected_sha256:
        raise RuntimeError("Update manifest does not include sha256")

    with tempfile.TemporaryDirectory(prefix="meeting-recorder-update-") as tmp:
        tmp_dir = Path(tmp)
        archive_path = tmp_dir / "update.zip"
        extract_dir = tmp_dir / "extract"

        download_file(package_url, archive_path)
        actual_sha256 = sha256_file(archive_path)
        if actual_sha256.lower() != expected_sha256:
            raise RuntimeError("Update package checksum mismatch")

        extract_dir.mkdir(parents=True, exist_ok=True)
        with zipfile.ZipFile(archive_path) as archive:
            archive.extractall(extract_dir)

        root = package_root(extract_dir)
        validate_package(root)
        backup_path = backup_current_tree()
        copy_update_tree(root)

    return {
        "ok": True,
        "status": "updated",
        "version": latest_version,
        "backup": str(backup_path),
        "needs_extension_reload": True,
    }

