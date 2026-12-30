Paseo Plugin Sync 用于在 Windows、macOS 和 Linux 主机之间，或通过离线 JSON 清单，预览差异并仅补齐缺失的官方市场插件（`https://plugins.paseo.sh`）。

## 工作方式

插件在侧栏顶部添加同步界面，内置英文与简体中文：

- **已连接主机（管理机后台）**：在管理机 daemon 上后台执行，覆盖管理机本机及其已注册的 Connected Hosts，支持单向（多来源 / 多目标）、双向（2 台主机）和全组互补。
- **前台直连（手机 App / Web 客户端）**：已实现，通过客户端的 `getPaseoClient` 在前台直接访问该客户端已知的主机。所有主机均需选择平台和已有工作区。仅在界面保持打开且保持在线时运行，不提供后台运行保证。
- **本机 JSON（离线清单）**：在源设备导出 `format: 1` JSON 清单，粘贴到目标设备预览差异并确认在本机安装缺失项。

远程扫描和安装会在所选工作区临时打开终端（`Plugin Sync <nonce>`），通过带 SHA-256 校验的 gzip 压缩 JSON 返回结果。Windows 端调用 PowerShell 与桌面版 `paseo.cmd`；macOS 与 Linux 端通过 `/usr/bin/python3 -IS` 隔离运行，不加载工作区代码，并按标准路径查找 `paseo` 可执行文件。

## 环境要求

- Paseo `>=0.23.0`，并已启用插件功能。
- 管理端本机存在与当前守护进程 `serverId` 一致的 `paseo` CLI。
- 远程 Windows 主机：在 `%ProgramFiles%\Paseo\resources\bin` 或 `%LOCALAPPDATA%\Programs\Paseo\resources\bin` 下安装桌面版 `paseo.cmd`，且路径无重解析点。
- 远程 macOS / Linux 主机：存在 `/usr/bin/python3`，并在应用目录、Homebrew、`/usr/local/bin`、`/usr/bin`、`~/.local/bin` 或 `~/.npm-global/bin` 下存在属主为 root 或当前用户且无组/其他用户写权限的 `paseo` CLI。
- 每台参与主机需手动选择平台（Windows / macOS / Linux）与一个已有工作区（“已连接主机”模式下管理机本机无需选择）。
- 官方市场 ID 为 `leawron/paseo-plugin-sync`（版本随官方审核更新）；Git 安装源为 `git:LeaWron/paseo-plugin-sync`。安装步骤请参见 [README.md](README.md)。

## 能力、权限与限制

- **仅限官方市场**：只识别来源为 `https://plugins.paseo.sh`（`npm` 或 `git`）的插件，本地插件和其他非官方源会被跳过。
- **仅补缺、不锁版本**：仅标记为 `missing` 的项可勾选安装，自动跳过 `existing`、`target_disabled`、`disabled`、`inactive`、`unofficial`、`conflict` 及 `paseo-plugin-sync` 本身。不会更新、降级、卸载插件，也不同步配置或本地文件。
- **交互确认与复检**：预览确认令牌单次有效、5 分钟过期。每组最多 32 台主机，单次预览最多 5,000 行、单次任务最多 500 项操作。每次安装前重新核对两端状态，若已变化则跳过；某台目标机不可用或未验证时会阻断后续针对该主机的步骤。
- **权限边界**：管理机读取需 `daemon.read`（或 `daemon.manage`），本机安装需 `daemon.manage`。已连接主机操作需管理机 `hub.execute` 与 `workspace.write`；后台通过 `hosts.list()` 读取并重验连接权限（需 `workspace.write`，写入目标还需 `daemon.manage`）、`registrationId` 与 `connectedAt`，若连接发生变化须重新预览。前台直连通过 `getPaseoClient` 核对各主机账户 ID 与权限。
- **取消、历史与通知**：取消操作仅停止尚未发出的步骤，无法撤回已发往远程终端的安装命令；重试前请先重新扫描。后台任务记录仅存进程内存（每个账户/会话最多保留 10 条），通知尽力投递。
- **外部下载与数据流向**：确认安装会从 `plugins.paseo.sh` 下载所选插件的最新版本并在目标主机运行，插件具备目标主机访问权限。清单数据和命令输出仅在本地守护进程、Connected Hosts 与所选工作区终端之间流转。离线 JSON 清单上限为 500 条插件、250,000 字符。
