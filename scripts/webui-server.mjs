#!/usr/bin/env node
/**
 * Zero-dependency HTTP server for the Chinese + Hybrid ASMR Audio Studio WebUI.
 * Orchestrates cloud-GPU Drama-3, Irodori-TTS v5 ear-licking SFX, ElevenLabs cloud TTS,
 * voice cloning/building, bilingual take QA, and binaural stereo mastering.
 */

import fs from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { assembleAsmr } from './assemble-asmr.mjs';
import { auditTake } from './audit-take.mjs';
import { runBatch, synthesizeAttempt } from './batch-tts.mjs';
import { execFileAsync, parseArgs, runIfMain } from './lib/cli.mjs';
import {
  DEFAULT_ELEVENLABS_BASE_URL,
  ELEVENLABS_MODELS,
  getElevenLabsSubscription,
  listElevenLabsVoices,
  maskApiKey,
} from './lib/elevenlabs.mjs';
import { ASMR_TAG_PRESETS, getEngineProfile, resolveEngine } from './lib/engines.mjs';
import { detectLanguage } from './lib/text-norm.mjs';
import { parseWav } from './lib/wav.mjs';
import { detectSpans, makeVoice } from './make-voice.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_REPO_ROOT = path.resolve(__dirname, '..');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.wav': 'audio/wav',
  '.mp3': 'audio/mpeg',
  '.svg': 'image/svg+xml',
  '.md': 'text/markdown; charset=utf-8',
};

const MAX_JSON_BYTES = 2 * 1024 * 1024;
const MAX_UPLOAD_BYTES = 50 * 1024 * 1024;

const SCRIPT_PRESETS = [
  {
    id: 'zh-hybrid',
    label: '中文哄睡 + Irodori 舔耳混合',
    description: 'Drama-3 中文贴耳低语 + Irodori v5 纯口腔音 SFX（双耳左右切换）',
    lines: [
      {
        id: '01_welcome',
        engine: 'drama3',
        model: 'drama-3',
        voice: 'none',
        text: '[轻声贴耳][whispering] 欢迎回来……[soft inhale] 今天累坏了吧？把耳机戴好，慢慢闭上眼睛。',
        seed: 42,
        pan: -0.35,
        gap_ms: 300,
        gain_db: 0,
      },
      {
        id: '02_ear_lick_left',
        engine: 'irodori',
        model: 'irodori-tts-v5',
        voice: 'none',
        text: ASMR_TAG_PRESETS.irodori[2].text,
        cfg_scale_tag: 8.1,
        cfg_scale_speaker: 3.1,
        nonverbal: true,
        tail_check: false,
        seed: 200,
        pan: -0.85,
        pan_end: 0.75,
        crossfade_ms: 40,
        gain_db: 1.5,
      },
      {
        id: '03_sleep_close',
        engine: 'drama3',
        model: 'drama-3',
        voice: 'none',
        text: '[气声低语] <whisper>三、二、一……</whisper>[long pause]<soft>什么都不用想了，晚安。</soft>',
        seed: 300,
        pan: 0.35,
        gap_ms: 600,
        gain_db: 0,
      },
    ],
  },
  {
    id: 'zh-drama3',
    label: '纯 Drama-3 中文晚安耳语',
    description: '全程 44.1 kHz Drama-3，适合 24GB/32GB 云端显卡单卡运行',
    lines: [
      {
        id: '01_intro',
        engine: 'drama3',
        model: 'drama-3',
        voice: 'none',
        text: '[轻声贴耳][breathy sigh] 呼……已经这么晚了，还在看手机吗？',
        seed: 101,
        pan: -0.25,
        gap_ms: 450,
      },
      {
        id: '02_comfort',
        engine: 'drama3',
        model: 'drama-3',
        voice: 'none',
        text: '[轻叹] 把今天的烦恼先放在一边吧，我就在你耳边陪着你。',
        seed: 102,
        pan: 0.25,
        gap_ms: 800,
      },
      {
        id: '03_countdown',
        engine: 'drama3',
        model: 'drama-3',
        voice: 'none',
        text: '<whisper>慢慢呼吸……五、四、三、二、一……晚安，好梦。</whisper>',
        seed: 103,
        pan: 0,
        gap_ms: 1000,
      },
    ],
  },
  {
    id: 'zh-elevenlabs',
    label: 'ElevenLabs 云端中文耳语',
    description: '使用 Eleven v3/v4 音频标签生成，无需本地显卡',
    lines: [
      {
        id: '01_el_greet',
        engine: 'elevenlabs',
        model_id: 'eleven_v3',
        voice: '',
        text: '[whispers] 嘿，听得见吗？[softly] 我把音量调得很轻很轻。',
        stability: 0.45,
        similarity_boost: 0.75,
        seed: 11,
        pan: -0.4,
        gap_ms: 450,
      },
      {
        id: '02_el_night',
        engine: 'elevenlabs',
        model_id: 'eleven_v3',
        voice: '',
        text: '[sighs] 放松肩膀，跟着我一起慢慢呼气。[long pause][whispering] 晚安。',
        stability: 0.4,
        similarity_boost: 0.75,
        seed: 12,
        pan: 0.4,
        gap_ms: 700,
      },
    ],
  },
];

const USAGE = `Usage: node scripts/webui-server.mjs [options]

Options:
  --host <HOST>              Bind address (default: 127.0.0.1)
  --port <PORT>              Listen port (default: 3000)
  --drama-server <URL>       Drama-3 HTTP endpoint (default: http://127.0.0.1:8201)
  --irodori-server <URL>     Irodori v5 HTTP endpoint (default: http://127.0.0.1:8202)
  --asr-server <URL>         Optional ASR HTTP endpoint (e.g. http://127.0.0.1:8203)
  --speech <BIN>             speech binary path (default: speech)
  --ffmpeg <BIN>             ffmpeg binary path (default: ffmpeg)
  --work-dir <DIR>           Workspace directory for generated audio (default: work/studio)
  --voices-dir <DIR>         Directory containing .voice.gguf files (default: voices)
  -h, --help                 Show this help
`;

/** Resolve `relPath` strictly inside `rootDir`; throw if traversal escapes root. */
export function resolveSafePath(rootDir, relPath) {
  const root = path.resolve(rootDir);
  const cleaned = String(relPath ?? '').replace(/^\/+/, '');
  const resolved = path.resolve(root, cleaned);
  if (resolved !== root && !resolved.startsWith(root + path.sep)) {
    const err = new Error('Path traversal rejected');
    err.statusCode = 403;
    throw err;
  }
  return resolved;
}

function sanitizeId(raw, fallback = 'clip') {
  const cleaned = String(raw ?? '')
    .trim()
    .replace(/[^a-zA-Z0-9._-]+/g, '_')
    .replace(/^\.+|\.+$/g, '');
  return cleaned || fallback;
}

function sendJson(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

async function readJsonBody(req, maxBytes = MAX_JSON_BYTES) {
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    total += chunk.length;
    if (total > maxBytes) {
      const err = new Error(`Request body exceeded ${maxBytes} bytes`);
      err.statusCode = 413;
      throw err;
    }
    chunks.push(chunk);
  }
  if (chunks.length === 0) return {};
  try {
    return JSON.parse(Buffer.concat(chunks, total).toString('utf8'));
  } catch {
    const err = new Error('Invalid JSON request body');
    err.statusCode = 400;
    throw err;
  }
}

function toPublicConfig(cfg) {
  return {
    dramaServer: cfg.dramaServer,
    irodoriServer: cfg.irodoriServer,
    asrServer: cfg.asrServer,
    speechBin: cfg.speechBin,
    ffmpegBin: cfg.ffmpegBin,
    elevenLabsBaseUrl: cfg.elevenLabsBaseUrl,
    elevenLabsOutputFormat: cfg.elevenLabsOutputFormat,
    elevenLabsConfigured: Boolean(cfg.elevenLabsApiKey),
    elevenLabsKeyHint: maskApiKey(cfg.elevenLabsApiKey),
  };
}

function toFileUrl(workDir, absPath) {
  if (!absPath) return null;
  const rel = path.relative(path.resolve(workDir), path.resolve(absPath)).replace(/\\/g, '/');
  return `/api/files/${rel.split('/').map(encodeURIComponent).join('/')}`;
}

async function probeHttpModelServer(url, fetchFn) {
  if (!url) return { ok: false, configured: false, models: [] };
  const target = `${url.replace(/\/$/, '')}/v1/models`;
  try {
    const res = await fetchFn(target, { signal: AbortSignal.timeout(2000) });
    if (!res.ok) return { ok: false, configured: true, status: res.status, models: [] };
    const data = await res.json();
    const models = Array.isArray(data?.data) ? data.data.map((m) => m.id ?? String(m)) : [];
    return { ok: true, configured: true, models };
  } catch (err) {
    return { ok: false, configured: true, error: err.message, models: [] };
  }
}

async function probeBinary(bin, flag, exec) {
  try {
    const { stdout } = await exec(bin, [flag], { timeout: 3000 });
    return { ok: true, version: stdout.split(/\r?\n/)[0].trim() };
  } catch {
    return { ok: false, version: null };
  }
}

async function scanVoiceFiles(rootDir, readdirFn) {
  const out = [];
  async function walk(dir) {
    let entries;
    try {
      entries = await readdirFn(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        await walk(full);
      } else if (entry.name.toLowerCase().endsWith('.voice.gguf')) {
        const rel = path.relative(rootDir, full).replace(/\\/g, '/');
        const engineHint = /irodori/i.test(rel)
          ? 'irodori'
          : /drama/i.test(rel)
            ? 'drama3'
            : 'other';
        out.push({
          name: entry.name.replace(/\.voice\.gguf$/i, ''),
          file: rel,
          path: full,
          engine: engineHint,
        });
      }
    }
  }
  await walk(rootDir);
  return out.sort((a, b) => a.file.localeCompare(b.file));
}

/** Create an http.Server instance serving the ASMR Studio WebUI and JSON API. */
export function createStudioServer(initialConfig = {}, deps = {}) {
  const repoRoot = path.resolve(initialConfig.repoRoot ?? DEFAULT_REPO_ROOT);
  const webuiDir = path.resolve(initialConfig.webuiDir ?? path.join(repoRoot, 'webui'));
  const docsDir = path.resolve(initialConfig.docsDir ?? path.join(repoRoot, 'docs'));
  const workDir = path.resolve(initialConfig.workDir ?? path.join(repoRoot, 'work/studio'));
  const voicesDir = path.resolve(initialConfig.voicesDir ?? path.join(repoRoot, 'voices'));

  const cfg = {
    dramaServer: initialConfig.dramaServer ?? process.env.DRAMA_SERVER ?? 'http://127.0.0.1:8201',
    irodoriServer:
      initialConfig.irodoriServer ?? process.env.IRODORI_SERVER ?? 'http://127.0.0.1:8202',
    asrServer: initialConfig.asrServer ?? process.env.ASR_SERVER ?? '',
    speechBin: initialConfig.speechBin ?? process.env.SPEECH_BIN ?? 'speech',
    ffmpegBin: initialConfig.ffmpegBin ?? process.env.FFMPEG_BIN ?? 'ffmpeg',
    elevenLabsApiKey: initialConfig.elevenLabsApiKey ?? process.env.ELEVENLABS_API_KEY ?? '',
    elevenLabsBaseUrl:
      initialConfig.elevenLabsBaseUrl ??
      process.env.ELEVENLABS_BASE_URL ??
      DEFAULT_ELEVENLABS_BASE_URL,
    elevenLabsOutputFormat:
      initialConfig.elevenLabsOutputFormat ?? process.env.ELEVENLABS_OUTPUT_FORMAT ?? 'auto',
  };

  const fetchFn = deps.fetch ?? globalThis.fetch;
  const exec = deps.execFile ?? execFileAsync;
  const readFile = deps.readFile ?? fs.readFile;
  const writeFile = deps.writeFile ?? fs.writeFile;
  const mkdir = deps.mkdir ?? fs.mkdir;
  const readdir = deps.readdir ?? fs.readdir;
  const copyFile = deps.copyFile ?? fs.copyFile;
  const synthFn = deps.synthesizeAttempt ?? synthesizeAttempt;
  const batchFn = deps.runBatch ?? runBatch;
  const auditFn = deps.auditTake ?? auditTake;
  const assembleFn = deps.assembleAsmr ?? assembleAsmr;
  const makeVoiceFn = deps.makeVoice ?? makeVoice;
  const detectSpansFn = deps.detectSpans ?? detectSpans;
  const listElVoices = deps.listElevenLabsVoices ?? listElevenLabsVoices;
  const getElSub = deps.getElevenLabsSubscription ?? getElevenLabsSubscription;

  const jobs = new Map();
  let jobCounter = 0;

  async function handleRequest(req, res) {
    const parsedUrl = new URL(req.url ?? '/', 'http://127.0.0.1');
    const pathname = decodeURIComponent(parsedUrl.pathname);
    const method = (req.method ?? 'GET').toUpperCase();

    if (method === 'GET' && pathname === '/api/config') {
      return sendJson(res, 200, toPublicConfig(cfg));
    }

    if (method === 'POST' && pathname === '/api/config') {
      const body = await readJsonBody(req);
      for (const field of [
        'dramaServer',
        'irodoriServer',
        'asrServer',
        'speechBin',
        'ffmpegBin',
        'elevenLabsBaseUrl',
        'elevenLabsOutputFormat',
      ]) {
        if (typeof body[field] === 'string') cfg[field] = body[field].trim();
      }
      if (body.clearElevenLabsApiKey === true) {
        cfg.elevenLabsApiKey = '';
      } else if (typeof body.elevenLabsApiKey === 'string' && body.elevenLabsApiKey.trim()) {
        cfg.elevenLabsApiKey = body.elevenLabsApiKey.trim();
      }
      return sendJson(res, 200, toPublicConfig(cfg));
    }

    if (method === 'GET' && pathname === '/api/health') {
      const [drama, irodori, asr, speech, ffmpeg] = await Promise.all([
        probeHttpModelServer(cfg.dramaServer, fetchFn),
        probeHttpModelServer(cfg.irodoriServer, fetchFn),
        probeHttpModelServer(cfg.asrServer, fetchFn),
        probeBinary(cfg.speechBin, '--version', exec),
        probeBinary(cfg.ffmpegBin, '-version', exec),
      ]);
      let elevenlabs = { ok: false, configured: Boolean(cfg.elevenLabsApiKey) };
      if (cfg.elevenLabsApiKey) {
        try {
          const sub = await getElSub(
            { apiKey: cfg.elevenLabsApiKey, baseUrl: cfg.elevenLabsBaseUrl },
            { fetch: fetchFn }
          );
          elevenlabs = { ok: true, configured: true, ...sub };
        } catch (err) {
          elevenlabs = { ok: false, configured: true, error: err.message };
        }
      }
      return sendJson(res, 200, { drama, irodori, asr, speech, ffmpeg, elevenlabs });
    }

    if (method === 'GET' && pathname === '/api/presets') {
      return sendJson(res, 200, {
        scripts: SCRIPT_PRESETS,
        tags: ASMR_TAG_PRESETS,
        elevenLabsModels: ELEVENLABS_MODELS,
      });
    }

    if (method === 'GET' && pathname === '/api/voices') {
      const local = await scanVoiceFiles(voicesDir, readdir);
      return sendJson(res, 200, { local });
    }

    if (method === 'GET' && pathname === '/api/elevenlabs/voices') {
      if (!cfg.elevenLabsApiKey) {
        return sendJson(res, 400, { error: '请先在设置中配置 ElevenLabs API Key' });
      }
      const data = await listElVoices(
        { apiKey: cfg.elevenLabsApiKey, baseUrl: cfg.elevenLabsBaseUrl },
        { fetch: fetchFn }
      );
      return sendJson(res, 200, data);
    }

    if (method === 'POST' && pathname === '/api/uploads/wav') {
      const body = await readJsonBody(req, MAX_UPLOAD_BYTES);
      const safeName = sanitizeId(body.filename, 'upload.wav');
      const fileName = safeName.toLowerCase().endsWith('.wav') ? safeName : `${safeName}.wav`;
      const wavBuf = Buffer.from(String(body.dataBase64 ?? ''), 'base64');
      const parsed = parseWav(wavBuf);
      const kind = body.kind === 'bed' ? 'bed' : 'reference';
      const dir = path.join(workDir, 'uploads', kind);
      await mkdir(dir, { recursive: true });
      const target = path.join(dir, fileName);
      await writeFile(target, wavBuf);
      return sendJson(res, 200, {
        path: target,
        relPath: path.relative(workDir, target).replace(/\\/g, '/'),
        durationSec: Number(parsed.durationSec.toFixed(3)),
        sampleRate: parsed.sampleRate,
        channels: parsed.numChannels,
        audioUrl: toFileUrl(workDir, target),
      });
    }

    if (method === 'POST' && pathname === '/api/voices/detect-spans') {
      const body = await readJsonBody(req);
      const target = resolveSafePath(path.join(workDir, 'uploads'), body.relPath);
      const resData = await detectSpansFn(
        target,
        {
          ffmpeg: cfg.ffmpegBin,
          minSec: Number(body.minSec ?? 10),
          maxSec: Number(body.maxSec ?? 15),
        },
        deps
      );
      return sendJson(res, 200, resData);
    }

    if (method === 'POST' && pathname === '/api/voices/build') {
      const body = await readJsonBody(req);
      const targetEngine = body.engine === 'irodori' ? 'irodori' : 'drama3';
      const voiceName = sanitizeId(body.name, 'custom_voice');
      const model = body.model || (targetEngine === 'irodori' ? 'irodori-tts-v5' : 'drama-3');
      const refPath = resolveSafePath(path.join(workDir, 'uploads'), body.relPath);
      const outPath = path.join(voicesDir, targetEngine, `${voiceName}.voice.gguf`);
      const manualTranscript = String(body.transcript ?? '').trim();
      const result = await makeVoiceFn(
        {
          model,
          out: outPath,
          inputs: [refPath],
          transcripts: manualTranscript ? [manualTranscript] : [],
          autoTranscript: !manualTranscript && targetEngine === 'drama3',
          lang: targetEngine === 'drama3' ? 'zh' : 'ja',
          speech: cfg.speechBin,
        },
        deps
      );
      return sendJson(res, 200, {
        ...result,
        voiceFile: path.relative(voicesDir, outPath).replace(/\\/g, '/'),
      });
    }

    if (method === 'POST' && pathname === '/api/synthesize/line') {
      const line = await readJsonBody(req);
      if (!line.text || !String(line.text).trim()) {
        return sendJson(res, 400, { error: 'text 不能为空' });
      }
      const id = sanitizeId(line.id, 'line');
      const seed =
        Number.isInteger(Number(line.seed)) && Number(line.seed) >= 0 ? Number(line.seed) : 42;
      const engine = resolveEngine(line);
      const profile = getEngineProfile(engine);
      const takesDir = path.join(workDir, 'takes');
      await mkdir(takesDir, { recursive: true });
      const candPath = path.join(takesDir, `${id}_s${seed}.wav`);
      const finalPath = path.join(takesDir, `${id}.wav`);

      const synthRes = await synthFn(
        { ...line, id },
        seed,
        candPath,
        {
          dramaServer: cfg.dramaServer,
          irodoriServer: cfg.irodoriServer,
          speech: cfg.speechBin,
          ffmpeg: cfg.ffmpegBin,
          elevenLabsApiKey: cfg.elevenLabsApiKey,
          elevenLabsBaseUrl: cfg.elevenLabsBaseUrl,
          elevenLabsOutputFormat: cfg.elevenLabsOutputFormat,
          baseDir: repoRoot,
        },
        deps
      );

      let audit = null;
      if (line.runAudit !== false) {
        const detected = detectLanguage(line.text);
        const lang =
          line.lang ??
          (detected !== 'auto'
            ? detected
            : profile.defaultLang === 'auto'
              ? 'zh'
              : profile.defaultLang);
        audit = await auditFn(
          candPath,
          {
            lang,
            asr: line.asr ?? 'off',
            asrLang: line.asr_lang,
            asrPrompt: line.asr_prompt,
            asrServer: cfg.asrServer || undefined,
            speech: cfg.speechBin,
            expected: line.nonverbal ? '' : (line.expected ?? line.text),
            nonverbal: Boolean(line.nonverbal),
            tailCheck:
              line.tail_check !== undefined ? Boolean(line.tail_check) : profile.defaultTailCheck,
          },
          deps
        );
      }

      await copyFile(candPath, finalPath);
      const ok = synthRes.stop === 'complete' && (!audit || audit.ok);
      return sendJson(res, 200, {
        id,
        engine,
        seed,
        ok,
        stop: synthRes.stop,
        file: finalPath,
        relPath: path.relative(workDir, finalPath).replace(/\\/g, '/'),
        audioUrl: `${toFileUrl(workDir, finalPath)}?t=${Date.now()}`,
        characterCost: synthRes.characterCost ?? null,
        format: synthRes.format ?? null,
        audio: audit?.audio ?? null,
        asr: audit?.asr ?? null,
        issues: audit?.issues ?? [],
      });
    }

    if (method === 'POST' && pathname === '/api/synthesize/batch') {
      const body = await readJsonBody(req);
      if (!Array.isArray(body.lines) || body.lines.length === 0) {
        return sendJson(res, 400, { error: 'lines 必须是非空数组' });
      }
      const jobId = `job_${++jobCounter}_${Date.now()}`;
      const jobDir = path.join(workDir, 'jobs', jobId);
      const outDir = path.join(workDir, 'takes');
      await mkdir(jobDir, { recursive: true });
      const manifestPath = path.join(jobDir, 'script.json');
      await writeFile(
        manifestPath,
        `${JSON.stringify({ defaults: body.defaults ?? {}, lines: body.lines }, null, 2)}\n`,
        'utf8'
      );

      const job = {
        id: jobId,
        status: 'running',
        completedCount: 0,
        total: body.lines.length,
        lastLineId: null,
        summary: null,
        error: null,
      };
      jobs.set(jobId, job);

      batchFn(
        manifestPath,
        {
          outDir,
          dramaServer: cfg.dramaServer,
          irodoriServer: cfg.irodoriServer,
          asrServer: cfg.asrServer || undefined,
          elevenLabsApiKey: cfg.elevenLabsApiKey,
          elevenLabsBaseUrl: cfg.elevenLabsBaseUrl,
          elevenLabsOutputFormat: cfg.elevenLabsOutputFormat,
          speech: cfg.speechBin,
          ffmpeg: cfg.ffmpegBin,
          audit: body.audit !== false,
          onProgress: (ev) => {
            job.completedCount = ev.completed;
            job.lastLineId = ev.id;
          },
        },
        deps
      )
        .then((summary) => {
          job.status = 'completed';
          job.completedCount = summary.total;
          job.summary = {
            ...summary,
            lines: summary.lines.map((l) => ({
              ...l,
              relPath: l.file ? path.relative(workDir, l.file).replace(/\\/g, '/') : null,
              audioUrl: l.file ? `${toFileUrl(workDir, l.file)}?t=${Date.now()}` : null,
            })),
          };
        })
        .catch((err) => {
          job.status = 'failed';
          job.error = err.message;
        });

      return sendJson(res, 202, { jobId });
    }

    if (method === 'GET' && pathname.startsWith('/api/jobs/')) {
      const jobId = pathname.slice('/api/jobs/'.length);
      const job = jobs.get(jobId);
      if (!job) return sendJson(res, 404, { error: 'Job not found' });
      return sendJson(res, 200, job);
    }

    if (method === 'POST' && pathname === '/api/master/assemble') {
      const body = await readJsonBody(req);
      if (!Array.isArray(body.clips) || body.clips.length === 0) {
        return sendJson(res, 400, { error: 'clips 必须是非空数组' });
      }
      const masterDir = path.join(workDir, 'master');
      await mkdir(masterDir, { recursive: true });
      const clips = body.clips.map((c) => ({
        id: c.id,
        file: resolveSafePath(workDir, c.relPath ?? c.file),
        gap_ms: c.gap_ms,
        crossfade_ms: c.crossfade_ms,
        fade_in_ms: c.fade_in_ms,
        fade_out_ms: c.fade_out_ms,
        gain_db: c.gain_db,
        pan: c.pan,
        pan_end: c.pan_end,
      }));
      const manifestObj = {
        sample_rate: body.sample_rate ?? 'auto',
        channels: body.channels ?? 2,
        soft_knee: body.soft_knee ?? 0.78,
        clips,
      };
      if (body.bed?.relPath) {
        manifestObj.bed = {
          file: resolveSafePath(workDir, body.bed.relPath),
          gain_db: body.bed.gain_db ?? -18,
          loop: body.bed.loop !== false,
          fade_in_ms: body.bed.fade_in_ms ?? 500,
          fade_out_ms: body.bed.fade_out_ms ?? 1500,
        };
      }
      const manifestPath = path.join(masterDir, 'timeline-input.json');
      const outPath = path.join(masterDir, 'master.wav');
      const timelineOut = path.join(masterDir, 'timeline.json');
      await writeFile(manifestPath, `${JSON.stringify(manifestObj, null, 2)}\n`, 'utf8');
      const summary = await assembleFn(manifestPath, { out: outPath, timeline: timelineOut }, deps);
      const ts = Date.now();
      return sendJson(res, 200, {
        audioUrl: `${toFileUrl(workDir, outPath)}?t=${ts}`,
        timelineUrl: `${toFileUrl(workDir, timelineOut)}?t=${ts}`,
        summary,
      });
    }

    if (method === 'GET' && pathname.startsWith('/api/docs/')) {
      const name = pathname.slice('/api/docs/'.length);
      const docMap = {
        guide: { file: 'GUIDE.md', title: '中文 ASMR 操作与提示词指引' },
        cloud: { file: 'CLOUD_DEPLOY.md', title: '云端显卡部署指南' },
      };
      const entry = docMap[name];
      if (!entry) return sendJson(res, 404, { error: 'Document not found' });
      const content = await readFile(path.join(docsDir, entry.file), 'utf8');
      return sendJson(res, 200, { title: entry.title, markdown: content });
    }

    if (method === 'GET' && pathname.startsWith('/api/files/')) {
      const rel = pathname.slice('/api/files/'.length);
      const full = resolveSafePath(workDir, rel);
      const data = await readFile(full);
      const ext = path.extname(full).toLowerCase();
      res.writeHead(200, {
        'Content-Type': MIME_TYPES[ext] ?? 'application/octet-stream',
        'Cache-Control': 'no-store',
      });
      res.end(data);
      return;
    }

    if (method === 'GET' && !pathname.startsWith('/api/')) {
      const targetRel = pathname === '/' ? 'index.html' : pathname.slice(1);
      const full = resolveSafePath(webuiDir, targetRel);
      const data = await readFile(full);
      const ext = path.extname(full).toLowerCase();
      res.writeHead(200, {
        'Content-Type': MIME_TYPES[ext] ?? 'application/octet-stream',
        'Cache-Control': 'no-cache',
      });
      res.end(data);
      return;
    }

    sendJson(res, 404, { error: 'Not found' });
  }

  return http.createServer((req, res) => {
    handleRequest(req, res).catch((err) => {
      const status = err?.statusCode ?? (err?.code === 'ENOENT' ? 404 : 500);
      sendJson(res, status, { error: err?.message ?? 'Internal server error' });
    });
  });
}

export async function main(argv, deps = {}) {
  const { flags } = parseArgs(argv, {
    booleans: ['help'],
    values: [
      'host',
      'port',
      'drama-server',
      'irodori-server',
      'asr-server',
      'speech',
      'ffmpeg',
      'work-dir',
      'voices-dir',
    ],
    defaults: { host: '127.0.0.1', port: '3000' },
  });
  const log = deps.log ?? console.log;
  if (flags.help) {
    log(USAGE.trimEnd());
    return 0;
  }
  const port = Number(flags.port);
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new RangeError(`Invalid --port: ${flags.port}`);
  }
  const server = createStudioServer(
    {
      dramaServer: flags['drama-server'],
      irodoriServer: flags['irodori-server'],
      asrServer: flags['asr-server'],
      speechBin: flags.speech,
      ffmpegBin: flags.ffmpeg,
      workDir: flags['work-dir'],
      voicesDir: flags['voices-dir'],
    },
    deps
  );
  await new Promise((resolve) => server.listen(port, flags.host, resolve));
  const addr = server.address();
  const actualPort = typeof addr === 'object' && addr ? addr.port : port;
  log(`ASMR Studio WebUI running at http://${flags.host}:${actualPort}`);
  return 0;
}

runIfMain(import.meta.url, main);
