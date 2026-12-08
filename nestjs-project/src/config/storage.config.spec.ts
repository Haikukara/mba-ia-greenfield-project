import storageConfig from './storage.config';

describe('storageConfig', () => {
  const original = { ...process.env };

  beforeEach(() => {
    process.env.STORAGE_ENDPOINT = 'http://storage:8333';
    process.env.STORAGE_PUBLIC_ENDPOINT = 'http://localhost:8333';
    process.env.STORAGE_BUCKET = 'videos';
    process.env.STORAGE_ACCESS_KEY = 'access';
    process.env.STORAGE_SECRET_KEY = 'secret';
    delete process.env.STORAGE_REGION;
    delete process.env.STORAGE_CORS_ORIGINS;
  });

  afterEach(() => {
    process.env = { ...original };
  });

  it('maps env variables to the storage namespace', () => {
    const config = storageConfig();

    expect(config).toMatchObject({
      endpoint: 'http://storage:8333',
      publicEndpoint: 'http://localhost:8333',
      region: 'us-east-1',
      bucket: 'videos',
      accessKey: 'access',
      secretKey: 'secret',
      corsOrigins: [],
    });
  });

  it('splits STORAGE_CORS_ORIGINS into trimmed origins', () => {
    process.env.STORAGE_CORS_ORIGINS = 'http://a.test, http://b.test';

    expect(storageConfig().corsOrigins).toEqual([
      'http://a.test',
      'http://b.test',
    ]);
  });
});
