import { describe, expect, test } from 'vitest';
import {
  analyzeAudio,
  applyCosineFades,
  applyGainDb,
  applySoftKneeLimiter,
  computePanGains,
  dbToLinear,
  encodeStereoWav,
  encodeWav,
  formatTimestamp,
  linearToDb,
  mixTimeline,
  parseWav,
  resampleLinear,
  trimTail,
  wrapPcm16ToWav,
} from '../lib/wav.mjs';

function makeSine(freq, sampleRate, durationSec, amp = 0.5) {
  const n = Math.round(sampleRate * durationSec);
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    out[i] = amp * Math.sin((2 * Math.PI * freq * i) / sampleRate);
  }
  return out;
}

function buildExtensible24BitWav(sampleRate, samplesInt24) {
  const fmt = Buffer.alloc(40);
  fmt.writeUInt16LE(65534, 0); // WAVE_FORMAT_EXTENSIBLE
  fmt.writeUInt16LE(1, 2); // mono
  fmt.writeUInt32LE(sampleRate, 4);
  fmt.writeUInt32LE(sampleRate * 3, 8);
  fmt.writeUInt16LE(3, 12); // blockAlign
  fmt.writeUInt16LE(24, 14);
  fmt.writeUInt16LE(22, 16); // cbSize
  fmt.writeUInt16LE(24, 18); // wValidBitsPerSample
  fmt.writeUInt32LE(4, 20); // channel mask
  Buffer.from('0100000000001000800000aa00389b71', 'hex').copy(fmt, 24); // PCM GUID

  const data = Buffer.alloc(samplesInt24.length * 3);
  for (let i = 0; i < samplesInt24.length; i++) {
    const v = samplesInt24[i] & 0xffffff;
    data[i * 3] = v & 0xff;
    data[i * 3 + 1] = (v >> 8) & 0xff;
    data[i * 3 + 2] = (v >> 16) & 0xff;
  }

  const body = Buffer.concat([
    Buffer.from('WAVEfmt ', 'ascii'),
    Buffer.from([40, 0, 0, 0]),
    fmt,
    Buffer.from('data', 'ascii'),
    Buffer.from([data.length, 0, 0, 0]),
    data,
  ]);
  const hdr = Buffer.alloc(8);
  hdr.write('RIFF', 0, 'ascii');
  hdr.writeUInt32LE(body.length, 4);
  return Buffer.concat([hdr, body]);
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

  test('should round-trip 16-bit mono PCM WAV and clamp out-of-range values', () => {
    const input = makeSine(440, 48000, 0.1, 0.4);
    const wav = encodeWav(input, 48000);
    const parsed = parseWav(wav);
    expect(parsed.sampleRate).toBe(48000);
    expect(parsed.numChannels).toBe(1);
    expect(parsed.bitsPerSample).toBe(16);
    expect(parsed.samples.length).toBe(input.length);
    expect(parsed.durationSec).toBeCloseTo(0.1, 5);

    const clamped = parseWav(encodeWav(new Float32Array([-2, 2]), 16000));
    expect(clamped.samples[0]).toBeCloseTo(-1, 4);
    expect(clamped.samples[1]).toBeCloseTo(1, 3);
    expect(clamped.sourceClippedSamples).toBe(2);
  });

  test('should parse stereo 32-bit float with JUNK chunk and track pre-downmix clipping', () => {
    const junkBody = Buffer.from('abc', 'ascii'); // size 3 -> padded to 4
    const fmt = Buffer.alloc(16);
    fmt.writeUInt16LE(3, 0); // IEEE float
    fmt.writeUInt16LE(2, 2); // stereo
    fmt.writeUInt32LE(24000, 4);
    fmt.writeUInt32LE(24000 * 8, 8);
    fmt.writeUInt16LE(8, 12);
    fmt.writeUInt16LE(32, 14);
    const data = Buffer.alloc(16);
    data.writeFloatLE(1.0, 0); // clipped left channel
    data.writeFloatLE(0.0, 4); // silent right channel -> mono avg = 0.5
    data.writeFloatLE(0.6, 8);
    data.writeFloatLE(0.2, 12);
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
    const parsed = parseWav(Buffer.concat([header, body]));
    expect(parsed.samples[0]).toBeCloseTo(0.5, 5);
    expect(parsed.sourceClippedSamples).toBe(1);
    expect(parsed.sourcePeak).toBeCloseTo(1.0, 5);

    // Non-finite float sample must be rejected
    data.writeFloatLE(Number.NaN, 0);
    const badFloat = Buffer.concat([header, body.subarray(0, body.length - 16), data]);
    expect(() => parseWav(badFloat)).toThrow(/Non-finite/);
  });

  test('should parse WAVE_FORMAT_EXTENSIBLE 24-bit PCM and IEEE float WAVs', () => {
    const wav24 = buildExtensible24BitWav(48000, [0x400000, -0x400000]);
    const parsed = parseWav(wav24);
    expect(parsed.sampleRate).toBe(48000);
    expect(parsed.bitsPerSample).toBe(24);
    expect(parsed.samples[0]).toBeCloseTo(0.5, 5);
    expect(parsed.samples[1]).toBeCloseTo(-0.5, 5);

    // Extensible IEEE float GUID
    const fmt = Buffer.alloc(40);
    fmt.writeUInt16LE(65534, 0);
    fmt.writeUInt16LE(1, 2);
    fmt.writeUInt32LE(48000, 4);
    fmt.writeUInt32LE(48000 * 4, 8);
    fmt.writeUInt16LE(4, 12);
    fmt.writeUInt16LE(32, 14);
    Buffer.from('0300000000001000800000aa00389b71', 'hex').copy(fmt, 24);
    const data = Buffer.alloc(4);
    data.writeFloatLE(0.25, 0);
    const body = Buffer.concat([
      Buffer.from('WAVEfmt ', 'ascii'),
      Buffer.from([40, 0, 0, 0]),
      fmt,
      Buffer.from('data', 'ascii'),
      Buffer.from([4, 0, 0, 0]),
      data,
    ]);
    const hdr = Buffer.alloc(8);
    hdr.write('RIFF', 0);
    hdr.writeUInt32LE(body.length, 4);
    expect(parseWav(Buffer.concat([hdr, body])).samples[0]).toBeCloseTo(0.25, 5);

    // Unknown GUID fails
    fmt.writeUInt8(0x99, 24);
    const badBody = Buffer.concat([
      Buffer.from('WAVEfmt ', 'ascii'),
      Buffer.from([40, 0, 0, 0]),
      fmt,
      Buffer.from('data', 'ascii'),
      Buffer.from([4, 0, 0, 0]),
      data,
    ]);
    expect(() => parseWav(Buffer.concat([hdr, badBody]))).toThrow(/subtype GUID/);

    // Short extensible fmt fails
    const shortExt = encodeWav(new Float32Array(4), 16000);
    shortExt.writeUInt16LE(65534, 20);
    expect(() => parseWav(shortExt)).toThrow(/at least 40 bytes/);
  });

  test('should reject truncated, misaligned, extreme-rate, or over-budget WAVs', () => {
    expect(() => parseWav(Buffer.alloc(10))).toThrow(/too short/);
    expect(() => parseWav(Buffer.alloc(60))).toThrow(/RIFF\/WAVE/);
    expect(() => encodeWav(new Float32Array(4), 1)).toThrow(RangeError);

    // Truncated data chunk
    const valid = encodeWav(new Float32Array(100), 16000);
    expect(() => parseWav(valid.subarray(0, valid.length - 10))).toThrow(/Truncated WAV data/);

    // Streaming placeholder 0xFFFFFFFF works if frame-aligned, fails if misaligned
    const streamed = Buffer.from(valid);
    streamed.writeUInt32LE(0xffffffff, 40);
    expect(parseWav(streamed).samples.length).toBe(100);
    expect(() => parseWav(streamed.subarray(0, streamed.length - 1))).toThrow(/Misaligned/);

    // Bad blockAlign
    const badAlign = Buffer.from(valid);
    badAlign.writeUInt16LE(4, 32);
    expect(() => parseWav(badAlign)).toThrow(/blockAlign/);

    // Sample budget exceeded
    expect(() => parseWav(valid, { maxSamples: 50 })).toThrow(/maximum allowed sample budget/);

    // Unsupported 8-bit format & extreme sample rate
    const wav8 = Buffer.from(valid);
    wav8.writeUInt16LE(8, 34);
    expect(() => parseWav(wav8)).toThrow(/Unsupported WAV format/);
    const wav1Hz = Buffer.from(valid);
    wav1Hz.writeUInt32LE(1, 24);
    expect(() => parseWav(wav1Hz)).toThrow(RangeError);

    // Truncated fmt chunk & missing data chunk & truncated unknown chunk
    const badFmt = Buffer.alloc(44);
    badFmt.write('RIFF', 0);
    badFmt.write('WAVE', 8);
    badFmt.write('fmt ', 12);
    badFmt.writeUInt32LE(8, 16);
    expect(() => parseWav(badFmt)).toThrow(/fmt chunk/);

    const noData = Buffer.concat([valid.subarray(0, 36), Buffer.alloc(12)]);
    expect(() => parseWav(noData)).toThrow(/missing fmt or data/);

    const truncJunk = Buffer.alloc(44);
    truncJunk.write('RIFF', 0);
    truncJunk.write('WAVE', 8);
    truncJunk.write('JUNK', 12);
    truncJunk.writeUInt32LE(9999, 16);
    expect(() => parseWav(truncJunk)).toThrow(/Truncated WAV chunk/);
  });
});

describe('DSP helpers and timeline mixing', () => {
  test('should resample linearly and enforce sample budgets and rate bounds', () => {
    const src = makeSine(200, 24000, 0.05, 0.5);
    const up = resampleLinear(src, 24000, 48000);
    expect(up.length).toBe(src.length * 2);
    expect(resampleLinear(src, 24000, 24000).length).toBe(src.length);
    expect(resampleLinear(new Float32Array(0), 24000, 48000).length).toBe(0);
    expect(() => resampleLinear(src, 1, 48000)).toThrow(RangeError);
    expect(() => resampleLinear(src, 24000, 48000, { maxSamples: 100 })).toThrow(/budget/);
  });

  test('should detect cut-off tails and clipping in analyzeAudio', () => {
    const loud = makeSine(440, 16000, 0.25, 0.5);
    expect(analyzeAudio(loud, 16000).tailCheck.passed).toBe(false);

    const clean = new Float32Array(loud.length + 1600);
    clean.set(loud, 0);
    expect(analyzeAudio(clean, 16000).tailCheck.passed).toBe(true);

    expect(analyzeAudio(new Float32Array([1.0, -1.0, 0.1]), 16000).clippedSamples).toBe(2);
    expect(analyzeAudio(new Float32Array(0), 16000).durationSec).toBe(0);
  });

  test('should apply gain, soft-knee limiter, cosine fades, and tail trim', () => {
    const s = new Float32Array([0.5, -0.5, 1.5, -2.0]);
    expect(applyGainDb(s, 0)[0]).toBeCloseTo(0.5, 5);
    expect(applyGainDb(s, 6)[0]).toBeGreaterThan(0.95);

    const limited = applySoftKneeLimiter(s, 0.78);
    expect(limited[0]).toBeCloseTo(0.5, 6);
    expect(limited[2]).toBeGreaterThan(0.78);
    expect(limited[2]).toBeLessThan(0.999);
    expect(limited[3]).toBeGreaterThan(-0.999);
    expect(() => applySoftKneeLimiter(s, 1.0)).toThrow(RangeError);

    const ones = new Float32Array(1000).fill(1);
    const faded = applyCosineFades(ones, 1000, 100, 100);
    expect(faded[0]).toBeCloseTo(0, 5);
    expect(faded[500]).toBeCloseTo(1, 5);
    expect(faded[999]).toBeCloseTo(0, 5);
    expect(applyCosineFades(new Float32Array(0), 1000, 10, 10).length).toBe(0);

    const long = new Float32Array(16000 * 5).fill(0.25);
    expect(trimTail(long, 16000, 2).length).toBe(32000);
    expect(trimTail(long, 16000, 10).length).toBe(long.length);
    expect(() => trimTail(long, 16000, 0)).toThrow(RangeError);
  });

  test('should maintain unity gain across crossfades (including 1-sample) and enforce budgets', () => {
    const a = new Float32Array(800).fill(0.5); // 0.1 s @ 8 kHz
    const b = new Float32Array(800).fill(0.5);
    const { samples } = mixTimeline(
      [
        { id: 'a', file: 'a.wav', samples: a, sampleRate: 8000 },
        { id: 'b', samples: b, sampleRate: 8000, crossfadeMs: 10 },
      ],
      8000
    );
    // Every sample in the overlap sums complementary weights -> constant 0.5
    for (let i = 0; i < samples.length; i++) {
      expect(samples[i]).toBeCloseTo(0.5, 5);
    }

    // 1-sample crossfade stays at 0.5 (not 0!)
    const oneSample = mixTimeline(
      [
        { samples: new Float32Array(10).fill(0.5), sampleRate: 8000 },
        { samples: new Float32Array(10).fill(0.5), sampleRate: 8000, crossfadeMs: 0.125 },
      ],
      8000
    );
    expect(oneSample.samples[9]).toBeCloseTo(0.5, 5);

    // Master/clip validation and sample budget
    expect(() => mixTimeline([], 48000)).toThrow(/at least one clip/);
    expect(() => mixTimeline([{ samples: a, sampleRate: 8000 }], 1)).toThrow(RangeError);
    expect(() => mixTimeline([{ samples: a, sampleRate: 8000 }], 8000, { softKnee: 1.0 })).toThrow(
      RangeError
    );
    expect(() => mixTimeline([{ samples: a, sampleRate: 8000, gapMs: -1 }], 8000)).toThrow(
      RangeError
    );
    expect(() => mixTimeline([{ samples: a, sampleRate: 8000, gainDb: Number.NaN }], 8000)).toThrow(
      RangeError
    );
    expect(() =>
      mixTimeline([{ samples: a, sampleRate: 8000, gapMs: 10000 }], 8000, { maxSamples: 1000 })
    ).toThrow(/budget/);

    expect(formatTimestamp(65.234)).toBe('01:05.234');
    expect(formatTimestamp(-5)).toBe('00:00.000');
  });

  test('should wrap PCM16, encode stereo WAV, compute constant-power pan, and mix stereo+bed', () => {
    const pcm = Buffer.alloc(16);
    const wrapped = wrapPcm16ToWav(pcm, 24000, 1);
    expect(parseWav(wrapped).sampleRate).toBe(24000);
    expect(() => wrapPcm16ToWav('not-buf', 24000)).toThrow(TypeError);
    expect(() => wrapPcm16ToWav(pcm, 24000, 3)).toThrow(RangeError);
    expect(() => wrapPcm16ToWav(Buffer.alloc(3), 24000, 1)).toThrow(RangeError);

    const left = new Float32Array([0.5, -0.5, 0.25, -0.25]);
    const right = new Float32Array([-0.5, 0.5, -0.25, 0.25]);
    const stereo = encodeStereoWav(left, right, 16000);
    expect(parseWav(stereo).numChannels).toBe(2);
    expect(() => encodeStereoWav(left, new Float32Array(2), 16000)).toThrow(RangeError);

    expect(computePanGains(-1).left).toBeCloseTo(1, 5);
    expect(computePanGains(-1).right).toBeCloseTo(0, 5);
    expect(computePanGains(1).right).toBeCloseTo(1, 5);
    expect(() => computePanGains(1.5)).toThrow(RangeError);

    const a = new Float32Array(400).fill(0.4);
    const b = new Float32Array(400).fill(0.4);
    const bed = new Float32Array(100).fill(0.1);
    const st = mixTimeline(
      [
        { id: 'a', samples: a, sampleRate: 8000, pan: -1, panEnd: 1 },
        { id: 'b', samples: b, sampleRate: 8000, crossfadeMs: 10, pan: 0 },
      ],
      8000,
      { softKnee: 0.78, bed: { samples: bed, sampleRate: 8000, gainDb: -12, loop: true } }
    );
    expect(st.channels).toBe(2);
    expect(st.left.length).toBeGreaterThan(0);
    expect(st.right.length).toBe(st.left.length);

    // Mono with non-looping bed and invalid channels
    const monoBed = mixTimeline([{ id: 'a', samples: a, sampleRate: 8000 }], 8000, {
      channels: 1,
      bed: { samples: bed, sampleRate: 8000, gainDb: -6, loop: false },
    });
    expect(monoBed.channels).toBe(1);
    expect(() => mixTimeline([{ samples: a, sampleRate: 8000 }], 8000, { channels: 4 })).toThrow(
      RangeError
    );
  });
});
