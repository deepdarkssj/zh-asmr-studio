import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, test, vi } from 'vitest';
import {
  buildCliTtsArgs,
  buildContinuation,
  buildHttpPayload,
  main,
  runBatch,
  synthesizeAttempt,
  validateRetryConfig,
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

test('never promotes exhausted incomplete takes with --no-audit or continues from them', async () => {
  const manifest = {
    defaults: { model: 'irodori-tts-v5', max_retries: 2 },
    lines: [
      { id: 'intro', text: 'こんにちは' },
      { id: 'next', text: 'またね', continue_from: 'intro' },
    ],
  };
  const copyFile = vi.fn();
  const execFile = vi.fn().mockResolvedValue({ exitCode: 3 });
  const summary = await runBatch(
    'script.json',
    { outDir: 'out', audit: false },
    {
      readFile: async (file) => (file === 'script.json' ? JSON.stringify(manifest) : makeWav()),
      writeFile: vi.fn(),
      mkdir: vi.fn(),
      copyFile,
      execFile,
    }
  );
  expect(copyFile).not.toHaveBeenCalled();
  expect(execFile).toHaveBeenCalledTimes(2);
  expect(summary.passed).toBe(0);
  expect(summary.lines[0]).toMatchObject({
    file: null,
    attempts: 2,
    issues: ['incomplete stop: model_limit'],
  });
  expect(summary.lines[1]).toMatchObject({ file: null, attempts: 0 });
});

describe('batch-tts validation and builders', () => {
  test('should reject case collisions, Windows reserved names, control chars, and invalid retry config', () => {
    expect(() => validateScriptManifest(null)).toThrow(/JSON object/);
    expect(() => validateScriptManifest({ lines: [] })).toThrow(/non-empty/);
    expect(() => validateScriptManifest({ lines: [{ text: 'a' }] })).toThrow(/"id"/);
    expect(() => validateScriptManifest({ lines: [{ id: '../evil', text: 'a' }] })).toThrow(
      /portable filename/
    );
    expect(() => validateScriptManifest({ lines: [{ id: 'CON', text: 'a' }] })).toThrow(
      /portable filename/
    );
    expect(() => validateScriptManifest({ lines: [{ id: 'a\u0007', text: 'a' }] })).toThrow(
      /portable filename/
    );
    expect(() =>
      validateScriptManifest({
        lines: [
          { id: 'Take', text: '1' },
          { id: 'take', text: '2' },
        ],
      })
    ).toThrow(/case-insensitive collision/);
    expect(() => validateScriptManifest({ lines: [{ id: 'a', text: '   ' }] })).toThrow(/"text"/);

    expect(() => validateRetryConfig('bad', 1, 'x')).toThrow(RangeError);
    expect(() => validateRetryConfig(Infinity, 1, 'x')).toThrow(RangeError);
    expect(() => validateRetryConfig(2, Number.MAX_SAFE_INTEGER, 'x')).toThrow(RangeError);
  });

  test('should enforce continuation audio/transcript alignment and forward codec_decoder', () => {
    const shortWav = makeWav(5, 16000);
    const aligned = buildContinuation(shortWav, '短いセリフ', { maxSec: 12 });
    expect(aligned.text).toBe('短いセリフ');

    // Longer than maxSec WITHOUT continuationText must fail instead of silently misaligning!
    const longWav = makeWav(15, 16000);
    expect(() => buildContinuation(longWav, '長い全体のセリフ', { maxSec: 12 })).toThrow(
      /continuation_text/
    );

    // Explicit continuationText trims cleanly
    const trimmed = buildContinuation(longWav, '長い全体のセリフ', {
      maxSec: 5,
      continuationText: '末尾5秒のセリフ',
    });
    expect(parseWav(trimmed.wavBuffer).durationSec).toBeCloseTo(5, 2);
    expect(trimmed.text).toBe('末尾5秒のセリフ');

    const payload = buildHttpPayload(
      {
        id: 'l1',
        model: 'irodori-tts-v5-pdd4',
        voice: 'echan',
        text: 'おはよう',
        codec_decoder: 'w768-48k',
        cfg_scale_tag: 8.1,
      },
      42,
      trimmed
    );
    expect(payload.codec_decoder).toBe('w768-48k');
    expect(payload.original_text).toBe('末尾5秒のセリフ');

    const cliArgs = buildCliTtsArgs(
      {
        id: 'l1',
        model: 'irodori-tts-v5-pdd4',
        voice: 'echan',
        voice_file: 'echan.voice.gguf',
        codec_decoder: 'w768-48k',
        text: 'おはよう',
        cfg_scale_tag: 8.1,
      },
      42,
      'out.wav',
      '/proj',
      'cont.wav',
      '前'
    );
    expect(cliArgs).toContain('--codec-decoder');
    expect(cliArgs).toContain('--original-audio');
    const voiceOnlyArgs = buildCliTtsArgs(
      { id: 'l2', model: 'irodori-tts-v5', voice: 'none', text: 'テスト' },
      7,
      'out.wav',
      '/proj'
    );
    expect(voiceOnlyArgs).toContain('--voice');
    expect(() => buildCliTtsArgs({ id: 'l3', text: 'hi' }, 1, 'o.wav', '/proj')).toThrow(/model/);
  });
});

describe('batch-tts synthesis, retry safety, and HTTP limits', () => {
  test.each(['--timeout-ms=5000', '--no-audit', '--json=true'])(
    'does not consume %s as a byte limit',
    async (next) => {
      await expect(main(['demo.json', '--out-dir', 'out', '--max-bytes', next])).rejects.toThrow(
        /--max-bytes requires a value/
      );
    }
  );

  test('rejects a partial output even on the last HTTP attempt without QA', async () => {
    const copyFile = vi.fn();
    const log = vi.fn();
    const exit = await main(
      [
        'demo.json',
        '--out-dir',
        'out',
        '--server',
        'http://localhost',
        '--no-audit',
        '--max-retries=1',
        '--json',
      ],
      {
        readFile: async () => '{"lines":[{"id":"hello","text":"おはよう"}]}',
        mkdir: vi.fn(),
        writeFile: vi.fn(),
        copyFile,
        log,
        fetch: async () => new Response(makeWav(), { headers: { 'X-Speech-Stop': 'model_limit' } }),
      }
    );
    expect(exit).toBe(1);
    expect(copyFile).not.toHaveBeenCalled();
    expect(JSON.parse(log.mock.calls[0][0]).lines[0]).toMatchObject({
      ok: false,
      file: null,
      attempts: 1,
    });
  });

  test.each([
    ['--max-bytes', '64MiB'],
    ['--max-bytes', 'Infinity'],
    ['--max-bytes', '0'],
    ['--timeout-ms', '-1'],
    ['--timeout-ms', '2147483648'],
    ['--timeout-ms', '0.5'],
  ])('rejects invalid HTTP limit %s %s before fetching', async (flag, value) => {
    const fetch = vi.fn();
    const mkdir = vi.fn();
    await expect(
      main(['demo.json', '--out-dir', 'out', '--server', 'http://localhost', flag, value], {
        readFile: async () => '{"lines":[{"id":"demo","text":"こんにちは"}]}',
        mkdir,
        fetch,
      })
    ).rejects.toThrow(flag);
    expect(fetch).not.toHaveBeenCalled();
    expect(mkdir).not.toHaveBeenCalled();
  });

  test('rejects later continuation limits before synthesizing the first line', async () => {
    const mkdir = vi.fn();
    const fetch = vi.fn();
    await expect(
      runBatch(
        'demo.json',
        { outDir: 'out', server: 'http://localhost' },
        {
          mkdir,
          fetch,
          readFile: async () =>
            JSON.stringify({
              lines: [
                { id: 'one', text: 'こんばんは' },
                { id: 'two', text: 'おやすみ', continue_from: 'one', continuation_max_sec: 0 },
              ],
            }),
        }
      )
    ).rejects.toThrow(/continuation_max_sec/);
    expect(mkdir).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
  });

  test.each([NaN, Infinity, 0, -1])('rejects invalid continuation limit %s', (maxSec) => {
    expect(() => buildContinuation(makeWav(), 'こんにちは', { maxSec })).toThrow(
      /continuation_max_sec/
    );
  });

  test('should enforce HTTP response size cap, validate WAV, inspect X-Speech-Stop, and handle CLI exit 3', async () => {
    const wav = makeWav(1);
    const written = new Map();
    const writeFile = async (p, buf) => written.set(p, buf);

    // Streamed HTTP response under limit succeeds; over limit fails cleanly
    const okStream = new ReadableStream({
      start(controller) {
        controller.enqueue(new Uint8Array(wav.subarray(0, 200)));
        controller.enqueue(new Uint8Array(wav.subarray(200)));
        controller.close();
      },
    });
    const streamOk = await synthesizeAttempt(
      { id: 'a', text: 'hi' },
      1,
      'a.wav',
      { server: 'http://127.0.0.1:8199', baseDir: '/proj' },
      { fetch: vi.fn().mockResolvedValue({ ok: true, body: okStream }), writeFile }
    );
    expect(streamOk.stop).toBe('complete');

    // Streamed HTTP response exceeding maxBytes fails cleanly
    const bigStream = new ReadableStream({
      start(controller) {
        controller.enqueue(new Uint8Array(2048));
        controller.close();
      },
    });
    await expect(
      synthesizeAttempt(
        { id: 'a', text: 'hi' },
        1,
        'a.wav',
        { server: 'http://127.0.0.1:8199', maxBytes: 1024, baseDir: '/proj' },
        { fetch: vi.fn().mockResolvedValue({ ok: true, body: bigStream }), writeFile }
      )
    ).rejects.toThrow(/byte limit/);

    // Non-streamed arrayBuffer over maxBytes and res.text() error fallback
    await expect(
      synthesizeAttempt(
        { id: 'a', text: 'hi' },
        1,
        'a.wav',
        { server: 'http://127.0.0.1:8199', maxBytes: 100, baseDir: '/proj' },
        {
          fetch: vi.fn().mockResolvedValue({
            ok: true,
            arrayBuffer: async () =>
              wav.buffer.slice(wav.byteOffset, wav.byteOffset + wav.byteLength),
          }),
          writeFile,
        }
      )
    ).rejects.toThrow(/byte limit/);

    await expect(
      synthesizeAttempt(
        { id: 'a', text: 'hi' },
        1,
        'a.wav',
        { server: 'http://127.0.0.1:8199', baseDir: '/proj' },
        {
          fetch: vi.fn().mockResolvedValue({ ok: false, status: 502, text: async () => 'bad gw' }),
          writeFile,
        }
      )
    ).rejects.toThrow(/HTTP 502/);

    // HTTP error body (streamed) fails cleanly
    const errStream = new ReadableStream({
      start(controller) {
        controller.enqueue(Buffer.from('bad request'));
        controller.close();
      },
    });
    await expect(
      synthesizeAttempt(
        { id: 'a', text: 'hi' },
        1,
        'a.wav',
        { server: 'http://127.0.0.1:8199', baseDir: '/proj' },
        { fetch: vi.fn().mockResolvedValue({ ok: false, status: 400, body: errStream }), writeFile }
      )
    ).rejects.toThrow(/HTTP 400/);

    // HTTP error body (streamed, oversized -> truncated message)
    const hugeErrStream = new ReadableStream({
      start(controller) {
        controller.enqueue(new Uint8Array(8192));
        controller.close();
      },
    });
    await expect(
      synthesizeAttempt(
        { id: 'a', text: 'hi' },
        1,
        'a.wav',
        { server: 'http://127.0.0.1:8199', baseDir: '/proj' },
        {
          fetch: vi.fn().mockResolvedValue({ ok: false, status: 500, body: hugeErrStream }),
          writeFile,
        }
      )
    ).rejects.toThrow(/truncated/);

    // HTTP X-Speech-Stop: model_limit reported back
    const resLimit = await synthesizeAttempt(
      { id: 'a', text: 'hi' },
      1,
      'a.wav',
      { server: 'http://127.0.0.1:8199', baseDir: '/proj' },
      {
        fetch: vi.fn().mockResolvedValue({
          ok: true,
          headers: { get: () => 'model_limit' },
          arrayBuffer: async () =>
            wav.buffer.slice(wav.byteOffset, wav.byteOffset + wav.byteLength),
        }),
        writeFile,
      }
    );
    expect(resLimit.stop).toBe('model_limit');

    // CLI exit code 3 -> model_limit + private mkdtemp cleanup
    const execCli = vi.fn().mockResolvedValue({ stdout: '', stderr: '', exitCode: 3 });
    const rm = vi.fn().mockResolvedValue(undefined);
    const mkdtemp = vi.fn().mockResolvedValue('/tmp/jtts-cont-xyz');
    const cliRes = await synthesizeAttempt(
      { id: 'b', model: 'irodori-tts-v5', text: '続き' },
      2,
      'b.wav',
      { baseDir: '/proj', continuation: { wavBuffer: wav, text: '前' } },
      { execFile: execCli, writeFile, mkdtemp, rm }
    );
    expect(cliRes.stop).toBe('model_limit');
    expect(rm).toHaveBeenCalledWith('/tmp/jtts-cont-xyz', { recursive: true, force: true });

    // CLI normal exit 0 without continuation
    const execCliOk = vi.fn().mockResolvedValue({ stdout: '', stderr: '', exitCode: 0 });
    const cliOk = await synthesizeAttempt(
      { id: 'c', model: 'irodori-tts-v5', text: 'テスト' },
      3,
      'c.wav',
      { baseDir: '/proj' },
      { execFile: execCliOk, writeFile }
    );
    expect(cliOk.stop).toBe('complete');
  });

  test('should preserve existing approved files on failed retries, skip dependent continuations, and honor nonverbal ASR', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'jtts-batch-fail-'));
    try {
      const outDir = path.join(dir, 'out');
      await fs.mkdir(outDir, { recursive: true });
      const approved = makeWav(2, 16000);
      const approvedPath = path.join(outDir, '01_a.wav');
      await fs.writeFile(approvedPath, approved);

      const manifestPath = path.join(dir, 'script.json');
      await fs.writeFile(
        manifestPath,
        JSON.stringify({
          defaults: { max_retries: 2 },
          lines: [
            { id: '01_a', text: 'おかえり。', seed: 10 },
            { id: '02_dep', text: '続き。', continue_from: '01_a' },
            { id: '03_sfx', text: 'んっ', nonverbal: true },
          ],
        }),
        'utf8'
      );

      const badWav = encodeWav(new Float32Array(16000).fill(0.3), 16000); // cut-off tail
      const goodWav = makeWav(1, 16000);
      const fetchMock = vi.fn().mockImplementation(async (_url, req) => {
        const body = JSON.parse(req.body);
        const buf = body.input === 'んっ' ? goodWav : badWav;
        return {
          ok: true,
          headers: { get: () => 'complete' },
          arrayBuffer: async () =>
            buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength),
        };
      });
      // Nonverbal line MUST invoke Haas ASR even when manifest omitted `asr`!
      const execAsr = vi.fn().mockResolvedValue({ stdout: '\n', stderr: '' });

      const log = vi.fn();
      const code = await main(
        [manifestPath, '--out-dir', outDir, '--server', 'http://127.0.0.1:8199', '--json'],
        { fetch: fetchMock, execFile: execAsr, log }
      );
      expect(code).toBe(1);
      const summary = JSON.parse(log.mock.calls[0][0]);
      // 01_a failed -> final file left untouched with original 2-second approved WAV!
      expect(summary.lines[0].ok).toBe(false);
      expect(summary.lines[0].file).toBeNull();
      expect(parseWav(await fs.readFile(approvedPath)).durationSec).toBeCloseTo(2, 2);
      // 02_dep skipped because 01_a failed!
      expect(summary.lines[1].ok).toBe(false);
      expect(summary.lines[1].issues[0]).toMatch(/skipped: continuation source "01_a"/);
      // 03_sfx passed AND invoked haas-ja-v1.5 automatically!
      expect(summary.lines[2].ok).toBe(true);
      expect(execAsr).toHaveBeenCalledWith('speech', ['asr', 'haas-ja-v1.5', expect.any(String)]);
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });

  test('should retry incomplete stop signals and support --no-audit and Drama default tailCheck=false', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'jtts-batch-retry-'));
    try {
      const manifestPath = path.join(dir, 'script.json');
      await fs.writeFile(
        manifestPath,
        JSON.stringify({
          defaults: { model: './Drama-3-Japanese-Q4_K.gguf', asr: 'off', max_retries: 2 },
          lines: [{ id: '01_drama', text: 'おはよう。', seed: 1 }],
        }),
        'utf8'
      );
      const cutoffWav = encodeWav(new Float32Array(16000).fill(0.3), 16000);
      const fetchMock = vi
        .fn()
        .mockResolvedValueOnce({
          ok: true,
          headers: { get: () => 'model_limit' },
          arrayBuffer: async () =>
            cutoffWav.buffer.slice(
              cutoffWav.byteOffset,
              cutoffWav.byteOffset + cutoffWav.byteLength
            ),
        })
        .mockResolvedValueOnce({
          ok: true,
          headers: { get: () => 'complete' },
          arrayBuffer: async () =>
            cutoffWav.buffer.slice(
              cutoffWav.byteOffset,
              cutoffWav.byteOffset + cutoffWav.byteLength
            ),
        });

      const outDir = path.join(dir, 'out');
      const summary = await runBatch(
        manifestPath,
        { outDir, server: 'http://127.0.0.1:8199' },
        { fetch: fetchMock }
      );
      // Retried after model_limit, and passed on Drama despite loud tail (tailCheck defaults false for Drama)
      expect(summary.passed).toBe(1);
      expect(summary.lines[0].seed).toBe(2);
      expect(summary.lines[0].attempts).toBe(2);

      // Help, missing args, and unknown continue_from error
      const log = vi.fn();
      expect(await main(['--help'], { log })).toBe(0);
      expect(await main([], { log })).toBe(2);

      const missingContPath = path.join(dir, 'missing_cont.json');
      await fs.writeFile(
        missingContPath,
        JSON.stringify({ lines: [{ id: 'a', text: 'hi', continue_from: 'nope' }] }),
        'utf8'
      );
      await expect(
        runBatch(missingContPath, {
          outDir: path.join(dir, 'out_err'),
          server: 'http://127.0.0.1:8199',
        })
      ).rejects.toThrow(/continue_from="nope"/);

      // --no-audit path with timeout/max-bytes flags and retry on model_limit
      const fetchNoAudit = vi
        .fn()
        .mockResolvedValueOnce({
          ok: true,
          headers: { get: () => 'model_limit' },
          arrayBuffer: async () =>
            cutoffWav.buffer.slice(
              cutoffWav.byteOffset,
              cutoffWav.byteOffset + cutoffWav.byteLength
            ),
        })
        .mockResolvedValueOnce({
          ok: true,
          headers: { get: () => 'complete' },
          arrayBuffer: async () =>
            cutoffWav.buffer.slice(
              cutoffWav.byteOffset,
              cutoffWav.byteOffset + cutoffWav.byteLength
            ),
        });
      expect(
        await main(
          [
            manifestPath,
            '--out-dir',
            path.join(dir, 'out2'),
            '--server',
            'http://127.0.0.1:8199',
            '--timeout-ms=5000',
            '--max-bytes=1048576',
            '--max-retries=2',
            '--no-audit',
          ],
          { fetch: fetchNoAudit, log }
        )
      ).toBe(0);
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });

  test('routes hybrid Drama-3 + ElevenLabs manifests, filters disallowed opts, and handles continue_from guard', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'jtts-hybrid-'));
    try {
      const { buildCliTtsArgs, buildHttpPayload } = await import('../batch-tts.mjs');
      const dramaPayload = buildHttpPayload(
        {
          id: 'd1',
          engine: 'drama3',
          model: 'drama-3',
          text: '你好',
          instructions: 'should strip',
          cfg_scale_tag: 8,
          experts_on_cpu: true,
          extra_body: { custom_flag: 1 },
        },
        7
      );
      expect(dramaPayload.instructions).toBeUndefined();
      expect(dramaPayload.cfg_scale_tag).toBeUndefined();
      expect(dramaPayload.experts_on_cpu).toBe(true);
      expect(dramaPayload.custom_flag).toBe(1);

      const dramaArgs = buildCliTtsArgs(
        {
          id: 'd1',
          engine: 'drama3',
          model: 'drama-3',
          text: '你好',
          instructions: 'should strip',
          experts_on_cpu: true,
        },
        7,
        'out.wav',
        dir
      );
      expect(dramaArgs).not.toContain('--instructions');
      expect(dramaArgs).toContain('--experts-on-cpu');

      const goodWav = encodeWav(new Float32Array(22050).fill(0.1), 44100);
      const manifestPath = path.join(dir, 'hybrid.json');
      await fs.writeFile(
        manifestPath,
        JSON.stringify({
          defaults: { model: 'drama-3', asr: 'off' },
          lines: [
            { id: '01_d', engine: 'drama3', text: '欢迎回来', seed: 1 },
            { id: '02_el', engine: 'elevenlabs', voice_id: 'v1', text: '晚安', seed: 2 },
          ],
        }),
        'utf8'
      );

      const progressEvents = [];
      const synthEl = vi.fn().mockResolvedValue({
        wavBuffer: goodWav,
        format: 'pcm_44100',
        characterCost: 6,
      });
      const fetchMock = vi.fn().mockResolvedValue({
        ok: true,
        headers: { get: () => 'complete' },
        arrayBuffer: async () =>
          goodWav.buffer.slice(goodWav.byteOffset, goodWav.byteOffset + goodWav.byteLength),
      });
      const summary = await runBatch(
        manifestPath,
        {
          outDir: path.join(dir, 'out'),
          dramaServer: 'http://127.0.0.1:8201',
          onProgress: (ev) => progressEvents.push(ev),
        },
        { fetch: fetchMock, synthesizeElevenLabs: synthEl }
      );
      expect(summary.passed).toBe(2);
      expect(summary.lines[1].characterCost).toBe(6);
      expect(summary.lines[1].format).toBe('pcm_44100');
      expect(progressEvents).toHaveLength(2);

      const badCont = path.join(dir, 'bad_cont.json');
      await fs.writeFile(
        badCont,
        JSON.stringify({
          lines: [
            { id: '01_d', engine: 'drama3', model: 'drama-3', text: 'a', continue_from: 'prev' },
          ],
        }),
        'utf8'
      );
      await expect(runBatch(badCont, { outDir: path.join(dir, 'out_bad') })).rejects.toThrow(
        /only supported on Irodori/
      );
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });

  test('retries HTTP /v1/audio/speech on 404 served-model hint', async () => {
    const goodWav = makeWav(0.6, 16000);
    const writeFile = vi.fn();
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce({
        ok: false,
        status: 404,
        text: async () =>
          JSON.stringify({
            error: {
              message:
                'The model "irodori-tts-v5" is not served here; this server serves "Irodori-TTS-1.3B-v5". Name it in "model" or leave "model" out.',
            },
          }),
      })
      .mockResolvedValueOnce({
        ok: true,
        headers: { get: () => 'complete' },
        arrayBuffer: async () =>
          goodWav.buffer.slice(goodWav.byteOffset, goodWav.byteOffset + goodWav.byteLength),
      });
    const res = await synthesizeAttempt(
      { id: '01_i', engine: 'irodori', model: 'irodori-tts-v5', text: 'ちゅっ' },
      42,
      'out.wav',
      { irodoriServer: 'http://127.0.0.1:8202', baseDir: '.' },
      { fetch: fetchMock, writeFile }
    );
    expect(res.stop).toBe('complete');
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(JSON.parse(fetchMock.mock.calls[0][1].body).model).toBe('irodori-tts-v5');
    expect(JSON.parse(fetchMock.mock.calls[1][1].body).model).toBe('Irodori-TTS-1.3B-v5');
    expect(writeFile).toHaveBeenCalledTimes(1);

    const fetchOmit = vi
      .fn()
      .mockResolvedValueOnce({
        ok: false,
        status: 404,
        text: async () => 'Unknown model. You may leave "model" out.',
      })
      .mockResolvedValueOnce({
        ok: true,
        headers: { get: () => 'complete' },
        arrayBuffer: async () =>
          goodWav.buffer.slice(goodWav.byteOffset, goodWav.byteOffset + goodWav.byteLength),
      });
    await synthesizeAttempt(
      { id: '02_i', engine: 'irodori', model: 'irodori-tts-v5', text: 'ちゅっ' },
      43,
      'out2.wav',
      { irodoriServer: 'http://127.0.0.1:8202', baseDir: '.' },
      { fetch: fetchOmit, writeFile }
    );
    expect(fetchOmit).toHaveBeenCalledTimes(2);
    expect('model' in JSON.parse(fetchOmit.mock.calls[1][1].body)).toBe(false);

    const fetchRetryFail = vi
      .fn()
      .mockResolvedValueOnce({
        ok: false,
        status: 404,
        text: async () => 'this server serves "Irodori-TTS-1.3B-v5"',
      })
      .mockResolvedValueOnce({
        ok: false,
        status: 500,
        text: async () => 'boom',
      });
    await expect(
      synthesizeAttempt(
        { id: '03_i', engine: 'irodori', model: 'irodori-tts-v5', text: 'ちゅっ' },
        44,
        'out3.wav',
        { irodoriServer: 'http://127.0.0.1:8202', baseDir: '.' },
        { fetch: fetchRetryFail, writeFile }
      )
    ).rejects.toThrow(/HTTP 500/);

    const fetchBareError = vi.fn().mockResolvedValueOnce({ ok: false, status: 503 });
    await expect(
      synthesizeAttempt(
        { id: '04_i', engine: 'irodori', model: 'irodori-tts-v5', text: 'ちゅっ' },
        45,
        'out4.wav',
        { irodoriServer: 'http://127.0.0.1:8202', baseDir: '.' },
        { fetch: fetchBareError, writeFile }
      )
    ).rejects.toThrow(/HTTP 503/);
  });

  test('omits speaker-ref options when voice is none and voice_caption options when voice is set on irodori', () => {
    const noRefLine = {
      id: 'sfx_no_ref',
      engine: 'irodori',
      model: 'irodori-tts-v5',
      voice: 'none',
      text: '<soft>んっ……</soft>',
      cfg_scale_tag: 8.1,
      cfg_scale_speaker: 3.1,
      speaker_kv_scale: 1.5,
      voice_caption: '若い女性の声',
      cfg_scale_voice_caption: 3.0,
    };
    const noRefHttp = buildHttpPayload(noRefLine, 1);
    expect(noRefHttp.cfg_scale_tag).toBe(8.1);
    expect(noRefHttp.voice_caption).toBe('若い女性の声');
    expect(noRefHttp.cfg_scale_voice_caption).toBe(3.0);
    expect('cfg_scale_speaker' in noRefHttp).toBe(false);
    expect('speaker_kv_scale' in noRefHttp).toBe(false);

    const noRefCli = buildCliTtsArgs({ ...noRefLine, voice: undefined }, 1, 'out.wav', '.');
    expect(noRefCli).toContain('--cfg-scale-tag');
    expect(noRefCli).toContain('--voice-caption');
    expect(noRefCli).not.toContain('--cfg-scale-speaker');
    expect(noRefCli).not.toContain('--speaker-kv-scale');

    const withRefLine = { ...noRefLine, voice: 'echan' };
    const withRefHttp = buildHttpPayload(withRefLine, 2);
    expect(withRefHttp.cfg_scale_speaker).toBe(3.1);
    expect(withRefHttp.speaker_kv_scale).toBe(1.5);
    expect('voice_caption' in withRefHttp).toBe(false);
    expect('cfg_scale_voice_caption' in withRefHttp).toBe(false);

    const withFileCli = buildCliTtsArgs(
      { ...noRefLine, voice: 'none', voice_file: 'a.voice.gguf' },
      2,
      'out.wav',
      '.'
    );
    expect(withFileCli).toContain('--cfg-scale-speaker');
    expect(withFileCli).not.toContain('--voice-caption');
  });
});
