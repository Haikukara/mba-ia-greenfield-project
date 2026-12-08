export const S3_INTERNAL_CLIENT = Symbol('S3_INTERNAL_CLIENT');
export const S3_PUBLIC_CLIENT = Symbol('S3_PUBLIC_CLIENT');

export const STORAGE_CORS = {
  ALLOWED_METHODS: ['GET', 'PUT', 'HEAD'],
  ALLOWED_HEADERS: ['*'],
  EXPOSED_HEADERS: ['ETag', 'Content-Range', 'Accept-Ranges', 'Content-Length'],
} as const;

export const originalKey = (videoId: string, extension: string): string =>
  `videos/${videoId}/original.${extension}`;

export const thumbnailKey = (videoId: string): string =>
  `videos/${videoId}/thumbnail.jpg`;

export const videoPrefix = (videoId: string): string => `videos/${videoId}/`;
