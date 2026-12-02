import { spawn, spawnSync } from 'node:child_process';
import { rmSync } from 'node:fs';
import { resolve } from 'node:path';

const root = resolve(import.meta.dirname, '../..');
const scriptArg = process.argv[2] || '';
const isServer = scriptArg.includes('run-e2e.js');
const db = resolve(root, '.tmp-e2e.db');
const env = {
  ...process.env,
  E2E_DATABASE_URL: process.env.E2E_DATABASE_URL || `sqlite:///${db}`,
  DATABASE_URL: process.env.E2E_DATABASE_URL || `sqlite:///${db}`,
  ENVIRONMENT: 'test',
  PAYMENT_PROVIDER: 'test',
  EMAIL_PROVIDER: 'memory',
};

const mappedScript = scriptArg.startsWith('e2e/')
  ? `backend/scripts/${scriptArg.slice('e2e/'.length)}`
  : scriptArg;
const args = [mappedScript, ...process.argv.slice(3)];

const child = spawn(process.execPath, args, { cwd: root, env, stdio: 'inherit' });

const cleanup = async () => {
  if (!isServer) return true;
  for (let attempt = 0; attempt < 100; attempt += 1) {
    try {
      rmSync(db, { force: true });
      rmSync(`${db}-shm`, { force: true });
      rmSync(`${db}-wal`, { force: true });
      return true;
    } catch (error) {
      if (attempt === 99) {
        process.stderr.write(`E2E cleanup warning: ${error.message}\n`);
      }
      await new Promise((resolvePromise) => setTimeout(resolvePromise, 100));
    }
  }
  return false;
};

let stopping = false;
const forward = (signal) => {
  if (stopping) return;
  stopping = true;
  if (process.platform === 'win32' && child.pid) {
    spawnSync('taskkill', ['/pid', String(child.pid), '/t', '/f'], { stdio: 'ignore' });
  } else {
    child.kill(signal);
  }
};

process.on('SIGTERM', () => forward('SIGTERM'));
process.on('SIGINT', () => forward('SIGINT'));
child.on('close', async (code, signal) => {
  await cleanup();
  process.exit(code ?? (signal ? 1 : 0));
});
