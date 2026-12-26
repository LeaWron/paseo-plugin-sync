Paseo Plugin Sync 用于在两台 Paseo 主机之间进行单向、交互式的官方市场插件（`https://plugins.paseo.sh`）补缺。

## 工作方式

插件在侧栏顶部添加同步界面，支持两种流程：

- **远程补齐（Connected Hosts）**：从当前管理端读取已启用且正在运行的官方插件，选择在线的 Windows 主机和已有工作区，对比两端差异后，仅补齐经你确认的缺失项。
- **本机 JSON（离线清单）**：在源设备导出 `format: 1` JSON 清单，粘贴到目标设备预览差异并确认安装缺失项。

远程扫描和安装会在目标 Windows 主机的所选工作区临时打开 PowerShell 终端，调用本机桌面版 `paseo.cmd`（`status`、`plugin ls`、`plugin install`），并通过带 SHA-256 校验的 gzip 压缩 JSON 返回结果。

## 环境要求

- Paseo `>=0.22.4`，并已启用插件功能。
- 管理端本机存在可用的 `paseo` CLI，且 `status` 返回的 `serverId` 与当前守护进程一致。
- 远程补齐需要目标 Windows 主机在线、已通过 Connected Hosts 连接、存在可用工作区，并在 `Program Files`、`ProgramW6432` 或 `%LOCALAPPDATA%\Programs` 下安装有桌面版 `paseo.cmd`。
- 安装步骤请参见 [README.md](README.md)。

## 能力、数据访问与限制

- **仅限官方市场**：只识别来源为 `https://plugins.paseo.sh`（`npm` 或 `git`）的插件，本地插件和其他非官方源会被跳过。
- **单向仅补缺、不锁版本**：跳过目标端已有项、任意一端已禁用项、来源冲突项及 `paseo-plugin-sync` 本身。不会更新、降级、卸载插件，也不同步配置或本地文件。
- **交互确认**：不包含后台自动同步。预览确认令牌有效期为 10 分钟，并绑定当前目标主机与工作区；必须由用户显式勾选并确认后才会执行安装。
- **终端记录与超时**：远程操作可能在所选 Windows 工作区留下临时终端记录。断线或超时后安装仍可能在目标端完成，请先重新扫描再重试。
- **执行风险与数据流向**：确认安装会从 `plugins.paseo.sh` 下载目标插件的最新版本并在目标主机运行，插件具备目标主机访问权限。清单数据和命令输出仅在本地守护进程、Connected Hosts 与所选工作区终端之间流转。离线 JSON 清单上限为 500 条插件、250,000 字符。
