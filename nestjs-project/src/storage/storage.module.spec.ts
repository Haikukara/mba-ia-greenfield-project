import { ConfigModule } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import storageConfig from '../config/storage.config';
import { StorageModule } from './storage.module';
import { StorageService } from './storage.service';

describe('StorageModule', () => {
  const original = { ...process.env };

  beforeEach(() => {
    process.env.STORAGE_ENDPOINT = 'http://storage:8333';
    process.env.STORAGE_PUBLIC_ENDPOINT = 'http://localhost:8333';
    process.env.STORAGE_BUCKET = 'videos';
    process.env.STORAGE_ACCESS_KEY = 'access';
    process.env.STORAGE_SECRET_KEY = 'secret';
  });

  afterEach(() => {
    process.env = { ...original };
  });

  it('compiles and exposes StorageService', async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({ isGlobal: true, load: [storageConfig] }),
        StorageModule,
      ],
    }).compile();

    expect(moduleRef.get(StorageService)).toBeInstanceOf(StorageService);
    await moduleRef.close();
  });
});
