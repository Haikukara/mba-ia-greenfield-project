import { Injectable } from '@nestjs/common';
import { InvalidMediaError, MediaProcessingError } from './media.errors';
import {
  ProcessSpawnError,
  ProcessTimeoutError,
  runProcess,
} from './process-runner';
import {
  FFPROBE_BIN,
  PROBE_MAX_STDOUT_BYTES,
  PROBE_TIMEOUT_MS,
} from './worker.constants';

export interface MediaMetadata {
  durationSeconds: number | null;
  width: number;
  height: number;
  videoCodec: string;
  audioCodec: string | null;
  bitrateBps: number | null;
  formatName: string | null;
}

interface FfprobeStream {
  codec_type?: string;
  codec_name?: string;
  width?: number;
  height?: number;
  disposition?: { attached_pic?: number };
}

interface FfprobeOutput {
  streams?: FfprobeStream[];
  format?: { duration?: string; bit_rate?: string; format_name?: string };
}

const toNumber = (value: string | undefined): number | null => {
  if (value === undefined) return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
};

@Injectable()
export class MediaProbeService {
  /**
   * Reads container/stream metadata with ffprobe straight from a (presigned)
   * URL or local path. Throws `InvalidMediaError` for unreadable media or
   * media without a video stream, and `MediaProcessingError` when the tool
   * itself could not run to completion (timeout, cannot start).
   */
  async probe(source: string): Promise<MediaMetadata> {
    const result = await this.run(source);
    if (result.code !== 0) {
      throw new InvalidMediaError(
        `ffprobe exited with code ${result.code}: ${result.stderr.trim()}`,
      );
    }
    if (result.truncated) {
      throw new MediaProcessingError('ffprobe output exceeded the size limit');
    }

    let output: FfprobeOutput;
    try {
      output = JSON.parse(result.stdout.toString('utf8')) as FfprobeOutput;
    } catch {
      throw new InvalidMediaError('ffprobe returned unreadable output');
    }

    const streams = output.streams ?? [];
    const video = streams.find(
      (s) => s.codec_type === 'video' && !s.disposition?.attached_pic,
    );
    if (!video?.codec_name || !video.width || !video.height) {
      throw new InvalidMediaError('File has no video stream');
    }
    const audio = streams.find((s) => s.codec_type === 'audio');

    return {
      durationSeconds: toNumber(output.format?.duration),
      width: video.width,
      height: video.height,
      videoCodec: video.codec_name,
      audioCodec: audio?.codec_name ?? null,
      bitrateBps: toNumber(output.format?.bit_rate),
      formatName: output.format?.format_name ?? null,
    };
  }

  private async run(source: string) {
    try {
      return await runProcess(
        FFPROBE_BIN,
        [
          '-v',
          'error',
          '-print_format',
          'json',
          '-show_format',
          '-show_streams',
          source,
        ],
        {
          timeoutMs: PROBE_TIMEOUT_MS,
          maxStdoutBytes: PROBE_MAX_STDOUT_BYTES,
        },
      );
    } catch (error) {
      if (
        error instanceof ProcessTimeoutError ||
        error instanceof ProcessSpawnError
      ) {
        throw new MediaProcessingError(error.message);
      }
      throw error;
    }
  }
}
