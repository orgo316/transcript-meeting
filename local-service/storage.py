from __future__ import annotations

import json
import re
import shutil
import subprocess
import sys
import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import Any


BASE_DIR = Path(__file__).resolve().parent
RECORDINGS_DIR = BASE_DIR / "recordings"
ALLOWED_DOWNLOADS = {
    "meeting.webm",
    "audio.wav",
    "transcript.txt",
    "transcript.json",
    "metadata.json",
}
FILENAME_SAFE_CHARS = re.compile(r"[^A-Za-z0-9._-]+")


def utc_now() -> str:
    return datetime.now(timezone.utc).isoformat()


def ensure_recordings_dir() -> None:
    RECORDINGS_DIR.mkdir(parents=True, exist_ok=True)


def meeting_dir(meeting_id: str) -> Path:
    uuid.UUID(meeting_id)
    return RECORDINGS_DIR / meeting_id


def metadata_path(meeting_id: str) -> Path:
    return meeting_dir(meeting_id) / "metadata.json"


def read_json(path: Path, default: Any = None) -> Any:
    if not path.exists():
        return default
    with path.open("r", encoding="utf-8") as file:
        return json.load(file)


def write_json(path: Path, data: Any) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("w", encoding="utf-8") as file:
        json.dump(data, file, ensure_ascii=False, indent=2)


def read_metadata(meeting_id: str) -> dict[str, Any]:
    data = read_json(metadata_path(meeting_id), {})
    if not data:
        raise FileNotFoundError(f"Meeting {meeting_id} not found")
    return data


def write_metadata(meeting_id: str, metadata: dict[str, Any]) -> None:
    metadata["updated_at"] = utc_now()
    write_json(metadata_path(meeting_id), metadata)


def set_status(meeting_id: str, status: str, error: str | None = None) -> None:
    metadata = read_metadata(meeting_id)
    metadata["status"] = status
    metadata["error"] = error
    write_metadata(meeting_id, metadata)


def set_progress(
    meeting_id: str,
    percent: int,
    stage: str,
    eta_seconds: int | None = None,
) -> None:
    metadata = read_metadata(meeting_id)
    metadata["progress"] = {
        "percent": max(0, min(100, int(percent))),
        "stage": stage,
        "eta_seconds": eta_seconds if eta_seconds is None else max(0, int(eta_seconds)),
    }
    write_metadata(meeting_id, metadata)


def list_meetings() -> list[dict[str, Any]]:
    ensure_recordings_dir()
    meetings: list[dict[str, Any]] = []
    for path in sorted(RECORDINGS_DIR.iterdir(), reverse=True):
        if not path.is_dir():
            continue
        metadata = read_json(path / "metadata.json")
        if metadata:
            meetings.append(metadata)
    return meetings


def delete_meeting(meeting_id: str) -> None:
    path = meeting_dir(meeting_id)
    resolved = path.resolve()
    root = RECORDINGS_DIR.resolve()

    if root not in resolved.parents:
        raise ValueError("Invalid meeting path")
    if not resolved.exists() or not resolved.is_dir():
        raise FileNotFoundError(f"Meeting {meeting_id} not found")

    shutil.rmtree(resolved)


def safe_media_filename(filename: str | None, fallback: str = "source.media") -> str:
    raw_name = Path(filename or fallback).name.strip()
    if not raw_name:
        raw_name = fallback

    stem = Path(raw_name).stem or "source"
    suffix = Path(raw_name).suffix.lower()
    safe_stem = FILENAME_SAFE_CHARS.sub("-", stem).strip(".-_") or "source"
    safe_suffix = FILENAME_SAFE_CHARS.sub("", suffix)
    return f"{safe_stem[:80]}{safe_suffix[:16]}" or fallback


def source_filename(metadata: dict[str, Any]) -> str:
    files = metadata.get("files") or {}
    return files.get("source") or files.get("video") or "meeting.webm"


def allowed_downloads_for_metadata(metadata: dict[str, Any]) -> set[str]:
    files = metadata.get("files") or {}
    dynamic_files = {value for value in files.values() if isinstance(value, str) and value}
    return ALLOWED_DOWNLOADS | dynamic_files


def safe_download_path(meeting_id: str, filename: str) -> Path:
    metadata = read_metadata(meeting_id)
    if filename not in allowed_downloads_for_metadata(metadata):
        raise ValueError("File is not available for download")

    path = meeting_dir(meeting_id) / filename
    resolved = path.resolve()
    root = meeting_dir(meeting_id).resolve()

    if root not in resolved.parents and resolved != root:
        raise ValueError("Invalid file path")
    if not resolved.exists() or not resolved.is_file():
        raise FileNotFoundError(f"{filename} not found")
    return resolved


def reveal_path(path: Path) -> None:
    resolved = path.resolve()

    if not resolved.exists():
        raise FileNotFoundError(f"{resolved.name} not found")

    if sys.platform == "darwin":
        command = ["open", str(resolved)] if resolved.is_dir() else ["open", "-R", str(resolved)]
    elif sys.platform.startswith("win"):
        command = ["explorer", str(resolved)] if resolved.is_dir() else ["explorer", "/select,", str(resolved)]
    else:
        command = ["xdg-open", str(resolved if resolved.is_dir() else resolved.parent)]

    result = subprocess.run(
        command,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
        check=False,
    )
    if result.returncode != 0:
        raise RuntimeError(result.stderr.strip() or "Could not open file manager")


def extract_audio(media_path: Path, audio_path: Path) -> None:
    if shutil.which("ffmpeg") is None:
        raise RuntimeError("ffmpeg is not installed or not available in PATH")

    if not media_path.exists():
        raise FileNotFoundError(f"{media_path.name} not found")

    if shutil.which("ffprobe") is not None:
        probe_command = [
            "ffprobe",
            "-v",
            "error",
            "-select_streams",
            "a:0",
            "-show_entries",
            "stream=codec_type",
            "-of",
            "csv=p=0",
            str(media_path),
        ]
        probe = subprocess.run(
            probe_command,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
            check=False,
        )
        if probe.returncode != 0:
            raise RuntimeError(probe.stderr.strip() or "ffprobe could not inspect media streams")
        if not probe.stdout.strip():
            raise RuntimeError("No audio stream found in this media file. Choose a file with sound.")

    command = [
        "ffmpeg",
        "-hide_banner",
        "-loglevel",
        "error",
        "-nostdin",
        "-y",
        "-i",
        str(media_path),
        "-map",
        "0:a:0",
        "-vn",
        "-ac",
        "1",
        "-ar",
        "16000",
        str(audio_path),
    ]

    result = subprocess.run(
        command,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
        check=False,
    )

    if result.returncode != 0:
        raise RuntimeError(result.stderr.strip() or "ffmpeg audio extraction failed")
