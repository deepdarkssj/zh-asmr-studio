import { describe, expect, test } from 'vitest';
import { execFileAsync, isMainModule, parseArgs } from '../lib/cli.mjs';

describe('cli helpers', () => {
  test('should parse flags, booleans, negated booleans, repeatables, and positionals', () => {
    const res = parseArgs(
      [
        'in.wav',
        '--asr',
        'haas-ja-v1.5',
        '--json',
        '--no-tail-check',
        '--strict=false',
        '--verbose=true',
        '--transcript=こんにちは',
        '--transcript',
        'こんばんは',
        '-h',
        '--',
        '--literal',
      ],
      {
        booleans: ['json', 'tail-check', 'strict', 'verbose', 'help'],
        repeatable: ['transcript'],
        defaults: { asr: 'off', 'tail-check': true },
      }
    );
    expect(res.positionals).toEqual(['in.wav', '--literal']);
    expect(res.flags).toEqual({
      asr: 'haas-ja-v1.5',
      json: true,
      'tail-check': false,
      strict: false,
      verbose: true,
      help: true,
      transcript: ['こんにちは', 'こんばんは'],
    });
  });

  test('should reject invalid CLI flag forms', () => {
    expect(() => parseArgs(['-x'])).toThrow(/Unknown short flag/);
    expect(() => parseArgs(['--asr'])).toThrow(/requires a value/);
    expect(() => parseArgs(['--json=maybe'], { booleans: ['json'] })).toThrow(/true or false/);
    expect(() => parseArgs(['--no-json=1'], { booleans: ['json'] })).toThrow(/does not take/);
  });

  test('should execute Node via execFileAsync with UTF-8 stdin and capture errors', async () => {
    const ok = await execFileAsync(
      process.execPath,
      ['-e', "const fs=require('fs');process.stdout.write(fs.readFileSync(0,'utf8'))"],
      { stdin: 'こんにちは、おじさん♡' }
    );
    expect(ok.stdout).toBe('こんにちは、おじさん♡');

    const noStdin = await execFileAsync(process.execPath, ['-e', "process.stdout.write('ok')"]);
    expect(noStdin.stdout).toBe('ok');

    await expect(
      execFileAsync(process.execPath, ['-e', "console.error('boom');process.exit(2)"])
    ).rejects.toThrow(/boom/);

    await expect(execFileAsync(process.execPath, ['-e', 'process.exit(3)'])).rejects.toThrow(
      /exit 3/
    );
  });

  test('should detect main module safely', async () => {
    const { fileURLToPath } = await import('node:url');
    expect(isMainModule(import.meta.url, undefined)).toBe(false);
    expect(isMainModule(import.meta.url, '/unlikely/other.mjs')).toBe(false);
    expect(isMainModule(import.meta.url, fileURLToPath(import.meta.url))).toBe(true);
  });
});
