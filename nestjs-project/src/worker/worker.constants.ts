export const FFPROBE_BIN = 'ffprobe';
export const FFMPEG_BIN = 'ffmpeg';

export const PROBE_TIMEOUT_MS = 60_000;
export const PROBE_MAX_STDOUT_BYTES = 5 * 1024 * 1024;

export const THUMBNAIL_TIMEOUT_MS = 120_000;
export const THUMBNAIL_MAX_BYTES = 10 * 1024 * 1024;
export const THUMBNAIL_WIDTH = 640;
export const THUMBNAIL_POSITION_RATIO = 0.1;

export const JPEG_MAGIC = Buffer.from([0xff, 0xd8, 0xff]);
