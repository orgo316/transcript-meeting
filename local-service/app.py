from __future__ import annotations

import mimetypes
import shutil
import time
import uuid
from pathlib import Path
from typing import Annotated, Any

from fastapi import BackgroundTasks, FastAPI, File, Form, HTTPException, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse

from storage import (
    delete_meeting,
    ensure_recordings_dir,
    extract_audio,
    list_meetings,
    meeting_dir,
    read_json,
    read_metadata,
    reveal_path,
    safe_download_path,
    safe_media_filename,
    set_progress,
    set_status,
    source_filename,
    write_json,
    write_metadata,
)
from transcriber import transcribe_audio, write_transcripts


app = FastAPI(title="Local Meeting Recorder Service")

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=False,
    allow_methods=["*"],
    allow_headers=["*"],
)


def process_meeting(meeting_id: str) -> None:
    paths = meeting_dir(meeting_id)
    audio_path = paths / "audio.wav"
    transcript_txt_path = paths / "transcript.txt"
    transcript_json_path = paths / "transcript.json"

    try:
        set_status(meeting_id, "processing")
        set_progress(meeting_id, 2, "Preparing media", None)
        metadata = read_metadata(meeting_id)
        files = metadata.get("files") or {}
        source_path = paths / source_filename(metadata)

        set_progress(meeting_id, 8, "Extracting audio", None)
        extract_audio(source_path, audio_path)
        set_progress(meeting_id, 15, "Loading transcription model", None)

        last_progress_update = 0.0

        def report_transcription_progress(fraction: float, stage: str, eta_seconds: int | None) -> None:
            nonlocal last_progress_update
            now = time.monotonic()
            percent = 15 + int(max(0.0, min(1.0, fraction)) * 80)
            if percent < 95 and now - last_progress_update < 1.0:
                return
            last_progress_update = now
            set_progress(meeting_id, percent, stage, eta_seconds)

        result = transcribe_audio(audio_path, metadata.get("language"), report_transcription_progress)
        set_progress(meeting_id, 97, "Writing transcript files", 1)
        write_transcripts(result, transcript_txt_path, transcript_json_path)

        metadata = read_metadata(meeting_id)
        metadata["status"] = "completed"
        metadata["error"] = None
        metadata["progress"] = {
            "percent": 100,
            "stage": "Completed",
            "eta_seconds": 0,
        }
        metadata["files"] = {
            **files,
            "source": source_path.name,
            "audio": "audio.wav",
            "transcript_txt": "transcript.txt",
            "transcript_json": "transcript.json",
        }
        metadata["transcription"] = {
            "language": result.get("language"),
            "duration": result.get("duration"),
            "model": result.get("model"),
            "beam_size": result.get("beam_size"),
            "vad_filter": result.get("vad_filter"),
            "segments_count": len(result.get("segments", [])),
        }
        write_metadata(meeting_id, metadata)
    except Exception as exc:
        try:
            set_status(meeting_id, "failed", str(exc))
            set_progress(meeting_id, 0, "Failed", None)
        except FileNotFoundError:
            pass


@app.on_event("startup")
def on_startup() -> None:
    ensure_recordings_dir()


@app.get("/health")
def health() -> dict[str, bool | str]:
    return {"ok": True, "service": "local-meeting-recorder"}


@app.post("/meetings")
async def create_meeting(
    background_tasks: BackgroundTasks,
    file: Annotated[UploadFile, File()],
    language: Annotated[str | None, Form()] = "auto",
    pageTitle: Annotated[str | None, Form()] = "",
    pageUrl: Annotated[str | None, Form()] = "",
    startedAt: Annotated[str, Form()] = "",
    endedAt: Annotated[str, Form()] = "",
    sourceType: Annotated[str | None, Form()] = "recording",
) -> dict[str, str]:
    meeting_id = str(uuid.uuid4())
    paths = meeting_dir(meeting_id)
    paths.mkdir(parents=True, exist_ok=False)

    original_filename = file.filename or "meeting.webm"
    uploaded_filename = "meeting.webm" if original_filename == "meeting.webm" else safe_media_filename(original_filename)
    source_path = paths / uploaded_filename
    with source_path.open("wb") as output:
        shutil.copyfileobj(file.file, output)
    await file.close()

    size_bytes = source_path.stat().st_size if source_path.exists() else 0
    title = pageTitle or Path(original_filename).stem or "Meeting"
    metadata = {
        "id": meeting_id,
        "title": title,
        "source_url": pageUrl or "",
        "started_at": startedAt,
        "ended_at": endedAt,
        "language": language or "auto",
        "source_type": sourceType or "recording",
        "original_filename": original_filename,
        "content_type": file.content_type or mimetypes.guess_type(original_filename)[0] or "",
        "size_bytes": size_bytes,
        "status": "queued",
        "error": None,
        "progress": {
            "percent": 0,
            "stage": "Queued",
            "eta_seconds": None,
        },
        "files": {
            "source": uploaded_filename,
            "video": uploaded_filename if uploaded_filename == "meeting.webm" else "",
            "audio": "audio.wav",
            "transcript_txt": "transcript.txt",
            "transcript_json": "transcript.json",
        },
    }
    write_json(paths / "metadata.json", metadata)

    background_tasks.add_task(process_meeting, meeting_id)
    return {"id": meeting_id, "status": "queued"}


@app.get("/meetings/{meeting_id}/status")
def get_meeting_status(meeting_id: str) -> dict[str, Any]:
    try:
        metadata = read_metadata(meeting_id)
    except (FileNotFoundError, ValueError) as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc

    progress = metadata.get("progress") or {}
    status = metadata.get("status", "failed")
    if status == "completed" and not progress:
        progress = {"percent": 100, "stage": "Completed", "eta_seconds": 0}

    return {
        "id": meeting_id,
        "status": status,
        "error": metadata.get("error"),
        "progress_percent": progress.get("percent", 0),
        "progress_stage": progress.get("stage", status),
        "eta_seconds": progress.get("eta_seconds"),
    }


@app.get("/meetings/{meeting_id}")
def get_meeting(meeting_id: str) -> dict:
    try:
        metadata = read_metadata(meeting_id)
    except (FileNotFoundError, ValueError) as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc

    paths = meeting_dir(meeting_id)
    transcript_text = (paths / "transcript.txt").read_text(encoding="utf-8") if (paths / "transcript.txt").exists() else ""
    transcript_json = read_json(paths / "transcript.json", {})
    files = metadata.get("files") or {}
    current_source_filename = source_filename(metadata)

    return {
        "id": meeting_id,
        "status": metadata.get("status"),
        "metadata": metadata,
        "transcriptText": transcript_text,
        "transcriptJson": transcript_json,
        "files": {
            "source": f"/meetings/{meeting_id}/file/{current_source_filename}",
            "video": f"/meetings/{meeting_id}/file/{files.get('video') or current_source_filename}",
            "audio": f"/meetings/{meeting_id}/file/audio.wav",
            "transcript_txt": f"/meetings/{meeting_id}/file/transcript.txt",
            "transcript_json": f"/meetings/{meeting_id}/file/transcript.json",
        },
    }


@app.post("/meetings/{meeting_id}/reprocess")
def reprocess_meeting(meeting_id: str, background_tasks: BackgroundTasks) -> dict[str, str]:
    try:
        metadata = read_metadata(meeting_id)
        media_path = meeting_dir(meeting_id) / source_filename(metadata)
        if not media_path.exists():
            raise FileNotFoundError(f"{media_path.name} not found")
        metadata["status"] = "queued"
        metadata["error"] = None
        metadata["progress"] = {
            "percent": 0,
            "stage": "Queued",
            "eta_seconds": None,
        }
        write_metadata(meeting_id, metadata)
    except (FileNotFoundError, ValueError) as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc

    background_tasks.add_task(process_meeting, meeting_id)
    return {"id": meeting_id, "status": "queued"}


@app.get("/meetings")
def get_meetings() -> list[dict]:
    return list_meetings()


@app.delete("/meetings/{meeting_id}")
def remove_meeting(meeting_id: str) -> dict[str, str | bool]:
    try:
        delete_meeting(meeting_id)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except FileNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc

    return {"ok": True, "id": meeting_id}


@app.get("/meetings/{meeting_id}/file/{filename}")
def download_file(meeting_id: str, filename: str) -> FileResponse:
    try:
        path = safe_download_path(meeting_id, filename)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except FileNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc

    media_type = "application/octet-stream"
    if filename.endswith(".webm"):
        media_type = "video/webm"
    elif filename.endswith(".wav"):
        media_type = "audio/wav"
    elif filename.endswith(".txt"):
        media_type = "text/plain; charset=utf-8"
    elif filename.endswith(".json"):
        media_type = "application/json"
    else:
        media_type = mimetypes.guess_type(filename)[0] or media_type

    return FileResponse(
        path=Path(path),
        media_type=media_type,
        filename=filename,
    )


@app.post("/meetings/{meeting_id}/open-folder")
def open_meeting_folder(meeting_id: str) -> dict[str, str | bool]:
    try:
        path = meeting_dir(meeting_id)
        if not path.exists() or not path.is_dir():
            raise FileNotFoundError(f"Meeting {meeting_id} not found")
        reveal_path(path)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except FileNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except RuntimeError as exc:
        raise HTTPException(status_code=500, detail=str(exc)) from exc

    return {"ok": True, "path": str(path)}


@app.post("/meetings/{meeting_id}/file/{filename}/reveal")
def reveal_meeting_file(meeting_id: str, filename: str) -> dict[str, str | bool]:
    try:
        path = safe_download_path(meeting_id, filename)
        reveal_path(path)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except FileNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except RuntimeError as exc:
        raise HTTPException(status_code=500, detail=str(exc)) from exc

    return {"ok": True, "path": str(path)}
