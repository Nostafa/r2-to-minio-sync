import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  S3Client,
  ListObjectsV2Command,
  GetObjectCommand,
  HeadObjectCommand,
} from '@aws-sdk/client-s3';
import { Readable } from 'node:stream';

export interface ListObject {
  key: string;
  etag?: string;
  size?: number;
  lastModified?: Date;
  contentType?: string;
}

@Injectable()
export class R2Service {
  private readonly client: S3Client;
  private readonly bucket: string;

  constructor(private readonly config: ConfigService) {
    const accountId = this.config.get<string>('R2_ACCOUNT_ID');
    const accessKeyId = this.config.get<string>('R2_ACCESS_KEY_ID');
    const secretAccessKey = this.config.get<string>('R2_SECRET_ACCESS_KEY');
    this.bucket = this.config.get<string>('R2_BUCKET_NAME') ?? '';

    this.client = new S3Client({
      region: 'auto',
      endpoint: accountId
        ? `https://${accountId}.r2.cloudflarestorage.com`
        : undefined,
      credentials:
        accessKeyId && secretAccessKey
          ? { accessKeyId, secretAccessKey }
          : undefined,
    });
    console.log('R2 client ready → bucket:', this.bucket || '(not set)');
  }

  async listObjects(prefix?: string): Promise<ListObject[]> {
    const objects: ListObject[] = [];
    let continuationToken: string | undefined;

    do {
      const command = new ListObjectsV2Command({
        Bucket: this.bucket,
        Prefix: prefix ?? undefined,
        ContinuationToken: continuationToken,
      });
      const response = await this.client.send(command);

      for (const obj of response.Contents ?? []) {
        if (obj.Key != null) {
          objects.push({
            key: obj.Key,
            etag: obj.ETag?.replace(/"/g, ''),
            size: obj.Size,
            lastModified: obj.LastModified,
          });
        }
      }
      continuationToken = response.NextContinuationToken;
    } while (continuationToken);

    return objects;
  }

  async headObject(key: string): Promise<{
    etag?: string;
    size?: number;
    lastModified?: Date;
    contentType?: string;
  } | null> {
    try {
      const response = await this.client.send(
        new HeadObjectCommand({ Bucket: this.bucket, Key: key }),
      );
      return {
        etag: response.ETag?.replace(/"/g, ''),
        size: response.ContentLength,
        lastModified: response.LastModified,
        contentType: response.ContentType ?? undefined,
      };
    } catch {
      return null;
    }
  }

  async getObjectStream(key: string): Promise<Readable> {
    const command = new GetObjectCommand({ Bucket: this.bucket, Key: key });
    const res = await this.client.send(command);
    if (res.Body instanceof Readable) return res.Body;
    throw new Error('R2 GetObject did not return a stream');
  }

  /**
   * Fetch object body as a Buffer. Avoids "non-retryable streaming request"
   * errors when uploading to MinIO with high concurrency (streams from R2
   * can be fragile when passed directly to another S3 client).
   */
  async getObjectBuffer(key: string): Promise<Buffer> {
    const command = new GetObjectCommand({ Bucket: this.bucket, Key: key });
    const res = await this.client.send(command);
    const body = res.Body;
    if (!body || !(body instanceof Readable))
      throw new Error('R2 GetObject did not return a readable stream');
    const chunks: Buffer[] = [];
    for await (const chunk of body) {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    }
    return Buffer.concat(chunks);
  }
}
