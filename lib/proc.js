/**
 * 跑一个外部进程，收 stdout / stderr，带超时。
 *
 * 不做 shell 拼接：argv 数组直接进 spawn，路径里的空格和中文都安全。
 */
import { spawn } from 'node:child_process';

const MAX_CAPTURE = 4 * 1024 * 1024;

/**
 * @param {string} command
 * @param {string[]} args
 * @param {{cwd?: string, env?: Record<string, string | undefined>, timeoutMs?: number, input?: string | Buffer}} options
 * @returns {Promise<{code: number | null, signal: string | null, stdout: string, stderr: string, timedOut: boolean}>}
 */
export function run(command, args, options = {}) {
  const timeoutMs = options.timeoutMs ?? 120_000;
  return new Promise((resolve, reject) => {
    let child;
    try {
      child = spawn(command, args, {
        cwd: options.cwd,
        env: { ...process.env, ...options.env },
        windowsHide: true,
        stdio: ['pipe', 'pipe', 'pipe'],
      });
    } catch (error) {
      reject(error);
      return;
    }

    let stdout = '';
    let stderr = '';
    let timedOut = false;
    const cap = (chunk, current) =>
      current.length >= MAX_CAPTURE ? current : current + chunk.toString('utf8');

    child.stdout.on('data', (chunk) => {
      stdout = cap(chunk, stdout);
    });
    child.stderr.on('data', (chunk) => {
      stderr = cap(chunk, stderr);
    });

    const timer = setTimeout(() => {
      timedOut = true;
      child.kill();
    }, timeoutMs);
    timer.unref?.();

    child.on('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.on('close', (code, signal) => {
      clearTimeout(timer);
      resolve({ code, signal, stdout, stderr, timedOut });
    });

    if (options.input !== undefined) {
      child.stdin.end(options.input);
    } else {
      child.stdin.end();
    }
  });
}

/** 和 run 一样，但非零退出码直接抛错，错误里带 stderr 尾巴。 */
export async function runChecked(command, args, options = {}, label = command) {
  const result = await run(command, args, options);
  if (result.timedOut) {
    throw new Error(`${label} 超时（${options.timeoutMs ?? 120_000} ms）。${tail(result.stderr)}`);
  }
  if (result.code !== 0) {
    throw new Error(`${label} 失败（退出码 ${result.code}）。${tail(result.stderr)}`);
  }
  return result;
}

export function tail(text, limit = 600) {
  const value = String(text ?? '').trim();
  return value.length > limit ? `…${value.slice(-limit)}` : value;
}
