# Paseo Plugin Sync

One-way, missing-only sync for official Paseo marketplace plugins (`plugins.paseo.sh`) via Connected Hosts (Mac → Windows) or offline JSON manifests.

The interface follows your Paseo display language automatically, with English (`en`) and Simplified Chinese (`zh-CN`) translations built in.

![Paseo Plugin Sync English preview](docs/plugin-sync-en.png)

## Quick start

1. In Paseo, open **Settings → Plugins** and enable **Enable plugins**.
2. Set **Plugin source** to `git:LeaWron/paseo-plugin-sync` and click **Install plugin**. No development dependencies are required.
3. Open **Plugin Sync** (**插件同步** in Chinese) from the sidebar header (`RefreshCw` icon).
4. Choose **Remote sync** (**远程补齐**) to select an online Windows host and an existing workspace, then click **Scan and compare** (**扫描两端并预览差异**), or choose **Local JSON** (**本机 JSON**) to export on the source device, paste on the target device, click **Compare** (**预览差异**), and confirm with **Review missing → Confirm installation** (**仅补缺 → 确认安装**).

---

## 功能简介

`paseo-plugin-sync` 用于在两台 Paseo 设备之间单向补齐缺失的官方市场插件（`https://plugins.paseo.sh`），提供两种交互式工作流：

- **远程补齐**：从当前管理端（如 Mac 本机）读取已启用且正在运行的官方插件，通过 Connected Hosts 选择在线 Windows 主机和已有工作区，扫描两端并预览差异，确认后补齐缺失项。
- **本机 JSON**：在源设备导出 `format: 1` JSON 清单，复制到目标设备粘贴并预览差异，确认后补齐缺失项。

插件界面会自动跟随 Paseo 显示语言，内置英文（`en`）与简体中文（`zh-CN`）。

本插件没有后台自动同步，也不会修改、升级、降级或卸载目标主机上已有的插件，不锁定版本号，不同步插件配置或本地数据。

## 前置条件

- **Paseo 版本**：`>=0.22.4`。
- **插件来源**：仅识别来自 `https://plugins.paseo.sh` 且为 `npm` 或 `git` 身份的插件。
- **本地 CLI**：
  - 当前管理端需要能找到本机 `paseo` 可执行文件（或 Windows 桌面版 `paseo.cmd`），且 `status` 返回的 `serverId` 与当前守护进程一致、`localDaemon` 为 `running`。
  - 远程补齐的目标 Windows 主机需要已在线、已启用 Connected Hosts、至少有一个可用工作区，并安装了桌面版 Paseo（`Program Files`、`ProgramW6432` 或 `%LOCALAPPDATA%\Programs` 下的 `Paseo\resources\bin\paseo.cmd`）。

## 安装与启用

1. 打开 Paseo，进入 **Settings → Plugins**。
2. 打开 **Enable plugins** 开关。
3. 在 **Plugin source** 中填入：
   ```text
   git:LeaWron/paseo-plugin-sync
   ```
4. 点击 **Install plugin** 完成安装。直接通过 Git 安装无需安装开发依赖。

## 使用说明

在侧栏顶部点击 **插件同步**（英文界面为 **Plugin Sync**）图标打开界面，按需切换模式：

### 1. 远程补齐（Mac → 已连接 Windows 主机）

1. 点击 **刷新在线主机**（**Refresh hosts**），选择在线的 Windows 目标主机。
2. 选择该主机上的一个已有工作区。
3. 点击 **扫描两端并预览差异**（**Scan and compare**）。
4. 勾选需要补齐的缺失项（或点击 **全选缺失** / **Select all missing**），点击 **仅补缺**（**Review missing**）。
5. 核对来源发布者后点击 **确认安装**（**Confirm installation**）。插件会逐项安装并在目标端重新校验是否已加载运行。

> **终端与超时提示**：扫描和安装会在所选工作区临时打开 Windows PowerShell 终端（执行完自动关闭），可能会在目标工作区留下终端记录。如果途中出现断线或超时，安装仍可能在目标主机上继续完成，请先重新扫描再决定是否重试。

### 2. 本机 JSON（离线清单）

1. 在源设备点击 **导出本机清单**（**Export local list**），全选复制文本框中的 JSON（导出会替换文本框当前内容）。
2. 在目标设备打开 **插件同步 → 本机 JSON**（**Plugin Sync → Local JSON**），粘贴清单（最多 250,000 字符、500 条插件，且 `id` 不能重复）。
3. 点击 **预览差异**（**Compare**），勾选缺失项并点击 **仅补缺 → 确认安装**（**Review missing → Confirm installation**）。

## 筛选与跳过规则

预览时会逐项标注状态，只有标记为 **缺失** 的项可以勾选安装：

- **缺失**：目标端未安装，可勾选补齐。
- **已有**：目标端已安装且启用。
- **目标已禁用**：目标端已安装但处于禁用状态，不会自动启用。
- **来源已禁用**：来源端已禁用（远程模式同时要求来源端状态为 `running`）。
- **无官方来源**：非 `https://plugins.paseo.sh` 来源的插件（如本地插件或非官方 Git 源）。
- **来源冲突**：两端存在 `id` 与 `source` 不一致的情况，或来源清单内存在重复 `source`。
- **同步工具自身**：自动跳过 `paseo-plugin-sync`。

每次预览生成的确认令牌有效期为 10 分钟，并绑定当前目标主机与工作区。安装前如果两端状态或来源发生变化，请重新扫描或预览。

## 安全与风险提示

- **下载与执行风险**：安装操作会从 `plugins.paseo.sh` 拉取目标插件的**最新版本**并在目标主机运行，插件具备目标主机访问权限。请在确认安装前核对来源发布者。
- **仅单向补缺**：不会锁死版本，无法保证两端插件版本完全一致。
- **不涉及敏感凭据**：插件不保存个人清单或主机凭据，远程通信仅通过 Paseo 自身的 Connected Hosts 与临时 PowerShell 终端完成，传输内容经 gzip 压缩与 SHA-256 校验。

## 许可

本项目采用 [MITNC 1.0](LICENSE)（`MIT + NO CLAUDE`，SPDX: `LicenseRef-MITNC-1.0`），完整条款见仓库内的 [LICENSE](LICENSE) 文件。该许可包含针对特定主体的排除条款，并非标准 MIT 许可、非商业许可或标准开源许可。
