// Modified by moa-kit contributors (2026-12-14) from a2632093145/multi-model-orchestration -- see NOTICE for the change summary.
// clients/adapters.mjs — 六个对外客户端的商用适配器（CDP / 配置文件两条路径）
// 只负责"怎么跟这个客户端说话"，码表、重试、日志、判读一律走 contract.mjs。
// 端口与选择器是"实测得到的默认值"，不是事实来源：本机差异一律从 moa.config.json 的 clients 段覆盖。
// 可执行文件路径**不写死用户名**：按 %LOCALAPPDATA% / %APPDATA% 推导，版本号目录取最新一个。
// 找不到就留 null —— 只有"需要启动客户端"的场景才用得到它，CDP 探测本身只看端口。
import { readFileSync, existsSync, readdirSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { classify, lastReviewerJson, textMatched } from './contract.mjs';
import { loadConfig, applyClientOverrides } from '../lib/config.mjs';
import { makeDshSession, probeDsh as probeDshBridge } from './dsh_jsonrpc.mjs';
import { makeDoubaoSession, probeDoubao } from './doubao_cdp.mjs';
import { makeCodexSession } from './codex_cli.mjs';

const fail = (code, message) => Object.assign(new Error(message || code), { code });
const LOCAL = process.env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local');
const ROAMING = process.env.APPDATA || join(homedir(), 'AppData', 'Roaming');

// base/<版本目录>/<exe> 这种安装布局：先看 base 下有没有，没有再逐层往下、取最新修改的那个
function newestExe(base, exeName, depth = 2) {
  try {
    if (!existsSync(base)) return null;
    const direct = join(base, exeName);
    if (existsSync(direct)) return direct;
    if (depth <= 1) return null;
    let best = null, bestMs = -1;
    for (const name of readdirSync(base)) {
      const cand = newestExe(join(base, name), exeName, depth - 1);
      if (!cand || !existsSync(cand)) continue;
      const ms = statSync(cand).mtimeMs;
      if (ms > bestMs) { best = cand; bestMs = ms; }
    }
    return best;
  } catch { return null; }
}
const flatExe = (p) => (p && existsSync(p) ? p : null);

// ---------------- 注册表 ----------------
export const CLIENTS = {
  qwenwork: {
    id: 'qwenwork', label: '千问办公 QwenWorkCN（桌面端）', kind: 'cdp', port: 9334,
    exe: newestExe(join(LOCAL, 'Programs', 'QwenWorkCN'), 'QwenWorkCN.exe'),
    match: [], // 空 = 取第一个可连接页面
    editor: ['[contenteditable="true"]', 'textarea'],
    send: ['button[aria-label="发送消息"]', 'button[class*="send"]'],
    answer: 'body',
    timeoutMs: 300000, maxChars: 7000, uiVariants: ['普通可编辑区（contenteditable），页面渲染 pretty JSON'],
  },
  qianwen: {
    id: 'qianwen', label: '千问客户端（mini-window-chat）', kind: 'cdp', port: 9333,
    exe: flatExe(join(LOCAL, 'Programs', 'Qianwen', 'Qianwen.exe')),
    match: ['mini-window-chat'], pick: 'last',
    editor: ['textarea.ant-input', 'textarea'],
    send: [],            // 实测无稳定发送按钮（两个 button 类名相同），走 Enter
    enterToSend: true,
    answer: 'body',
    timeoutMs: 240000, maxChars: 6000, uiVariants: ['小窗 mini-window-chat：textarea.ant-input + Enter 发送', '另一入口 QianwenApp\\qianwen.exe（5.2.0.298，loginitem 启动）未验证'],
  },
  codex: {
    id: 'codex', label: 'codex（CLI 非交互 exec）', kind: 'cli', module: 'codex', port: null,
    configPath: join(homedir(), '.codex', 'config.toml'),
    exe: newestExe(join(homedir(), '.vscode', 'extensions'), 'codex.exe', 4)
      || newestExe(join(LOCAL, 'Programs', 'nodejs', 'node_modules', '@openai'), 'codex.exe', 5),
    timeoutMs: 240000, maxChars: 0, uiVariants: ['无聊天 UI；codex exec --json -o 取最后一条 agent_message'],
  },
  cherry: {
    id: 'cherry', label: 'Cherry Studio（本地多模型客户端）', kind: 'cdp', port: 9442,
    exe: flatExe(join(LOCAL, 'Programs', 'Cherry Studio', 'Cherry Studio.exe')),
    match: [],
    editor: ['textarea.ant-input', 'textarea', '[contenteditable="true"]'],
    send: ['i.icon-ic_send', 'button[class*="send"]'],
    enterToSend: true,
    answer: 'body',
    timeoutMs: 180000, maxChars: 6000, uiVariants: ['Ant Design 面板 + Tailwind；发送键是 i.iconfont.icon-ic_send（无 aria-label）', 'provider 报错文案：连接失败／API 密钥无效'],
    configHints: [join(ROAMING, 'CherryStudio', 'config.json')],
  },
  qw_drive: {
    id: 'qw_drive', label: 'qw_drive.mjs 实机 CDP 路径（= qwenwork 通道）', kind: 'cdp', port: 9334,
    exe: newestExe(join(LOCAL, 'Programs', 'QwenWorkCN'), 'QwenWorkCN.exe'),
    match: [], editor: ['[contenteditable="true"]'], send: ['button[aria-label="发送消息"]'], answer: 'body',
    timeoutMs: 300000, maxChars: 7000, uiVariants: ['同 qwenwork；额外要求"任务已完成"文案 + 连续两次稳定'],
  },
  dsh: {
    id: 'dsh', label: 'DSH Desktop（本机 JSON-RPC bridge）', kind: 'dsh', port: null,
    exe: flatExe(join(process.env.ProgramFiles || 'C:\\Program Files', 'DSH Desktop', 'DSH Desktop.exe'))
      || newestExe(join(LOCAL, 'Programs', 'DSH Desktop'), 'DSH Desktop.exe'),
    endpointFile: join(homedir(), '.dsh', 'agents-anywhere', 'bridge', 'endpoint.json'),
    timeoutMs: 240000, maxChars: 7000,
    uiVariants: ['TCP NDJSON JSON-RPC 2.0；端口与 token 每次现读 endpoint.json，不写死；专用会话 moa-probe-*'],
  },
  'doubao-cdp': {
    id: 'doubao-cdp', label: '豆包桌面客户端（CDP 9444）', kind: 'cdp', module: 'doubao', port: 9444,
    exe: flatExe(join(LOCAL, 'Doubao', 'Application', 'app', 'Doubao.exe')),
    match: ['doubao-chat'], editor: ['[data-testid="chat_input_input"] [contenteditable="true"]'],
    send: ['[data-testid="chat_input"] button'], answer: 'body', enterToSend: true,
    protectedIds: ['38459992389111042'],
    timeoutMs: 240000, maxChars: 7000,
    uiVariants: ['先点「新对话」再注入；受保护会话 id 不允许注入；输入区 data-testid=chat_input_input；停止生成按钮用于判完成'],
  },
  'kimi-webbridge': {
    id: 'kimi-webbridge', label: 'Kimi Browser Extension（webbridge 10086）', kind: 'webbridge', port: 10086,
    exe: flatExe(join(homedir(), '.kimi-webbridge', 'bin', 'kimi-webbridge.exe')),
    timeoutMs: 180000, maxChars: 6000,
    uiVariants: ['浏览器扩展桥：POST /command {action,args,session}；本机实测 Kimi 网页未登录，发送被登录墙挡住（E_AUTH）'],
  },
};
export const clientIds = () => Object.keys(CLIENTS);
export const getClient = (id) => CLIENTS[id] || null;

// 本机差异只许从这里进：moa.config.json 的 clients 段可覆盖 port/exe/editor/send/match/enterToSend/timeoutMs/maxChars，
// 也可新增一个未收录的客户端（例："my-app": { kind:"cdp", port:9555, editor:["textarea"] }）。
// 注册表里写死的 exe 只是"装完没配也能跑"的兜底值，不是事实来源。
export const CONFIG_SOURCES = loadConfig()._sources;
applyClientOverrides(CLIENTS, loadConfig().clients);

// ---------------- CDP 会话 ----------------
class CdpSession {
  constructor(spec) { this.spec = spec; this.ws = null; this.id = 0; this.pending = new Map(); }

  async open() {
    const { port } = this.spec;
    let list;
    try {
      const res = await fetch(`http://127.0.0.1:${port}/json/list`, { signal: AbortSignal.timeout(4000) });
      list = await res.json();
    } catch (e) {
      throw fail('E_CDP_DOWN', `port ${port}: ${e && e.message}`);
    }
    const pages = (Array.isArray(list) ? list : []).filter((t) => t.type === 'page' && t.webSocketDebuggerUrl);
    const match = this.spec.match || [];
    const hit = match.length ? pages.filter((t) => match.some((m) => String(t.url || '').includes(m))) : pages;
    // 千问客户端会为每次对话再开一个 mini-window-chat?sessionId=... 页面，取最后一个才是当前会话
    const page = hit.length ? (this.spec.pick === 'last' ? hit[hit.length - 1] : hit[0]) : null;
    if (!page) throw fail('E_NO_PAGE', `${pages.length} 个页面都不匹配 ${JSON.stringify(match)}`);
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
    return this;
  }

  cdp(method, params = {}) {
    return new Promise((res, rej) => {
      const i = ++this.id;
      const t = setTimeout(() => rej(fail('E_TIMEOUT', method)), 10000);
      this.pending.set(i, (m) => { clearTimeout(t); res(m); });
      this.ws.send(JSON.stringify({ id: i, method, params }));
    });
  }

  async ev(expr) {
    const r = await this.cdp('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
    if (r.result && r.result.exceptionDetails) throw fail('E_UNKNOWN', r.result.exceptionDetails.text || 'eval error');
    return r.result?.result?.value;
  }

  async click(x, y) {
    for (const type of ['mousePressed', 'mouseReleased']) {
      await this.cdp('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1 });
    }
  }

  // 按可见文本点按钮（弹窗关闭、新任务按钮这类没有稳定选择器的元素）
  async clickText(label) {
    const box = await this.ev(`(() => {
      const b = [...document.querySelectorAll('button,a,div[role="button"]')]
        .find(x => ((x.innerText || '').trim() === ${JSON.stringify(label)}) && (x.offsetWidth || x.offsetHeight));
      if (!b) return null; const q = b.getBoundingClientRect();
      return { x: Math.round(q.x + q.width/2), y: Math.round(q.y + q.height/2) };
    })()`);
    if (!box) return false;
    await this.click(box.x, box.y);
    await new Promise((r) => setTimeout(r, 700));
    return true;
  }

  // 焦点：千问办公把焦点托管在自己的状态里（document.activeElement 常年是 BUTTON），
// 所以不拿 activeElement 当判据：DOM.focus 尽力而为，真正的"通了没有"用编辑区长度变化证明。
  async focus() {
    for (const sel of this.spec.editor) {
      const has = await this.ev(`(() => {
        const e = [...document.querySelectorAll(${JSON.stringify(sel)})].find(x => x.offsetWidth || x.offsetHeight);
        if (!e) return false;
        e.scrollIntoView({ block: 'center' });
        try { e.focus(); } catch {}
        return true;
      })()`);
      if (!has) continue;
      this.editorSel = sel;
      try {
        const doc = await this.cdp('DOM.getDocument', { depth: 1 });
        const q = await this.cdp('DOM.querySelector', { nodeId: doc.result.root.nodeId, selector: sel });
        if (q.result && q.result.nodeId) await this.cdp('DOM.focus', { nodeId: q.result.nodeId });
      } catch {}
      await new Promise((r) => setTimeout(r, 300));
      return true;
    }
    throw fail('E_NO_EDITOR', `试过 ${this.spec.editor.join(' | ')}`);
  }

  // 编辑区当前文本（按已认的选择器取，不依赖 activeElement）
  async editorText() {
    const sel = JSON.stringify(this.editorSel || (this.spec.editor && this.spec.editor[0]) || 'textarea');
    return this.ev(`(() => {
      const list = [...document.querySelectorAll(${sel})].filter(x => x.offsetWidth || x.offsetHeight);
      const e = list[list.length - 1];
      if (!e) return '';
      return e.tagName === 'TEXTAREA' ? (e.value || '') : (e.innerText || '');
    })()`);
  }

  async editorLen() { return String(await this.editorText() || '').length; }

  // 清空编辑区（复用前一轮残留会让 judge 误判）
  async clearEditor() {
    await this.focus();
    for (const type of ['rawKeyDown', 'keyUp']) {
      await this.cdp('Input.dispatchKeyEvent', { type, key: 'a', code: 'KeyA', modifiers: 2, windowsVirtualKeyCode: 65, nativeVirtualKeyCode: 65, ...(type === 'rawKeyDown' ? { commands: ['selectAll'] } : {}) });
    }
    for (const type of ['rawKeyDown', 'keyUp']) {
      await this.cdp('Input.dispatchKeyEvent', { type, key: 'Backspace', code: 'Backspace', windowsVirtualKeyCode: 8, nativeVirtualKeyCode: 8 });
    }
    await new Promise((r) => setTimeout(r, 400));
    return (await this.editorLen()) <= 1;   // 空的 contenteditable 常剩一个换行，算已清空
  }

  // 弹窗（沙箱授权、"暂不开启"这类）会吃键与点击，注入前先按文案点掉。
  // 千问办公每轮都可能弹一次，所以放在适配层而不是 CLI 壳里。
  async dismissModals() {
    const LABELS = ['暂不开启', '稍后再说', '我知道了', '不再提示', '取消', '关闭'];
    let n = 0;
    for (let i = 0; i < 3; i++) {
      const body = (await this.ev('document.body.innerText')) || '';
      if (!LABELS.some((d) => body.includes(d))) break;
      let hit = false;
      for (const d of LABELS) { if (await this.clickText(d)) { hit = true; n++; break; } }
      if (!hit) break;
      await new Promise((r) => setTimeout(r, 600));
    }
    return n;
  }

  // 注入：写进去还不算数，必须读回来跟原文对上（残留草稿会把"长度够了"骗成成功）
  async paste(prompt) {
    const text = String(prompt);
    await this.dismissModals();
    const norm = (s) => String(s).replace(/\s+/g, '');
    const mine = norm(text);
    // 判据唯一实现源 = contract.mjs textMatched（长度区间 + 首锚 + 尾锚）。
    // 2026-12-13 实测补的尾锚钉的是"单次 insertText 截尾"（6000 字在约 4947 字处断，首锚仍在）；
    // 同时删掉了原来会假阳性的写法——只判长度与开头，残留草稿换开头就能骗过。
    const okText = (got) => textMatched(got, mine);
    if ((await this.editorLen()) > 0) {
      const cleared = await this.clearEditor();
      if (!cleared) {
        // Ctrl+A 没清掉时 JS 兜底：直接清 DOM 再补一条 input 事件
        await this.ev(`(() => {
          const sel = ${JSON.stringify(this.editorSel || 'textarea')};
          const e = [...document.querySelectorAll(sel)].filter(x => x.offsetWidth || x.offsetHeight).pop();
          if (!e) return false;
          if (e.tagName === 'TEXTAREA') e.value = ''; else e.innerText = '';
          e.dispatchEvent(new Event('input', { bubbles: true }));
          return true;
        })()`);
        await new Promise((r) => setTimeout(r, 300));
      }
    }
    for (let i = 0; i < text.length; i += 1200) {
      await this.cdp('Input.insertText', { text: text.slice(i, i + 1200) });
      await new Promise((r) => setTimeout(r, 60));
    }
    let last = '';
    for (let i = 0; i < 6; i++) {
      await new Promise((r) => setTimeout(r, 300));
      last = await this.editorText();
      if (okText(last)) return String(last).length;
    }
    await this.focus();
    const wrote = await this.ev(`(async () => { try { await navigator.clipboard.writeText(${JSON.stringify(text)}); return true; } catch { return false; } })()`);
    if (!wrote) {
      const { execFileSync } = await import('node:child_process');
      const b64 = Buffer.from(text, 'utf8').toString('base64');
      // Win10 默认只有 Windows PowerShell 5.1（powershell.exe），没装 PS7 就没有 pwsh；
      // 反过来 Win11 + PS7 环境里 powershell 也可能被策略挡住。两个都试，全失败才算 E_CLIPBOARD。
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
      await this.cdp('Input.dispatchKeyEvent', {
        type, key: 'v', code: 'KeyV', modifiers: 2, windowsVirtualKeyCode: 86, nativeVirtualKeyCode: 86,
        ...(type === 'rawKeyDown' ? { commands: ['paste'] } : {}),
      });
    }
    for (let i = 0; i < 20; i++) {
      await new Promise((r) => setTimeout(r, 400));
      last = await this.editorText();
      if (okText(last)) return String(last).length;
    }
    throw fail('E_INPUT_INCOMPLETE', `写进去的内容对不上原文：读到 ${norm(last).length} 字 / 期望 ${mine.length} 字`);
  }

  async sendMsg() {
    const before = String(await this.editorText() || '');
    const gone = async () => {
      await new Promise((r) => setTimeout(r, 900));
      const a = String(await this.editorText() || '');
      return !a || a.length < before.length * 0.5;
    };
    let sawButton = false;
    for (const sel of this.spec.send) {
      const btn = await this.ev(`(() => {
        const b = [...document.querySelectorAll(${JSON.stringify(sel)})].find(x => x.offsetWidth || x.offsetHeight);
        if (!b) return null; const q = b.getBoundingClientRect();
        return { x: Math.round(q.x + q.width/2), y: Math.round(q.y + q.height/2), disabled: !!b.disabled || b.getAttribute('aria-disabled') === 'true' };
      })()`);
      if (!btn) continue;
      sawButton = true;
      if (btn.disabled) { if (!this.spec.enterToSend) throw fail('E_SEND_DISABLED', sel); break; }
      await this.click(btn.x, btn.y);
      // 点了按钮不等于发出去了：Cherry 这类受控组件点了不生效，输入框里的字还在就得换回车
      if (await gone()) { this.sendSel = sel; return true; }
    }
    // 没有可用发送按钮的客户端（千问小窗）：回车发送。
    // 必须是 keyDown + text（rawKeyDown 不带 text，React 的 onKeyDown 收得到但业务层不发）。
    if (this.spec.enterToSend) {
      for (let i = 0; i < 3; i++) {
        await this.focus();
        await new Promise((r) => setTimeout(r, 250));
        await this.cdp('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13, text: '\r', unmodifiedText: '\r' });
        await this.cdp('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13 });
        await new Promise((r) => setTimeout(r, 1200));
        const after = String(await this.editorText() || '');
        if (!after || after.length < before.length * 0.5) { this.sendSel = 'Enter'; return true; }
      }
      throw fail('E_SEND_DISABLED', `回车 3 次输入框没被清空（${before.length} 字仍在）`);
    }
    throw fail('E_NO_SEND_BUTTON', `${sawButton ? '按钮点了没反应，' : ''}试过 ${this.spec.send.join(' | ') || '(未配置选择器)'}`);
  }

  // contract.runOnce 的 send 步骤（无参）；底层 CDP RPC 已改名 cdp()，避免同名覆盖。
  async send() { return this.sendMsg(); }

  // 生成中判定：页面上可见的"正在思考/正在生成/停止生成…"状态。页面没这些字样时恒为 false。
  async busy() {
    try {
      return await this.ev(`(() => {
        const kws = ['正在思考', '正在生成', '停止生成', '停止回答', '结束生成', '思考中'];
        for (const e of document.querySelectorAll('button,[role="button"],span,div,p')) {
          const r = e.getBoundingClientRect();
          if (!(r.width > 0 && r.height > 0)) continue;
          if (e.children.length > 3) continue;
          const t = (e.innerText || e.getAttribute('aria-label') || '').trim();
          if (t && t.length <= 12 && kws.some((k) => t === k || t.includes(k))) return true;
        }
        return false;
      })()`);
    } catch { return false; }
  }

  async snapshot() { return (await this.ev('document.body.innerText')) || ''; }

  // 千问客户端会把对话落到另一个 mini-window-chat 页上（同会话不同 target），
  // 所以判定 canary 时要扫本客户端所有页面，不只当前连着的那个。
  async scanOtherPages(needle) {
    const { port } = this.spec;
    let list;
    try {
      const res = await fetch(`http://127.0.0.1:${port}/json/list`, { signal: AbortSignal.timeout(3000) });
      list = await res.json();
    } catch { return ''; }
    for (const t of (Array.isArray(list) ? list : [])) {
      if (t.type !== 'page' || !t.webSocketDebuggerUrl || t.id === (this.page && this.page.id)) continue;
      if (!/qianwen|cherry|QwenWork/i.test(String(t.url || ''))) continue;
      const tmp = new CdpSession({ ...this.spec, match: [], pick: 'first', _url: t.url });
      try {
        tmp.page = t;
        tmp.ws = new WebSocket(t.webSocketDebuggerUrl);
        await new Promise((res2) => { tmp.ws.addEventListener('open', () => res2(), { once: true }); setTimeout(res2, 3000); });
        tmp.ws.addEventListener('message', (e) => { const m = JSON.parse(e.data); if (m.id && tmp.pending.has(m.id)) { tmp.pending.get(m.id)(m); tmp.pending.delete(m.id); } });
        const txt = (await tmp.ev('document.body.innerText')) || '';
        if (needle && txt.includes(needle)) return txt;
      } catch {} finally { try { tmp.ws && tmp.ws.close(); } catch {} }
    }
    return '';
  }

  async readAnswer({ prompt = '', canary = '', timeoutMs = 240000, baseline = '' } = {}) {
    const deadline = Date.now() + timeoutMs;
    let last = '', stable = 0, seen = '';
    while (Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 2500));
      const full = (await this.ev('document.body.innerText')) || '';
      // 只认发送之后新写进页面的内容
      const txt = baseline && full.length > baseline.length && full.startsWith(baseline) ? full.slice(baseline.length) : full;
      const hit = canary ? txt.includes(canary) : /\{\s*"reviewer"|[\u4e00-\u9fa5A-Za-z0-9]{40,}/.test(txt);
      // 生成中（"正在思考/停止生成"）即使文本暂时不变也不算完成——否则提示词回声里的 canary 会让首轮就假通过
      const generating = await this.busy();
      if (txt.length === last.length && hit && !generating) stable++;
      else stable = 0;
      if (hit) seen = txt;
      last = txt;
      // 完成判据：出现目标标记 + 不在生成中 + 连续两次长度不变（页面渲染完）
      if (stable >= 2) {
        if (/积分已耗尽|积分不足|积分用尽|余额不足|额度已用尽|quota exceeded/i.test(txt)) throw fail('E_MODEL_NOT_READY', '账号额度提示：' + txt.slice(-120));
        return seen;
      }
      // 本页没命中：扫同客户端其它页面（千问会话可能落在另一个 target）
      if (!seen && canary) {
        const other = await this.scanOtherPages(canary);
        if (other) return other;
      }
    }
    if (seen) {
      if (/积分已耗尽|积分不足|积分用尽|余额不足|额度已用尽|quota exceeded/i.test(seen)) throw fail('E_MODEL_NOT_READY', '账号额度提示：' + seen.slice(-120));
      return seen;
    }
    throw fail('E_TIMEOUT', `${Math.round(timeoutMs / 1000)}s 无目标内容`);
  }

  async close() { try { this.ws && this.ws.close(); } catch {} }
}

export const makeCdpSession = (id) => {
  const spec = getClient(id);
  if (!spec) throw fail('E_CLIENT_UNKNOWN', id);
  if (spec.kind !== 'cdp') throw fail('E_USAGE', `${id} 不是 CDP 客户端（kind=${spec.kind}）`);
  return new CdpSession(spec);
};

// contract.runOnce 需要的六步外壳（send 无参；CdpSession 自身保留 sendMsg）。
export const makeCdpRunner = (id) => {
  const base = makeCdpSession(id);
  return {
    spec: base.spec,
    open: () => base.open(),
    focus: (t) => base.focus(t),
    paste: (p, t) => base.paste(p, t),
    send: () => base.sendMsg(),
    snapshot: () => base.snapshot(),
    readAnswer: (o) => base.readAnswer(o),
    close: () => base.close(),
  };
};

// 按 kind 取 runOnce 可用的 session（CDP 走 makeCdpRunner；DSH 走 JSON-RPC 适配器）。
export const makeRunner = (id) => {
  const spec = getClient(id);
  if (!spec) throw fail('E_CLIENT_UNKNOWN', id);
  if (spec.kind === 'cdp' && spec.module === 'doubao') {
    return makeDoubaoSession({
      port: spec.port, timeoutMs: spec.timeoutMs,
      protectedIds: spec.protectedIds, exe: spec.exe,
    });
  }
  if (spec.kind === 'cdp') return makeCdpRunner(id);
  if (spec.kind === 'dsh') return makeDshSession({ endpointFile: spec.endpointFile, timeoutMs: spec.timeoutMs, cwd: spec.cwd || process.cwd() });
  if (spec.kind === 'cli' && spec.module === 'codex') {
    return makeCodexSession({ exe: spec.exe, timeoutMs: spec.timeoutMs, configPath: spec.configPath });
  }
  throw fail('E_USAGE', `${id} 不是可直连的通道（kind=${spec.kind}），只能用 dispatch/配置探测`);
};

// ---------------- 配置文件路径的适配器 ----------------
export function probeConfig(id) {
  const spec = getClient(id);
  if (!spec) return { code: 'E_CLIENT_UNKNOWN', detail: id };
  if (id === 'codex') {
    if (!spec.exe || !existsSync(spec.exe)) return { code: 'E_CONFIG', detail: '未找到 codex 可执行文件' };
    if (!existsSync(spec.configPath)) return { code: 'E_CONFIG', detail: `缺 ${spec.configPath}` };
    const txt = readFileSync(spec.configPath, 'utf8');
    const hasModel = /model\s*=/.test(txt);
    return { code: hasModel ? 'OK' : 'E_CONFIG', detail: hasModel ? `codex exec + config.toml ${txt.length} 字节，含 model 行` : 'config.toml 无 model 配置' };
  }
  return { code: 'E_USAGE', detail: id };
}

// 能力探测：逐项试，不发送消息（只读页面结构），产出能力矩阵需要的字段
export async function probeCapabilities(id) {
  const spec = getClient(id);
  if (!spec) return { client: id, code: 'E_CLIENT_UNKNOWN' };
  if (spec.kind === 'dsh') {
    const r = await probeDshBridge({ endpointFile: spec.endpointFile, namespace: 'moa-kit' });
    const ok = r.code === 'OK';
    return {
      client: id, kind: 'dsh', canOpen: ok && r.initialized, canSend: ok && r.models.some((m) => m.enabled),
      canRead: ok && r.initialized, canary: true, timeoutMs: spec.timeoutMs, maxChars: spec.maxChars,
      uiVariants: spec.uiVariants, editors: [], sendButtons: [],
      title: (r.identity && (r.identity.displayName || r.identity.bridgeVersion)) || '',
      detail: ok ? `bridge ${r.endpoint && r.endpoint.port} / ${r.models.length} models / ${r.permissions.length} perms` : r.detail,
      code: r.code,
    };
  }
  if (spec.kind === 'cdp' && spec.module === 'doubao') {
    const r = await probeDoubao({ port: spec.port, timeoutMs: spec.timeoutMs, protectedIds: spec.protectedIds });
    return {
      client: id, kind: 'cdp', port: spec.port, canOpen: !!r.canOpen, canSend: !!r.canSend,
      canRead: !!r.canRead, canary: true, timeoutMs: spec.timeoutMs, maxChars: spec.maxChars,
      uiVariants: spec.uiVariants, editors: r.editors || [], sendButtons: r.sendButtons || [],
      title: r.title || '', detail: r.detail || '', code: r.code || 'E_UNKNOWN',
    };
  }
  if (spec.kind === 'cli' && spec.module === 'codex') {
    const cfg = probeConfig(id);
    const ok = cfg.code === 'OK';
    return {
      client: id, kind: 'cli', canOpen: ok, canSend: ok, canRead: ok, canary: ok,
      timeoutMs: spec.timeoutMs, maxChars: spec.maxChars, uiVariants: spec.uiVariants,
      editors: [], sendButtons: [], title: 'Codex CLI', detail: cfg.detail, code: cfg.code,
    };
  }
  if (spec.kind === 'webbridge') {
    try {
      const res = await fetch(`http://127.0.0.1:${spec.port}/status`, { signal: AbortSignal.timeout(3000) });
      const st = await res.json();
      const ok = !!(st && st.running && st.extension_connected);
      return {
        client: id, kind: 'webbridge', canOpen: !!st.running, canSend: !!st.extension_connected, canRead: true,
        canary: true, timeoutMs: spec.timeoutMs, maxChars: spec.maxChars, uiVariants: spec.uiVariants,
        editors: [], sendButtons: [], title: 'Kimi Browser Extension',
        detail: `v${st.version || ''} ext ${st.extension_version || ''}${ok ? '' : '（守护进程或扩展未连接）'}`,
        code: ok ? 'OK' : 'E_CONFIG',
      };
    } catch (e) {
      return {
        client: id, kind: 'webbridge', canOpen: false, canSend: false, canRead: false, canary: false,
        timeoutMs: spec.timeoutMs, maxChars: spec.maxChars, uiVariants: spec.uiVariants,
        editors: [], sendButtons: [], title: '', detail: String((e && e.message) || e), code: 'E_CDP_DOWN',
      };
    }
  }
  if (spec.kind !== 'cdp') {
    const r = probeConfig(id);
    return { client: id, kind: spec.kind, canOpen: false, canSend: false, canRead: false, canary: false, timeoutMs: spec.timeoutMs, maxChars: spec.maxChars, uiVariants: spec.uiVariants, code: r.code, detail: r.detail };
  }
  const s = new CdpSession(spec);
  const out = { client: id, kind: 'cdp', port: spec.port, canOpen: false, canSend: false, canRead: false, canary: false, timeoutMs: spec.timeoutMs, maxChars: spec.maxChars, uiVariants: spec.uiVariants, editors: [], sendButtons: [], title: '' };
  try {
    await s.open();
    out.canOpen = true;
    out.title = s.page.title || s.page.url || '';
    for (const sel of spec.editor) {
      const n = await s.ev(`document.querySelectorAll(${JSON.stringify(sel)}).length`);
      if (n) out.editors.push(`${sel} ×${n}`);
    }
    for (const sel of spec.send) {
      const n = await s.ev(`document.querySelectorAll(${JSON.stringify(sel)}).length`);
      if (n) out.sendButtons.push(`${sel} ×${n}`);
    }
    out.canSend = out.sendButtons.length > 0 || !!spec.enterToSend;   // 回车发送也算能发
    out.canRead = true; // body.innerText 恒可用；readAnswer 的完成判据另测
    out.canary = true;  // 由 runOnce 实测
    out.code = 'OK';
  } catch (e) {
    out.code = e.code || 'E_UNKNOWN';
    out.detail = e.message;
  } finally { await s.close(); }
  return out;
}
