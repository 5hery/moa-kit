// clients/doubao_cdp.mjs — 豆包桌面端 CDP 通道（零依赖，Node ≥20 内置 WebSocket）
//
// 兼容 contract.runOnce：makeDoubaoSession() 返回实现
//   open() → focus(timeoutMs) → paste(prompt, timeoutMs) → snapshot()
//   → send(timeoutMs) → readAnswer({prompt, canary, timeoutMs, baseline}) → close()
// 六个方法的会话。错误码一律取自 contract.mjs 的 CODES，不在本文件另造码表。
//
// 安全约定（硬性）：
//   1. open() 里先在豆包 UI 点「新对话」，attach 的必须是新开的对话页；
//   2. protectedIds 里的会话 id 只允许作为点新对话的来源页，绝不注入提示词；
//   3. 新对话开不出来时抛 E_NO_PAGE，不许往受保护会话里发。
import { existsSync, readdirSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { CODES, textMatched } from './contract.mjs';

const fail = (code, message) => Object.assign(new Error(message || code), { code });

// ---------------- 选择器（2026-12-16 实测 9444 端口，豆包桌面端） ----------------
export const SELECTORS = {
  editor: '[data-testid="chat_input_input"] [contenteditable="true"]',
  sendBox: '[data-testid="chat_input"]',
  // 两种实测形态：会话页 header 的 button[data-testid="create_conversation_button"]；
  // 欢迎态下只剩侧栏 nav item（class 含 sidebar_nav_item，文本以「新对话」开头）。
  newChatButton: 'button[data-testid="create_conversation_button"], 侧栏 nav item[文本=新对话]',
};

const SEND_EXCLUDE_TESTID = new Set([
  'upload_file_button',
  'chat_input_action_mode',
  'chat_input_action_model',
]);
const STOP_WORDS = ['停止生成', '停止回答', '停止输出'];
const CHAT_URL_RE = /doubao-chat\/chat/;
const BG_URL_RE = /doubao-background/;
const CHAT_ID_RE = /doubao-chat\/chat\/([^/?#]+)/;

// exe 路径按 %LOCALAPPDATA% 推导，不写死用户名；找不到返回 null（CDP 探测本身不需要它）。
function resolveExe() {
  const local = process.env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local');
  const direct = join(local, 'Doubao', 'Application', 'app', 'Doubao.exe');
  if (existsSync(direct)) return direct;
  const appBase = join(local, 'Doubao', 'Application');
  try {
    let best = null;
    let bestMs = -1;
    for (const name of readdirSync(appBase)) {
      const cand = join(appBase, name, 'Doubao.exe');
      if (existsSync(cand)) {
        const ms = statSync(cand).mtimeMs;
        if (ms > bestMs) { best = cand; bestMs = ms; }
      }
    }
    return best;
  } catch {
    return null;
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const convId = (url) => { const m = CHAT_ID_RE.exec(String(url || '')); return m ? m[1] : ''; };

export function defaultSpec(options = {}) {
  return {
    port: Number(options.port || process.env.DOUBO_CDP_PORT || 9444),
    exe: options.exe || resolveExe(),
    timeoutMs: Number(options.timeoutMs || 240000),
    protectedIds: Array.isArray(options.protectedIds) ? options.protectedIds : [],
    editor: [SELECTORS.editor],
  };
}

class DoubaoSession {
  constructor(spec) {
    this.spec = spec;
    this.ws = null;
    this.id = 0;
    this.pending = new Map();
    this.page = null;
    this.editorSel = SELECTORS.editor;
    this.sendWay = '';
  }

  // ---------- CDP 基础 ----------
  async listTargets() {
    const res = await fetch(`http://127.0.0.1:${this.spec.port}/json/list`, { signal: AbortSignal.timeout(5000) });
    return res.json();
  }

  async attach(page) {
    this.page = page;
    this.ws = new WebSocket(page.webSocketDebuggerUrl);
    await new Promise((res, rej) => {
      const t = setTimeout(() => rej(fail('E_CDP_DOWN', 'ws open timeout')), 5000);
      this.ws.addEventListener('open', () => { clearTimeout(t); res(); }, { once: true });
      this.ws.addEventListener('error', (e) => { clearTimeout(t); rej(fail('E_CDP_DOWN', String(e && e.message))); }, { once: true });
    });
    this.ws.addEventListener('message', (e) => {
      const m = JSON.parse(e.data);
      if (m.id && this.pending.has(m.id)) { this.pending.get(m.id)(m); this.pending.delete(m.id); }
    });
  }

  call(method, params = {}) {
    return new Promise((res, rej) => {
      const i = ++this.id;
      const t = setTimeout(() => rej(fail('E_TIMEOUT', method)), 10000);
      this.pending.set(i, (m) => { clearTimeout(t); res(m); });
      this.ws.send(JSON.stringify({ id: i, method, params }));
    });
  }

  async ev(expr) {
    const r = await this.call('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
    const details = r.result && r.result.exceptionDetails;
    if (details) {
      throw fail('E_UNKNOWN', details.text || (details.exception && details.exception.description) || 'eval error');
    }
    const ro = r.result && r.result.result;
    return ro ? ro.value : undefined;
  }

  async click(x, y) {
    for (const type of ['mousePressed', 'mouseReleased']) {
      await this.call('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1 });
    }
  }

  // ---------- 契约六方法 ----------
  async open() {
    let list;
    try {
      list = await this.listTargets();
    } catch (e) {
      throw fail('E_CDP_DOWN', `port ${this.spec.port}: ${e && e.message}`);
    }
    const pages = (Array.isArray(list) ? list : [])
      .filter((t) => t.type === 'page' && t.webSocketDebuggerUrl && !BG_URL_RE.test(t.url || ''));
    const chatPages = pages.filter((t) => CHAT_URL_RE.test(t.url || ''));
    if (!chatPages.length) throw fail('E_NO_PAGE', `${pages.length} 个页面里没有 doubao-chat 会话页`);

    const source = chatPages[0];
    await this.attach(source);
    await this.openNewChat(source);
    return this;
  }

  // 在 UI 里开新对话，并把连接切到新对话页；受保护会话绝不作为注入目标。
  async openNewChat(source) {
    const oldIds = new Set([source.id]);
    await this.triggerNewChat();

    const deadline = Date.now() + 10000;
    let chosen = null;
    while (Date.now() < deadline) {
      await sleep(600);
      let list;
      try { list = await this.listTargets(); } catch { continue; }
      const chatPages = (Array.isArray(list) ? list : [])
        .filter((t) => t.type === 'page' && t.webSocketDebuggerUrl && CHAT_URL_RE.test(t.url || '') && !BG_URL_RE.test(t.url || ''));
      const fresh = chatPages.find((t) => !oldIds.has(t.id));
      if (fresh) { chosen = fresh; break; }
      const same = chatPages.find((t) => t.id === source.id);
      if (same && !this.spec.protectedIds.includes(convId(same.url))) { chosen = same; break; }
    }
    if (!chosen) throw fail('E_NO_PAGE', '新对话未出现，拒绝向受保护会话注入');
    if (this.spec.protectedIds.includes(convId(chosen.url))) throw fail('E_NO_PAGE', '新目标仍命中受保护会话');

    // 只有换到新 target 才重挂 WebSocket；同 target 复用已有连接，避免双连接争用。
    if (chosen.id !== source.id) {
      try { this.ws.close(); } catch {}
      await this.attach(chosen);
    }
    await this.waitEditor(8000);
  }

  async triggerNewChat() {
    const ok = await this.ev(`(() => {
      const match = (x) => {
        const cls = x.className || '';
        const tid = x.getAttribute('data-testid') || '';
        const vis = x.offsetWidth || x.offsetHeight;
        return vis && (/sidebar_nav_item/.test(cls) || tid === 'create_conversation_button');
      };
      const all = [...document.querySelectorAll('button,div[role="button"],a,div')].filter(match);
      const text = (x) => /^新对话/.test((x.innerText || '').trim());
      // 优先点内层 nav item（事件处理器挂在它上面），其次 header button，最后兜底首个匹配
      const hit = all.find((x) => /sidebar_nav_item/.test(x.className || '') && text(x))
        || all.find((x) => x.tagName === 'BUTTON' && text(x))
        || all.find(text);
      if (!hit) return false;
      hit.click();
      return true;
    })()`);
    if (ok) return;
    // 兜底：快捷键 Ctrl+Shift+K（侧栏「新对话」标注的热键）
    for (const type of ['rawKeyDown', 'keyUp']) {
      await this.call('Input.dispatchKeyEvent', {
        type, key: 'k', code: 'KeyK', modifiers: (2 | 4),
        windowsVirtualKeyCode: 75, nativeVirtualKeyCode: 75,
      });
    }
  }

  async waitEditor(timeoutMs) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const n = await this.ev(`document.querySelectorAll(${JSON.stringify(SELECTORS.editor)}).length`);
      if (n) return true;
      await sleep(300);
    }
    throw fail('E_NO_EDITOR', `新对话页 ${timeoutMs}ms 内未出现输入区`);
  }

  async focus() {
    const has = await this.ev(`(() => {
      const e = document.querySelector(${JSON.stringify(SELECTORS.editor)});
      if (!e) return false;
      e.scrollIntoView({ block: 'center' });
      try { e.focus(); } catch {}
      return true;
    })()`);
    if (!has) throw fail('E_NO_EDITOR', SELECTORS.editor);
    try {
      const doc = await this.call('DOM.getDocument', { depth: 1 });
      const q = await this.call('DOM.querySelector', { nodeId: doc.result.root.nodeId, selector: SELECTORS.editor });
      if (q.result && q.result.nodeId) await this.call('DOM.focus', { nodeId: q.result.nodeId });
    } catch {}
    await sleep(300);
    return true;
  }

  async editorText() {
    return this.ev(`(() => {
      const e = document.querySelector(${JSON.stringify(SELECTORS.editor)});
      if (!e) return '';
      return e.innerText || e.textContent || '';
    })()`);
  }

  async editorLen() { return String(await this.editorText() || '').length; }

  async clearEditor() {
    await this.focus();
    for (const type of ['rawKeyDown', 'keyUp']) {
      await this.call('Input.dispatchKeyEvent', {
        type, key: 'a', code: 'KeyA', modifiers: 2,
        windowsVirtualKeyCode: 65, nativeVirtualKeyCode: 65,
        ...(type === 'rawKeyDown' ? { commands: ['selectAll'] } : {}),
      });
    }
    for (const type of ['rawKeyDown', 'keyUp']) {
      await this.call('Input.dispatchKeyEvent', { type, key: 'Backspace', code: 'Backspace', windowsVirtualKeyCode: 8, nativeVirtualKeyCode: 8 });
    }
    await sleep(400);
    return (await this.editorLen()) <= 1;
  }

  async dismissModals() {
    const LABELS = ['暂不开启', '稍后再说', '我知道了', '不再提示', '取消', '关闭'];
    let n = 0;
    for (let i = 0; i < 3; i++) {
      const body = (await this.ev('document.body.innerText')) || '';
      if (!LABELS.some((d) => body.includes(d))) break;
      let hit = false;
      for (const d of LABELS) {
        const box = await this.ev(`(() => {
          const b = [...document.querySelectorAll('button,a,div[role="button"]')]
            .find((x) => ((x.innerText || '').trim() === ${JSON.stringify(d)}) && (x.offsetWidth || x.offsetHeight));
          if (!b) return null;
          const q = b.getBoundingClientRect();
          return { x: Math.round(q.x + q.width / 2), y: Math.round(q.y + q.height / 2) };
        })()`);
        if (box) { await this.click(box.x, box.y); hit = true; n++; break; }
      }
      if (!hit) break;
      await sleep(600);
    }
    return n;
  }

  async paste(prompt) {
    const text = String(prompt);
    if (!text) throw fail('E_USAGE', 'prompt 为空');
    await this.dismissModals();
    const mine = text.replace(/\s+/g, '');
    const okText = (got) => textMatched(got, mine);

    if ((await this.editorLen()) > 0) {
      const cleared = await this.clearEditor();
      if (!cleared) {
        await this.ev(`(() => {
          const e = document.querySelector(${JSON.stringify(SELECTORS.editor)});
          if (!e) return false;
          e.innerText = '';
          e.dispatchEvent(new Event('input', { bubbles: true }));
          return true;
        })()`);
        await sleep(300);
      }
    }

    for (let i = 0; i < text.length; i += 1200) {
      await this.call('Input.insertText', { text: text.slice(i, i + 1200) });
      await sleep(60);
    }
    let last = '';
    for (let i = 0; i < 6; i++) {
      await sleep(300);
      last = await this.editorText();
      if (okText(last)) return String(last).length;
    }

    // 剪贴板兜底：DOM 注入没对上时才走
    const wrote = await this.ev(`(async () => { try { await navigator.clipboard.writeText(${JSON.stringify(text)}); return true; } catch { return false; } })()`);
    if (!wrote) {
      const { execFileSync } = await import('node:child_process');
      const b64 = Buffer.from(text, 'utf8').toString('base64');
      const cmd = `[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${b64}')) | Set-Clipboard`;
      const errs = [];
      let done = false;
      for (const shell of ['pwsh', 'powershell']) {
        try { execFileSync(shell, ['-NoProfile', '-NonInteractive', '-Command', cmd], { timeout: 20000 }); done = true; break; }
        catch (e) { errs.push(`${shell}:${(e && e.code) || (e && e.message)}`); }
      }
      if (!done) throw fail('E_CLIPBOARD', errs.join(' | ').slice(0, 180));
    }
    for (const type of ['rawKeyDown', 'keyUp']) {
      await this.call('Input.dispatchKeyEvent', {
        type, key: 'v', code: 'KeyV', modifiers: 2,
        windowsVirtualKeyCode: 86, nativeVirtualKeyCode: 86,
        ...(type === 'rawKeyDown' ? { commands: ['paste'] } : {}),
      });
    }
    for (let i = 0; i < 20; i++) {
      await sleep(400);
      last = await this.editorText();
      if (okText(last)) return String(last).length;
    }
    throw fail('E_INPUT_INCOMPLETE', `写进去的内容对不上原文：读到 ${mine.length ? String(last).replace(/\s+/g, '').length : 0} 字 / 期望 ${mine.length} 字`);
  }

  async snapshot() { return (await this.ev('document.body ? document.body.innerText : ""')) || ''; }

  async send() {
    const before = String(await this.editorText() || '');
    const gone = async () => {
      await sleep(900);
      const a = String(await this.editorText() || '');
      return !a || a.length < before.length * 0.5;
    };

    // 1) 回车发送（豆包输入区原生支持 Enter）
    for (let i = 0; i < 3; i++) {
      await this.focus();
      await sleep(250);
      await this.call('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13, text: '\r', unmodifiedText: '\r' });
      await this.call('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13 });
      await sleep(1200);
      const after = String(await this.editorText() || '');
      if (!after || after.length < before.length * 0.5) { this.sendWay = 'Enter'; return true; }
    }

    // 2) 点发送按钮：chat_input 内最后一个可见 svg 按钮，排除工具栏/技能栏
    const btn = await this.ev(`(() => {
      const box = document.querySelector(${JSON.stringify(SELECTORS.sendBox)});
      if (!box) return null;
      const cands = [...box.querySelectorAll('button')].filter((b) => {
        const r = b.getBoundingClientRect();
        if (r.width <= 0 || r.height <= 0) return false;
        const tid = b.getAttribute('data-testid') || '';
        if (${JSON.stringify([...SEND_EXCLUDE_TESTID])}.includes(tid)) return false;
        if (/^skill_bar_button/.test(tid)) return false;
        return !!b.querySelector('svg');
      });
      if (!cands.length) return null;
      const b = cands[cands.length - 1];
      const q = b.getBoundingClientRect();
      return { x: Math.round(q.x + q.width / 2), y: Math.round(q.y + q.height / 2), disabled: !!b.disabled || b.getAttribute('aria-disabled') === 'true' };
    })()`);
    if (!btn) throw fail('E_NO_SEND_BUTTON', 'chat_input 内没有可用的 svg 发送按钮');
    if (btn.disabled) throw fail('E_SEND_DISABLED', '发送按钮 disabled（模型未就绪或输入为空）');
    await this.click(btn.x, btn.y);
    if (await gone()) { this.sendWay = 'button'; return true; }
    throw fail('E_SEND_DISABLED', '回车与按钮点击后输入框都未清空');
  }

  async isGenerating() {
    return this.ev(`(() => {
      for (const b of document.querySelectorAll('button,[role="button"]')) {
        const r = b.getBoundingClientRect();
        if (r.width <= 0 || r.height <= 0) continue;
        const t = (b.innerText || b.getAttribute('aria-label') || '').trim();
        if (${JSON.stringify(STOP_WORDS)}.includes(t)) return true;
      }
      return false;
    })()`);
  }

  async scanOtherPages(needle) {
    let list;
    try {
      const res = await fetch(`http://127.0.0.1:${this.spec.port}/json/list`, { signal: AbortSignal.timeout(3000) });
      list = await res.json();
    } catch { return ''; }
    for (const t of (Array.isArray(list) ? list : [])) {
      if (t.type !== 'page' || !t.webSocketDebuggerUrl) continue;
      if (t.id === (this.page && this.page.id)) continue;
      if (!CHAT_URL_RE.test(t.url || '') || BG_URL_RE.test(t.url || '')) continue;
      const tmp = new DoubaoSession(this.spec);
      try {
        tmp.page = t;
        tmp.ws = new WebSocket(t.webSocketDebuggerUrl);
        await new Promise((res2) => { tmp.ws.addEventListener('open', () => res2(), { once: true }); setTimeout(res2, 3000); });
        tmp.ws.addEventListener('message', (e) => {
          const m = JSON.parse(e.data);
          if (m.id && tmp.pending.has(m.id)) { tmp.pending.get(m.id)(m); tmp.pending.delete(m.id); }
        });
        const txt = (await tmp.ev('document.body.innerText')) || '';
        if (needle && txt.includes(needle)) return txt;
      } catch { /* 单页失败不影响主链路 */ } finally { try { tmp.ws && tmp.ws.close(); } catch {} }
    }
    return '';
  }

  async readAnswer({ prompt, canary = '', timeoutMs = 240000, baseline = '' } = {}) {
    const deadline = Date.now() + timeoutMs;
    let last = '', stable = 0, seen = '';
    while (Date.now() < deadline) {
      await sleep(1500);
      const full = (await this.ev('document.body ? document.body.innerText : ""')) || '';
      const txt = baseline && full.length > baseline.length && full.startsWith(baseline) ? full.slice(baseline.length) : full;
      const generating = await this.isGenerating();
      const hit = canary ? txt.includes(canary) : /[一-龥A-Za-z0-9]{20,}/.test(txt);
      if (txt.length === last.length && hit) stable++; else stable = 0;
      if (hit) seen = txt;
      // 完成判据：命中目标标记 + 长度连续稳定；生成中（停止生成按钮还在）不算完
      if (hit && stable >= 2 && !generating) return seen;
      if (hit && stable >= 3) return seen;
      if (!seen && canary) {
        const other = await this.scanOtherPages(canary);
        if (other) return other;
      }
    }
    if (seen) return seen;
    throw fail('E_TIMEOUT', `${Math.round(timeoutMs / 1000)}s 无目标内容`);
  }

  async close() { try { this.ws && this.ws.close(); } catch {} }
}

// ---------------- 对外入口 ----------------
export function makeDoubaoSession(options = {}) {
  return new DoubaoSession(defaultSpec(options));
}

// 只读探测：不点击、不注入、不导航。返回能力矩阵需要的字段。
export async function probeDoubao(options = {}) {
  const spec = defaultSpec(options);
  const out = {
    client: 'doubao', kind: 'cdp', port: spec.port, exe: spec.exe,
    canOpen: false, canSend: false, canRead: false, canary: false,
    editors: [], sendButtons: [], title: '', targets: [], code: 'E_UNKNOWN', detail: '',
  };
  let list;
  try {
    const res = await fetch(`http://127.0.0.1:${spec.port}/json/list`, { signal: AbortSignal.timeout(5000) });
    list = await res.json();
  } catch (e) {
    out.code = 'E_CDP_DOWN';
    out.detail = String(e && e.message);
    return out;
  }
  const pages = (Array.isArray(list) ? list : []).filter((t) => t.type === 'page' && t.webSocketDebuggerUrl);
  out.targets = pages.map((t) => ({ id: t.id, url: t.url, title: t.title || '' }));
  const chat = pages.find((t) => CHAT_URL_RE.test(t.url || '') && !BG_URL_RE.test(t.url || ''));
  if (!chat) { out.code = 'E_NO_PAGE'; out.detail = '无 doubao-chat 会话页'; return out; }

  const s = new DoubaoSession(spec);
  try {
    await s.attach(chat);
    out.canOpen = true;
    out.title = chat.title || chat.url || '';
    const n = await s.ev(`document.querySelectorAll(${JSON.stringify(SELECTORS.editor)}).length`);
    if (n) out.editors.push(`${SELECTORS.editor} ×${n}`);
    const send = await s.ev(`(() => {
      const box = document.querySelector(${JSON.stringify(SELECTORS.sendBox)});
      if (!box) return 0;
      return [...box.querySelectorAll('button')].filter((b) => { const r = b.getBoundingClientRect(); return r.width > 0 && r.height > 0; }).length;
    })()`);
    if (send) out.sendButtons.push(`${SELECTORS.sendBox} button ×${send}`);
    out.canSend = out.sendButtons.length > 0;
    out.canRead = true;
    out.code = 'OK';
  } catch (e) {
    out.code = e.code || 'E_UNKNOWN';
    out.detail = e.message || String(e);
  } finally { await s.close(); }
  return out;
}

export { CODES };
