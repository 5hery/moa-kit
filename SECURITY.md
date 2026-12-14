# 安全说明

## 这个包会碰到的敏感物

| 物 | 位置 | 是否入库 | 说明 |
|---|---|---|---|
| Ed25519 私钥 | `%USERPROFILE%\.dsh\keys\ledger_ed25519.key.pem` | **否**（`.gitignore` 全目录忽略） | 泄漏 = 别人能伪造台账行 |
| 机器级公钥锚 | `%USERPROFILE%\.dsh-anchor\pub_fp.txt` | **否** | 与密钥目录分离，防"连目录一起换掉再全链重签" |
| 台账 / 回执 / raw | `receipts/` | **否** | 含真实业务内容与被审文件哈希 |
| 通道凭据 | 各客户端自己的配置文件 | **否**（本包只按你给的路径读，不复制不落盘） | 例：`--key-json <file> --key-path a.b.c` |
| 本机配置 | `%USERPROFILE%\.moa\config.json` | **否** | 含 `pubPin` 与客户端 exe 绝对路径 |

## 已经做的防护

- 私钥不写进代码、不写进配置、不打印：`ledger_chain.mjs` 只在 `init` 时生成，输出只给指纹。
- 回执必须能追到 raw：raw 缺失/哈希不符/正文无 canary/字段与 raw 不同值，一律拒（`receipt_not_from_raw` 等）。
- 台账 `prev_hash` + 逐行签名：改正文、换钥重签、抽中间条、换目录重签，各有一条用例钉住。
- HTTP 通道：`Authorization` 头只在内存里拼，日志只落 `client/op/ms/rc/code/attempt/detail`，不落请求体与头。
  响应正文里的凭据不回显（`ask_http.mjs` 只输出 `detail` 前 200 字符）。
- CI 扫"被 git 跟踪的敏感路径"，命中即 fail。

## 你需要自己注意的

1. **别把 `moa.config.json` 提交上去**：里面有 exe 绝对路径与 `pubPin`。仓库只放 `moa.config.example.json`。
2. **别在 issue 里贴 raw 原文**：raw 是被审文件的全文或片段，可能是客户资料。要贴就贴 rc、code 与脱敏后的片段。
3. **`--key-json` 指向别人的应用配置**时，只取你指定的那一个键，别整份复制到仓库或临时文件。
4. 桌面客户端开着 `--remote-debugging-port` 期间，本机任何进程都能连上那个口并注入内容。**用完就关**。

## 报告漏洞

**渠道（按顺序用第一个可用的）**

1. GitHub 私密上报：仓库 `Security` 标签页 → `Advisories` → `Report a vulnerability`
   （`https://github.com/5hery/moa-kit/security/advisories/new`，与 `package.json` 的 `repository.url` 同源）。
   这是唯一保证不公开的渠道，请优先用它。
2. 若私密上报不可用（例如账号未开通该功能），开一个标题以 `[security]` 开头的 issue，**只写"存在某类问题、影响哪个子命令、用什么版本复现"**，
   不要贴利用细节、不要贴 raw 原文与凭据。

**响应约定**

- 7 天内确认收到，30 天内给出是否修复的判断；修复版本在 `CHANGELOG.md` 标注 `Security`。
- 允许公开披露的时点 = 修复版本发布后。在此之前请不要公开细节。
- 本包不设漏洞赏金。

**请一并提供**：`moa doctor` 输出、`git rev-parse --short HEAD`、复现命令、期望与实际退出码（`rc` + `code`）。
凭据、私钥、`receipts/`、`logs/`、`moa.config.json` 一律不要贴。

## 不构成的安全承诺

- 本包不校验被审文件"该不该被审"，只校验"审的是不是这一版、结论是不是这么写的"。
- `raw`、回执、`raw_sha256` 三者同出一人时，字段全过但实质没审——这是回执体系的共同上限，本包不假装解决。