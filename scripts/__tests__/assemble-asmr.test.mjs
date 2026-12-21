import path from 'node:path';
import { describe, expect, test, vi } from 'vitest';
import { assembleAsmr, main, validateManifest } from '../assemble-asmr.mjs';
import { encodeWav, parseWav } from '../lib/wav.mjs';

function makeToneWav(sampleRate, durationSec, amp = 0.4) {
  const n = Math.round(sampleRate * durationSec);
  const s = new Float32Array(n);
  for (let i = 0; i < n; i++) s[i] = amp * Math.sin((2 * Math.PI * 300 * i) / sampleRate);
  return encodeWav(s, sampleRate);
}

describe('assemble-asmr', () => {
  test('should validate manifest structure and conflicting timing options', () => {
    expect(() => validateManifest(null)).toThrow(/JSON object/);
    expect(() => validateManifest({ clips: [] })).toThrow(/non-empty/);
    expect(() => validateManifest({ clips: [{}] })).toThrow(/non-empty "file"/);
    expect(() =>
      validateManifest({ clips: [{ file: 'a.wav', gap_ms: 100, crossfade_ms: 20 }] })
    ).toThrow(/not both/);
    expect(validateManifest({ clips: [{ file: 'a.wav' }] }).clips).toHaveLength(1);
  });

  test('should assemble clips, resample mismatched rates, write master WAV and timeline JSON', async () => {
    const manifestJson = JSON.stringify({
      sample_rate: 48000,
      soft_knee: 0.78,
      clips: [
        { id: 'intro', file: '01.wav', gap_ms: 50, fade_in_ms: 10, fade_out_ms: 10 },
        { file: '02.wav', crossfade_ms: 20, gain_db: 3, soft_knee: 0.8 },
      ],
    });
    const wav1 = makeToneWav(48000, 0.2, 0.5);
    const wav2 = makeToneWav(24000, 0.2, 0.7);
    const files = new Map();

    const readFile = async (p, enc) => {
      if (enc === 'utf8') return manifestJson;
      if (p.endsWith('01.wav')) return wav1;
      if (p.endsWith('02.wav')) return wav2;
      throw new Error(`unexpected read ${p}`);
    };
    const writeFile = async (p, data) => {
      files.set(path.basename(p), data);
    };
    const mkdir = vi.fn().mockResolvedValue(undefined);

    const summary = await assembleAsmr(
      '/proj/timeline.json',
      { out: '/proj/out/master.wav', timeline: '/proj/out/timeline-out.json' },
      { readFile, writeFile, mkdir }
    );

    expect(summary.sampleRate).toBe(48000);
    expect(summary.clips).toHaveLength(2);
    expect(summary.clips[0].id).toBe('intro');
    expect(summary.clips[1].id).toBe('02');
    expect(summary.clippedSamples).toBe(0);
    expect(parseWav(files.get('master.wav')).sampleRate).toBe(48000);
    expect(JSON.parse(files.get('timeline-out.json')).clips).toHaveLength(2);

    // CLI main paths
    const log = vi.fn();
    expect(await main(['--help'], { log })).toBe(0);
    expect(await main([], { log })).toBe(2);
    expect(
      await main(
        [
          '/proj/timeline.json',
          '--out',
          '/proj/m.wav',
          '--sample-rate=48000',
          '--soft-knee=0.8',
          '--json',
        ],
        { readFile, writeFile, mkdir, log }
      )
    ).toBe(0);
    expect(
      await main(['/proj/timeline.json', '--out', '/proj/m.wav'], {
        readFile,
        writeFile,
        mkdir,
        log,
      })
    ).toBe(0);
  });

  test('should assemble real WAV files on disk using default fs helpers', async () => {
    const fs = await import('node:fs/promises');
    const os = await import('node:os');
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'jtts-asm-'));
    try {
      await fs.writeFile(path.join(dir, 'a.wav'), makeToneWav(48000, 0.1, 0.4));
      await fs.writeFile(path.join(dir, 'b.wav'), makeToneWav(48000, 0.1, 0.4));
      const manifestPath = path.join(dir, 'timeline.json');
      await fs.writeFile(
        manifestPath,
        JSON.stringify({
          clips: [{ file: 'a.wav' }, { file: 'b.wav', crossfade_ms: 15 }],
        }),
        'utf8'
      );
      const outWav = path.join(dir, 'out', 'master.wav');
      const outJson = path.join(dir, 'out', 'timeline.json');
      const log = vi.fn();
      const code = await main([manifestPath, '--out', outWav, '--timeline', outJson], { log });
      expect(code).toBe(0);
      expect(parseWav(await fs.readFile(outWav)).sampleRate).toBe(48000);
      expect(JSON.parse(await fs.readFile(outJson, 'utf8')).clips).toHaveLength(2);
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });
});
