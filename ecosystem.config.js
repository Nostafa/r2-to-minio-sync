module.exports = {
  apps: [
    {
      name: 'r2-minio-sync',
      script: 'dist/src/main.js',
      instances: 1,
      env: { NODE_ENV: 'production' },
    },
  ],
};
