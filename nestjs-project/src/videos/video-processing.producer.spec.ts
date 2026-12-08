import { StorageUnavailableException } from '../common/exceptions/domain.exception';
import { QUEUE_COMMAND_TIMEOUT_MS } from '../queue/queue.constants';
import { VideoProcessingProducer } from './video-processing.producer';

const config = { processingAttempts: 3, processingBackoffMs: 5000 } as never;

describe('VideoProcessingProducer (Redis unavailable)', () => {
  afterEach(() => {
    jest.useRealTimers();
  });

  it('maps a rejected queue command to StorageUnavailableException', async () => {
    const queue = {
      add: jest.fn().mockRejectedValue(new Error('ECONNREFUSED')),
    };
    const producer = new VideoProcessingProducer(queue as never, config);

    await expect(producer.enqueue('video-id')).rejects.toBeInstanceOf(
      StorageUnavailableException,
    );
  });

  it('gives up on a queue command that never settles', async () => {
    jest.useFakeTimers();
    const queue = { add: jest.fn(() => new Promise(() => undefined)) };
    const producer = new VideoProcessingProducer(queue as never, config);

    const result = expect(producer.enqueue('video-id')).rejects.toBeInstanceOf(
      StorageUnavailableException,
    );
    await jest.advanceTimersByTimeAsync(QUEUE_COMMAND_TIMEOUT_MS);

    await result;
  });

  it('maps a failing lookup in requeue to StorageUnavailableException', async () => {
    const queue = {
      getJob: jest.fn().mockRejectedValue(new Error('ECONNREFUSED')),
      add: jest.fn(),
    };
    const producer = new VideoProcessingProducer(queue as never, config);

    await expect(producer.requeue('video-id')).rejects.toBeInstanceOf(
      StorageUnavailableException,
    );
    expect(queue.add).not.toHaveBeenCalled();
  });
});
