// Modified by moa-kit contributors (2026-12-14) from a2632093145/multi-model-orchestration -- see NOTICE for the change summary.
// clients/contract.mjs — 客户端适配器契约（唯一实现源）
// 商用适配器的四条硬约定都在这里：①错误码 → 退出码（禁止一律 rc=1）②超时/重试策略 ③结构化日志 ④判读分类
// 任何客户端适配器只许从这里取码，不许在自己文件里另造码表（旧 qw_drive 的 exit 1/2/3 已作废）。
import { appendFileSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

// ---- ① 错误码表：码 → 退出码。10–29 段固定，2=用法错，1 只留给"适配器自身崩了"（fail-loud，不当正常拒绝用）
export const CODES = {
  OK:                 { rc: 0,  cn: '成功' },
  E_USAGE:            { rc: 2,  cn: '用法/参数错（缺 --client/--prompt 等）' },
  E_CLIENT_UNKNOWN:   { rc: 10, cn: '客户端 id 不在注册表' },
  E_CDP_DOWN:         { rc: 11, cn: '调试口连不上（客户端没带 --remote-debugging-port 或没启动）' },
  E_NO_PAGE:          { rc: 12, cn: '连上了但没有匹配的页面/面板' },
  E_NO_EDITOR:        { rc: 13, cn: '找不到输入区（UI 变体未收录）' },
  E_INPUT_INCOMPLETE: { rc: 14, cn: '注入不完整（编辑器长度 < 预期 90%）' },
  E_NO_SEND_BUTTON:   { rc: 15, cn: '找不到发送按钮' },
  E_SEND_DISABLED:    { rc: 16, cn: '发送按钮 disabled（模型未就绪或输入为空）' },
  E_MODEL_NOT_READY:  { rc: 17, cn: '模型未就绪（排队/加载中/额度不足提示）' },
  E_AUTH:             { rc: 18, cn: '鉴权失败（未登录/登录失效/密钥无效）' },
  E_TIMEOUT:          { rc: 19, cn: '等回答超时' },
  E_EMPTY:            { rc: 20, cn: '空回答（页面没产出内容）' },
  E_TRUNCATED:        { rc: 21, cn: '回答被截断（canary 不在正文里）' },
  E_NO_JSON:          { rc: 22, cn: '回答里没有可解析的回执 JSON' },
  E_CANARY_MISMATCH:  { rc: 23, cn: '回执里的 canary 与任务单不一致' },
  E_BUSY:             { rc: 24, cn: '通道忙/上一轮未结束' },
  E_CONFIG:           { rc: 25, cn: '客户端配置文件缺失或键缺失（API key/provider 未配）' },
  E_UNKNOWN:          { rc: 26, cn: '未归类失败（先补分类，不许长期停留在此码）' },
  E_CLIPBOARD:        { rc: 27, cn: '剪贴板兜底失败（DOM 注入与 clipboard API 都写不进去）' },
  E_CRASH:            { rc: 1,  cn: '适配器自身异常（唯一允许 rc=1 的场景）' },
};

export const codeOf = (name) => (CODES[name] ? name : 'E_UNKNOWN');
export const rcOf = (name) => (CODES[name] ? CODES[name].rc : CODES.E_UNKNOWN.rc);
export const isKnownCode = (name) => Object.prototype.hasOwnProperty.call(CODES, name);
export const allCodes = () => Object.keys(CODES);

// ---- ② 超时与重试：超时值按客户端在注册表里写死；只对"可重试码"重试，且次数有硬上限
export const RETRY = { maxAttempts: 2, backoffMs: 600, retryOn: ['E_TIMEOUT', 'E_EMPTY', 'E_NO_JSON', 'E_BUSY'] };
export const shouldRetry = (code, attempt) => attempt < RETRY.maxAttempts && RETRY.retryOn.includes(code);

// ---- ③ 结构化日志：一行一个 JSON，字段固定，可 grep/jq
export const LOG_FIELDS = ['ts', 'client', 'op', 'ms', 'rc', 'code', 'attempt', 'detail'];
// 日志落点：MOA_LOG_DIR > <cwd>\logs（保持与旧口径一致）；写不了不影响裁决
export const defaultLogPath = () => (process.env.MOA_LOG_DIR
  ? resolve(process.env.MOA_LOG_DIR, 'adapters.jsonl')
  : resolve(process.cwd(), 'logs', 'adapters.jsonl'));

export function logLine({ client, op, ms, code, attempt = 1, detail = '' }, logPath = defaultLogPath()) {
  const rec = {
    ts: new Date().toISOString(),
    client: String(client || ''),
    op: String(op || ''),
    ms: Math.max(0, Math.round(ms || 0)),
    rc: rcOf(codeOf(code)),
    code: codeOf(code),
    attempt,
    detail: String(detail || '').replace(/[\r\n]+/g, ' ').slice(0, 200),
  };
  try {
    mkdirSync(dirname(logPath), { recursive: true });
    appendFileSync(logPath, JSON.stringify(rec) + '\n', 'utf8');
  } catch { /* 日志写不了不许改变裁决，rc 仍按真实结论返回 */ }
  return rec;
}

// ---- ④ 判读：把页面正文/错误文本归类。顺序固定（先鉴权，再模型状态，再内容问题）
// 2026-12-14 修：AUTH/MODEL/BUSY 三条**只对短文本生效**（阈值同 dispatch_cn.judge 的 300 字）。
// 起因：Kimi 评审回答正文里提到 "E_BUSY"/"上一轮"/"额度" 等词，整段被判成 E_BUSY（rc=24），
// 明明拿到了 1091 字正确回答却报"通道忙"。判读是判"页面像不像拦截页"，不是判"正文提到没提到这个词"；
// 登录页、排队页、额度提示都是短文本，长正文一定是有内容——内容对不对由 canary/JSON 两道闸管。
const SHORT_LIMIT = 300;
export { SHORT_LIMIT };
const AUTH_RE = /请先登录|登录已失效|未登录|重新登录|认证失败|鉴权失败|401|403|unauthorized|invalid api key|密钥无效|apikey 无效|配置密钥|模型提供商|connection error|econnrefused|连接失败|连接被拒绝/i;
const MODEL_RE = /模型未就绪|模型加载|排队中|正在准备|请稍后再试|额度已用尽|额度不足|今日额度|积分已耗尽|积分不足|积分用尽|余额不足|quota|rate limit|429/i;
const BUSY_RE = /正在生成|上一轮|请等待|busy/i;

export function classify(text, { canary = '', expectJson = false } = {}) {
  const t = String(text || '').trim();
  if (!t) return 'E_EMPTY';
  const short = t.length <= SHORT_LIMIT;
  if (short && AUTH_RE.test(t)) return 'E_AUTH';
  if (short && MODEL_RE.test(t)) return 'E_MODEL_NOT_READY';
  if (short && BUSY_RE.test(t)) return 'E_BUSY';
  if (canary && !t.includes(canary)) return 'E_TRUNCATED';
  if (expectJson && !/\{\s*"reviewer"/.test(t)) return 'E_NO_JSON';
  return 'OK';
}

// 注入判据（唯一实现源）：长度区间 + 首锚 24 + 中锚 24 + 尾锚（动态长度）。
// 实测依据（2026-12-13，9334 四轮 16 次注入 + 长文本对照）：
//   - 只判"长度够 + 首段命中"会假阳性：残留草稿换个开头也能过（4 轮里 2 轮假阳性）；
//   - 只判"全文 hash 相等"会假阴性：contenteditable 把编号行渲染成 <ol><li>，列表序号不进 innerText，
//     6000 字稳定少 3 字（want 4985 / got 4982），永远对不上；
//   - 单次 insertText 会截尾（6000 字在约 4947 字处断），分块 1200 字不会 —— 尾锚就是钉这个。
// 2026-12-13 修退化：固定 40 字尾锚在 ≤40 字提示词上退化成"整串匹配"、在中部截断时完全不设防，
// 故尾锚改动态 anchorLen = max(12, min(40, floor(len/6)))，并加中点 24 字一锚，三段缺一即 false。
export function textMatched(got, want) {
  const norm = (s) => String(s == null ? '' : s).replace(/\s+/g, '');
  const g = norm(got), m = norm(want);
  if (!m) return true;
  const anchorLen = Math.max(12, Math.min(40, Math.floor(m.length / 6)));
  const head = m.slice(0, Math.min(24, m.length));
  const midStart = Math.max(0, Math.floor((m.length - 24) / 2));
  const mid = m.slice(midStart, midStart + Math.min(24, m.length));
  const tail = m.slice(-Math.min(anchorLen, m.length));
  return g.length >= Math.floor(m.length * 0.95)
    && g.includes(head)
    && g.includes(mid)
    && g.includes(tail);
}

// 回执 JSON 抽取：唯一实现源在这（qw_drive/pack_receipt 都只判存在性，切片只此一处）
const REVIEWER_RE = /\{\s*"reviewer"/g;
export function lastReviewerJson(text) {
  const s = String(text || '');
  let idx = -1, m;
  REVIEWER_RE.lastIndex = 0;
  while ((m = REVIEWER_RE.exec(s)) !== null) idx = m.index;
  if (idx < 0) return '';
  let depth = 0, inStr = false, esc = false;
  for (let i = idx; i < s.length; i++) {
    const c = s[i];
    if (inStr) {
      if (esc) esc = false;
      else if (c === '\\') esc = true;
      else if (c === '"') inStr = false;
      continue;
    }
    if (c === '"') inStr = true;
    else if (c === '{') depth++;
    else if (c === '}' && --depth === 0) return s.slice(idx, i + 1);
  }
  return '';
}

// ---- 状态机：一次调用 = 打开 → 注入 → 发送 → 等答 → 判读；任何一步失败只回码，不抛栈
export async function runOnce(session, {
  client, prompt, canary = '', expectJson = false, timeoutMs = 0, logPath, op = 'ask', attempt = 1,
} = {}) {
  // 2026-12-14 修（评审 P1-1）：默认超时不再写死 240000。
  // 旧写法的后果：qwenwork/qw_drive 契约里是 300000，但调用方不显式传参时会被 240000 先杀掉，
  // 长任务被记成 E_TIMEOUT。现在按 显式入参 → 会话自带 spec.timeoutMs → 240000 兜底 逐级取。
  const tmo = Number(timeoutMs) || Number(session && session.spec && session.spec.timeoutMs) || 240000;
  const t0 = Date.now();
  const finish = (code, detail = '', at = attempt, answer = '') => {
    const rec = logLine({ client, op, ms: Date.now() - t0, code, attempt: at, detail }, logPath);
    return { code: rec.code, rc: rec.rc, ms: rec.ms, detail, attempt: at, answer };
  };
  const step = async (fn) => {
    try { return { ok: true, value: await fn() }; }
    catch (e) { return { ok: false, code: e && e.code && isKnownCode(e.code) ? e.code : 'E_UNKNOWN', detail: (e && e.message) || String(e) }; }
  };

  const open = await step(() => session.open());
  if (!open.ok) return finish(open.code, open.detail);
  try {
    const focus = await step(() => session.focus(tmo));
    if (!focus.ok) return finish(focus.code, focus.detail);
    const paste = await step(() => session.paste(prompt, tmo));
    if (!paste.ok) return finish(paste.code, paste.detail);
    // 发送前快照页面文本：只认"新长出来的这段"里的 canary，避免上一轮答案冒充本轮
    const baseline = session.snapshot ? await step(() => session.snapshot()).then((r) => (r.ok ? r.value : '')) : '';
    const send = await step(() => session.send(tmo));
    if (!send.ok) return finish(send.code, send.detail);
    const body = await step(() => session.readAnswer({ prompt, canary, timeoutMs: tmo, baseline }));
    if (!body.ok) return finish(body.code, body.detail);
    const code = classify(body.value, { canary, expectJson });
    // 期望回执 JSON 时只落 JSON 本体，不把整页 innerText 灌给下游
    const answer = code === 'OK' && expectJson ? (lastReviewerJson(body.value) || body.value) : body.value;
    return finish(code, code === 'OK' ? '' : String(body.value).slice(-160), 1, answer);
  } finally {
    try { await session.close(); } catch {}
  }
}

// 带重试的外层：失败按 RETRY 策略重试，每次失败都记一行日志（可审计"试了几次、为什么停"）
export async function runWithRetry(makeSession, opts) {
  const { client } = opts;
  let last = null;
  for (let attempt = 1; attempt <= RETRY.maxAttempts; attempt++) {
    const session = await makeSession();
    last = await runOnce(session, { ...opts, attempt });
    if (!shouldRetry(last.code, attempt)) break;
    logLine({ client, op: opts.op || 'ask', ms: last.ms, code: last.code, attempt, detail: 'retrying' }, opts.logPath);
    await new Promise((r) => setTimeout(r, RETRY.backoffMs));
  }
  return last;
}
