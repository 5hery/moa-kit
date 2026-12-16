#!/usr/bin/env node
// Modified by moa-kit contributors (2026-12-14) from a2632093145/multi-model-orchestration -- see NOTICE for the change summary.
// clients/probe.mjs — 客户端能力探针 / 实机调用入口
// 用法：
//   node clients/probe.mjs --all                     只读探测全部客户端，打能力矩阵行 + 退出码（有任一 E_CDP_DOWN 不影响其它）
//   node clients/probe.mjs --client qwenwork         单个探测
//   node clients/probe.mjs --client qwenwork --ask --prompt-file p.txt --canary C-4f81 --out ans.txt
//   node clients/probe.mjs --write-matrix            生成 clients/能力矩阵.md
// 退出码 = 契约码表（0 成功／2 用法／10–26 各类失败），绝不返回 1（1 只表示适配器自身崩了）。
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CLIENTS, clientIds, getClient, makeRunner, probeCapabilities, probeConfig } from './adapters.mjs';
import { lastReviewerJson, logLine, rcOf, runWithRetry, codeOf } from './contract.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const argv = process.argv.slice(2);
const has = (f) => argv.includes('--' + f);
const val = (f, d = null) => { const i = argv.indexOf('--' + f); return i >= 0 && argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[i + 1] : d; };

async function probeOne(id) {
  const cap = await probeCapabilities(id);
  return {
    client: id, label: CLIENTS[id].label, kind: CLIENTS[id].kind,
    open: !!cap.canOpen, send: !!cap.canSend, read: !!cap.canRead,
    canary: null, timeoutMs: cap.timeoutMs, maxChars: cap.maxChars,
    code: cap.code, detail: cap.detail || '', editors: cap.editors || [], sendButtons: cap.sendButtons || [], title: cap.title || '',
  };
}

async function main() {
  if (has('write-matrix')) return writeMatrix();
  if (has('all')) {
    const rows = [];
    for (const id of clientIds()) rows.push(await probeOne(id));
    for (const r of rows) logLine({ client: r.client, op: 'probe', ms: 0, code: r.code, detail: r.detail });
    writeFileSync(resolve(HERE, '_matrix.json'), JSON.stringify(rows, null, 2), 'utf8');
    for (const r of rows) {
      console.log(`${r.code === 'OK' ? 'PASS' : 'FAIL'} ${r.client.padEnd(10)} rc=${rcOf(r.code).toString().padStart(2)} ${r.code.padEnd(18)} open=${r.open ? 'Y' : 'N'} send=${r.send ? 'Y' : 'N'} read=${r.read ? 'Y' : 'N'} ${r.detail}`.trim());
    }
    return 0;
  }

  const id = val('client');
  if (!id) { console.error('缺 --client 或 --all'); return 2; }
  if (!getClient(id)) { console.error('E_CLIENT_UNKNOWN ' + id); return rcOf('E_CLIENT_UNKNOWN'); }

  if (has('ask')) {
    const pf = val('prompt-file');
    if (!pf) { console.error('缺 --prompt-file'); return 2; }
    const prompt = readFileSync(pf, 'utf8').trim();
    const canary = val('canary', '') || '';
    const out = val('out');
    const timeoutMs = Number(val('timeout', '0')) ? Number(val('timeout')) * 1000 : getClient(id).timeoutMs;
    const r = await runWithRetry(() => makeRunner(id), {
      client: id, op: 'ask', prompt, canary, expectJson: has('expect-json'), timeoutMs,
      logPath: resolve(HERE, '..', 'logs', 'adapters.jsonl'),
    });
    if (out && r.answer) writeFileSync(resolve(out), r.answer, 'utf8');
    // 实跑结果留档：能力矩阵里"取 canary"一列只认这里
    const rr = resolve(HERE, '_realruns.json');
    let all = {};
    try { all = JSON.parse(readFileSync(rr, 'utf8')); } catch {}
    all[id] = { ts: new Date().toISOString(), code: r.code, rc: r.rc, ms: r.ms, chars: (r.answer || '').length, canary: canary || '' };
    writeFileSync(rr, JSON.stringify(all, null, 2), 'utf8');
    const brief = { ...r, answer: r.answer ? `[${r.answer.length} chars]` : '' };
    console.log(JSON.stringify(brief));
    return r.rc;
  }

  const row = await probeOne(id);
  logLine({ client: id, op: 'probe', ms: 0, code: row.code, detail: row.detail });
  console.log(JSON.stringify(row, null, 2));
  return rcOf(row.code);
}

function writeMatrix() {
  const p = resolve(HERE, '_matrix.json');
  const rows = JSON.parse(readFileSync(p, 'utf8'));
  let real = {};
  try { real = JSON.parse(readFileSync(resolve(HERE, '_realruns.json'), 'utf8')); } catch {}
  const yn = (b) => (b ? '✓' : '✗');
  const lines = [
    '# 客户端能力矩阵（`node clients/probe.mjs --all` 只读探测 + `--ask` 实跑生成，勿手改）',
    '',
    `生成时间：${new Date().toISOString()}　日志：logs/adapters.jsonl（一行一 JSON）`,
    '',
    '| 客户端 | 类型 | 打开 | 发送 | 取回答 | 取 canary（实跑） | 超时(ms) | 单轮上限(声明) | 已知 UI 变体 | 探测码 |',
    '|---|---|---|---|---|---|---|---|---|---|',
    ...rows.map((r) => {
      const rr = real[r.client];
      const canary = rr ? (rr.code === 'OK' ? `✓ ${rr.ms}ms/${rr.chars}字` : `✗ ${rr.code}`) : '未跑';
      const ui = (r.editors || []).concat(r.sendButtons || []).join('<br>') || (r.uiVariants || []).join('<br>');
      return `| ${r.client} | ${r.kind} | ${yn(r.open)} | ${yn(r.send)} | ${yn(r.read)} | ${canary} | ${r.timeoutMs} | ${r.maxChars || '—'} | ${ui} | ${r.code} |`;
    }),
  ];
  writeFileSync(resolve(HERE, '能力矩阵.md'), lines.join('\n') + '\n', 'utf8');
  console.log('written clients/能力矩阵.md');
  return 0;
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) main().then((c) => process.exit(c)).catch((e) => { console.error('E_CRASH ' + (e && e.stack || e)); process.exit(1); });
