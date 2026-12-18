# Changelog

所有条目按 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/) 组织，版本号按 SemVer。

## [1.1.1] — 2026-12-18

补齐能力矩阵里打叉的客户端通道，并移除已证实不可用的旧条目。

### Added
- `clients/codex_cli.mjs`：Codex CLI 非交互适配器（`codex exec --json -o`，stdin 传 prompt，只读取 `agent_message`）；实跑 rc=0、18 834 ms、canary `C-6d4e` 命中。
- `scripts/start-clients.ps1` 新增 `qianwen`（9333）与 `cherry`（9442）启动分支，并把客户端工作目录改到 `%TEMP%`，不再往仓库落 `debug.log`。
- 实测 `qianwen`（rc=0、10 129 ms、57 字）与 `cherry`（rc=0、9 309 ms、5 843 字），均命中 canary `C-3a8f`。

### Removed
- 从注册表移除旧 `doubao` dispatch 占位条目与 `kimi` 桌面 CDP 9501 死通道；豆包保留 `doubao-cdp`，Kimi 保留 `kimi-webbridge`。
- 删除过时的 `docs/RELEASE-v1.0.0.md`。

### Changed
- README、`docs/CHANNEL-CONTRACT.md`、测试期望同步到 72/72 与当前通道矩阵；移除旧 Kimi 桌面端启动说明。

## [1.1.0] — 2026-12-16

四条桌面通道真机实测（DSH / 豆包 CDP / 千问办公 / Kimi），并把 1.0.0 的 Win11 家庭版安装边角修掉。

### Added
- `clients/dsh_jsonrpc.mjs`：DSH Desktop 本机 JSON-RPC bridge（TCP NDJSON）。端点每次现读 `%USERPROFILE%\.dsh\agents-anywhere\bridge\endpoint.json`；`catalog.listModels` / `listPermissions` 动态选模型与 `read-only` 权限；专用会话 `moa-probe-*`，用 `snapshot.watermark.seq` 基线 + 等 `turn.end` 只取本轮 assistant 文本。实测 **A**：rc=0、14 142 ms、6 字含 canary。
- `clients/doubao_cdp.mjs`：豆包桌面端 CDP 9444 通道。`open()` 先在 UI 点「新对话」，受保护会话 id 只作点击来源、绝不注入；输入区 `[data-testid="chat_input_input"] [contenteditable="true"]`，Enter 发送，停止生成按钮用于判完成。实测 **A**：rc=0、205 712 ms、502 字含 canary。
- `clients/adapters.mjs` 注册 `dsh`、`doubao-cdp`、`kimi`（CDP 9501，本版 **C**：3.2.33.50 打包层拦截调试开关）、`kimi-webbridge`（10086 扩展桥，本版 **B**：守护进程+扩展在线，浏览器内 kimi.com 未登录 → `E_AUTH`）。
- `scripts/start-clients.ps1`：给 Win11 家庭用户一键带调试口启动桌面客户端（纯 ASCII、PS5.1、无管理员；清 `ELECTRON_RUN_AS_NODE`，轮询 `/json/version`）。
- `tests/run_tests.mjs`：69 → 72 条（`channel_registry_runners`、`classify_quota_short_only`、`cdp_session_send_not_shadowed`）。

### Fixed
- `clients/adapters.mjs`：`CdpSession.send()` 与底层 CDP RPC 同名互相覆盖，`runOnce` 的 `send(tmo)` 会把数字当 method 发出去 → RPC 改名 `cdp()`，补契约 `send()` 与 `busy()` 生成中判定；`readAnswer` 在生成中不再因提示词回声里的 canary 提前判完成。
- `clients/adapters.mjs`：`readAnswer` 对「积分已耗尽/积分不足/余额不足」等额度提示抛 `E_MODEL_NOT_READY`；`contract.mjs` 的 `MODEL_RE` 补同组词。
- `clients/probe.mjs` / `scripts/qw_drive.mjs`：`--ask` 的 `expectJson` 不再绑死 `!!canary`（改 `--expect-json`）；`qw_drive` 会话壳补 `snapshot()`。
- `install.ps1`：前置检查失败立即 `exit 1`（不再继续跑 init/doctor 报错堆叠）；node 版本解析防异常；PATH 阈值 4096；`RepoRoot.TrimEnd('\')`；已有密钥时提示 `-SkipInit`；SYNOPSIS 写明 Win11 Home 默认 Restricted 的两种放行方式。
- `uninstall.ps1`：`-PurgeKeys` 跟随 `config.json` 的 `keysDir`/`anchorFile`；检测系统 PATH 残留。
- `doctor.ps1`：node 缺失时给出提示并 `exit 2`。
- `bin/moa.mjs`：`doctor` 增加客户端 exe 存在性检查（只读 WARN）。

### Changed
- README 通道矩阵按 2026-12-16 实测等级更新（A：dsh、doubao-cdp、http-openai、qwen CLI；B：qwenwork/qw_drive 本轮），新增「让桌面客户端带调试口」一节。

## [1.0.0] — 2026-12-14

首个可发布版本：把已有的多智能体协同件收成一个包，并补上"别的机器也能装"的部分。

### Added
- `bin/moa.mjs` 统一入口：`init / doctor / test / dispatch / ask / verify / probe / drive / receipt / pack / sample / ctx / clients`。
- `lib/config.mjs` 本机配置层：优先级由低到高 = 内置默认 → `./moa.config.json`（仓库级）→ `%USERPROFILE%\.moa\config.json`（机器级）→ `MOA_CONFIG`（调用方显式）。
- `clients/http_openai.mjs` + `scripts/ask_http.mjs`：OpenAI 兼容 HTTP 通道，实现与 CDP 同一套会话接口与退出码。
- `install.ps1` / `uninstall.ps1` / `doctor.ps1`：纯 ASCII、PowerShell 5.1 与 7 双兼容。
- `docs/CHANNEL-CONTRACT.md`（入参/退出码/超时/新增客户端）、`docs/RECEIPT-SPEC.md`。
- CI：`windows-2022` + Node 22，跑四条自检（`69/69`、`14/14`、`7/7`、doctor）+ PS 5.1 语法与纯 ASCII 检查 + 安装冒烟（装完 `moa.cmd` 必须真能跑）+ 敏感路径扫描。

### Changed
- `clients/contract.mjs`：`classify()` 的 AUTH/MODEL/BUSY 判读加"仅短文本(≤300 字)"阈值。修掉"长正文里出现 `E_BUSY`/`上一轮`/`额度` 等字样被判成通道忙"的假阴性（实测触发：Kimi 评审回答被判 rc=24，实际拿到 1091 字有效内容）。
- `clients/contract.mjs`：新增 `E_CLIPBOARD`(rc=27)；日志落点支持 `MOA_LOG_DIR`。
- `clients/adapters.mjs`：注册表支持从配置覆盖/新增客户端；剪贴板兜底改为 `pwsh` → `powershell` 依次尝试（Win10 默认无 PS7）。
- `scripts/ledger_chain.mjs`：删掉写死的生产公钥 pin，改为 `MOA_PUB_PIN` / 配置 `pubPin`；空 pin 时降级为"密钥目录 vs 仓库外锚"两方校验，并在输出里标明。
- `tests/run_tests.mjs`：自定位（任意目录可跑），用例 65 → 69：新增 `classify_long_mentions_codes`（长正文含码名不误判）、`runOnce_timeout_follows_spec` / `runOnce_timeout_priority`（默认超时按会话契约取，不写死）、`http_session_six_methods`（HTTP 会话六个方法齐全）；原有 65 条一条未放宽。
- 配置优先级修正：`MOA_CONFIG` 由"最先读、最弱"改为"最后读、最强"。
- `clients/contract.mjs`：`runOnce` 的 `timeoutMs` 不再写死 240000，改为 `显式入参 → session.spec.timeoutMs → 240000`。修掉"qwenwork 契约 300000 却按 240000 被杀"的提前超时。
- `install.ps1`：shim 落盘改两层 —— `moa.cmd`（纯 ASCII，`%~dp0` 找同目录 launcher）+ `moa-launch.mjs`（UTF-8 持有仓库与配置路径）。修掉"仓库路径含中文被 `ASCIIEncoding` 写成 `???`、`moa.cmd` 指向不存在目录且静默返回 0"的缺陷；写盘后 fail-loud 校验；PATH 段改用注册表级写入（非 `setx`，无 1024 截断）并当场打印立即可用的两条命令。
- `clients/http_openai.mjs`：头注释"五个方法"改为六个（与 `runOnce` 的 `finally` 必调 `close()` 对齐）。
- 三个 `.ps1` 强制纯 ASCII：PS 5.1 按 ANSI 解析无 BOM 脚本时，一个中文字符能吞掉换行把下一条语句并进注释（实测因此写出过 0 字节 `moa.cmd`）。

### License
- **许可变更：整份从 CC BY-NC-SA 4.0 换成 Apache License 2.0**（`LICENSE` 为官方全文 11358 B，无 BOM、LF）。同步改动四处：`package.json` 的 `license` → `Apache-2.0`；README 徽章与"许可"段；`NOTICE` 保留上游归属与逐文件改动摘要、移除 CC 措辞；`CONTRIBUTING.md` 改为 **inbound = outbound**（无需 CLA）。
- 新增 `CODE_OF_CONDUCT.md`（Contributor Covenant 2.1 摘要版）。
- `.gitattributes` 逐类固定换行：`*.ps1` / `*.cmd` / `*.bat` 检出为 CRLF，其余文本 LF。
- 上游 `a2632093145/multi-model-orchestration` 的署名与文件清单保留在 `NOTICE`，改动摘要一并列出（Apache-2.0 第 4(b) 条要求标明修改）。

### Security
- 私钥、台账、回执、日志、`moa.config.json` 全部进 `.gitignore`；CI 加一步扫描被跟踪的敏感路径。

### Review
- 定稿前做过一轮跨 agent 交叉评审，提出的问题已逐条处置；本版不附评审原文。

### Known limitations
- 桌面客户端通道依赖各客户端自己的调试口与选择器，UI 一改版就会 `E_NO_EDITOR`；这是适配层设计上的常态，不是本版 bug。
- `dispatch_cn.mjs` 的退出码是 `0/2/3`，不映射到 10–27 段；两条入口不共用一张码表（见 `docs/CHANNEL-CONTRACT.md` §1 注）。
- **Win11 未在真机验证**：开发机是 Windows 10 22H2（Build 19045），CI 跑 `windows-2022`（Server 2022，同代内核），只能说明脚本层面兼容，不能说明 Win11 客户端行为。
- 长提示词（约 4 KB）走 Qwen Code CLI 会接近 300 s 上限，`verdict` 会落成 `timeout`（正文可能已经完整）。

[1.1.1]: https://github.com/5hery/moa-kit/releases/tag/v1.1.1
[1.0.0]: https://github.com/5hery/moa-kit/releases/tag/v1.0.0