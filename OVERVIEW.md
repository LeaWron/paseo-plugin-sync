Paseo Plugin Sync previews and installs missing official marketplace plugins (`https://plugins.paseo.sh`) across Windows, macOS, and Linux hosts, or from an offline JSON manifest.

## How it works

The plugin adds a sync screen to the sidebar header with English and Simplified Chinese localization:

- **Connected Hosts (background on management daemon)**: Runs in the background on the management host's daemon for itself and hosts registered in its Connected Hosts directory. Supports one-way (multi-source / multi-target), bidirectional (2 hosts), and group all-to-all missing-only fill.
- **Foreground direct (mobile app / Web client)**: Implemented using `getPaseoClient` directly against hosts known to that client. Every participating host requires selecting a platform and an existing workspace. Runs only while the screen stays open and online in the foreground, with no background execution guarantee.
- **Local JSON (offline manifest)**: Exports a `format: 1` JSON manifest of installed plugins on the source device. You paste it on the target device, preview differences, and confirm missing items to install locally.

Remote scanning and installation temporarily open a terminal in the selected workspace (`Plugin Sync <nonce>`) and return gzip-compressed JSON verified with SHA-256. On Windows it invokes PowerShell and the desktop `paseo.cmd` CLI; on macOS and Linux it invokes `/usr/bin/python3 -IS` with no workspace imports and searches standard `paseo` executable paths.

## Setup requirements

- Paseo `>=0.23.0` with plugins enabled.
- Management host: a local `paseo` CLI matching the active daemon `serverId`.
- Remote Windows hosts: desktop `paseo.cmd` under `%ProgramFiles%\Paseo\resources\bin` or `%LOCALAPPDATA%\Programs\Paseo\resources\bin`, without reparse points.
- Remote macOS/Linux hosts: `/usr/bin/python3` and an executable `paseo` CLI owned by root or the current user without group/world write permissions, located in standard app, Homebrew, `/usr/local/bin`, `/usr/bin`, `~/.local/bin`, or `~/.npm-global/bin` paths.
- Each participating host requires selecting its platform (Windows, macOS, or Linux) and an existing workspace (the management host itself needs neither in Connected Hosts mode).
- Official marketplace ID: `leawron/paseo-plugin-sync` (availability follows official review). Git install source: `git:LeaWron/paseo-plugin-sync`. See [README.md](README.md) for installation steps.

## Capabilities, permissions, and limitations

- **Official marketplace only**: Only recognizes plugins whose installation identity points to `https://plugins.paseo.sh` (`npm` or `git`). Local plugins and other Git sources are skipped.
- **Missing-only, no version pinning**: Only items marked `missing` can be installed. Skips `existing`, `target_disabled`, `disabled`, `inactive`, `unofficial`, `conflict`, and `paseo-plugin-sync` itself. Does not update, downgrade, uninstall, or sync plugin settings or local files.
- **Interactive confirmation and re-checks**: Preview tokens expire after 5 minutes and are single-use. Up to 32 hosts per group, 5,000 preview rows, and 500 install actions per job. Source and destination state are re-checked before each install; changed items are skipped, and a failed or unverified target blocks further steps to that host.
- **Permissions**: Reading the management host requires `daemon.read` (or `daemon.manage`); installing locally requires `daemon.manage`. Connected Hosts operations require `hub.execute` and `workspace.write` on the management host, while the background path reads and re-validates link permissions (`workspace.write`, plus `daemon.manage` for write targets), `registrationId`, and `connectedAt` from `hosts.list()`. If a connection changes, re-preview before installing. Foreground direct verifies each host's account ID and permissions via `getPaseoClient`.
- **Cancellation, history, and notifications**: Cancelling stops unsent steps but cannot retract an install command already sent to a remote terminal; re-scan before retrying. Background job history is stored in memory only (up to 10 recent jobs per account/session). Daemon completion notifications are best effort.
- **External downloads and data flow**: Confirming an install downloads the latest version of each selected plugin from `plugins.paseo.sh` and runs its code with access to the target host. Manifest data and command output stay within your local daemon, Connected Hosts, and the selected workspace terminal. Offline JSON manifests are limited to 500 plugins and 250,000 characters.
