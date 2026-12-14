# moa-kit v1.0.0

首个可发布版本。Windows 10 / 11 优先，零运行时依赖，Node ≥ 20。

**许可：Apache License 2.0。** 上游归属与逐文件改动摘要见仓库根目录 `NOTICE`。

## 四道自检（本机 Windows 10 22H2 / Node v22.23.2 实测）

| 命令 | 结果 |
|---|---|
| `node tests/run_tests.mjs` | ALL PASS 69/69，rc=0 |
| `node scripts/dispatch_cn.mjs --selftest` | ALL PASS 14/14，rc=0 |
| `python scripts/pack_receipt.py --selftest` | ALL PASS 7/7，rc=0 |
| `node bin/moa.mjs doctor` | `"verdict": "PASS"`，rc=0 |

详细自检输出见 GitHub Actions 的运行记录。

---
## 变更明细（与 CHANGELOG.md 的 [1.0.0] 小节同源）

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