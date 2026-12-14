# -*- coding: utf-8 -*-
r"""L2 抽样：由 task_id 决定，不由人决定。

规则（方案 v0.2 §4.4）：sha256(task_id) 十六进制前 8 位转十进制 mod 5 == 0 → HIT（必须送异族复核）
用法：
  python sample_lot.py T-20261211-04 [T-...]
输出：
  HIT/SKIP + 前8位 + mod 值，供任务单抬头贴原样输出。
"""
import hashlib
import sys


def judge(task_id: str):
    h = hashlib.sha256(task_id.encode("utf-8")).hexdigest()
    head8 = h[:8]
    n = int(head8, 16)
    mod = n % 5
    return ("HIT" if mod == 0 else "SKIP"), head8, mod


def main(argv):
    if not argv:
        print(__doc__)
        return 2
    rc = 0
    for t in argv:
        verdict, head8, mod = judge(t)
        print(f"{t}\t{verdict}\tsha256_head8={head8}\tmod5={mod}")
        # HIT 表示流程要求送审，不是错误；退出码恒 0
    return rc


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
