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
  test('creates the quick-start output directory before running speech voice', async () => {
    const mkdir = vi.fn();
    await makeVoice(
      { model: 'irodori-tts-v5', inputs: ['ref.wav'], out: 'voices/demo.voice.gguf' },
      {
        readFile: async () => makeWavSec(8),
        mkdir,
        execFile: async () => expect(mkdir).toHaveBeenCalledWith('voices', { recursive: true }),
      }
    );
  });

  test('should parse ffmpeg silencedetect output and reject silent-only spans', () => {
    const stderr = [
      '[silencedetect @ 0x1] silence_start: 11.8',
      '[silencedetect @ 0x1] silence_end: 12.2 | silence_duration: 0.4',
      '[silencedetect @ 0x1] silence_start: 24.0',
      '[silencedetect @ 0x1] silence_end: 25.0 | silence_duration: 1.0',
      '[silencedetect @ 0x1] silence_end: 28.0',
      '[silencedetect @ 0x1] silence_start: 38.0',
    ].join('\n');
    const silences = parseSilences(stderr);
    expect(silences).toHaveLength(4);
    expect(silences[3].end).toBe(Infinity);

    const spans = suggestCleanSpans(silences.slice(0, 2), 40, { minSec: 10, maxSec: 15 });
    expect(spans).toEqual([
      { start: 0, end: 12, duration: 12, voicedSec: 11.8 },
      { start: 12, end: 24.5, duration: 12.5, voicedSec: 11.8 },
    ]);

    // Entirely silent 24-second recording must yield 0 spans; single 30s stretch > maxSec yields 0
    const allSilent = [{ start: 0, end: 24, duration: 24 }];
    expect(suggestCleanSpans(allSilent, 24, { minSec: 10, maxSec: 15 })).toEqual([]);
    expect(suggestCleanSpans([], 30, { minSec: 10, maxSec: 15 })).toEqual([]);
    expect(suggestCleanSpans([], 0)).toEqual([]);
    expect(() => suggestCleanSpans([], 20, { minSec: 20, maxSec: 10 })).toThrow(RangeError);
  });

  test('should build speech voice arguments and enforce Drama transcript & LUFS rules', () => {
    const dramaModel = './models/Drama 3 日本語/Drama-3-Japanese-Q4_K.gguf';
    const args = buildVoiceArgs({
      model: dramaModel,
      out: 'echan.voice.gguf',
      inputs: ['a.wav', 'b.wav'],
      transcripts: ['こんにちは。', 'おやすみ。'],
      speakers: [0, 1],
      device: 'cpu',
    });
    expect(args).toContain(dramaModel);
    expect(args).toContain('--transcript');
    expect(args).toContain('--speaker');

    // Drama requires transcripts
    expect(() => buildVoiceArgs({ model: dramaModel, out: 'o.gguf', inputs: ['a.wav'] })).toThrow(
      /require exact --transcript/
    );

    // Invalid LUFS / speaker / conflicting flags
    expect(() =>
      buildVoiceArgs({ model: 'irodori-tts-v5', out: 'o.gguf', inputs: ['a.wav'], lufs: 5 })
    ).toThrow(RangeError);
    expect(() =>
      buildVoiceArgs({
        model: 'irodori-tts-v5',
        out: 'o.gguf',
        inputs: ['a.wav'],
        speakers: ['-1'],
      })
    ).toThrow(RangeError);
    expect(() =>
      buildVoiceArgs({
        model: 'irodori-tts-v5',
        out: 'o.gguf',
        inputs: ['a.wav'],
        lufs: -16,
        keepLoudness: true,
      })
    ).toThrow(/Cannot combine/);
    expect(() => buildVoiceArgs({ out: 'x.gguf', inputs: ['a.wav'] })).toThrow(/--model/);
    expect(() => buildVoiceArgs({ model: 'm', inputs: ['a.wav'] })).toThrow(/--out/);
    expect(() => buildVoiceArgs({ model: 'm', out: 'x.gguf', inputs: [] })).toThrow(/at least one/);
    expect(() =>
      buildVoiceArgs({
        model: dramaModel,
        out: 'x.gguf',
        inputs: ['a.wav', 'b.wav'],
        transcripts: ['only one'],
      })
    ).toThrow(/Expected 2 --transcript/);
  });

  test('should validate Haas-ja-v1.5 and Drama 3 reference durations', async () => {
    const ok = await validateReferenceDurations(['prev.voice.gguf', 'ok.wav'], 'haas-ja-v1.5', {
      readFile: async () => makeWavSec(5),
    });
    expect(ok).toHaveLength(1);

    await expect(
      validateReferenceDurations(['short.wav'], 'haas-ja-v1.5', {
        readFile: async () => makeWavSec(0.2),
      })
    ).rejects.toThrow(/0.5 and 60 s/);

    await expect(
      validateReferenceDurations(['long.wav'], './Drama-3-Japanese-Q4_K.gguf', {
        readFile: async () => makeWavSec(35),
      })
    ).rejects.toThrow(/1 and 30 s/);
  });

  test('should reject conflicting --auto-transcript + --transcript and run CLI flows cleanly', async () => {
    await expect(
      makeVoice({
        model: './Drama-3-Japanese-Q4_K.gguf',
        out: 'o.gguf',
        inputs: ['r.wav'],
        autoTranscript: true,
        transcripts: ['manual'],
      })
    ).rejects.toThrow(/Cannot combine/);

    const execFile = vi
      .fn()
      .mockResolvedValueOnce({ stdout: 'おはよう、おじさん。\n', stderr: '' })
      .mockResolvedValueOnce({ stdout: '', stderr: '' });
    const res = await makeVoice(
      {
        model: './Drama-3-Japanese-Q4_K.gguf',
        out: 'out.voice.gguf',
        inputs: ['ref.wav'],
        autoTranscript: true,
        device: 'cpu',
      },
      { readFile: async () => makeWavSec(12), execFile }
    );
    expect(res.transcripts).toEqual(['おはよう、おじさん。']);

    await expect(
      makeVoice(
        {
          model: './Drama-3-Japanese-Q4_K.gguf',
          out: 'o.gguf',
          inputs: ['r.wav'],
          autoTranscript: true,
        },
        {
          readFile: async () => makeWavSec(10),
          execFile: vi.fn().mockResolvedValue({ stdout: '   ', stderr: '' }),
        }
      )
    ).rejects.toThrow(/empty transcript/);

    const ffExec = vi.fn().mockResolvedValue({
      stdout: '',
      stderr: 'silence_start: 11.8\nsilence_end: 12.2 | silence_duration: 0.4\n',
    });
    const spanRes = await detectSpans(
      'long.wav',
      {},
      { readFile: async () => makeWavSec(25), execFile: ffExec }
    );
    expect(spanRes.spans[0].end).toBe(12);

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
      await main(
        ['--model', 'irodori-tts-v5', '--out', 'v.gguf', '--keep-loudness', '--json', 'ref.wav'],
        {
          readFile: async () => makeWavSec(8),
          execFile: vi.fn().mockResolvedValue({ stdout: '', stderr: '' }),
          log,
        }
      )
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
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });

  test('rejects qwen3-tts voice files and uses qwen3-asr-0.6b for Chinese auto-transcript', async () => {
    expect(() =>
      buildVoiceArgs({ model: 'qwen3-tts-1.7b', out: 'v.gguf', inputs: ['a.wav'] })
    ).toThrow(/qwen3-tts/i);

    const execFile = vi
      .fn()
      .mockResolvedValueOnce({ stdout: '欢迎回来\n', stderr: '' })
      .mockResolvedValueOnce({ stdout: '', stderr: '' });
    const res = await makeVoice(
      {
        model: 'drama-3',
        out: '/tmp/zh_voice.gguf',
        inputs: ['zh.wav'],
        autoTranscript: true,
        lang: 'zh',
      },
      {
        readFile: async () => makeWavSec(12),
        mkdir: vi.fn().mockResolvedValue(),
        execFile,
      }
    );
    expect(execFile).toHaveBeenNthCalledWith(1, 'speech', [
      'asr',
      'qwen3-asr-0.6b',
      '--language',
      'zh',
      'zh.wav',
    ]);
    expect(res.transcripts).toEqual(['欢迎回来']);

    // Default Japanese auto-transcript and explicit --asr-lang override via CLI
    const execCli = vi
      .fn()
      .mockResolvedValueOnce({ stdout: 'おはよう\n', stderr: '' })
      .mockResolvedValueOnce({ stdout: '', stderr: '' });
    const log = vi.fn();
    expect(
      await main(
        [
          '--model',
          'drama-3',
          '--lang',
          'ja',
          '--auto-transcript',
          '--out',
          '/tmp/ja_voice.gguf',
          'ja.wav',
        ],
        {
          readFile: async () => makeWavSec(10),
          mkdir: vi.fn().mockResolvedValue(),
          execFile: execCli,
          log,
        }
      )
    ).toBe(0);
    expect(execCli).toHaveBeenNthCalledWith(1, 'speech', ['asr', 'haas-ja-v1.5', 'ja.wav']);
  });
});
