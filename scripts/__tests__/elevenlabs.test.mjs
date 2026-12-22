import { describe, expect, test, vi } from 'vitest';
import {
  buildElevenLabsPayload,
  decodeMp3ToWav,
  getElevenLabsSubscription,
  listElevenLabsVoices,
  maskApiKey,
  resolveElevenLabsApiKey,
  synthesizeElevenLabs,
} from '../lib/elevenlabs.mjs';
import { encodeWav, parseWav } from '../lib/wav.mjs';

function makeStreamResponse(buf, { ok = true, status = 200, headers = {} } = {}) {
  return {
    ok,
    status,
    headers: { get: (k) => headers[k.toLowerCase()] ?? null },
    body: new ReadableStream({
      start(controller) {
        controller.enqueue(new Uint8Array(buf));
        controller.close();
      },
    }),
  };
}

describe('elevenlabs client', () => {
  test('resolves and masks api keys safely', () => {
    expect(resolveElevenLabsApiKey({ apiKey: ' sk_abc ' }, {})).toBe('sk_abc');
    expect(resolveElevenLabsApiKey({}, { ELEVENLABS_API_KEY: 'sk_env_123456' })).toBe(
      'sk_env_123456'
    );
    expect(resolveElevenLabsApiKey({}, {})).toBe('');
    expect(maskApiKey('')).toBe('');
    expect(maskApiKey('short')).toBe('****');
    expect(maskApiKey('sk_1234567890abcdef')).toBe('sk_1...cdef');
  });

  test('builds payloads for v3 and v4 (dropping unsupported v4 settings)', () => {
    const v3 = buildElevenLabsPayload({
      text: '[whispers] 晚安',
      language: 'zh-CN',
      seed: 7,
      stability: 0.4,
      similarity_boost: 0.8,
      style: 0.2,
      use_speaker_boost: true,
      speed: 0.9,
    });
    expect(v3.model_id).toBe('eleven_v3');
    expect(v3.language_code).toBe('zh');
    expect(v3.seed).toBe(7);
    expect(v3.voice_settings).toEqual({
      stability: 0.4,
      similarity_boost: 0.8,
      style: 0.2,
      use_speaker_boost: true,
      speed: 0.9,
    });

    const v4 = buildElevenLabsPayload({
      text: '你好',
      model: 'eleven_v4',
      voice_settings: { stability: 0.5, similarity_boost: 0.7, style: 0.9, speed: 1.2 },
    });
    expect(v4.model_id).toBe('eleven_v4');
    expect(v4.voice_settings).toEqual({ stability: 0.5, similarity_boost: 0.7 });
  });

  test('synthesizes PCM, falls back on 403 tier limits, and handles MP3 decode', async () => {
    const pcmBytes = Buffer.alloc(44100 * 2);
    const fetchOk = vi
      .fn()
      .mockResolvedValueOnce(
        makeStreamResponse(pcmBytes, { headers: { 'character-cost': '12', 'request-id': 'req_1' } })
      );
    const res1 = await synthesizeElevenLabs(
      { id: '01', voice_id: 'voice123', text: '你好' },
      { apiKey: 'sk_test_123456' },
      { fetch: fetchOk }
    );
    expect(res1.format).toBe('pcm_44100');
    expect(res1.characterCost).toBe(12);
    expect(res1.requestId).toBe('req_1');
    expect(parseWav(res1.wavBuffer).sampleRate).toBe(44100);

    // 403 -> 403 -> 200 mp3 fallback
    const dummyWav = encodeWav(new Float32Array(4410), 44100);
    const fetchFallback = vi
      .fn()
      .mockResolvedValueOnce(makeStreamResponse(Buffer.from('no pro'), { ok: false, status: 403 }))
      .mockResolvedValueOnce(makeStreamResponse(Buffer.from('no 24k'), { ok: false, status: 403 }))
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        headers: { get: () => null },
        arrayBuffer: async () => Buffer.from('mp3data'),
      });
    const decodeMp3ToWav = vi.fn().mockResolvedValue(dummyWav);
    const res2 = await synthesizeElevenLabs(
      { id: '02', voice: 'v_abc', text: '晚安' },
      { apiKey: 'sk_test_123456', outputFormat: 'auto' },
      { fetch: fetchFallback, decodeMp3ToWav }
    );
    expect(res2.format).toBe('mp3_44100_128');
    expect(res2.characterCost).toBeNull();
    expect(decodeMp3ToWav).toHaveBeenCalledTimes(1);

    // Errors: missing key, missing voice, non-403 HTTP error, unsupported format, maxBytes
    await expect(
      synthesizeElevenLabs({ text: 'hi', voice_id: 'v' }, { apiKey: '' }, { env: {} })
    ).rejects.toThrow(/API key/);
    await expect(
      synthesizeElevenLabs({ text: 'hi', voice_id: 'none' }, { apiKey: 'k' })
    ).rejects.toThrow(/voice_id/);
    await expect(
      synthesizeElevenLabs(
        { text: 'hi', voice_id: 'v' },
        { apiKey: 'k', outputFormat: 'ulaw_8000' },
        {
          fetch: vi.fn().mockResolvedValue({
            ok: true,
            status: 200,
            headers: { get: () => null },
            arrayBuffer: async () => Buffer.from('x'),
          }),
        }
      )
    ).rejects.toThrow(/Unsupported/);
    await expect(
      synthesizeElevenLabs(
        { text: 'hi', voice_id: 'v' },
        { apiKey: 'k', outputFormat: 'pcm_44100' },
        {
          fetch: vi.fn().mockResolvedValue({
            ok: false,
            status: 500,
            headers: { get: () => null },
            text: async () => 'server boom',
          }),
        }
      )
    ).rejects.toThrow(/HTTP 500/);
    await expect(
      synthesizeElevenLabs(
        { text: 'hi', voice_id: 'v' },
        { apiKey: 'k', maxBytes: 4 },
        { fetch: vi.fn().mockResolvedValue(makeStreamResponse(Buffer.alloc(16))) }
      )
    ).rejects.toThrow(/byte limit/);
    await expect(
      synthesizeElevenLabs(
        { text: 'hi', voice_id: 'v' },
        { apiKey: 'k', maxBytes: 4 },
        {
          fetch: vi.fn().mockResolvedValue({
            ok: true,
            status: 200,
            headers: { get: () => null },
            arrayBuffer: async () => Buffer.alloc(16),
          }),
        }
      )
    ).rejects.toThrow(/byte limit/);
  });

  test('decodeMp3ToWav runs ffmpeg in temp dir and wraps failures cleanly', async () => {
    const outWav = encodeWav(new Float32Array(100), 44100);
    const execOk = vi.fn().mockResolvedValue({ stdout: '', stderr: '' });
    const wav = await decodeMp3ToWav(
      Buffer.from('mp3'),
      { ffmpeg: 'ffmpeg' },
      {
        mkdtemp: async () => '/tmp/el-test',
        writeFile: vi.fn().mockResolvedValue(),
        readFile: vi.fn().mockResolvedValue(outWav),
        rm: vi.fn().mockResolvedValue(),
        execFile: execOk,
      }
    );
    expect(wav).toEqual(outWav);
    expect(execOk).toHaveBeenCalled();

    await expect(
      decodeMp3ToWav(
        Buffer.from('mp3'),
        {},
        {
          mkdtemp: async () => '/tmp/el-test',
          writeFile: vi.fn().mockResolvedValue(),
          readFile: vi.fn(),
          rm: vi.fn().mockRejectedValue(new Error('ignore')),
          execFile: vi.fn().mockRejectedValue(new Error('ffmpeg missing')),
        }
      )
    ).rejects.toThrow(/install ffmpeg/);
  });

  test('lists voices and fetches subscription info', async () => {
    const fetchVoices = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        voices: [
          {
            voice_id: 'v1',
            name: 'Bella',
            category: 'premade',
            labels: {},
            preview_url: 'http://p',
          },
        ],
      }),
    });
    const list = await listElevenLabsVoices({ apiKey: 'sk_1' }, { fetch: fetchVoices });
    expect(list.voices[0].name).toBe('Bella');

    const empty = await listElevenLabsVoices(
      { apiKey: 'sk_1' },
      { fetch: vi.fn().mockResolvedValue({ ok: true, json: async () => ({}) }) }
    );
    expect(empty.voices).toEqual([]);

    await expect(listElevenLabsVoices({ apiKey: '' }, { env: {} })).rejects.toThrow(/API key/);
    await expect(
      listElevenLabsVoices(
        { apiKey: 'k' },
        {
          fetch: vi.fn().mockResolvedValue({ ok: false, status: 401, text: async () => 'bad key' }),
        }
      )
    ).rejects.toThrow(/401/);

    const sub = await getElevenLabsSubscription(
      { apiKey: 'sk_1' },
      {
        fetch: vi.fn().mockResolvedValue({
          ok: true,
          json: async () => ({
            tier: 'pro',
            character_count: 100,
            character_limit: 500000,
            status: 'active',
          }),
        }),
      }
    );
    expect(sub.tier).toBe('pro');

    await expect(getElevenLabsSubscription({ apiKey: '' }, { env: {} })).rejects.toThrow(/API key/);
    await expect(
      getElevenLabsSubscription(
        { apiKey: 'k' },
        { fetch: vi.fn().mockResolvedValue({ ok: false, status: 403, text: async () => 'denied' }) }
      )
    ).rejects.toThrow(/403/);

    // Cover optional/default branches for stream error truncation, empty objects, and missing fields
    expect(maskApiKey()).toBe('');
    expect(buildElevenLabsPayload()).toEqual({ text: '', model_id: 'eleven_v3' });
    await expect(
      synthesizeElevenLabs(
        { text: 'hi', voice_id: 'v' },
        { apiKey: 'k', outputFormat: 'pcm_44100' },
        {
          fetch: vi
            .fn()
            .mockResolvedValue(makeStreamResponse(Buffer.alloc(5000), { ok: false, status: 500 })),
        }
      )
    ).rejects.toThrow(/truncated/);
    await expect(
      synthesizeElevenLabs(
        { text: 'hi', voice_id: 'v' },
        { apiKey: 'k', outputFormat: 'pcm_44100' },
        {
          fetch: vi
            .fn()
            .mockResolvedValue({ ok: false, status: 502, headers: { get: () => null } }),
        }
      )
    ).rejects.toThrow(/HTTP 502/);
    const vMin = await listElevenLabsVoices(
      { apiKey: 'k' },
      {
        fetch: vi.fn().mockResolvedValue({
          ok: true,
          json: async () => ({ voices: [{ voice_id: 'x', name: 'X' }] }),
        }),
      }
    );
    expect(vMin.voices[0].category).toBe('unknown');
    expect(vMin.voices[0].preview_url).toBeNull();
    const sMin = await getElevenLabsSubscription(
      { apiKey: 'k' },
      { fetch: vi.fn().mockResolvedValue({ ok: true, json: async () => ({}) }) }
    );
    expect(sMin.tier).toBe('unknown');
    expect(sMin.character_limit).toBe(0);
  });
});
