#!/usr/bin/env node
// Modified by moa-kit contributors (2026-12-14) from a2632093145/multi-model-orchestration -- see NOTICE for the change summary.
// verify_receipt.mjs — 回执最小参考校验器（零依赖，~200 行）
// 契约：docs/RECEIPT_SPEC.md。设计原则：**信任基准只取派活方传入的 --files**，不采信被审方自报的 reviewed 集合。
// 退出码：0 = 格式与结论均放行(verdict=pass)；4 = 格式合规但结论非 pass；3 = 拒绝；2 = 用法错误
// 3 与 1 的界线：输入不可用（文件读不到、canary 格式非法）一律 3 带拒绝码，永不抛栈（抛栈=1 会被误读成脚本坏了）
import { readFileSync, existsSync, statSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { loadKey, verifyChain, appendEntry } from './ledger_chain.mjs';

export const REQ = ['reviewer', 'executor', 'verdict', 'blockers', 'scope', 'canary', 'reviewed'];
export const CANARY_RE = /^C-[0-9a-f]{4}$/i;   // `C-` + 4 位十六进制（AGENTS-细则 §2.1；空串/占位符一律拒）
const SCOPES = new Set(['abstract-only', 'full-text', 'partial', 'all']);
const SAMPLE_MOD = 5;

export const sha256File = (p) => createHash('sha256').update(readFileSync(p)).digest('hex');
const absKey = (p) => {
  const r = resolve(String(p));
  return process.platform === 'win32' ? r.toLowerCase() : r;
};
const normHex = (s) => (typeof s === 'string' && /^[0-9a-f]{64}$/i.test(s) ? s.toLowerCase() : s);
const isPlainObj = (o) => o && typeof o === 'object' && !Array.isArray(o);
// 规范化副本：递归按键名排序。raw 与回执的键顺序由各自渲染器决定（千问页面是 pretty JSON），
// 不能拿 JSON.stringify 的文本顺序当"值不同"，否则键序一换就误判 receipt_not_from_raw
const canon = (v) => {
  if (Array.isArray(v)) return v.map(canon);
  if (isPlainObj(v)) {
    const o = {};
    for (const k of Object.keys(v).sort()) o[k] = canon(v[k]);
    return o;
  }
  return v;
};
const sameJSON = (a, b) => JSON.stringify(canon(a)) === JSON.stringify(canon(b));

// 文件指纹：按绝对路径排序后取各文件内容的 sha256，再整体 sha256（内容寻址，换目录同内容结果不变）
export function filesDigest(files) {
  const joined = files.slice().map(absKey).sort().map((f) => sha256File(f)).join('|');
  return createHash('sha256').update(joined).digest('hex');
}
// 记账用包装：读不到/读不了文件时不抛栈，交回 {ok:false,bad} 由调用方转 rc=3
export function tryFilesDigest(files) {
  try { return { ok: true, digest: filesDigest(files) }; }
  catch (e) { return { ok: false, bad: String((e && (e.path || e.message)) || e) }; }
}
// 抽样桶：唯一实现源 = sha256(task_id) 十六进制前 8 位转十进制 mod 5（方案 v0.2 §4.4）
// 与 scripts/sample_lot.py 逐位同值。基准取 task_id 而非文件指纹：抽样必须"先算后干"，开单时产物还不存在
export function samplingBucket(taskId) {
  const head8 = createHash('sha256').update(String(taskId)).digest('hex').slice(0, 8);
  return parseInt(head8, 16) % SAMPLE_MOD;
}

export function verifyReceipt(o) {
  const reject = (code, detail) => ({ code: 3, out: 'FAIL ' + code + (detail ? ' :: ' + detail : '') });
  const ok = (extra) => ({ code: 0, out: 'PASS ' + JSON.stringify(extra) });
  const soft = (extra) => ({ code: 4, out: 'NO-LAUNCH ' + JSON.stringify(extra) });

  let receipt;
  try { receipt = JSON.parse(readFileSync(o.receipt, 'utf8')); } catch { return reject('receipt_unreadable'); }

  // 1 七必填 + 类型 + 结论互斥
  for (const k of REQ) if (!(k in receipt)) return reject('missing_field:' + k);
  for (const k of ['reviewer', 'executor']) {
    if (typeof receipt[k] !== 'string' || !receipt[k].trim()) return reject('bad_type:' + k);
  }
  if (!['pass', 'fail', 'conditional'].includes(receipt.verdict)) return reject('bad_verdict:' + receipt.verdict);
  if (!Array.isArray(receipt.blockers)) return reject('bad_type:blockers');
  if (!isPlainObj(receipt.reviewed)) return reject('bad_type:reviewed');
  if (!SCOPES.has(receipt.scope)) return reject('bad_scope:' + receipt.scope);
  if (typeof receipt.canary !== 'string' || !CANARY_RE.test(receipt.canary)) {
    return reject('bad_canary:' + JSON.stringify(receipt.canary));   // 空串/占位符/自造写法的 canary 不许靠"raw 里有这串空串"混过
  }
  if (receipt.verdict === 'pass' && receipt.blockers.length) return reject('pass_with_blockers');
  if (receipt.verdict === 'fail' && !receipt.blockers.length) return reject('fail_without_blockers');
  if (receipt.verdict === 'conditional') {
    if (!Array.isArray(receipt.conditions) || !receipt.conditions.length
      || receipt.conditions.some((c) => typeof c !== 'string' || !c.trim())) return reject('conditional_without_conditions');
  }
  if (o.scope && o.scope !== receipt.scope) return reject('scope_mismatch');
  if (o.canary && o.canary !== receipt.canary) return reject('canary_mismatch');

  // 2 run 三键
  const run = receipt.run;
  if (!isPlainObj(run)) return reject('missing_field:run');
  if (typeof run.task_id !== 'string' || !run.task_id.trim()) return reject('missing_field:run.task_id');
  // 派活方可从命令行复核 task_id（抽样桶由 task_id 派生，被审方换号就等于换桶）
  if (o.taskId && String(o.taskId) !== run.task_id) return reject('task_id_mismatch:' + run.task_id);
  if (typeof run.cli !== 'string' || !run.cli.trim()) return reject('run_cli_missing');
  if (!run.raw_sha256) return reject('missing_field:run.raw_sha256');

  // 3 raw 溯源（存在 + 哈希 + canary + 全键同值）
  if (!receipt.raw_path || !existsSync(receipt.raw_path)) return reject('raw_missing');
  const rawText = readFileSync(receipt.raw_path, 'utf8');
  if (normHex(run.raw_sha256) !== normHex(sha256File(receipt.raw_path))) return reject('raw_sha_mismatch');
  if (!rawText.includes(receipt.canary)) return reject('raw_without_canary');
  let rawJson = null;
  try { rawJson = JSON.parse(rawText); } catch {
    const m = rawText.match(/\{[\s\S]*\}/);
    if (m) { try { rawJson = JSON.parse(m[0]); } catch {} }
  }
  if (!rawJson) return reject('receipt_not_from_raw:no_json_in_raw');
  for (const k of Object.keys(receipt)) {
    if (k === 'run' || k === 'raw_path') continue;
    if (!(k in rawJson)) return reject('receipt_not_from_raw:missing:' + k);
    if (!sameJSON(receipt[k], rawJson[k])) return reject('receipt_not_from_raw:' + k);
  }
  for (const k of Object.keys(rawJson)) {
    if (k === 'run') continue;
    if (!(k in receipt)) return reject('receipt_not_from_raw:extra_key:' + k);
  }
  if (isPlainObj(rawJson.run)) {
    for (const k of Object.keys(run)) {
      if (k === 'raw_sha256') continue;
      if (!sameJSON(run[k], rawJson.run[k])) return reject('receipt_not_from_raw:run.' + k);
    }
    for (const k of Object.keys(rawJson.run)) {
      if (k === 'raw_sha256') continue;
      if (!(k in run)) return reject('receipt_not_from_raw:run_extra_key:' + k);
    }
  }

  // 4 reviewed：集合必须**恰好等于** --files（多一条=躲抽样；少一条=漏覆盖）
  if (!o.files || !o.files.length) return reject('files_required');
  const want = [...new Set(o.files.map(absKey))].sort();
  const got = [...new Set(Object.keys(receipt.reviewed).map(absKey))].sort();
  for (const f of want) if (!got.includes(f)) return reject('reviewed_not_covered:' + f);
  const allowExtra = (o.allowExtra || []).map(absKey);
  for (const f of got) {
    if (want.includes(f)) continue;
    if (!allowExtra.includes(f)) return reject('sampling_dodged:extra:' + f);
  }
  for (const [rawKey, rawSha] of Object.entries(receipt.reviewed)) {
    const k = absKey(rawKey);
    if (!existsSync(k)) return reject('reviewed_file_missing:' + k);
    if (!statSync(k).isFile()) return reject('reviewed_not_a_file:' + k);
    let fileSha;
    try { fileSha = sha256File(k); }
    catch (e) { return reject('reviewed_unreadable:' + k, String((e && e.code) || e)); }
    if (normHex(fileSha) !== normHex(rawSha)) return reject('reviewed_sha_mismatch:' + k);
  }

  // 5 抽样（基准 = run.task_id，由派活方在开单时写死；桶只由 sha256(task_id) 算，调用方关不掉）
  const bucket = samplingBucket(run.task_id);
  if (bucket === 0) {
    const second = receipt.second_reviewer;
    if (!second || typeof second !== 'string') return reject('sampled_needs_second_reviewer');
    const trio = [receipt.author, receipt.executor, receipt.reviewer]
      .filter(Boolean).map((s) => String(s).trim().toLowerCase());
    if (trio.includes(second.trim().toLowerCase())) return reject('second_reviewer_not_distinct');
  }

  // 6 名册与异族（名册必传：缺即拒，不静默降级为"牌子字符串随便填"）
  if (!o.roster || !existsSync(o.roster)) return reject('roster_required');
  const roster = JSON.parse(readFileSync(o.roster, 'utf8'));
  const familyOf = (name) => {
    const n = String(name || '').trim().toLowerCase();
    for (const [fam, aliases] of Object.entries(roster.families || {})) {
      if ((aliases || []).map((x) => String(x).toLowerCase()).includes(n)) return fam;
    }
    return null;
  };
  const clis = (roster.clis || []).map((c) => String(c).toLowerCase());
  if (clis.length && !clis.includes(run.cli.toLowerCase())) return reject('run_cli_not_in_roster:' + run.cli);
  if (o.requireExternal) {
    if (receipt.reviewer_kind !== 'external') return reject('reviewer_not_external');
    const author = receipt.author || receipt.executor;
    const fa = familyOf(author), fr = familyOf(receipt.reviewer);
    if (!fr) return reject('unknown_seat_family:' + receipt.reviewer);
    if (!fa) return reject('unknown_seat_family:' + author);
    if (fa === fr) return reject('reviewer_same_family');
    const fs2 = receipt.second_reviewer ? familyOf(receipt.second_reviewer) : null;
    if (receipt.second_reviewer && (!fs2 || [fa, fr].includes(fs2))) return reject('second_reviewer_same_family');
  }

  // 7 next_plan（fail 必带 5 键；witness 走批准名单白名单）
  if (receipt.verdict === 'fail') {
    const np = receipt.next_plan;
    if (!isPlainObj(np)) return reject('fail_without_next_plan');
    const need = ['root_cause', 'changes', 'witness_argv', 'regression_scope', 'out_of_scope'];
    if (Object.keys(np).sort().join(',') !== need.slice().sort().join(',')) return reject('next_plan_bad_keys');
    for (const k of ['root_cause', 'regression_scope', 'out_of_scope']) {
      if (typeof np[k] !== 'string' || !np[k].trim()) return reject('next_plan_bad_' + k);
    }
    if (!Array.isArray(np.changes) || np.changes.length < 1 || np.changes.length > 3) return reject('next_plan_bad_changes');
    if (!Array.isArray(np.witness_argv) || !np.witness_argv.length) return reject('next_plan_bad_witness_argv');
    if (!o.witnesses || !existsSync(o.witnesses)) return reject('witnesses_required');
    const wl = JSON.parse(readFileSync(o.witnesses, 'utf8'));
    const first = String(np.witness_argv[0]).trim().toLowerCase();
    if (!(wl.allowFirst || []).map((x) => String(x).toLowerCase()).includes(first)) {
      return reject('next_plan_witness_not_approved:' + first);
    }
  }

  // 8 重放（键 = task_id::canary::filesDigest(--files)）；先记账再裁决，失败尝试也记账
  // 台账同时是签名链：写行前先验整链，链断即拒（改正文/换私钥/抽中间条都在这里拦）
  const dg = tryFilesDigest(want);
  if (!dg.ok) return reject('files_unreadable', dg.bad);
  const lkey = [run.task_id, receipt.canary, dg.digest].join('::');
  const ledgerPath = o.ledger || '.receipt-ledger.json';
  let ledger = {};
  const key = loadKey();
  let chainPre = null;
  if (existsSync(ledgerPath)) {
    try { ledger = JSON.parse(readFileSync(ledgerPath, 'utf8')); }
    catch { return reject('ledger_unreadable:' + ledgerPath); }
    if (!ledger || typeof ledger !== 'object' || Array.isArray(ledger)) return reject('ledger_unreadable:not_object');
    chainPre = verifyChain(ledger, { key });
    if (chainPre.status === 'fail') return reject('ledger_chain_broken:' + chainPre.code, chainPre.detail);
    // 未锚定的 legacy 尾：不判死，但必须喊出来（rc 仍 0，计数进 summary）
    if (chainPre.code === 'legacy_tail_unanchored') {
      console.error('WARN code=legacy_tail_unanchored :: ' + chainPre.detail + '；本次写入前会补 anchor 行锚定');
    }
    if (ledger[lkey]) return reject('receipt_replayed', JSON.stringify(ledger[lkey]));
  }
  if (!key.ok) console.error('WARN code=' + (key.code || 'E_NO_KEY') + ' :: 未签名记账（降级 legacy），密钥目录 ' + (key.detail || ''));
  const ap = appendEntry(ledger, key, { key: lkey, at: new Date().toISOString(), verdict: receipt.verdict, reviewer: receipt.reviewer });
  try { writeFileSync(ledgerPath, JSON.stringify(ledger, null, 1)); }
  catch { return reject('ledger_unwritable:' + ledgerPath); }
  const chainAfter = verifyChain(ledger, { key });

  const summary = {
    verdict: receipt.verdict, bucket, reviewer: receipt.reviewer, files: want.length,
    chain: {
      status: chainAfter.status, signed: chainAfter.signed, legacy: chainAfter.legacy, code: chainAfter.code,
      legacy_tail_at_check: chainPre ? chainPre.legacy_tail : 0,
      anchors_added: ap.anchored_rows || 0,
      fp: key.ok ? key.fp : null,
      wrote: key.ok ? 'signed' : 'legacy',
    },
  };
  return receipt.verdict === 'pass' ? ok(summary) : soft(summary);
}

// ---- CLI ----
function main(argv) {
  const VALUE = new Set(['receipt', 'files', 'canary', 'scope', 'roster', 'witnesses', 'ledger', 'allow-extra', 'task-id']);
  const FLAGS = new Set(['require-external']);
  const o = { files: [], requireExternal: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--') || a.includes('=')) return die2('bad_arg:' + a);
    const n = a.slice(2);
    if (VALUE.has(n)) {
      if (argv[i + 1] === undefined) return die2('bad_arg:' + a);
      const v = argv[++i];
      if (n === 'files') o.files.push(...v.split(',').map((s) => s.trim()).filter(Boolean));
      else if (n === 'allow-extra') o.allowExtra = [...(o.allowExtra || []), ...v.split(',').map((s) => s.trim()).filter(Boolean)];
      else if (n === 'task-id') o.taskId = v;
      else o[n] = v;
    } else if (FLAGS.has(n)) o.requireExternal = true;
    else return die2('bad_arg:' + a);
  }
  if (!o.receipt) return die2('missing --receipt');
  const r = verifyReceipt(o);
  console.log(r.out);
  return r.code;
}
function die2(m) { console.error('FAIL bad_arg ' + m); return 2; }

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  process.exit(main(process.argv.slice(2)));
}
