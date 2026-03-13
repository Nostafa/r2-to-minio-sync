-- CreateTable
CREATE TABLE "SyncJob" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "totalFiles" INTEGER NOT NULL DEFAULT 0,
    "syncedFiles" INTEGER NOT NULL DEFAULT 0,
    "skippedFiles" INTEGER NOT NULL DEFAULT 0,
    "failedFiles" INTEGER NOT NULL DEFAULT 0,
    "deletedFiles" INTEGER NOT NULL DEFAULT 0,
    "totalBytes" BIGINT NOT NULL DEFAULT 0,
    "syncedBytes" BIGINT NOT NULL DEFAULT 0,
    "prefixFilter" TEXT,
    "extensionFilter" TEXT,
    "concurrency" INTEGER NOT NULL DEFAULT 5,
    "errorMessage" TEXT,
    "startedAt" DATETIME,
    "completedAt" DATETIME,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL
);

-- CreateTable
CREATE TABLE "SyncedFile" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "key" TEXT NOT NULL,
    "etag" TEXT NOT NULL,
    "size" BIGINT NOT NULL DEFAULT 0,
    "contentType" TEXT,
    "lastModified" DATETIME,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "retryCount" INTEGER NOT NULL DEFAULT 0,
    "errorMessage" TEXT,
    "syncedAt" DATETIME,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    "syncJobId" TEXT NOT NULL,
    CONSTRAINT "SyncedFile_syncJobId_fkey" FOREIGN KEY ("syncJobId") REFERENCES "SyncJob" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "DeletedFile" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "key" TEXT NOT NULL,
    "detectedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "syncJobId" TEXT NOT NULL,
    CONSTRAINT "DeletedFile_syncJobId_fkey" FOREIGN KEY ("syncJobId") REFERENCES "SyncJob" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateIndex
CREATE INDEX "SyncJob_status_idx" ON "SyncJob"("status");

-- CreateIndex
CREATE INDEX "SyncJob_createdAt_idx" ON "SyncJob"("createdAt");

-- CreateIndex
CREATE INDEX "SyncedFile_key_idx" ON "SyncedFile"("key");

-- CreateIndex
CREATE INDEX "SyncedFile_status_idx" ON "SyncedFile"("status");

-- CreateIndex
CREATE INDEX "SyncedFile_syncJobId_idx" ON "SyncedFile"("syncJobId");

-- CreateIndex
CREATE UNIQUE INDEX "SyncedFile_syncJobId_key_key" ON "SyncedFile"("syncJobId", "key");

-- CreateIndex
CREATE INDEX "DeletedFile_syncJobId_idx" ON "DeletedFile"("syncJobId");

-- CreateIndex
CREATE UNIQUE INDEX "DeletedFile_syncJobId_key_key" ON "DeletedFile"("syncJobId", "key");
