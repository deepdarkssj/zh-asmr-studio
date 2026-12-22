import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, test, vi } from 'vitest';
import { assembleAsmr, main, validateManifest } from '../assemble-asmr.mjs';
import { runBatch } from '../batch-tts.mjs';
import { encodeWav, parseWav } from '../lib/wav.mjs';

function makeToneWav(sampleRate, durationSec, amp = 0.4) {
  const n = Math.round(sampleRate * durationSec);
  const s = new Float32Array(n);
  for (let i = 0; i < Math.round(n * 0.75); i++) {
    s[i] = amp * Math.sin((2 * Math.PI * 300 * i) / sampleRate);
  }
  return encodeWav(s, sampleRate);
}

describe('assemble-asmr', () => {
  test('rejects a timeline directory before modifying an existing master', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'jtts-dir-'));
    try {
      const out = path.join(dir, 'master.wav');
      await fs.writeFile(out, 'keep');
      await expect(
        assembleAsmr(
          path.join(dir, 'script.json'),
          { out, timeline: dir },
          {
            readFile: async (name) =>
              name.endsWith('.json') ? '{"clips":[{"file":"a.wav"}]}' : makeToneWav(16000, 0.1),
          }
        )
      ).rejects.toThrow(/regular file/);
      expect(await fs.readFile(out, 'utf8')).toBe('keep');
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });

  test('checks an existing output handle before truncating a swapped hard link', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'jtts-swap-'));
    try {
      const out = path.join(dir, 'master.wav');
      const clip = path.join(dir, 'a.wav');
      const bytes = makeToneWav(16000, 0.1);
      await fs.writeFile(out, 'keep');
      await fs.writeFile(clip, bytes);
      await expect(
        assembleAsmr(
          path.join(dir, 'script.json'),
          { out },
          {
            readFile: async (name) => {
              if (name.endsWith('.json')) return '{"clips":[{"file":"a.wav"}]}';
              await fs.rename(out, path.join(dir, 'backup.wav'));
              await fs.link(clip, out);
              return fs.readFile(name);
            },
          }
        )
      ).rejects.toThrow(/changed/i);
      expect(await fs.readFile(clip)).toEqual(bytes);
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });

  test('preserves files named with a directory-only suffix', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'jtts-suffix-'));
    try {
      const file = path.join(dir, 'archive');
      await fs.writeFile(file, 'keep');
      for (const suffix of ['/', '/.', '/child/..', path.sep]) {
        await expect(
          assembleAsmr(
            path.join(dir, 'script.json'),
            { out: file + suffix },
            {
              readFile: async (name) =>
                name.endsWith('.json') ? '{"clips":[{"file":"a.wav"}]}' : makeToneWav(16000, 0.1),
            }
          )
        ).rejects.toThrow(/file name/);
        expect(await fs.readFile(file, 'utf8')).toBe('keep');
      }
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });

  test('does not truncate a new WAV when its timeline becomes an alias at creation', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'jtts-create-'));
    try {
      const out = path.join(dir, 'Mix.wav');
      const timeline = path.join(dir, 'timeline.json');
      await expect(
        assembleAsmr(
          path.join(dir, 'script.json'),
          { out, timeline },
          {
            readFile: async (name) =>
              name.endsWith('.json') ? '{"clips":[{"file":"a.wav"}]}' : makeToneWav(16000, 0.1),
            writeFile: async (file, bytes, options) => {
              await fs.writeFile(file, bytes, options);
              // Simulate two unseen names becoming one file on a case-insensitive volume.
              if (file === out) await fs.link(out, timeline);
            },
          }
        )
      ).rejects.toMatchObject({ code: 'EEXIST' });
      expect(parseWav(await fs.readFile(out)).sampleRate).toBe(48000);
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });

  test('uses the same absolute paths for validation and writes, including .. after a link', async () => {
    const writes = [];
    await assembleAsmr(
      'script.json',
      { out: 'link/../master.wav', timeline: 'link/../timeline.json' },
      {
        readFile: async (file) =>
          path.basename(file) === 'script.json'
            ? '{"clips":[{"file":"clip.wav"}]}'
            : makeToneWav(16000, 1),
        mkdir: vi.fn(),
        writeFile: async (file) => writes.push(file),
      }
    );
    expect(writes).toEqual([path.resolve('master.wav'), path.resolve('timeline.json')]);
  });

  test('rejects dangling output links before an earlier write makes them valid', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'jtts-link-'));
    try {
      const out = path.join(dir, 'master.wav');
      const timeline = path.join(dir, 'timeline.json');
      const manifest = path.join(dir, 'script.json');
      await fs.writeFile(manifest, '{"clips":[{"file":"in.wav"}]}');
      await fs.writeFile(path.join(dir, 'in.wav'), makeToneWav(16000, 1));
      // A dangling junction exercises the same lstat path on Windows without developer mode.
      await fs.symlink(out, timeline, process.platform === 'win32' ? 'junction' : 'file');
      await expect(assembleAsmr(manifest, { out, timeline })).rejects.toThrow(/dangling/i);
      await expect(fs.stat(out)).rejects.toMatchObject({ code: 'ENOENT' });
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });

  test('reports a non-directory output parent before writing either file', async () => {
    const writeFile = vi.fn();
    const parent = fileURLToPath(import.meta.url);
    await expect(
      assembleAsmr(
        'script.json',
        {
          out: 'master.wav',
          timeline: path.join(parent, 'timeline.json'),
        },
        { writeFile }
      )
    ).rejects.toMatchObject({ code: 'ENOTDIR' });
    expect(writeFile).not.toHaveBeenCalled();
  });

  test('protects clips and output paths through directory aliases and hard links', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'jtts-alias-'));
    try {
      const audio = path.join(dir, 'audio');
      const alias = path.join(dir, 'current');
      await fs.mkdir(audio);
      await fs.symlink(audio, alias, process.platform === 'win32' ? 'junction' : 'dir');
      const manifest = path.join(dir, 'script.json');
      const clip = path.join(audio, 'a.wav');
      const bytes = makeToneWav(16000, 1);
      await fs.writeFile(clip, bytes);
      await fs.writeFile(manifest, '{"clips":[{"file":"audio/a.wav"}]}');
      const out = path.join(audio, 'new', 'master.wav');
      const child = path.join(audio, 'nested');
      const shortcut = path.join(dir, 'shortcut');
      await fs.mkdir(child);
      await fs.symlink(child, shortcut, process.platform === 'win32' ? 'junction' : 'dir');
      // A raw POSIX write would follow shortcut and then .. into audio/a.wav.
      await assembleAsmr(manifest, { out: `${shortcut}/../a.wav`, sampleRate: 48000 });
      expect(parseWav(await fs.readFile(path.join(dir, 'a.wav'))).sampleRate).toBe(48000);
      expect(await fs.readFile(clip)).toEqual(bytes);
      const link = path.join(dir, 'copy.wav');
      await fs.link(clip, link);
      for (const timeline of [path.join(alias, 'a.wav'), link]) {
        await expect(assembleAsmr(manifest, { out, timeline })).rejects.toThrow(
          /cannot overwrite input clip/
        );
        expect(await fs.readFile(clip)).toEqual(bytes);
      }
      await expect(
        assembleAsmr(manifest, { out, timeline: path.join(alias, 'new', 'master.wav') })
      ).rejects.toThrow(/different file paths/);
      await expect(fs.stat(out)).rejects.toMatchObject({ code: 'ENOENT' });
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });

  test.each([
    { out: 'master.wav', timeline: 'a.wav' },
    { out: 'master.wav', timeline: 'script.json' },
    { out: 'script.json' },
  ])('protects inputs from output collisions %j', async (opts) => {
    const writeFile = vi.fn();
    await expect(
      assembleAsmr('script.json', opts, {
        readFile: async (file) =>
          path.basename(file) === 'script.json'
            ? '{"clips":[{"file":"a.wav"}]}'
            : makeToneWav(16000, 1),
        mkdir: vi.fn(),
        writeFile,
      })
    ).rejects.toThrow(/cannot overwrite/);
    expect(writeFile).not.toHaveBeenCalled();
  });

  test('should reject non-numeric manifest fields, invalid ranges, and conflicting paths', async () => {
    expect(() => validateManifest(null)).toThrow(/JSON object/);
    expect(() => validateManifest({ clips: [] })).toThrow(/non-empty/);
    expect(() => validateManifest({ clips: [{}] })).toThrow(/non-empty "file"/);
    expect(() => validateManifest({ sample_rate: 1, clips: [{ file: 'a.wav' }] })).toThrow(
      /sample_rate/
    );
    expect(() => validateManifest({ soft_knee: 1.5, clips: [{ file: 'a.wav' }] })).toThrow(
      /out of range/
    );
    expect(() => validateManifest({ clips: [{ file: 'a.wav', gap_ms: '250ms' }] })).toThrow(
      /finite number/
    );
    expect(() =>
      validateManifest({ clips: [{ file: 'a.wav', gap_ms: 100, crossfade_ms: 20 }] })
    ).toThrow(/not both/);

    // --out === --timeline rejected
    await expect(
      assembleAsmr('/proj/t.json', { out: '/proj/m.wav', timeline: '/proj/m.wav' })
    ).rejects.toThrow(/different file paths/);

    // --out overwriting an input clip rejected
    const manifestJson = JSON.stringify({ clips: [{ file: 'a.wav' }] });
    await expect(
      assembleAsmr('/proj/t.json', { out: '/proj/a.wav' }, { readFile: async () => manifestJson })
    ).rejects.toThrow(/cannot overwrite input clip/);

    // Invalid CLI sampleRate & softKnee overrides rejected
    await expect(
      assembleAsmr(
        '/proj/t.json',
        { out: '/proj/out.wav', sampleRate: 1 },
        { readFile: async () => manifestJson }
      )
    ).rejects.toThrow(RangeError);
    await expect(
      assembleAsmr(
        '/proj/t.json',
        { out: '/proj/out.wav', softKnee: 1.5 },
        { readFile: async () => manifestJson }
      )
    ).rejects.toThrow(RangeError);
  });

  test('should report encoded peak <= 0 dBFS and assemble real files on disk', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'jtts-asm-'));
    try {
      await fs.writeFile(path.join(dir, 'a.wav'), makeToneWav(48000, 0.2, 0.9));
      await fs.writeFile(path.join(dir, 'b.wav'), makeToneWav(24000, 0.2, 0.9));
      const manifestPath = path.join(dir, 'timeline.json');
      // Include UTF-8 BOM + boost to verify encoded peak never exceeds 0 dBFS
      await fs.writeFile(
        manifestPath,
        '\uFEFF' +
          JSON.stringify({
            sample_rate: 48000,
            clips: [
              { id: 'intro', file: 'a.wav', gain_db: 6 },
              { file: 'b.wav', crossfade_ms: 15, soft_knee: 0.78 },
            ],
          }),
        'utf8'
      );
      const outWav = path.join(dir, 'out', 'master.wav');
      const outJson = path.join(dir, 'out', 'timeline.json');
      const log = vi.fn();
      expect(await main(['--help'], { log })).toBe(0);
      expect(await main([], { log })).toBe(2);
      const code = await main(
        [
          manifestPath,
          '--out',
          outWav,
          '--timeline',
          outJson,
          '--sample-rate=48000',
          '--soft-knee=0.8',
          '--json',
        ],
        { log }
      );
      expect(code).toBe(0);
      const summary = JSON.parse(log.mock.calls[2][0]);
      expect(summary.peakDb).toBeLessThanOrEqual(0);
      expect(parseWav(await fs.readFile(outWav)).sampleRate).toBe(48000);
      expect(JSON.parse(await fs.readFile(outJson, 'utf8')).clips).toHaveLength(2);
      // Human-readable output path
      const textLog = vi.fn();
      expect(await main([manifestPath, '--out', outWav], { log: textLog })).toBe(0);
      expect(textLog.mock.calls[0][0]).toContain('Wrote');
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });

  test('should run both checked-in example manifests together end-to-end', async () => {
    const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'jtts-examples-'));
    try {
      // Mirror examples/ into a temp workspace root so work/takes stays isolated from repo
      const exDir = path.join(dir, 'examples');
      await fs.mkdir(exDir, { recursive: true });
      await fs.copyFile(
        path.join(repoRoot, 'examples', 'whisper-asmr.json'),
        path.join(exDir, 'whisper-asmr.json')
      );
      await fs.copyFile(
        path.join(repoRoot, 'examples', 'timeline.json'),
        path.join(exDir, 'timeline.json')
      );

      const cleanWav = makeToneWav(48000, 1.5, 0.35);
      const fetchMock = vi.fn().mockImplementation(async () => ({
        ok: true,
        headers: { get: () => 'complete' },
        arrayBuffer: async () =>
          cleanWav.buffer.slice(cleanWav.byteOffset, cleanWav.byteOffset + cleanWav.byteLength),
      }));
      const execAsr = vi.fn().mockImplementation(async (_bin, args) => {
        const file = args[2];
        if (file.includes('03_ear_lick_sfx')) return { stdout: '\n', stderr: '' };
        if (file.includes('01_welcome'))
          return { stdout: 'おかえり。今日も一日、お疲れさま。こっち向いて。\n', stderr: '' };
        if (file.includes('02_close_soft'))
          return { stdout: 'ほら、肩の力抜いて。あたしがそばにいるよ。\n', stderr: '' };
        return { stdout: '三、二、一……ゼロ。もう、何も考えなくていいよ。おやすみ。\n', stderr: '' };
      });

      const takesDir = path.join(dir, 'work', 'takes');
      const batchSummary = await runBatch(
        path.join(exDir, 'whisper-asmr.json'),
        { outDir: takesDir, server: 'http://127.0.0.1:8199' },
        { fetch: fetchMock, execFile: execAsr }
      );
      expect(batchSummary.passed).toBe(4);

      const masterOut = path.join(dir, 'work', 'master.wav');
      const assembled = await assembleAsmr(path.join(exDir, 'timeline.json'), { out: masterOut });
      expect(assembled.clips).toHaveLength(4);
      expect(assembled.clippedSamples).toBe(0);
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });

  test('supports auto sample_rate, binaural stereo panning, ambient bed, and bed overwrite protection', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'jtts-stereo-'));
    try {
      const clipA = path.join(dir, 'a.wav');
      const bedPath = path.join(dir, 'rain.wav');
      const manifestPath = path.join(dir, 'tl.json');
      const out = path.join(dir, 'master.wav');
      await fs.writeFile(clipA, makeToneWav(44100, 0.25, 0.3));
      await fs.writeFile(bedPath, makeToneWav(44100, 0.1, 0.2));
      await fs.writeFile(
        manifestPath,
        JSON.stringify({
          sample_rate: 'auto',
          channels: 2,
          bed: { file: 'rain.wav', gain_db: -20, loop: true },
          clips: [{ id: 'a', file: 'a.wav', pan: -0.8, pan_end: 0.8 }],
        }),
        'utf8'
      );

      const summary = await assembleAsmr(manifestPath, { out });
      expect(summary.sampleRate).toBe(44100);
      expect(summary.channels).toBe(2);
      expect(parseWav(await fs.readFile(out)).numChannels).toBe(2);

      // Bed collision guard
      await expect(assembleAsmr(manifestPath, { out: bedPath })).rejects.toThrow(/overwrite bed/);
      // Invalid channels / bed validation
      expect(() => validateManifest({ channels: 3, clips: [{ file: 'a.wav' }] })).toThrow(
        /channels/
      );
      expect(() => validateManifest({ bed: {}, clips: [{ file: 'a.wav' }] })).toThrow(/bed/);
      expect(() => validateManifest({ clips: [{ file: 'a.wav', pan: 2 }] })).toThrow(
        /out of range/
      );
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });
});
