// Copies the local media folder (./storage or LOCAL_STORAGE_DIR) into the S3 bucket under the same
// keys, so videos uploaded before the switch to S3 keep working (their URLs /media/<key> do not change).
// Usage: npm run storage:migrate            — copy (files already in the bucket with the same size are skipped)
//        npm run storage:migrate -- --dry-run — only show what would be copied
require('dotenv').config();
const fs = require('fs/promises');
const path = require('path');
const { HeadObjectCommand } = require('@aws-sdk/client-s3');
const S3Storage = require('../utils/storage/S3Storage');

const DRY = process.argv.includes('--dry-run');
const ROOT = path.resolve(process.env.LOCAL_STORAGE_DIR || path.join(__dirname, '..', 'storage'));
const mb = (b) => (b / 1024 / 1024).toFixed(1) + ' MB';

async function main() {
  const endpoint = process.env.S3_ENDPOINT;
  const s3 = new S3Storage({
    bucket: process.env.S3_BUCKET,
    endpoint: endpoint && !/^https?:\/\//.test(endpoint) ? `https://${endpoint}` : endpoint,
    region: process.env.S3_REGION || 'auto',
    accessKeyId: process.env.S3_ACCESS_KEY_ID,
    secretAccessKey: process.env.S3_SECRET_ACCESS_KEY,
    forcePathStyle: process.env.S3_FORCE_PATH_STYLE !== 'false',
  });

  const entries = await fs.readdir(ROOT, { withFileTypes: true, recursive: true });
  const files = [];
  for (const e of entries) {
    if (!e.isFile()) continue;
    const full = path.join(e.parentPath || e.path, e.name);
    const key = path.relative(ROOT, full).split(path.sep).join('/');
    files.push({ full, key, size: (await fs.stat(full)).size });
  }
  // Segments and images first, playlists and subtitles last (as during transcoding).
  files.sort((a, b) => Number(/\.(m3u8|vtt)$/i.test(a.key)) - Number(/\.(m3u8|vtt)$/i.test(b.key)));
  const total = files.reduce((s, f) => s + f.size, 0);
  const count = files.length;
  console.log(`${files.length} files, ${mb(total)} in ${ROOT}${DRY ? ' (dry run)' : ''}`);

  const remoteSize = async (key) => {
    try {
      const h = await s3.client.send(new HeadObjectCommand({ Bucket: s3.bucket, Key: key }));
      return h.ContentLength;
    } catch (err) {
      if (err.name === 'NotFound' || (err.$metadata && err.$metadata.httpStatusCode === 404)) return null;
      throw err;
    }
  };

  let copied = 0, skipped = 0, failed = 0, bytes = 0, i = 0;
  const started = Date.now();
  const worker = async () => {
    while (i < files.length) {
      const f = files[i++];
      try {
        if ((await remoteSize(f.key)) === f.size) { skipped++; continue; }
        if (!DRY) await s3.putFile(f.key, f.full);
        copied++;
        bytes += f.size;
        if (copied % 50 === 0 || f.size > 20 * 1024 * 1024) {
          const s = (Date.now() - started) / 1000;
          console.log(`  ${copied + skipped}/${count}  ${mb(bytes)}  ${(bytes / 1024 / 1024 / Math.max(s, 1)).toFixed(1)} MB/s  ${f.key}`);
        }
      } catch (err) {
        failed++;
        console.error(`  failed: ${f.key}: ${err.name} ${err.message}`);
      }
    }
  };
  // Playlists must not overtake their segments: segments in parallel, then playlists one by one.
  const split = files.findIndex((f) => /\.(m3u8|vtt)$/i.test(f.key));
  const tail = split < 0 ? [] : files.splice(split);
  await Promise.all(Array.from({ length: 6 }, worker));
  files.push(...tail);
  await worker();

  console.log(`${DRY ? 'Would copy' : 'Copied'} ${copied} (${mb(bytes)}), already in the bucket ${skipped}, failed ${failed}.`);
  if (!DRY && copied && !failed) console.log('The local folder is not deleted; remove it yourself when the videos play from the bucket.');
  process.exit(failed ? 1 : 0);
}

main().catch((err) => {
  console.error('Migration failed:', err.name, err.message);
  process.exit(1);
});
