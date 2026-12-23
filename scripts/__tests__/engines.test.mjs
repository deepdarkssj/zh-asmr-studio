import { describe, expect, test } from 'vitest';
import {
  ASMR_TAG_PRESETS,
  getEngineProfile,
  resolveEngine,
  resolveServedModelRetry,
  resolveServerForEngine,
} from '../lib/engines.mjs';

describe('engines registry', () => {
  test('resolves explicit aliases and infers from model name', () => {
    expect(resolveEngine({ engine: 'drama-3' })).toBe('drama3');
    expect(resolveEngine({ provider: 'irodori-v5' })).toBe('irodori');
    expect(resolveEngine({ engine: 'eleven' })).toBe('elevenlabs');
    expect(resolveEngine({ engine: 'qwen3' })).toBe('qwen3-tts');
    expect(resolveEngine({ engine: 'openai' })).toBe('openai-compat');
    expect(() => resolveEngine({ engine: 'unknown-xyz' })).toThrow(/Unknown engine/);

    expect(resolveEngine({ model: 'eleven_v3' })).toBe('elevenlabs');
    expect(resolveEngine({ model: 'drama-3' })).toBe('drama3');
    expect(resolveEngine({ model: 'irodori-tts-v5' })).toBe('irodori');
    expect(resolveEngine({ model: 'qwen3-tts-1.7b' })).toBe('qwen3-tts');
    expect(resolveEngine({ model: 'VoxCPM2' })).toBe('openai-compat');
    expect(resolveEngine({})).toBe('openai-compat');
  });

  test('returns profiles with tailCheck enabled only for irodori', () => {
    expect(getEngineProfile('irodori').defaultTailCheck).toBe(true);
    expect(getEngineProfile('drama3').defaultTailCheck).toBe(false);
    expect(getEngineProfile('elevenlabs').defaultTailCheck).toBe(false);
    expect(getEngineProfile('qwen3-tts').defaultTailCheck).toBe(false);
    expect(getEngineProfile('does-not-exist').engine).toBe('openai-compat');
    expect(ASMR_TAG_PRESETS.irodori.length).toBeGreaterThan(0);
    expect(ASMR_TAG_PRESETS.drama3.length).toBeGreaterThan(0);
    expect(ASMR_TAG_PRESETS.elevenlabs.length).toBeGreaterThan(0);
  });

  test('resolves per-engine server URLs with expected precedence', () => {
    expect(
      resolveServerForEngine('drama3', { server: 'http://line' }, { dramaServer: 'http://d' })
    ).toBe('http://line');
    expect(
      resolveServerForEngine(
        'drama3',
        {},
        { servers: { drama3: 'http://s' }, dramaServer: 'http://d' }
      )
    ).toBe('http://s');
    expect(
      resolveServerForEngine('drama3', {}, { dramaServer: 'http://d', server: 'http://def' })
    ).toBe('http://d');
    expect(
      resolveServerForEngine('irodori', {}, { irodoriServer: 'http://i', server: 'http://def' })
    ).toBe('http://i');
    expect(
      resolveServerForEngine(
        'drama3',
        { servers: { drama3: 'http://ms' } },
        { server: 'http://def' }
      )
    ).toBe('http://ms');
    expect(resolveServerForEngine('openai-compat', {}, { server: 'http://def' })).toBe(
      'http://def'
    );
  });

  test('parses speech.cpp 404 model hints from JSON, truncated JSON, and plain text', () => {
    const jsonNested = JSON.stringify({
      error: {
        message:
          'The model "qwen3-asr-0.6b" is not served here; this server serves "Qwen3-ASR-0.6B". Name it in "model" or leave "model" out.',
      },
    });
    expect(resolveServedModelRetry(jsonNested, 'qwen3-asr-0.6b')).toEqual({
      retry: true,
      model: 'Qwen3-ASR-0.6B',
    });

    const jsonFlat = JSON.stringify({
      message: 'this server serves "Haas-ja-v1.5".',
    });
    expect(resolveServedModelRetry(jsonFlat, 'haas-ja-v1.5')).toEqual({
      retry: true,
      model: 'Haas-ja-v1.5',
    });

    expect(
      resolveServedModelRetry('{truncated "this server serves \\"Qwen3-ASR-0.6B\\""', 'qwen3')
    ).toEqual({
      retry: true,
      model: 'Qwen3-ASR-0.6B',
    });

    expect(resolveServedModelRetry('You may leave "model" out.', 'qwen3')).toEqual({
      retry: true,
      model: null,
    });
    expect(resolveServedModelRetry('You may leave "model" out.', null)).toEqual({
      retry: false,
      model: null,
    });
    expect(
      resolveServedModelRetry('this server serves "Qwen3-ASR-0.6B"', 'Qwen3-ASR-0.6B')
    ).toEqual({ retry: false, model: null });
    expect(resolveServedModelRetry('{"error":{"code":404}}', 'qwen3')).toEqual({
      retry: false,
      model: null,
    });
    expect(resolveServedModelRetry('route not found', 'qwen3')).toEqual({
      retry: false,
      model: null,
    });
  });
});
