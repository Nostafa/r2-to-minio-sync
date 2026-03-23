#!/bin/sh
set -e
# Apply migrations (requires DATABASE_URL, e.g. file:/data/dev.db with a mounted volume)
prisma migrate deploy
exec node dist/src/main.js
