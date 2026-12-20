import { readFile, writeFile } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';

const secret = () => randomBytes(24).toString('hex');
const encryptionKey = () => randomBytes(32).toString('hex');
const password = secret();
const template = await readFile(new URL('../.env.example', import.meta.url), 'utf8');
const content = template
  .replace(/^POSTGRES_PASSWORD=$/m, `POSTGRES_PASSWORD=${password}`)
  .replace(/^S3_ACCESS_KEY_ID=$/m, `S3_ACCESS_KEY_ID=${secret()}`)
  .replace(/^S3_SECRET_ACCESS_KEY=$/m, `S3_SECRET_ACCESS_KEY=${secret()}`)
  .replace(/^PROVIDER_ENCRYPTION_KEY=.*$/m, `PROVIDER_ENCRYPTION_KEY=${encryptionKey()}`)
  .replace(/^API_TOKEN_SECRET=.*$/m, `API_TOKEN_SECRET=${secret()}`)
  .replace('REPLACE_WITH_POSTGRES_PASSWORD', password);
try {
  await writeFile(new URL('../.env', import.meta.url), content, { flag: 'wx', mode: 0o600 });
  console.log('Created private .env with random local credentials. Review it before remote deployment.');
} catch (error) {
  if (error.code !== 'EEXIST') throw error;
  console.error('.env already exists; refusing to overwrite credentials.');
  process.exitCode = 1;
}
