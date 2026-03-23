import {
  Injectable,
  Logger,
  NotFoundException,
  BadRequestException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from '../prisma/prisma.service.js';
import { R2Service } from '../storage/r2.service.js';
import { MinioService } from '../storage/minio.service.js';
import type { StartSyncDto } from './dto/start-sync.dto.js';
import type { Buffer } from 'node:buffer';

/** R2Service.getObjectBuffer return type (used to satisfy ESLint when import resolution fails). */
type GetObjectBufferResult = Promise<Buffer>;

const SYNC_MAX_RETRIES = 3;

@Injectable()
export class SyncService {
  private readonly logger = new Logger(SyncService.name);
  private runningJobId: string | null = null;
  private queue: string[] = [];
  private cancelledJobIds = new Set<string>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly r2: R2Service,
    private readonly minio: MinioService,
    private readonly config: ConfigService,
  ) {}

  async startSync(
    dto: StartSyncDto,
  ): Promise<
    | { jobId: string; message: string }
    | { dryRun: true; totalFiles: number; totalBytes: number; keys: string[] }
  > {
    const concurrency = dto.concurrency ?? 5;
    const extensionFilter =
      (dto.extensions?.length ?? 0) > 0
        ? (dto.extensions ?? []).join(',')
        : null;

    if (dto.dryRun) {
      const preview = await this.previewSync(
        dto.prefix ?? undefined,
        extensionFilter
          ? extensionFilter.split(',').filter(Boolean)
          : undefined,
      );
      return { dryRun: true, ...preview };
    }

    if (this.runningJobId) {
      this.logger.log(
        `Another job is running (${this.runningJobId}); queuing new job`,
      );
      const job = await this.prisma.syncJob.create({
        data: {
          status: 'QUEUED',
          prefixFilter: dto.prefix ?? null,
          extensionFilter,
          concurrency,
        },
      });
      this.queue.push(job.id);
      this.logger.log(`Job ${job.id} queued at position ${this.queue.length}`);
      return {
        jobId: job.id,
        message: `Job queued at position ${this.queue.length}.`,
      };
    }

    const job = await this.prisma.syncJob.create({
      data: {
        status: 'PENDING',
        prefixFilter: dto.prefix ?? null,
        extensionFilter,
        concurrency,
      },
    });
    this.logger.log(
      `Job ${job.id} created — starting sync (prefix=${dto.prefix ?? 'all'}, concurrency=${concurrency})`,
    );
    this.runJob(job.id).catch((err) => {
      this.logger.error(
        `Sync job ${job.id} error:`,
        err instanceof Error ? err.stack : String(err),
      );
    });
    return { jobId: job.id, message: 'Sync job started.' };
  }

  private async previewSync(
    prefix: string | undefined,
    extensions: string[] | undefined,
  ): Promise<{ totalFiles: number; totalBytes: number; keys: string[] }> {
    let r2Objects = await this.r2.listObjects(prefix);
    if (extensions?.length) {
      const set = new Set(extensions.map((e) => e.toLowerCase()));
      r2Objects = r2Objects.filter((o) => {
        const ext = pathExt(o.key).toLowerCase();
        return set.has(ext);
      });
    }
    const totalBytes = r2Objects.reduce((s, o) => s + Number(o.size ?? 0), 0);
    return {
      totalFiles: r2Objects.length,
      totalBytes,
      keys: r2Objects.map((o) => o.key),
    };
  }

  private async runJob(jobId: string): Promise<void> {
    this.runningJobId = jobId;
    const job = await this.prisma.syncJob.findUniqueOrThrow({
      where: { id: jobId },
    });
    const prefix = job.prefixFilter ?? undefined;
    const extensions = job.extensionFilter
      ? job.extensionFilter.split(',').filter(Boolean)
      : undefined;
    const concurrency = job.concurrency;

    try {
      this.logger.log(`[${jobId}] Status → RUNNING`);
      await this.prisma.syncJob.update({
        where: { id: jobId },
        data: { status: 'RUNNING', startedAt: new Date() },
      });

      this.logger.log(`[${jobId}] Ensuring MinIO bucket exists`);
      await this.minio.ensureBucket();

      this.logger.log(
        `[${jobId}] Listing R2 objects${prefix ? ` (prefix=${prefix})` : ''}`,
      );
      let r2Objects = await this.r2.listObjects(prefix);
      if (extensions?.length) {
        const set = new Set(extensions.map((e) => e.toLowerCase()));
        r2Objects = r2Objects.filter((o) => {
          const ext = pathExt(o.key).toLowerCase();
          return set.has(ext);
        });
        this.logger.log(
          `[${jobId}] After extension filter: ${r2Objects.length} files`,
        );
      }

      const totalFiles = r2Objects.length;
      const totalBytes = r2Objects.reduce((s, o) => s + (o.size ?? 0), 0);
      this.logger.log(
        `[${jobId}] Found ${totalFiles} files (${formatBytes(totalBytes)})`,
      );

      await this.prisma.syncJob.update({
        where: { id: jobId },
        data: { totalFiles, totalBytes: Number(totalBytes) },
      });

      const BATCH_INSERT_SIZE = 1000;
      for (let i = 0; i < r2Objects.length; i += BATCH_INSERT_SIZE) {
        const chunk = r2Objects.slice(i, i + BATCH_INSERT_SIZE);
        await this.prisma.syncedFile.createMany({
          data: chunk.map((obj) => ({
            syncJobId: jobId,
            key: obj.key,
            etag: obj.etag ?? '',
            size: Number(obj.size ?? 0),
            contentType: obj.contentType ?? null,
            lastModified: obj.lastModified ?? null,
          })),
        });
      }
      this.logger.log(
        `[${jobId}] Inserted ${r2Objects.length} file records in batches of ${BATCH_INSERT_SIZE}`,
      );

      const FETCH_BATCH_SIZE = 5000;
      let synced = 0;
      let skipped = 0;
      let failed = 0;
      let syncedBytes = 0;
      const progressLogInterval = Math.max(1, Math.floor(totalFiles / 20));

      this.logger.log(
        `[${jobId}] Syncing ${totalFiles} files (concurrency=${concurrency})`,
      );
      for (let offset = 0; offset < totalFiles; offset += FETCH_BATCH_SIZE) {
        if (this.cancelledJobIds.has(jobId)) break;
        const files = await this.prisma.syncedFile.findMany({
          where: { syncJobId: jobId },
          orderBy: { key: 'asc' },
          skip: offset,
          take: FETCH_BATCH_SIZE,
        });
        const JOB_UPDATE_EVERY = 1000;
        for (let i = 0; i < files.length; i += concurrency) {
          if (this.cancelledJobIds.has(jobId)) break;
          const batch = files.slice(i, i + concurrency);
          const results = await Promise.all(
            batch.map((f) =>
              this.syncOneFile(
                jobId,
                f.key,
                f.etag,
                SYNC_MAX_RETRIES,
                Number(f.size),
              ),
            ),
          );
          for (const r of results) {
            if (r.result === 'SYNCED') {
              synced++;
              syncedBytes += r.size ?? 0;
            } else if (r.result === 'SKIPPED') skipped++;
            else failed++;
          }
          const totalProcessed = synced + skipped + failed;
          if (
            totalProcessed % JOB_UPDATE_EVERY < batch.length ||
            totalProcessed === totalFiles
          ) {
            await this.prisma.syncJob.update({
              where: { id: jobId },
              data: {
                syncedFiles: synced,
                skippedFiles: skipped,
                failedFiles: failed,
                syncedBytes: Number(syncedBytes),
              },
            });
          }
        }
        const done = Math.min(offset + files.length, totalFiles);
        if (
          done % progressLogInterval < FETCH_BATCH_SIZE ||
          done === totalFiles
        ) {
          this.logger.log(
            `[${jobId}] Progress ${done}/${totalFiles} — synced=${synced} skipped=${skipped} failed=${failed}`,
          );
        }
      }

      if (this.cancelledJobIds.has(jobId)) {
        await this.prisma.syncJob.update({
          where: { id: jobId },
          data: {
            status: 'CANCELLED',
            completedAt: new Date(),
          },
        });
        this.logger.log(`[${jobId}] CANCELLED by request`);
        await this.notifyWebhook(jobId);
      } else {
        this.logger.log(
          `[${jobId}] Checking for deleted files (in MinIO but not in R2)`,
        );
        const minioKeys = await this.minio.listObjectKeys(prefix);
        const r2KeySet = new Set(r2Objects.map((o) => o.key));
        let deletedCount = 0;
        for (const key of minioKeys) {
          if (!r2KeySet.has(key)) {
            await this.prisma.deletedFile.upsert({
              where: {
                syncJobId_key: { syncJobId: jobId, key },
              },
              create: { syncJobId: jobId, key },
              update: {},
            });
            deletedCount++;
          }
        }

        await this.prisma.syncJob.update({
          where: { id: jobId },
          data: {
            status: 'COMPLETED',
            completedAt: new Date(),
            deletedFiles: deletedCount,
          },
        });
        this.logger.log(
          `[${jobId}] COMPLETED — synced=${synced} skipped=${skipped} failed=${failed} deletedFlagged=${deletedCount}`,
        );
        await this.notifyWebhook(jobId);
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.logger.error(`[${jobId}] FAILED — ${message}`);
      await this.prisma.syncJob.update({
        where: { id: jobId },
        data: {
          status: 'FAILED',
          completedAt: new Date(),
          errorMessage: message,
        },
      });
      await this.notifyWebhook(jobId);
    } finally {
      this.cancelledJobIds.delete(jobId);
      this.runningJobId = null;
      const nextId = this.queue.shift();
      if (nextId) {
        this.logger.log(`[${nextId}] Starting next job in queue`);
        await this.prisma.syncJob.update({
          where: { id: nextId },
          data: { status: 'PENDING' },
        });
        this.runJob(nextId).catch((e) =>
          this.logger.error(
            `Queued job ${nextId} error:`,
            e instanceof Error ? e.stack : String(e),
          ),
        );
      }
    }
  }

  private async syncOneFile(
    jobId: string,
    key: string,
    expectedEtag: string,
    maxRetries: number,
    fileSizeBytes: number,
  ): Promise<
    | { result: 'SYNCED'; size: number }
    | { result: 'SKIPPED' }
    | { result: 'FAILED' }
  > {
    const existing = await this.minio.headObject(key);
    if (existing?.etag === expectedEtag) {
      await this.prisma.syncedFile.updateMany({
        where: { syncJobId: jobId, key },
        data: { status: 'SKIPPED' },
      });
      return { result: 'SKIPPED' };
    }

    let lastError: string | null = null;
    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      try {
        // R2Service.getObjectBuffer return type can be unresolved (e.g. .js imports); assert result
        // eslint-disable-next-line @typescript-eslint/no-unsafe-call -- R2Service.getObjectBuffer returns Promise<Buffer>
        const buffer = await (this.r2.getObjectBuffer(
          key,
        ) as GetObjectBufferResult);
        await this.minio.upload(key, buffer);
        const now = new Date();
        await this.prisma.syncedFile.updateMany({
          where: { syncJobId: jobId, key },
          data: { status: 'SYNCED', syncedAt: now, retryCount: attempt },
        });
        return { result: 'SYNCED', size: fileSizeBytes };
      } catch (err) {
        lastError = err instanceof Error ? err.message : String(err);
        await this.prisma.syncedFile.updateMany({
          where: { syncJobId: jobId, key },
          data: {
            retryCount: attempt + 1,
            errorMessage: lastError,
            status: attempt === maxRetries ? 'FAILED' : 'PENDING',
          },
        });
      }
    }
    return { result: 'FAILED' };
  }

  async getJob(jobId: string) {
    return this.prisma.syncJob.findUnique({
      where: { id: jobId },
      include: { _count: { select: { files: true } } },
    });
  }

  async listJobs(limit = 20) {
    return this.prisma.syncJob.findMany({
      take: limit,
      orderBy: { createdAt: 'desc' },
    });
  }

  getQueue(): { running: string | null; queued: string[] } {
    return { running: this.runningJobId, queued: [...this.queue] };
  }

  async cancelJob(jobId: string): Promise<{ message: string }> {
    const job = await this.prisma.syncJob.findUnique({
      where: { id: jobId },
    });
    if (!job) throw new NotFoundException('Job not found');
    if (job.status === 'RUNNING' && this.runningJobId === jobId) {
      this.cancelledJobIds.add(jobId);
      return {
        message: 'Cancel requested. Job will stop after the current batch.',
      };
    }
    if (job.status === 'QUEUED') {
      const idx = this.queue.indexOf(jobId);
      if (idx !== -1) {
        this.queue.splice(idx, 1);
        await this.prisma.syncJob.update({
          where: { id: jobId },
          data: { status: 'CANCELLED', completedAt: new Date() },
        });
        return { message: 'Job removed from queue and marked as CANCELLED.' };
      }
    }
    return {
      message: `Job is ${job.status}; only RUNNING or QUEUED jobs can be cancelled.`,
    };
  }

  async retryFailedFiles(
    jobId: string,
  ): Promise<{ message: string; retried: number }> {
    const job = await this.prisma.syncJob.findUnique({
      where: { id: jobId },
      include: { files: true },
    });
    if (!job) throw new NotFoundException('Job not found');
    const failed = job.files.filter((f) => f.status === 'FAILED');
    if (failed.length === 0) {
      return { message: 'No failed files to retry.', retried: 0 };
    }
    await this.prisma.syncedFile.updateMany({
      where: { syncJobId: jobId, status: 'FAILED' },
      data: { status: 'PENDING', retryCount: 0, errorMessage: null },
    });
    const concurrency = Math.min(job.concurrency, failed.length);
    const SYNC_MAX_RETRIES = 3;
    let synced = 0;
    let stillFailed = 0;
    for (let i = 0; i < failed.length; i += concurrency) {
      const batch = failed.slice(i, i + concurrency);
      const results = await Promise.all(
        batch.map((f) =>
          this.syncOneFile(jobId, f.key, f.etag, SYNC_MAX_RETRIES, f.size),
        ),
      );
      for (const r of results) {
        if (r.result === 'SYNCED') synced++;
        else if (r.result === 'FAILED') stillFailed++;
      }
    }
    const jobNow = await this.prisma.syncJob.findUnique({
      where: { id: jobId },
    });
    if (jobNow) {
      await this.prisma.syncJob.update({
        where: { id: jobId },
        data: {
          failedFiles: jobNow.failedFiles - synced + stillFailed,
          syncedFiles: jobNow.syncedFiles + synced,
        },
      });
    }
    return {
      message: `Retried ${failed.length} failed file(s): ${synced} synced, ${stillFailed} still failed.`,
      retried: failed.length,
    };
  }

  private async notifyWebhook(jobId: string): Promise<void> {
    const url = this.config.get<string>('SYNC_WEBHOOK_URL');
    if (!url) return;
    try {
      const job = await this.prisma.syncJob.findUnique({
        where: { id: jobId },
      });
      if (!job) return;
      await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          event: 'sync.job.finished',
          jobId: job.id,
          status: job.status,
          totalFiles: job.totalFiles,
          syncedFiles: job.syncedFiles,
          skippedFiles: job.skippedFiles,
          failedFiles: job.failedFiles,
          deletedFiles: job.deletedFiles,
          errorMessage: job.errorMessage ?? undefined,
          completedAt: job.completedAt?.toISOString(),
        }),
      });
    } catch (e) {
      this.logger.warn(
        `Webhook POST failed for job ${jobId}: ${e instanceof Error ? e.message : String(e)}`,
      );
    }
  }

  async getJobFiles(
    jobId: string,
    options: { status?: string; page?: number; limit?: number },
  ) {
    const page = Math.max(1, options.page ?? 1);
    const limit = Math.min(100, Math.max(1, options.limit ?? 20));
    const skip = (page - 1) * limit;
    const where: { syncJobId: string; status?: string } = { syncJobId: jobId };
    if (options.status) where.status = options.status;

    const [files, total] = await Promise.all([
      this.prisma.syncedFile.findMany({
        where,
        skip,
        take: limit,
        orderBy: { key: 'asc' },
      }),
      this.prisma.syncedFile.count({ where }),
    ]);
    return { data: files, total, page, limit };
  }

  async getJobDeleted(jobId: string) {
    return this.prisma.deletedFile.findMany({
      where: { syncJobId: jobId },
      orderBy: { key: 'asc' },
    });
  }

  async deleteJob(jobId: string) {
    await this.prisma.syncJob.delete({
      where: { id: jobId },
    });
    return { message: 'Job deleted.' };
  }

  async deleteAllJobs() {
    await this.prisma.syncJob.deleteMany();
    return { message: 'All jobs deleted.' };
  }
}

function pathExt(key: string): string {
  const i = key.lastIndexOf('.');
  return i >= 0 ? key.slice(i) : '';
}

function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1)} MB`;
  return `${(n / (1024 * 1024 * 1024)).toFixed(1)} GB`;
}
