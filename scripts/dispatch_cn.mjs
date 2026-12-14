#!/usr/bin/env node
// Modified by moa-kit contributors (2026-12-14) from a2632093145/multi-model-orchestration -- see NOTICE for the change summary.
// dispatch_cn.mjs — 本地 agent CLI 统一无头派活（零依赖）
// 发布版：模型 ID 不写死，全部由 --model 传入。
// 用法: node dispatch_cn.mjs --cli <channel> --model <MODEL_ID> \
//         --prompt-file p.txt --cwd . --readonly --canary C-xxx --raw-out raw.txt
// 退出码: 0=ok, 2=用法/参数错误, 3=通道失败(假绿/截断/超时/非零/空/降级均非0)
import { spawn } from 'node:child_process';
import { readFileSync, writeFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, realpathSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';

const HOME = homedir();
const WIN = process.platform === 'win32';
const APPDATA = process.env.APPDATA || join(HOME, 'AppData', 'Roaming');
// 本机 npm 全局前缀（qwen-code 装在这里，cli-entry.js 可直接用 node 跑）
const BASE_NODEJS = join(process.env.LOCALAPPDATA || join(HOME, 'AppData', 'Local'), 'Programs', 'nodejs');
const NO_PROXY_HOSTS = 'myhuaweicloud.com,.myhuaweicloud.com,huaweicloud.com,.huaweicloud.com,localhost,127.0.0.1';

function parseEnvFile(p) {
  const out = {};
  try {
    for (const ln of readFileSync(p, 'utf8').split(/\r?\n/)) {
      const m = ln.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)$/);
      if (m) out[m[1]] = m[2].trim().replace(/^['"]|['"]$/g, '');
    }
  } catch {}
  return out;
}

// CodeArts 凭据：进程 env 优先，缺失项回退 ~/.codeartsdoer/codearts.env；只记来源不打印值
function codeartsCred() {
  const file = parseEnvFile(join(HOME, '.codeartsdoer', 'codearts.env'));
  const env = {};
  let fromEnv = 0, fromFile = 0;
  for (const k of ['CODEARTS_CLI_AK', 'CODEARTS_CLI_SK', 'CODEARTS_ACCOUNT']) {
    if (process.env[k]) { env[k] = process.env[k]; fromEnv++; }
    else if (file[k]) { env[k] = file[k]; fromFile++; }
  }
  return { env, source: fromEnv && fromFile ? 'mixed' : fromFile ? 'file' : fromEnv ? 'env' : 'none' };
}

const CA_ENV = {
  KERNEL_DATA_DIR: join(HOME, '.codeartsdoer', 'cli-data'),
  KERNEL_STATE_DIR: join(HOME, '.codeartsdoer', 'state'),
  KERNEL_CONFIG_DIR: join(HOME, '.codeartsdoer'),
  OPENCODE_CONFIG: join(HOME, '.codeartsdoer', 'codearts_cli.json'),
  OPENCODE_CONFIG_FILE: 'codearts_cli.json,codearts_cli.jsonc',
  OPENCODE_MODE: 'tui',
  OPENCODE_DISABLE_MODELS_FETCH: '1',
  OPENCODE_DISABLE_AUTOUPDATE: 'true',
  CODEARTS_DISABLE_AUTO_UPDATE: 'true',
  SCENARIO: 'codeartsdoer',
  PLUGIN_ENV: 'hc',
  OMO_SEND_ANONYMOUS_TELEMETRY: '0',
  CODEAGENT_USE_MESSAGE_FEEDBACK: 'false',
};
const CRED = codeartsCred();
const SECRET_VALS = Object.values(CRED.env).filter((v) => typeof v === 'string' && v.length >= 6);
const redact = (s) => { let t = String(s || ''); for (const v of SECRET_VALS) t = t.split(v).join('***REDACTED***'); return t; };

// qwen-code：-o json 输出是事件数组（system/init → assistant… → result），只取 result
function parseQwen(raw) {
  try {
    const arr = JSON.parse(raw);
    const list = Array.isArray(arr) ? arr : [arr];
    const res = list.filter((o) => o && o.type === 'result').pop();
    if (!res) return { text: '', parseFailed: true };
    if (res.is_error) return { text: '', error: 'qwen_is_error: ' + (res.error?.message || res.subtype || '') };
    return { text: typeof res.result === 'string' ? res.result : '', usage: res.usage || null };
  } catch { return { text: '', parseFailed: true }; }
}
function parseCodearts(raw) {
  let text = '', errs = [], parseFailed = false;
  for (const ln of raw.split(/\r?\n/)) {
    if (!ln.trim()) continue;
    try {
      const o = JSON.parse(ln);
      if (o.type === 'text' && o.part?.text) text += o.part.text;
      else if (o.type === 'error') errs.push(o.error?.message || redact(JSON.stringify(o)).slice(0, 300));
    } catch { parseFailed = true; }
  }
  return { text, error: errs.join('; '), parseFailed };
}
function parseQoder(raw) {
  try {
    const o = JSON.parse(raw);
    return { text: typeof o.result === 'string' ? o.result : '', error: o.is_error ? 'qoder_is_error' : '' };
  } catch { return { text: '', parseFailed: true }; }
}
function parseCodebuddy(raw) {
  try {
    const o = JSON.parse(raw);
    const pickMsg = (ev) => {
      let s = '';
      if (ev && ev.role === 'assistant' && Array.isArray(ev.content))
        for (const c of ev.content) if (c.type === 'output_text' || c.type === 'text') s += c.text || '';
      return s;
    };
    if (Array.isArray(o)) return { text: o.map(pickMsg).join('') };
    if (o && o.role === 'assistant' && Array.isArray(o.content)) return { text: pickMsg(o) };
    if (typeof o.result === 'string') return { text: o.result, error: o.is_error ? 'codebuddy_is_error' : '' };
    if (typeof o.text === 'string') return { text: o.text };
    return { text: '', parseFailed: true };
  } catch { return { text: '', parseFailed: true }; }
}

export const CLIS = {
  codearts: {
    name: 'codearts',
    cmd: join(HOME, '.codeartsdoer', 'installers', 'bin', 'codearts.exe'),
    env: { ...CA_ENV, ...CRED.env },
    // 默认 --auto 拦 shell；仅显式 allowShell && !readonly 才切 --full-access
    args: (m, p, { readonly, allowShell } = {}) => ['run', '-m', m, (allowShell && !readonly) ? '--full-access' : '--auto', '--format', 'json',
      readonly ? '[READ-ONLY AUDIT: 严禁修改文件或执行写命令] ' + p : p],
    parse: parseCodearts,
  },
  qoder: {
    name: 'qoder',
    cmd: join(HOME, '.qoder-cn', 'bin', 'qoderclicn', 'qoderclicn.exe'),
    env: {},
    args: (m, p, { readonly } = {}) => ['-p', '-o', 'json', '--no-session-persistence', '-m', m,
      ...(readonly ? ['--permission-mode', 'plan'] : []), p],
    parse: parseQoder,
  },
  codebuddy: {
    name: 'codebuddy',
    cmd: process.execPath,
    env: {},
    // -y 防 headless 挂起；只读只用 plan（plan 本身禁写；--disallowedTools 会致 0 input tokens 空结果，2026-12-08 实测）
    args: (m, p, { readonly } = {}) => [join(APPDATA, 'npm', 'node_modules', '@tencent-ai', 'codebuddy-code', 'bin', 'codebuddy'),
      '-p', '-y', '--output-format', 'json', '--no-session-persistence', '--model', m,
      ...(readonly ? ['--permission-mode', 'plan'] : []), p],
    parse: parseCodebuddy,
  },
  // 2026-12-13 接入：qwen-code 0.29.6（cli-entry.js 直跑，避免 Windows 上 spawn .cmd）
  // 认证走 Anthropic 兼容通道；ANTHROPIC_API_KEY 由 AUTH_TOKEN 改名注入（qwen 只认前者）
  qwen: {
    name: 'qwen',
    cmd: process.execPath,
    env: {
      ANTHROPIC_API_KEY: process.env.ANTHROPIC_AUTH_TOKEN || '',
      ANTHROPIC_BASE_URL: process.env.ANTHROPIC_BASE_URL || '',
    },
    args: (m, p, { readonly } = {}) => [
      join(BASE_NODEJS, 'node_modules', '@qwen-code', 'qwen-code', 'cli-entry.js'),
      '--auth-type', 'anthropic', '-m', m, '-o', 'json',
      '--approval-mode', readonly ? 'plan' : 'auto',
      p,
    ],
    parse: parseQwen,
  },
};

const SYS_ENV = {};
for (const k of ['PATH', 'Path', 'SystemRoot', 'windir', 'TEMP', 'TMP', 'USERPROFILE', 'HOME', 'APPDATA',
  'LOCALAPPDATA', 'PATHEXT', 'COMSPEC', 'PROCESSOR_ARCHITECTURE', 'NUMBER_OF_PROCESSORS', 'OS', 'USERNAME', 'LANG', 'LC_ALL']) {
  if (process.env[k] !== undefined) SYS_ENV[k] = process.env[k];
}

const FAIL = {
  auth: /认证失败|CODEARTS_CLI_AK|unauthorized|401 Unauthorized/i,
  model: /未找到模型|not available right now; using|service info not found|is not available/i,
  askback: /请提供(材料|论文|文本|文件)|需要你提供|please provide (the )?(paper|material|text|file)/i,
};

export function judge(text, { canary, stderr, expectText, exit, parseFailed, cliError } = {}) {
  const t = (text || '').trim();
  const s = stderr || '';
  const probe = t + '\n' + s;
  if (typeof exit === 'number' && exit !== 0) return 'bad_exit';
  if (cliError) return 'cli_error';
  if (parseFailed) return 'parse_error';
  if (FAIL.model.test(s)) return 'model_rejected';
  if (!probe.trim()) return 'empty';
  const short = t.length < 300;
  if (short && FAIL.model.test(probe)) return 'model_rejected';
  if (short && FAIL.auth.test(probe)) return 'auth_failed';
  if (short && FAIL.askback.test(t)) return 'askback';
  if (!t) return 'empty';
  if (canary && !t.includes(canary)) return 'truncated';
  if (expectText && text.replace(/[\r\n]+$/, '') !== expectText) return 'text_mismatch';
  return 'ok';
}

export function isTrustedFolder(cwd, settingsPath = join(HOME, '.codeartsdoer', 'cli-data', 'settings.json')) {
  try {
    if (!existsSync(settingsPath)) return false;
    const cfg = JSON.parse(readFileSync(settingsPath, 'utf8'));
    const list = cfg?.security?.trustedFolders;
    if (!Array.isArray(list) || !list.length) return false;
    const norm = (p) => {
      const rp = realpathSync(p);
      return (WIN ? rp.toLowerCase() : rp).replace(/[\\/]+$/, '');
    };
    const realCwd = norm(cwd);
    for (const dir of list) {
      if (typeof dir !== 'string' || !dir.trim()) continue;
      try {
        const realRoot = norm(dir);
        if (realCwd === realRoot || realCwd.startsWith(realRoot + sep)) return true;
      } catch {}
    }
    return false;
  } catch { return false; }
}

// 单通道执行（selftest 也走这里，保证被测的就是生产路径）
export function runWith(def, { model, prompt, cwd, timeoutMs, canary, readonly = false, allowShell = false, allowFreeform = false } = {}) {
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) timeoutMs = def.defaultTimeoutMs || 240000;
  const t0 = Date.now();
  return new Promise((done) => {
    let child, out = '', err = '', killed = false, settled = false, timer = null, hard = null;
    const finish = (code) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      if (hard) clearTimeout(hard);
      let text = out, parseFailed = false, cliError = '';
      if (!out.trim()) text = '';
      else if (def.parse) {
        const r = def.parse(out);
        text = r.text ?? ''; parseFailed = !!r.parseFailed; cliError = r.error || '';
      }
      let verdict = killed ? 'timeout'
        : judge(text, { canary, stderr: err, exit: code, parseFailed, cliError });
      if (verdict === 'ok' && !canary && !allowFreeform) verdict = 'unverified';
      done({ cli: def.name || '', model, ms: Date.now() - t0, exit: code, killed, verdict, ok: verdict === 'ok',
        chars: text.length, text: redact(text).slice(0, 400), fullText: text, stderr: redact(err).slice(0, 300),
        parseError: redact(parseFailed ? (cliError || 'parse_error') : cliError).slice(0, 300) });
    };
    const env = { ...SYS_ENV, ...def.env };
    env.NO_PROXY = [...new Set(`${process.env.NO_PROXY || ''},${NO_PROXY_HOSTS}`.split(',').map((s) => s.trim()).filter(Boolean))].join(',');
    env.no_proxy = env.NO_PROXY;
    try {
      child = spawn(def.cmd, def.args(model, prompt, { readonly, allowShell }), { cwd, env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (e) {
      done({ cli: def.name || '', model, ms: Date.now() - t0, exit: null, killed: false, verdict: 'spawn_error',
        ok: false, chars: 0, text: '', fullText: '', stderr: String(e.message).slice(0, 300), parseError: '' });
      return;
    }
    child.on('error', (e) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      if (hard) clearTimeout(hard);
      done({ cli: def.name || '', model, ms: Date.now() - t0, exit: null, killed: false, verdict: 'spawn_error',
        ok: false, chars: 0, text: '', fullText: '', stderr: String(e.message).slice(0, 300), parseError: '' });
    });
    const killTree = () => {
      try {
        if (WIN) spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true }).on('error', () => {});
        else child.kill('SIGKILL');
      } catch {}
    };
    timer = setTimeout(() => { killed = true; killTree(); }, timeoutMs);
    hard = setTimeout(() => finish(null), timeoutMs + 2000);   // 杀不掉也不无限等
    child.stdout.on('data', (d) => (out += d));
    child.stderr.on('data', (d) => (err += d));
    child.on('close', (code) => finish(code));
  });
}

export function dispatch({ cli, model, prompt, cwd, timeoutMs, canary, readonly, allowShell, allowFreeform }) {
  const def = CLIS[cli];
  if (!def) return Promise.resolve({ cli, ok: false, verdict: 'unknown_cli', ms: 0, chars: 0, text: '', fullText: '', exit: null, killed: false });
  return runWith(def, { model, prompt, cwd, timeoutMs, canary, readonly, allowShell, allowFreeform });
}

const argv = process.argv.slice(2);
const get = (k, d) => {
  const i = argv.indexOf('--' + k);
  if (i < 0) return d;
  return argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[i + 1] : true;
};
const has = (k) => argv.includes('--' + k);
const usage = `用法: node dispatch_cn.mjs --cli <codearts|qoder|codebuddy|qwen> --model <m> --prompt-file <f> [--cwd <dir>] [--readonly|--allow-shell] [--canary <C>] [--raw-out <file>] [--timeout-ms N] [--allow-long]
       node dispatch_cn.mjs --selftest
  --readonly     只注入提示词约束，不下放文件读权限（模型读不到盘，会瞎猜或试跑 ls 被拒）
  --allow-shell  允许模型自读盘（须 cwd 在 codearts security.trustedFolders 内；与 --readonly 互斥）
  --allow-long   允许 >7000 字符内联提示词（默认拒发，避免静默截断）`;

function normalizePrompt(s) {
  return s.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').replace(/[\t\n]+/g, ' ').replace(/ {2,}/g, ' ').trim();
}

async function main() {
  if (has('selftest')) return selftest();
  const cli = get('cli');
  const model = get('model');
  const pf = get('prompt-file');
  if (!cli || cli === true || !CLIS[cli]) { console.error('bad --cli (codearts|qoder|codebuddy|qwen)\n' + usage); return 2; }
  if (!model || model === true) { console.error('missing --model\n' + usage); return 2; }
  if (!pf || pf === true) { console.error('missing --prompt-file\n' + usage); return 2; }
  if (!existsSync(pf)) { console.error('prompt_file_missing: ' + pf); return 2; }
  const cwd = resolve(get('cwd', process.cwd()));
  if (!existsSync(cwd)) { console.error('cwd_missing: ' + cwd); return 2; }
  const canary = get('canary');
  if (canary === true) { console.error('--canary needs a value'); return 2; }
  const prompt = normalizePrompt(readFileSync(pf, 'utf8'));
  if (!prompt) { console.error('prompt_empty'); return 2; }
  if (prompt.length > 7000 && !has('allow-long')) {
    console.error(`prompt_too_long: ${prompt.length} chars > 7000; 内联 ≤7000 字符可直发；要模型读盘请加 --allow-shell（--readonly 不下放读权限）；确需超长内联可加 --allow-long`);
    return 2;
  }
  const timeoutMs = Number(get('timeout-ms', (CLIS[cli] && CLIS[cli].defaultTimeoutMs) || 240000));
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) { console.error('bad --timeout-ms'); return 2; }
  const readonly = has('readonly');
  const allowShell = has('allow-shell');
  if (allowShell && cli !== 'codearts') { console.error('--allow-shell is only valid for --cli codearts'); return 2; }
  if (allowShell && readonly) { console.error('--allow-shell and --readonly are mutually exclusive'); return 2; }
  if (allowShell && !isTrustedFolder(cwd)) { console.error('cwd_not_in_trustedFolders: ' + cwd); return 2; }
  const r = await dispatch({ cli, model, prompt, cwd, timeoutMs, canary, readonly, allowShell, allowFreeform: has('allow-freeform') });
  let rawSha = null;
  const rawOut = get('raw-out');
  if (rawOut && rawOut !== true) {
    const p = resolve(rawOut);
    mkdirSync(dirname(p), { recursive: true });
    writeFileSync(p, r.fullText || '');
    rawSha = createHash('sha256').update(r.fullText || '').digest('hex');
    r.raw_out = p; r.raw_sha256 = rawSha;
  }
  const summary = {
    cli, model, ok: r.ok, verdict: r.verdict, exit_code: r.exit, killed: r.killed, ms: r.ms,
    chars: r.chars, prompt_chars: prompt.length, readonly: has('readonly'), canary: canary || null,
    raw_out: r.raw_out || null, raw_sha256: rawSha,
    cred_source: cli === 'codearts' ? CRED.source : null,
    text_head: redact(r.text), stderr_head: redact(r.stderr || ''), parse_error: redact(r.parseError || ''),
  };
  console.log(JSON.stringify(summary, null, 2));
  if (!r.ok) { console.error('DISPATCH_FAIL ' + r.verdict); return 3; }
  return 0;
}

// ---- selftest：假绿/截断/超时/非零退出/空输出/反问/解析失败/未验证/启动失败 ----
async function selftest() {
  const FAKE = `const m=process.argv[1];const w=s=>process.stdout.write(s);
const ok=JSON.stringify({t:'REVIEW_OK '+'x'.repeat(400)+' CANARY-OK'});
if(m==='json_ok')w(ok);
else if(m==='truncated')w(JSON.stringify({t:'REVIEW_OK '+'x'.repeat(400)}));
else if(m==='nonzero'){w(ok);process.exit(3);}
else if(m==='askback')w(JSON.stringify({t:'请提供材料与论文全文'}));
else if(m==='bad_json')w('not-json-at-all');
else if(m==='hang')setTimeout(()=>{},60000);`;
  const fake = {
    name: 'fake', cmd: process.execPath, env: {},
    args: (m) => ['-e', FAKE, m],
    parse: (raw) => { try { return { text: JSON.parse(raw).t || '' }; } catch { return { text: '', parseFailed: true }; } },
  };
  const C = 'CANARY-OK';
  const cases = [
    ['ok', 'json_ok', { canary: C }, 'ok'],
    ['truncated', 'truncated', { canary: C }, 'truncated'],
    ['timeout', 'hang', { canary: C, timeoutMs: 400 }, 'timeout'],
    ['bad_exit', 'nonzero', { canary: C }, 'bad_exit'],
    ['empty', 'empty', { canary: C }, 'empty'],
    ['askback', 'askback', { canary: C }, 'askback'],
    ['parse_error', 'bad_json', { canary: C }, 'parse_error'],
    ['unverified_no_canary', 'json_ok', {}, 'unverified'],
  ];
  let bad = 0;
  for (const [id, mode, opt, want] of cases) {
    const r = await runWith(fake, { model: mode, prompt: 'x', cwd: process.cwd(), ...opt });
    const pass = r.verdict === want;
    if (!pass) bad++;
    console.log((pass ? 'PASS ' : 'FAIL ') + id + ' want=' + want + ' got=' + r.verdict + ' ms=' + r.ms);
  }
  const sr = await runWith({ name: 'nope', cmd: join(tmpdir(), 'definitely-not-a-cli-xyz.exe'), env: {}, args: () => [] },
    { model: 'x', prompt: 'x', cwd: process.cwd(), canary: C });
  const spass = sr.verdict === 'spawn_error';
  if (!spass) bad++;
  console.log((spass ? 'PASS ' : 'FAIL ') + 'spawn_error got=' + sr.verdict);

  // CodeArts --allow-shell 安全闸门正负例
  const aDef = CLIS.codearts.args('m', 'p', {});
  const aShell = CLIS.codearts.args('m', 'p', { allowShell: true });
  const aMutex = CLIS.codearts.args('m', 'p', { readonly: true, allowShell: true });
  const td = mkdtempSync(join(tmpdir(), 'dc_trust_'));
  const goodDir = join(td, 'work'); const subDir = join(goodDir, 'sub'); const evilDir = join(td, 'work_evil');
  mkdirSync(subDir, { recursive: true }); mkdirSync(evilDir, { recursive: true });
  const cfgPath = join(td, 'settings.json');
  writeFileSync(cfgPath, JSON.stringify({ security: { trustedFolders: [goodDir] } }));
  const gateChecks = [
    ['codearts_default_auto', aDef.includes('--auto') && !aDef.includes('--full-access')],
    ['codearts_allow_shell_full_access', aShell.includes('--full-access') && !aShell.includes('--auto')],
    ['codearts_readonly_beats_allow_shell', aMutex.includes('--auto') && !aMutex.includes('--full-access')],
    ['trusted_exact_and_sub', isTrustedFolder(goodDir, cfgPath) && isTrustedFolder(subDir, cfgPath)],
    ['trusted_prefix_bypass_blocked', !isTrustedFolder(evilDir, cfgPath)],
  ];
  rmSync(td, { recursive: true, force: true });
  for (const [id, ok] of gateChecks) {
    if (!ok) bad++;
    console.log((ok ? 'PASS ' : 'FAIL ') + id);
  }
  const total = cases.length + 1 + gateChecks.length;
  console.log(bad ? 'FAILED ' + bad : 'ALL PASS ' + total + '/' + total);
  return bad ? 1 : 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().then((code) => process.exit(code)).catch((e) => { console.error('FATAL ' + (e && e.stack || e)); process.exit(1); });
}
