/**
 * Shared CLI helpers: argument parsing, safe UTF-8 process execution, and ESM main-module guard.
 */

import { execFile } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * Parse CLI argv using a simple declarative spec:
 *   { booleans: ['json', 'help'], repeatable: ['transcript'], defaults: { asr: 'off' } }
 */
export function parseArgs(argv, spec = {}) {
  const booleans = new Set(spec.booleans ?? []);
  const repeatable = new Set(spec.repeatable ?? []);
  const flags = { ...(spec.defaults ?? {}) };
  for (const name of repeatable) {
    if (!Array.isArray(flags[name])) flags[name] = [];
  }
  const positionals = [];

  let endOfFlags = false;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (endOfFlags || !arg.startsWith('-') || arg === '-') {
      positionals.push(arg);
      continue;
    }
    if (arg === '--') {
      endOfFlags = true;
      continue;
    }
    if (arg === '-h') {
      flags.help = true;
      continue;
    }
    if (!arg.startsWith('--')) {
      throw new Error(`Unknown short flag: ${arg}`);
    }

    const eq = arg.indexOf('=');
    const rawName = eq === -1 ? arg.slice(2) : arg.slice(2, eq);
    const attached = eq === -1 ? undefined : arg.slice(eq + 1);

    if (rawName.startsWith('no-') && booleans.has(rawName.slice(3))) {
      if (attached !== undefined) {
        throw new Error(`Flag --${rawName} does not take a value`);
      }
      flags[rawName.slice(3)] = false;
      continue;
    }

    if (booleans.has(rawName)) {
      if (attached === undefined || attached === 'true') {
        flags[rawName] = true;
      } else if (attached === 'false') {
        flags[rawName] = false;
      } else {
        throw new Error(`Flag --${rawName} expects true or false, got "${attached}"`);
      }
      continue;
    }

    let value = attached;
    if (value === undefined) {
      if (i + 1 >= argv.length) {
        throw new Error(`Flag --${rawName} requires a value`);
      }
      value = argv[++i];
    }

    if (repeatable.has(rawName)) {
      flags[rawName].push(value);
    } else {
      flags[rawName] = value;
    }
  }

  return { flags, positionals };
}

/**
 * Run an executable without a shell (UTF-8 safe on Windows PowerShell 5.1, prevents command injection).
 */
export function execFileAsync(command, args, opts = {}) {
  return new Promise((resolve, reject) => {
    const child = execFile(
      command,
      args,
      {
        encoding: 'utf8',
        maxBuffer: opts.maxBuffer ?? 32 * 1024 * 1024,
        timeout: opts.timeout ?? 300_000,
        cwd: opts.cwd,
        env: opts.env,
        windowsHide: true,
      },
      (error, stdout, stderr) => {
        if (error) {
          const err = new Error(
            `${command} failed (exit ${error.code ?? 'unknown'}): ${(stderr || error.message).trim()}`
          );
          err.code = error.code;
          err.stdout = stdout ?? '';
          err.stderr = stderr ?? '';
          reject(err);
          return;
        }
        resolve({ stdout: stdout ?? '', stderr: stderr ?? '' });
      }
    );
    if (opts.stdin !== undefined && child.stdin) {
      child.stdin.end(opts.stdin);
    }
  });
}

/** True when the current file is the Node.js CLI entry point. */
export function isMainModule(metaUrl, argv1 = process.argv[1]) {
  if (!argv1) return false;
  const current = path.resolve(fileURLToPath(metaUrl));
  const entry = path.resolve(argv1);
  return process.platform === 'win32'
    ? current.toLowerCase() === entry.toLowerCase()
    : current === entry;
}

/* c8 ignore start -- thin CLI entry wrapper; business logic is tested via exported functions */
export function runIfMain(metaUrl, mainFn) {
  if (!isMainModule(metaUrl)) return;
  Promise.resolve()
    .then(() => mainFn(process.argv.slice(2)))
    .catch((err) => {
      console.error(`Error: ${err?.message ?? err}`);
      process.exit(1);
    });
}
/* c8 ignore stop */
