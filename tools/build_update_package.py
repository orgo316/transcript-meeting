#!/usr/bin/env python3
from __future__ import annotations

import argparse
import hashlib
import json
import shutil
import zipfile
from pathlib import Path


PROJECT_DIR = Path(__file__).resolve().parents[1]
VERSION = (PROJECT_DIR / "VERSION").read_text(encoding="utf-8").strip()
DIST_DIR = PROJECT_DIR / "dist"
EXCLUDED = {
    ".git",
    ".DS_Store",
    "backups",
    "dist",
    "local-service/.venv",
    "local-service/__pycache__",
    "local-service/recordings",
    "local-service/service.log",
    "local-service/.service.pid",
    "native-host/__pycache__",
    "native-host/generated",
    "update-config.json",
}


def is_excluded(relative: Path) -> bool:
    as_posix = relative.as_posix()
    return any(as_posix == excluded or as_posix.startswith(f"{excluded}/") for excluded in EXCLUDED)


def sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as file:
        for chunk in iter(lambda: file.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def build_package(package_url: str, notes: str) -> None:
    DIST_DIR.mkdir(parents=True, exist_ok=True)
    archive_path = DIST_DIR / f"local-meeting-recorder-{VERSION}.zip"
    manifest_path = DIST_DIR / "update-manifest.json"

    if archive_path.exists():
        archive_path.unlink()

    with zipfile.ZipFile(archive_path, "w", compression=zipfile.ZIP_DEFLATED) as archive:
        for path in PROJECT_DIR.rglob("*"):
            relative = path.relative_to(PROJECT_DIR)
            if is_excluded(relative) or path.is_dir():
                continue
            archive.write(path, Path(f"local-meeting-recorder-{VERSION}") / relative)

    checksum = sha256_file(archive_path)
    manifest = {
        "version": VERSION,
        "channel": "stable",
        "package_url": package_url,
        "sha256": checksum,
        "notes": notes,
    }
    manifest_path.write_text(json.dumps(manifest, indent=2, ensure_ascii=False), encoding="utf-8")

    print(f"Package: {archive_path}")
    print(f"Manifest: {manifest_path}")
    print(f"sha256: {checksum}")


def main() -> None:
    parser = argparse.ArgumentParser(description="Build Local Meeting Recorder OTA update package.")
    parser.add_argument("--package-url", required=True, help="Public URL where the generated zip will be hosted.")
    parser.add_argument("--notes", default="", help="Release notes for update-manifest.json.")
    args = parser.parse_args()

    build_package(args.package_url, args.notes)


if __name__ == "__main__":
    main()
