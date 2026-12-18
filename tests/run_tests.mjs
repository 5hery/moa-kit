#!/usr/bin/env node
// Modified by moa-kit contributors (2026-12-14) from a2632093145/multi-model-orchestration -- see NOTICE for the change summary.
// tests/run_tests.mjs — 校验器负例集（零依赖）。全过才说明契约可执行。
import { mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { samplingBucket, tryFilesDigest } from '../scripts/verify_receipt.mjs';
import { initKey, appendEntry, appendAnchor, writeAnchor, fingerprint } from '../scripts/ledger_chain.mjs';

// 自定位：从仓库任意目录跑都能用（CI 与 npm test 都靠这条），不再依赖 cwd
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const T = join(ROOT, 'tests', '_tmp');
rmSync(T, { recursive: true, force: true });
mkdirSync(T, { recursive: true });
// 签名链用例要真签名，但私钥绝不进仓库：测试用临时密钥目录（DSH_KEY_DIR 覆盖默认 %USERPROFILE%\.dsh\keys）。
// 三方锚定（代码 pin / 密钥目录 / 外盘锚）在测试里同样走真实代码路径，只是三个来源都指向临时目录：
//   pin 用 DSH_PUB_PIN 覆盖成临时密钥指纹，外盘锚用 DSH_ANCHOR_FILE 指到 tests/_tmp/anchor。
process.env.DSH_KEY_DIR = join(T, 'keys');
const TESTKEY = initKey(process.env.DSH_KEY_DIR);
process.env.DSH_PUB_PIN = TESTKEY.fp;
process.env.DSH_ANCHOR_FILE = join(T, 'anchor', 'pub_fp.txt');
writeAnchor(TESTKEY);
const sha = (p) => createHash('sha256').update(readFileSync(p)).digest('hex');
const write = (p, s) => { writeFileSync(p, s); return p; };
const CANARY = 'C-4f81';   // 与契约一致：C- + 4 位十六进制（旧值 C-test01 本身不合法）
const TARGET = write(join(T, 'a.mjs'), 'export const x = 1;\n');
const EXTRA = write(join(T, 'b.mjs'), 'export const y = 2;\n');

const ROSTER = write(join(T, 'roster.json'), JSON.stringify({
  clis: ['channel-a'],
  families: { famA: ['code-x', 'code-y', 'code-z'], famB: ['audit-x'], famC: ['audit-second'] },
}));
const WITNESSES = write(join(T, 'witnesses.json'), JSON.stringify({ allowFirst: ['node'] }));

let seq = 0;
function makeReceipt(over = {}, patchRaw = null) {
  const r = {
    reviewer: 'audit-x', executor: 'code-x', author: 'code-x', reviewer_kind: 'external',
    verdict: 'pass', blockers: [], scope: 'full-text', canary: CANARY,
    reviewed: { [TARGET]: sha(TARGET) },
    run: { task_id: 'T-' + (++seq), cli: 'channel-a', raw_sha256: '' },
    raw_path: join(T, 'raw.txt'),
    ...over,
  };
  const emitRaw = () => {
    const p = {};
    for (const k of Object.keys(r)) {
      if (k === 'run' || k === 'raw_path') continue;
      p[k] = r[k];
    }
    p.run = { ...r.run, raw_sha256: undefined };
    const text = JSON.stringify(patchRaw ? patchRaw(p) : p);
    write(r.raw_path, text);
    r.run.raw_sha256 = sha(r.raw_path);
    return text;
  };
  emitRaw();
  const bucket = samplingBucket(r.run.task_id);   // 桶由 task_id 派生，与 scripts/sample_lot.py 同值
  if (bucket === 0 && !r.second_reviewer) {
    r.second_reviewer = 'audit-second';
    emitRaw();
  }
  return r;
}
// 按当前 r 重写 raw（用于"撤掉某字段"这类只在断言前才成立的构造）
function rawFrom(r, transform = (p) => p) {
  const p = {};
  for (const k of Object.keys(r)) {
    if (k === 'run' || k === 'raw_path') continue;
    p[k] = r[k];
  }
  p.run = { ...r.run };
  delete p.run.raw_sha256;
  write(r.raw_path, JSON.stringify(transform(p)));
  r.run.raw_sha256 = sha(r.raw_path);
  return r;
}
function runXt(receipt, { files = [TARGET], flags = [], noWitness = true, noRoster = false, taskId = null, ledger = null, env = null } = {}) {
  const rp = write(join(T, 'r.json'), JSON.stringify(receipt));
  const extra = noWitness ? [] : ['--witnesses', WITNESSES];
  const roster = noRoster ? [] : ['--roster', ROSTER];
  const tid = taskId ? ['--task-id', taskId] : [];
  const res = spawnSync(process.execPath, [join(ROOT, 'scripts', 'verify_receipt.mjs'), '--receipt', rp,
    '--files', files.join(','), '--canary', CANARY, '--ledger', ledger || join(T, 'ledger.json'),
    ...roster, ...extra, ...tid, ...flags], { encoding: 'utf8', env: env ? { ...process.env, ...env } : process.env });
  return { code: res.status, out: ((res.stdout || '') + (res.stderr || '')).trim() };   // WARN 在 stderr，也是判据的一部分
}
const cases = [];
function chk(name, want, wantCode, fn) {
  const r = fn();
  const ok = r.code === want && (!wantCode || r.out.includes(wantCode));
  cases.push({ name, ok, code: r.code, out: r.out.split('\n')[0] });
}

chk('pass_baseline', 0, 'PASS', () => runXt(makeReceipt()));
chk('not_pass_exit4', 4, 'NO-LAUNCH', () => runXt(makeReceipt({ verdict: 'conditional', conditions: ['x'] })));
chk('conditional_no_conditions', 3, 'conditional_without_conditions', () => runXt(makeReceipt({ verdict: 'conditional' })));
chk('pass_with_blockers', 3, 'pass_with_blockers', () => runXt(makeReceipt({ blockers: ['x'] })));
chk('bad_scope', 3, 'bad_scope', () => runXt(makeReceipt({ scope: 'everything' })));
chk('sha_mismatch', 3, 'reviewed_sha_mismatch', () => {
  const tamper = write(join(T, 'c.mjs'), 'export const z = 3;\n');
  const digest = sha(tamper);
  write(tamper, 'export const z = 999;\n');   // 回执之后被改动 → 产物漂移
  return runXt(makeReceipt({ reviewed: { [tamper]: digest } }), { files: [tamper] });
});
chk('not_covered', 3, 'reviewed_not_covered', () => runXt(makeReceipt(), { files: [TARGET, EXTRA] }));
chk('sampling_dodged_extra', 3, 'sampling_dodged', () => {
  const r = makeReceipt({ reviewed: { [TARGET]: sha(TARGET), [EXTRA]: sha(EXTRA) } });
  return runXt(r, { files: [TARGET] });   // 回执多报一条，抽样的 files 基准不变
});
chk('raw_without_canary', 3, 'raw_without_canary', () => runXt(makeReceipt({}, (p) => ({ ...p, canary: 'nope' }))));
chk('raw_missing_key', 3, 'receipt_not_from_raw', () => runXt(makeReceipt({}, (p) => { delete p.reviewer_kind; return p; })));
chk('raw_changed_verdict', 3, 'receipt_not_from_raw:verdict', () => runXt(makeReceipt({}, (p) => ({ ...p, verdict: 'fail' }))));
chk('not_external', 3, 'reviewer_not_external', () => runXt(makeReceipt({ reviewer_kind: 'builtin' }), { flags: ['--require-external'] }));
chk('same_family', 3, 'reviewer_same_family', () => runXt(makeReceipt({ reviewer: 'code-y', author: 'code-z' }), { flags: ['--require-external'] }));
chk('cli_out_of_roster', 3, 'run_cli_not_in_roster', () => runXt(makeReceipt({ run: { task_id: 'T-x1', cli: 'channel-z', raw_sha256: '' } })));
chk('fail_without_next_plan', 3, 'fail_without_next_plan', () => runXt(makeReceipt({ verdict: 'fail', blockers: ['b'] }), { noWitness: false }));
chk('fail_without_witnesses', 3, 'witnesses_required', () => runXt(makeReceipt({ verdict: 'fail', blockers: ['b'], next_plan: {
  root_cause: 'x', changes: ['c'], witness_argv: ['node', 't.mjs'], regression_scope: 'y', out_of_scope: 'z' } })));
chk('witness_not_approved', 3, 'next_plan_witness_not_approved', () => runXt(makeReceipt({ verdict: 'fail', blockers: ['b'], next_plan: {
  root_cause: 'x', changes: ['c'], witness_argv: ['echo', 'hi'], regression_scope: 'y', out_of_scope: 'z' } }), { noWitness: false }));

chk('roster_required', 3, 'roster_required', () => runXt(makeReceipt(), { noRoster: true }));
chk('raw_extra_key', 3, 'receipt_not_from_raw:extra_key', () => runXt(makeReceipt({}, (p) => ({ ...p, ghost_note: 'raw 里有、回执里没有' }))));
chk('allow_extra_ok', 0, 'PASS', () => runXt(makeReceipt({ reviewed: { [TARGET]: sha(TARGET), [EXTRA]: sha(EXTRA) } }),
  { files: [TARGET], flags: ['--allow-extra', EXTRA] }));
chk('allow_extra_still_guards', 3, 'sampling_dodged', () => runXt(makeReceipt({ reviewed: { [TARGET]: sha(TARGET), [EXTRA]: sha(EXTRA) } }),
  { files: [TARGET], flags: ['--allow-extra', join(T, 'other.mjs')] }));

const replay = makeReceipt();
chk('first_use_ok', 0, 'PASS', () => runXt(replay));
chk('replay_blocked', 3, 'receipt_replayed', () => runXt(replay));
chk('ledger_corrupt', 3, 'ledger_unreadable', () => {
  write(join(T, 'ledger.json'), '{oops');
  const r = runXt(makeReceipt());
  write(join(T, 'ledger.json'), '{}');   // 台账全用例共用，造完坏账要复原，否则后续用例连带失败
  return r;
});

// ---- 缺陷回归用例（2026-12-13 修 5 个真缺陷时补，各自钉住一条） ----
// ② canary 格式：空串/短形不许靠"raw 里也有空串"过关
chk('canary_empty', 3, 'bad_canary', () => runXt(makeReceipt({ canary: '' })));
chk('canary_bad_shape', 3, 'bad_canary', () => runXt(makeReceipt({ canary: 'C-12' })));
chk('canary_placeholder', 3, 'bad_canary', () => runXt(makeReceipt({ canary: 'C-xxxx' })));

// ③ 键序：pretty JSON 与紧凑 JSON 同值不同序，不得判 receipt_not_from_raw
chk('raw_key_order_ok', 0, 'PASS', () => runXt(makeReceipt({}, (p) => {
  const o = {}; for (const k of Object.keys(p).reverse()) o[k] = p[k]; return o;
})));
chk('raw_nested_key_order_ok', 0, 'PASS', () => runXt(
  makeReceipt({ reviewed: { [TARGET]: sha(TARGET), [EXTRA]: sha(EXTRA) } }, (p) => ({
    ...p, reviewed: Object.fromEntries(Object.entries(p.reviewed).reverse()),
  })), { files: [TARGET, EXTRA] }));

// ① 抽样桶：task_id 派生，且必须与 scripts/sample_lot.py 同值
// 金标值来自 `python scripts/sample_lot.py T-10 T-20261211-02 T-20261211-04`
chk('bucket_golden', 0, null, () => {
  const got = ['T-10', 'T-20261211-02', 'T-20261211-04'].map(samplingBucket).join(',');
  const want = '0,3,1';
  return { code: got === want ? 0 : 3, out: 'bucket=' + got + ' want=' + want };
});
chk('bucket_hit_needs_second', 3, 'sampled_needs_second_reviewer', () => {
  const r = makeReceipt({ run: { task_id: 'T-10', cli: 'channel-a', raw_sha256: '' } });
  delete r.second_reviewer;          // makeReceipt 补过，这里撤掉以复现"命中却没二席"
  rawFrom(r);
  return runXt(r);
});
chk('task_id_mismatch', 3, 'task_id_mismatch', () => runXt(makeReceipt(), { taskId: 'T-9999' }));
chk('task_id_match_ok', 0, 'PASS', () => {
  const r = makeReceipt();
  return runXt(r, { taskId: r.run.task_id });
});

// ④ 读不到文件：一律 rc=3 带拒绝码，不许抛栈变 rc=1
chk('files_dir_rc3', 3, 'reviewed_not_a_file', () => runXt(makeReceipt({ reviewed: { [T]: 'a'.repeat(64) } }), { files: [T] }));
chk('files_missing_rc3', 3, 'reviewed_file_missing', () => {
  const gone = join(T, 'gone.mjs');
  return runXt(makeReceipt({ reviewed: { [gone]: 'b'.repeat(64) } }), { files: [gone] });
});
chk('digest_unreadable_guard', 0, 'ok', () => {
  const r = tryFilesDigest([join(T, 'definitely-missing.mjs')]);
  return { code: r.ok ? 3 : 0, out: 'ok=' + r.ok + ' bad=' + String(r.bad).slice(-40) };
});

// ---- 客户端适配层用例（2026-12-13 商业化六门禁：码表/判读/重试/日志） ----
// 全用假 session 注入，不碰真机；真机结论由 clients/probe.mjs 实跑记录，二者不互相冒充。
const CL = await import('../clients/contract.mjs');
const LOGP = join(T, 'adapters.jsonl');
const fake = (over = {}) => ({
  open: async () => true, focus: async () => true, paste: async () => 10, send: async () => true,
  readAnswer: async () => '正文 C-4f81 {"reviewer":"audit-x"}', close: async () => {},
  ...over,
});
const boom = (code) => async () => { const e = new Error(code); e.code = code; throw e; };
async function achk(name, wantCode, fn) {
  let r;
  try { r = await fn(); } catch (e) { r = { code: 'E_CRASH', rc: 1, detail: String(e && e.message) }; }
  const wantRc = CL.CODES[wantCode] ? CL.CODES[wantCode].rc : 0;
  const ok = r.code === wantCode && r.rc === wantRc;
  cases.push({ name, ok, code: r.rc, out: r.code + ' ' + (r.detail || '').slice(0, 40) });
}
const ask = (over, opts = {}) => CL.runOnce(fake(over), { client: 'qwenwork', op: 'test', prompt: 'p', canary: '', timeoutMs: 50, logPath: LOGP, ...opts });

// 码表本体：唯一 rc=1 只留给 E_CRASH；其余码 rc 互不相同
cases.push((() => {
  const rows = Object.entries(CL.CODES);
  const rc1 = rows.filter(([k, v]) => v.rc === 1 && k !== 'E_CRASH').map(([k]) => k);
  const dupes = rows.map(([, v]) => v.rc).filter((v, i, a) => a.indexOf(v) !== i);
  const ok = rc1.length === 0 && dupes.length === 0 && CL.CODES.E_CRASH.rc === 1;
  return { name: 'codes_rc_unique', ok, code: ok ? 0 : 3, out: 'onlyCrash1=' + (rc1.length === 0) + ' dupes=' + dupes.join('/') };
})());
cases.push((() => {
  const ok = CL.isKnownCode('E_AUTH') && !CL.isKnownCode('E_NOPE') && CL.rcOf('E_NOPE') === 26 && CL.allCodes().length === Object.keys(CL.CODES).length;
  return { name: 'code_unknown_guard', ok, code: ok ? 0 : 3, out: 'rcOf(NOPE)=' + CL.rcOf('E_NOPE') };
})());

// 判读：每条错误文案落到自己的码，不合并成 rc=1
cases.push((() => {
  const t = [['请先登录后再发送', 'E_AUTH'], ['模型未就绪，请稍后再试', 'E_MODEL_NOT_READY'], ['额度已用尽', 'E_MODEL_NOT_READY'],
    ['正在生成中，请等待', 'E_BUSY'], ['', 'E_EMPTY'],
    ['出错了，如果没有配置 API 密钥，请前往设置 > 模型提供商中配置密钥', 'E_AUTH'],
    ['{"message": "Connection error.", "cause": {"stack": "TypeError"}}', 'E_AUTH']];
  const got = t.map(([s, w]) => (CL.classify(s, {}) === w ? '' : `${s}=>${CL.classify(s, {})}≠${w}`)).filter(Boolean);
  return { name: 'classify_codes', ok: got.length === 0, code: got.length ? 3 : 0, out: got.join(';') };
})());
cases.push((() => {
  const ok = CL.classify('含 canary C-4f81 {"reviewer":"audit-x"}', { canary: 'C-4f81', expectJson: true }) === 'OK'
    && CL.classify('没有 canary 的回显', { canary: 'C-4f81' }) === 'E_TRUNCATED'
    && CL.classify('有 C-4f81 但没有 JSON', { canary: 'C-4f81', expectJson: true }) === 'E_NO_JSON';
  return { name: 'classify_trunc_json', ok, code: ok ? 0 : 3, out: 'canary/截断/无JSON 三分支' };
})());
cases.push((() => {
  const r = CL.lastReviewerJson('前言\n{\n  "reviewer": "audit-x",\n  "canary": "C-4f81"\n}\n尾巴');
  const ok = r && JSON.parse(r).reviewer === 'audit-x';
  return { name: 'extract_pretty_json', ok, code: ok ? 0 : 3, out: r ? r.replace(/\s+/g, ' ').slice(0, 40) : 'null' };
})());
// 2026-12-14 回归：长正文里"提到"错误码不算错误。Kimi 评审正文含 E_BUSY/上一轮/额度，曾被判成 rc=24。
cases.push((() => {
  const long = '评审意见：正文里会出现 E_BUSY、上一轮、额度已用尽这些字样，但它们只是引用，不是页面状态。'.repeat(9) + ' C-4f81';
  const got = CL.classify(long, { canary: 'C-4f81' });
  const shortBusy = CL.classify('正在生成中，请等待', {});
  const shortAuth = CL.classify('请先登录后再发送', {});
  const ok = got === 'OK' && shortBusy === 'E_BUSY' && shortAuth === 'E_AUTH' && long.length > CL.SHORT_LIMIT;
  return { name: 'classify_long_mentions_codes', ok, code: ok ? 0 : 3, out: `long=${got} shortBusy=${shortBusy} shortAuth=${shortAuth} len=${long.length}` };
})());

// 韧性：每类失败注入都回自己的码，且会话被关闭
let closed = 0;
const closable = (over) => fake({ close: async () => { closed++; }, ...over });
const askC = (over) => CL.runOnce(closable(over), { client: 'qwenwork', op: 'test', prompt: 'p', canary: '', timeoutMs: 50, logPath: LOGP });
await achk('inject_no_editor', 'E_NO_EDITOR', () => askC({ focus: boom('E_NO_EDITOR') }).then((r) => (closed++, r)));
await achk('inject_no_send_button', 'E_NO_SEND_BUTTON', () => askC({ send: boom('E_NO_SEND_BUTTON') }).then((r) => (closed++, r)));
await achk('inject_send_disabled', 'E_SEND_DISABLED', () => askC({ send: boom('E_SEND_DISABLED') }).then((r) => (closed++, r)));
await achk('inject_auth_page', 'E_AUTH', () => askC({ readAnswer: async () => '登录已失效，请重新登录' }).then((r) => (closed++, r)));
await achk('inject_empty', 'E_EMPTY', () => askC({ readAnswer: async () => '' }).then((r) => (closed++, r)));
await achk('inject_timeout', 'E_TIMEOUT', () => askC({ readAnswer: boom('E_TIMEOUT') }).then((r) => (closed++, r)));
await achk('ok_path', 'OK', () => askC({}).then((r) => (closed++, r)));
cases.push((() => {
  const ok = closed >= 7;
  return { name: 'session_always_closed', ok, code: ok ? 0 : 3, out: 'closed=' + closed + '/7' };
})());

// 重试上限：E_TIMEOUT 只重试到 RETRY.maxAttempts，不许无限打
cases.push(await (async () => {
  let attempts = 0;
  const r = await CL.runWithRetry(() => fake({ readAnswer: async () => { attempts++; const e = new Error('t'); e.code = 'E_TIMEOUT'; throw e; } }),
    { client: 'qwenwork', op: 'retry', prompt: 'p', timeoutMs: 20, logPath: LOGP });
  const ok = r.code === 'E_TIMEOUT' && attempts === CL.RETRY.maxAttempts && r.attempt === CL.RETRY.maxAttempts && CL.shouldRetry('E_TIMEOUT', 1) && !CL.shouldRetry('E_AUTH', 1);
  return { name: 'retry_cap', ok, code: ok ? 0 : 3, out: `attempts=${attempts}/${CL.RETRY.maxAttempts} reported=${r.attempt} authNotRetried=${!CL.shouldRetry('E_AUTH', 1)}` };
})());

// 可观测：日志每行都是合法 JSON 且字段固定，可机器检索
cases.push((() => {
  const lines = readFileSync(LOGP, 'utf8').trim().split('\n').filter(Boolean);
  const bads = lines.filter((l) => {
    try { const o = JSON.parse(l); return CL.LOG_FIELDS.some((f) => !(f in o)) || Object.keys(o).length !== CL.LOG_FIELDS.length; } catch { return true; }
  });
  const ok = lines.length >= 8 && bads.length === 0;
  return { name: 'log_schema', ok, code: ok ? 0 : 3, out: `lines=${lines.length} bad=${bads.length}` };
})());

// ---- 台账签名链用例（2026-12-13 P1 转正：Ed25519 + 逐行 prev_hash） ----
// 三类伪造各钉一条：改正文 / 换私钥重签 / 抽中间条；外加"旧格式 legacy 不判死"一条。
const L2 = join(T, 'chain_sig.json'), L3 = join(T, 'chain_key.json'),
  L4 = join(T, 'chain_drop.json'), L5 = join(T, 'chain_legacy.json');
const rdJson = (p) => JSON.parse(readFileSync(p, 'utf8'));
const wrJson = (p, o) => write(p, JSON.stringify(o, null, 1));

chk('chain_sign_write', 0, '"wrote":"signed"', () => runXt(makeReceipt(), { ledger: L2 }));
chk('chain_tamper_body', 3, 'ledger_chain_broken:entry_hash_mismatch', () => {
  const g = rdJson(L2); const ks = Object.keys(g);
  g[ks[ks.length - 1]].verdict = 'fail';        // 改正文：结论被从 pass 改成 fail，签名不再匹配
  wrJson(L2, g);
  return runXt(makeReceipt(), { ledger: L2 });
});
chk('chain_wrong_key', 3, 'ledger_chain_broken:bad_signature', () => {
  const first = runXt(makeReceipt(), { ledger: L3 });
  if (first.code !== 0) return first;            // 落一条真签名行做靶子
  const g = rdJson(L3); const k = Object.keys(g)[0]; const e = g[k];
  const other = initKey(join(T, 'keys2'));       // 另一把私钥
  const forged = {};
  appendEntry(forged, other, { key: k, at: e.at, verdict: e.verdict, reviewer: e.reviewer });
  wrJson(L3, { [k]: forged[k] });                // 伪造行签名自洽、prev_hash 也一致，但公钥不是本地钉住的那把
  return runXt(makeReceipt(), { ledger: L3 });
});
chk('chain_drop_middle', 3, 'ledger_chain_broken:prev_hash_mismatch', () => {
  for (let i = 0; i < 3; i++) {
    const r = runXt(makeReceipt(), { ledger: L4 });
    if (r.code !== 0) return r;
  }
  const g = rdJson(L4); const ks = Object.keys(g);
  delete g[ks[1]];                               // 抽掉中间那条：第 3 条的 prev_hash 指向已消失的第 2 条
  wrJson(L4, g);
  return runXt(makeReceipt(), { ledger: L4 });
});
chk('chain_legacy_compat', 0, 'PASS', () => {
  // 老台账条目（无 fmt / 无 sig）必须能继续用，不判死，并在 chain 里标 legacy
  wrJson(L5, { 'T-old::C-4f81::deadbeef': { at: '2026-12-11T00:00:00.000Z', verdict: 'pass', reviewer: 'audit-x' } });
  const r = runXt(makeReceipt(), { ledger: L5 });
  const legacyOk = r.out.includes('"legacy":1');
  return { code: legacyOk ? r.code : 3, out: r.out.split('\n')[0] };
});

// ---- 三方公钥锚定用例（2026-12-13 修残余风险②：整目录替换 + 全链重签） ----
chk('chain_swap_dir_resign', 3, 'pub_anchor_mismatch', () => {
  const L6 = join(T, 'chain_swap.json');
  const r1 = runXt(makeReceipt(), { ledger: L6 });
  if (r1.code !== 0) return r1;
  // 连密钥目录一起换掉，并用新钥把已有行全部重签 —— 整链自洽，旧逻辑（只比本地公钥）会放行
  const dir2 = join(T, 'keys_swapped');
  const k2 = initKey(dir2);
  const rebuilt = {};
  for (const [k, e] of Object.entries(rdJson(L6))) {
    appendEntry(rebuilt, k2, { key: k, at: e.at, verdict: e.verdict, reviewer: e.reviewer });
  }
  wrJson(L6, rebuilt);
  const selfConsistent = Object.values(rebuilt).every((e) => e.fmt === 'ed25519-v1' && e.pub_hex === k2.pub_hex);
  const r = runXt(makeReceipt(), { ledger: L6, env: { DSH_KEY_DIR: dir2 } });
  if (!selfConsistent) return { code: 0, out: 'FORGERY_NOT_SELF_CONSISTENT' };
  return r;
});

// ---- legacy 尾锚定用例（2026-12-13 修残余风险③：末行 legacy 无后继不可检测） ----
chk('legacy_tail_bare_warn', 0, 'legacy_tail_unanchored', () => {
  const L7 = write(join(T, 'chain_tail.json'), JSON.stringify({
    'T-old::C-4f81::aa': { at: '2026-12-11T00:00:00.000Z', verdict: 'pass', reviewer: 'audit-x' },
  }));
  return runXt(makeReceipt(), { ledger: L7 });
});
chk('legacy_tail_anchored', 0, 'PASS', () => {
  const L8 = join(T, 'chain_tail2.json');
  const g = { 'T-old2::C-4f81::bb': { at: '2026-12-11T00:00:00.000Z', verdict: 'pass', reviewer: 'audit-x' } };
  appendAnchor(g, TESTKEY, { note: 'test anchor' });     // 与 CLI `resign-legacy` 同一函数
  wrJson(L8, g);
  const r = runXt(makeReceipt(), { ledger: L8 });
  const noWarn = !r.out.includes('legacy_tail_unanchored');
  return { code: noWarn ? r.code : 3, out: r.out.split('\n')[0] + (noWarn ? '' : ' STILL_UNANCHORED') };
});
cases.push((() => {
  // resign-legacy 迁移命令本身可用：裸 legacy 台账 → 追加 anchor 行 → 验链不再报未锚定
  const L9 = write(join(T, 'chain_resign.json'), JSON.stringify({
    'T-old3::C-4f81::cc': { at: '2026-12-11T00:00:00.000Z', verdict: 'pass', reviewer: 'audit-x' },
    'T-old4::C-4f81::dd': { at: '2026-12-11T00:00:00.000Z', verdict: 'fail', reviewer: 'audit-x' },
  }));
  const res = spawnSync(process.execPath, [join(ROOT, 'scripts', 'ledger_chain.mjs'), 'resign-legacy', '--ledger', L9], { encoding: 'utf8' });
  const v = spawnSync(process.execPath, [join(ROOT, 'scripts', 'ledger_chain.mjs'), 'verify', '--ledger', L9], { encoding: 'utf8' });
  const ok = res.status === 0 && /"anchored":2/.test(res.stdout) && v.status === 0 && !/legacy_tail_unanchored/.test(v.stdout);
  return { name: 'resign_legacy_cli', ok, code: ok ? 0 : 3, out: (res.stdout || '').trim().slice(0, 60) + ' | ' + (v.stdout || '').trim().slice(0, 60) };
})());

// ---- 注入判据用例（2026-12-13 补尾锚：钉住"单次插入截尾"与"旧判据假阳性"） ----
// 长文本按实测形态造：4985 字编号清单；实测中 innerText 会因 <ol><li> 少 3 字（4985→4982），
// 单次 insertText 在约 4947 字处截尾（首锚在、尾锚不在）。
const mkLong = () => {
  let s = '';
  for (let i = 1; s.length < 4985; i++) s += `${i}. 第${i}项检查点，结论同上。\n`;
  return s.slice(0, 4985);
};
const WANT = mkLong();
const oldJudge = (got, want) => {      // 旧判据（长度 + 首锚）——留着当反例
  const n = (x) => String(x).replace(/\s+/g, '');
  const g = n(got), m = n(want);
  return g.length >= Math.floor(m.length * 0.95) && g.includes(m.slice(0, 24));
};
cases.push((() => {
  const trunc = WANT.slice(0, 4947);          // 截尾：只丢尾巴
  const marker = WANT.replace('13.', '');     // 列表序号不进 innerText：去掉一处（避开中点 24 字窗口）→ 4982
  const ok = oldJudge(trunc, WANT) === true && CL.textMatched(trunc, WANT) === false
    && CL.textMatched(marker, WANT) === true && marker.length === 4982;
  return { name: 'text_tail_anchor', ok, code: ok ? 0 : 3, out: `trunc old=${oldJudge(trunc, WANT)} new=${CL.textMatched(trunc, WANT)} marker=${marker.length}/${WANT.length}` };
})());
cases.push((() => {
  const residual = WANT.slice(0, 600) + 'Z'.repeat(4400);   // 长度够、开头 24 字相同、尾巴完全不同（残留草稿形态）
  const ok = oldJudge(residual, WANT) === true && CL.textMatched(residual, WANT) === false;
  return { name: 'text_residual_guard', ok, code: ok ? 0 : 3, out: `len=${residual.length} old=${oldJudge(residual, WANT)} new=${CL.textMatched(residual, WANT)}` };
})());

// ---- 尾锚退化用例（2026-12-13 修残余风险④：≤40 字退化、截断落在末 40 字内、中部截断不设防） ----
const mkPlain = (n) => { let s = ''; for (let i = 0; s.length < n; i++) s += String.fromCharCode(0x4e00 + (i % 400)); return s.slice(0, n); };
cases.push((() => {
  // ① 30 字短提示词被截 1 字：固定 40 字尾锚退化成整串，旧逻辑只看长度+首锚 → 漏
  const w = '一二三四五六七八九十甲乙丙丁戊己庚辛壬癸子丑寅卯辰巳午未申酉';
  const g = w.slice(0, 29);
  const ok = w.length === 30 && oldJudge(g, w) === true && CL.textMatched(g, w) === false;
  return { name: 'text_short30_cut1', ok, code: ok ? 0 : 3, out: `len=${w.length} got=${g.length} old=${oldJudge(g, w)} new=${CL.textMatched(g, w)}` };
})());
cases.push((() => {
  // ② 末尾被截 20 字（400 字里）：长度仍 ≥95%、首锚在 → 旧逻辑放行，新判据必须拦
  const w = mkPlain(400);
  const g = w.slice(0, 380);
  const ok = w.length === 400 && oldJudge(g, w) === true && CL.textMatched(g, w) === false;
  return { name: 'text_tail_cut20', ok, code: ok ? 0 : 3, out: `got=${g.length}/${w.length} old=${oldJudge(g, w)} new=${CL.textMatched(g, w)}` };
})());
cases.push((() => {
  // ③ 中部被截 30 字（600 字里）：首尾都在，只有中锚能发现
  const w = mkPlain(600);
  const g = w.slice(0, 300) + w.slice(330);
  const ok = g.length === 570 && oldJudge(g, w) === true && CL.textMatched(g, w) === false;
  return { name: 'text_mid_cut30', ok, code: ok ? 0 : 3, out: `got=${g.length}/${w.length} old=${oldJudge(g, w)} new=${CL.textMatched(g, w)}` };
})());

cases.push(await (async () => {
  // ④ 回归（评审 P1-1）：runOnce 不传 timeoutMs 时必须跟随会话 spec.timeoutMs，
  //    而不是写死 240000——否则 300000 的 qwenwork 长任务会被提前判 E_TIMEOUT。
  let seen = 0;
  const s = fake({ spec: { timeoutMs: 300000 }, readAnswer: async (o) => { seen = o.timeoutMs; return 'ok'; } });
  const r = await CL.runOnce(s, { client: 'qwenwork', op: 'test', prompt: 'p', logPath: LOGP });
  const ok = r.code === 'OK' && seen === 300000;
  return { name: 'runOnce_timeout_follows_spec', ok, code: r.rc, out: `seen=${seen} code=${r.code}` };
})());

cases.push(await (async () => {
  // ⑤ 回归：显式传入必须优先于 spec（覆盖场景），spec 缺失时回落 240000
  const a = await CL.runOnce(fake({ spec: { timeoutMs: 300000 } }), { client: 'x', op: 'test', prompt: 'p', timeoutMs: 1234, logPath: LOGP })
    .then((r) => r.code === 'OK');
  let seen = 0;
  await CL.runOnce(fake({ spec: undefined, readAnswer: async (o) => { seen = o.timeoutMs; return 'ok'; } }), { client: 'x', op: 'test', prompt: 'p', logPath: LOGP });
  const ok = a && seen === 240000;
  return { name: 'runOnce_timeout_priority', ok, code: ok ? 0 : 3, out: `explicit=${a} fallback=${seen}` };
})());

cases.push(await (async () => {
  // ⑥ 回归（两位评审都点过"五个/六个"）：HTTP 会话必须六个方法齐全。
  //    runOnce 的 finally 无条件调 close()，少一个就是 TypeError + 连接不释放。
  const HTTP = await import('../clients/http_openai.mjs');
  const s = HTTP.makeHttpSession({ baseUrl: 'https://example.invalid/v1', apiKey: 'x', model: 'm' });
  const want = ['open', 'focus', 'paste', 'send', 'readAnswer', 'close'];
  const miss = want.filter((m) => typeof s[m] !== 'function');
  const ok = miss.length === 0;
  return { name: 'http_session_six_methods', ok, code: ok ? 0 : 3, out: `missing=${miss.join(',') || 'none'}` };
})());

cases.push(await (async () => {
  // ⑦ 2026-12-16 四条真通道接入 + 2026-12-18 清理旧死通道/补 qianwen、cherry、codex
  const AD = await import('../clients/adapters.mjs');
  const want = ['dsh', 'doubao-cdp', 'kimi-webbridge', 'qwenwork', 'qianwen', 'cherry', 'codex'];
  const missing = want.filter((id) => !AD.CLIENTS[id]);
  const runnerOk = ['dsh', 'doubao-cdp', 'qwenwork', 'qianwen', 'cherry'].every((id) => {
    const s = AD.makeRunner(id);
    return ['open', 'focus', 'paste', 'send', 'snapshot', 'readAnswer', 'close'].every((m) => typeof s[m] === 'function');
  });
  let usage = '';
  try { AD.makeRunner('nodispatch'); } catch (e) { usage = e.code || ''; }
  const ok = missing.length === 0 && runnerOk && usage === 'E_CLIENT_UNKNOWN'
    && AD.CLIENTS['doubao-cdp'].module === 'doubao'
    && AD.CLIENTS.codex.kind === 'cli'
    && !AD.CLIENTS.doubao && !AD.CLIENTS.kimi
    && /agents-anywhere/.test(AD.CLIENTS.dsh.endpointFile);
  return { name: 'channel_registry_runners', ok, code: ok ? 0 : 3, out: `missing=${missing.join(',') || 'none'} runner=${runnerOk} usage=${usage}` };
})());

cases.push(await (async () => {
  // ⑧ 账号额度提示（千问办公 2026-12-16 实测文案）要判 E_MODEL_NOT_READY，且长正文不误判
  const c1 = CL.classify('积分已耗尽：您当前周期的剩余积分已经耗尽，可以选择升级订阅计划或充值积分。', {});
  const c2 = CL.classify('积分已耗尽'.repeat(100) + '正常回答正文', {});
  const ok = c1 === 'E_MODEL_NOT_READY' && c2 !== 'E_MODEL_NOT_READY';
  return { name: 'classify_quota_short_only', ok, code: ok ? 0 : 3, out: `short=${c1} long=${c2}` };
})());

cases.push(await (async () => {
  // ⑨ CdpSession 的契约 send() 不再和底层 CDP RPC 重名（2026-12-16 修：runOnce 的 send(tmo) 会把数字当 method 发出去）
  const AD = await import('../clients/adapters.mjs');
  const s = AD.makeCdpSession('qwenwork');
  const ok = typeof s.send === 'function' && typeof s.sendMsg === 'function' && typeof s.cdp === 'function'
    && typeof s.busy === 'function' && typeof s.snapshot === 'function';
  return { name: 'cdp_session_send_not_shadowed', ok, code: ok ? 0 : 3, out: `send=${typeof s.send} cdp=${typeof s.cdp} busy=${typeof s.busy}` };
})());

const bad = cases.filter((c) => !c.ok);
for (const c of cases) console.log((c.ok ? 'PASS ' : 'FAIL ') + c.name.padEnd(26) + 'rc=' + c.code + '  ' + c.out);
console.log(bad.length ? 'FAILED ' + bad.length + '/' + cases.length : 'ALL PASS ' + cases.length + '/' + cases.length);
process.exit(bad.length ? 1 : 0);
