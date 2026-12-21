#!/usr/bin/env node
/**
 * Audit Japanese TTS and ASMR takes for clipping, silence, Irodori 50 ms tail cut-offs,
 * dropped words, and non-verbal ASMR SFX leaks (via speech.cpp Haas-ja-v1.5 or Qwen3-ASR).
 */

import fs from 'node:fs/promises';
import path from 'node:path';
import { execFileAsync, parseArgs, runIfMain } from './lib/cli.mjs';
import { analyzeAudio, parseWav } from './lib/wav.mjs';

const USAGE = `Usage: node scripts/audit-take.mjs <file.wav|dir> [options]

Options:
  --asr <model|off>      Run speech.cpp ASR (e.g. haas-ja-v1.5, qwen3-asr-0.6b, off)
  --speech <bin>         speech binary path (default: speech)
  --expected <text>      Expected spoken text (enables ASR coverage check)
  --nonverbal            Flag any non-empty ASR output as a vocalized SFX leak
  --min-coverage <0-1>   Minimum expected-character coverage (default: 0.7)
  --tail-threshold <dB>  Minimum 50 ms tail RMS drop in dB (default: 35)
  --no-tail-check        Skip the Irodori tail cut-off check (use for Drama 3)
  --min-rms <dB>         Flag takes quieter than this RMS dBFS (default: -55)
  --json                 Print machine-readable JSON output
  -h, --help             Show this help
`;

/** Strip TTS tags, punctuation, and whitespace; fold katakana to hiragana for fair comparison. */
export function normalizeJa(text) {
  if (!text) return '';
  const stripped = String(text)
    .replace(/<\|[^|]*\|>/g, '')
    .replace(/<\/?[a-zA-Z][^>]*>/g, '')
    .replace(/\[[^\]]*\]/g, '')
    .replace(/[\s\p{P}\p{S}ー〜～…・]/gu, '')
    .toLowerCase();
  let out = '';
  for (const ch of stripped) {
    const code = ch.codePointAt(0);
    // Katakana U+30A1..U+30F6 -> Hiragana U+3041..U+3096
    if (code >= 0x30a1 && code <= 0x30f6) {
      out += String.fromCodePoint(code - 0x60);
    } else {
      out += ch;
    }
  }
  return out;
}

/**
 * Evaluate ASR transcript against either expected spoken text or non-verbal silence rules.
 * Uses multiset character coverage so minor kanji/kana spelling variants do not cause hard crashes
 * while dropped words and cut endings are flagged reliably.
 */
export function checkTranscript(expected, heard, opts = {}) {
  const normHeard = normalizeJa(heard);
  if (opts.nonverbal) {
    const leaked = normHeard.length > 0;
    return {
      mode: 'nonverbal',
      passed: !leaked,
      heard: String(heard ?? '').trim(),
      normalizedHeard: normHeard,
      coverage: leaked ? 0 : 1,
      issue: leaked ? `non-verbal leak detected by ASR: "${String(heard).trim()}"` : null,
    };
  }

  const normExpected = normalizeJa(expected);
  if (!normExpected) {
    return {
      mode: 'transcribe',
      passed: true,
      heard: String(heard ?? '').trim(),
      normalizedHeard: normHeard,
      coverage: 1,
      issue: null,
    };
  }

  const counts = new Map();
  for (const ch of normHeard) counts.set(ch, (counts.get(ch) ?? 0) + 1);
  let matched = 0;
  for (const ch of normExpected) {
    const left = counts.get(ch) ?? 0;
    if (left > 0) {
      matched++;
      counts.set(ch, left - 1);
    }
  }
  const coverage = matched / normExpected.length;
  const minCoverage = opts.minCoverage ?? 0.7;
  const passed = coverage >= minCoverage;
  return {
    mode: 'expected',
    passed,
    expected: String(expected).trim(),
    heard: String(heard ?? '').trim(),
    normalizedExpected: normExpected,
    normalizedHeard: normHeard,
    coverage: Number(coverage.toFixed(3)),
    minCoverage,
    issue: passed
      ? null
      : `ASR coverage ${(coverage * 100).toFixed(1)}% < ${(minCoverage * 100).toFixed(0)}% (heard: "${String(heard).trim()}")`,
  };
}

/** Run `speech asr <model> <filePath>` via UTF-8 safe execFile. */
export async function runAsr(filePath, opts = {}, deps = {}) {
  const exec = deps.execFile ?? execFileAsync;
  const speechBin = opts.speech ?? 'speech';
  const model = opts.asrModel ?? 'haas-ja-v1.5';
  const { stdout } = await exec(speechBin, ['asr', model, filePath]);
  return stdout.trim();
}

/** Audit a single WAV file for audio quality and optional ASR transcript accuracy / SFX leaks. */
export async function auditTake(filePath, opts = {}, deps = {}) {
  const readFile = deps.readFile ?? fs.readFile;
  const buf = await readFile(filePath);
  const wav = parseWav(buf);
  const tailThresholdDb = opts.tailThresholdDb ?? 35;
  const minRmsDb = opts.minRmsDb ?? -55;
  const tailCheckEnabled = opts.tailCheck !== false;

  const stats = analyzeAudio(wav.samples, wav.sampleRate, { tailThresholdDb });
  const issues = [];

  if (stats.durationSec < 0.1) {
    issues.push(`audio too short (${stats.durationSec.toFixed(3)} s)`);
  }
  if (stats.rmsDb < minRmsDb) {
    issues.push(`audio near silent (rms ${stats.rmsDb.toFixed(1)} dBFS < ${minRmsDb} dBFS)`);
  }
  if (stats.clippedSamples > 0) {
    issues.push(`clipping detected (${stats.clippedSamples} full-scale samples)`);
  }
  if (tailCheckEnabled && !stats.tailCheck.passed) {
    issues.push(
      `possible cut-off tail (last 50 ms frame only ${stats.tailCheck.dropDb.toFixed(1)} dB below peak frame; need >= ${tailThresholdDb} dB)`
    );
  }

  let asr = null;
  const shouldRunAsr = opts.asr !== 'off' && Boolean(opts.asr || opts.expected || opts.nonverbal);
  if (shouldRunAsr) {
    const asrModel = opts.asr || 'haas-ja-v1.5';
    const heard = await runAsr(filePath, { speech: opts.speech, asrModel }, deps);
    asr = checkTranscript(opts.expected ?? '', heard, {
      nonverbal: Boolean(opts.nonverbal),
      minCoverage: opts.minCoverage ?? 0.7,
    });
    asr.model = asrModel;
    if (!asr.passed && asr.issue) issues.push(asr.issue);
  }

  return {
    file: filePath,
    ok: issues.length === 0,
    issues,
    audio: {
      sampleRate: wav.sampleRate,
      durationSec: Number(stats.durationSec.toFixed(3)),
      peakDb: Number(stats.peakDb.toFixed(2)),
      rmsDb: Number(stats.rmsDb.toFixed(2)),
      clippedSamples: stats.clippedSamples,
      tailDropDb: Number(stats.tailCheck.dropDb.toFixed(2)),
      tailChecked: tailCheckEnabled,
    },
    ...(asr ? { asr } : {}),
  };
}

/** Audit either a single WAV file or every `.wav` file inside a directory (sorted). */
export async function auditTarget(targetPath, opts = {}, deps = {}) {
  const statFn = deps.stat ?? fs.stat;
  const readdirFn = deps.readdir ?? fs.readdir;
  const info = await statFn(targetPath);

  if (!info.isDirectory()) {
    return [await auditTake(targetPath, opts, deps)];
  }
  const entries = (await readdirFn(targetPath))
    .filter((name) => name.toLowerCase().endsWith('.wav'))
    .sort();
  if (entries.length === 0) {
    throw new Error(`No .wav files found in ${targetPath}`);
  }
  const results = [];
  for (const name of entries) {
    results.push(await auditTake(path.join(targetPath, name), opts, deps));
  }
  return results;
}

/** Format audit results as a concise human-readable table. */
export function formatAuditReport(results) {
  const lines = [];
  for (const r of results) {
    const badge = r.ok ? 'PASS' : 'FAIL';
    const base = path.basename(r.file);
    const meta = `${r.audio.durationSec.toFixed(2)}s peak=${r.audio.peakDb.toFixed(1)}dB rms=${r.audio.rmsDb.toFixed(1)}dB tailDrop=${r.audio.tailDropDb.toFixed(1)}dB`;
    const asrPart = r.asr ? ` asr="${r.asr.heard}"` : '';
    lines.push(`[${badge}] ${base}  ${meta}${asrPart}`);
    for (const issue of r.issues) lines.push(`       - ${issue}`);
  }
  const passed = results.filter((r) => r.ok).length;
  lines.push(`Summary: ${passed}/${results.length} passed`);
  return lines.join('\n');
}

export async function main(argv, deps = {}) {
  const { flags, positionals } = parseArgs(argv, {
    booleans: ['nonverbal', 'tail-check', 'json', 'help'],
    defaults: { speech: 'speech', 'tail-check': true },
  });
  if (flags.help || positionals.length === 0) {
    (deps.log ?? console.log)(USAGE.trimEnd());
    return flags.help ? 0 : 2;
  }

  const opts = {
    asr: flags.asr,
    speech: flags.speech,
    expected: flags.expected,
    nonverbal: Boolean(flags.nonverbal),
    minCoverage: flags['min-coverage'] !== undefined ? Number(flags['min-coverage']) : 0.7,
    tailThresholdDb: flags['tail-threshold'] !== undefined ? Number(flags['tail-threshold']) : 35,
    tailCheck: flags['tail-check'] !== false,
    minRmsDb: flags['min-rms'] !== undefined ? Number(flags['min-rms']) : -55,
  };

  const results = await auditTarget(positionals[0], opts, deps);
  const output = flags.json
    ? JSON.stringify(results.length === 1 ? results[0] : results, null, 2)
    : formatAuditReport(results);
  (deps.log ?? console.log)(output);
  return results.every((r) => r.ok) ? 0 : 1;
}

/* c8 ignore start -- CLI bootstrap */
runIfMain(import.meta.url, async (argv) => {
  const code = await main(argv);
  if (code !== 0) process.exit(code);
});
/* c8 ignore stop */
