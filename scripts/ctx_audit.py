#!/usr/bin/env python3
"""ctx_audit.py —— .dsh 上下文层体检（fail-loud）

用途：证明 context/ 这一层"在、不过期、不超预算、索引覆盖得住"。
退出码：0 全过；1 有 FAIL；2 用法错。

用法：
  python ctx_audit.py
  python ctx_audit.py --root <dsh 目录> --today 2026-12-20   # 时间维度复算
"""
import argparse
import hashlib
import json
import os
import re
import sys
from datetime import datetime, timedelta

CORE = [
    "context/POLICY.md",
    "context/交接-当前.md",
    "context/索引.md",
]
CARDS_DIR = "context/事实卡"
INDEX = "context/索引.md"
HANDOFF = "context/交接-当前.md"
RECEIPT_DIGEST = "orchestration/receipts/摘要.md"

rows = []
fails = []


def sha16(path):
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(65536), b""):
            h.update(chunk)
    return h.hexdigest()[:16]


def add(item, state, path, detail, root):
    rel = os.path.relpath(path, root) if path else ""
    try:
        size = os.path.getsize(path) if path and os.path.isfile(path) else ""
        mtime = (
            datetime.fromtimestamp(os.path.getmtime(path)).strftime("%Y-%m-%d %H:%M:%S")
            if path and os.path.isfile(path)
            else ""
        )
        h = sha16(path) if path and os.path.isfile(path) else ""
    except OSError:
        size, mtime, h = "", "", ""
    rows.append(
        {"item": item, "state": state, "file": rel, "bytes": size, "mtime": mtime, "sha16": h, "detail": detail}
    )
    if state == "FAIL":
        fails.append(f"{item}：{detail}")


def read_text(path):
    with open(path, "r", encoding="utf-8", errors="replace") as f:
        return f.read()


def main():
    ap = argparse.ArgumentParser()
    # 脚本位于 .dsh/orchestration/scripts/，默认根是 .dsh（context 在其下）
    ap.add_argument("--root", default=os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__)))))
    ap.add_argument("--max-card", type=int, default=1800)
    ap.add_argument("--max-handoff-days", type=int, default=7)
    ap.add_argument("--today", default=None, help="YYYY-MM-DD，用于时间维度复算")
    args = ap.parse_args()

    root = os.path.abspath(args.root)
    if not os.path.isdir(os.path.join(root, "context")):
        print(json.dumps({"verdict": "FAIL", "error": f"context 目录不存在: {root}"}, ensure_ascii=False, indent=2))
        return 2

    today = datetime.strptime(args.today, "%Y-%m-%d") if args.today else datetime.now()

    # 1. 核心件存在
    for rel in CORE:
        p = os.path.join(root, rel)
        if not os.path.isfile(p):
            add(rel, "FAIL", p, "核心件缺失", root)
        else:
            add(rel, "PASS", p, "在位", root)

    # 2. 事实卡：卡头三要素 + 单卡字节
    card_files = []
    cards_abs = os.path.join(root, CARDS_DIR)
    if os.path.isdir(cards_abs):
        card_files = sorted(
            os.path.join(cards_abs, n) for n in os.listdir(cards_abs) if n.lower().endswith(".md")
        )
    if not card_files:
        add(CARDS_DIR, "FAIL", cards_abs, "没有任何事实卡", root)
    for p in card_files:
        name = os.path.basename(p)
        size = os.path.getsize(p)
        text = read_text(p)
        head = "\n".join(text.splitlines()[:6])
        problems = []
        if "更新：" not in head:
            problems.append("卡头缺「更新：」")
        if "来源：" not in head:
            problems.append("卡头缺「来源：」")
        else:
            src = head.split("来源：", 1)[1].splitlines()[0]
            if "§" not in src and not re.search(r"第\s*\d+\s*行", src):
                problems.append("来源既无 § 也无行号")
        if size > args.max_card:
            problems.append(f"{size} 字节 > 上限 {args.max_card}")
        if problems:
            add(f"事实卡·{name}", "FAIL", p, "；".join(problems), root)
        else:
            add(f"事实卡·{name}", "PASS", p, f"{size}/{args.max_card} 字节，卡头齐", root)

    # 3. 索引覆盖 context 下全部 md（索引自身除外）
    idx_path = os.path.join(root, INDEX)
    if os.path.isfile(idx_path):
        idx_text = read_text(idx_path)
        missing = []
        for dirpath, _dirs, files in os.walk(os.path.join(root, "context")):
            for n in files:
                if not n.lower().endswith(".md"):
                    continue
                full = os.path.join(dirpath, n)
                if os.path.abspath(full) == os.path.abspath(idx_path):
                    continue
                if n not in idx_text:
                    missing.append(os.path.relpath(full, root))
        if missing:
            add("索引覆盖", "FAIL", idx_path, "未登记：" + "、".join(missing), root)
        else:
            add("索引覆盖", "PASS", idx_path, "context 下 md 全部已登记", root)

    # 4. 交接文档时效（到量交班纪律）
    hp = os.path.join(root, HANDOFF)
    if os.path.isfile(hp):
        m = datetime.fromtimestamp(os.path.getmtime(hp))
        age = (today - m).days
        if age > args.max_handoff_days:
            add("交接时效", "FAIL", hp, f"{age} 天未更新 > 上限 {args.max_handoff_days} 天（该交班没交）", root)
        else:
            add("交接时效", "PASS", hp, f"{age} 天前更新（≤{args.max_handoff_days}）", root)

    # 5. 回执摘要在位（历史回执的召回入口；决策历史归 AGENTS-细则 §4，本层不再单设摘要）
    rp = os.path.join(root, RECEIPT_DIGEST)
    if not os.path.isfile(rp):
        add("回执摘要", "FAIL", rp, "receipts/摘要.md 缺失（历史回执无法召回）", root)
    else:
        add("回执摘要", "PASS", rp, "在位", root)

    # 6. 总量预算（防再次膨胀）
    total = 0
    for dirpath, _d, files in os.walk(os.path.join(root, "context")):
        for n in files:
            total += os.path.getsize(os.path.join(dirpath, n))
    budget = 40 * 1024
    if total > budget:
        add("context 总量", "FAIL", os.path.join(root, "context"), f"{total} 字节 > 上限 {budget}", root)
    else:
        add("context 总量", "PASS", os.path.join(root, "context"), f"{total}/{budget} 字节", root)

    verdict = "PASS" if not fails else "FAIL"
    out = {
        "verdict": verdict,
        "root": root,
        "checked_at": datetime.now().astimezone().isoformat(timespec="seconds"),
        "rows": rows,
        "failures": fails,
    }
    print(json.dumps(out, ensure_ascii=False, indent=2))
    return 0 if verdict == "PASS" else 1


if __name__ == "__main__":
    sys.exit(main())