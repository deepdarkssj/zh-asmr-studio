import { describe, expect, test, vi } from 'vitest';
import {
  auditTake,
  auditTarget,
  checkTranscript,
  formatAuditReport,
  main,
  normalizeJa,
} from '../audit-take.mjs';
import { encodeWav } from '../lib/wav.mjs';

function makeCleanWav(sampleRate = 16000) {
  const samples = new Float32Array(sampleRate); // 1.0 s: 0.8 s tone + 0.2 s silence tail
  for (let i = 0; i < Math.round(sampleRate * 0.8); i++) {
    samples[i] = 0.25 * Math.sin((2 * Math.PI * 440 * i) / sampleRate);
  }
  return encodeWav(samples, sampleRate);
}

function makeCutoffWav(sampleRate = 16000) {
  const samples = new Float32Array(sampleRate); // full 1.0 s loud tone, no silence tail
  for (let i = 0; i < samples.length; i++) {
    samples[i] = 0.3 * Math.sin((2 * Math.PI * 440 * i) / sampleRate);
  }
  return encodeWav(samples, sampleRate);
}

describe('normalizeJa and checkTranscript', () => {
  test('should strip tags, punctuation, and fold katakana to hiragana', () => {
    expect(normalizeJa('<whisper>[soft] テスト、おはよう〜！</whisper>')).toBe('てすとおはよう');
    expect(normalizeJa('<|speaker:0|>こんにちは。')).toBe('こんにちは');
    expect(normalizeJa('')).toBe('');
  });

  test('should detect non-verbal ASMR SFX leaks and pass silent transcripts', () => {
    const clean = checkTranscript('', '  ', { nonverbal: true });
    expect(clean.passed).toBe(true);
    expect(clean.issue).toBeNull();

    const leaked = checkTranscript('', 'れろれろ', { nonverbal: true });
    expect(leaked.passed).toBe(false);
    expect(leaked.issue).toMatch(/non-verbal leak/);
  });

  test('should check expected transcript coverage and handle empty expected text', () => {
    const pass = checkTranscript('おやすみ、おじさん。', 'おやすみおじさん');
    expect(pass.passed).toBe(true);
    expect(pass.coverage).toBe(1);

    const fail = checkTranscript('今日もよく頑張ったね、おやすみなさい。', '今日も', {
      minCoverage: 0.7,
    });
    expect(fail.passed).toBe(false);
    expect(fail.issue).toMatch(/ASR coverage/);

    const transcribeOnly = checkTranscript('', 'おはよう');
    expect(transcribeOnly.passed).toBe(true);
    expect(transcribeOnly.mode).toBe('transcribe');
  });
});

describe('auditTake and auditTarget', () => {
  test('should pass clean take and flag cut-off, silence, clipping, and short audio', async () => {
    const cleanWav = makeCleanWav();
    const ok = await auditTake('clean.wav', {}, { readFile: async () => cleanWav });
    expect(ok.ok).toBe(true);
    expect(ok.issues).toEqual([]);

    const cutoffWav = makeCutoffWav();
    const cut = await auditTake('cut.wav', {}, { readFile: async () => cutoffWav });
    expect(cut.ok).toBe(false);
    expect(cut.issues.join(' ')).toMatch(/cut-off tail/);

    // Drama 3 disables tail check
    const dramaOk = await auditTake(
      'cut.wav',
      { tailCheck: false },
      { readFile: async () => cutoffWav }
    );
    expect(dramaOk.ok).toBe(true);

    // Silent + short + clipped
    const tiny = encodeWav(new Float32Array(100), 16000);
    const tinyRes = await auditTake('tiny.wav', {}, { readFile: async () => tiny });
    expect(tinyRes.issues.join(' ')).toMatch(/too short/);
    expect(tinyRes.issues.join(' ')).toMatch(/near silent/);

    const clipped = encodeWav(new Float32Array(4000).fill(1.0), 16000);
    const clipRes = await auditTake(
      'clip.wav',
      { tailCheck: false },
      { readFile: async () => clipped }
    );
    expect(clipRes.issues.join(' ')).toMatch(/clipping/);
  });

  test('should run ASR check for expected text and nonverbal leak screening', async () => {
    const cleanWav = makeCleanWav();
    const execFile = vi.fn().mockResolvedValue({ stdout: 'れろれろ\n', stderr: '' });
    const res = await auditTake(
      'sfx.wav',
      { nonverbal: true, speech: 'speech' },
      { readFile: async () => cleanWav, execFile }
    );
    expect(execFile).toHaveBeenCalledWith('speech', ['asr', 'haas-ja-v1.5', 'sfx.wav']);
    expect(res.ok).toBe(false);
    expect(res.asr.model).toBe('haas-ja-v1.5');

    const execFile2 = vi.fn().mockResolvedValue({ stdout: 'おはよう\n', stderr: '' });
    const res2 = await auditTake(
      'hi.wav',
      { asr: 'qwen3-asr-0.6b', expected: 'おはよう' },
      { readFile: async () => cleanWav, execFile: execFile2 }
    );
    expect(res2.ok).toBe(true);
    expect(formatAuditReport([res, res2])).toContain('Summary: 1/2 passed');

    // Explicit --asr off skips ASR even when expected text is supplied
    const execOff = vi.fn();
    const resOff = await auditTake(
      'hi.wav',
      { asr: 'off', expected: 'おはよう' },
      { readFile: async () => cleanWav, execFile: execOff }
    );
    expect(resOff.ok).toBe(true);
    expect(resOff.asr).toBeUndefined();
    expect(execOff).not.toHaveBeenCalled();
  });

  test('should audit directories of WAVs and handle CLI main cleanly', async () => {
    const cleanWav = makeCleanWav();
    const deps = {
      readFile: async () => cleanWav,
      stat: async () => ({ isDirectory: () => true }),
      readdir: async () => ['b.wav', 'notes.txt', 'a.wav'],
      log: vi.fn(),
    };
    const results = await auditTarget('/takes', {}, deps);
    expect(results.map((r) => r.file)).toEqual([
      expect.stringContaining('a.wav'),
      expect.stringContaining('b.wav'),
    ]);

    await expect(
      auditTarget('/empty', {}, { ...deps, readdir: async () => ['readme.md'] })
    ).rejects.toThrow(/No .wav files/);

    expect(await main(['--help'], { log: deps.log })).toBe(0);
    expect(await main([], { log: deps.log })).toBe(2);

    const singleLog = vi.fn();
    const code = await main(
      ['clean.wav', '--json', '--tail-threshold=30', '--min-coverage=0.8', '--min-rms=-60'],
      {
        readFile: async () => cleanWav,
        stat: async () => ({ isDirectory: () => false }),
        log: singleLog,
      }
    );
    expect(code).toBe(0);
    expect(JSON.parse(singleLog.mock.calls[0][0]).ok).toBe(true);

    const failCode = await main(['cut.wav'], {
      readFile: async () => makeCutoffWav(),
      stat: async () => ({ isDirectory: () => false }),
      log: vi.fn(),
    });
    expect(failCode).toBe(1);
  });

  test('should audit real WAV files on disk using default fs helpers', async () => {
    const fs = await import('node:fs/promises');
    const os = await import('node:os');
    const path = await import('node:path');
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'jtts-audit-'));
    try {
      const cleanPath = path.join(dir, 'ok.wav');
      const cleanPath2 = path.join(dir, 'ok2.wav');
      await fs.writeFile(cleanPath, makeCleanWav());
      await fs.writeFile(cleanPath2, makeCleanWav());
      const log = vi.fn();
      const code = await main([dir], { log });
      expect(code).toBe(0);
      expect(log.mock.calls[0][0]).toContain('[PASS] ok.wav');

      const jsonLog = vi.fn();
      const jsonCode = await main([dir, '--json'], { log: jsonLog });
      expect(jsonCode).toBe(0);
      expect(JSON.parse(jsonLog.mock.calls[0][0])).toHaveLength(2);
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });
});
