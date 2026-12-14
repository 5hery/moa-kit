# 贡献指南

## 先跑一遍再动代码

```powershell
node tests\run_tests.mjs               # 期望 ALL PASS 66/66
node scripts\dispatch_cn.mjs --selftest # 期望 14/14
python scripts\pack_receipt.py --selftest # 期望 7/7
node bin\moa.mjs doctor                # 期望 exit 0
```

任何 PR 都要贴这四条的退出码。改了 `clients/`、`scripts/`、`tests/` 而没跑，直接打回。

## 改哪一层，动哪几个文件

| 想改的事 | 只改这里 | 不许碰 |
|---|---|---|
| 退出码、重试、判读、注入判据、回执抽取 | `clients/contract.mjs` | 各适配器里另写一套 |
| 某个客户端怎么点/怎么注入 | `clients/adapters.mjs` 的注册表 | `contract.mjs` 的码表 |
| 新增一个客户端（改端口/选择器就够） | `moa.config.json` 的 `clients` 段 | 不用改代码 |
| 回执字段 | `scripts/verify_receipt.mjs` + `docs/RECEIPT-SPEC.md` + 一条负例 | 只改文档不改码 |
| 台账签名链 | `scripts/ledger_chain.mjs` + 三类伪造用例 | 删掉 legacy 兼容 |

## 加一条测试的标准

1. 必须是**负例**或**回归**：先能复现问题，再谈修没修。
2. 单测不碰真机：用假 session（`tests/run_tests.mjs` 里的 `fake()`）与临时密钥目录（`DSH_KEY_DIR`）。
3. 真机结论只能写进 `docs/EVIDENCE.md`，并且带命令、时间、rc、`sha256`。

## 提交信息

```
<type>(<scope>): <一句话>
```
`type` ∈ `feat|fix|test|docs|chore`；`scope` 用目录名（`contract` / `adapters` / `verify` / `install` / `docs`）。
正文写"为什么"，不写"改了什么"——改了什么 `git diff` 里有。

## 不许做的事

- 提交私钥、台账、`receipts/`、`logs/`、`moa.config.json`。
- 为了让测试过而放宽 `textMatched` 的三段锚、或把负例改成期望值。
- 把 `dispatch_cn.mjs` 的 `0/2/3` 强行映射到 10–27 段（会丢信息）。
- 在 README 里把"端口在但没跑通"写成"已支持"。

## 许可证

本项目采用 **inbound = outbound**：提交的贡献按 Apache License 2.0 授权（与本仓库一致），无需另签 CLA。提交 PR 即表示你确认：①你有权提交该改动；②同意以 Apache-2.0 授权；③贡献中不含第三方受限代码。