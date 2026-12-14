## 改了什么

<!-- 一句话。改了什么 git diff 里有，这里写为什么 -->

## 属于哪一层

- [ ] `clients/contract.mjs`（码表/重试/判读/注入判据）
- [ ] `clients/adapters.mjs` 或 `clients/http_openai.mjs`（某个通道怎么说话）
- [ ] `scripts/verify_receipt.mjs` / `docs/RECEIPT-SPEC.md`（回执字段）
- [ ] `scripts/ledger_chain.mjs`（签名链）
- [ ] `scripts/dispatch_cn.mjs` / `scripts/ask_http.mjs`（派活入口）
- [ ] 安装脚本 / 文档 / CI

## 自检（贴退出码，不贴全文）

```
node tests\run_tests.mjs                  -> rc=
node scripts\dispatch_cn.mjs --selftest    -> rc=
python scripts\pack_receipt.py --selftest  -> rc=
node bin\moa.mjs doctor                    -> rc=
```

## 是否新增/修改了负例

<!-- 新负例名是什么、先复现了什么现象。改码不补用例的 PR 会被打回 -->

## 是否影响已有码的 rc

<!-- 影响 = 破坏性变更，需要 MINOR/MAJOR 版本 + CHANGELOG 标注 -->

## 敏感信息自查

- [ ] 没有提交私钥 / 台账 / `receipts/` / `logs/` / `moa.config.json`
- [ ] PR 描述与截图里没有凭据、没有 raw 原文