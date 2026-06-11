# Local Python Service

FastAPI service for local meeting recordings and imported media. It receives a source audio/video file, extracts `audio.wav` with ffmpeg, transcribes with `faster-whisper`, and saves all files under `recordings/{meeting_id}/`.

## Run

```bash
python -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt
uvicorn app:app --host 127.0.0.1 --port 8765
```

## API

- `GET /health`
- `POST /meetings` with `file`, `language`, and optional metadata form fields
- `GET /meetings`
- `GET /meetings/{id}`
- `GET /meetings/{id}/status`
- `POST /meetings/{id}/reprocess`
