import videosConfig from './videos.config';

describe('videosConfig', () => {
  const original = { ...process.env };

  afterEach(() => {
    process.env = { ...original };
  });

  it('applies the documented defaults', () => {
    for (const key of Object.keys(process.env)) {
      if (/^(VIDEO_|UPLOAD_|STREAM_|MAINTENANCE_|THUMBNAIL_)/.test(key)) {
        delete process.env[key];
      }
    }

    expect(videosConfig()).toEqual({
      maxSizeBytes: 10737418880,
      partSizeBytes: 67108864,
      uploadUrlTtlSeconds: 21600,
      streamUrlTtlSeconds: 3600,
      processingAttempts: 3,
      processingBackoffMs: 5000,
      stuckAfterMinutes: 30,
      maxReprocess: 3,
      draftAbandonAfterHours: 24,
      maintenanceIntervalMs: 300000,
      thumbnailMaxSecond: 5,
    });
  });

  it('converts overridden values to numbers', () => {
    process.env.VIDEO_PART_SIZE_BYTES = '5242880';
    process.env.VIDEO_PROCESSING_ATTEMPTS = '5';

    const config = videosConfig();

    expect(config.partSizeBytes).toBe(5242880);
    expect(config.processingAttempts).toBe(5);
  });
});
