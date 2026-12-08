import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { TypeOrmModule } from '@nestjs/typeorm';
import { configModuleOptions } from '../config/config-module.options';
import { DatabaseModule } from '../database/database.module';
import { QueueModule } from '../queue/queue.module';
import { Channel } from '../channels/entities/channel.entity';
import { StorageModule } from '../storage/storage.module';
import { User } from '../users/entities/user.entity';
import { Video } from '../videos/entities/video.entity';
import { VideoProcessingProducer } from '../videos/video-processing.producer';
import { MaintenanceSchedulerService } from './maintenance-scheduler.service';
import { MediaProbeService } from './media-probe.service';
import { ThumbnailService } from './thumbnail.service';
import { VideoMaintenanceProcessor } from './video-maintenance.processor';
import { VideoMaintenanceService } from './video-maintenance.service';
import { VideoProcessingProcessor } from './video-processing.processor';
import { VideoProcessingService } from './video-processing.service';

/** Root module of the video worker (no HTTP); processing and maintenance consumers. */
@Module({
  imports: [
    ConfigModule.forRoot(configModuleOptions),
    DatabaseModule,
    // Video -> Channel <-> User: TypeORM needs every related entity registered.
    TypeOrmModule.forFeature([Video, Channel, User]),
    StorageModule,
    QueueModule,
  ],
  providers: [
    MediaProbeService,
    ThumbnailService,
    VideoProcessingService,
    VideoProcessingProcessor,
    VideoProcessingProducer,
    VideoMaintenanceService,
    VideoMaintenanceProcessor,
    MaintenanceSchedulerService,
  ],
})
export class WorkerModule {}
