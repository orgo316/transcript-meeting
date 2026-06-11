#!/usr/bin/env python3
from __future__ import annotations

import argparse
import json
import stat
import subprocess
import sys
from pathlib import Path
from typing import Literal


HOST_NAME = "com.local_meeting_recorder.launcher"
EXTENSION_ID = "llbehcakbkkmpnhkfaiepmggihmmlhgc"
PROJECT_DIR = Path(__file__).resolve().parents[1]
HOST_SCRIPT = PROJECT_DIR / "native-host" / "native_host.py"
WINDOWS_HOST_SCRIPT = PROJECT_DIR / "native-host" / "native_host_windows.cmd"
SERVICE_DIR = PROJECT_DIR / "local-service"
REQUIREMENTS = SERVICE_DIR / "requirements.txt"
VENV_PYTHON = (
    SERVICE_DIR / ".venv" / "Scripts" / "python.exe"
    if sys.platform.startswith("win")
    else SERVICE_DIR / ".venv" / "bin" / "python"
)


def platform_name() -> Literal["macos", "windows"]:
    if sys.platform == "darwin":
        return "macos"
    if sys.platform.startswith("win"):
        return "windows"
    raise RuntimeError("Only macOS and Windows are supported by this installer.")


def chrome_native_hosts_dir() -> Path:
    return Path.home() / "Library" / "Application Support" / "Google" / "Chrome" / "NativeMessagingHosts"


def make_executable(path: Path) -> None:
    mode = path.stat().st_mode
    path.chmod(mode | stat.S_IXUSR | stat.S_IXGRP | stat.S_IXOTH)


def native_manifest() -> dict[str, object]:
    host_path = WINDOWS_HOST_SCRIPT if platform_name() == "windows" else HOST_SCRIPT
    return {
        "name": HOST_NAME,
        "description": "Local Meeting Recorder service launcher",
        "path": str(host_path),
        "type": "stdio",
        "allowed_origins": [f"chrome-extension://{EXTENSION_ID}/"],
    }


def install_macos_manifest() -> Path:
    target_dir = chrome_native_hosts_dir()
    target_dir.mkdir(parents=True, exist_ok=True)
    target_path = target_dir / f"{HOST_NAME}.json"
    target_path.write_text(json.dumps(native_manifest(), indent=2), encoding="utf-8")
    return target_path


def install_windows_manifest() -> Path:
    import winreg

    target_dir = PROJECT_DIR / "native-host" / "generated"
    target_dir.mkdir(parents=True, exist_ok=True)
    target_path = target_dir / f"{HOST_NAME}.json"
    target_path.write_text(json.dumps(native_manifest(), indent=2), encoding="utf-8")

    key_path = rf"Software\Google\Chrome\NativeMessagingHosts\{HOST_NAME}"
    with winreg.CreateKey(winreg.HKEY_CURRENT_USER, key_path) as key:
        winreg.SetValueEx(key, None, 0, winreg.REG_SZ, str(target_path))

    return target_path


def install_manifest() -> Path:
    current_platform = platform_name()
    if current_platform == "macos":
        return install_macos_manifest()
    return install_windows_manifest()


def install_dependencies() -> None:
    if not VENV_PYTHON.exists():
        subprocess.check_call([sys.executable, "-m", "venv", str(SERVICE_DIR / ".venv")])
    subprocess.check_call([str(VENV_PYTHON), "-m", "pip", "install", "--upgrade", "pip"])
    subprocess.check_call([str(VENV_PYTHON), "-m", "pip", "install", "-r", str(REQUIREMENTS)])


def main() -> None:
    parser = argparse.ArgumentParser(description="Install the Local Meeting Recorder native launcher.")
    parser.add_argument(
        "--skip-deps",
        action="store_true",
        help="Only register the native host; do not create local-service/.venv.",
    )
    args = parser.parse_args()

    if not HOST_SCRIPT.exists():
        raise RuntimeError(f"Native host script not found: {HOST_SCRIPT}")
    if platform_name() == "windows" and not WINDOWS_HOST_SCRIPT.exists():
        raise RuntimeError(f"Windows native host script not found: {WINDOWS_HOST_SCRIPT}")
    if not REQUIREMENTS.exists():
        raise RuntimeError(f"Requirements file not found: {REQUIREMENTS}")

    if platform_name() == "macos":
        make_executable(HOST_SCRIPT)
    manifest_path = install_manifest()
    if not args.skip_deps:
        install_dependencies()

    print("Native launcher installed.")
    print(f"Platform: {platform_name()}")
    print(f"Host manifest: {manifest_path}")
    print(f"Allowed extension id: {EXTENSION_ID}")
    print("Reload the unpacked extension in chrome://extensions after installing.")


if __name__ == "__main__":
    main()
