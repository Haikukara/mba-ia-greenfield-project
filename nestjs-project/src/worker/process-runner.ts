import { spawn } from 'node:child_process';

export interface RunProcessOptions {
  timeoutMs: number;
  /** Stdout beyond this many bytes is discarded and `truncated` is set. */
  maxStdoutBytes: number;
  /** Stderr kept for diagnostics (default 8 KiB). */
  maxStderrBytes?: number;
}

export interface RunProcessResult {
  code: number | null;
  stdout: Buffer;
  stderr: string;
  truncated: boolean;
}

export class ProcessTimeoutError extends Error {
  constructor(
    readonly command: string,
    readonly timeoutMs: number,
  ) {
    super(`${command} did not finish within ${timeoutMs} ms`);
    this.name = 'ProcessTimeoutError';
  }
}

export class ProcessSpawnError extends Error {
  constructor(
    readonly command: string,
    cause: unknown,
  ) {
    super(
      `Failed to start ${command}: ${cause instanceof Error ? cause.message : String(cause)}`,
    );
    this.name = 'ProcessSpawnError';
  }
}

const DEFAULT_MAX_STDERR_BYTES = 8 * 1024;

/**
 * Runs a command without a shell (arguments stay an array) and collects a
 * bounded amount of output. Kills the process on timeout and rejects with
 * `ProcessTimeoutError`; a command that cannot start rejects with
 * `ProcessSpawnError`. A non-zero exit code is returned, not thrown.
 */
export function runProcess(
  command: string,
  args: string[],
  options: RunProcessOptions,
): Promise<RunProcessResult> {
  const maxStderr = options.maxStderrBytes ?? DEFAULT_MAX_STDERR_BYTES;

  return new Promise<RunProcessResult>((resolve, reject) => {
    const child = spawn(command, args, {
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const stdoutChunks: Buffer[] = [];
    let stdoutBytes = 0;
    let truncated = false;
    let stderr = '';
    let settled = false;

    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      child.kill('SIGKILL');
      reject(new ProcessTimeoutError(command, options.timeoutMs));
    }, options.timeoutMs);

    child.stdout.on('data', (chunk: Buffer) => {
      const room = options.maxStdoutBytes - stdoutBytes;
      if (room <= 0) {
        truncated = true;
        return;
      }
      if (chunk.length > room) {
        stdoutChunks.push(chunk.subarray(0, room));
        stdoutBytes += room;
        truncated = true;
        return;
      }
      stdoutChunks.push(chunk);
      stdoutBytes += chunk.length;
    });

    child.stderr.on('data', (chunk: Buffer) => {
      if (stderr.length < maxStderr) {
        stderr += chunk.toString('utf8').slice(0, maxStderr - stderr.length);
      }
    });

    child.once('error', (error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(new ProcessSpawnError(command, error));
    });

    child.once('close', (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({
        code,
        stdout: Buffer.concat(stdoutChunks),
        stderr,
        truncated,
      });
    });
  });
}
