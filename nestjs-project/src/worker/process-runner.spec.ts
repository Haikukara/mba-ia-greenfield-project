import {
  ProcessSpawnError,
  ProcessTimeoutError,
  runProcess,
} from './process-runner';

describe('runProcess', () => {
  it('should return stdout and a zero exit code', async () => {
    const result = await runProcess(
      'node',
      ['-e', 'process.stdout.write("hi")'],
      {
        timeoutMs: 10_000,
        maxStdoutBytes: 1024,
      },
    );

    expect(result.code).toBe(0);
    expect(result.stdout.toString()).toBe('hi');
    expect(result.truncated).toBe(false);
  });

  it('should propagate a non-zero exit code and keep stderr', async () => {
    const result = await runProcess(
      'node',
      ['-e', 'console.error("boom"); process.exit(3)'],
      { timeoutMs: 10_000, maxStdoutBytes: 1024 },
    );

    expect(result.code).toBe(3);
    expect(result.stderr).toContain('boom');
  });

  it('should truncate stdout beyond the limit and flag it', async () => {
    const result = await runProcess(
      'node',
      ['-e', 'process.stdout.write("x".repeat(5000))'],
      { timeoutMs: 10_000, maxStdoutBytes: 100 },
    );

    expect(result.stdout.length).toBe(100);
    expect(result.truncated).toBe(true);
  });

  it('should kill the process and reject on timeout', async () => {
    const startedAt = Date.now();

    await expect(
      runProcess('node', ['-e', 'setTimeout(() => {}, 5000)'], {
        timeoutMs: 100,
        maxStdoutBytes: 1024,
      }),
    ).rejects.toBeInstanceOf(ProcessTimeoutError);

    expect(Date.now() - startedAt).toBeLessThan(3000);
  });

  it('should reject with ProcessSpawnError when the command does not exist', async () => {
    await expect(
      runProcess('definitely-not-a-command', [], {
        timeoutMs: 1000,
        maxStdoutBytes: 1024,
      }),
    ).rejects.toBeInstanceOf(ProcessSpawnError);
  });
});
