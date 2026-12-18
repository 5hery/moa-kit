# moa-kit — 多智能体协同集成包

[![License](https://img.shields.io/badge/license-Apache--2.0-blue.svg)](LICENSE)
[![Platform](https://img.shields.io/badge/platform-Windows%2010%20%7C%2011-lightgrey.svg)](#一支持哪些-agent)
[![Node](https://img.shields.io/badge/node-%E2%89%A520-339933.svg)](package.json)
[![CI](https://img.shields.io/github/actions/workflow/status/5hery/moa-kit/ci.yml?branch=main&label=ci)](https://github.com/5hery/moa-kit/actions/workflows/ci.yml)

把"审过了"从一句话变成**可机检的凭证**：派活方给 canary 与文件快照，复核席出回执，脚本按退出码判放行，
台账用 Ed25519 逐行签名串起来。跨 agent 派活走三条通道（本地 CLI / OpenAI 兼容 HTTP / 桌面客户端 CDP），
所有通道共用一套退出码、超时与日志。

- 目标平台：**Windows 10（含 20H2 及以后）与 Windows 11**；Node.js ≥ 20（要跑 CDP 通道需 22 LTS，理由见"怎么装"）；Python 3.9+ 可选（只用四个读写脚本时需要）。
- 零运行时依赖：不装任何 npm 包。
- 上游血统：契约层与测试源自 `a2632093145/multi-model-orchestration`，本包做了发行化改造，署名与改动摘要见 `NOTICE`。

---

## 一、支持哪些 agent

证据等级只有三档，**没实测过就不写"支持"**：

- **A 实测通过**：本轮或 2026-12-12/13 在本机真跑过一轮，落盘有 raw 与退出码。
- **B 通道在、未跑通**：端口/进程/配置文件在，但注入或取答没成功过。
- **C 无通道**：客户端在装，但没有 CLI、没有调试口，只能派子 agent。

| 客户端 id | 接入方式 | 注入 / 发送 / 取答 | 默认超时 | 单轮上限 | 等级 | 证据 |
|---|---|---|---|---|---|---|
| `dsh` | DSH Desktop 本机 JSON-RPC bridge（TCP NDJSON；端口/token 现读 `%USERPROFILE%\.dsh\agents-anywhere\bridge\endpoint.json`） | `initialize` / `catalog.listModels` + `listPermissions` 动态选 model 与 read-only 权限 / `session.createAndStart` 或 `startTurn` / `session.getSnapshot` 等 `turn.end` | 240 s | 7 000 字符 | **A** | 2026-12-16 实跑 rc=0、14 142 ms、6 字含 canary `C-d5a1`（`evidence/dsh/report.json`） |
| `doubao-cdp` | CDP 9444，`Doubao.exe --remote-debugging-port=9444 --remote-allow-origins=*` | 先点「新对话」（不往正在跑的会话注入）/ `[data-testid="chat_input_input"] [contenteditable="true"]` / Enter 或发送按钮 / `body.innerText` + 停止生成判定 | 240 s | 7 000 字符 | **A** | 2026-12-16 实跑 rc=0、205 712 ms、502 字含 canary `C-4b2e`（`evidence/doubao/report.json`） |
| `qwenwork` | CDP 9334，`Launcher.exe --remote-debugging-port=9334` | `[contenteditable="true"]` / `button[aria-label="发送消息"]` / `body.innerText` + 生成中判定 + 连续两次稳定 | 300 s | 7 000 字符 | **B** | 2026-12-16 复测：probe OK、注入+发送成功，模型回「积分已耗尽」→ rc=17 `E_MODEL_NOT_READY`；2026-12-12 曾 rc=0（未落 raw） |
| `qw_drive` | 同 `qwenwork`（驱动壳 `scripts/qw_drive.mjs`） | 同上，另需 `--prompt-file` | 300 s | 7 000 字符 | **B** | 同 `qwenwork` 本轮状态 |
| `kimi-webbridge` | Kimi Browser Extension 桥 `127.0.0.1:10086`（`POST /command`） | 守护进程+扩展在线、页面可开、输入框 fill 成功；回车弹登录框，未取到回答 | 180 s | 6 000 字符 | **B** | 2026-12-16 实测 rc=18 `E_AUTH`（浏览器里 kimi.com 未登录；`evidence/kimi/report.json`） |
| `http-openai` | HTTPS `…/chat/completions` | 无（一次性请求）/ 无 / `choices[0].message.content` | 180 s | 受模型上下文限制，本包不设内联上限 | **A** | 2026-12-14 实测 Kimi `k2d8-preview` rc=0、5 967 ms、canary 命中 |
| `qwen`（CLI） | `node scripts/dispatch_cn.mjs --cli qwen` | `cli-entry.js -o json`，取 `type:"result"` | 180 s | 7 000 字符（超出拒发） | **A** | 三次同题 29.4 / 74.0 / 80.3 s；前缀缓存命中 99.86% |
| `qianwen` | CDP 9333，`Qianwen.exe --remote-debugging-port=9333` | `textarea.ant-input` / **回车** / 同上 | 240 s | 6 000 字符 | **A** | 2026-12-18 实跑 rc=0、10 129 ms、57 字含 canary `C-3a8f`（`clients/_realruns.json`） |
| `cherry` | CDP 9442，`Cherry Studio.exe --remote-debugging-port=9442` | `textarea.ant-input` / `i.icon-ic_send` / 同上 | 180 s | 6 000 字符 | **A** | 2026-12-18 实跑 rc=0、9 309 ms、5 843 字含 canary `C-3a8f`（`clients/_realruns.json`） |
| `codex` | Codex CLI `codex exec --json -o`（VS Code 扩展内置 `codex.exe`） | stdin 传入 prompt / 无需注入 UI / 取 `agent_message` | 240 s | — | **A** | 2026-12-18 实跑 rc=0、18 834 ms、6 字含 canary `C-6d4e`（`clients/_realruns.json`） |
| `codearts` / `qoder` / `codebuddy` | 本地可执行文件 | `dispatch_cn.mjs` 三个旧通道 | 240 s | 7 000 字符 | **B** | 代码在、`--selftest` 14/14 覆盖判读分支；本机未接可真跑的模型凭据 |

等级口径：**A** = 本轮真跑落盘 raw + 退出码且 canary 命中；**B** = 通道/端口/进程在但没跑通（含账号额度、网页未登录这类非通道故障）；**C** = 客户端在装但无可用通道。
每个通道的实测细节在 `evidence/<channel>/report.json`，实跑摘要由 `probe --ask` 写进 `clients/_realruns.json`，`clients/能力矩阵.md` 由 `node clients/probe.mjs --write-matrix` 生成。

### 让桌面客户端带调试口（Electron 通用）

CDP 通道要求客户端启动时带 `--remote-debugging-port=<port>`。两条硬坑：

1. 环境变量里有 `ELECTRON_RUN_AS_NODE` 时，Electron 客户端会退化成 node 直接退出——启动子进程前要清掉：
   `cmd /c set "ELECTRON_RUN_AS_NODE=" && start "" "<exe>" --remote-debugging-port=9444`
2. 已经开着的实例不会因为再带参启动就开端口，需先完全退出再带参启动。

仓库附带 `scripts/start-clients.ps1`（纯 ASCII、PS5.1 可跑、无需管理员）：

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\start-clients.ps1 -Client all
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\start-clients.ps1 -Client qwenwork   # Launcher.exe 9334
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\start-clients.ps1 -Client doubao     # Doubao.exe 9444
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\start-clients.ps1 -Client qianwen   # Qianwen.exe 9333
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\start-clients.ps1 -Client cherry    # Cherry Studio.exe 9442
```

| 客户端 | 启动入口（按本机安装位置推导） | 端口 | 备注 |
|---|---|---|---|
| 千问办公 | `%LOCALAPPDATA%\Programs\QwenWorkCN\Launcher.exe` | 9334 | 直接启 `QwenWorkCN.exe` 实测数秒后自行退出，必须走 `Launcher.exe` |
| 豆包 | `%LOCALAPPDATA%\Doubao\Application\app\Doubao.exe` | 9444 | 另带 `--remote-allow-origins=*`；启动后是全新会话页，`doubao-cdp` 每次先点「新对话」再注入 |
| DSH | 无需启动参数 | 动态 | DSH Desktop 自带 bridge 端口，从 `endpoint.json` 现读 |
| 千问客户端 | `%LOCALAPPDATA%\Programs\Qianwen\Qianwen.exe` | 9333 | `start-clients.ps1 -Client qianwen` |
| Cherry Studio | `%LOCALAPPDATA%\Programs\Cherry Studio\Cherry Studio.exe` | 9442 | `start-clients.ps1 -Client cherry` |

想让上表多一行：不改代码，在 `%USERPROFILE%\.moa\config.json` 的 `clients` 段加一条端口与选择器即可（见 `docs/CHANNEL-CONTRACT.md` §6）。

## 二、怎么装

前置：Node.js **20 以上**（CDP 通道依赖全局 `WebSocket`，需要 22 LTS；20/21 上会在 `open()` 处报 `WebSocket is not defined`）；
Python 3.9+（只在 `moa receipt / pack / sample / ctx` 四个子命令里需要）。

```powershell
# 0) 前置：Node.js 20 以上（要跑 CDP 通道就得 22 LTS：https://nodejs.org/en/download）
node -v                     # 没有这行输出就先装 Node，install.ps1 会在这里中止
#    Python 3.9+ 可选，只有 receipt / pack / sample / ctx 四个子命令需要

# 1) 放到短路径（Win10 与 Win11 默认都**没有**开 LongPathsEnabled；
#    仓库落在 OneDrive\Documents 这类深目录时，npm 缓存与递归读盘会撞 260 字符上限）
New-Item -ItemType Directory -Force -Path C:\dev | Out-Null
cd C:\dev
git clone https://github.com/5hery/moa-kit.git moa-kit
cd moa-kit

# 2) 安装（Windows PowerShell 5.1 与 PowerShell 7 都能跑；脚本本身是纯 ASCII，不受控制台代码页影响）
powershell -NoProfile -ExecutionPolicy Bypass -File .\install.ps1

# 3) 新开一个终端后再用（PATH 写的是用户级变量，当前这个终端看不到）
moa doctor

# 不想等新终端，就在当前窗口直接跑（与 moa 等价）
& "$env:USERPROFILE\.moa\bin\moa.cmd" doctor
```

> 安装脚本用的是注册表级 `[Environment]::SetEnvironmentVariable(...,'User')`，不是 `setx`：
> 没有 1024 字符截断问题，但同样不会广播给已开着的窗口，也不会广播给已运行的 explorer——
> 所以新开终端仍找不到 `moa` 时，注销重登一次（或重启资源管理器）即可，命令本身已经可用。
>
> **Win11 家庭版注意**：系统默认 ExecutionPolicy 为 `Restricted`，直接 `.\install.ps1` 会被拦；
> 用上面的 `-ExecutionPolicy Bypass -File`，或先执行一次 `Set-ExecutionPolicy -Scope CurrentUser RemoteSigned`（无需管理员）。
> 安装与卸载全程只写 HKCU 与 `%USERPROFILE%`，不调 gpedit、不写 HKLM、不需要管理员。

`install.ps1` 只做四件事：查前置（node/python）→ 写 `%USERPROFILE%\.moa\config.json` →
生成 `%USERPROFILE%\.moa\bin\moa.cmd` 并追加到用户 PATH → 调 `moa init` 生成密钥对与外盘锚。它不联网、不装包、不改系统设置。

不想改 PATH 就手动跑（所有命令都等价）：

```powershell
node bin\moa.mjs doctor
node bin\moa.mjs init --force
node bin\moa.mjs test
```

更愿意用 npm：

```powershell
npm i -g .
moa doctor
```

卸载：`powershell -NoProfile -File .\uninstall.ps1`（默认**保留**密钥与配置；`-PurgeKeys` 会让已签名的台账行退化成 legacy 校验）。

### 装完必做的一次

```powershell
node bin\moa.mjs init --force     # 生成 %USERPROFILE%\.dsh\keys 下的 Ed25519 密钥对
                                  # 写外盘锚 %USERPROFILE%\.dsh-anchor\pub_fp.txt
                                  # 把公钥指纹写进 %USERPROFILE%\.moa\config.json 的 pubPin
```

三步缺一不可：**没有锚**，`verify` 会以 `pub_anchor_mismatch` 拦下所有签名行；**没有 pin**，只剩"密钥目录 vs 外盘锚"两方校验（能挡换目录重签，挡不住连锚一起换）。

## 三、怎么自检

四道闸，从便宜到贵，任何一道非 0 都不能发版：

```powershell
node tests\run_tests.mjs              # 期望 ALL PASS 72/72  ：契约负例集（回执字段、抽样桶、签名链三类伪造、注入判据）
node scripts\dispatch_cn.mjs --selftest   # 期望 ALL PASS 14/14 ：假绿判定（截断/超时/非零退出/反问/解析失败/启动失败/信任目录）
python scripts\pack_receipt.py --selftest # 期望 ALL PASS 7/7  ：页面 JSON 抽取 + canary 闸门
node bin\moa.mjs doctor               # 期望 exit 0       ：node/python/配置/密钥/锚/台账/长路径
node clients\probe.mjs --all          # 只读探测各客户端能力，改写 clients\_matrix.json 需要 --write-matrix
```

补充两条现场自检（不联网也能跑）：
`node scripts\ask_http.mjs --base-url <url> --model <m> --prompt-file p.txt --canary C-4f81 --key-env <VAR>`（HTTP 通道活体），
`python scripts\sample_lot.py T-20261214-01`（抽样结论必须与 `verify_receipt` 的 `bucket` 同值）。

五条里**只有第五条（`probe --all`）和上面那条 HTTP 活体会碰外部**：`probe` 只读探测本机端口与客户端配置，不需要任何 key 与凭据；
它把 `qianwen` / `cherry` 报成 `E_CDP_DOWN` 是"客户端没开调试口"，不是装坏了。`doctor`、`tests`、`dispatch --selftest`、`pack --selftest` 全程离线。

`moa test` = 第一条；CI（`.github/workflows/ci.yml`）在 `windows-2022` 上跑第 1–3 条 + doctor，外加一条"装完 shim 必须真能跑"的冒烟。

### 四个已经踩过的坑（症状 → 原因 → 处置）

| 症状 | 原因 | 处置 |
|---|---|---|
| `WebSocket is not defined` | Node ≤ 20 没有全局 WebSocket，CDP 通道全挂 | 换 Node ≥ 22；`moa doctor` 的 `node_version` 项会先拦住 |
| `ENAMETOOLONG` / `path too long` | Win10 与 Win11 默认都没开 `LongPathsEnabled`，仓库落在 `OneDrive\Documents` 深目录 | 仓库放 `C:\dev\moa-kit` 这类短路径；`doctor` 会 WARN 提醒 |
| 装完 `moa` 提示"不是内部或外部命令" | PATH 写的是用户级变量，当前窗口读不到 | 新开终端，或直接 `& "$env:USERPROFILE\.moa\bin\moa.cmd" doctor` |
| `moa.cmd` 一闪就退出、什么都不打印 | 旧版把仓库路径直接写进 .cmd，遇到中文路径被写成 `???` | 1.0.0 起改成 `moa.cmd`（纯 ASCII）+ `moa-launch.mjs`（UTF-8）两层；install 会 fail-loud 拒绝空 shim |

## 四、包结构

```
moa-kit/
├─ bin/moa.mjs             唯一入口：init / doctor / test / dispatch / verify / ask / probe / receipt / pack / sample / ctx
├─ lib/config.mjs          本机配置读取（优先级由低到高：内置默认 → 仓库 moa.config.json → 用户 .moa\config.json → MOA_CONFIG，后者覆盖前者）
├─ clients/
│  ├─ contract.mjs         码表 + 重试 + 日志 + 判读 + 注入三段锚 + 回执 JSON 抽取（唯一实现源）
│  ├─ adapters.mjs         CDP/DSH/CLI 注册表与 CdpSession（open/focus/paste/send/readAnswer/close）
│  ├─ codex_cli.mjs        Codex CLI 非交互会话（codex exec --json -o）
│  ├─ doubao_cdp.mjs       豆包 CDP 专用会话（先新对话、保护会话拒绝注入）
│  ├─ dsh_jsonrpc.mjs      DSH Desktop 本机 JSON-RPC bridge 会话
│  ├─ http_openai.mjs      OpenAI 兼容 HTTP 会话（同样实现这六个方法）
│  └─ probe.mjs            只读能力探测 / 实跑入口（--all / --client / --ask）
├─ scripts/
│  ├─ dispatch_cn.mjs      本地 CLI 派活（codearts/qoder/codebuddy/qwen），自带 selftest
│  ├─ ask_http.mjs         HTTP 派活，判读走 contract
│  ├─ verify_receipt.mjs   回执校验器（rc 0/2/3/4）
│  ├─ ledger_chain.mjs     台账签名链（init / anchor / pubkey / verify / resign-legacy）
│  ├─ qw_drive.mjs         千问办公 CDP 驱动壳
│  ├─ task_tool.py          发单三件套（task.md + json.tpl + canary）
│  ├─ pack_receipt.py      页面原文 → 回执 JSON（含 canary 闸门）
│  ├─ sample_lot.py        L2 抽样（sha256(task_id) 前 8 位 mod 5）
│  └─ ctx_audit.py         上下文层体检
├─ tests/run_tests.mjs     72 条负例（自定位，任意目录可跑）
├─ config/roster.json      座位名册（异族判定的唯一依据）
├─ templates/              任务单回执附页模板
├─ docs/CHANNEL-CONTRACT.md 通道接口：入参 / 退出码 / 超时 / 新增客户端
├─ install.ps1 uninstall.ps1 doctor.ps1
└─ moa.config.example.json
```

三条边界，改之前先想清楚：

1. `clients/contract.mjs` 是码表、重试、判读、注入判据的**唯一**实现源，别在别的文件里复制一份。
2. `tests/` 只跑假 session 与临时密钥目录，**单测不碰真机**；碰真机的叫探测（`probe.mjs`），出报告不出断言。
3. 私钥、台账、日志、`receipts/` 一律不进仓库（`.gitignore` 已挡）；评审原文可以进，但必须与凭据无关。

## 五、放行判据（回执）

```powershell
node scripts\verify_receipt.mjs --receipt receipts\T-20261214-01.json `
  --files "产物1.md","产物2.xlsx" --canary C-4f81 --task-id T-20261214-01 --scope full-text `
  --roster config\roster.json --require-external --ledger receipts\ledger.json
```

| rc | 含义 | 动作 |
|---|---|---|
| 0 | PASS | 可入账 |
| 4 | 格式合规但结论是 fail / conditional | **转人工**，不重试、不当放行 |
| 3 | 拒绝（带回炉码） | 按码回炉 |
| 2 | 用法错 | 改命令，不算复核失败 |

高频码：`reviewed_sha_mismatch`（产物漂移）、`reviewer_same_family`（自审）、`receipt_not_from_raw`（回执事后编的）、
`receipt_replayed`（同 task_id+canary 复用）、`sampled_needs_second_reviewer`（1/5 抽样命中但没二席）、
`ledger_chain_broken:*`（台账被改/被换钥/被抽条）。

## 六、诚实边界

`raw`、回执、`raw_sha256` 三者同出一人时，字段全过但实质没审——这是所有回执体系的共同上限。
缓解只有两条：复核席异族（`--require-external` 强制）、1/5 抽样强制第二席（`sha256(task_id)` 前 8 位 mod 5 == 0）。
两条都绕过，本质是自欺。

## 许可

Apache License 2.0（OSI 认可的开源许可）：可商用、可修改、可再分发、可专利授权，须保留版权与 NOTICE、标明改动。详见 `LICENSE` 与 `NOTICE`。