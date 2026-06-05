import { spawn } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const isWin = process.platform === 'win32';
const npmCmd = 'npm';
const dockerCmd = 'docker';

function run(command, args, options = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd: root,
      stdio: options.stdio ?? 'inherit',
      shell: isWin,
      env: process.env,
    });
    child.on('error', reject);
    child.on('exit', (code) => {
      if (code === 0) resolve();
      else reject(new Error(`${command} ${args.join(' ')} exited with code ${code}`));
    });
  });
}

function start(name, command, args) {
  const child = spawn(command, args, {
    cwd: root,
    stdio: 'inherit',
    shell: isWin,
    env: process.env,
  });
  child.on('exit', (code) => {
    if (!shuttingDown) {
      console.log(`[dev] ${name} stopped with code ${code ?? 'null'}. Stopping dev stack...`);
      stopAll();
    }
  });
  child.on('error', (error) => {
    console.error(`[dev] ${name} failed:`, error);
    stopAll();
  });
  return child;
}

async function capture(command, args) {
  return new Promise((resolve) => {
    const child = spawn(command, args, {
      cwd: root,
      stdio: ['ignore', 'pipe', 'pipe'],
      shell: isWin,
      env: process.env,
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => { stdout += chunk; });
    child.stderr.on('data', (chunk) => { stderr += chunk; });
    child.on('error', (error) => resolve({ code: 1, stdout, stderr: String(error) }));
    child.on('exit', (code) => resolve({ code: code ?? 1, stdout, stderr }));
  });
}

let shuttingDown = false;
const children = [];
let keepAliveResolve = () => {};

function stopAll() {
  if (shuttingDown) return;
  shuttingDown = true;
  for (const child of children) {
    if (!child.killed) child.kill('SIGTERM');
  }
  keepAliveResolve();
  setTimeout(() => process.exit(0), 500).unref();
}

process.on('SIGINT', stopAll);
process.on('SIGTERM', stopAll);

async function waitForMysql() {
  const timeoutMs = 90_000;
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    const result = await capture(dockerCmd, ['compose', 'ps', '--format', 'json', 'mysql']);
    const output = result.stdout.trim();
    if (result.code === 0 && output.length > 0) {
      const lines = output.split(/\r?\n/).filter(Boolean);
      for (const line of lines) {
        try {
          const service = JSON.parse(line);
          const health = String(service.Health ?? '').toLowerCase();
          const state = String(service.State ?? '').toLowerCase();
          if (health === 'healthy' || (health === '' && state === 'running')) {
            return;
          }
        } catch {
          // Older docker compose may not emit JSON as expected; fall through to retry.
        }
      }
    }
    process.stdout.write('.');
    await delay(2000);
  }
  throw new Error('Timed out waiting for MySQL container to become healthy. Run `npm run db:logs` for details.');
}

console.log('[dev] Starting MySQL with Docker Compose...');
await run(dockerCmd, ['compose', 'up', '-d', 'mysql']);

console.log('[dev] Waiting for MySQL to become healthy');
await waitForMysql();
console.log('\n[dev] MySQL is ready. Starting backend and frontend...');

children.push(start('server', npmCmd, ['run', 'dev:server']));
children.push(start('client', npmCmd, ['run', 'dev:client']));

await new Promise((resolve) => {
  keepAliveResolve = resolve;
});
