import { Module } from '@nestjs/common';
import { R2Service } from './r2.service.js';
import { MinioService } from './minio.service.js';

@Module({
  providers: [R2Service, MinioService],
  exports: [R2Service, MinioService],
})
export class StorageModule {}
