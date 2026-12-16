#!/usr/bin/env node
// bin/moa.mjs — 多智能体协同包的唯一入口（零依赖，纯转发 + 两个自建子命令 init / doctor）
// 设计原则：不复制逻辑。所有子命令都转发到 scripts/ 与 clients/ 里的既有实现，
// 本文件只做"参数分流 + 退出码透传 + 路径定位"，避免出现第二套口径。
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadConfig, saveUserConfig, configCandidates, userConfigPath } from '../lib/config.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const cmd = (args[0] || '').toLowerCase();
const rest = args.slice(1);

const usage = `moa — multi-agent orchestration kit

  moa init [--force] [--rotate]    生成/校验本机密钥，写外盘锚与 pubPin
  moa doctor                       体检：node/python/配置/密钥/锚/台账/端口（0=全过 1=有 FAIL）
  moa test                         跑契约负例集（tests/run_tests.mjs，期望 ALL PASS）
  moa dispatch --cli qwen --model M --prompt-file P [--canary C-4f81] [--raw-out F]
  moa ask --base-url URL --model M --prompt-file P --key-env VAR [--canary C-4f81] [--out F]
  moa verify --receipt R --files A,B --canary C-4f81 --task-id T --roster R --ledger L [--require-external]
  moa receipt new --task-id T --executor X --reviewer Y --files "A" "B"   (python)
  moa pack --task T --page page.txt --cli qwenwork                       (python)
  moa sample T-20261214-01                                               (python)
  moa ctx [--root DIR] [--today YYYY-MM-DD]                               (python)
  moa probe [--all | --client ID | --client ID --ask --prompt-file P --canary C-4f81]
  moa clients                      列出注册表里的客户端与本机覆盖来源

退出码：0 成功 / 2 用法错 / 其它见 clients/contract.mjs 码表与各脚本自身约定。`;

function runNode(script, argv) {
  const r = spawnSync(process.execPath, [join(ROOT, script), ...argv], { stdio: 'inherit', cwd: process.cwd() });
  return typeof r.status === 'number' ? r.status : 1;
}

function probePython(cmd) {
  const r = spawnSync(cmd, ['-c', 'import sys;print("%d.%d.%d" % sys.version_info[:3])'], { encoding: 'utf8' });
  if (r.status !== 0) return null;
  const version = String(r.stdout || '').trim();
  const m = /^(\d+)\.(\d+)\.(\d+)/.exec(version);
  if (!m) return null;
  return { cmd, version, major: Number(m[1]), minor: Number(m[2]) };
}

function findPython() {
  const cfg = loadConfig();
  const cands = cfg.python ? [cfg.python] : ['python', 'python3'];
  let tooOld = null;
  for (const c of cands) {
    const p = probePython(c);
    if (!p) continue;
    if (p.major === 3 && p.minor >= 9) return { ...p, ok: true };
    if (!tooOld) tooOld = { ...p, ok: false };
  }
  return tooOld;
}

function runPython(script, argv) {
  const py = findPython();
  if (!py) {
    console.error('python 未找到：该子命令（' + script + '）需要 Python 3.9+；装好后重跑，或把解释器写进 moa.config.json 的 python 字段');
    return 2;
  }
  if (!py.ok) {
    console.error('python ' + py.version + '（' + py.cmd + '）版本过低：该子命令（' + script + '）需要 Python 3.9+；升级解释器，或把新版路径写进 moa.config.json 的 python 字段');
    return 2;
  }
  const r = spawnSync(py.cmd, [join(ROOT, script), ...argv], { stdio: 'inherit', cwd: process.cwd() });
  return typeof r.status === 'number' ? r.status : 1;
}

// ---------------- init ----------------
async function init() {
  const force = rest.includes('--force');
  const rotate = rest.includes('--rotate');
  const lc = await import('../scripts/ledger_chain.mjs');
  let key = lc.loadKey();
  if (!key.ok && (force || rotate)) key = lc.initKey(lc.keysDir(), { force: rotate });
  if (!key.ok) {
    console.error('密钥不可用：' + (key.code || 'E_NO_KEY') + ' :: ' + (key.detail || ''));
    console.error('首次安装请加 --force 生成新密钥；换钥请用 --rotate（会打断旧链，先归档台账）。');
    return 3;
  }
  const w = lc.writeAnchor(key, { force: rotate });
  if (!w.ok && w.code !== 'anchor_exists') { console.error('写外盘锚失败：' + w.code + ' :: ' + (w.detail || '')); return 3; }
  const p = saveUserConfig({ pubPin: lc.pubPin() === key.fp ? lc.pubPin() : key.fp, keysDir: lc.keysDir(), anchorFile: lc.anchorFile() });
  const chk = lc.checkAnchors(key);
  console.log(JSON.stringify({
    ok: chk.ok, code: chk.code, fp: key.fp, keys: lc.keysDir(), anchor: lc.anchorFile(),
    pin_written_to: p, config_sources: configCandidates().filter(existsSync),
  }, null, 2));
  if (!chk.ok) { console.error('三方锚定不一致：' + chk.code + ' :: ' + (chk.detail || '')); return 3; }
  return 0;
}

// ---------------- doctor ----------------
async function doctor() {
  const rows = [];
  const add = (id, status, detail) => rows.push({ id, status, detail });
  const major = Number(process.versions.node.split('.')[0]);
  // 三档：<20 直接 FAIL；20/21 只 WARN —— 本地 CLI 与 HTTP 通道能用，只有 CDP 通道需要 >=22 的全局 WebSocket。
  // install / package.json 的 engines 是 >=20，doctor 不能拿 22 当硬门，否则用户按文档装完就看见 FAIL。
    add('node_version',
      major >= 22 ? 'PASS' : (major >= 20 ? 'WARN' : 'FAIL'),
      `v${process.versions.node}` + (major >= 22
        ? '（全通道可用）'
        : (major >= 20
          ? '（CDP 通道需要 >=22 的全局 WebSocket；本地 CLI 与 HTTP 通道可用，建议升级到 22 LTS）'
          : '（要求 >=20：本地 CLI 与 HTTP 通道需要 node 20 以上）')));
  const py = findPython();
  add('python3',
    py && py.ok ? 'PASS' : 'WARN',
    py
      ? (py.cmd + ' ' + py.version + (py.ok ? '' : '（版本过低：receipt/pack/sample/ctx 需要 >=3.9）'))
      : '未找到（只影响 receipt/pack/sample/ctx 四个子命令）');

  const cfg = loadConfig();
  add('config_sources', cfg._sources.length ? 'PASS' : 'WARN', cfg._sources.join(' ; ') || '仅用内置默认（' + userConfigPath() + ' 不存在）');

  // 密钥 / 锚 / pin
  const keysDir = cfg.keysDir || join(process.env.USERPROFILE || '', '.dsh', 'keys');
  const anchor = cfg.anchorFile || join(process.env.USERPROFILE || '', '.dsh-anchor', 'pub_fp.txt');
  add('keys_dir', existsSync(keysDir) ? 'PASS' : 'WARN', keysDir + (existsSync(keysDir) ? '' : '（未 init：签名链会降级 legacy）'));
  add('anchor_file', existsSync(anchor) ? 'PASS' : 'WARN', anchor + (existsSync(anchor) ? '' : '（未 init：verify 会以 pub_anchor_mismatch 拦下签名链）'));
  add('pub_pin', cfg.pubPin ? 'PASS' : 'WARN', cfg.pubPin || '空（只做"密钥目录 vs 外盘锚"两方校验；moa init 会写入）');

  // 台账
  const ledger = resolve(cfg.ledger || 'receipts/ledger.json');
  add('ledger', existsSync(ledger) ? 'PASS' : 'WARN', ledger + (existsSync(ledger) ? '' : '（首次记账会自动创建）'));

  // 长路径（Win10 1607+ 才有该注册表项；Win11 平铺）
  try {
    const out = spawnSync('reg', ['query', 'HKLM\\SYSTEM\\CurrentControlSet\\Control\\FileSystem', '/v', 'LongPathsEnabled'], { encoding: 'utf8' });
    const on = /LongPathsEnabled\s+REG_DWORD\s+0x1/i.test(out.stdout || '');
    add('long_paths', on ? 'PASS' : 'WARN', on ? '已开启' : '未开启：仓库请放在短路径（如 C:\\dev\\moa-kit），否则 Node 递归与 npm 缓存可能超 260 字符');
  } catch { add('long_paths', 'WARN', '未能查询注册表'); }

  add('cwd_length', process.cwd().length < 150 ? 'PASS' : 'WARN', process.cwd() + `（${process.cwd().length} 字符）`);

  // 客户端 exe 存在性（只读 WARN，不影响 PASS/FAIL 总判；通道可选）
  try {
    const { CLIENTS } = await import('../clients/adapters.mjs');
    for (const [id, c] of Object.entries(CLIENTS)) {
      if (!['cdp', 'dsh', 'webbridge'].includes(c.kind)) continue;
      add('client_exe_' + id, c.exe ? 'PASS' : 'WARN', c.exe || '未找到客户端 exe（装好后该通道才可用）');
    }
  } catch (e) { add('clients_registry', 'WARN', String((e && e.message) || e)); }

  console.log(JSON.stringify({ checks: rows, verdict: rows.some((r) => r.status === 'FAIL') ? 'FAIL' : 'PASS' }, null, 2));
  return rows.some((r) => r.status === 'FAIL') ? 1 : 0;
}

function listClients() {
  return import('../clients/adapters.mjs').then((m) => {
    const cfg = loadConfig();
    console.log(JSON.stringify({
      config_sources: cfg._sources,
      clients: Object.entries(m.CLIENTS).map(([id, c]) => ({
        id, kind: c.kind, port: c.port || null, timeoutMs: c.timeoutMs, maxChars: c.maxChars,
        overridden: Object.prototype.hasOwnProperty.call(cfg.clients || {}, id),
      })),
    }, null, 2));
    return 0;
  });
}

// ---------------- 分流 ----------------
let code;
switch (cmd) {
  case 'init': code = await init(); break;
  case 'doctor': code = await doctor(); break;
  case 'clients': code = await listClients(); break;
  case 'test': code = runNode('tests/run_tests.mjs', rest); break;
  case 'dispatch': code = runNode('scripts/dispatch_cn.mjs', rest); break;
  case 'ask': code = runNode('scripts/ask_http.mjs', rest); break;
  case 'verify': code = runNode('scripts/verify_receipt.mjs', rest); break;
  case 'probe': code = runNode('clients/probe.mjs', rest); break;
  case 'drive': code = runNode('scripts/qw_drive.mjs', rest); break;
  case 'receipt': code = runPython('scripts/task_tool.py', rest); break;
  case 'pack': code = runPython('scripts/pack_receipt.py', rest); break;
  case 'sample': code = runPython('scripts/sample_lot.py', rest); break;
  case 'ctx': code = runPython('scripts/ctx_audit.py', rest); break;
  case '':
  case '-h':
  case '--help':
  case 'help':
    console.log(usage); code = 0; break;
  default:
    console.error('未知子命令：' + cmd + '\n\n' + usage); code = 2;
}
process.exit(code);