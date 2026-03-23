# R2-to-MinIO Sync

Incrementally sync objects from a **Cloudflare R2** bucket to **MinIO** via a REST API. Built with [NestJS](https://nestjs.com), [Prisma](https://www.prisma.io) (SQLite), and the AWS S3 SDK (R2 and MinIO are S3-compatible).

## Features

- **Streaming-style transfers** — Objects are buffered per file and uploaded to MinIO (reliable under high concurrency).
- **Job queue** — One sync runs at a time; additional requests are queued and run in order.
- **Incremental sync** — Skips objects that already exist in MinIO with the same ETag.
- **Filters** — Optional prefix and file-extension filters per job.
- **Deletion detection** — Flags objects that exist in MinIO but no longer in R2 (no auto-delete).
- **Retries** — Per-file retries (default 3) with failure tracking.
- **Progress** — Job status, file counts, and paginated file/deleted lists via API.
- **Scalable for large buckets** — Batch DB inserts, chunked file processing, and configurable concurrency (e.g. 50–100 for 100K+ files).

## Requirements

- **Node.js** 20+
- **MinIO** (or any S3-compatible store) for destination
- **Cloudflare R2** bucket and API credentials (read-only recommended)

## Quick start

### 1. Install dependencies

```bash
yarn install
```

### 2. Environment

Copy the example env and set your credentials:

```bash
cp .env.example .env
```

Edit `.env` and set at least:

| Variable            | Description                          |
|---------------------|--------------------------------------|
| `DATABASE_URL`      | SQLite DB path, e.g. `file:./prisma/dev.db` |
| `R2_ACCOUNT_ID`     | Cloudflare account ID                |
| `R2_ACCESS_KEY_ID`  | R2 API access key                    |
| `R2_SECRET_ACCESS_KEY` | R2 API secret key                |
| `R2_BUCKET_NAME`    | Source R2 bucket name                |
| `MINIO_ENDPOINT`    | MinIO endpoint (e.g. `http://localhost:9000`) |
| `MINIO_ACCESS_KEY`  | MinIO access key                     |
| `MINIO_SECRET_KEY`  | MinIO secret key                     |
| `MINIO_BUCKET_NAME` | Destination bucket name              |

### 3. Database

```bash
npx prisma generate
npx prisma migrate dev --name init
```

Use the same `DATABASE_URL` as in `.env` (e.g. `file:./prisma/dev.db` for SQLite).

### 4. Run

```bash
# Development (watch)
yarn run start:dev

# Production
yarn run build
yarn run start:prod
```

The API is available at `http://localhost:3000` (or `PORT` from `.env`).

## Docker

Build and run with a **persistent SQLite file** on a volume (recommended):

```bash
docker build -t r2-to-minio-sync .

docker run --rm -p 3000:3000 \
  --env-file .env \
  -e DATABASE_URL=file:/data/dev.db \
  -v r2-sync-sqlite:/data \
  r2-to-minio-sync
```

On startup the container runs **`prisma migrate deploy`** (via `docker-entrypoint.sh`), then starts the app. Ensure `.env` includes R2/MinIO settings; override `DATABASE_URL` as above so the DB survives container restarts.

- **Image:** multi-stage build (Node 22), non-root `node` user, health check on `GET /api/sync`.
- **`.dockerignore`** excludes `node_modules`, local DB files, and secrets patterns.

## API overview

| Method | Endpoint                   | Description                          |
|--------|----------------------------|--------------------------------------|
| `POST` | `/api/sync`                | Start or queue a sync job            |
| `GET`  | `/api/sync`                | List recent jobs                     |
| `GET`  | `/api/sync/queue`          | Current queue (running + queued IDs) |
| `GET`  | `/api/sync/:jobId`         | Job progress and status              |
| `GET`  | `/api/sync/:jobId/files`   | Paginated file details (`?status=FAILED&page=1&limit=20`) |
| `GET`  | `/api/sync/:jobId/deleted` | Objects in MinIO but not in R2      |

### Start a sync

```bash
# Default (all objects, concurrency 20)
curl -X POST http://localhost:3000/api/sync

# With options (prefix, extensions, concurrency)
curl -X POST http://localhost:3000/api/sync \
  -H "Content-Type: application/json" \
  -d '{"prefix": "uploads/", "extensions": [".jpg", ".png"], "concurrency": 50}'
```

Response example: `{"jobId":"uuid","message":"Sync job started."}` or `"Job queued at position 1."`

### Check progress

```bash
curl http://localhost:3000/api/sync/<jobId>
```

Use `jobId` from the start response. Poll until `status` is `COMPLETED` or `FAILED`.

Full request/response details and schemas are in **`openapi.yaml`** (OpenAPI 3.0).

## Scripts

| Command           | Description                |
|-------------------|----------------------------|
| `yarn run start:dev`  | Run in watch mode       |
| `yarn run start:prod` | Build and run production |
| `yarn run build`      | Compile to `dist/`     |
| `yarn run lint`       | Lint and fix            |
| `yarn run test`       | Unit tests              |
| `yarn run test:e2e`   | E2E tests               |

## Project structure

```
├── openapi.yaml          # OpenAPI (Swagger) spec for all endpoints
├── prisma/
│   ├── schema.prisma    # SyncJob, SyncedFile, DeletedFile
│   └── migrations/
├── src/
│   ├── main.ts
│   ├── app.module.ts
│   ├── prisma/          # PrismaModule, PrismaService (SQLite)
│   ├── storage/         # R2Service, MinioService
│   └── sync/            # SyncService, SyncController, DTOs
├── .env.example
└── Implementation-plan.md  # Detailed setup and test checklist
```

## Performance tips (large buckets)

- Use **`concurrency`** (e.g. 50–100) to increase parallel transfers; default is 20.
- The service uses batched DB inserts and progress updates, and processes files in chunks to limit memory use.
- For very large runs (e.g. 100K+ files), run with a higher concurrency and monitor memory and R2/MinIO limits.

## License

UNLICENSED (private). NestJS is [MIT licensed](https://github.com/nestjs/nest/blob/master/LICENSE).
