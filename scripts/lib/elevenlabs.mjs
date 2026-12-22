/**
 * Zero-dependency ElevenLabs REST API client for TTS synthesis (with automatic tier fallback),
 * voice catalog listing, and subscription status inspection.
 */

import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFileAsync } from './cli.mjs';
import { wrapPcm16ToWav } from './wav.mjs';

export const DEFAULT_ELEVENLABS_BASE_URL = 'https://api.elevenlabs.io';

export const ELEVENLABS_MODELS = [
  { id: 'eleven_v4', label: 'Eleven v4 (最新高表现力)' },
  { id: 'eleven_v4_turbo', label: 'Eleven v4 Turbo (低延迟)' },
  { id: 'eleven_v3', label: 'Eleven v3 (音频标签强表现)' },
  { id: 'eleven_multilingual_v2', label: 'Multilingual v2 (长文稳定)' },
  { id: 'eleven_flash_v2_5', label: 'Flash v2.5 (半价极速)' },
];

export const PCM_FORMAT_RATES = {
  pcm_16000: 16000,
  pcm_22050: 22050,
  pcm_24000: 24000,
  pcm_44100: 44100,
};

const AUTO_FORMAT_FALLBACK = ['pcm_44100', 'pcm_24000', 'mp3_44100_128'];
const DEFAULT_TIMEOUT_MS = 120_000;
const DEFAULT_MAX_BYTES = 64 * 1024 * 1024;
const MAX_ERROR_BODY_BYTES = 4096;

/** Resolve ElevenLabs API key from explicit option or environment. */
export function resolveElevenLabsApiKey(opts = {}, env = process.env) {
  return String(opts.apiKey || env.ELEVENLABS_API_KEY || '').trim();
}

/** Mask an API key for safe display in UI and config responses. */
export function maskApiKey(key) {
  const value = String(key ?? '').trim();
  if (!value) return '';
  if (value.length < 10) return '****';
  return `${value.slice(0, 4)}...${value.slice(-4)}`;
}

/** Build the JSON payload for POST /v1/text-to-speech/:voice_id. */
export function buildElevenLabsPayload(line = {}) {
  const modelId =
    line.model_id ??
    line.elevenlabs_model ??
    (/^eleven_/i.test(line.model ?? '') ? line.model : 'eleven_v3');
  const payload = {
    text: String(line.text ?? ''),
    model_id: modelId,
  };

  const langCandidate =
    line.language_code ??
    (line.language && line.language !== 'auto' ? String(line.language).slice(0, 2) : undefined);
  if (langCandidate && String(langCandidate).trim()) {
    payload.language_code = String(langCandidate).trim();
  }

  if (Number.isInteger(line.seed) && line.seed >= 0) {
    payload.seed = line.seed;
  }

  const srcSettings = line.voice_settings ?? {};
  const isV4 = /^eleven_v4/i.test(modelId);
  const voiceSettings = {};
  const pick = (key, alt) => {
    const val = srcSettings[key] !== undefined ? srcSettings[key] : alt;
    if (val !== undefined) voiceSettings[key] = val;
  };
  pick('stability', line.stability);
  pick('similarity_boost', line.similarity_boost);
  if (!isV4) {
    pick('style', line.style);
    pick('use_speaker_boost', line.use_speaker_boost);
    pick('speed', line.speed);
  }
  if (Object.keys(voiceSettings).length > 0) {
    payload.voice_settings = voiceSettings;
  }

  return payload;
}

async function readBoundedBytes(res, maxBytes) {
  if (res.body && typeof res.body.getReader === 'function') {
    const reader = res.body.getReader();
    const chunks = [];
    let total = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        const chunk = Buffer.from(value);
        total += chunk.length;
        if (total > maxBytes) {
          try {
            await reader.cancel();
          } catch {
            // ignore abort cancellation failure
          }
          throw new Error(`HTTP response exceeded ${maxBytes} byte limit`);
        }
        chunks.push(chunk);
      }
    } finally {
      reader.releaseLock?.();
    }
    return Buffer.concat(chunks, total);
  }
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length > maxBytes) {
    throw new Error(`HTTP response exceeded ${maxBytes} byte limit`);
  }
  return buf;
}

async function readErrorSnippet(res) {
  if (res.body && typeof res.body.getReader === 'function') {
    try {
      return (await readBoundedBytes(res, MAX_ERROR_BODY_BYTES)).toString('utf8').slice(0, 300);
    } catch {
      return '(response body truncated)';
    }
  }
  if (typeof res.text === 'function') {
    return (await res.text()).slice(0, 300);
  }
  return '';
}

/** Decode an MP3 buffer to 44.1 kHz mono 16-bit PCM WAV using ffmpeg. */
export async function decodeMp3ToWav(mp3Buffer, opts = {}, deps = {}) {
  const exec = deps.execFile ?? execFileAsync;
  const mkdtemp = deps.mkdtemp ?? fs.mkdtemp;
  const writeFile = deps.writeFile ?? fs.writeFile;
  const readFile = deps.readFile ?? fs.readFile;
  const rm = deps.rm ?? fs.rm;
  const ffmpegBin = opts.ffmpeg ?? 'ffmpeg';

  const tempDir = await mkdtemp(path.join(os.tmpdir(), 'el-mp3-'));
  const inPath = path.join(tempDir, 'in.mp3');
  const outPath = path.join(tempDir, 'out.wav');
  try {
    await writeFile(inPath, mp3Buffer);
    try {
      await exec(ffmpegBin, [
        '-loglevel',
        'error',
        '-y',
        '-i',
        inPath,
        '-f',
        'wav',
        '-acodec',
        'pcm_s16le',
        '-ac',
        '1',
        '-ar',
        '44100',
        outPath,
      ]);
    } catch (err) {
      throw new Error(
        `Failed to decode ElevenLabs MP3 output via ffmpeg (install ffmpeg or upgrade to a Pro key for pcm_44100): ${err.message}`
      );
    }
    return await readFile(outPath);
  } finally {
    try {
      await rm(tempDir, { recursive: true, force: true });
    } catch {
      // ignore temp cleanup failure
    }
  }
}

/**
 * Synthesize one line via ElevenLabs REST API, returning a validated 16-bit PCM WAV Buffer.
 * In `auto` outputFormat mode, gracefully falls back on HTTP 403 tier limits:
 *   pcm_44100 (Pro+) -> pcm_24000 -> mp3_44100_128 (Free+).
 */
export async function synthesizeElevenLabs(line, opts = {}, deps = {}) {
  const apiKey = resolveElevenLabsApiKey(opts, deps.env ?? process.env);
  if (!apiKey) {
    throw new Error(
      'ElevenLabs API key is required (set ELEVENLABS_API_KEY or configure in WebUI)'
    );
  }
  const voiceId = String(line.voice_id ?? line.voice ?? opts.defaultVoiceId ?? '').trim();
  if (!voiceId || voiceId.toLowerCase() === 'none') {
    throw new Error(`Line "${line.id ?? 'line'}" requires a valid ElevenLabs voice_id`);
  }

  const baseUrl = String(opts.baseUrl ?? DEFAULT_ELEVENLABS_BASE_URL).replace(/\/$/, '');
  const requestedFormat = opts.outputFormat ?? line.output_format ?? 'auto';
  const isAuto = requestedFormat === 'auto';
  const formats = isAuto ? AUTO_FORMAT_FALLBACK : [requestedFormat];
  const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const maxBytes = opts.maxBytes ?? DEFAULT_MAX_BYTES;
  const fetchFn = deps.fetch ?? globalThis.fetch;
  const decodeMp3 = deps.decodeMp3ToWav ?? decodeMp3ToWav;
  const payload = buildElevenLabsPayload(line);

  let lastError = null;
  for (let i = 0; i < formats.length; i++) {
    const fmt = formats[i];
    const url = `${baseUrl}/v1/text-to-speech/${encodeURIComponent(voiceId)}?output_format=${encodeURIComponent(fmt)}`;
    const res = await fetchFn(url, {
      method: 'POST',
      headers: {
        'xi-api-key': apiKey,
        'Content-Type': 'application/json',
        Accept: 'audio/*',
      },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(timeoutMs),
    });

    if (!res.ok) {
      const errText = await readErrorSnippet(res);
      lastError = new Error(`ElevenLabs HTTP ${res.status} (${fmt}): ${errText}`);
      if (res.status === 403 && isAuto && i + 1 < formats.length) {
        continue;
      }
      throw lastError;
    }

    const rawBuf = await readBoundedBytes(res, maxBytes);
    let wavBuffer;
    if (PCM_FORMAT_RATES[fmt]) {
      wavBuffer = wrapPcm16ToWav(rawBuf, PCM_FORMAT_RATES[fmt], 1);
    } else if (fmt.startsWith('mp3_')) {
      wavBuffer = await decodeMp3(rawBuf, opts, deps);
    } else {
      throw new Error(`Unsupported ElevenLabs output_format: ${fmt}`);
    }

    const rawCost =
      res.headers?.get?.('character-cost') ?? res.headers?.get?.('x-character-count') ?? null;
    const characterCost =
      rawCost !== null && Number.isFinite(Number(rawCost)) ? Number(rawCost) : null;
    const requestId = res.headers?.get?.('request-id') ?? null;

    return { wavBuffer, format: fmt, characterCost, requestId };
  }
  /* c8 ignore next -- loop always returns or throws */
  throw lastError ?? new Error('ElevenLabs synthesis failed');
}

/** List available voices from GET /v1/voices. */
export async function listElevenLabsVoices(opts = {}, deps = {}) {
  const apiKey = resolveElevenLabsApiKey(opts, deps.env ?? process.env);
  if (!apiKey) {
    throw new Error('ElevenLabs API key is required');
  }
  const baseUrl = String(opts.baseUrl ?? DEFAULT_ELEVENLABS_BASE_URL).replace(/\/$/, '');
  const fetchFn = deps.fetch ?? globalThis.fetch;
  const res = await fetchFn(`${baseUrl}/v1/voices`, {
    method: 'GET',
    headers: { 'xi-api-key': apiKey },
    signal: AbortSignal.timeout(opts.timeoutMs ?? 15_000),
  });
  if (!res.ok) {
    throw new Error(`ElevenLabs voices HTTP ${res.status}: ${await readErrorSnippet(res)}`);
  }
  const data = await res.json();
  const voices = Array.isArray(data?.voices)
    ? data.voices.map((v) => ({
        voice_id: v.voice_id,
        name: v.name,
        category: v.category ?? 'unknown',
        labels: v.labels ?? {},
        preview_url: v.preview_url ?? null,
      }))
    : [];
  return { voices };
}

/** Inspect account subscription tier and remaining credits from GET /v1/user/subscription. */
export async function getElevenLabsSubscription(opts = {}, deps = {}) {
  const apiKey = resolveElevenLabsApiKey(opts, deps.env ?? process.env);
  if (!apiKey) {
    throw new Error('ElevenLabs API key is required');
  }
  const baseUrl = String(opts.baseUrl ?? DEFAULT_ELEVENLABS_BASE_URL).replace(/\/$/, '');
  const fetchFn = deps.fetch ?? globalThis.fetch;
  const res = await fetchFn(`${baseUrl}/v1/user/subscription`, {
    method: 'GET',
    headers: { 'xi-api-key': apiKey },
    signal: AbortSignal.timeout(opts.timeoutMs ?? 15_000),
  });
  if (!res.ok) {
    throw new Error(`ElevenLabs subscription HTTP ${res.status}: ${await readErrorSnippet(res)}`);
  }
  const data = await res.json();
  return {
    tier: data?.tier ?? 'unknown',
    character_count: data?.character_count ?? 0,
    character_limit: data?.character_limit ?? 0,
    status: data?.status ?? 'unknown',
  };
}
