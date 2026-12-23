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

function makeCleanWav(sampleRate = 16000, durationSec = 1.0) {
  const n = Math.round(sampleRate * durationSec);
  const samples = new Float32Array(n);
  for (let i = 0; i < Math.round(n * 0.75); i++) {
    samples[i] = 0.25 * Math.sin((2 * Math.PI * 440 * i) / sampleRate);
  }
  return encodeWav(samples, sampleRate);
}

function makeCutoffWav(sampleRate = 16000) {
  const samples = new Float32Array(sampleRate);
  for (let i = 0; i < samples.length; i++) {
    samples[i] = 0.3 * Math.sin((2 * Math.PI * 440 * i) / sampleRate);
  }
  return encodeWav(samples, sampleRate);
}

describe('normalizeJa and order-sensitive checkTranscript', () => {
  test('should strip tags, punctuation, and fold katakana to hiragana', () => {
    expect(normalizeJa('<whisper>[soft] テスト、おはよう〜！</whisper>')).toBe('てすとおはよう');
    expect(normalizeJa('<|speaker:0|>こんにちは。')).toBe('こんにちは');
    expect(normalizeJa('')).toBe('');
  });

  test('should use order-sensitive code-point LCS coverage (handles surrogate pairs & reversals)', () => {
    // Reversed phrase must not score 100%
    const reversed = checkTranscript('あいうえお', 'おえういあ', { minCoverage: 0.7 });
    expect(reversed.passed).toBe(false);
    expect(reversed.coverage).toBeCloseTo(0.2, 2);

    // Supplementary-plane kanji (surrogate pair) must score 100%, not 50%
    const surrogate = checkTranscript('𠮷野家', '𠮷野家', { minCoverage: 0.9 });
    expect(surrogate.passed).toBe(true);
    expect(surrogate.coverage).toBe(1);

    // Non-verbal screening
    expect(checkTranscript('', '  ', { nonverbal: true }).passed).toBe(true);
    const leaked = checkTranscript('', 'れろれろ', { nonverbal: true });
    expect(leaked.passed).toBe(false);
    expect(leaked.issue).toMatch(/non-verbal leak/);

    // Transcribe-only mode
    expect(checkTranscript('', 'おはよう').mode).toBe('transcribe');
  });
});

describe('auditTake and auditTarget', () => {
  test('should flag short (<0.3s), silent, cut-off, stereo-clipped, and implausibly fast takes', async () => {
    const cleanWav = makeCleanWav();
    expect((await auditTake('clean.wav', {}, { readFile: async () => cleanWav })).ok).toBe(true);

    // 0.2s take is now rejected (< 0.3s default), and silent take rejected
    const shortRes = await auditTake(
      'short.wav',
      {},
      { readFile: async () => makeCleanWav(16000, 0.2) }
    );
    expect(shortRes.ok).toBe(false);
    expect(shortRes.issues.join(' ')).toMatch(/too short/);

    const silentRes = await auditTake(
      'silent.wav',
      {},
      { readFile: async () => encodeWav(new Float32Array(8000), 16000) }
    );
    expect(silentRes.ok).toBe(false);
    expect(silentRes.issues.join(' ')).toMatch(/near silent/);

    // CLI main returns 1 when take fails
    expect(
      await main(['cut.wav'], {
        readFile: async () => makeCutoffWav(),
        stat: async () => ({ isDirectory: () => false }),
        log: vi.fn(),
      })
    ).toBe(1);

    // Cut-off vs Drama (--no-tail-check)
    const cutoffWav = makeCutoffWav();
    expect((await auditTake('cut.wav', {}, { readFile: async () => cutoffWav })).ok).toBe(false);
    expect(
      (await auditTake('cut.wav', { tailCheck: false }, { readFile: async () => cutoffWav })).ok
    ).toBe(true);

    // Implausibly fast speech (> 18 chars/s)
    const fastRes = await auditTake(
      'fast.wav',
      { asr: 'off', expected: 'あいうえおかきくけこさしすせそたちつてとなにぬねの' },
      { readFile: async () => makeCleanWav(16000, 0.5) }
    );
    expect(fastRes.ok).toBe(false);
    expect(fastRes.issues.join(' ')).toMatch(/implausibly fast/);

    // Stereo WAV clipped on left channel only (downmix is 0.5, must still flag clipping!)
    const fmt = Buffer.alloc(16);
    fmt.writeUInt16LE(1, 0);
    fmt.writeUInt16LE(2, 2);
    fmt.writeUInt32LE(16000, 4);
    fmt.writeUInt32LE(16000 * 4, 8);
    fmt.writeUInt16LE(4, 12);
    fmt.writeUInt16LE(16, 14);
    const frames = 16000;
    const data = Buffer.alloc(frames * 4);
    for (let i = 0; i < 8000; i++) data.writeInt16LE(i === 100 ? 32767 : 8000, i * 4);
    const body = Buffer.concat([
      Buffer.from('WAVEfmt ', 'ascii'),
      Buffer.from([16, 0, 0, 0]),
      fmt,
      Buffer.from('data', 'ascii'),
      Buffer.alloc(4),
      data,
    ]);
    body.writeUInt32LE(data.length, 32);
    const hdr = Buffer.alloc(8);
    hdr.write('RIFF', 0);
    hdr.writeUInt32LE(body.length, 4);
    const stereoClip = await auditTake(
      'st.wav',
      {},
      { readFile: async () => Buffer.concat([hdr, body]) }
    );
    expect(stereoClip.ok).toBe(false);
    expect(stereoClip.issues.join(' ')).toMatch(/clipping/);

    // Invalid threshold throws RangeError
    await expect(
      auditTake('x.wav', { minRmsDb: Number.NaN }, { readFile: async () => cleanWav })
    ).rejects.toThrow(RangeError);
  });

  test('should run ASR checks and skip ASR when --asr off is explicit', async () => {
    const cleanWav = makeCleanWav();
    const execFile = vi.fn().mockResolvedValue({ stdout: 'れろれろ\n', stderr: '' });
    const res = await auditTake(
      'sfx.wav',
      { nonverbal: true, speech: 'speech' },
      { readFile: async () => cleanWav, execFile }
    );
    expect(execFile).toHaveBeenCalledWith('speech', ['asr', 'haas-ja-v1.5', 'sfx.wav']);
    expect(res.ok).toBe(false);

    const execFile2 = vi.fn().mockResolvedValue({ stdout: 'おはよう\n', stderr: '' });
    const res2 = await auditTake(
      'hi.wav',
      { asr: 'qwen3-asr-0.6b', expected: 'おはよう' },
      { readFile: async () => cleanWav, execFile: execFile2 }
    );
    expect(res2.ok).toBe(true);
    expect(formatAuditReport([res, res2])).toContain('Summary: 1/2 passed');

    // Expected-text ASR failure recorded in issues
    const execFail = vi.fn().mockResolvedValue({ stdout: '\n', stderr: '' });
    const resFail = await auditTake(
      'hi.wav',
      { asr: 'haas-ja-v1.5', expected: 'こんにちは、おやすみなさい。' },
      { readFile: async () => cleanWav, execFile: execFail }
    );
    expect(resFail.ok).toBe(false);
    expect(resFail.issues.join(' ')).toMatch(/ASR coverage/);

    const execOff = vi.fn();
    const resOff = await auditTake(
      'hi.wav',
      { asr: 'off', expected: 'おはよう' },
      { readFile: async () => cleanWav, execFile: execOff }
    );
    expect(resOff.ok).toBe(true);
    expect(execOff).not.toHaveBeenCalled();
  });

  test('should audit real WAV directories and CLI main options cleanly', async () => {
    const fs = await import('node:fs/promises');
    const os = await import('node:os');
    const path = await import('node:path');
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'jtts-audit-'));
    try {
      await fs.writeFile(path.join(dir, 'a.wav'), makeCleanWav());
      await fs.writeFile(path.join(dir, 'b.wav'), makeCleanWav());
      const log = vi.fn();
      expect(await main(['--help'], { log })).toBe(0);
      expect(await main([], { log })).toBe(2);
      expect(await main([dir], { log })).toBe(0);
      const jsonLog = vi.fn();
      expect(
        await main(
          [
            dir,
            '--json',
            '--tail-threshold=30',
            '--min-coverage=0.8',
            '--min-duration=0.2',
            '--max-cps=20',
            '--min-rms=-60',
          ],
          { log: jsonLog }
        )
      ).toBe(0);
      expect(JSON.parse(jsonLog.mock.calls[0][0])).toHaveLength(2);

      // Single-file --json returns object (not array)
      const singleJson = vi.fn();
      expect(await main([path.join(dir, 'a.wav'), '--json'], { log: singleJson })).toBe(0);
      expect(JSON.parse(singleJson.mock.calls[0][0]).ok).toBe(true);

      const emptyDir = await fs.mkdtemp(path.join(os.tmpdir(), 'jtts-empty-'));
      try {
        await expect(auditTarget(emptyDir)).rejects.toThrow(/No .wav files/);
      } finally {
        await fs.rm(emptyDir, { recursive: true, force: true });
      }
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });

  test('supports Chinese normalization, allowFillers, and HTTP /v1/audio/transcriptions', async () => {
    const cleanWav = makeCleanWav();
    const resZh = await auditTake(
      'zh.wav',
      {
        lang: 'zh',
        expected: '歡迎回來，3、2、1！',
        asrPrompt: '晚安',
        tailCheck: false,
      },
      {
        readFile: async () => cleanWav,
        execFile: vi.fn().mockResolvedValue({ stdout: '欢迎回来，三二一\n' }),
      }
    );
    expect(resZh.ok).toBe(true);
    expect(resZh.asr.model).toBe('qwen3-asr-0.6b');

    const fillerOk = await auditTake(
      'sfx.wav',
      { lang: 'zh', nonverbal: true, allowFillers: ['嗯', '呼'], tailCheck: false },
      {
        readFile: async () => cleanWav,
        execFile: vi.fn().mockResolvedValue({ stdout: '嗯…呼' }),
      }
    );
    expect(fillerOk.ok).toBe(true);

    // HTTP ASR server: plain text, JSON, malformed brace JSON, and HTTP error
    const { runAsr } = await import('../audit-take.mjs');
    const depsText = {
      readFile: async () => cleanWav,
      fetch: vi.fn().mockResolvedValue({ ok: true, text: async () => '  欢迎回来  ' }),
    };
    expect(
      await runAsr(
        'a.wav',
        {
          asrServer: 'http://127.0.0.1:8203/',
          asrModel: 'qwen3-asr-0.6b',
          asrLang: 'zh',
          asrPrompt: '耳语',
        },
        depsText
      )
    ).toBe('欢迎回来');

    expect(
      await runAsr(
        'a.wav',
        { asrServer: 'http://127.0.0.1:8203', asrModel: 'qwen3-asr-0.6b' },
        {
          readFile: async () => cleanWav,
          fetch: vi.fn().mockResolvedValue({ ok: true, text: async () => '{"text":"晚安"}' }),
        }
      )
    ).toBe('晚安');

    expect(
      await runAsr(
        'a.wav',
        { asrServer: 'http://127.0.0.1:8203', asrModel: 'qwen3-asr-0.6b' },
        {
          readFile: async () => cleanWav,
          fetch: vi.fn().mockResolvedValue({ ok: true, text: async () => '{raw text' }),
        }
      )
    ).toBe('{raw text');

    await expect(
      runAsr(
        'a.wav',
        { asrServer: 'http://127.0.0.1:8203', asrModel: 'qwen3-asr-0.6b' },
        {
          readFile: async () => cleanWav,
          fetch: vi.fn().mockResolvedValue({ ok: false, status: 502, text: async () => 'bad gw' }),
        }
      )
    ).rejects.toThrow(/ASR HTTP 502/);

    const fillerLeak = await auditTake(
      'sfx2.wav',
      { lang: 'zh', nonverbal: true, allowFillers: ['嗯'], tailCheck: false },
      {
        readFile: async () => cleanWav,
        execFile: vi.fn().mockResolvedValue({ stdout: '嗯你好' }),
      }
    );
    expect(fillerLeak.ok).toBe(false);
    await expect(
      runAsr(
        'a.wav',
        { asrServer: 'http://127.0.0.1:8203', asrModel: 'qwen3-asr-0.6b' },
        {
          readFile: async () => cleanWav,
          fetch: vi.fn().mockResolvedValue({ ok: false, status: 503 }),
        }
      )
    ).rejects.toThrow(/ASR HTTP 503/);

    const explicit = await auditTake(
      'zh2.wav',
      {
        lang: 'zh',
        asr: 'qwen3-asr-1.7b',
        asrLang: 'yue',
        expected: '你好呀朋友',
        maxCharsPerSec: 12,
        tailCheck: false,
      },
      {
        readFile: async () => cleanWav,
        execFile: vi.fn().mockResolvedValue({ stdout: '你好呀朋友' }),
      }
    );
    expect(explicit.ok).toBe(true);
    const clipLong = await auditTake(
      'fast_zh.wav',
      { lang: 'zh', expected: '一二三四五六七八九十十一十二', tailCheck: false },
      {
        readFile: async () => makeCleanWav(16000, 0.5),
        execFile: vi.fn().mockResolvedValue({ stdout: '一二三四五六七八九十十一十二' }),
      }
    );
    expect(clipLong.ok).toBe(false);
  });

  test('retries HTTP /v1/audio/transcriptions on 404 served-model hint or omits model', async () => {
    const cleanWav = makeCleanWav();
    const { runAsr } = await import('../audit-take.mjs');

    const fetchWithHint = vi
      .fn()
      .mockResolvedValueOnce({
        ok: false,
        status: 404,
        text: async () =>
          JSON.stringify({
            error: {
              message:
                'The model "qwen3-asr-0.6b" is not served here; this server serves "Qwen3-ASR-0.6B". Name it in "model" or leave "model" out.',
            },
          }),
      })
      .mockResolvedValueOnce({
        ok: true,
        text: async () => '欢迎回来',
      });
    const text1 = await runAsr(
      'a.wav',
      {
        asrServer: 'http://127.0.0.1:8203',
        asrModel: 'qwen3-asr-0.6b',
        asrLang: 'zh',
      },
      { readFile: async () => cleanWav, fetch: fetchWithHint }
    );
    expect(text1).toBe('欢迎回来');
    expect(fetchWithHint).toHaveBeenCalledTimes(2);
    expect(fetchWithHint.mock.calls[0][1].body.get('model')).toBe('qwen3-asr-0.6b');
    expect(fetchWithHint.mock.calls[1][1].body.get('model')).toBe('Qwen3-ASR-0.6B');

    const fetchOmit = vi
      .fn()
      .mockResolvedValueOnce({
        ok: false,
        status: 404,
        text: async () => 'Model not found. You may leave "model" out.',
      })
      .mockResolvedValueOnce({
        ok: true,
        text: async () => '晚安',
      });
    const text2 = await runAsr(
      'a.wav',
      { asrServer: 'http://127.0.0.1:8203', asrModel: 'qwen3-asr-0.6b' },
      { readFile: async () => cleanWav, fetch: fetchOmit }
    );
    expect(text2).toBe('晚安');
    expect(fetchOmit).toHaveBeenCalledTimes(2);
    expect(fetchOmit.mock.calls[1][1].body.has('model')).toBe(false);

    const fetchRetryFail = vi
      .fn()
      .mockResolvedValueOnce({
        ok: false,
        status: 404,
        text: async () => 'this server serves "Qwen3-ASR-0.6B"',
      })
      .mockResolvedValueOnce({
        ok: false,
        status: 500,
        text: async () => 'server boom',
      });
    await expect(
      runAsr(
        'a.wav',
        { asrServer: 'http://127.0.0.1:8203', asrModel: 'qwen3-asr-0.6b' },
        { readFile: async () => cleanWav, fetch: fetchRetryFail }
      )
    ).rejects.toThrow(/ASR HTTP 500/);

    const fetchPlain404 = vi.fn().mockResolvedValueOnce({
      ok: false,
      status: 404,
      text: async () => 'route not found',
    });
    await expect(
      runAsr(
        'a.wav',
        { asrServer: 'http://127.0.0.1:8203', asrModel: 'qwen3-asr-0.6b' },
        { readFile: async () => cleanWav, fetch: fetchPlain404 }
      )
    ).rejects.toThrow(/ASR HTTP 404/);
    expect(fetchPlain404).toHaveBeenCalledTimes(1);
  });
});
