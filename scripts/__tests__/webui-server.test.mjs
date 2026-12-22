import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { encodeWav } from '../lib/wav.mjs';
import { createStudioServer, main, resolveSafePath } from '../webui-server.mjs';

function makeWav(durationSec = 0.5, sampleRate = 16000) {
  const n = Math.round(durationSec * sampleRate);
  const s = new Float32Array(n);
  for (let i = 0; i < Math.round(n * 0.7); i++) {
    s[i] = 0.3 * Math.sin((2 * Math.PI * 300 * i) / sampleRate);
  }
  return encodeWav(s, sampleRate);
}

async function startTempServer(opts, deps) {
  const server = createStudioServer(opts, deps);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address();
  return { server, baseUrl: `http://127.0.0.1:${port}` };
}

describe('webui-server', () => {
  const servers = [];
  const tempDirs = [];

  afterEach(async () => {
    for (const s of servers.splice(0)) {
      await new Promise((r) => s.close(r));
    }
    for (const d of tempDirs.splice(0)) {
      await fs.rm(d, { recursive: true, force: true });
    }
  });

  test('resolveSafePath rejects path traversal', () => {
    expect(resolveSafePath('/tmp/root', 'sub/file.wav')).toBe(
      path.resolve('/tmp/root/sub/file.wav')
    );
    expect(() => resolveSafePath('/tmp/root', '../etc/passwd')).toThrow(/traversal/i);
  });

  test('serves config (masked), presets, voices, health, uploads, docs, synth, batch, and master', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'asmr-webui-'));
    tempDirs.push(dir);
    const workDir = path.join(dir, 'work');
    const voicesDir = path.join(dir, 'voices');
    await fs.mkdir(path.join(voicesDir, 'drama3'), { recursive: true });
    await fs.writeFile(path.join(voicesDir, 'drama3', 'gentle.voice.gguf'), 'stub');
    await fs.mkdir(path.join(voicesDir, 'irodori'), { recursive: true });
    await fs.writeFile(path.join(voicesDir, 'irodori', 'wet.voice.gguf'), 'stub');

    const wavBuf = makeWav(0.6, 16000);
    const fetchMock = vi.fn().mockImplementation(async (url) => {
      if (String(url).endsWith('/v1/models')) {
        return { ok: true, json: async () => ({ data: [{ id: 'drama-3' }] }) };
      }
      return { ok: false, status: 500, json: async () => ({}) };
    });
    const execMock = vi.fn().mockResolvedValue({ stdout: 'speech 0.20.0\n', stderr: '' });
    const synthMock = vi.fn().mockImplementation(async (_m, _s, outPath) => {
      await fs.writeFile(outPath, wavBuf);
      return { outPath, stop: 'complete', characterCost: 5, format: 'pcm_44100' };
    });
    const auditMock = vi.fn().mockResolvedValue({
      ok: true,
      issues: [],
      audio: {
        sampleRate: 16000,
        durationSec: 0.6,
        peakDb: -10,
        rmsDb: -16,
        clippedSamples: 0,
        tailDropDb: 60,
        tailChecked: false,
      },
    });
    const runBatchMock = vi.fn().mockImplementation(async (_manifest, opts) => {
      const outFile = path.join(opts.outDir, '01_a.wav');
      await fs.mkdir(opts.outDir, { recursive: true });
      await fs.writeFile(outFile, wavBuf);
      opts.onProgress?.({ id: '01_a', status: 'passed', completed: 1, total: 1 });
      return {
        passed: 1,
        total: 1,
        lines: [{ id: '01_a', file: outFile, ok: true, seed: 1, issues: [] }],
      };
    });
    const makeVoiceMock = vi.fn().mockResolvedValue({
      out: 'x.voice.gguf',
      model: 'drama-3',
      references: [],
      transcripts: ['hi'],
    });
    const detectSpansMock = vi
      .fn()
      .mockResolvedValue({ file: 'ref.wav', durationSec: 12, spans: [] });
    const listElVoices = vi.fn().mockResolvedValue({ voices: [{ voice_id: 'v1', name: 'A' }] });
    const getElSub = vi.fn().mockResolvedValue({
      tier: 'pro',
      character_count: 0,
      character_limit: 1000,
      status: 'active',
    });

    const { server, baseUrl } = await startTempServer(
      {
        workDir,
        voicesDir,
        dramaServer: 'http://127.0.0.1:8201',
        irodoriServer: 'http://127.0.0.1:8202',
        elevenLabsApiKey: 'sk_1234567890abcdef',
      },
      {
        fetch: fetchMock,
        execFile: execMock,
        synthesizeAttempt: synthMock,
        auditTake: auditMock,
        runBatch: runBatchMock,
        makeVoice: makeVoiceMock,
        detectSpans: detectSpansMock,
        listElevenLabsVoices: listElVoices,
        getElevenLabsSubscription: getElSub,
      }
    );
    servers.push(server);

    // Static page
    const indexRes = await fetch(`${baseUrl}/`);
    expect(indexRes.status).toBe(200);
    expect(await indexRes.text()).toContain('耳畔工坊');

    // Config masked
    const cfg1 = await (await fetch(`${baseUrl}/api/config`)).json();
    expect(cfg1.elevenLabsConfigured).toBe(true);
    expect(cfg1.elevenLabsKeyHint).toBe('sk_1...cdef');
    expect(JSON.stringify(cfg1)).not.toContain('sk_1234567890abcdef');

    // Update config
    const cfg2 = await (
      await fetch(`${baseUrl}/api/config`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ asrServer: 'http://127.0.0.1:8203' }),
      })
    ).json();
    expect(cfg2.asrServer).toBe('http://127.0.0.1:8203');

    // Presets, voices, EL voices, health, docs
    expect(
      (await (await fetch(`${baseUrl}/api/presets`)).json()).scripts.length
    ).toBeGreaterThanOrEqual(3);
    expect((await (await fetch(`${baseUrl}/api/voices`)).json()).local.length).toBe(2);
    expect(
      (await (await fetch(`${baseUrl}/api/elevenlabs/voices`)).json()).voices[0].voice_id
    ).toBe('v1');
    const health = await (await fetch(`${baseUrl}/api/health`)).json();
    expect(health.drama.ok).toBe(true);
    expect(health.elevenlabs.ok).toBe(true);
    expect((await (await fetch(`${baseUrl}/api/docs/guide`)).json()).markdown).toContain('Drama-3');
    expect((await fetch(`${baseUrl}/api/docs/missing`)).status).toBe(404);

    // Upload WAV, detect spans, build voice
    const up = await (
      await fetch(`${baseUrl}/api/uploads/wav`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          filename: 'ref.wav',
          dataBase64: wavBuf.toString('base64'),
          kind: 'reference',
        }),
      })
    ).json();
    expect(up.sampleRate).toBe(16000);
    expect((await fetch(`${baseUrl}${up.audioUrl}`)).status).toBe(200);

    const spans = await (
      await fetch(`${baseUrl}/api/voices/detect-spans`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ relPath: up.relPath }),
      })
    ).json();
    expect(spans.durationSec).toBe(12);

    const built = await (
      await fetch(`${baseUrl}/api/voices/build`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ engine: 'drama3', name: 'my_zh', relPath: up.relPath }),
      })
    ).json();
    expect(built.voiceFile).toBe('drama3/my_zh.voice.gguf');

    // Single line synth + file fetch
    expect(
      (
        await fetch(`${baseUrl}/api/synthesize/line`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ text: '' }),
        })
      ).status
    ).toBe(400);

    const lineRes = await (
      await fetch(`${baseUrl}/api/synthesize/line`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: '01_a', engine: 'drama3', text: '欢迎回来', seed: 5 }),
      })
    ).json();
    expect(lineRes.ok).toBe(true);
    expect((await fetch(`${baseUrl}${lineRes.audioUrl}`)).status).toBe(200);

    // Batch job
    expect(
      (
        await fetch(`${baseUrl}/api/synthesize/batch`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ lines: [] }),
        })
      ).status
    ).toBe(400);
    const { jobId } = await (
      await fetch(`${baseUrl}/api/synthesize/batch`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ lines: [{ id: '01_a', text: '你好' }] }),
      })
    ).json();
    await new Promise((r) => setTimeout(r, 30));
    const job = await (await fetch(`${baseUrl}/api/jobs/${jobId}`)).json();
    expect(job.status).toBe('completed');
    expect((await fetch(`${baseUrl}/api/jobs/unknown`)).status).toBe(404);

    // Assemble master (with bed)
    const bedUp = await (
      await fetch(`${baseUrl}/api/uploads/wav`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          filename: 'rain',
          dataBase64: wavBuf.toString('base64'),
          kind: 'bed',
        }),
      })
    ).json();
    const master = await (
      await fetch(`${baseUrl}/api/master/assemble`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          sample_rate: 16000,
          channels: 2,
          clips: [{ id: '01_a', relPath: lineRes.relPath, pan: -0.5, pan_end: 0.5 }],
          bed: { relPath: bedUp.relPath, gain_db: -20, loop: true },
        }),
      })
    ).json();
    expect(master.summary.channels).toBe(2);
    expect((await fetch(`${baseUrl}${master.audioUrl}`)).status).toBe(200);

    // Clear API key & verify 400 on EL voices, invalid JSON, 404
    await fetch(`${baseUrl}/api/config`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ clearElevenLabsApiKey: true }),
    });
    expect((await fetch(`${baseUrl}/api/elevenlabs/voices`)).status).toBe(400);
    expect(
      (
        await fetch(`${baseUrl}/api/config`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: '{bad json',
        })
      ).status
    ).toBe(400);
    expect((await fetch(`${baseUrl}/api/unknown`)).status).toBe(404);
    expect((await fetch(`${baseUrl}/no-such-file.xyz`)).status).toBe(404);
    expect(
      (
        await fetch(`${baseUrl}/api/master/assemble`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ clips: [] }),
        })
      ).status
    ).toBe(400);

    // Health with offline/error servers
    const offline = await startTempServer(
      {
        workDir,
        voicesDir,
        dramaServer: 'http://127.0.0.1:1',
        irodoriServer: '',
        asrServer: 'http://127.0.0.1:2',
        elevenLabsApiKey: 'sk_1234567890abcdef',
      },
      {
        fetch: vi.fn().mockRejectedValue(new Error('offline')),
        execFile: vi.fn().mockRejectedValue(new Error('missing')),
        getElevenLabsSubscription: vi.fn().mockRejectedValue(new Error('bad key')),
        readdir: vi.fn().mockRejectedValue(new Error('no dir')),
      }
    );
    servers.push(offline.server);
    const offHealth = await (await fetch(`${offline.baseUrl}/api/health`)).json();
    expect(offHealth.drama.ok).toBe(false);
    expect(offHealth.irodori.configured).toBe(false);
    expect(offHealth.elevenlabs.ok).toBe(false);
    expect(offHealth.speech.ok).toBe(false);
    expect((await (await fetch(`${offline.baseUrl}/api/voices`)).json()).local).toEqual([]);

    // Additional branch coverage: other voice, non-ok health response, static files, empty config body, irodori build, runAudit=false, nonverbal
    await fs.writeFile(path.join(voicesDir, 'root.voice.gguf'), 'stub');
    await fs.writeFile(path.join(workDir, 'raw.bin'), 'bin');
    expect((await fetch(`${baseUrl}/api/voices`)).status).toBe(200);
    expect((await fetch(`${baseUrl}/styles.css`)).status).toBe(200);
    expect((await fetch(`${baseUrl}/app.js`)).status).toBe(200);
    expect((await fetch(`${baseUrl}/api/files/raw.bin`)).headers.get('content-type')).toBe(
      'application/octet-stream'
    );
    expect((await fetch(`${baseUrl}/api/config`, { method: 'POST', body: '' })).status).toBe(200);
    expect(
      (
        await fetch(`${baseUrl}/api/config`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ elevenLabsApiKey: 'sk_updated_key_123456' }),
        })
      ).status
    ).toBe(200);
    expect(
      (
        await fetch(`${baseUrl}/api/voices/build`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            engine: 'irodori',
            name: 'wet_custom',
            relPath: up.relPath,
            transcript: 'manual',
          }),
        })
      ).status
    ).toBe(200);
    expect(
      (
        await fetch(`${baseUrl}/api/synthesize/line`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ id: 'skip_qa', engine: 'irodori', text: 'んっ', runAudit: false }),
        })
      ).status
    ).toBe(200);
    expect(
      (
        await fetch(`${baseUrl}/api/synthesize/line`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            id: 'nv',
            engine: 'irodori',
            text: 'んっ',
            nonverbal: true,
            tail_check: false,
          }),
        })
      ).status
    ).toBe(200);
    expect(
      (
        await fetch(`${baseUrl}/api/master/assemble`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            clips: [{ id: '01_a', relPath: lineRes.relPath }],
          }),
        })
      ).status
    ).toBe(200);
    expect(
      (
        await fetch(`${baseUrl}/api/voices/detect-spans`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ relPath: '../secret' }),
        })
      ).status
    ).toBe(403);
    expect(
      (
        await fetch(`${baseUrl}/api/config`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ x: 'a'.repeat(2 * 1024 * 1024 + 50) }),
        })
      ).status
    ).toBe(413);
    expect(
      (
        await fetch(`${baseUrl}/api/voices/build`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ engine: 'drama3', name: '!!!', relPath: up.relPath }),
        })
      ).status
    ).toBe(200);
    expect(
      (
        await fetch(`${baseUrl}/api/synthesize/line`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ id: 'en_line', text: 'hello calm', seed: -1 }),
        })
      ).status
    ).toBe(200);
    expect(
      (
        await fetch(`${baseUrl}/api/synthesize/batch`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ audit: false, lines: [{ id: '01_a', text: '你好' }] }),
        })
      ).status
    ).toBe(202);
    expect(
      (
        await fetch(`${baseUrl}/api/master/assemble`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            sample_rate: 16000,
            clips: [{ id: '01_a', relPath: lineRes.relPath }],
            bed: { relPath: bedUp.relPath, loop: false },
          }),
        })
      ).status
    ).toBe(200);

    const badStatusServer = await startTempServer(
      { workDir, voicesDir, dramaServer: 'http://127.0.0.1:8201' },
      { fetch: vi.fn().mockResolvedValue({ ok: false, status: 503, json: async () => ({}) }) }
    );
    servers.push(badStatusServer.server);
    const badH = await (await fetch(`${badStatusServer.baseUrl}/api/health`)).json();
    expect(badH.drama.status).toBe(503);
    const oddModelsServer = await startTempServer(
      { workDir, voicesDir, dramaServer: 'http://127.0.0.1:8201' },
      { fetch: vi.fn().mockResolvedValue({ ok: true, json: async () => ({ data: 'not-array' }) }) }
    );
    servers.push(oddModelsServer.server);
    expect(
      (await (await fetch(`${oddModelsServer.baseUrl}/api/health`)).json()).drama.models
    ).toEqual([]);
    const noModelsArr = await startTempServer(
      { workDir, voicesDir, dramaServer: 'http://127.0.0.1:8201' },
      { fetch: vi.fn().mockResolvedValue({ ok: true, json: async () => ({ data: ['m1'] }) }) }
    );
    servers.push(noModelsArr.server);
    expect((await (await fetch(`${noModelsArr.baseUrl}/api/health`)).json()).drama.models).toEqual([
      'm1',
    ]);
  });

  test('handles batch job failure and CLI main help/invalid port', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'asmr-webui-fail-'));
    tempDirs.push(dir);
    const { server, baseUrl } = await startTempServer(
      { workDir: path.join(dir, 'work'), voicesDir: path.join(dir, 'voices') },
      { runBatch: vi.fn().mockRejectedValue(new Error('batch exploded')) }
    );
    servers.push(server);
    const { jobId } = await (
      await fetch(`${baseUrl}/api/synthesize/batch`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ lines: [{ id: 'x', text: 'hi' }] }),
      })
    ).json();
    await new Promise((r) => setTimeout(r, 25));
    const job = await (await fetch(`${baseUrl}/api/jobs/${jobId}`)).json();
    expect(job.status).toBe('failed');
    expect(job.error).toContain('batch exploded');

    const log = vi.fn();
    expect(await main(['--help'], { log })).toBe(0);
    await expect(main(['--port', '99999'], { log })).rejects.toThrow(/Invalid --port/);
  });

  test('covers remaining webui-server branch edge cases', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'asmr-webui-edge-'));
    tempDirs.push(dir);
    const workDir = path.join(dir, 'work');
    const voicesDir = path.join(dir, 'voices');
    const webuiDir = path.join(dir, 'webui');
    await fs.mkdir(voicesDir, { recursive: true });
    await fs.writeFile(path.join(voicesDir, 'ignore.txt'), 'not a voice');
    await fs.mkdir(webuiDir, { recursive: true });
    await fs.writeFile(path.join(webuiDir, 'blob.bin'), 'xyz');

    const wavBuf = makeWav(0.5, 16000);
    const synthMock = vi.fn().mockImplementation(async (_m, _s, outPath) => {
      await fs.writeFile(outPath, wavBuf);
      return { outPath, stop: 'complete' };
    });
    const runBatchMock = vi.fn().mockResolvedValue({
      passed: 0,
      total: 1,
      lines: [{ id: 'no_file', file: null, ok: false, seed: 1, issues: ['err'] }],
    });
    const assembleMock = vi.fn().mockResolvedValue({
      durationSec: 0.5,
      sampleRate: 16000,
      channels: 1,
      peakDb: -10,
      rmsDb: -16,
    });
    const { server, baseUrl } = await startTempServer(
      {
        workDir,
        voicesDir,
        webuiDir,
        asrServer: 'http://127.0.0.1:8203',
      },
      {
        synthesizeAttempt: synthMock,
        runBatch: runBatchMock,
        auditTake: vi.fn().mockResolvedValue({ ok: true, issues: [], audio: {}, asr: null }),
        assembleAsmr: assembleMock,
        readFile: async (p, enc) => {
          if (String(p).includes('boom')) throw new Error('unexpected read failure');
          return fs.readFile(p, enc);
        },
      }
    );
    servers.push(server);

    expect(resolveSafePath(dir, undefined)).toBe(path.resolve(dir));
    expect((await (await fetch(`${baseUrl}/api/voices`)).json()).local).toEqual([]);
    expect((await fetch(`${baseUrl}/blob.bin`)).headers.get('content-type')).toBe(
      'application/octet-stream'
    );
    expect((await fetch(`${baseUrl}/boom.txt`)).status).toBe(500);

    // Upload with missing dataBase64 fails parseWav cleanly
    expect(
      (
        await fetch(`${baseUrl}/api/uploads/wav`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ filename: '' }),
        })
      ).status
    ).toBe(500);

    // Irodori line with neutral punctuation uses profile.defaultLang ('ja') & missing cost/format -> null
    const lineRes = await (
      await fetch(`${baseUrl}/api/synthesize/line`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ engine: 'irodori', text: '...' }),
      })
    ).json();
    expect(lineRes.characterCost).toBeNull();
    expect(lineRes.format).toBeNull();

    // Batch line with null file returns null relPath/audioUrl
    const { jobId } = await (
      await fetch(`${baseUrl}/api/synthesize/batch`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ lines: [{ id: 'no_file', text: 'hi' }] }),
      })
    ).json();
    await new Promise((r) => setTimeout(r, 25));
    const job = await (await fetch(`${baseUrl}/api/jobs/${jobId}`)).json();
    expect(job.summary.lines[0].relPath).toBeNull();
    expect(job.summary.lines[0].audioUrl).toBeNull();

    // Assemble master using clip.file instead of clip.relPath
    const masterRes = await fetch(`${baseUrl}/api/master/assemble`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ clips: [{ id: 'c1', file: lineRes.relPath }] }),
    });
    expect(masterRes.status).toBe(200);
  });
});
