# Local Meeting Recorder MVP

This project is a local-only MVP for recording online meetings with a Chrome Extension and transcribing them with a local Python service.

It records the current meeting tab video, tab audio, and the user's microphone, saves the original recording as `meeting.webm`, sends it to `http://localhost:8765`, extracts audio with ffmpeg, transcribes audio with local `faster-whisper`, and writes transcript files to disk.

No cloud upload, OpenAI API, authentication, payments, realtime transcription, synchronization, database, or speaker diarization is included.

## Project Structure

```text
extension/
  manifest.json
  popup.html
  popup.js
  offscreen.html
  offscreen.js
  transcript.html
  transcript.js
  styles.css

local-service/
  app.py
  transcriber.py
  storage.py
  requirements.txt
  README.md
  recordings/
native-host/
  native_host.py
  native_host_windows.cmd
  install_native_host.py

INSTALL-macOS.md
INSTALL-Windows.md
OTA-UPDATES.md
Install macOS.command
Install Windows.cmd
```

## Requirements

- Chrome
- macOS: Python 3.11+ and Homebrew if ffmpeg is not already installed
- Windows: `winget` is recommended so the installer can install Python and ffmpeg

## Run Local Service

Use the installer and instructions for your operating system:

```text
INSTALL-macOS.md
INSTALL-Windows.md
```

One-click installers:

```text
Install macOS.command
Install Windows.cmd
```

After installing, reload the unpacked extension in `chrome://extensions`. Opening the extension popup or the recordings page will start `http://localhost:8765` automatically when it is not already running.

The extension also runs a lightweight health check in the background while Chrome is open. If the local service has been running for 6 hours and no recording/transcription is active, it restarts the service automatically. You can also restart it manually from the `Meeting Recordings` page with `Restart service`.

Manual service start is still available:

```bash
cd local-service
python -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt
uvicorn app:app --host 127.0.0.1 --port 8765
```

The service runs at:

```text
http://localhost:8765
```

The first transcription can take longer because `faster-whisper` may need to download or initialize the Whisper model. The default model is `medium`.

For better quality, especially for noisy meetings, use:

```bash
WHISPER_MODEL_SIZE=large-v3 uvicorn app:app --host 127.0.0.1 --port 8765
```

If your machine is too slow, use:

```bash
WHISPER_MODEL_SIZE=small uvicorn app:app --host 127.0.0.1 --port 8765
```

Optional transcription settings:

```bash
WHISPER_MODEL_SIZE=large-v3 WHISPER_BEAM_SIZE=5 WHISPER_VAD_FILTER=false uvicorn app:app --host 127.0.0.1 --port 8765
```

## Install Chrome Extension

1. Open `chrome://extensions`.
2. Enable `Developer mode`.
3. Click `Load unpacked`.
4. Select the `extension` folder.
5. After code or permission changes, click `Reload` on the extension card.

## Updates

Installed local copies can check and install updates from the `Meeting Recordings` page when `update-config.json` points to a hosted update manifest. See `OTA-UPDATES.md`.

## Use

1. Install the native launcher once, or start the local service manually.
2. Open a meeting tab such as Google Meet, Zoom Web, or Teams Web.
3. Click the extension icon.
4. Select language: `auto`, `en`, `ru`, `de`, `ar`, `es`, or `fr`.
5. Click `Start`.
6. Grant tab and microphone permissions when Chrome asks.
7. Click `Stop`.
8. Wait until processing is completed.
9. The extension opens the transcript page.

You can also open the recordings library from the popup with `Recordings`. It shows recorded meetings and imported media as tiles or a list. Opening an item shows the media player, transcript text, JSON, download buttons, and local file-manager actions.

## Import Media

Use the `Media file` picker in the popup or the recordings library to upload an audio or video file for transcription. The service accepts formats supported by your local ffmpeg installation, including common files such as `.mp3`, `.m4a`, `.wav`, `.mp4`, `.mov`, `.mkv`, and `.webm`.

## Output Files

For every meeting, files are saved under:

```text
local-service/recordings/{meeting_id}/
```

Expected files:

- `meeting.webm` for extension recordings, or the uploaded source media file
- `audio.wav`
- `transcript.txt`
- `transcript.json`
- `metadata.json`

## API

- `POST /meetings`
- `GET /health`
- `GET /meetings/{id}/status`
- `GET /meetings/{id}`
- `GET /meetings`
- `DELETE /meetings/{id}`
- `POST /meetings/{id}/reprocess`
- `GET /meetings/{id}/file/{filename}`
- `POST /meetings/{id}/open-folder`
- `POST /meetings/{id}/file/{filename}/reveal`

Downloads are limited to the source media and generated files listed in each meeting's `metadata.json`.

## MVP Limitations

- No realtime transcription.
- No speaker diarization.
- No translation.
- No cloud sync.
- No authentication.
- Long meetings can take a long time to process.
- Transcription quality depends on microphone quality, meeting audio quality, and the Whisper model size.
- Larger Whisper models such as `medium` and `large-v3` are slower and need more disk/RAM, but they are much better than `base`.
- The extension is intentionally simple and uses polling instead of WebSocket.

## Common Errors

- `Local service is not running. Start the local Python service on http://localhost:8765`: start the FastAPI service before stopping/uploading a recording.
- `microphone permission denied`: allow microphone access in Chrome.
- If Chrome never asks for microphone access, check `System Settings -> Privacy & Security -> Microphone -> Chrome` on macOS, then reload or reinstall the unpacked extension.
- `tab capture failed`: make sure the active tab can be captured and start recording from the extension popup.
- `ffmpeg is not installed or not available in PATH`: install ffmpeg and ensure the shell running uvicorn can find it.
- `whisper transcription failed`: check the service terminal for the detailed faster-whisper error.
