export const VIDEO_PROCESSING_QUEUE = 'video-processing';
export const VIDEO_MAINTENANCE_QUEUE = 'video-maintenance';

export const VIDEO_JOBS = {
  PROCESS_VIDEO: 'process-video',
  SWEEP_STUCK_VIDEOS: 'sweep-stuck-videos',
  CLEANUP_ABANDONED_DRAFTS: 'cleanup-abandoned-drafts',
} as const;

export const VIDEO_SCHEDULERS = {
  SWEEP: 'video-sweep',
  DRAFT_CLEANUP: 'video-draft-cleanup',
} as const;

export const COMPLETED_JOB_RETENTION_SECONDS = 3600;
export const FAILED_JOB_RETENTION_SECONDS = 604800;

/** Upper bound for a Redis command before the API reports the queue unavailable. */
export const QUEUE_COMMAND_TIMEOUT_MS = 5000;
