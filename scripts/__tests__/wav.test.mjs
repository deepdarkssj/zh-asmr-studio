import { describe, expect, test } from 'vitest';
import {
  analyzeAudio,
  applyCosineFades,
  applyGainDb,
  applySoftKneeLimiter,
  dbToLinear,
  encodeWav,
  formatTimestamp,
  linearToDb,
  mixTimeline,
  parseWav,
  resampleLinear,
  trimTail,
} from '../lib/wav.mjs';

function makeSine(freq, sampleRate, durationSec, amp = 0.5) {
  const n = Math.round(sampleRate * durationSec);
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    out[i] = amp * Math.sin((2 * Math.PI * freq * i) / sampleRate);
  }
  return out;
}

describe('wav codec and math', () => {
  test('should convert between linear and dB cleanly', () => {
    expect(linearToDb(1)).toBeCloseTo(0, 5);
    expect(linearToDb(0.5)).toBeCloseTo(-6.0206, 3);
    expect(linearToDb(0)).toBe(-120);
    expect(linearToDb(Number.NaN)).toBe(-120);
    expect(dbToLinear(0)).toBe(1);
    expect(dbToLinear(6.0206)).toBeCloseTo(2, 3);
    expect(() => dbToLinear(Number.POSITIVE_INFINITY)).toThrow(RangeError);
  });

  test('should round-trip 16-bit mono PCM WAV', () => {
    const input = makeSine(440, 48000, 0.1, 0.4);
    const wav = encodeWav(input, 48000);
    const parsed = parseWav(wav);
    expect(parsed.sampleRate).toBe(48000);
    expect(parsed.numChannels).toBe(1);
    expect(parsed.bitsPerSample).toBe(16);
    expect(parsed.samples.length).toBe(input.length);
    expect(parsed.durationSec).toBeCloseTo(0.1, 5);
    for (let i = 0; i < input.length; i += 50) {
      expect(parsed.samples[i]).toBeCloseTo(input[i], 3);
    }
  });

  test('should parse stereo 24-bit PCM and 32-bit float WAV with extra JUNK chunk', () => {
    // Stereo 32-bit float with odd-size JUNK chunk (tests padding + channel averaging)
    const junkBody = Buffer.from('abc', 'ascii'); // size 3 -> padded to 4
    const fmt = Buffer.alloc(16);
    fmt.writeUInt16LE(3, 0); // IEEE float
    fmt.writeUInt16LE(2, 2); // stereo
    fmt.writeUInt32LE(24000, 4);
    fmt.writeUInt32LE(24000 * 8, 8);
    fmt.writeUInt16LE(8, 12);
    fmt.writeUInt16LE(32, 14);
    const data = Buffer.alloc(16); // 2 stereo frames
    data.writeFloatLE(0.5, 0);
    data.writeFloatLE(-0.5, 4); // avg = 0
    data.writeFloatLE(0.6, 8);
    data.writeFloatLE(0.2, 12); // avg = 0.4
    const body = Buffer.concat([
      Buffer.from('WAVE', 'ascii'),
      Buffer.from('JUNK', 'ascii'),
      Buffer.from([3, 0, 0, 0]),
      junkBody,
      Buffer.from([0]),
      Buffer.from('fmt ', 'ascii'),
      Buffer.from([16, 0, 0, 0]),
      fmt,
      Buffer.from('data', 'ascii'),
      Buffer.from([16, 0, 0, 0]),
      data,
    ]);
    const header = Buffer.alloc(8);
    header.write('RIFF', 0, 'ascii');
    header.writeUInt32LE(body.length, 4);
    const parsed32 = parseWav(Buffer.concat([header, body]));
    expect(parsed32.sampleRate).toBe(24000);
    expect(parsed32.numChannels).toBe(2);
    expect(parsed32.samples[0]).toBeCloseTo(0, 5);
    expect(parsed32.samples[1]).toBeCloseTo(0.4, 5);

    // Mono 24-bit PCM (positive and negative values)
    const fmt24 = Buffer.alloc(16);
    fmt24.writeUInt16LE(1, 0);
    fmt24.writeUInt16LE(1, 2);
    fmt24.writeUInt32LE(16000, 4);
    fmt24.writeUInt32LE(16000 * 3, 8);
    fmt24.writeUInt16LE(3, 12);
    fmt24.writeUInt16LE(24, 14);
    const data24 = Buffer.from([0x00, 0x00, 0x40, 0x00, 0x00, 0xc0]); // +0.5, -0.5
    const body24 = Buffer.concat([
      Buffer.from('WAVEfmt ', 'ascii'),
      Buffer.from([16, 0, 0, 0]),
      fmt24,
      Buffer.from('data', 'ascii'),
      Buffer.from([6, 0, 0, 0]),
      data24,
    ]);
    const hdr24 = Buffer.alloc(8);
    hdr24.write('RIFF', 0, 'ascii');
    hdr24.writeUInt32LE(body24.length, 4);
    const parsed24 = parseWav(Buffer.concat([hdr24, body24]));
    expect(parsed24.samples[0]).toBeCloseTo(0.5, 5);
    expect(parsed24.samples[1]).toBeCloseTo(-0.5, 5);
  });

  test('should reject malformed or unsupported WAV buffers', () => {
    expect(() => parseWav(Buffer.alloc(10))).toThrow(/too short/);
    expect(() => parseWav(Buffer.alloc(60))).toThrow(/RIFF\/WAVE/);
    expect(() => encodeWav(new Float32Array(4), 0)).toThrow(RangeError);

    // Truncated fmt chunk
    const badFmt = Buffer.alloc(44);
    badFmt.write('RIFF', 0);
    badFmt.write('WAVE', 8);
    badFmt.write('fmt ', 12);
    badFmt.writeUInt32LE(8, 16);
    expect(() => parseWav(badFmt)).toThrow(/fmt chunk/);

    // Missing data chunk
    const noData = encodeWav(new Float32Array(4), 16000).subarray(0, 36);
    const padded = Buffer.concat([noData, Buffer.alloc(12)]);
    expect(() => parseWav(padded)).toThrow(/missing fmt or data/);

    // Unsupported 8-bit format
    const wav8 = encodeWav(new Float32Array(4), 16000);
    wav8.writeUInt16LE(8, 34);
    expect(() => parseWav(wav8)).toThrow(/Unsupported WAV format/);
  });

  test('should clamp negative and positive out-of-range samples when encoding', () => {
    const wav = encodeWav(new Float32Array([-2, 2]), 16000);
    const parsed = parseWav(wav);
    expect(parsed.samples[0]).toBeCloseTo(-1, 4);
    expect(parsed.samples[1]).toBeCloseTo(1, 3);
  });
});

describe('DSP helpers and timeline mixing', () => {
  test('should resample linearly and handle identity/empty/invalid rates', () => {
    const src = makeSine(200, 24000, 0.05, 0.5);
    const up = resampleLinear(src, 24000, 48000);
    expect(up.length).toBe(src.length * 2);
    expect(resampleLinear(src, 24000, 24000).length).toBe(src.length);
    expect(resampleLinear(new Float32Array(0), 24000, 48000).length).toBe(0);
    expect(() => resampleLinear(src, 0, 48000)).toThrow(RangeError);
  });

  test('should detect cut-off tails and clipping in analyzeAudio', () => {
    const loud = makeSine(440, 16000, 0.25, 0.5);
    const cut = analyzeAudio(loud, 16000);
    expect(cut.tailCheck.passed).toBe(false);
    expect(cut.tailCheck.dropDb).toBeLessThan(1);

    // Add 100 ms silence at end -> tail drops well past -35 dB
    const clean = new Float32Array(loud.length + 1600);
    clean.set(loud, 0);
    const ok = analyzeAudio(clean, 16000);
    expect(ok.tailCheck.passed).toBe(true);
    expect(ok.tailCheck.dropDb).toBeGreaterThan(35);

    // Clipping and short (<50 ms) buffer
    const tiny = new Float32Array([1.0, -1.0, 0.1]);
    const tinyRes = analyzeAudio(tiny, 16000);
    expect(tinyRes.clippedSamples).toBe(2);

    // Empty buffer
    const empty = analyzeAudio(new Float32Array(0), 16000);
    expect(empty.durationSec).toBe(0);
    expect(empty.tailCheck.passed).toBe(false);
  });

  test('should apply gain, soft-knee limiter, cosine fades, and tail trim', () => {
    const s = new Float32Array([0.5, -0.5, 1.5, -2.0]);
    const same = applyGainDb(s, 0);
    expect(same[0]).toBeCloseTo(0.5, 5);
    const boosted = applyGainDb(s, 6);
    expect(boosted[0]).toBeGreaterThan(0.95);

    const limited = applySoftKneeLimiter(s, 0.78);
    expect(limited[0]).toBeCloseTo(0.5, 6);
    expect(limited[1]).toBeCloseTo(-0.5, 6);
    expect(limited[2]).toBeGreaterThan(0.78);
    expect(limited[2]).toBeLessThan(1.0);
    expect(limited[3]).toBeGreaterThan(-1.0);
    expect(() => applySoftKneeLimiter(s, 1.0)).toThrow(RangeError);

    const ones = new Float32Array(1000).fill(1);
    const faded = applyCosineFades(ones, 1000, 100, 100);
    expect(faded[0]).toBeCloseTo(0, 5);
    expect(faded[500]).toBeCloseTo(1, 5);
    expect(faded[999]).toBeCloseTo(0, 5);
    expect(applyCosineFades(new Float32Array(0), 1000, 10, 10).length).toBe(0);

    const long = new Float32Array(16000 * 5);
    long.fill(0.25);
    expect(trimTail(long, 16000, 2).length).toBe(32000);
    expect(trimTail(long, 16000, 10).length).toBe(long.length);
    expect(() => trimTail(long, 16000, 0)).toThrow(RangeError);
  });

  test('should mix clips with gaps, crossfades, per-clip/master soft-knee, and timestamps', () => {
    const c1 = new Float32Array(4800).fill(0.5); // 0.1 s at 48 kHz
    const c2 = new Float32Array(2400).fill(0.8); // 0.1 s at 24 kHz
    const c3 = new Float32Array(4800).fill(0.9); // 0.1 s at 48 kHz

    const { samples, timeline } = mixTimeline(
      [
        { id: 'a', file: 'a.wav', samples: c1, sampleRate: 48000, gapMs: 50, fadeInMs: 10 },
        { id: 'b', samples: c2, sampleRate: 24000, gapMs: 100, gainDb: 3, softKnee: 0.8 },
        { samples: c3, sampleRate: 48000, crossfadeMs: 20, fadeOutMs: 10 },
      ],
      48000,
      { softKnee: 0.85 }
    );

    expect(timeline).toHaveLength(3);
    expect(timeline[0]).toMatchObject({ id: 'a', file: 'a.wav', startSec: 0.05, endSec: 0.15 });
    expect(timeline[1]).toMatchObject({ id: 'b', startSec: 0.25, endSec: 0.35 });
    expect(timeline[2]).toMatchObject({ id: 'clip_3', startSec: 0.33, endSec: 0.43 });
    expect(samples.length).toBe(Math.round(0.43 * 48000));
    expect(Math.max(...samples)).toBeLessThan(1.0);
    expect(formatTimestamp(65.234)).toBe('01:05.234');
    expect(formatTimestamp(-5)).toBe('00:00.000');

    expect(() => mixTimeline([], 48000)).toThrow(/at least one clip/);
    expect(() => mixTimeline([{ samples: c1 }], 0)).toThrow(RangeError);
  });
});
