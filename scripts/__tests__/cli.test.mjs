import { fileURLToPath } from 'node:url';
import { describe, expect, test } from 'vitest';
import { execFileAsync, isMainModule, parseArgs } from '../lib/cli.mjs';

describe('cli helpers', () => {
  test('should parse declared flags, booleans, negated booleans, repeatables, and positionals', () => {
    const res = parseArgs(
      [
        'in.wav',
        '--asr',
        'haas-ja-v1.5',
        '--min-rms',
        '-55',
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
        values: ['asr', 'min-rms'],
        repeatable: ['transcript'],
        defaults: { asr: 'off', 'tail-check': true },
      }
    );
    expect(res.positionals).toEqual(['in.wav', '--literal']);
    expect(res.flags).toEqual({
      asr: 'haas-ja-v1.5',
      'min-rms': '-55',
      json: true,
      'tail-check': false,
      strict: false,
      verbose: true,
      help: true,
      transcript: ['こんにちは', 'こんばんは'],
    });
  });

  test('should reject unknown flags and missing flag values followed by another flag', () => {
    expect(() => parseArgs(['-x'])).toThrow(/Unknown short flag/);
    expect(() => parseArgs(['--asr'])).toThrow(/requires a value/);
    expect(() => parseArgs(['--bogus', '1'], { booleans: ['json'], values: ['asr'] })).toThrow(
      /Unknown flag/
    );
    expect(() => parseArgs(['--asr', '--json'], { booleans: ['json'], values: ['asr'] })).toThrow(
      /requires a value/
    );
    expect(() =>
      parseArgs(['--asr', '--no-json'], { booleans: ['json'], values: ['asr'] })
    ).toThrow(/requires a value/);
    expect(() =>
      parseArgs(['--asr', '--out'], { booleans: ['json'], values: ['asr', 'out'] })
    ).toThrow(/requires a value/);
    // `--` alone after value flag and default non-array repeatable initialization
    const emptyRep = parseArgs([], { repeatable: ['t'] });
    expect(emptyRep.flags.t).toEqual([]);
    expect(parseArgs(['--asr', 'ok', '--', '-x'], { values: ['asr'] }).positionals).toEqual(['-x']);
    expect(() => parseArgs(['--json=maybe'], { booleans: ['json'] })).toThrow(/true or false/);
    expect(() => parseArgs(['--no-json=1'], { booleans: ['json'] })).toThrow(/does not take/);
  });

  test('should execute Node via execFileAsync with UTF-8 stdin, allowExitCodes, and closed stdin', async () => {
    const ok = await execFileAsync(
      process.execPath,
      ['-e', "const fs=require('fs');process.stdout.write(fs.readFileSync(0,'utf8'))"],
      { stdin: 'こんにちは、おじさん♡' }
    );
    expect(ok.stdout).toBe('こんにちは、おじさん♡');
    expect(ok.exitCode).toBe(0);

    // Without stdin, child reading stdin gets EOF immediately instead of hanging
    const eof = await execFileAsync(process.execPath, [
      '-e',
      "const fs=require('fs');process.stdout.write('len=' + fs.readFileSync(0,'utf8').length)",
    ]);
    expect(eof.stdout).toBe('len=0');

    // Allowed exit code 3 returns cleanly instead of throwing
    const limit = await execFileAsync(process.execPath, ['-e', 'process.exit(3)'], {
      allowExitCodes: [3],
    });
    expect(limit.exitCode).toBe(3);

    await expect(
      execFileAsync(process.execPath, ['-e', "console.error('boom');process.exit(2)"])
    ).rejects.toThrow(/boom/);

    await expect(execFileAsync(process.execPath, ['-e', 'process.exit(4)'])).rejects.toThrow(
      /exit 4/
    );

    await expect(execFileAsync('nonexistent-binary-jtts-xyz-9999', [])).rejects.toThrow(/ENOENT/);
  });

  test('should detect main module safely', () => {
    expect(isMainModule(import.meta.url, undefined)).toBe(false);
    expect(isMainModule(import.meta.url, '/unlikely/other.mjs')).toBe(false);
    expect(isMainModule(import.meta.url, fileURLToPath(import.meta.url))).toBe(true);
  });
});
