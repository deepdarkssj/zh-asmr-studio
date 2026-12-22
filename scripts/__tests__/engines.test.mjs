import { describe, expect, test } from 'vitest';
import {
  ASMR_TAG_PRESETS,
  getEngineProfile,
  resolveEngine,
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
});
