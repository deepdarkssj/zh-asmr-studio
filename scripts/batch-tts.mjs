#!/usr/bin/env node
/**
 * UTF-8 safe batch TTS/ASMR synthesizer for JSON script manifests.
 * Supports speech.cpp / irodori-cpu HTTP servers and `speech tts` CLI, automatic retry with
 * audit-take QA (tail cut-off + Haas-ja-v1.5), and Irodori v5 continuation auto-trimming.
 */

import fs from 'node:fs/promises';
import path from 'node:path';
import { auditTake } from './audit-take.mjs';
import { execFileAsync, parseArgs, runIfMain } from './lib/cli.mjs';
import { encodeWav, parseWav, trimTail } from './lib/wav.mjs';

const USAGE = `Usage: node scripts/batch-tts.mjs <script.json> --out-dir <DIR> [options]

Options:
  --out-dir <DIR>        Output directory for WAV takes and summary.json (required)
  --server <URL>         Use HTTP /v1/audio/speech (e.g. http://127.0.0.1:8199) instead of speech tts
  --speech <BIN>         speech binary path for CLI synthesis / ASR (default: speech)
  --asr <MODEL|off>      Override manifest ASR checker (e.g. haas-ja-v1.5, qwen3-asr-0.6b, off)
  --max-retries <N>      Override max seed attempts per line (default: manifest value or 3)
  --no-audit             Skip automatic take auditing and retries
  --json                 Print machine-readable JSON summary
  -h, --help             Show this help
`;

const NUMERIC_OPTS = [
  'steps',
  'speed',
  'seconds',
  'duration_scale',
  'max_seconds',
  'temperature',
  'top_k',
  'top_p',
  'repetition_penalty',
  'cfg_scale_text',
  'cfg_scale_speaker',
  'cfg_scale_instructions',
  'cfg_scale_tag',
  'cfg_scale_voice_caption',
  'cfg_min_t',
  'cfg_max_t',
  'cfg_min_t_tag',
  'cfg_min_t_instructions',
  'cfg_min_t_voice_caption',
  'speaker_kv_scale',
  'speaker_kv_min_t',
  'speaker_kv_max_layers',
];

const STRING_OPTS = ['instructions', 'voice_caption', 'language', 'cfg_guidance_mode'];

/** Validate a batch TTS script manifest. */
export function validateScriptManifest(manifest) {
  if (!manifest || typeof manifest !== 'object') {
    throw new Error('Script manifest must be a JSON object');
  }
  if (!Array.isArray(manifest.lines) || manifest.lines.length === 0) {
    throw new Error('Script manifest must contain a non-empty "lines" array');
  }
  const seen = new Set();
  for (let i = 0; i < manifest.lines.length; i++) {
    const line = manifest.lines[i];
    if (!line || typeof line.id !== 'string' || !line.id.trim()) {
      throw new Error(`lines[${i}] must have a non-empty string "id"`);
    }
    if (/[\\/:*?"<>|]/.test(line.id)) {
      throw new Error(`lines[${i}] id "${line.id}" contains path-unsafe characters`);
    }
    if (seen.has(line.id)) {
      throw new Error(`Duplicate line id "${line.id}"`);
    }
    seen.add(line.id);
    if (typeof line.text !== 'string' || !line.text.trim()) {
      throw new Error(`lines[${i}] (${line.id}) must have non-empty "text"`);
    }
  }
  return manifest;
}

/** Prepare a trimmed WAV buffer (<= maxSec) for Irodori v5 continuation. */
export function buildContinuationWav(prevWavBuffer, maxSec = 12) {
  const parsed = parseWav(prevWavBuffer);
  const trimmed = trimTail(parsed.samples, parsed.sampleRate, maxSec);
  return encodeWav(trimmed, parsed.sampleRate);
}

/** Build the JSON payload for OpenAI-compatible POST /v1/audio/speech. */
export function buildHttpPayload(merged, seed, continuation) {
  const payload = {
    input: merged.text,
    voice: merged.voice ?? 'none',
    response_format: 'wav',
    seed,
  };
  if (merged.model) payload.model = merged.model;
  for (const key of STRING_OPTS) {
    if (merged[key] !== undefined) payload[key] = merged[key];
  }
  for (const key of NUMERIC_OPTS) {
    if (merged[key] !== undefined) payload[key] = merged[key];
  }
  if (continuation) {
    payload.original_audio = continuation.wavBuffer.toString('base64');
    payload.original_text = continuation.text;
  }
  return payload;
}

/** Build the CLI argument list for `speech tts` (UTF-8 safe via execFile). */
export function buildCliTtsArgs(
  merged,
  seed,
  outPath,
  baseDir,
  continuationPath,
  continuationText
) {
  if (!merged.model) throw new Error(`Line "${merged.id}" requires "model" in CLI mode`);
  const args = ['tts', merged.model, '-o', outPath, '--seed', String(seed)];
  if (merged.voice_file) {
    const voiceName = merged.voice ?? 'custom';
    const resolvedVoice = path.resolve(baseDir, merged.voice_file);
    args.push('--add-voice', `${voiceName}=${resolvedVoice}`, '--voice', voiceName);
  } else if (merged.voice) {
    args.push('--voice', merged.voice);
  }
  for (const key of STRING_OPTS) {
    if (merged[key] !== undefined) args.push(`--${key.replace(/_/g, '-')}`, String(merged[key]));
  }
  for (const key of NUMERIC_OPTS) {
    if (merged[key] !== undefined) args.push(`--${key.replace(/_/g, '-')}`, String(merged[key]));
  }
  if (continuationPath && continuationText) {
    args.push('--original-audio', continuationPath, '--original-text', continuationText);
  }
  args.push('--', merged.text);
  return args;
}

/** Synthesize one attempt via HTTP `/v1/audio/speech` or `speech tts` CLI and write `outPath`. */
export async function synthesizeAttempt(merged, seed, outPath, ctx, deps = {}) {
  const writeFile = deps.writeFile ?? fs.writeFile;
  const fetchFn = deps.fetch ?? globalThis.fetch;
  const exec = deps.execFile ?? execFileAsync;

  if (ctx.server) {
    const url = `${ctx.server.replace(/\/$/, '')}/v1/audio/speech`;
    const payload = buildHttpPayload(merged, seed, ctx.continuation);
    const res = await fetchFn(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    if (!res.ok) {
      const errText = await res.text();
      throw new Error(`HTTP ${res.status} from ${url}: ${errText.slice(0, 300)}`);
    }
    const buf = Buffer.from(await res.arrayBuffer());
    await writeFile(outPath, buf);
    return outPath;
  }

  let contPath = null;
  if (ctx.continuation) {
    contPath = `${outPath}.cont.wav`;
    await writeFile(contPath, ctx.continuation.wavBuffer);
  }
  try {
    const args = buildCliTtsArgs(
      merged,
      seed,
      outPath,
      ctx.baseDir,
      contPath,
      ctx.continuation?.text
    );
    await exec(ctx.speech ?? 'speech', args);
  } finally {
    if (contPath) {
      await (deps.unlink ?? fs.unlink)(contPath).catch(() => {});
    }
  }
  return outPath;
}

/** Run the full script manifest with retry + QA + optional v5 continuation. */
export async function runBatch(manifestPath, opts = {}, deps = {}) {
  const readFile = deps.readFile ?? fs.readFile;
  const writeFile = deps.writeFile ?? fs.writeFile;
  const copyFile = deps.copyFile ?? fs.copyFile;
  const mkdir = deps.mkdir ?? fs.mkdir;
  const audit = deps.auditTake ?? auditTake;

  const rawManifest = (await readFile(manifestPath, 'utf8')).replace(/^\uFEFF/, '');
  const manifest = validateScriptManifest(JSON.parse(rawManifest));
  const baseDir = path.dirname(path.resolve(manifestPath));
  const outDir = path.resolve(opts.outDir);
  const candidatesDir = path.join(outDir, 'candidates');
  await mkdir(candidatesDir, { recursive: true });

  const defaults = manifest.defaults ?? {};
  const completed = new Map();
  const results = [];

  for (let i = 0; i < manifest.lines.length; i++) {
    const line = manifest.lines[i];
    const merged = { ...defaults, ...line };
    const maxRetries = Math.max(1, Number(opts.maxRetries ?? merged.max_retries ?? 3));
    const baseSeed = Number(merged.seed ?? 100 + i * 10);
    const asr = opts.asr ?? merged.asr ?? 'off';
    const doAudit = opts.audit !== false;

    let continuation = null;
    if (merged.continue_from) {
      const prev = completed.get(merged.continue_from);
      if (!prev) {
        throw new Error(
          `Line "${merged.id}" references continue_from="${merged.continue_from}", which has not been generated yet`
        );
      }
      const maxSec = Number(merged.continuation_max_sec ?? 12);
      continuation = {
        wavBuffer: buildContinuationWav(await readFile(prev.file), maxSec),
        text: prev.text,
      };
    }

    const attempts = [];
    let winner = null;
    for (let attempt = 0; attempt < maxRetries; attempt++) {
      const seed = baseSeed + attempt;
      const candPath = path.join(candidatesDir, `${merged.id}_s${seed}.wav`);
      await synthesizeAttempt(
        merged,
        seed,
        candPath,
        { server: opts.server, speech: opts.speech, baseDir, continuation },
        deps
      );

      if (!doAudit) {
        winner = { seed, file: candPath, ok: true, issues: [], audit: null };
        attempts.push(winner);
        break;
      }

      const qa = await audit(
        candPath,
        {
          asr,
          speech: opts.speech,
          expected: merged.nonverbal ? '' : (merged.expected ?? merged.text),
          nonverbal: Boolean(merged.nonverbal),
          tailCheck: merged.tail_check !== false,
          minCoverage: merged.min_coverage ?? 0.7,
        },
        deps
      );
      const record = { seed, file: candPath, ok: qa.ok, issues: qa.issues, audit: qa };
      attempts.push(record);
      if (qa.ok) {
        winner = record;
        break;
      }
    }

    const chosen = winner ?? attempts[attempts.length - 1];
    const finalPath = path.join(outDir, `${merged.id}.wav`);
    await copyFile(chosen.file, finalPath);

    const entry = {
      id: merged.id,
      file: finalPath,
      text: merged.text,
      seed: chosen.seed,
      ok: chosen.ok,
      attempts: attempts.length,
      issues: chosen.issues,
    };
    completed.set(merged.id, entry);
    results.push(entry);
  }

  const summary = {
    manifest: manifestPath,
    outDir,
    passed: results.filter((r) => r.ok).length,
    total: results.length,
    lines: results,
  };
  await writeFile(
    path.join(outDir, 'summary.json'),
    `${JSON.stringify(summary, null, 2)}\n`,
    'utf8'
  );
  return summary;
}

export async function main(argv, deps = {}) {
  const { flags, positionals } = parseArgs(argv, {
    booleans: ['audit', 'json', 'help'],
    defaults: { speech: 'speech', audit: true },
  });
  const log = deps.log ?? console.log;
  if (flags.help || positionals.length === 0 || !flags['out-dir']) {
    log(USAGE.trimEnd());
    return flags.help ? 0 : 2;
  }

  const summary = await runBatch(
    positionals[0],
    {
      outDir: flags['out-dir'],
      server: flags.server,
      speech: flags.speech,
      asr: flags.asr,
      maxRetries: flags['max-retries'] !== undefined ? Number(flags['max-retries']) : undefined,
      audit: flags.audit !== false,
    },
    deps
  );

  log(
    flags.json
      ? JSON.stringify(summary, null, 2)
      : `Synthesized ${summary.total} line(s) into ${summary.outDir} (${summary.passed}/${summary.total} passed QA)`
  );
  return summary.passed === summary.total ? 0 : 1;
}

/* c8 ignore start -- CLI bootstrap */
runIfMain(import.meta.url, async (argv) => {
  const code = await main(argv);
  if (code !== 0) process.exit(code);
});
/* c8 ignore stop */
