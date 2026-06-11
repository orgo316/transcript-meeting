#!/usr/bin/env python3
from __future__ import annotations

import json
import os
import signal
import socket
import struct
import subprocess
import sys
import time
from pathlib import Path
from typing import Any

from updater import check_for_update, install_update


HOST = "127.0.0.1"
PORT = int(os.getenv("MEETING_RECORDER_PORT", "8765"))
PROJECT_DIR = Path(__file__).resolve().parents[1]
SERVICE_DIR = PROJECT_DIR / "local-service"
VENV_PYTHON = (
    SERVICE_DIR / ".venv" / "Scripts" / "python.exe"
    if sys.platform.startswith("win")
    else SERVICE_DIR / ".venv" / "bin" / "python"
)
PID_PATH = SERVICE_DIR / ".service.pid"
LOG_PATH = SERVICE_DIR / "service.log"
REQUIREMENTS_PATH = SERVICE_DIR / "requirements.txt"


def read_message() -> dict[str, Any]:
    raw_length = sys.stdin.buffer.read(4)
    if len(raw_length) == 0:
        return {}
    if len(raw_length) != 4:
        raise RuntimeError("Invalid native message header")

    message_length = struct.unpack("<I", raw_length)[0]
    message = sys.stdin.buffer.read(message_length)
    if len(message) != message_length:
        raise RuntimeError("Invalid native message body")
    return json.loads(message.decode("utf-8"))


def write_message(message: dict[str, Any]) -> None:
    encoded = json.dumps(message, ensure_ascii=False).encode("utf-8")
    sys.stdout.buffer.write(struct.pack("<I", len(encoded)))
    sys.stdout.buffer.write(encoded)
    sys.stdout.buffer.flush()


def is_service_running() -> bool:
    try:
        with socket.create_connection((HOST, PORT), timeout=0.35):
            return True
    except OSError:
        return False


def read_pid() -> int | None:
    if not PID_PATH.exists():
        return None
    try:
        return int(PID_PATH.read_text(encoding="utf-8").strip())
    except (OSError, ValueError):
        return None


def wait_until_stopped(timeout: float = 10.0) -> bool:
    deadline = time.time() + timeout
    while time.time() < deadline:
        if not is_service_running():
            return True
        time.sleep(0.25)
    return not is_service_running()


def tail_log() -> str:
    if not LOG_PATH.exists():
        return ""
    try:
        return "\n".join(LOG_PATH.read_text(encoding="utf-8", errors="replace").splitlines()[-20:])
    except OSError:
        return ""


def start_service() -> dict[str, Any]:
    if is_service_running():
        return {
            "ok": True,
            "status": "already-running",
            "serviceUrl": f"http://localhost:{PORT}",
        }

    if not VENV_PYTHON.exists():
        return {
            "ok": False,
            "status": "setup-required",
            "error": "Native launcher is installed, but local-service/.venv is missing. Run the installer once.",
        }

    SERVICE_DIR.mkdir(parents=True, exist_ok=True)
    log_file = LOG_PATH.open("a", encoding="utf-8", buffering=1)
    log_file.write(f"\n[{time.strftime('%Y-%m-%d %H:%M:%S')}] launching service\n")

    command = [
        str(VENV_PYTHON),
        "-m",
        "uvicorn",
        "app:app",
        "--host",
        HOST,
        "--port",
        str(PORT),
    ]
    env = os.environ.copy()
    env["PYTHONUNBUFFERED"] = "1"

    try:
        process = subprocess.Popen(
            command,
            cwd=SERVICE_DIR,
            stdin=subprocess.DEVNULL,
            stdout=log_file,
            stderr=subprocess.STDOUT,
            start_new_session=not sys.platform.startswith("win"),
            env=env,
        )
    except Exception as exc:
        return {"ok": False, "status": "failed", "error": str(exc)}

    deadline = time.time() + 12
    while time.time() < deadline:
        if is_service_running():
            PID_PATH.write_text(str(process.pid), encoding="utf-8")
            return {
                "ok": True,
                "status": "started",
                "pid": process.pid,
                "serviceUrl": f"http://localhost:{PORT}",
            }
        if process.poll() is not None:
            return {
                "ok": False,
                "status": "failed",
                "error": tail_log() or "Local service exited before it was ready.",
            }
        time.sleep(0.25)

    return {
        "ok": False,
        "status": "timeout",
        "error": tail_log() or "Local service did not become ready in time.",
    }


def stop_service() -> dict[str, Any]:
    pid = read_pid()
    if not is_service_running():
        PID_PATH.unlink(missing_ok=True)
        return {"ok": True, "status": "not-running"}

    if pid is None:
        return {
            "ok": False,
            "status": "pid-missing",
            "error": "Local service is running, but the launcher PID file is missing. Stop the service manually once.",
        }

    try:
        if sys.platform.startswith("win"):
            subprocess.run(
                ["taskkill", "/PID", str(pid), "/T"],
                stdout=subprocess.PIPE,
                stderr=subprocess.PIPE,
                text=True,
                check=False,
            )
            if not wait_until_stopped(8.0):
                subprocess.run(
                    ["taskkill", "/PID", str(pid), "/T", "/F"],
                    stdout=subprocess.PIPE,
                    stderr=subprocess.PIPE,
                    text=True,
                    check=False,
                )
        else:
            os.kill(pid, signal.SIGTERM)
            if not wait_until_stopped(8.0):
                os.kill(pid, signal.SIGKILL)
    except ProcessLookupError:
        pass
    except Exception as exc:
        return {"ok": False, "status": "failed", "error": str(exc)}

    if not wait_until_stopped(4.0):
        return {"ok": False, "status": "failed", "error": "Local service did not stop in time."}

    PID_PATH.unlink(missing_ok=True)
    return {"ok": True, "status": "stopped"}


def restart_service() -> dict[str, Any]:
    stopped = stop_service()
    if not stopped.get("ok"):
        return stopped
    started = start_service()
    started["restart"] = stopped.get("status")
    return started


def refresh_dependencies() -> None:
    if not VENV_PYTHON.exists() or not REQUIREMENTS_PATH.exists():
        return
    subprocess.run(
        [str(VENV_PYTHON), "-m", "pip", "install", "-r", str(REQUIREMENTS_PATH)],
        cwd=SERVICE_DIR,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
        check=False,
    )


def refresh_native_manifest() -> None:
    installer = PROJECT_DIR / "native-host" / "install_native_host.py"
    if not installer.exists():
        return
    subprocess.run(
        [sys.executable, str(installer), "--skip-deps"],
        cwd=PROJECT_DIR,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
        check=False,
    )


def check_update() -> dict[str, Any]:
    return check_for_update()


def install_available_update() -> dict[str, Any]:
    stopped = stop_service()
    if not stopped.get("ok"):
        return stopped

    result = install_update()
    if not result.get("ok"):
        return result

    refresh_dependencies()
    refresh_native_manifest()
    started = start_service()
    result["service_restart"] = started
    return result


def status() -> dict[str, Any]:
    return {
        "ok": True,
        "running": is_service_running(),
        "serviceUrl": f"http://localhost:{PORT}",
    }


def handle(message: dict[str, Any]) -> dict[str, Any]:
    message_type = message.get("type")
    if message_type == "start_service":
        return start_service()
    if message_type == "stop_service":
        return stop_service()
    if message_type == "restart_service":
        return restart_service()
    if message_type == "check_update":
        return check_update()
    if message_type == "install_update":
        return install_available_update()
    if message_type == "status":
        return status()
    return {"ok": False, "status": "unknown-command", "error": f"Unknown command: {message_type}"}


def main() -> None:
    try:
        write_message(handle(read_message()))
    except Exception as exc:
        write_message({"ok": False, "status": "failed", "error": str(exc)})


if __name__ == "__main__":
    main()
