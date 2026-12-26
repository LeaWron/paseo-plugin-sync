Paseo Plugin Sync helps you fill in missing official marketplace plugins (`https://plugins.paseo.sh`) on another Paseo host through one-way, interactive checks.

## How it works

The plugin adds a sync screen to the sidebar header with two workflows:

- **Connected Hosts (remote fill)**: Reads enabled, running official plugins from your current management daemon, lets you pick an online Windows host and an existing workspace, compares both sides, and installs only the missing items you confirm.
- **Local JSON (offline manifest)**: Exports a `format: 1` JSON manifest of installed plugins on the source device. You copy and paste it into the target device, preview differences, and confirm which missing items to install locally.

Scanning and installing on a remote Windows host temporarily open a PowerShell terminal in the selected workspace to run the target's local desktop `paseo.cmd` CLI (`status`, `plugin ls`, and `plugin install`). Results are returned as gzip-compressed JSON with a SHA-256 check.

## Setup requirements

- Paseo `>=0.22.4` with plugins enabled.
- A local `paseo` CLI on the management host whose `status` matches the active daemon `serverId`.
- For remote fill: an online Windows host connected through Connected Hosts, at least one existing workspace on that host, and the desktop `paseo.cmd` script installed under `Program Files`, `ProgramW6432`, or `%LOCALAPPDATA%\Programs`.
- For installation steps, see [README.md](README.md).

## Capabilities, data access, and limitations

- **Official marketplace only**: Only recognizes plugins whose installation identity points to `https://plugins.paseo.sh` (`npm` or `git`). Local plugins and other Git sources are skipped.
- **One-way, missing-only, no version pinning**: Skips already installed plugins, disabled plugins on either side, source conflicts, and `paseo-plugin-sync` itself. It does not update, downgrade, uninstall, or synchronize plugin settings or local files.
- **Interactive confirmation**: There is no background auto-sync. Each preview token expires after 10 minutes and is bound to the exact target host and workspace. Users must explicitly select items and confirm before any installation runs.
- **Terminal records and timeouts**: Remote operations may leave a terminal record in the selected Windows workspace. If a request disconnects or times out, the install may still finish on the target host; re-scan before retrying.
- **Execution risk and data flow**: Confirming an install downloads the latest version of each selected plugin from `plugins.paseo.sh` and runs its code with access to the target host. Manifest data and command output stay within your local daemon, Connected Hosts, and the selected workspace terminal. Offline JSON manifests are limited to 500 plugins and 250,000 characters.
