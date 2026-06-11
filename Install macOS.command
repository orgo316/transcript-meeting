#!/bin/bash
set -e

PROJECT_DIR="$(cd "$(dirname "$0")" && pwd)"
cd "$PROJECT_DIR"

echo "Local Meeting Recorder macOS installer"
echo

if ! command -v python3 >/dev/null 2>&1; then
  if command -v brew >/dev/null 2>&1; then
    echo "Installing Python with Homebrew..."
    brew install python
  else
    echo "Python 3 is not installed, and Homebrew was not found."
    echo "Install Homebrew from https://brew.sh, then run this installer again."
    read -r -p "Press Enter to close this window."
    exit 1
  fi
fi

if ! command -v ffmpeg >/dev/null 2>&1; then
  if command -v brew >/dev/null 2>&1; then
    echo "Installing ffmpeg with Homebrew..."
    brew install ffmpeg
  else
    echo "ffmpeg is not installed, and Homebrew was not found."
    echo "Install Homebrew from https://brew.sh, then run this installer again."
    read -r -p "Press Enter to close this window."
    exit 1
  fi
fi

python3 native-host/install_native_host.py

echo
echo "Done."
echo "Next: open chrome://extensions, enable Developer mode, click Load unpacked, and select:"
echo "$PROJECT_DIR/extension"
echo
read -r -p "Press Enter to close this window."
