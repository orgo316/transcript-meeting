# Over-The-Air Updates

This project supports app-file updates for already installed local copies.

Important limitation: unpacked Chrome extensions cannot silently reload themselves. The updater can download and replace project files, reinstall the native host, update Python dependencies, and restart the local service. After an update that changes extension files, the user must click `Reload` for the extension in `chrome://extensions`.

## One-Time Setup Before Distribution

Create `update-config.json` from the example:

```bash
cp update-config.example.json update-config.json
```

Edit `update-config.json`:

```json
{
  "manifest_url": "https://your-domain.example/local-meeting-recorder/update-manifest.json",
  "channel": "stable"
}
```

Ship `update-config.json` with every user installation. It is preserved during future updates.

## Build A Release Package

1. Update `VERSION`.
2. Build the release zip and manifest:

```bash
python3 tools/build_update_package.py \
  --package-url "https://your-domain.example/local-meeting-recorder/local-meeting-recorder-0.2.1.zip" \
  --notes "Short release notes"
```

The script creates:

```text
dist/local-meeting-recorder-{VERSION}.zip
dist/update-manifest.json
```

3. Upload both files to the URLs used in `update-config.json` and `package_url`.

## User Flow

1. User opens `Meeting Recordings`.
2. User clicks `Check update`.
3. If an update exists, user clicks `Install update`.
4. The app backs up current files into `backups/`, preserves recordings and `.venv`, installs the update, refreshes Python dependencies, reinstalls the native host, and restarts the service.
5. User reloads the Chrome extension in `chrome://extensions`.

## Preserved During Updates

- `local-service/recordings/`
- `local-service/.venv/`
- `local-service/service.log`
- `local-service/.service.pid`
- `native-host/generated/`
- `update-config.json`
- `backups/`

## Update Manifest Format

```json
{
  "version": "0.2.1",
  "channel": "stable",
  "package_url": "https://your-domain.example/local-meeting-recorder/local-meeting-recorder-0.2.1.zip",
  "sha256": "zip-sha256",
  "notes": "Release notes"
}
```

