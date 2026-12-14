// lib/config.mjs — 本机配置的唯一读取源（零依赖）
// 目的：把"这台机器的路径/端口/公钥指纹"从代码里挪出来，代码里只留默认值。
// 读取顺序（优先级从低到高，后者覆盖前者）：内置默认 -> ./moa.config.json（仓库级） -> %USERPROFILE%\.moa\config.json（机器级） -> MOA_CONFIG 指定的文件（调用方显式）
// 任何一处缺失都不抛栈：返回默认值，由 `moa doctor` 去报。
import { readFileSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve, dirname } from 'node:path';

export const DEFAULTS = {
  version: 1,
  // 台账与密钥：默认都在 %USERPROFILE% 下，且 .gitignore 挡住，永不入库
  keysDir: null,        // null = %USERPROFILE%\.dsh\keys
  anchorFile: null,     // null = %USERPROFILE%\.dsh-anchor\pub_fp.txt
  pubPin: '',           // 装完由 `moa init` 写入；空 = 只做"密钥目录 + 外盘锚"两方校验
  logDir: null,         // null = <cwd>\logs
  ledger: 'receipts/ledger.json',
  roster: 'config/roster.json',
  python: null,         // null = 依次试 py -3 / python3 / python
  clients: {},          // 覆盖或新增客户端：{ "qwenwork": { "port": 9334, "exe": "..." } }
};

const readJson = (p) => {
  try { return JSON.parse(readFileSync(p, 'utf8')); } catch { return null; }
};

export function configCandidates() {
  // 顺序 = 优先级由低到高（后读到的覆盖先读到的）：
  //   仓库内 moa.config.json（项目级，便于随仓库带走客户端的 port/selector）
  //   → %USERPROFILE%\.moa\config.json（机器级，含 pubPin / keysDir / anchorFile 这类信任锚）
  //   → MOA_CONFIG 显式指定的文件（调用方最高优先，install.ps1 生成的 shim 就用它）
  // 2026-12-14 改：原顺序把 MOA_CONFIG 放最前面，等于"显式指定"反而最弱；机器级配置被仓库文件覆盖也不合理。
  const list = [];
  list.push(resolve('moa.config.json'));
  list.push(join(process.env.USERPROFILE || homedir(), '.moa', 'config.json'));
  if (process.env.MOA_CONFIG) list.push(resolve(process.env.MOA_CONFIG));
  return list;
}

export function userConfigPath() {
  return join(process.env.USERPROFILE || homedir(), '.moa', 'config.json');
}

export function loadConfig() {
  const out = { ...DEFAULTS, clients: {}, _sources: [] };
  for (const p of configCandidates()) {
    if (!existsSync(p)) continue;
    const o = readJson(p);
    if (!o || typeof o !== 'object') continue;
    out._sources.push(p);
    for (const [k, v] of Object.entries(o)) {
      if (k === 'clients') out.clients = { ...out.clients, ...(v || {}) };
      else if (v !== undefined && v !== null && v !== '') out[k] = v;
    }
  }
  return out;
}

export const cfg = () => loadConfig();

export function saveUserConfig(patch) {
  const p = userConfigPath();
  const cur = readJson(p) || {};
  const next = { ...cur, ...(patch || {}) };
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, JSON.stringify(next, null, 2), 'utf8');
  return p;
}

// 客户端覆盖：把 config.clients 合并进注册表。只在字段确实存在时覆盖，避免把 undefined 写进注册表。
export function applyClientOverrides(registry, overrides) {
  const aliases = {
    // 允许配置里用更短的键
    pwsh: null,
  };
  for (const [id, ov] of Object.entries(overrides || {})) {
    if (aliases[id] === null) continue;
    if (!ov || typeof ov !== 'object') continue;
    registry[id] = { ...(registry[id] || { id }), ...ov, id };
  }
  return registry;
}