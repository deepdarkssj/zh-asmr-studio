import { describe, expect, test, vi } from 'vitest';
import { encodeWav } from '../lib/wav.mjs';
import {
  buildVoiceArgs,
  detectSpans,
  main,
  makeVoice,
  parseSilences,
  suggestCleanSpans,
  validateReferenceDurations,
} from '../make-voice.mjs';

function makeWavSec(sec, sampleRate = 16000) {
  return encodeWav(new Float32Array(Math.round(sec * sampleRate)), sampleRate);
}

describe('make-voice helpers', () => {
  test('should parse ffmpeg silencedetect output and suggest 10-15s spans', () => {
    const stderr = [
      '[silencedetect @ 0x1] silence_start: 11.8',
      '[silencedetect @ 0x1] silence_end: 12.2 | silence_duration: 0.4',
      '[silencedetect @ 0x1] silence_start: 24.0',
      '[silencedetect @ 0x1] silence_end: 25.0 | silence_duration: 1.0',
      '[silencedetect @ 0x1] silence_end: 30.0',
    ].join('\n');
    const silences = parseSilences(stderr);
    expect(silences).toHaveLength(3);
    expect(silences[0]).toEqual({ start: 11.8, end: 12.2, duration: 0.4 });

    const spans = suggestCleanSpans(silences.slice(0, 2), 40, { minSec: 10, maxSec: 15 });
    expect(spans).toEqual([
      { start: 0, end: 12, duration: 12 },
      { start: 12, end: 24.5, duration: 12.5 },
    ]);
    expect(suggestCleanSpans([], 0)).toEqual([]);
    // Single stretch longer than maxSec yields no span
    expect(suggestCleanSpans([], 30, { minSec: 10, maxSec: 15 })).toEqual([]);
  });

  test('should build speech voice arguments and validate constraints', () => {
    const args = buildVoiceArgs({
      model: 'drama-3-ja',
      out: 'echan.voice.gguf',
      inputs: ['a.wav', 'b.wav'],
      transcripts: ['こんにちは。', 'おやすみ。'],
      speakers: [0, 1],
      device: 'cpu',
    });
    expect(args).toEqual([
      'voice',
      'drama-3-ja',
      'a.wav',
      'b.wav',
      'echan.voice.gguf',
      '--transcript',
      'こんにちは。',
      '--transcript',
      'おやすみ。',
      '--speaker',
      '0',
      '--speaker',
      '1',
      '--device',
      'cpu',
    ]);

    expect(
      buildVoiceArgs({
        model: 'irodori-tts-v5',
        out: 'out.gguf',
        inputs: ['a.wav'],
        lufs: -16,
      })
    ).toContain('--lufs');
    expect(
      buildVoiceArgs({
        model: 'irodori-tts-v5',
        out: 'out.gguf',
        inputs: ['a.wav'],
        keepLoudness: true,
      })
    ).toContain('--keep-loudness');

    expect(() => buildVoiceArgs({ out: 'x.gguf', inputs: ['a.wav'] })).toThrow(/--model/);
    expect(() => buildVoiceArgs({ model: 'm', inputs: ['a.wav'] })).toThrow(/--out/);
    expect(() => buildVoiceArgs({ model: 'm', out: 'x.gguf', inputs: [] })).toThrow(/at least one/);
    expect(() =>
      buildVoiceArgs({
        model: 'm',
        out: 'x.gguf',
        inputs: ['a.wav'],
        lufs: -16,
        keepLoudness: true,
      })
    ).toThrow(/Cannot combine/);
    expect(() =>
      buildVoiceArgs({
        model: 'drama-3-ja',
        out: 'x.gguf',
        inputs: ['a.wav', 'b.wav'],
        transcripts: ['only one'],
      })
    ).toThrow(/Expected 2 --transcript/);
  });

  test('should validate Haas-ja-v1.5 reference bounds and skip non-WAV inputs', async () => {
    const ok = await validateReferenceDurations(['prev.voice.gguf', 'ok.wav'], 'haas-ja-v1.5', {
      readFile: async () => makeWavSec(5),
    });
    expect(ok).toHaveLength(1);
    expect(ok[0].durationSec).toBe(5);

    await expect(
      validateReferenceDurations(['short.wav'], 'haas-ja-v1.5', {
        readFile: async () => makeWavSec(0.2),
      })
    ).rejects.toThrow(/0.5 and 60 s/);
  });

  test('should run auto-transcript, detectSpans, makeVoice, and CLI main', async () => {
    const execFile = vi
      .fn()
      .mockResolvedValueOnce({ stdout: 'おはよう、おじさん。\n', stderr: '' })
      .mockResolvedValueOnce({ stdout: '', stderr: '' });
    const res = await makeVoice(
      {
        model: 'drama-3-ja',
        out: 'out.voice.gguf',
        inputs: ['ref.wav'],
        autoTranscript: true,
        device: 'cpu',
      },
      { readFile: async () => makeWavSec(12), execFile }
    );
    expect(res.transcripts).toEqual(['おはよう、おじさん。']);
    expect(execFile).toHaveBeenNthCalledWith(2, 'speech', [
      'voice',
      'drama-3-ja',
      'ref.wav',
      'out.voice.gguf',
      '--transcript',
      'おはよう、おじさん。',
      '--device',
      'cpu',
    ]);

    // Empty ASR transcript fails cleanly
    await expect(
      makeVoice(
        { model: 'drama-3-ja', out: 'o.gguf', inputs: ['r.wav'], autoTranscript: true },
        {
          readFile: async () => makeWavSec(10),
          execFile: vi.fn().mockResolvedValue({ stdout: '   ', stderr: '' }),
        }
      )
    ).rejects.toThrow(/empty transcript/);

    // detectSpans + CLI main paths
    const ffExec = vi.fn().mockResolvedValue({
      stdout: '',
      stderr: 'silence_start: 11.8\nsilence_end: 12.2 | silence_duration: 0.4\n',
    });
    const spanRes = await detectSpans(
      'long.wav',
      {},
      { readFile: async () => makeWavSec(25), execFile: ffExec }
    );
    expect(spanRes.spans[0]).toEqual({ start: 0, end: 12, duration: 12 });

    const log = vi.fn();
    expect(await main(['--help'], { log })).toBe(0);
    expect(await main([], { log })).toBe(2);
    expect(
      await main(['--detect-spans', 'long.wav', '--min-sec', '10', '--max-sec', '15', '--json'], {
        readFile: async () => makeWavSec(25),
        execFile: ffExec,
        log,
      })
    ).toBe(0);
    expect(
      await main(['--detect-spans', 'long.wav'], {
        readFile: async () => makeWavSec(25),
        execFile: ffExec,
        log,
      })
    ).toBe(0);
    expect(
      await main(['--model', 'irodori-tts-v5', '--out', 'v.gguf', '--lufs', '-16', 'ref.wav'], {
        readFile: async () => makeWavSec(8),
        execFile: vi.fn().mockResolvedValue({ stdout: '', stderr: '' }),
        log,
      })
    ).toBe(0);
    expect(
      await main(['--model', 'irodori-tts-v5', '--out', 'v.gguf', '--json', 'ref.wav'], {
        readFile: async () => makeWavSec(8),
        execFile: vi.fn().mockResolvedValue({ stdout: '', stderr: '' }),
        log,
      })
    ).toBe(0);
  });

  test('should read real WAV reference files on disk using default fs helper', async () => {
    const fs = await import('node:fs/promises');
    const os = await import('node:os');
    const path = await import('node:path');
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'jtts-voice-'));
    try {
      const refPath = path.join(dir, 'ref.wav');
      await fs.writeFile(refPath, makeWavSec(3));
      const execFile = vi.fn().mockResolvedValue({ stdout: '', stderr: '' });
      const res = await makeVoice(
        { model: 'haas-ja-v1.5', out: path.join(dir, 'v.gguf'), inputs: [refPath] },
        { execFile }
      );
      expect(res.references[0].durationSec).toBe(3);
      expect(execFile).toHaveBeenCalledTimes(1);
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });
});
