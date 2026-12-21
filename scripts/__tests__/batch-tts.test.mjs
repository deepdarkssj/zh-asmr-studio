import path from 'node:path';
import { describe, expect, test, vi } from 'vitest';
import {
  buildCliTtsArgs,
  buildContinuationWav,
  buildHttpPayload,
  main,
  runBatch,
  synthesizeAttempt,
  validateScriptManifest,
} from '../batch-tts.mjs';
import { encodeWav, parseWav } from '../lib/wav.mjs';

function makeWav(sec = 1, sampleRate = 16000) {
  const n = Math.round(sec * sampleRate);
  const s = new Float32Array(n);
  for (let i = 0; i < Math.round(n * 0.7); i++) {
    s[i] = 0.25 * Math.sin((2 * Math.PI * 300 * i) / sampleRate);
  }
  return encodeWav(s, sampleRate);
}

describe('batch-tts helpers', () => {
  test('should validate script manifests and reject duplicate or unsafe ids', () => {
    expect(() => validateScriptManifest(null)).toThrow(/JSON object/);
    expect(() => validateScriptManifest({ lines: [] })).toThrow(/non-empty/);
    expect(() => validateScriptManifest({ lines: [{ text: 'a' }] })).toThrow(/"id"/);
    expect(() => validateScriptManifest({ lines: [{ id: '../evil', text: 'a' }] })).toThrow(
      /path-unsafe/
    );
    expect(() =>
      validateScriptManifest({
        lines: [
          { id: 'a', text: '1' },
          { id: 'a', text: '2' },
        ],
      })
    ).toThrow(/Duplicate/);
    expect(() => validateScriptManifest({ lines: [{ id: 'a', text: '   ' }] })).toThrow(/"text"/);
  });

  test('should build trimmed continuation WAV, HTTP payloads, and CLI args', () => {
    const longWav = makeWav(20, 16000);
    const trimmed = buildContinuationWav(longWav, 5);
    expect(parseWav(trimmed).durationSec).toBeCloseTo(5, 2);

    const payload = buildHttpPayload(
      {
        id: 'l1',
        model: 'irodori-tts-v5',
        voice: 'echan',
        text: 'おはよう',
        instructions: 'gentle',
        cfg_scale_tag: 8.1,
      },
      42,
      { wavBuffer: trimmed, text: '前のセリフ' }
    );
    expect(payload).toMatchObject({
      input: 'おはよう',
      voice: 'echan',
      model: 'irodori-tts-v5',
      seed: 42,
      instructions: 'gentle',
      cfg_scale_tag: 8.1,
      original_text: '前のセリフ',
    });
    expect(typeof payload.original_audio).toBe('string');

    const cliArgs = buildCliTtsArgs(
      {
        id: 'l1',
        model: 'irodori-tts-v5',
        voice: 'echan',
        voice_file: 'echan.voice.gguf',
        text: 'おはよう',
        cfg_scale_tag: 8.1,
        instructions: 'soft',
      },
      42,
      'out.wav',
      '/proj',
      'cont.wav',
      '前'
    );
    expect(cliArgs).toContain('--add-voice');
    expect(cliArgs).toContain('--cfg-scale-tag');
    expect(cliArgs).toContain('--original-audio');
    expect(cliArgs[cliArgs.length - 1]).toBe('おはよう');

    const noVoiceFileArgs = buildCliTtsArgs(
      { id: 'l2', model: 'irodori-tts-v5', voice: 'none', text: 'テスト' },
      7,
      'out.wav',
      '/proj'
    );
    expect(noVoiceFileArgs).toContain('--voice');
    expect(() => buildCliTtsArgs({ id: 'l3', text: 'hi' }, 1, 'o.wav', '/proj')).toThrow(/model/);
  });

  test('should synthesize via HTTP and CLI and handle HTTP errors', async () => {
    const wav = makeWav(1);
    const written = new Map();
    const writeFile = async (p, buf) => written.set(p, buf);

    const fetchOk = vi.fn().mockResolvedValue({
      ok: true,
      arrayBuffer: async () => wav.buffer.slice(wav.byteOffset, wav.byteOffset + wav.byteLength),
    });
    await synthesizeAttempt(
      { id: 'a', text: 'こんにちは' },
      1,
      'a.wav',
      { server: 'http://127.0.0.1:8199/', baseDir: '/proj' },
      { fetch: fetchOk, writeFile }
    );
    expect(fetchOk).toHaveBeenCalledWith(
      'http://127.0.0.1:8199/v1/audio/speech',
      expect.objectContaining({ method: 'POST' })
    );
    expect(written.get('a.wav')).toBeInstanceOf(Buffer);

    const fetchFail = vi
      .fn()
      .mockResolvedValue({ ok: false, status: 500, text: async () => 'err' });
    await expect(
      synthesizeAttempt(
        { id: 'a', text: 'こんにちは' },
        1,
        'a.wav',
        { server: 'http://127.0.0.1:8199', baseDir: '/proj' },
        { fetch: fetchFail, writeFile }
      )
    ).rejects.toThrow(/HTTP 500/);

    // CLI mode with continuation temp file cleanup
    const execFile = vi.fn().mockResolvedValue({ stdout: '', stderr: '' });
    const unlink = vi.fn().mockResolvedValue(undefined);
    await synthesizeAttempt(
      { id: 'b', model: 'irodori-tts-v5', text: '続き' },
      2,
      'b.wav',
      { baseDir: '/proj', continuation: { wavBuffer: wav, text: '前' } },
      { execFile, writeFile, unlink }
    );
    expect(execFile).toHaveBeenCalledWith('speech', expect.arrayContaining(['--original-audio']));
    expect(unlink).toHaveBeenCalledWith('b.wav.cont.wav');
  });

  test('should retry failed takes, support continuation, --no-audit, and CLI main', async () => {
    const wav = makeWav(1);
    const manifestJson = JSON.stringify({
      defaults: { model: 'irodori-tts-v5', voice: 'echan', max_retries: 2 },
      lines: [
        { id: '01_intro', text: 'おかえり。', seed: 10 },
        { id: '02_cont', text: 'ゆっくり休んでね。', continue_from: '01_intro', nonverbal: true },
      ],
    });
    const store = new Map();
    const deps = {
      readFile: async (p, enc) => {
        if (enc === 'utf8') return manifestJson;
        return store.get(p) ?? wav;
      },
      writeFile: async (p, data) => {
        store.set(p, data);
      },
      copyFile: async (src, dst) => {
        store.set(dst, store.get(src) ?? wav);
      },
      mkdir: vi.fn().mockResolvedValue(undefined),
      execFile: vi.fn().mockResolvedValue({ stdout: '', stderr: '' }),
      unlink: vi.fn().mockResolvedValue(undefined),
      auditTake: vi
        .fn()
        .mockResolvedValueOnce({ ok: false, issues: ['cut-off'] }) // 01_intro attempt 1 fails
        .mockResolvedValueOnce({ ok: true, issues: [] }) // 01_intro attempt 2 passes
        .mockResolvedValueOnce({ ok: true, issues: [] }), // 02_cont attempt 1 passes
    };

    const summary = await runBatch('/proj/script.json', { outDir: '/proj/out' }, deps);
    expect(summary.passed).toBe(2);
    expect(summary.lines[0].seed).toBe(11);
    expect(summary.lines[0].attempts).toBe(2);
    expect(summary.lines[1].ok).toBe(true);
    expect(store.has(path.join(path.resolve('/proj/out'), 'summary.json'))).toBe(true);

    // Invalid continue_from reference fails clearly
    const badManifest = JSON.stringify({
      lines: [{ id: 'a', text: 'hi', continue_from: 'missing' }],
    });
    await expect(
      runBatch(
        '/proj/bad.json',
        { outDir: '/proj/out' },
        { ...deps, readFile: async () => badManifest }
      )
    ).rejects.toThrow(/continue_from="missing"/);

    // --no-audit & CLI main paths
    const log = vi.fn();
    expect(await main(['--help'], { log })).toBe(0);
    expect(await main([], { log })).toBe(2);
    expect(
      await main(['/proj/script.json', '--out-dir', '/proj/out', '--no-audit', '--json'], {
        ...deps,
        log,
      })
    ).toBe(0);

    // All retries fail -> exit code 1
    const failAudit = vi.fn().mockResolvedValue({ ok: false, issues: ['still failing'] });
    expect(
      await main(['/proj/script.json', '--out-dir', '/proj/out', '--max-retries=1'], {
        ...deps,
        auditTake: failAudit,
        log,
      })
    ).toBe(1);
  });

  test('should run end-to-end on real temp directory with mocked HTTP fetch', async () => {
    const fs = await import('node:fs/promises');
    const os = await import('node:os');
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'jtts-batch-'));
    try {
      const wav = makeWav(1, 48000);
      const manifestPath = path.join(dir, 'script.json');
      await fs.writeFile(
        manifestPath,
        JSON.stringify({
          lines: [
            { id: '01_hi', text: 'おはよう。', seed: 1 },
            { id: '02_next', text: 'おやすみ。', continue_from: '01_hi' },
          ],
        }),
        'utf8'
      );
      const outDir = path.join(dir, 'out');
      const fetchMock = vi.fn().mockImplementation(async () => ({
        ok: true,
        arrayBuffer: async () => wav.buffer.slice(wav.byteOffset, wav.byteOffset + wav.byteLength),
      }));
      const log = vi.fn();
      const code = await main(
        [manifestPath, '--out-dir', outDir, '--server', 'http://127.0.0.1:8199'],
        { fetch: fetchMock, log }
      );
      expect(code).toBe(0);
      const summary = JSON.parse(await fs.readFile(path.join(outDir, 'summary.json'), 'utf8'));
      expect(summary.passed).toBe(2);
      expect(parseWav(await fs.readFile(path.join(outDir, '01_hi.wav'))).sampleRate).toBe(48000);
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });
});
