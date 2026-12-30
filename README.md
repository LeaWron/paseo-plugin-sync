# Paseo Plugin Sync

Cross-platform, missing-only sync for official Paseo marketplace plugins (`https://plugins.paseo.sh`) across Windows, macOS, and Linux hosts, plus offline JSON manifests.

The interface follows your Paseo display language automatically, with English (`en`) and Simplified Chinese (`zh-CN`) built in.

![Paseo Plugin Sync English preview](docs/plugin-sync-en.png)

![Paseo Plugin Sync Simplified Chinese preview](docs/plugin-sync-zh-CN.png)

<img src="docs/plugin-sync-mobile.png" alt="Paseo Plugin Sync mobile preview" width="320" />

## Quick start

1. In Paseo (`>=0.23.0`), open **Settings → Plugins** and enable **Enable plugins**.
2. Install from Git (`git:LeaWron/paseo-plugin-sync`). Official marketplace availability (`leawron/paseo-plugin-sync`) follows marketplace review; installing from Git works directly without waiting for review.
3. Open **Plugin Sync** (**插件同步** in Chinese) from the sidebar header.
4. Choose a workflow:
   - **Connected Hosts**: runs in the background on the management host's daemon for itself and registered Connected Hosts. Supports one-way (multi-source / multi-target), bidirectional (2 hosts), and group all-to-all missing-only fill.
   - **Foreground direct**: implemented via `getPaseoClient` for the mobile app and Web clients against hosts known to that client. Select a platform and an existing workspace for every host; the screen must stay open and online while running.
   - **Local JSON**: export a `format: 1` JSON manifest on the source device, paste it on the target device, preview differences, and confirm missing items to install locally.

---

## 功能简介

`paseo-plugin-sync` 用于在 Windows、macOS 和 Linux 的 Paseo 主机之间进行**仅补缺、交互式**的官方市场插件（`https://plugins.paseo.sh`）同步，内置英文（`en`）与简体中文（`zh-CN`）界面，自动跟随 Paseo 显示语言。

支持三种工作流：

- **已连接主机（管理机后台）**：在管理机 daemon 上后台执行，覆盖管理机本机及其已注册的 Connected Hosts。支持**单向（多来源 / 多目标）**、**双向（2 台主机互补）**和**全组互补（多台主机全量互补）**。
- **前台直连（手机 App / Web 客户端）**：已实现，通过客户端的 `getPaseoClient` 在前台直接访问该客户端已知的主机。所有参与主机均需选择平台和一个已有工作区。仅在当前界面保持打开且保持在线时运行，不提供后台运行保证。
- **本机 JSON（离线清单）**：在源设备导出 `format: 1` JSON 清单，复制到目标设备粘贴并预览差异，确认后在本机仅补缺安装。

本插件没有后台自动定时同步，不会修改、升级、降级或卸载已有插件，不锁死版本号，不同步插件配置或本地数据。

## 获取方式

- **版本**：`0.4.0`（最低要求 Paseo `>=0.23.0`）。
- **官方市场**：ID 为 `leawron/paseo-plugin-sync`（全小写），市场版本跟随官方审核更新。
- **Git 直接安装**（无需等待市场审核，无需开发依赖）：
  1. 打开 Paseo，进入 **Settings → Plugins** 并开启 **Enable plugins**。
  2. 在 **Plugin source** 填入 `git:LeaWron/paseo-plugin-sync` 并点击 **Install plugin**。

## 前置条件与环境路径

- **Paseo 版本**：`>=0.23.0`。
- **插件来源**：仅识别来自 `https://plugins.paseo.sh` 且身份为 `npm` 或 `git` 的插件。
- **Windows 主机**：需安装桌面版 Paseo（`%ProgramFiles%\Paseo\resources\bin\paseo.cmd` 或 `%LOCALAPPDATA%\Programs\Paseo\resources\bin\paseo.cmd`）。扫描和安装通过临时 Windows PowerShell 终端（`powershell.exe -NoLogo -NoProfile -NonInteractive -EncodedCommand`）执行，要求路径无符号链接/重解析点。
- **macOS / Linux 主机**：需存在 `/usr/bin/python3`（以隔离模式 `-IS` 运行，不加载工作区代码）。脚本会按以下顺序查找可执行的 `paseo`：
  - macOS：`/Applications/Paseo.app/Contents/Resources/bin/paseo`、`~/Applications/Paseo.app/Contents/Resources/bin/paseo`、`/opt/homebrew/bin/paseo`、`/usr/local/bin/paseo`、`/usr/bin/paseo`、`~/.local/bin/paseo`、`~/.npm-global/bin/paseo`。
  - Linux：`/usr/local/bin/paseo`、`/usr/bin/paseo`、`~/.local/bin/paseo`、`~/.npm-global/bin/paseo`。
  - 校验目标 CLI 属主为当前用户或 root、无组/其他用户写权限，且 `status --json` 返回的 `serverId` 与目标一致、`localDaemon` 为 `running`。

## 使用说明

在侧栏顶部点击 **插件同步**（**Plugin Sync**）打开界面。

### 1. 跨主机补齐（已连接主机 / 前台直连）

1. 选择同步模式：**单向**（多来源 / 多目标）、**双向**（选 2 台成员）或**全组互补**（多台成员互补）。
2. 为每台参与主机指定**平台**（Windows / macOS / Linux）和一个已有**工作区**（“已连接主机”模式下管理机本机无需选择工作区；“前台直连”模式下所有主机均需选择平台和已有工作区）。
3. 点击 **扫描两端并预览差异**。每次预览生成的确认令牌有效期为 **5 分钟**（单次使用），每组最多 32 台主机，单次预览最多 5,000 行、单次任务最多 500 项安装操作。
4. 勾选要补齐的缺失项，进入 **仅补缺** 核对来源发布者与目标主机，点击 **确认安装**。
5. 执行前会逐项重新核对来源与目标状态；若状态已变化则标记为 `changed` 跳过。若某台目标机变为不可用或结果未验证，后续指向同一台目标机的步骤会中止。

### 2. 本机 JSON（离线清单）

1. 在源设备导出 `format: 1` JSON 清单并复制。
2. 在目标设备粘贴清单（最多 250,000 字符、500 条插件，且 `id` 不能重复）。
3. 预览差异后勾选缺失项，点击 **仅补缺 → 确认安装**。

## 筛选与跳过规则

预览时会逐项标注状态，只有 **缺失**（`missing`）可被勾选安装：

- **缺失**（`missing`）：目标端未安装，可勾选补齐。
- **已有**（`existing`）：目标端已安装且启用。
- **目标已禁用**（`target_disabled`）：目标端已安装但已禁用，不会自动启用。
- **来源已禁用**（`disabled`） / **未运行**（`inactive`）：来源端未启用或未处于 `running` 状态。
- **无官方来源**（`unofficial`）：非 `https://plugins.paseo.sh` 来源的插件。
- **来源冲突**（`conflict`）：两端 `id` 与 `source` 不一致。
- **同步工具自身**（`self`）：自动跳过 `paseo-plugin-sync`。

## 权限、临时终端与限制

- **所需权限**：
  - 管理机后台读取自身插件列表需要 `daemon.read`（或 `daemon.manage`）；在管理机本机安装需要 `daemon.manage`。
  - 通过 Connected Hosts 操作远程主机需要管理机具备 `hub.execute` 和 `workspace.write`；同时后台通过 `hosts.list()` 读取并重验该已认证连接的权限（要求 `workspace.write`，写入目标还需 `daemon.manage`）、`registrationId` 和 `connectedAt`。如果连接发生变化，需重新预览。
  - 前台直连通过 `getPaseoClient` 直接访问各目标主机，并核对当前账户 ID 与所需权限（`workspace.write`，写入目标还需 `daemon.manage`）。
- **临时终端**：远程扫描与安装会在所选工作区临时创建终端（`Plugin Sync <nonce>`），完成后尝试关闭，但可能在工作区留下终端记录。
- **取消语义**：取消任务会停止尚未发出的步骤，**无法撤回已发送到目标终端的安装命令**。若途中取消、断线或超时，请先重新扫描再决定是否重试。
- **历史与通知**：后台任务记录仅保存在进程内存中（每个账户/会话最多保留最近 10 条），重启后清空。管理机后台任务完成后会通过 `server.notifications.send` 尽力投递通知，不保证必然送达。前台直连任务仅在当前界面挂载期间保存于会话内存中，切后台或退出界面可能中断。
- **下载与执行风险**：确认安装会从 `plugins.paseo.sh` 拉取所选插件的**最新版本**并在目标主机运行，插件具备目标主机访问权限。传输内容为带 SHA-256 校验的 gzip 压缩 JSON，不保存主机凭据。

## 许可

本项目采用 [MITNC 1.0](LICENSE)（`MIT + NO CLAUDE`，SPDX: `LicenseRef-MITNC-1.0`），完整条款见 [LICENSE](LICENSE)。该许可包含针对特定主体的排除条款，并非标准 MIT 许可、非商业许可或标准开源许可。
