import type { Job } from 'bullmq';
import type { ProcessVideoJobData } from '../videos/video-processing.producer';
import { VideoProcessingProcessor } from './video-processing.processor';
import type { VideoProcessingService } from './video-processing.service';

describe('VideoProcessingProcessor', () => {
  let service: { process: jest.Mock };
  let processor: VideoProcessingProcessor;

  const job = (attemptsMade: number, attempts?: number) =>
    ({
      data: { videoId: 'video-1' },
      attemptsMade,
      opts: { attempts },
    }) as unknown as Job<ProcessVideoJobData>;

  beforeEach(() => {
    service = { process: jest.fn().mockResolvedValue(undefined) };
    processor = new VideoProcessingProcessor(
      service as unknown as VideoProcessingService,
    );
  });

  it('should not flag the first of three attempts as the last', async () => {
    await processor.process(job(0, 3));

    expect(service.process).toHaveBeenCalledWith('video-1', {
      isLastAttempt: false,
    });
  });

  it('should flag the third of three attempts as the last', async () => {
    await processor.process(job(2, 3));

    expect(service.process).toHaveBeenCalledWith('video-1', {
      isLastAttempt: true,
    });
  });

  it('should treat a job without attempts option as a single attempt', async () => {
    await processor.process(job(0, undefined));

    expect(service.process).toHaveBeenCalledWith('video-1', {
      isLastAttempt: true,
    });
  });

  it('should propagate service failures to the queue', async () => {
    service.process.mockRejectedValue(new Error('boom'));

    await expect(processor.process(job(0, 3))).rejects.toThrow('boom');
  });
});
