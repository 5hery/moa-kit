# -*- coding: utf-8 -*-
r"""MOA 回执机检·发单辅助

生成派活方必填的三件套：task_id、canary、被审文件 sha256 快照，并吐出
  1) receipts\<task>.task.md   贴进任务单（canary + files 基准）
  2) receipts\<task>.json.tpl  回执骨架（reviewed 已填好，复核席只需补 verdict/blockers）

用法：
  python task_tool.py new --task-id T-20261211-01 --executor doubao --reviewer qwen \
      --files "C:\\path\\a.xlsx" "C:\\path\\b.md" [--raw-dir receipts]
"""
import argparse, hashlib, json, os, random, sys
from datetime import datetime

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
RCPT = os.path.join(ROOT, "receipts")


def sha256(p):
    h = hashlib.sha256()
    with open(p, "rb") as f:
        for b in iter(lambda: f.read(1 << 20), b""):
            h.update(b)
    return h.hexdigest()


def main():
    ap = argparse.ArgumentParser()
    sub = ap.add_subparsers(dest="cmd", required=True)
    n = sub.add_parser("new")
    n.add_argument("--task-id", required=True)
    n.add_argument("--executor", required=True)
    n.add_argument("--reviewer", required=True)
    n.add_argument("--author", default="maintainer")
    n.add_argument("--scope", default="full-text")
    n.add_argument("--files", nargs="+", required=True)
    a = ap.parse_args()

    if a.cmd != "new":
        ap.error("unknown cmd")

    miss = [f for f in a.files if not os.path.isfile(f)]
    if miss:
        sys.exit("文件不存在：" + "; ".join(miss))

    canary = "C-%04x" % random.randint(0, 0xFFFF)
    reviewed = {os.path.abspath(f): sha256(f) for f in a.files}
    os.makedirs(RCPT, exist_ok=True)
    raw_path = os.path.join(RCPT, f"{a.task_id}.raw.txt")

    tpl = {
        "reviewer": a.reviewer, "executor": a.executor, "author": a.author,
        "reviewer_kind": "external", "verdict": "PENDING",
        "blockers": [], "scope": a.scope, "canary": canary,
        "reviewed": reviewed,
        "run": {"task_id": a.task_id, "cli": a.reviewer, "raw_sha256": "待派活方实测后填"},
        "raw_path": raw_path,
    }
    tp = os.path.join(RCPT, f"{a.task_id}.json.tpl")
    with open(tp, "w", encoding="utf-8") as f:
        json.dump(tpl, f, ensure_ascii=False, indent=2)

    lines = [
        f"# 回执附页 {a.task_id}",
        "",
        f"- 生成时间：{datetime.now():%Y-%m-%d %H:%M}",
        f"- **canary：{canary}**（派活方登记，复核席只需回显，不许自造）",
        f"- author：{a.author}｜executor：{a.executor}｜reviewer：{a.reviewer}（必须异族）",
        f"- scope：{a.scope}",
        "",
        "| 被审文件（files 基准） | sha256 |",
        "|---|---|",
    ]
    for k, v in reviewed.items():
        lines.append(f"| `{k}` | `{v}` |")
    lines += [
        "",
        "回执骨架：`" + tp + "`",
        f"raw 落点：`{raw_path}`",
        "",
        "核放行：",
        "```",
        f'node scripts\\verify_receipt.mjs --receipt receipts\\{a.task_id}.json '
        f'--files "{",".join(reviewed.keys())}" --canary {canary} --task-id {a.task_id} --scope {a.scope} '
        "--roster config\\roster.json --require-external "
        "--ledger receipts\\ledger.json",
        "```",
    ]
    mp = os.path.join(RCPT, f"{a.task_id}.task.md")
    with open(mp, "w", encoding="utf-8") as f:
        f.write("\n".join(lines))

    print(f"task_id : {a.task_id}")
    print(f"canary  : {canary}")
    print(f"附页    : {mp}")
    print(f"骨架    : {tp}")
    for k, v in reviewed.items():
        print(f"  {v[:12]}…  {k}")


if __name__ == "__main__":
    main()
