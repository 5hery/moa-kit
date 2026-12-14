// clients/http_openai.mjs — 云侧通道适配器（OpenAI 兼容 /chat/completions）
// 为什么要有这条：桌面客户端只能走 CDP，云端模型（Kimi、Moonshot、各类 agent-gw 网关）只有 HTTP。
// 这里只实现 contract.runOnce 需要的六个方法（open/focus/paste/send/readAnswer/close），
// 一个都不许少：runOnce 的 finally 无条件调 close()，缺了就是 TypeError + 连接不释放。
// 码表、重试、日志、判读一律仍由 clients/contract.mjs 决定 —— 不新增第二套口径。
const fail = (code, message) => Object.assign(new Error(message || code), { code });

export const DEFAULT_TIMEOUT_MS = 180000;

// 兼容两种端点写法：baseUrl 末尾带不带 /v1、带不带 /chat/completions
export function endpointOf(baseUrl) {
  const b = String(baseUrl || '').replace(/\/+$/, '');
  if (/\/chat\/completions$/.test(b)) return b;
  return b + '/chat/completions';
}

export function makeHttpSession({
  id = 'http-openai', baseUrl, apiKey, model, system = '', timeoutMs = DEFAULT_TIMEOUT_MS, temperature,
} = {}) {
  let promptText = '';
  let answer = '';
  let usage = null;
  let status = 0;

  return {
    id,
    async open() {
      if (!baseUrl) throw fail('E_USAGE', 'baseUrl 缺失');
      if (!model) throw fail('E_USAGE', 'model 缺失');
      if (!apiKey) throw fail('E_CONFIG', 'apiKey 缺失（用 --key-env 指定环境变量名，或 --key-json 指向凭据文件）');
      return this;
    },
    async focus() { return true; },                       // HTTP 无焦点概念，保留同名步骤以便 runOnce 复用
    async paste(prompt) { promptText = String(prompt || ''); if (!promptText.trim()) throw fail('E_USAGE', 'prompt 为空'); return promptText.length; },
    async send(ms = timeoutMs) {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), Math.max(1000, ms));
      const body = {
        model,
        messages: [...(system ? [{ role: 'system', content: system }] : []), { role: 'user', content: promptText }],
        stream: false,
      };
      if (typeof temperature === 'number') body.temperature = temperature;
      try {
        const res = await fetch(endpointOf(baseUrl), {
          method: 'POST',
          headers: { 'content-type': 'application/json', authorization: `Bearer ${apiKey}` },
          body: JSON.stringify(body),
          signal: ctrl.signal,
        });
        status = res.status;
        const raw = await res.text();
        if (res.status === 401 || res.status === 403) throw fail('E_AUTH', `HTTP ${res.status}: ${raw.slice(0, 160)}`);
        if (res.status === 429) throw fail('E_MODEL_NOT_READY', `HTTP 429: ${raw.slice(0, 160)}`);
        if (!res.ok) throw fail('E_UNKNOWN', `HTTP ${res.status}: ${raw.slice(0, 160)}`);
        let o;
        try { o = JSON.parse(raw); } catch { throw fail('E_NO_JSON', '响应不是 JSON：' + raw.slice(0, 160)); }
        const choice = (o.choices || [])[0] || {};
        const msg = choice.message || {};
        answer = typeof msg.content === 'string' ? msg.content
          : Array.isArray(msg.content) ? msg.content.map((c) => (typeof c === 'string' ? c : c && c.text) || '').join('')
            : (typeof o.output_text === 'string' ? o.output_text : '');
        usage = o.usage || null;
        if (!String(answer).trim()) throw fail('E_EMPTY', `HTTP ${res.status} 但内容为空`);
        return true;
      } catch (e) {
        if (e && e.name === 'AbortError') throw fail('E_TIMEOUT', `HTTP 请求 ${Math.round(ms / 1000)}s 未返回`);
        if (e && e.code) throw e;
        throw fail('E_UNKNOWN', String((e && e.message) || e).slice(0, 180));
      } finally { clearTimeout(timer); }
    },
    async readAnswer() { return answer; },
    async close() { /* 无连接可关 */ },
    stats() { return { status, usage }; },
  };
}