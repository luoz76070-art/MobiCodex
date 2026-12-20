#!/usr/bin/env node
// Verifies one DeepSeek Harness build against this repository's plugin: prepares an isolated official runtime of that
// exact version from the npm registry (install scripts never run) and runs the three isolated checks
// (check-deepseek-runtime, -interactions, -history). Used after a DeepSeek update, by hand or by an automation.
// usage: node scripts/verify-deepseek-host.mjs <dsh-version> <absolute-work-directory>
//   Run it with Node >= 24.9.0 (the official runtime needs it), for example the node bundled with the desktop app.
//   npm comes from PATH and honours the usual proxy and registry settings.
// Prints one JSON verdict. Exit 0: every check passed. 1: a check failed. 2: could not prepare or run the checks.
import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { harnessSupport } from '../plugins/mobile-deepseek/bridge.mjs';

const [version, work] = process.argv.slice(2);
const scripts = path.dirname(fileURLToPath(import.meta.url));
const scrub = text => String(text).replaceAll(os.homedir(), '~').slice(-800);
const verdict = fields => process.stdout.write(`${JSON.stringify({ version: version ?? null, node: process.versions.node, ...fields }, null, 2)}\n`);
function fail(stage, error) { verdict({ ok: false, stage, error: scrub(error?.message ?? error) }); process.exit(2); }

if (process.argv.length !== 4 || !harnessSupport(version) || !path.isAbsolute(work)) fail('usage', 'usage: verify-deepseek-host.mjs <dsh-version> <absolute-work-directory>');
if (Number(process.versions.node.split('.')[0]) < 24) fail('node', `Node ${process.versions.node} is too old; the official runtime needs >= 24.9.0`);

function run(command, args, options = {}) {
  return new Promise(resolve => {
    const child = spawn(command, args, { stdio: ['ignore', 'pipe', 'pipe'], ...options });
    let stdout = '', stderr = '';
    child.stdout.on('data', chunk => { stdout += chunk; }); child.stderr.on('data', chunk => { stderr += chunk; });
    const timer = setTimeout(() => child.kill('SIGKILL'), options.timeoutMs ?? 600_000);
    child.on('error', error => { clearTimeout(timer); resolve({ code: -1, stdout, stderr: stderr + error.message }); });
    child.on('close', code => { clearTimeout(timer); resolve({ code, stdout, stderr }); });
  });
}

// The isolated runtime: official @deepseek-ai/dsh and its testkit at exactly this version, kept for reruns.
const runtime = path.join(work, `runtime-${version}`), marker = path.join(runtime, '.complete');
if (!await fs.stat(marker).then(() => true, () => false)) {
  await fs.mkdir(work, { recursive: true, mode: 0o700 });
  const staging = await fs.mkdtemp(path.join(work, `.runtime-${version}-`));
  try {
    await fs.writeFile(path.join(staging, 'package.json'), '{"private":true}\n');
    const install = await run('npm', ['install', '--prefix', staging, '--ignore-scripts', '--no-audit', '--no-fund', '--loglevel=error',
      `@deepseek-ai/dsh@${version}`, `@deepseek-ai/dsh-agent-loop-testkit@${version}`], { timeoutMs: 1_200_000 });
    if (install.code !== 0) throw new Error(`npm install failed: ${install.stderr || install.stdout}`);
    for (const name of ['dsh', 'dsh-agent-loop-testkit', 'dsh-llm', 'dsh-app-boot']) {
      const installed = JSON.parse(await fs.readFile(path.join(staging, 'node_modules', '@deepseek-ai', name, 'package.json'), 'utf8')).version;
      if (installed !== version) throw new Error(`@deepseek-ai/${name} resolved to ${installed}, expected ${version}`);
    }
    await fs.rm(runtime, { recursive: true, force: true });
    await fs.rename(staging, runtime);
    await fs.writeFile(marker, `${new Date().toISOString()}\n`);
  } catch (error) {
    await fs.rm(staging, { recursive: true, force: true });
    fail('runtime', error);
  }
}

const checks = {};
for (const name of ['runtime', 'interactions', 'history']) {
  const result = await run(process.execPath, [path.join(scripts, `check-deepseek-${name}.mjs`), runtime]);
  let report = null;
  try { report = JSON.parse(result.stdout.slice(result.stdout.indexOf('{'))); } catch { /* no report: the check crashed */ }
  const entries = Object.entries(report?.checks ?? {});
  const failed = entries.filter(([, value]) => value !== true).map(([key]) => key);
  checks[name] = { ok: result.code === 0 && report !== null && failed.length === 0, passed: entries.length - failed.length, failed,
    ...(result.code === 0 && report ? {} : { exitCode: result.code, error: scrub(result.stderr || result.stdout) }) };
}
const ok = Object.values(checks).every(check => check.ok);
verdict({ ok, checks, externalModelRequests: 0 });
process.exit(ok ? 0 : 1);
