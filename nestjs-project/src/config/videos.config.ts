import { registerAs } from '@nestjs/config';

const int = (value: string | undefined, fallback: number): number =>
  parseInt(value ?? String(fallback), 10);

export default registerAs('videos', () => ({
  maxSizeBytes: int(process.env.VIDEO_MAX_SIZE_BYTES, 10737418880),
  partSizeBytes: int(process.env.VIDEO_PART_SIZE_BYTES, 67108864),
  uploadUrlTtlSeconds: int(process.env.UPLOAD_URL_TTL_SECONDS, 21600),
  streamUrlTtlSeconds: int(process.env.STREAM_URL_TTL_SECONDS, 3600),
  processingAttempts: int(process.env.VIDEO_PROCESSING_ATTEMPTS, 3),
  processingBackoffMs: int(process.env.VIDEO_PROCESSING_BACKOFF_MS, 5000),
  stuckAfterMinutes: int(process.env.VIDEO_STUCK_AFTER_MINUTES, 30),
  maxReprocess: int(process.env.VIDEO_MAX_REPROCESS, 3),
  draftAbandonAfterHours: int(process.env.VIDEO_DRAFT_ABANDON_AFTER_HOURS, 24),
  maintenanceIntervalMs: int(process.env.MAINTENANCE_INTERVAL_MS, 300000),
  thumbnailMaxSecond: int(process.env.THUMBNAIL_MAX_SECOND, 5),
}));
