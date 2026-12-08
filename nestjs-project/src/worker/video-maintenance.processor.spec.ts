import type { Job } from 'bullmq';
import { VideoMaintenanceProcessor } from './video-maintenance.processor';
import type { VideoMaintenanceService } from './video-maintenance.service';

describe('VideoMaintenanceProcessor', () => {
  let service: {
    sweepStuckVideos: jest.Mock;
    cleanupAbandonedDrafts: jest.Mock;
  };
  let processor: VideoMaintenanceProcessor;

  const job = (name: string) => ({ name }) as unknown as Job;

  beforeEach(() => {
    service = {
      sweepStuckVideos: jest
        .fn()
        .mockResolvedValue({ requeued: 0, timedOut: 0 }),
      cleanupAbandonedDrafts: jest.fn().mockResolvedValue(0),
    };
    processor = new VideoMaintenanceProcessor(
      service as unknown as VideoMaintenanceService,
    );
  });

  it('should run the sweep for sweep-stuck-videos', async () => {
    await processor.process(job('sweep-stuck-videos'));

    expect(service.sweepStuckVideos).toHaveBeenCalledTimes(1);
    expect(service.cleanupAbandonedDrafts).not.toHaveBeenCalled();
  });

  it('should run the cleanup for cleanup-abandoned-drafts', async () => {
    await processor.process(job('cleanup-abandoned-drafts'));

    expect(service.cleanupAbandonedDrafts).toHaveBeenCalledTimes(1);
    expect(service.sweepStuckVideos).not.toHaveBeenCalled();
  });

  it('should fail for an unknown job name', async () => {
    await expect(processor.process(job('something-else'))).rejects.toThrow(
      'Unknown maintenance job: something-else',
    );
  });
});
