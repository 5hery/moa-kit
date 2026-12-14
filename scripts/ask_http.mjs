#!/usr/bin/env node
// scripts/ask_http.mjs — 走 OpenAI 兼容 HTTP 通道问一轮（零依赖）
// 用途：给只用 HTTP 的云端模型派单，并把结果按与 CDP 通道**同一套**契约判读（码表/重试/日志/退出码）。
// 用法：
//   node scripts/ask_http.mjs --base-url https://host/v1 --model M --prompt-file p.txt --canary C-4f81 --out ans.txt \
//        --key-env MOONSHOT_API_KEY
//   node scripts/ask_http.mjs ... --key-json "%APPDATA%\app\config.json" --key-path credentials.someKey
// 退出码：0 成功 / 2 用法错 / 10-27 见 clients/contract.mjs（18=鉴权、19=超时、20=空、21=canary 不在正文）
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { createHash } from 'node:crypto';
import { makeHttpSession } from '../clients/http_openai.mjs';
import { runOnce, runWithRetry, codeOf, rcOf } from '../clients/contract.mjs';

const argv = process.argv.slice(2);
const val = (n, d = '') => { const i = argv.indexOf('--' + n); return i >= 0 && argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[i + 1] : d; };
const has = (n) => argv.includes('--' + n);
const die = (m) => { console.error('E_USAGE ' + m); process.exit(2); };

function keyFromJson(file, dotted) {
  const o = JSON.parse(readFileSync(file, 'utf8'));
  return String(dotted || '').split('.').filter(Boolean).reduce((acc, k) => (acc && acc[k] !== undefined ? acc[k] : undefined), o);
}

const baseUrl = val('base-url');
const model = val('model');
const pf = val('prompt-file');
if (!baseUrl) die('缺 --base-url');
if (!model) die('缺 --model');
if (!pf) die('缺 --prompt-file');

let apiKey = '';
if (val('key-env')) {
  apiKey = process.env[val('key-env')] || '';
  if (!apiKey) die('环境变量 ' + val('key-env') + ' 为空');
} else if (val('key-json')) {
  try { apiKey = keyFromJson(val('key-json'), val('key-path')) || ''; } catch (e) { die('读凭据文件失败：' + (e && e.message)); }
  if (!apiKey) die('凭据文件里没取到 key（检查 --key-path）');
} else die('缺凭据：--key-env <VAR> 或 --key-json <file> [--key-path a.b.c]');

let prompt = '';
try { prompt = readFileSync(pf, 'utf8'); } catch (e) { die('prompt 文件读不到：' + pf); }
if (!String(prompt).trim()) die('prompt 为空');

const timeoutMs = Number(val('timeout-ms', '180000'));
if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) die('--timeout-ms 非法');
const canary = val('canary');
const expectJson = has('expect-json');

const r = await runWithRetry(
  () => makeHttpSession({ baseUrl, model, apiKey, timeoutMs, system: val('system') }),
  { client: 'http-openai', op: 'ask', prompt, canary, expectJson, timeoutMs },
);

const out = val('out');
let sha = null;
if (out) {
  const p = resolve(out);
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, r.answer || '');
  sha = createHash('sha256').update(r.answer || '').digest('hex');
}
console.log(JSON.stringify({
  channel: 'http-openai', base_url: baseUrl, model, code: codeOf(r.code), rc: rcOf(codeOf(r.code)),
  ok: r.code === 'OK', ms: r.ms, attempts: r.attempt, chars: (r.answer || '').length,
  canary: canary || null, out: out ? resolve(out) : null, raw_sha256: sha,
  detail: String(r.detail || '').slice(0, 200),
}, null, 2));
process.exit(r.rc);