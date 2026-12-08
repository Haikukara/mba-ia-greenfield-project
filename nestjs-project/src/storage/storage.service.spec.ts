import type { S3Client } from '@aws-sdk/client-s3';
import {
  StorageUnavailableException,
  UploadIncompleteException,
} from '../common/exceptions/domain.exception';
import { StorageService } from './storage.service';
import { originalKey, thumbnailKey } from './storage.constants';

const config = {
  endpoint: 'http://storage:8333',
  publicEndpoint: 'http://localhost:8333',
  region: 'us-east-1',
  bucket: 'videos',
  accessKey: 'access',
  secretKey: 'secret',
  corsOrigins: [],
};

const sdkError = (name: string, extra: Record<string, unknown> = {}) =>
  Object.assign(new Error(name), { name, ...extra });

describe('StorageService (SDK error mapping)', () => {
  let send: jest.Mock;
  let service: StorageService;

  beforeEach(() => {
    send = jest.fn();
    const client = { send } as unknown as S3Client;
    service = new StorageService(config, client, client);
  });

  it.each(['InvalidPart', 'InvalidPartOrder', 'EntityTooSmall'])(
    'maps %s on complete to UploadIncompleteException',
    async (name) => {
      send.mockRejectedValue(sdkError(name));

      await expect(
        service.completeMultipartUpload('k', 'u', [
          { partNumber: 1, etag: '"a"' },
        ]),
      ).rejects.toBeInstanceOf(UploadIncompleteException);
    },
  );

  it('returns no-such-upload instead of throwing on complete', async () => {
    send.mockRejectedValue(sdkError('NoSuchUpload'));

    await expect(
      service.completeMultipartUpload('k', 'u', []),
    ).resolves.toEqual({ status: 'no-such-upload' });
  });

  it.each([
    sdkError('Error', { code: 'ECONNREFUSED' }),
    sdkError('TimeoutError'),
    sdkError('InternalError', { $metadata: { httpStatusCode: 503 } }),
  ])('maps connection failures to StorageUnavailableException', async (err) => {
    send.mockRejectedValue(err);

    await expect(service.headObject('k')).rejects.toBeInstanceOf(
      StorageUnavailableException,
    );
  });

  it('returns null from headObject when the object is missing', async () => {
    send.mockRejectedValue(
      sdkError('NotFound', { $metadata: { httpStatusCode: 404 } }),
    );

    await expect(service.headObject('k')).resolves.toBeNull();
  });

  it('returns false from abort when the upload is gone', async () => {
    send.mockRejectedValue(sdkError('NoSuchUpload'));

    await expect(service.abortMultipartUpload('k', 'u')).resolves.toBe(false);
  });

  it('rethrows unknown errors untouched', async () => {
    const unknown = sdkError('AccessDenied', {
      $metadata: { httpStatusCode: 403 },
    });
    send.mockRejectedValue(unknown);

    await expect(
      service.putObject('k', Buffer.from('x'), 'text/plain'),
    ).rejects.toBe(unknown);
  });

  it('deletes listed objects in batches by prefix', async () => {
    send
      .mockResolvedValueOnce({
        Contents: [{ Key: 'p/a' }, { Key: 'p/b' }],
        IsTruncated: true,
        NextContinuationToken: 't',
      })
      .mockResolvedValueOnce({})
      .mockResolvedValueOnce({ Contents: [{ Key: 'p/c' }], IsTruncated: false })
      .mockResolvedValueOnce({});

    await service.deleteByPrefix('p/');

    expect(send).toHaveBeenCalledTimes(4);
    const deleted = send.mock.calls[3][0].input.Delete.Objects;
    expect(deleted).toEqual([{ Key: 'p/c' }]);
  });
});

describe('storage key builders', () => {
  it('builds original and thumbnail keys', () => {
    expect(originalKey('abc', 'mp4')).toBe('videos/abc/original.mp4');
    expect(thumbnailKey('abc')).toBe('videos/abc/thumbnail.jpg');
  });
});
