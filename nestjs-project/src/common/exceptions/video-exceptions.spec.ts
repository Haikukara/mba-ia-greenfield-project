import { ALLOWED_VIDEO_CONTENT_TYPES } from '../../videos/videos.constants';
import {
  InvalidVideoStateException,
  StorageUnavailableException,
  UnsupportedVideoTypeException,
  UploadIncompleteException,
  UploadSizeMismatchException,
  VideoNotFoundException,
  VideoNotReadyException,
  VideoTooLargeException,
} from './domain.exception';

describe('video domain exceptions', () => {
  it.each([
    [new VideoNotFoundException(), 'VIDEO_NOT_FOUND', 404],
    [new VideoNotReadyException(), 'VIDEO_NOT_READY', 409],
    [new InvalidVideoStateException(), 'INVALID_VIDEO_STATE', 409],
    [new UnsupportedVideoTypeException(), 'UNSUPPORTED_VIDEO_TYPE', 422],
    [new VideoTooLargeException(), 'VIDEO_TOO_LARGE', 422],
    [new UploadSizeMismatchException(), 'UPLOAD_SIZE_MISMATCH', 422],
    [new UploadIncompleteException(), 'UPLOAD_INCOMPLETE', 422],
    [new StorageUnavailableException(), 'STORAGE_UNAVAILABLE', 503],
  ])('%p exposes the Error Catalog code and status', (error, code, status) => {
    expect(error.errorCode).toBe(code);
    expect(error.httpStatus).toBe(status);
  });

  it('allows exactly the four documented content types', () => {
    expect([...ALLOWED_VIDEO_CONTENT_TYPES]).toEqual([
      'video/mp4',
      'video/quicktime',
      'video/webm',
      'video/x-matroska',
    ]);
  });
});
