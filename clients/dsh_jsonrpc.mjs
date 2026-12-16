// clients/dsh_jsonrpc.mjs — DSH Desktop 本机 bridge 通道适配器（TCP NDJSON JSON-RPC 2.0）
//
// 这条通道不是 CDP：DSH Desktop 在 127.0.0.1 上开一个 bridge 端口，协议是 JSON-RPC 2.0，
// 帧格式 NDJSON（每行一个完整 JSON，\n 结尾）。端口与 token 每次从 endpoint.json 现读，
// DSH 重启后端口会变，绝不写死。
//
// 会话接口与 clients/contract.mjs 的 runOnce 对齐：open → focus → paste → snapshot → send
// → readAnswer → close。码表只从 contract.mjs 取，本文件不自造码、不自造 rc。
//
// 只读探测入口：probeDsh()（端点文件 / 端口连通 / initialize / 模型与权限目录 / 会话清单，
// 不投递任何消息）。
import net from 'node:net';
import { readFileSync, existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { CODES, codeOf } from './contract.mjs';

const fail = (code, message) => Object.assign(new Error(message || code), { code });

export const DEFAULT_NAMESPACE = 'moa-kit';
export const DEFAULT_ENDPOINT_FILE = join(homedir(), '.dsh', 'agents-anywhere', 'bridge', 'endpoint.json');
export const DEFAULT_TIMEOUT_MS = 240000;
const RPC_CALL_TIMEOUT_MS = 30000;   // 目录 / 快照 / 状态这类短调用的预算；send/readAnswer 另给
const POLL_MS = 1500;

// bridge 业务码（index.js BridgeError.data.code）→ contract 码。映射只落在这里一处。
function mapBridgeCode(bridgeCode, retryable = false) {
  switch (bridgeCode) {
    case 'NOT_INITIALIZED':          return 'E_AUTH';              // token 对不上 / 未握手
    case 'PROTOCOL_VERSION_MISMATCH': return 'E_UNKNOWN';
    case 'INVALID_PARAMS':           return 'E_USAGE';
    case 'SESSION_NOT_FOUND':
    case 'SESSION_ARCHIVED':         return 'E_NO_PAGE';
    case 'REQUEST_TIMEOUT':
    case 'DSH_SERVICE_UNAVAILABLE':   return retryable ? 'E_BUSY' : 'E_TIMEOUT';
    case 'UNSUPPORTED_OPERATION':
    case 'PERSISTENCE_ERROR':
    case 'INTERNAL_ERROR':
    case 'FRAME_TOO_LARGE':           return 'E_UNKNOWN';
    default:                          return 'E_UNKNOWN';
  }
}

function readEndpoint(file) {
  if (!existsSync(file)) throw fail('E_CONFIG', `端点文件不存在：${file}（DSH Desktop 或 bridge 未运行）`);
  let ep;
  try { ep = JSON.parse(readFileSync(file, 'utf8')); }
  catch (e) { throw fail('E_CONFIG', `端点文件解析失败：${e && e.message}`); }
  if (!ep.host || !ep.port || !ep.token) throw fail('E_CONFIG', 'endpoint.json 缺 host / port / token');
  return ep;
}

// ---------------- 底层 TCP NDJSON 客户端 ----------------
export class RpcClient {
  constructor(endpoint) {
    this.endpoint = endpoint;
    this.socket = null;
    this.pending = new Map();
    this.nextId = 0;
    this.buffer = '';
    this.closed = false;
  }

  connect(timeoutMs = 5000) {
    return new Promise((res, rej) => {
      const sock = net.connect({ host: this.endpoint.host, port: Number(this.endpoint.port) });
      this.socket = sock;
      const timer = setTimeout(() => { sock.destroy(); rej(fail('E_CDP_DOWN', `bridge 端口 ${this.endpoint.port} 连接超时`)); }, timeoutMs);
      sock.once('connect', () => { clearTimeout(timer); res(); });
      sock.once('error', (e) => {
        clearTimeout(timer);
        const code = /ECONNREFUSED|ENOTFOUND|EHOSTUNREACH|ETIMEDOUT/.test(e.code || '') ? 'E_CDP_DOWN' : 'E_UNKNOWN';
        rej(fail(code, `bridge 连接失败：${e.code || ''} ${e.message || ''}`));
      });
      sock.on('data', (chunk) => {
        this.buffer += chunk.toString('utf8');
        let nl;
        while ((nl = this.buffer.indexOf('\n')) >= 0) {
          const line = this.buffer.slice(0, nl);
          this.buffer = this.buffer.slice(nl + 1);
          if (!line.trim()) continue;
          this.handleFrame(line);
        }
      });
      sock.on('close', () => {
        this.closed = true;
        for (const [, { rej }] of this.pending) rej(fail('E_CDP_DOWN', 'bridge 连接已关闭'));
        this.pending.clear();
      });
    });
  }

  handleFrame(line) {
    let msg;
    try { msg = JSON.parse(line); } catch { return; }   // 非 JSON 行丢弃，不崩
    if (msg.id == null || !this.pending.has(msg.id)) return;
    const { res, rej, timer } = this.pending.get(msg.id);
    this.pending.delete(msg.id);
    clearTimeout(timer);
    if (msg.error) {
      const b = msg.error.data && msg.error.data.code;
      const code = mapBridgeCode(b, msg.error.data && msg.error.data.retryable);
      const err = fail(code, `${b || 'RPC_ERROR'}: ${msg.error.message || ''}`);
      err.bridgeCode = b;
      err.rpcMessage = msg.error.message;
      rej(err);
    } else {
      res(msg.result);
    }
  }

  request(method, params = {}, timeoutMs = RPC_CALL_TIMEOUT_MS) {
    if (this.closed || !this.socket) throw fail('E_CDP_DOWN', '连接未建立');
    return new Promise((res, rej) => {
      const id = ++this.nextId;
      const timer = setTimeout(() => {
        this.pending.delete(id);
        rej(fail('E_TIMEOUT', `${method} ${Math.round(timeoutMs / 1000)}s 无响应`));
      }, timeoutMs);
      this.pending.set(id, { res, rej, timer });
      const frame = JSON.stringify({ jsonrpc: '2.0', id, method, params: params || {} }) + '\n';
      try { this.socket.write(frame, 'utf8'); }
      catch (e) { clearTimeout(timer); this.pending.delete(id); rej(fail('E_CDP_DOWN', `写入失败：${e.message}`)); }
    });
  }

  destroy() {
    try { this.socket && this.socket.destroy(); } catch {}
    this.socket = null;
  }
}

// 权限预设偏好：只读 / 需确认类优先，最后才退到 auto（自动执行工具）。
const PERMISSION_PREFERENCE = ['readonly', 'read-only', 'plan', 'ask', 'manual', 'auto'];

function pickModel(models) {
  const enabled = (models || []).filter((m) => m && m.enabled !== false && m.selectionId);
  if (!enabled.length) return null;
  return enabled[0];   // catalog 顺序即默认顺序，取第一个可用默认模型
}

function pickPermission(permissions) {
  const enabled = (permissions || []).filter((p) => p && p.enabled !== false && p.selectionId);
  if (!enabled.length) return null;
  const rank = (p) => {
    const preset = String((p.metadata && p.metadata.preset) || '').toLowerCase();
    const i = PERMISSION_PREFERENCE.indexOf(preset);
    return i < 0 ? PERMISSION_PREFERENCE.length : i;
  };
  return [...enabled].sort((a, b) => rank(a) - rank(b))[0];
}

function dateStamp() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}`;
}

const randomHex = (n = 4) => Array.from({ length: n }, () => '0123456789abcdef'[Math.floor(Math.random() * 16)]).join('');

// ---------------- 会话工厂 ----------------
export function makeDshSession(opts = {}) {
  const {
    endpointFile = DEFAULT_ENDPOINT_FILE,
    namespace = DEFAULT_NAMESPACE,
    sessionId = `moa-probe-${dateStamp()}-${randomHex(4)}`,
    cwd = homedir(),
    agentPreset = 'standard',
    timeoutMs = DEFAULT_TIMEOUT_MS,
    pollMs = POLL_MS,
    discover = true,
  } = opts;

  let client = null;
  let endpoint = null;
  let selections = { model: null, permission: null };
  let modelInfo = null;
  let permissionInfo = null;
  let promptText = '';
  let baselineSeq = -1;
  let baselineIds = new Set();
  let turnStarted = false;
  let state = null;

  const session = {
    spec: { timeoutMs },
    sessionId,

    async open() {
      endpoint = readEndpoint(endpointFile);
      client = new RpcClient(endpoint);
      await client.connect(5000);
      const init = await client.request('initialize', {
        authToken: endpoint.token,
        protocolVersion: '1.0',
        runtime: 'dsh',
        sessionNamespace: namespace,
      }, RPC_CALL_TIMEOUT_MS);
      this.identity = init && init.identity;
      this.features = init && init.features;
      this.storage = init && init.storage;

      if (discover) {
        const catalog = await client.request('catalog.listModels', { limit: 100 }, RPC_CALL_TIMEOUT_MS);
        const model = pickModel(catalog && catalog.models);
        if (!model) throw fail('E_MODEL_NOT_READY', 'catalog.listModels 没有可用模型');
        selections.model = model.selectionId;
        modelInfo = { selectionId: model.selectionId, title: model.title, provider: model.metadata && model.metadata.providerName };

        let perms = null;
        try {
          perms = await client.request('catalog.listPermissions', {}, RPC_CALL_TIMEOUT_MS);
        } catch (e) {
          perms = null;   // 权限目录不可用不致命，send 时再按服务端默认走
        }
        const perm = pickPermission(perms && perms.permissions);
        if (perm) {
          selections.permission = perm.selectionId;
          permissionInfo = { selectionId: perm.selectionId, title: perm.title, preset: perm.metadata && perm.metadata.preset };
        }
      }
      return this;
    },

    async focus() { return true; },   // RPC 通道没有输入框焦点概念，保留同名步骤对齐 runOnce

    async paste(prompt) {
      promptText = String(prompt || '');
      if (!promptText.trim()) throw fail('E_USAGE', 'prompt 为空');
      return promptText.length;
    },

    async snapshot() {
      const snap = await client.request('session.getSnapshot', { sessionId }, RPC_CALL_TIMEOUT_MS);
      const items = Array.isArray(snap.items) ? snap.items : [];
      baselineSeq = Number((snap.watermark && snap.watermark.seq) ?? -1);
      baselineIds = new Set(items.map((it) => it.id).filter(Boolean));
      state = snap;
      return items.map((it) => (it.content && it.content.text) || '').join('\n');
    },

    async send(ms = timeoutMs) {
      // one-session-one-writer：发送前看状态，会话正在跑就回 E_BUSY，不抢写。
      try {
        const st = await client.request('session.getState', { sessionId }, RPC_CALL_TIMEOUT_MS);
        state = st;
        const s = String(st && st.status || '');
        if (['running', 'starting', 'waiting_approval'].includes(s)) {
          throw fail('E_BUSY', `会话 ${sessionId} 状态=${s}，上一轮未结束`);
        }
      } catch (e) {
        if (e.code === 'E_BUSY') throw e;
        // SESSION_NOT_FOUND：会话还不存在，下面走 createAndStart；其它读取错误不阻断发送
      }

      const clientMessageId = `moa-${Date.now()}-${randomHex(6)}`;
      const params = {
        sessionId,
        content: promptText,
        clientMessageId,
        cwd,
      };

      let method = 'session.startTurn';
      let created = false;
      try {
        await client.request('session.getState', { sessionId }, RPC_CALL_TIMEOUT_MS);
      } catch (e) {
        if (e.code === 'E_NO_PAGE') created = true;
      }
      if (created) {
        method = 'session.createAndStart';
        if (!selections.model) throw fail('E_CONFIG', '新建会话需要模型选择，但目录发现失败');
        params.selections = { model: selections.model };
        if (selections.permission) params.selections.permission = selections.permission;
        if (agentPreset) params.agentPreset = agentPreset;
      }

      const result = await client.request(method, params, Math.max(RPC_CALL_TIMEOUT_MS, Number(ms) || timeoutMs));
      if (result && result.ok === false) {
        const code = mapBridgeCode(result.code, false);
        throw fail(code, `[${result.code || ''}] ${result.message || ''}`);
      }
      turnStarted = true;
      this.lastResult = result;
      return true;
    },

    async readAnswer({ canary = '', timeoutMs: tmo = timeoutMs, baseline = '' } = {}) {
      const deadline = Date.now() + Number(tmo || timeoutMs);
      let lastText = '';
      let lastSnapshot = null;

      while (Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, pollMs));
        let snap;
        try {
          snap = await client.request('session.getSnapshot', { sessionId }, RPC_CALL_TIMEOUT_MS);
        } catch (e) {
          if (e.code === 'E_NO_PAGE') throw e;
          continue;   // 瞬态读取失败，下一轮再试
        }
        lastSnapshot = snap;
        const items = Array.isArray(snap.items) ? snap.items : [];

        const isNew = (it) => {
          if (baselineIds.has(it.id)) return false;
          const lastSeq = Number((it.source && (it.source.lastSeq ?? it.source.seq)) ?? -1);
          return lastSeq > baselineSeq;
        };
        const fresh = items.filter(isNew);

        const assistantTexts = fresh
          .filter((it) => it.type === 'message' && it.role === 'assistant')
          .map((it) => (it.content && it.content.text) || '')
          .filter(Boolean);

        const turnEnd = fresh.find((it) => it.type === 'turn.end');
        const text = assistantTexts.join('\n').trim();

        if (turnEnd) {
          if (!text) throw fail('E_EMPTY', '回合已结束但没有 assistant 文本');
          // 回合结束后再取一次快照，确认内容长度稳定（流式投影不会继续长）
          await new Promise((r) => setTimeout(r, pollMs));
          const stable = await client.request('session.getSnapshot', { sessionId }, RPC_CALL_TIMEOUT_MS).catch(() => null);
          if (stable) {
            const sItems = Array.isArray(stable.items) ? stable.items : [];
            const sText = sItems.filter((it) => it.type === 'message' && it.role === 'assistant' && isNew(it))
              .map((it) => (it.content && it.content.text) || '').filter(Boolean).join('\n').trim();
            if (sText) lastText = sText;
          } else {
            lastText = text;
          }
          return lastText;
        }

        if (text) lastText = text;
      }

      if (lastText) return lastText;   // 超时但已有部分内容：交给 classify 判 canary
      throw fail('E_TIMEOUT', `${Math.round(tmo / 1000)}s 未等到回合结束`);
    },

    async close() {
      // 退出前收尾：若回合还在跑，best-effort 中断；再断开 TCP，不留挂着的连接。
      if (client && turnStarted) {
        try { await client.request('session.interrupt', { sessionId }, 5000); } catch {}
      }
      if (client) client.destroy();
      client = null;
    },

    // 探测/报告用：把发现到的选择项带出去（不写死）
    selections() {
      return { model: modelInfo, permission: permissionInfo, namespace, sessionId };
    },
  };

  return session;
}

// ---------------- 只读探测（不投递消息） ----------------
export async function probeDsh(opts = {}) {
  const endpointFile = opts.endpointFile || DEFAULT_ENDPOINT_FILE;
  const out = {
    channel: 'dsh',
    code: 'OK',
    rc: 0,
    detail: '',
    endpoint: null,
    initialized: false,
    identity: null,
    features: null,
    models: [],
    permissions: [],
    sessions: [],
  };

  let ep;
  try {
    ep = readEndpoint(endpointFile);
  } catch (e) {
    out.code = e.code; out.rc = CODES[e.code] ? CODES[e.code].rc : 26;
    out.detail = e.message;
    return out;
  }
  out.endpoint = { host: ep.host, port: ep.port, pid: ep.pid || null };

  let client = null;
  try {
    client = new RpcClient(ep);
    await client.connect(5000);
    const init = await client.request('initialize', {
      authToken: ep.token,
      protocolVersion: '1.0',
      runtime: 'dsh',
      sessionNamespace: opts.namespace || DEFAULT_NAMESPACE,
    }, RPC_CALL_TIMEOUT_MS);
    out.initialized = true;
    out.identity = init && init.identity;
    out.features = init && init.features;

    const catalog = await client.request('catalog.listModels', { limit: 100 }, RPC_CALL_TIMEOUT_MS);
    out.models = (catalog && catalog.models || []).map((m) => ({
      selectionId: m.selectionId, title: m.title, enabled: m.enabled !== false,
      provider: m.metadata && m.metadata.providerName,
    }));

    try {
      const perms = await client.request('catalog.listPermissions', {}, RPC_CALL_TIMEOUT_MS);
      out.permissions = (perms && perms.permissions || []).map((p) => ({
        selectionId: p.selectionId, title: p.title, enabled: p.enabled !== false,
        preset: p.metadata && p.metadata.preset, description: p.description || '',
      }));
    } catch (e) {
      out.permissions = [];
      out.permissionError = `${e.code}: ${e.message}`;
    }

    const list = await client.request('session.list', { limit: 100 }, RPC_CALL_TIMEOUT_MS);
    out.sessions = (list && list.sessions || []).map((s) => ({
      sessionId: s.sessionId, title: s.title, live: s.metadata && s.metadata.live, orderingTime: s.orderingTime,
    }));
  } catch (e) {
    out.code = e.code || 'E_UNKNOWN';
    out.rc = CODES[out.code] ? CODES[out.code].rc : 26;
    out.detail = e.message;
  } finally {
    if (client) client.destroy();
  }
  return out;
}

export { codeOf };
