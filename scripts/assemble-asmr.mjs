#!/usr/bin/env node
/**
 * Assemble multiple Japanese TTS / ASMR takes into a single seamless WAV master
 * with cosine fades, raised-cosine crossfades, soft-knee limiting, and a timestamped timeline JSON.
 */

import fs from 'node:fs/promises';
import path from 'node:path';
import { parseArgs, runIfMain } from './lib/cli.mjs';
import { analyzeAudio, encodeWav, mixTimeline, parseWav } from './lib/wav.mjs';

const USAGE = `Usage: node scripts/assemble-asmr.mjs <manifest.json> --out <master.wav> [options]

Options:
  --out <FILE>           Output master WAV path (required)
  --timeline <FILE>      Optional JSON file for clip start/end timestamps and master stats
  --sample-rate <HZ>     Override manifest sample_rate (default: manifest value or 48000)
  --soft-knee <0-1>      Override master soft-knee limiter threshold (e.g. 0.78)
  --json                 Print machine-readable JSON summary
  -h, --help             Show this help
`;

/** Validate an assembly manifest object before touching any audio files. */
export function validateManifest(manifest) {
  if (!manifest || typeof manifest !== 'object') {
    throw new Error('Manifest must be a JSON object');
  }
  if (!Array.isArray(manifest.clips) || manifest.clips.length === 0) {
    throw new Error('Manifest must contain a non-empty "clips" array');
  }
  for (let i = 0; i < manifest.clips.length; i++) {
    const clip = manifest.clips[i];
    if (!clip || typeof clip.file !== 'string' || !clip.file.trim()) {
      throw new Error(`clips[${i}] must have a non-empty "file" string`);
    }
    if (clip.gap_ms !== undefined && clip.crossfade_ms !== undefined && clip.crossfade_ms > 0) {
      throw new Error(
        `clips[${i}] (${clip.id ?? clip.file}): set either gap_ms or crossfade_ms, not both`
      );
    }
  }
  return manifest;
}

/** Assemble a timeline manifest into a master WAV buffer, timeline array, and master audio metrics. */
export async function assembleAsmr(manifestPath, opts = {}, deps = {}) {
  const readFile = deps.readFile ?? fs.readFile;
  const writeFile = deps.writeFile ?? fs.writeFile;
  const mkdir = deps.mkdir ?? fs.mkdir;

  const raw = (await readFile(manifestPath, 'utf8')).replace(/^\uFEFF/, '');
  const manifest = validateManifest(JSON.parse(raw));
  const baseDir = path.dirname(path.resolve(manifestPath));
  const targetRate = Number(opts.sampleRate ?? manifest.sample_rate ?? 48000);
  const masterSoftKnee = opts.softKnee !== undefined ? Number(opts.softKnee) : manifest.soft_knee;

  const loadedClips = [];
  for (let i = 0; i < manifest.clips.length; i++) {
    const entry = manifest.clips[i];
    const resolved = path.resolve(baseDir, entry.file);
    const wav = parseWav(await readFile(resolved));
    loadedClips.push({
      id: entry.id ?? path.parse(entry.file).name,
      file: entry.file,
      samples: wav.samples,
      sampleRate: wav.sampleRate,
      gapMs: entry.gap_ms ?? 0,
      crossfadeMs: entry.crossfade_ms ?? 0,
      gainDb: entry.gain_db ?? 0,
      fadeInMs: entry.fade_in_ms ?? 0,
      fadeOutMs: entry.fade_out_ms ?? 0,
      softKnee: entry.soft_knee,
    });
  }

  const { samples, timeline } = mixTimeline(loadedClips, targetRate, { softKnee: masterSoftKnee });
  const wavBuf = encodeWav(samples, targetRate);
  const stats = analyzeAudio(samples, targetRate);

  const summary = {
    out: opts.out,
    sampleRate: targetRate,
    durationSec: Number(stats.durationSec.toFixed(3)),
    peakDb: Number(stats.peakDb.toFixed(2)),
    rmsDb: Number(stats.rmsDb.toFixed(2)),
    clippedSamples: stats.clippedSamples,
    clips: timeline,
  };

  if (opts.out) {
    await mkdir(path.dirname(path.resolve(opts.out)), { recursive: true });
    await writeFile(opts.out, wavBuf);
  }
  if (opts.timeline) {
    await mkdir(path.dirname(path.resolve(opts.timeline)), { recursive: true });
    await writeFile(opts.timeline, `${JSON.stringify(summary, null, 2)}\n`, 'utf8');
  }

  return summary;
}

export async function main(argv, deps = {}) {
  const { flags, positionals } = parseArgs(argv, {
    booleans: ['json', 'help'],
  });
  const log = deps.log ?? console.log;
  if (flags.help || positionals.length === 0 || !flags.out) {
    log(USAGE.trimEnd());
    return flags.help ? 0 : 2;
  }

  const summary = await assembleAsmr(
    positionals[0],
    {
      out: flags.out,
      timeline: flags.timeline,
      sampleRate: flags['sample-rate'] !== undefined ? Number(flags['sample-rate']) : undefined,
      softKnee: flags['soft-knee'] !== undefined ? Number(flags['soft-knee']) : undefined,
    },
    deps
  );

  log(
    flags.json
      ? JSON.stringify(summary, null, 2)
      : `Wrote ${summary.out} (${summary.durationSec}s, ${summary.sampleRate} Hz, peak=${summary.peakDb} dB, clips=${summary.clips.length})`
  );
  return 0;
}

/* c8 ignore start -- CLI bootstrap */
runIfMain(import.meta.url, async (argv) => {
  const code = await main(argv);
  if (code !== 0) process.exit(code);
});
/* c8 ignore stop */
