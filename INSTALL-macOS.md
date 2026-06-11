# Local Meeting Recorder - macOS Install

## What This Installs

- Python with Homebrew, if Python is missing and Homebrew is installed
- Python virtual environment in `local-service/.venv`
- Python dependencies from `local-service/requirements.txt`
- `ffmpeg`, if Homebrew is installed
- Chrome Native Messaging host for one-click service launch from the extension

Recordings stay in:

```text
local-service/recordings/
```

## One-Click Installer

1. Open this project folder in Finder.
2. Double-click:

```text
Install macOS.command
```

3. Wait for `Done.`

If macOS blocks the file:

1. Right-click `Install macOS.command`.
2. Click `Open`.
3. Confirm `Open`.

If the installer says Homebrew is missing, install Homebrew from:

```text
https://brew.sh
```

Then run `Install macOS.command` again.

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
