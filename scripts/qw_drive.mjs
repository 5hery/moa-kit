#!/usr/bin/env node
// Modified by moa-kit contributors (2026-12-14) from a2632093145/multi-model-orchestration -- see NOTICE for the change summary.
// qw_drive.mjs — 千问办公 CDP 驱动（薄封装：关弹窗 → 可选新任务 → 注入 → 发送 → 取答）
// 2026-12-13 重构：裸 exit 1/2/3 作废，全部走 clients/contract.mjs 的码表与日志；切片/判读不再本文件实现。
// 用法：node qw_drive.mjs --prompt-file <path> --out <txt> [--port 9334] [--timeout 300] [--new] [--canary C-xxxx]
// 退出码：0 成功 / 2 用法错 / 10-26 见 clients/contract.mjs 码表（E_CDP_DOWN=11、E_NO_SEND_BUTTON=15…）
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { makeCdpSession, getClient } from '../clients/adapters.mjs';
import { runOnce, RETRY, shouldRetry, logLine, rcOf } from '../clients/contract.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const argv = process.argv.slice(2);
const arg = (n, d = '') => { const i = argv.indexOf('--' + n); return i >= 0 && argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[i + 1] : d; };
const has = (n) => argv.includes('--' + n);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const DISMISS = ['暂不开启', '稍后再说', '取消', '我知道了', '关闭', '不再提示'];

// 弹窗会吃键与点击（沙箱授权弹窗就是典型），所以先按文案直接点，点不动再退回遮罩检测
async function dismissModals(s, tag) {
  let clicked = 0;
  for (let round = 0; round < 4; round++) {
    let hit = false;
    for (const d of DISMISS) {
      if (await s.clickText(d)) { console.log(`[${tag}] 关弹窗：${d}`); hit = true; clicked++; break; }
    }
    if (!hit) break;
    await sleep(800);
  }
  return clicked > 0 || true;
}

async function main() {
  const pf = arg('prompt-file');
  if (!pf) { console.error('E_USAGE 缺 --prompt-file'); return 2; }
  const prompt = readFileSync(pf, 'utf8').trim();
  if (!prompt) { console.error('E_USAGE 提示词为空'); return 2; }
  const outFile = arg('out', 'qw_out.txt');
  const port = Number(arg('port', '9334'));
  const timeoutMs = Number(arg('timeout', '300')) * 1000;
  const canary = arg('canary', '');
  const useNew = has('new');
  const logPath = resolve(HERE, '..', 'logs', 'adapters.jsonl');
  if (prompt.length > (getClient('qwenwork').maxChars || 7000)) {
    console.error(`E_USAGE 提示词 ${prompt.length} 字符 > 单轮上限 ${getClient('qwenwork').maxChars}`); return 2;
  }

  const makeSession = () => {
    const base = makeCdpSession('qw_drive');
    base.spec = { ...base.spec, port };
    return {
      open: async () => { await base.open(); await dismissModals(base, 'init'); if (useNew) { await base.clickText('新任务'); await sleep(1800); await dismissModals(base, 'new'); } },
      focus: () => base.focus(),
      paste: (p, t) => base.paste(p, t),
      send: () => base.sendMsg(),
      snapshot: () => base.snapshot(),
      readAnswer: (o) => base.readAnswer(o),
      close: () => base.close(),
    };
  };

  let r = null;
  for (let attempt = 1; attempt <= RETRY.maxAttempts; attempt++) {
    r = await runOnce(makeSession(), { client: 'qw_drive', op: 'qw_drive', prompt, canary, expectJson: has('expect-json'), timeoutMs, logPath, attempt });
    if (!shouldRetry(r.code, attempt)) break;
    logLine({ client: 'qw_drive', op: 'qw_drive', ms: r.ms, code: r.code, attempt, detail: 'retrying' }, logPath);
    await sleep(RETRY.backoffMs);
  }
  writeFileSync(resolve(outFile), r.answer || '', 'utf8');
  console.log(JSON.stringify({ code: r.code, rc: r.rc, ms: r.ms, attempt: r.attempt, chars: (r.answer || '').length, out: resolve(outFile), detail: r.detail }));
  return r.rc ?? rcOf(r.code);
}

main().then((c) => process.exit(c)).catch((e) => { console.error('E_CRASH ' + (e && e.stack || e)); process.exit(1); });
