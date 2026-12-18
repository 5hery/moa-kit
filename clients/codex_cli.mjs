// clients/codex_cli.mjs — Codex CLI 非交互适配器（codex exec）
// 契约：open → focus → paste → send → readAnswer → close。
// 实测：本机 codex-cli（VS Code 扩展内置 codex.exe）`exec --json -o` 可直接取回包
// 的 agent_message；用 stdin 传 prompt，避免命令行长度/引号问题。
import { spawn } from 'node:child_process';
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { classify } from './contract.mjs';

const fail = (code, message) => Object.assign(new Error(message || code), { code });

export function makeCodexSession({ exe, timeoutMs = 240000, configPath = '' } = {}) {
  if (!exe || !existsSync(exe)) throw fail('E_CONFIG', `codex exe 不存在: ${exe || '(未配置)'}`);
  if (configPath && !existsSync(configPath)) throw fail('E_CONFIG', `缺配置文件: ${configPath}`);
  const spec = { timeoutMs };
  let prompt = '';
  let answer = '';
  let outFile = '';
  return {
    spec,
    async open() { return this; },
    async focus() { return true; },
    async paste(text) {
      prompt = String(text || '');
      if (!prompt.trim()) throw fail('E_USAGE', 'prompt 为空');
      return prompt.length;
    },
    async snapshot() { return ''; },
    async send(tmo = timeoutMs) {
      const limit = Number(tmo) || timeoutMs || 240000;
      outFile = join(tmpdir(), `moa-codex-${process.pid}-${Date.now()}.txt`);
      const args = [
        'exec', '-s', 'read-only', '--ephemeral', '--skip-git-repo-check', '--json',
        '-o', outFile, '-c', 'approval_policy="never"', '-',
      ];
      const res = await new Promise((resolve) => {
        const child = spawn(exe, args, { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
        let stdout = '', stderr = '', done = false;
        const finish = (r) => { if (!done) { done = true; clearTimeout(timer); resolve(r); } };
        const timer = setTimeout(() => {
          try { child.kill(); } catch {}
          finish({ code: null, timedOut: true, stdout, stderr });
        }, limit);
        child.stdout.on('data', (d) => { stdout += d.toString('utf8'); });
        child.stderr.on('data', (d) => { stderr += d.toString('utf8'); });
        child.on('error', (e) => finish({ code: null, error: e, stdout, stderr }));
        child.on('close', (code) => finish({ code, stdout, stderr }));
        try { child.stdin.end(prompt, 'utf8'); } catch {}
      });
      if (res.timedOut) throw fail('E_TIMEOUT', `${Math.round(limit / 1000)}s 无回答`);
      if (res.error) throw fail('E_CONFIG', `启动 codex 失败: ${res.error.message || res.error}`);
      let text = '';
      try { if (outFile && existsSync(outFile)) text = readFileSync(outFile, 'utf8').trim(); } catch {}
      if (!text) {
        // 有些版本只把最终文本写在 JSONL 事件里；从 agent_message 事件兜底取最后一条。
        const msgs = [...String(res.stdout || '').matchAll(/"type"\s*:\s*"agent_message"\s*,[^}]*?"text"\s*:\s*"((?:\\.|[^"\\])*)"/g)];
        if (msgs.length) {
          try { text = JSON.parse('"' + msgs[msgs.length - 1][1] + '"'); } catch { text = msgs[msgs.length - 1][1]; }
        }
      }
      if (!text && res.code !== 0) {
        const detail = String(res.stderr || res.stdout || '').trim();
        const code = classify(detail) === 'E_AUTH' ? 'E_AUTH'
          : classify(detail) === 'E_MODEL_NOT_READY' ? 'E_MODEL_NOT_READY' : 'E_UNKNOWN';
        throw fail(code, `codex 退出码 ${res.code}: ${detail.slice(-200)}`);
      }
      if (!text) throw fail('E_EMPTY', 'codex 没有返回文本');
      answer = text;
      return true;
    },
    async readAnswer() { return answer; },
    async close() {
      try { if (outFile && existsSync(outFile)) rmSync(outFile, { force: true }); } catch {}
    },
  };
}