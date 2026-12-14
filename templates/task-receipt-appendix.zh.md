# 任务单·回执附页（贴在任务单七项之后）

## A. 派活方填（发单时一次写死，之后不许改）

| 项 | 填写 |
|---|---|
| task_id | `T-YYYYMMDD-NN` |
| canary | `C-` + 4 位随机十六进制，例 `C-4f81` |
| 派活方（author） | maintainer |
| 施工席（executor） | doubao / codex |
| 复核席（reviewer） | qwen / codex（**必须与施工席异族**） |
| 被审文件（files 基准） | 全路径，逐条；发单时算一次 sha256 存这里 |
| 证人命令（witness） | 能跑出客观结果的命令，例 `python check_xlsx.py <文件>` |
| 上下文负载 | 本单预计读哪些事实卡/文件（例：`事实卡\02`＋参数卡 C7 附近）；只许写会真的打开的，不许写"全套" |

## B. 复核席填（回执，落 `receipts\<task_id>.json`）

七必填：`reviewer` / `executor` / `verdict` / `blockers` / `scope` / `canary` / `reviewed`
外加：`run{task_id, cli, raw_sha256}`、`raw_path`

- `verdict` 只认 `pass` / `fail` / `conditional`；`pass` 时 `blockers` 必须空数组。
- `conditional` 必须带 `conditions: []`。
- `fail` 必须带 5 键 `next_plan`：`root_cause`（一句话根因）/ `changes`（1–3 条）/ `witness_argv`（命中批准名单，首词不许 echo/true/tbd）/ `regression_scope` / `out_of_scope`。
- `raw` 原文里必须**同时**有 canary 和一份与回执逐键同值的 JSON，否则 `receipt_not_from_raw`。

## C. 主台核（不看声明只看 rc）

```
node scripts\verify_receipt.mjs --receipt receipts\T-xxx.json ^
  --files "文件1","文件2" --canary C-4f81 --task-id T-xxx --scope full-text ^
  --roster config\roster.json --require-external ^
  --ledger receipts\ledger.json
```

`rc=0` 才写进复核文件；`rc=4` 转人工；`rc=3` 按码回炉，回炉后**新 canary + 新 task_id**，旧回执作废不重试。

## D. 六项汇报与回执的对应（不能只交 md）

| 汇报六项 | 回执去哪 |
|---|---|
| 做了什么 | `executor` / `scope` |
| 产出文件 | `reviewed` |
| 逐条验收结论 | `verdict` / `blockers` |
| 拿不准 | `blockers` / `conditions` |
| 下一步 | `next_plan` |
| 目标对齐自查 | 由派活方在复核文件里记，不写进回执 |
