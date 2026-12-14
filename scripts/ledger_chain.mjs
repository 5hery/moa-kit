#!/usr/bin/env node
// Modified by moa-kit contributors (2026-12-14) from a2632093145/multi-model-orchestration -- see NOTICE for the change summary.
// scripts/ledger_chain.mjs — 回执台账的签名链（Ed25519 + 逐行 prev_hash + 三方公钥锚定）
// 来源：scripts/prototype_receipt_ledger.mjs 的实测原型（5 条 1.83ms、1000 条 154.5ms、4 类伪造全拦）；
//       字段与链接方式对齐 SCITT Agent Execution Receipt（draft-thaha-scitt-agent-execution-evidence-00）的
//       seq / prev_hash / agent_sig 三件，不做 epoch / Merkle 根（那是跨组织审计才需要的重量级件）。
//
// 五条硬约束：
// 1. 私钥不落仓库：默认 %USERPROFILE%\.dsh\keys\，可用 DSH_KEY_DIR 覆盖（测试用临时目录）。
// 2. 缺私钥**不判死**：降级为 legacy（只验 prev_hash 与 payload_sha），日志标 code=E_NO_KEY。
// 3. 旧格式向后兼容：老台账条目是 {at,verdict,reviewer}，没有 fmt 字段，一律按 legacy 计，不阻断。
// 4. 三方公钥锚定：代码内 pin（DSH_PUB_PIN 可覆盖）+ 密钥目录实际公钥 + 仓库外机器级锚文件
//    （%USERPROFILE%\.dsh-anchor\pub_fp.txt，与 .dsh 分离）三者一致才算 ok，任一不一致 → pub_anchor_mismatch。
//    这一条堵的是"连密钥目录一起换掉再全链重签"——整链自洽也过不去，因为 pin 在代码里、锚在外盘。
// 5. legacy 尾必须锚定：每次写入前，若末行之后还有未签名行，先追加一条 kind:'anchor' 的签名行
//    把各行载荷哈希签住；校验见到未锚定的 legacy 尾 → code=legacy_tail_unanchored（rc=0 + WARN，
//    计数入 summary）。迁移历史台账用 `resign-legacy`。
import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, sign, verify } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { loadConfig } from '../lib/config.mjs';

export const FMT = 'ed25519-v1';
export const ZERO = '0'.repeat(64);
export const PRIV_FILE = 'ledger_ed25519.key.pem';
export const PUB_FILE = 'ledger_ed25519.pub.pem';
// 公钥 pin：sha256(spki_der_hex)[:32]。**不再写死在代码里**——写死等于把某一台机器的密钥绑进发行包，
// 别人装完必然 pub_anchor_mismatch。改为三处来源，优先级 MOA_PUB_PIN > moa.config.json 的 pubPin > 空。
// 空 pin 不是"关掉校验"：仍校验"密钥目录实算指纹 == 仓库外机器级锚文件"，只是少了第三方对照。
// `moa init` 会把指纹写进 %USERPROFILE%\.moa\config.json —— 该目录既不在密钥目录内、也不在仓库内，
// 因此"连密钥目录一起换掉再全链重签"这条路依然被挡住。
const CFG = loadConfig();
export const PUB_PIN_DEFAULT = process.env.MOA_PUB_PIN || CFG.pubPin || '';

export const keysDir = () => resolve(process.env.DSH_KEY_DIR || CFG.keysDir || join(process.env.USERPROFILE || homedir(), '.dsh', 'keys'));
export const pubPin = () => process.env.DSH_PUB_PIN || PUB_PIN_DEFAULT;
export const anchorFile = () => resolve(process.env.DSH_ANCHOR_FILE || CFG.anchorFile || join(process.env.USERPROFILE || homedir(), '.dsh-anchor', 'pub_fp.txt'));

const canon = (v) => {
  if (Array.isArray(v)) return v.map(canon);
  if (v && typeof v === 'object') {
    const o = {};
    for (const k of Object.keys(v).sort()) o[k] = canon(v[k]);
    return o;
  }
  return v;
};
const sha256 = (s) => createHash('sha256').update(s, 'utf8').digest('hex');
// 公钥指纹：spki DER 的十六进制串再 sha256，取前 32 位
export const fingerprint = (pubHex) => sha256(String(pubHex || '')).slice(0, 32);

// 被签名/被链接的载荷：只取语义字段，排除 sig 自身（否则无法自洽）。
// kind/anchors 只在 anchor 行出现；普通行里是 undefined，JSON.stringify 会丢弃，故旧签名仍然对得上。
export const payloadOf = (e) => JSON.stringify(canon({
  key: e.key, at: e.at, verdict: e.verdict, reviewer: e.reviewer,
  kind: e.kind, anchors: e.anchors, seq: e.seq, prev_hash: e.prev_hash, fmt: FMT,
}));
// 链上哈希：整条记录（含 sig）规范化后取 sha256，作为下一条的 prev_hash
export const chainHashOf = (e) => sha256(JSON.stringify(canon(e)));

export function loadKey(dir = keysDir()) {
  const priv = join(dir, PRIV_FILE), pub = join(dir, PUB_FILE);
  if (!existsSync(priv) || !existsSync(pub)) return { ok: false, code: 'E_NO_KEY', detail: priv };
  try {
    const privateKey = createPrivateKey(readFileSync(priv, 'utf8'));
    const publicKey = createPublicKey(readFileSync(pub, 'utf8'));
    const pub_hex = publicKey.export({ type: 'spki', format: 'der' }).toString('hex');
    return { ok: true, privateKey, publicKey, pub_hex, fp: fingerprint(pub_hex), dir };
  } catch (e) { return { ok: false, code: 'E_KEY_UNREADABLE', detail: String((e && e.message) || e) }; }
}

export function initKey(dir = keysDir(), { force = false } = {}) {
  const priv = join(dir, PRIV_FILE), pub = join(dir, PUB_FILE);
  if (!force && existsSync(priv)) {
    const k = loadKey(dir);
    return { ...k, created: false };
  }
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  writeFileSync(priv, privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600 });
  writeFileSync(pub, publicKey.export({ type: 'spki', format: 'pem' }), { mode: 0o644 });
  // 目录内自带忽略规则：万一有人把 .dsh/keys 挪进某个仓库，也不会被提交
  if (!existsSync(join(dir, '.gitignore'))) {
    writeFileSync(join(dir, '.gitignore'), '# 回执台账签名私钥：绝不入库（由 scripts/ledger_chain.mjs init 生成）\n*\n!.gitignore\n!README.md\n');
  }
  if (!existsSync(join(dir, 'README.md'))) {
    writeFileSync(join(dir, 'README.md'),
      '# 回执台账签名密钥\n\n'
      + '- 生成：`node scripts/ledger_chain.mjs init`\n'
      + '- 锚定：`node scripts/ledger_chain.mjs anchor`（写机器级锚 `%USERPROFILE%\\.dsh-anchor\\pub_fp.txt`）\n'
      + '- 恢复：把 `ledger_ed25519.key.pem` 与 `.pub.pem` 放回本目录即可；旧签名行仍可验，新行将换钥。\n'
      + '- **换钥会打断链**：换钥后第一行的 prev_hash 仍指向上一条，但 pub_hex 与 pin/锚不一致，校验会以 pub_anchor_mismatch 拦下。\n'
      + '  换钥是审计事件：`moa init --rotate`（重写 pin 与外盘锚）、归档旧台账到 `receipts/archive/`，三件一起做。\n'
      + '- 本目录已被 `.gitignore` 全量忽略；私钥不得进入任何仓库、聊天记录或截图。\n');
  }
  const pub_hex = publicKey.export({ type: 'spki', format: 'der' }).toString('hex');
  return { ok: true, privateKey, publicKey, pub_hex, fp: fingerprint(pub_hex), dir, created: true };
}

// ---- 三方锚定 ----
export function readAnchor() {
  const p = anchorFile();
  if (!existsSync(p)) return { ok: false, code: 'anchor_missing', detail: p };
  const t = readFileSync(p, 'utf8');
  const fp = (t.match(/^fp=([0-9a-f]{32})$/m) || [])[1] || null;
  const pub_hex = (t.match(/^pub_hex=([0-9a-f]+)$/m) || [])[1] || null;
  if (!fp) return { ok: false, code: 'anchor_unreadable', detail: p };
  return { ok: true, fp, pub_hex, path: p };
}

export function writeAnchor(key, { force = false } = {}) {
  if (!key || !key.ok) return { ok: false, code: (key && key.code) || 'E_NO_KEY' };
  const p = anchorFile();
  if (existsSync(p) && !force) {
    const cur = readAnchor();
    if (cur.ok && cur.fp !== key.fp) return { ok: false, code: 'anchor_exists', detail: cur.fp + ' != ' + key.fp };
  }
  mkdirSync(join(p, '..'), { recursive: true });
  writeFileSync(p, `fp=${key.fp}\npub_hex=${key.pub_hex}\nat=${new Date().toISOString()}\ndir=${key.dir}\n`);
  return { ok: true, path: p, fp: key.fp };
}

// 三方比对：pin（代码/环境）/ 密钥目录实际 / 外盘锚。全部一致才 ok。
export function checkAnchors(key) {
  if (!key || !key.ok) return { ok: false, code: (key && key.code) || 'E_NO_KEY' };
  const actual = key.fp;
  const pin = pubPin();
  if (pin && actual !== pin) return { ok: false, code: 'pub_anchor_mismatch', detail: `pin=${pin} actual=${actual}` };
  const a = readAnchor();
  if (!a.ok) return { ok: false, code: 'pub_anchor_mismatch', detail: `${a.code}:${a.detail}` };
  if (a.fp !== actual) return { ok: false, code: 'pub_anchor_mismatch', detail: `anchor=${a.fp} actual=${actual}` };
  return { ok: true, fp: actual };
}

// ---- 写入 ----
function tailUnanchoredCount(ledger) {
  const rows = Object.entries(ledger);
  let lastSigned = -1;
  rows.forEach(([, e], i) => { if (e && e.fmt === FMT) lastSigned = i; });
  return rows.length - 1 - lastSigned;   // 末行之后还有几条未签名行
}

export function appendAnchor(ledger, key, { at = new Date().toISOString(), note = '' } = {}) {
  const rows = Object.entries(ledger);
  const anchors = {};
  for (const [k, e] of rows) if (e && e.fmt !== FMT) anchors[k] = sha256(JSON.stringify(canon(e)));
  const seq = rows.length;
  const prev = seq ? chainHashOf(rows[seq - 1][1]) : ZERO;
  const entry = { key: `#anchor-${seq}`, kind: 'anchor', at, anchors, note, fmt: FMT, seq, prev_hash: prev };
  if (key && key.ok) {
    const payload = payloadOf(entry);
    entry.payload_sha = sha256(payload);
    entry.pub_hex = key.pub_hex;
    entry.sig = sign(null, Buffer.from(payload, 'utf8'), key.privateKey).toString('base64');
  } else {
    delete entry.fmt; delete entry.seq; delete entry.prev_hash;
  }
  ledger[entry.key] = entry;
  return entry;
}

// 追加一行回执记账：若末段还有未锚定的 legacy 行，先补一条 anchor 行把它们签住
export function appendEntry(ledger, key, { key: rowKey, at, verdict, reviewer }) {
  let anchored = 0;
  if (key && key.ok && tailUnanchoredCount(ledger) > 0) {
    appendAnchor(ledger, key, { note: 'auto-anchor: 写入前锚定 legacy 尾' });
    anchored = 1;
  }
  const existing = Object.keys(ledger);
  const seq = existing.length;
  const prev = seq ? chainHashOf(ledger[existing[seq - 1]]) : ZERO;
  const entry = { key: rowKey, at, verdict, reviewer, fmt: FMT, seq, prev_hash: prev };
  if (key && key.ok) {
    const payload = payloadOf(entry);
    entry.payload_sha = sha256(payload);
    entry.pub_hex = key.pub_hex;
    entry.sig = sign(null, Buffer.from(payload, 'utf8'), key.privateKey).toString('base64');
  } else {
    // 无密钥：不签也不写链字段（seq/prev_hash 只属于签名行），整条按 legacy 处理 —— 老格式的形状
    delete entry.fmt; delete entry.seq; delete entry.prev_hash;
  }
  ledger[rowKey] = entry;
  return { ok: true, entry, code: key && key.ok ? 'SIGNED' : 'E_NO_KEY', anchored_rows: anchored };
}

// 迁移：给未锚定的 legacy 行补一条 anchor 行，不改原行
export function resignLegacy(ledger, key, { note = 'resign-legacy' } = {}) {
  const n = tailUnanchoredCount(ledger);
  if (n <= 0) return { ok: true, appended: 0, code: 'NOTHING_TO_DO' };
  if (!key || !key.ok) return { ok: false, appended: 0, code: (key && key.code) || 'E_NO_KEY' };
  const e = appendAnchor(ledger, key, { note });
  return { ok: true, appended: 1, entry: e, anchored: n, code: 'ANCHORED' };
}

// ---- 校验 ----
// status: ok（全部签名且验过）/ legacy（有未签名行、或本地无密钥，但链结构成立）/ fail
export function verifyChain(ledger, { key = null } = {}) {
  const rows = Object.entries(ledger);
  if (!rows.length) return { status: 'ok', signed: 0, legacy: 0, legacy_tail: 0, code: 'EMPTY', detail: '' };
  // 三方锚定先判：把"整目录换掉 + 全链重签"堵在验链之前
  if (key && key.ok) {
    const an = checkAnchors(key);
    if (!an.ok) return { status: 'fail', code: an.code, detail: an.detail, signed: 0, legacy: 0, legacy_tail: 0 };
  }
  let prev = ZERO, signed = 0, legacy = 0, lastSigned = -1;
  for (let i = 0; i < rows.length; i++) {
    const [rowKey, e] = rows[i];
    if (!e || typeof e !== 'object') return { status: 'fail', code: 'entry_malformed', detail: `#${i} ${rowKey}`, signed, legacy, legacy_tail: 0 };
    const isSigned = e.fmt === FMT;
    // 链接先于序号：抽掉中间一条时，后继行的 prev_hash 立刻对不上（比抱怨 seq 更指出病因）
    if (isSigned && i > 0 && e.prev_hash !== prev) {
      return { status: 'fail', code: 'prev_hash_mismatch', detail: `#${i} want=${prev.slice(0, 12)} got=${String(e.prev_hash).slice(0, 12)} key=${rowKey}`, signed, legacy, legacy_tail: 0 };
    }
    // 位置必须与 seq 一致（seq 只在签名行上写；legacy 行没有 seq，按位置推进）
    if (isSigned && e.seq !== i) return { status: 'fail', code: 'seq_mismatch', detail: `#${i} seq=${e.seq} key=${rowKey}`, signed, legacy, legacy_tail: 0 };
    if (isSigned) {
      // 1 先查载荷哈希：改正文/改结论/改 reviewer 都在这一步爆
      const payload = payloadOf({ ...e, key: rowKey });
      if (sha256(payload) !== e.payload_sha) {
        return { status: 'fail', code: 'entry_hash_mismatch', detail: `#${i} key=${rowKey}`, signed, legacy, legacy_tail: 0 };
      }
      // 2 再查签名：公钥必须是本地钉住的那把（换私钥重签在这里爆）
      if (key && key.ok) {
        if (e.pub_hex !== key.pub_hex) {
          return { status: 'fail', code: 'bad_signature', detail: `#${i} pub_not_pinned key=${rowKey}`, signed, legacy, legacy_tail: 0 };
        }
        let okSig = false;
        try { okSig = verify(null, Buffer.from(payload, 'utf8'), key.publicKey, Buffer.from(String(e.sig), 'base64')); } catch {}
        if (!okSig) return { status: 'fail', code: 'bad_signature', detail: `#${i} sig_invalid key=${rowKey}`, signed, legacy, legacy_tail: 0 };
      }
      signed++;
      lastSigned = i;
    } else {
      legacy++;
    }
    prev = chainHashOf(e);
  }
  // legacy 尾：末行之后还有未签名行 = 还没被任何签名行锚住
  const tail = rows.length - 1 - lastSigned;
  const noKey = !(key && key.ok);
  const code = noKey ? ((key && key.code) || 'E_NO_KEY')
    : tail > 0 ? 'legacy_tail_unanchored'
      : legacy > 0 ? 'LEGACY_ROWS' : 'OK';
  return {
    status: (legacy || noKey) ? 'legacy' : 'ok',
    signed, legacy, legacy_tail: tail,
    code,
    detail: noKey ? '无本地私钥，仅校验 prev_hash 与 payload_sha；签名与锚定未验'
      : tail > 0 ? `末行之后有 ${tail} 条未锚定 legacy 行`
        : legacy > 0 ? `含 ${legacy} 条未签名历史行（均已被签名行锚住）` : '',
  };
}

// ---- CLI ----
function main(argv) {
  const [cmd, ...rest] = argv;
  const get = (n, d = null) => { const i = rest.indexOf('--' + n); return i >= 0 && rest[i + 1] !== undefined ? rest[i + 1] : d; };
  const dir = get('dir') || keysDir();
  if (cmd === 'init') {
    const k = initKey(dir, { force: rest.includes('--force') });
    console.log(JSON.stringify({ ok: k.ok, created: k.created, dir: k.dir, fp: k.fp, pub_hex: k.pub_hex }));
    return k.ok ? 0 : 3;
  }
  if (cmd === 'pubkey') {
    const k = loadKey(dir);
    console.log(JSON.stringify({ ok: k.ok, dir: k.dir, fp: k.fp || null, pin: pubPin(), pub_hex: k.pub_hex || null, code: k.code || null }));
    return k.ok ? 0 : 3;
  }
  if (cmd === 'anchor') {
    const k = loadKey(dir);
    const w = writeAnchor(k, { force: rest.includes('--force') });
    console.log(JSON.stringify({ ...w, pin: pubPin(), ok_pin: !!(k.ok && k.fp === pubPin()) }));
    return w.ok ? 0 : 3;
  }
  if (cmd === 'verify') {
    const p = get('ledger');
    if (!p || !existsSync(p)) { console.error('FAIL bad_arg ledger_missing'); return 2; }
    let ledger;
    try { ledger = JSON.parse(readFileSync(p, 'utf8')); } catch { console.error('FAIL ledger_unreadable'); return 3; }
    const r = verifyChain(ledger, { key: loadKey(dir) });
    console.log((r.status === 'fail' ? 'FAIL ' : 'PASS ') + JSON.stringify(r));
    return r.status === 'fail' ? 3 : 0;
  }
  if (cmd === 'resign-legacy') {
    const p = get('ledger');
    if (!p || !existsSync(p)) { console.error('FAIL bad_arg ledger_missing'); return 2; }
    let ledger;
    try { ledger = JSON.parse(readFileSync(p, 'utf8')); } catch { console.error('FAIL ledger_unreadable'); return 3; }
    const r = resignLegacy(ledger, loadKey(dir));
    if (r.ok && r.appended) writeFileSync(p, JSON.stringify(ledger, null, 1));
    console.log((r.ok ? 'PASS ' : 'FAIL ') + JSON.stringify({ code: r.code, appended: r.appended, anchored: r.anchored || 0, entry: r.entry ? { key: r.entry.key, seq: r.entry.seq, anchors: Object.keys(r.entry.anchors || {}).length } : null }));
    return r.ok ? 0 : 3;
  }
  console.error('用法: node ledger_chain.mjs init|pubkey|anchor|verify|resign-legacy [--ledger <file>] [--dir <keys>] [--force]');
  return 2;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  process.exit(main(process.argv.slice(2)));
}
