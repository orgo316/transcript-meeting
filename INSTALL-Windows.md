# Local Meeting Recorder - Windows Install

## What This Installs

- Python 3.11 with `winget`, if Python is missing
- `ffmpeg` with `winget`, if ffmpeg is missing
- Python virtual environment in `local-service\.venv`
- Python dependencies from `local-service\requirements.txt`
- Chrome Native Messaging host in the current user's Chrome registry key

Recordings stay in:

```text
local-service\recordings\
```

## One-Click Installer

1. Open this project folder in File Explorer.
2. Double-click:

```text
Install Windows.cmd
```

3. Wait for `Done.`

If Windows SmartScreen blocks the file:

1. Click `More info`.
2. Click `Run anyway`.

If Python was installed during this run and the installer asks you to run it again:

1. Close the installer window.
2. Double-click `Install Windows.cmd` again.

If ffmpeg was installed during this run:

1. Close all Chrome windows after the installer finishes.
2. Open Chrome again before using the extension.

## Install The Chrome Extension

1. Open Chrome.
2. Go to:

```text
chrome://extensions
```

3. Enable `Developer mode`.
4. Click `Load unpacked`.
5. Select this folder:

```text
extension
```

6. Confirm the extension ID is:

```text
llbehcakbkkmpnhkfaiepmggihmmlhgc
```

## Use

1. Click the extension icon.
2. The local service starts automatically.
3. Use `Start` / `Stop` to record.
4. Use `Media file` to transcribe an existing audio/video file.
5. Open `Recordings` to view, delete, or re-transcribe items.

## Service Restart

The `Meeting Recordings` page has a `Restart service` button.

Chrome also checks service health in the background while Chrome is open. If the local service has been running for 6 hours and nothing is recording or transcribing, the extension restarts it automatically.

## Updates

If this installation was shipped with `update-config.json`, open `Meeting Recordings` and use:

```text
Check update
Install update
```

After installing an update that changes extension files:

1. Open `chrome://extensions`.
2. Click `Reload` on `Meeting Recorder Local MVP`.
3. Refresh the `Meeting Recordings` page.

## After Updating Files

If code changes were copied into this folder:

1. Open `chrome://extensions`.
2. Click `Reload` on `Meeting Recorder Local MVP`.
3. Refresh the `Meeting Recordings` page.
