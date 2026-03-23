import {
  Controller,
  Get,
  Post,
  Body,
  Param,
  Query,
  NotFoundException,
  Logger,
  Delete,
  HttpCode,
  HttpStatus,
} from '@nestjs/common';
import { SyncService } from './sync.service.js';
import { StartSyncDto } from './dto/start-sync.dto.js';

@Controller('api/sync')
export class SyncController {
  private readonly logger = new Logger(SyncController.name);

  constructor(private readonly syncService: SyncService) {}

  @Post()
  async start(@Body() dto: StartSyncDto) {
    this.logger.log(
      `POST /api/sync — prefix=${dto.prefix ?? '(all)'} extensions=${dto.extensions?.length ? dto.extensions.join(',') : '(all)'} concurrency=${dto.concurrency ?? 5}`,
    );
    const result = await this.syncService.startSync(dto);
    if ('dryRun' in result && result.dryRun) {
      this.logger.log(
        `Dry run: ${result.totalFiles} files, ${result.totalBytes} bytes`,
      );
    } else {
      const r = result as { jobId: string; message: string };
      this.logger.log(`Sync response: jobId=${r.jobId} — ${r.message}`);
    }
    return result;
  }

  @Get()
  async list(@Query('limit') limit?: string) {
    const n = limit ? parseInt(limit, 10) : 20;
    return this.syncService.listJobs(Number.isFinite(n) ? n : 20);
  }

  @Get('queue')
  getQueue() {
    return this.syncService.getQueue();
  }

  @Post(':jobId/cancel')
  async cancel(@Param('jobId') jobId: string) {
    return this.syncService.cancelJob(jobId);
  }

  @Post(':jobId/retry-failed')
  async retryFailed(@Param('jobId') jobId: string) {
    return this.syncService.retryFailedFiles(jobId);
  }

  @Get(':jobId')
  async getJob(@Param('jobId') jobId: string) {
    const job = await this.syncService.getJob(jobId);
    if (!job) throw new NotFoundException('Job not found');
    return job;
  }

  @Get(':jobId/files')
  async getFiles(
    @Param('jobId') jobId: string,
    @Query('status') status?: string,
    @Query('page') page?: string,
    @Query('limit') limit?: string,
  ) {
    return this.syncService.getJobFiles(jobId, {
      status,
      page: page ? parseInt(page, 10) : undefined,
      limit: limit ? parseInt(limit, 10) : undefined,
    });
  }

  @Get(':jobId/deleted')
  async getDeleted(@Param('jobId') jobId: string) {
    return this.syncService.getJobDeleted(jobId);
  }

  @Delete(':jobId')
  async delete(@Param('jobId') jobId: string) {
    return this.syncService.deleteJob(jobId);
  }

  @Delete()
  @HttpCode(HttpStatus.NO_CONTENT)
  async deleteAllJobs() {
    return this.syncService.deleteAllJobs();
  }
}
