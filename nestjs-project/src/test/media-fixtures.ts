import { appendFile, mkdtemp, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runProcess } from '../worker/process-runner';

export interface MediaFixtureDir {
  dir: string;
  cleanup: () => Promise<void>;
}

export async function createFixtureDir(): Promise<MediaFixtureDir> {
  const dir = await mkdtemp(join(tmpdir(), 'streamtube-media-'));
  return { dir, cleanup: () => rm(dir, { recursive: true, force: true }) };
}

async function ffmpeg(args: string[]): Promise<void> {
  const result = await runProcess('ffmpeg', ['-v', 'error', '-y', ...args], {
    timeoutMs: 60_000,
    maxStdoutBytes: 1024,
  });
  if (result.code !== 0) {
    throw new Error(`ffmpeg fixture failed: ${result.stderr}`);
  }
}

/** Valid H.264 + AAC MP4 generated on the fly (no binaries in the repo). */
export async function createTestMp4(
  dir: string,
  options: { seconds?: number; width?: number; height?: number } = {},
): Promise<string> {
  const { seconds = 3, width = 320, height = 240 } = options;
  const file = join(dir, 'video.mp4');
  await ffmpeg([
    '-f',
    'lavfi',
    '-i',
    `testsrc=duration=${seconds}:size=${width}x${height}:rate=25`,
    '-f',
    'lavfi',
    '-i',
    `sine=frequency=440:duration=${seconds}`,
    '-c:v',
    'libx264',
    '-pix_fmt',
    'yuv420p',
    '-c:a',
    'aac',
    '-shortest',
    file,
  ]);
  return file;
}

/** Valid audio-only file (no video stream). */
export async function createTestAudio(
  dir: string,
  seconds = 2,
): Promise<string> {
  const file = join(dir, 'audio.m4a');
  await ffmpeg([
    '-f',
    'lavfi',
    '-i',
    `sine=frequency=440:duration=${seconds}`,
    '-c:a',
    'aac',
    file,
  ]);
  return file;
}

export async function createTextFile(dir: string): Promise<string> {
  const file = join(dir, 'not-a-video.mp4');
  await writeFile(file, 'this is plain text, not media\n');
  return file;
}

/**
 * Grows a valid MP4 to at least `minBytes` by appending a top-level `free`
 * box (a standard "skip" atom that players and ffprobe ignore).
 */
export async function padMp4(file: string, minBytes: number): Promise<number> {
  const { size } = await stat(file);
  const padding = Math.max(0, minBytes - size);
  if (padding < 8) return size;
  const header = Buffer.alloc(8);
  header.writeUInt32BE(padding, 0);
  header.write('free', 4, 'ascii');
  await appendFile(file, Buffer.concat([header, Buffer.alloc(padding - 8)]));
  return size + padding;
}
