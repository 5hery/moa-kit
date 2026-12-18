# 通道接口契约（唯一实现源：`clients/contract.mjs`）

本文件规定"怎么跟一个 agent 说话"的接口面。三件事必须照这里写，任何适配器不许另立口径：
**入参形状 / 退出码 / 超时与重试**。改这三样等于改契约，必须同时过 `tests/run_tests.mjs`。

---

## 1 三条入口，一个判读

| 入口 | 文件 | 用于 | 判读来源 |
|---|---|---|---|
| 本地 CLI | `scripts/dispatch_cn.mjs` | codearts / qoder / codebuddy / qwen 这类有本地可执行文件的 agent | 自带 `judge()`，**不**走 contract 码表（见 §2 注） |
| HTTP（OpenAI 兼容） | `scripts/ask_http.mjs` + `clients/http_openai.mjs` | 云端模型：Kimi / Moonshot / 各类 `…/v1/chat/completions` 网关 | `contract.runWithRetry` |
| 桌面客户端（CDP） | `clients/probe.mjs`、`scripts/qw_drive.mjs` | 千问办公 / 千问小窗 / Cherry / 豆包等 Electron 客户端 | `contract.runWithRetry` |

> 注：`dispatch_cn.mjs` 的退出码是 `0=ok / 2=用法错 / 3=通道失败`，因为它面对的是"进程返回码 + stdout 解析"。
> 它**不伪造** 10–27 段：把 `dispatch_cn` 的 `3` 硬映射成 `E_TIMEOUT` 会丢信息。
> 想把两条入口统一判读，用 `moa dispatch` 与 `moa ask` 的上层调用方各自取 rc，不要在一层里混。

## 2 退出码表（`CODES`，10–29 段，码与 rc 一一对应）

| 码 | rc | 含义 |
|---|---|---|
| OK | 0 | 成功，且 canary 命中 |
| E_CRASH | 1 | **唯一允许 rc=1**：适配器自身抛栈（编程错误，不是客户端问题） |
| E_USAGE | 2 | 参数错 / 该客户端不支持这种调用 |
| E_CLIENT_UNKNOWN | 10 | 客户端 id 不在注册表（配置里新增的也算注册） |
| E_CDP_DOWN | 11 | 调试口连不上 |
| E_NO_PAGE | 12 | 连上了但没有匹配页面 |
| E_NO_EDITOR | 13 | 找不到输入区 |
| E_INPUT_INCOMPLETE | 14 | 注入了但读回来对不上原文（首锚/中锚/尾锚任一缺失即此码） |
| E_NO_SEND_BUTTON | 15 | 找不到发送按钮 |
| E_SEND_DISABLED | 16 | 按钮禁用 / 回车发不出去（输入框没被清空） |
| E_MODEL_NOT_READY | 17 | 排队 / 加载 / 额度用尽（HTTP 429 也归这里） |
| E_AUTH | 18 | 未登录 / 登录失效 / 密钥无效（HTTP 401/403） |
| E_TIMEOUT | 19 | 等回答超时（CDP 等页面，HTTP 等响应，共用此码） |
| E_EMPTY | 20 | 空回答 |
| E_TRUNCATED | 21 | 回答里没有 canary |
| E_NO_JSON | 22 | 要回执但正文无可解析 JSON |
| E_CANARY_MISMATCH | 23 | 回执里的 canary 与任务单不一致 |
| E_BUSY | 24 | 通道忙 / 上一轮未结束 |
| E_CONFIG | 25 | 配置文件或键缺失（如未配 provider、apiKey 为空） |
| E_UNKNOWN | 26 | 未归类失败，**出现即要补分类** |
| E_CLIPBOARD | 27 | DOM 注入与 clipboard API 都失败（pwsh / powershell 两条兜底都走不通） |

判读顺序固定：`空 → AUTH → MODEL → BUSY → TRUNCATED → NO_JSON → OK`。先判"人挡在路上"，再判"内容对不对"。

两处容易读错的地方，写清楚：

- `E_TRUNCATED`（21）= 给了 canary 但回答里没找到它，**这条在链里**，不会被判成 OK。
- `E_CANARY_MISMATCH`（23）**不在 `classify` 链里**：它属于回执校验（`verify_receipt`），比的是"回执里的 canary"与"任务单里的 canary"，是两段不同的工序。要复核这一点，看 `clients/contract.mjs` 的 `classify()` 里 `if (canary && !t.includes(canary)) return 'E_TRUNCATED';` 这一行。
- AUTH / MODEL / BUSY 三条只对 `length <= 300` 的短文本生效（`SHORT_LIMIT`）：长正文里出现"额度""上一轮"这类字样是内容本身，不是页面状态。

## 3 会话接口（`runOnce` 只认这六个方法）

```js
const session = {
  async open(),                      // 建连；失败 throw {code}
  async focus(timeoutMs),            // 定位输入区；失败 → E_NO_EDITOR
  async paste(prompt, timeoutMs),    // 注入并回读校验；失败 → E_INPUT_INCOMPLETE
  async send(timeoutMs),             // 发送；失败 → E_SEND_DISABLED / E_NO_SEND_BUTTON
  async readAnswer({prompt, canary, timeoutMs, baseline}),  // 取答；失败 → E_TIMEOUT
  async close(),                     // 无论成败都会被调用（finally）
};
```

`runOnce(session, opts)` 的入参：

| 字段 | 必填 | 默认 | 说明 |
|---|---|---|---|
| `client` | 是 | — | 写进日志的客户端 id（不参与路由） |
| `prompt` | 是 | — | 注入正文；空串直接 `E_USAGE` |
| `canary` | 否 | `''` | `C-` + 4 位十六进制；给了就必须出现在回答里，否则 `E_TRUNCATED` |
| `expectJson` | 否 | `false` | 为真时要求正文含 `{"reviewer"`，只落 JSON 本体 |
| `timeoutMs` | 否 | 会话自带的 `spec.timeoutMs`，再回落 `240000` | 等回答的总预算。**不要写死**：qwenwork / qw_drive 在注册表里是 `300000`，调用方不传时就按它走；显式传参优先级最高 |
| `logPath` | 否 | `<cwd>/logs/adapters.jsonl`（`MOA_LOG_DIR` 可改） | 一行一 JSON |
| `op` / `attempt` | 否 | `'ask'` / `1` | 仅日志字段 |

`runWithRetry(makeSession, opts)`：`maxAttempts=2`、`backoffMs=600`、
只对 `E_TIMEOUT / E_EMPTY / E_NO_JSON / E_BUSY` 重试；鉴权、找不到按钮、配置缺失一律不重试（重试只会重复烧额度）。

## 4 超时

| 通道 | 默认 | 覆盖方式 | 备注 |
|---|---|---|---|
| qwenwork / qw_drive | 300 000 ms | `--timeout 秒`、`--timeout-ms` | 实测 P90≈80 s 的 qwen CLI 另算，见下 |
| qianwen / doubao-cdp / codex | 240 000 ms | 同上 | |
| cherry | 180 000 ms | 同上 | |
| HTTP（OpenAI 兼容） | 180 000 ms | `--timeout-ms` | 本地实测 Kimi 单轮 6–12 s，余量取 15× |
| `dispatch_cn --cli qwen` | 180 000 ms | `--timeout-ms` | 三次同题实测 29.4 / 74.0 / 80.3 s |

超时不是"等不到就返回"：CDP 侧超时先 `taskkill /T /F` 杀进程树，再等 2 s 硬闸（杀不掉也不无限等）；
HTTP 侧用 `AbortController` 主动 abort。**外挂调用方自己包一层时，超时必须 ≥ 120 s**，否则会被外层提前杀掉并误判成 `E_TIMEOUT`。

## 5 日志

`logs/adapters.jsonl`，字段固定 8 个：`ts,client,op,ms,rc,code,attempt,detail`（`ts` 为 UTC ISO）。
写日志失败**不改变裁决**——不能因为盘满就把成功的回答判成失败。

## 6 新增一个客户端，两条路

1. **不改代码**（推荐）：仓库根 `moa.config.json` 或 `%USERPROFILE%\.moa\config.json` 里加（后者覆盖前者，`MOA_CONFIG` 最高）
   `clients.<id> = { kind:"cdp", port:9555, editor:["textarea"], send:["button[aria-label*=\"发送\"]"], enterToSend:true, timeoutMs:120000, maxChars:6000 }`。
   已有 id 的字段会被覆盖（port/exe/editor/send/match/enterToSend/timeoutMs/maxChars）。
2. **写适配器**：只在"注入方式不是 insertText、或取答不是 body.innerText"时才需要。新文件放 `clients/`，
   从 `contract.mjs` 取码，写完在 `tests/run_tests.mjs` 里补至少一条假 session 用例（不许连真机做单测）。

## 7 禁止事项

- 不许在适配器里自造码或自造 rc（历史包袱：旧 `qw_drive` 的裸 `exit 1/2/3` 已作废）。
- 不许用 rc=1 表示业务失败；1 只留给适配器抛栈。
- 不许把"页面出现 JSON"当成功：canary + 连续两次长度稳定才算收完。
- 不许把上一轮答案当本轮答案：`send` 之前必须对 body 做快照，只认新长出来的那段。
- 不许为了过测试去放宽 `textMatched` 的三段锚（首锚 / 中锚 / 尾锚）。
## 8 非 CDP 通道与 2026-12-18 更新

- `kind:"dsh"`：DSH Desktop 本机 JSON-RPC bridge（TCP NDJSON）。端点/端口/token 从 `%USERPROFILE%\.dsh\agents-anywhere\bridge\endpoint.json` 现读；先 `initialize`，`catalog.listModels` + `listPermissions` 动态选（权限优先 read-only），`session.createAndStart` / `session.startTurn`，`session.getSnapshot` 取 `watermark.seq` 基线后的 assistant 条目，等 `turn.end`。会话名固定前缀 `moa-probe-*`，不碰用户已有会话。模块 `clients/dsh_jsonrpc.mjs`。
- `kind:"cdp" module:"doubao"`：豆包桌面 CDP。`open()` 先在 UI 点「新对话」再 attach；`protectedIds` 内会话只作点击来源、绝不注入；新对话开不出来抛 `E_NO_PAGE`。模块 `clients/doubao_cdp.mjs`。
- `kind:"cli" module:"codex"`：Codex CLI 非交互会话。stdin 传 prompt，走 `codex exec --json -o <tmp>`，取最终 `agent_message`；只读沙箱、ephemeral、不写会话历史。模块 `clients/codex_cli.mjs`。
- `kind:"webbridge"`：浏览器扩展桥（`GET http://127.0.0.1:10086/status` 探活）。本版只做探测，不实现发送会话（Kimi 网页未登录时发送必 `E_AUTH`）。
- 旧 `doubao` dispatch 占位与 `kimi` 桌面 CDP 9501 死通道已从注册表移除：豆包走 `doubao-cdp`，Kimi 走 `kimi-webbridge`；桌面启动统一走 `scripts/start-clients.ps1`（qwenwork / doubao / qianwen / cherry）。
- 新增 CDP 客户端一律先跑 `node clients/probe.mjs --client <id>`；`--ask` 默认不校验 JSON 回执，需要时加 `--expect-json`。
- 会话可提供 `snapshot()` 返回发送前的 `document.body.innerText` 基线；`readAnswer` 必须等「非生成中 + 长度连续稳定」，不允许只看提示词回声里的 canary 就判完成。
