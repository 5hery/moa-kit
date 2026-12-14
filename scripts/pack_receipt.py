# -*- coding: utf-8 -*-
r"""把千问页面原文里的回执 JSON 落成 raw + 回执（不改其内容一字）。

页面里 `json` 代码块不一定带 ``` 围栏（UI 自己渲染成 pretty JSON），所以按 `\{\s*"reviewer"` 的**最后一处** + 括号配平来抽。
抽取规则只在本文件实现一份；`qw_drive.mjs` 只判"页面上出现没出现"，不另写切片规则。
用法：
  python pack_receipt.py --task T-20261211-02 --page receipts/T-...qwen.txt --cli qwenwork
  python pack_receipt.py --selftest        # 抽取与 canary 闸门自测（不落盘）
"""
import argparse
import hashlib
import json
import os
import re

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
RCPT = os.path.join(ROOT, "receipts")
CANARY_RE = re.compile(r"^C-[0-9a-fA-F]{4}$")


def sha256(p):
    h = hashlib.sha256()
    with open(p, "rb") as f:
        for b in iter(lambda: f.read(1 << 20), b""):
            h.update(b)
    return h.hexdigest()


def extract_last_json(text):
    """取最后一处 `{ "reviewer"` 起的配平 JSON。容忍 pretty / 紧凑两种渲染。"""
    hits = [m.start() for m in re.finditer(r'\{\s*"reviewer"', text)]
    if not hits:
        raise SystemExit("页面里没找到回执 JSON")
    idx = hits[-1]
    depth, in_str, esc = 0, False, False
    for i in range(idx, len(text)):
        c = text[i]
        if in_str:
            if esc:
                esc = False
            elif c == "\\":
                esc = True
            elif c == '"':
                in_str = False
            continue
        if c == '"':
            in_str = True
        elif c == "{":
            depth += 1
        elif c == "}":
            depth -= 1
            if depth == 0:
                return text[idx:i + 1]
    raise SystemExit("JSON 没闭合")


def check_canary(canary):
    """canary 闸门：空串/占位符一律拒。空串会被 raw 里的空串"自证"，等于取消整条机制。"""
    if not CANARY_RE.match(canary):
        raise SystemExit(f"回执 canary 非法：{canary!r}（须 C- + 4 位十六进制；退回复核席重出，不许本脚本代填）")
    return canary


def selftest():
    cases = [
        ("pretty", 'noise\n{\n  "reviewer": "qwen",\n  "canary": "C-f6cd",\n  "reviewed": {"a": "b"}\n}\ntail'),
        ("tight", 'x {"reviewer":"qwen","canary":"C-0f94"} y'),
        ("last_wins", '{"reviewer":"sample","canary":"C-0000"}\n{"reviewer":"qwen","canary":"C-9a01"}'),
    ]
    bad = 0
    for name, text in cases:
        try:
            obj = json.loads(extract_last_json(text))
            want = {"pretty": "C-f6cd", "tight": "C-0f94", "last_wins": "C-9a01"}[name]
            ok = check_canary(str(obj.get("canary", ""))) == want
        except SystemExit:
            ok = False
        bad += 0 if ok else 1
        print(("PASS " if ok else "FAIL ") + "extract_" + name)

    for name, canary, want_ok in [("empty", "", False), ("short", "C-12", False), ("placeholder", "C-xxxx", False), ("good", "C-f6cd", True)]:
        try:
            check_canary(canary)
            ok = want_ok
        except SystemExit:
            ok = not want_ok
        bad += 0 if ok else 1
        print(("PASS " if ok else "FAIL ") + "canary_" + name)

    print(("ALL PASS 7/7" if not bad else f"FAILED {bad}/7"))
    return 0 if not bad else 1


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--task")
    ap.add_argument("--page")
    ap.add_argument("--cli", default="qwenwork")
    ap.add_argument("--selftest", action="store_true")
    a = ap.parse_args()
    if a.selftest:
        return selftest()
    if not a.task or not a.page:
        ap.error("--task 与 --page 必填（或 --selftest）")

    text = open(a.page, encoding="utf-8").read()
    raw_json_text = extract_last_json(text).strip()
    obj = json.loads(raw_json_text)
    canary = check_canary(str(obj.get("canary", "")))

    raw_path = os.path.join(RCPT, f"{a.task}.raw.txt")
    with open(raw_path, "w", encoding="utf-8") as f:
        f.write(f"canary: {canary}\n")
        f.write(raw_json_text)
        f.write("\n")

    receipt = dict(obj)
    receipt["run"] = {"task_id": a.task, "cli": a.cli, "raw_sha256": sha256(raw_path)}
    receipt["raw_path"] = raw_path
    rp = os.path.join(RCPT, f"{a.task}.json")
    with open(rp, "w", encoding="utf-8") as f:
        json.dump(receipt, f, ensure_ascii=False, indent=2)

    print("raw    :", raw_path)
    print("receipt:", rp)
    print("canary :", canary, "| verdict:", obj.get("verdict"))
    print("checks :", obj.get("checks"))
    print("files  :", list(obj.get("reviewed", {})))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())