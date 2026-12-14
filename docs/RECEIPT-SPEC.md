# 回执规格（RECEIPT SPEC）

实现：`scripts/verify_receipt.mjs`（约 200 行，零依赖）。本文是该实现**对外承诺的字段契约**；
两者冲突时以代码为准，并同时改本文与 `tests/run_tests.mjs`。

## 1 顶层字段

| 字段 | 类型 | 必填 | 约束 |
|---|---|---|---|
| `reviewer` | string | 是 | 非空；必须与 `executor`/`author` **异族**（见 §5） |
| `executor` | string | 是 | 非空 |
| `verdict` | enum | 是 | `pass` \| `fail` \| `conditional` |
| `blockers` | string[] | 是 | `pass` 必须为空；`fail` 必须非空 |
| `scope` | enum | 是 | `abstract-only` \| `full-text` \| `partial` \| `all` |
| `canary` | string | 是 | 严格 `^C-[0-9a-f]{4}$`；空串、`C-xxxx`、`C-12` 一律拒 |
| `reviewed` | object | 是 | `{绝对路径: sha256}`，集合必须**恰好等于**派活方 `--files` |
| `conditions` | string[] | conditional 时必填 | 非空且每项非空串 |
| `author` | string | 否 | `--require-external` 时用于同族判定（缺省取 executor） |
| `reviewer_kind` | string | 否 | `--require-external` 时必须为 `external` |
| `second_reviewer` | string | 抽样命中时必填 | 不得与 author/executor/reviewer 任一相同 |
| `raw_path` | string | 是 | 被审原文落点，必须存在 |
| `run` | object | 是 | 见 §2 |

## 2 `run` 三键

| 键 | 约束 |
|---|---|
| `task_id` | 非空；命令行可用 `--task-id` 复核，不符即 `task_id_mismatch`（抽样桶由它派生，换号等于换桶） |
| `cli` | 非空；必须在名册 `cli`s 列表里（`run_cli_not_in_roster`） |
| `raw_sha256` | 必须等于 `raw_path` 实际 sha256（`raw_sha_mismatch`） |

## 3 raw 溯源（防"回执事后编的"）

1. `raw_path` 存在且可读，否则 `raw_missing` / `raw_unreadable`。
2. `raw_sha256` 与实际文件一致。
3. raw 正文里必须出现 `canary`（`raw_without_canary`）。
4. raw 里必须有可解析 JSON（先整体 `JSON.parse`，失败再取第一个 `{...}` 片段）。
5. 回执每个字段值必须与 raw JSON 里同名键**同值**（递归按键名排序后比较，故键序无关）；
   多键 `extra_key:*`、缺键 `missing:*` 都拒。`run` 内除 `raw_sha256` 外逐键比对。

这一节是"事后编造"的唯一闸：没有 raw、或 raw 里没有同一份结论，全部拒。

## 4 `reviewed` 与抽样

- 集合必须恰好覆盖 `--files`：少一条 `reviewed_not_covered`，多一条 `sampling_dodged:extra`（`--allow-extra` 可白名单）。
- 每条都要重算 sha256 与回执登记值一致（`reviewed_sha_mismatch` = 产物漂移，历史最高发的假绿）。
- 抽样：`bucket = parseInt(sha256(task_id)[0:8], 16) % 5`，`bucket === 0` 时必须有异族 `second_reviewer`。
  与 `scripts/sample_lot.py` 逐位同值（`tests/run_tests.mjs` 的 `bucket_golden` 用例钉住三组已知值）。

## 5 名册与异族

`config/roster.json` 是唯一判据：`families` 把别名映射到家族，`clis` 限定可用通道。
`--require-external` 打开后：`reviewer_kind` 必须是 `external`，且 reviewer 与 author 家族不同；
`second_reviewer` 也不得与两者同族。名册缺失即拒（`roster_required`），不静默降级成"牌子字符串随便填"。

## 6 `next_plan`（verdict=fail 必带，恰好 5 键）

```
root_cause        非空字符串
changes           1–3 条
witness_argv      非空数组；argv[0] 必须在 --witnesses 文件的 allowFirst 白名单里
regression_scope  非空字符串
out_of_scope      非空字符串
```

## 7 台账（重放防护 + 签名链）

- 记账键：`task_id::canary::filesDigest(--files)`；已存在即 `receipt_replayed`。
- **先记账再裁决**：失败尝试也入账（所以重放同一单第二次必然被拦）。
- 写行前先验整链：改正文 `entry_hash_mismatch`、换私钥重签 `bad_signature`、抽中间条 `prev_hash_mismatch`、
  连密钥目录一起换掉 `pub_anchor_mismatch`。
- 缺私钥不判死：降级 legacy（只验 `prev_hash` 与 `payload_sha`），stderr 打 `WARN code=E_NO_KEY`。
- 旧格式行（无 `fmt`/`sig`）按 legacy 计，尾部未锚定 → `legacy_tail_unanchored`（rc 仍 0 + WARN），写入前自动补 `anchor` 行。

## 8 退出码

| rc | 含义 | 处置 |
|---|---|---|
| 0 | `PASS`（verdict=pass 且全部检查通过） | 可入账 |
| 4 | 格式合规，但 verdict 是 `fail` / `conditional` | 转人工，不重试、不当放行 |
| 3 | 拒绝，带具体回炉码 | 按码回炉 |
| 2 | 用法错（参数非法） | 改命令，不算复核失败 |

永不返回 1：抛栈会被误读成"脚本坏了"，不是"结论不合格"。