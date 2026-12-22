const state = {
  config: null,
  presets: { scripts: [], tags: {}, elevenLabsModels: [] },
  voices: { local: [], elevenlabs: [] },
  lines: [],
  refUpload: null,
  bedUpload: null,
  activeDoc: 'guide',
  batchPollTimer: null,
};

const AUDIO_CTX =
  typeof window !== 'undefined' && (window.AudioContext || window.webkitAudioContext)
    ? new (window.AudioContext || window.webkitAudioContext)()
    : null;

function esc(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function showToast(message, kind = 'info') {
  const bar = document.getElementById('toast-bar');
  bar.textContent = message;
  bar.className = `toast-bar ${kind === 'error' ? 'is-error' : kind === 'ok' ? 'is-ok' : ''}`;
  bar.hidden = false;
  clearTimeout(showToast._timer);
  showToast._timer = setTimeout(() => {
    bar.hidden = true;
  }, 5500);
}

async function apiJson(url, opts = {}) {
  const res = await fetch(url, {
    headers: { 'Content-Type': 'application/json', ...(opts.headers ?? {}) },
    ...opts,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return data;
}

function engineLabel(engine) {
  if (engine === 'drama3') return 'Drama-3 中文';
  if (engine === 'irodori') return 'Irodori 舔耳';
  if (engine === 'elevenlabs') return 'ElevenLabs';
  return engine || 'custom';
}

function newLine(engine) {
  const idx = String(state.lines.length + 1).padStart(2, '0');
  if (engine === 'irodori') {
    const recipe = state.presets.tags?.irodori?.[2];
    return {
      id: `${idx}_ear_lick`,
      engine: 'irodori',
      model: 'irodori-tts-v5',
      voice: 'none',
      text: recipe?.text ?? '<soft>[intimate, breathy][wet mouth and tongue sounds]んっ……</soft>',
      cfg_scale_tag: recipe?.cfg_scale_tag ?? 8.1,
      cfg_scale_speaker: recipe?.cfg_scale_speaker ?? 3.1,
      nonverbal: true,
      tail_check: false,
      seed: 200 + state.lines.length,
      pan: -0.7,
      pan_end: 0.7,
      crossfade_ms: 40,
      gap_ms: undefined,
      gain_db: 1.5,
      audioUrl: null,
      relPath: null,
      audit: null,
      issues: [],
      busy: false,
    };
  }
  if (engine === 'elevenlabs') {
    return {
      id: `${idx}_eleven`,
      engine: 'elevenlabs',
      model_id: 'eleven_v3',
      voice: state.voices.elevenlabs[0]?.voice_id ?? '',
      text: '[whispers] 放松一点，慢慢听我说。',
      stability: 0.45,
      similarity_boost: 0.75,
      seed: 10 + state.lines.length,
      pan: 0,
      gap_ms: 450,
      gain_db: 0,
      audioUrl: null,
      relPath: null,
      audit: null,
      issues: [],
      busy: false,
    };
  }
  return {
    id: `${idx}_drama`,
    engine: 'drama3',
    model: 'drama-3',
    voice: 'none',
    text: '[轻声贴耳][whispering] 晚安，今天也辛苦你了。',
    seed: 42 + state.lines.length,
    pan: 0,
    gap_ms: 450,
    gain_db: 0,
    audioUrl: null,
    relPath: null,
    audit: null,
    issues: [],
    busy: false,
  };
}

function updateChip(id, online, label, detail) {
  const el = document.getElementById(id);
  if (!el) return;
  el.classList.toggle('is-online', Boolean(online));
  el.classList.toggle('is-error', detail && !online);
  el.title = detail ? `${label}: ${detail}` : label;
}

async function refreshHealth() {
  try {
    const health = await apiJson('/api/health');
    updateChip(
      'status-drama',
      health.drama.ok,
      'Drama-3',
      health.drama.ok ? health.drama.models.join(', ') || 'online' : '离线'
    );
    updateChip(
      'status-irodori',
      health.irodori.ok,
      'Irodori v5',
      health.irodori.ok ? health.irodori.models.join(', ') || 'online' : '离线'
    );
    updateChip(
      'status-elevenlabs',
      health.elevenlabs.ok,
      'ElevenLabs',
      health.elevenlabs.ok
        ? `${health.elevenlabs.tier} (${health.elevenlabs.character_count}/${health.elevenlabs.character_limit})`
        : health.elevenlabs.configured
          ? health.elevenlabs.error || '连接失败'
          : '未配置 Key'
    );
    return health;
  } catch (err) {
    showToast(`健康检查失败：${err.message}`, 'error');
    return null;
  }
}

async function drawWaveform(canvas, url) {
  if (!canvas || !url || !AUDIO_CTX) return;
  try {
    const res = await fetch(url);
    const buf = await res.arrayBuffer();
    const audioBuf = await AUDIO_CTX.decodeAudioData(buf);
    const data = audioBuf.getChannelData(0);
    const ctx = canvas.getContext('2d');
    const w = canvas.width;
    const h = canvas.height;
    ctx.clearRect(0, 0, w, h);
    ctx.fillStyle = '#141312';
    ctx.fillRect(0, 0, w, h);
    ctx.fillStyle = '#d99b52';
    const step = Math.max(1, Math.floor(data.length / w));
    const mid = h / 2;
    for (let x = 0; x < w; x += 2) {
      let peak = 0;
      const start = x * step;
      for (let j = 0; j < step && start + j < data.length; j++) {
        const v = Math.abs(data[start + j]);
        if (v > peak) peak = v;
      }
      const barH = Math.max(2, peak * (h - 6));
      ctx.fillRect(x, mid - barH / 2, 1.5, barH);
    }
  } catch {
    // ignore decode errors on unavailable audio
  }
}

function buildVoiceOptions(line) {
  const opts = [];
  if (line.engine === 'elevenlabs') {
    for (const v of state.voices.elevenlabs) {
      opts.push(
        `<option value="${esc(v.voice_id)}" ${line.voice === v.voice_id ? 'selected' : ''}>${esc(v.name)} (${esc(v.category)})</option>`
      );
    }
    return `<option value="">-- 选择或输入 voice_id --</option>${opts.join('')}`;
  }
  const matching = state.voices.local.filter(
    (v) => v.engine === line.engine || v.engine === 'other'
  );
  for (const v of matching) {
    opts.push(
      `<option value="${esc(v.name)}" ${line.voice === v.name ? 'selected' : ''}>${esc(v.name)}</option>`
    );
  }
  return `<option value="none" ${!line.voice || line.voice === 'none' ? 'selected' : ''}>none（默认/随机）</option>${opts.join('')}`;
}

function renderTagBar(line, idx) {
  const tags = state.presets.tags?.[line.engine] ?? [];
  if (tags.length === 0) return '';
  const buttons = tags
    .map(
      (t, ti) =>
        `<button class="tag-chip" type="button" data-action="insert-tag" data-idx="${idx}" data-ti="${ti}">${esc(t.label)}</button>`
    )
    .join('');
  const label = line.engine === 'irodori' ? '实测配方：' : '快捷标签：';
  return `<div class="tag-bar"><span class="tag-bar-label">${label}</span>${buttons}</div>`;
}

function renderLines() {
  const container = document.getElementById('lines-container');
  document.getElementById('line-count-label').textContent = `${state.lines.length} 行台词`;
  if (state.lines.length === 0) {
    container.innerHTML =
      '<div class="console-surface muted">尚未添加台词。请从上方加载示例模板，或点击「+ Drama-3 中文 / + Irodori 舔耳 / + ElevenLabs」。</div>';
    renderMasterTimeline();
    return;
  }

  container.innerHTML = state.lines
    .map((line, idx) => {
      const panVal = Number(line.pan ?? 0);
      const panLabel =
        panVal < -0.1
          ? `左 ${Math.round(Math.abs(panVal) * 100)}%`
          : panVal > 0.1
            ? `右 ${Math.round(panVal * 100)}%`
            : '居中';

      const extraControls =
        line.engine === 'irodori'
          ? `
            <label class="mini-field">
              <span>cfg_scale_tag</span>
              <input class="input mono" type="number" step="0.1" data-field="cfg_scale_tag" data-idx="${idx}" value="${esc(line.cfg_scale_tag ?? 8.1)}" />
            </label>
            <label class="mini-field">
              <span>cfg_scale_speaker</span>
              <input class="input mono" type="number" step="0.1" data-field="cfg_scale_speaker" data-idx="${idx}" value="${esc(line.cfg_scale_speaker ?? 3.1)}" />
            </label>`
          : line.engine === 'elevenlabs'
            ? `
            <label class="mini-field">
              <span>ElevenLabs 模型</span>
              <select class="input mono" data-field="model_id" data-idx="${idx}">
                ${(state.presets.elevenLabsModels ?? [])
                  .map(
                    (m) =>
                      `<option value="${esc(m.id)}" ${(line.model_id ?? 'eleven_v3') === m.id ? 'selected' : ''}>${esc(m.id)}</option>`
                  )
                  .join('')}
              </select>
            </label>
            <label class="mini-field">
              <span>stability (0-1)</span>
              <input class="input mono" type="number" step="0.05" min="0" max="1" data-field="stability" data-idx="${idx}" value="${esc(line.stability ?? 0.45)}" />
            </label>`
            : '';

      const qaHtml = line.audio
        ? `<div class="qa-strip">
            <span class="qa-badge ${line.ok ? 'is-pass' : 'is-fail'}">${line.ok ? 'PASS' : 'CHECK'}</span>
            <span>${esc(line.audio.durationSec)}s</span>
            <span>peak ${esc(line.audio.peakDb)}dB</span>
            <span>rms ${esc(line.audio.rmsDb)}dB</span>
            ${line.asr ? `<span>ASR: "${esc(line.asr.heard || '(静音)')}"</span>` : ''}
            ${line.characterCost !== null && line.characterCost !== undefined ? `<span>${esc(line.characterCost)} credits</span>` : ''}
            ${(line.issues ?? []).map((i) => `<span style="color:#f0a7a0">${esc(i)}</span>`).join('')}
          </div>`
        : '';

      const audioHtml = line.audioUrl
        ? `<div class="line-audio-wrap">
            <canvas class="waveform-canvas" width="520" height="52" data-wave-url="${esc(line.audioUrl)}"></canvas>
            <audio class="audio-player" controls src="${esc(line.audioUrl)}"></audio>
            ${qaHtml}
          </div>`
        : `<div class="line-audio-wrap muted mono">尚未生成音频</div>`;

      return `
        <article class="line-card" data-idx="${idx}">
          <div class="line-head">
            <div class="line-head-left">
              <span class="line-index">#${String(idx + 1).padStart(2, '0')}</span>
              <span class="engine-tag is-${esc(line.engine)}">${esc(engineLabel(line.engine))}</span>
              <input class="input line-id-input" type="text" data-field="id" data-idx="${idx}" value="${esc(line.id)}" aria-label="台词 ID" />
              <select class="input line-engine-select" data-field="engine" data-idx="${idx}" aria-label="合成引擎">
                <option value="drama3" ${line.engine === 'drama3' ? 'selected' : ''}>Drama-3 中文</option>
                <option value="irodori" ${line.engine === 'irodori' ? 'selected' : ''}>Irodori 舔耳</option>
                <option value="elevenlabs" ${line.engine === 'elevenlabs' ? 'selected' : ''}>ElevenLabs 云端</option>
              </select>
              <select class="input line-voice-input" data-field="voice" data-idx="${idx}" aria-label="音色">
                ${buildVoiceOptions(line)}
              </select>
              ${line.engine === 'elevenlabs' ? `<input class="input line-voice-input mono" type="text" placeholder="自定义 voice_id" data-field="voice" data-idx="${idx}" value="${esc(line.voice ?? '')}" />` : ''}
            </div>
            <div class="line-actions">
              <button class="btn btn-danger-ghost" type="button" data-action="move-up" data-idx="${idx}" ${idx === 0 ? 'disabled' : ''} title="上移">↑</button>
              <button class="btn btn-danger-ghost" type="button" data-action="move-down" data-idx="${idx}" ${idx === state.lines.length - 1 ? 'disabled' : ''} title="下移">↓</button>
              <button class="btn btn-danger-ghost" type="button" data-action="delete" data-idx="${idx}" title="删除">删除</button>
            </div>
          </div>

          <textarea class="input line-text" data-field="text" data-idx="${idx}" placeholder="输入中文台词或音效标签…">${esc(line.text)}</textarea>
          ${renderTagBar(line, idx)}

          <div class="line-controls">
            <label class="mini-field">
              <span>Seed</span>
              <input class="input mono" type="number" min="0" data-field="seed" data-idx="${idx}" value="${esc(line.seed ?? 42)}" />
            </label>
            <label class="mini-field">
              <span>间隔 gap_ms</span>
              <input class="input mono" type="number" min="0" step="50" data-field="gap_ms" data-idx="${idx}" value="${esc(line.gap_ms ?? '')}" placeholder="0" />
            </label>
            <label class="mini-field">
              <span>交叉淡化 ms</span>
              <input class="input mono" type="number" min="0" step="10" data-field="crossfade_ms" data-idx="${idx}" value="${esc(line.crossfade_ms ?? '')}" placeholder="0" />
            </label>
            <label class="mini-field">
              <span>增益 gain_db</span>
              <input class="input mono" type="number" step="0.5" min="-24" max="12" data-field="gain_db" data-idx="${idx}" value="${esc(line.gain_db ?? 0)}" />
            </label>
            ${extraControls}
            <label class="mini-field pan-control">
              <span>双耳声像 (${panLabel})</span>
              <div class="pan-slider-row">
                <span class="mono muted">L</span>
                <input type="range" min="-1" max="1" step="0.05" data-field="pan" data-idx="${idx}" value="${panVal}" />
                <span class="mono muted">R</span>
              </div>
            </label>
          </div>

          <div class="line-footer">
            ${audioHtml}
            <div class="line-actions">
              <button class="btn btn-subtle" type="button" data-action="reroll" data-idx="${idx}" ${line.busy ? 'disabled' : ''}>换 Seed 重抽</button>
              <button class="btn btn-primary" type="button" data-action="synth" data-idx="${idx}" ${line.busy ? 'disabled' : ''}>${line.busy ? '生成中…' : '生成此句'}</button>
            </div>
          </div>
        </article>`;
    })
    .join('');

  container.querySelectorAll('canvas[data-wave-url]').forEach((c) => {
    drawWaveform(c, c.dataset.waveUrl);
  });
  renderMasterTimeline();
}

function renderMasterTimeline() {
  const host = document.getElementById('master-timeline-list');
  const ready = state.lines.filter((l) => l.relPath);
  if (ready.length === 0) {
    host.innerHTML =
      '<div class="muted mono">请先在「脚本创作室」生成至少一句音频，再回到这里合成双耳母带。</div>';
    return;
  }
  host.innerHTML = ready
    .map((l) => {
      const pct = ((Number(l.pan ?? 0) + 1) / 2) * 100;
      const gapText = l.crossfade_ms ? `xfade ${l.crossfade_ms}ms` : `gap ${l.gap_ms ?? 0}ms`;
      return `<div class="tl-row">
        <div class="voice-row-meta">
          <span class="voice-row-name">${esc(l.id)} <span class="engine-tag is-${esc(l.engine)}">${esc(engineLabel(l.engine))}</span></span>
          <span class="muted mono">${esc(gapText)} · gain ${esc(l.gain_db ?? 0)}dB · ${esc(l.audio?.durationSec ?? '?')}s</span>
        </div>
        <div class="tl-pan-meter" title="声像定位">
          <span class="tl-pan-marker" style="left:${pct}%"></span>
        </div>
      </div>`;
    })
    .join('');
}

async function synthesizeOne(idx, reroll = false) {
  const line = state.lines[idx];
  if (!line) return;
  if (reroll) line.seed = Number(line.seed ?? 42) + 1;
  line.busy = true;
  renderLines();
  try {
    const runAudit = document.getElementById('batch-audit-toggle').checked;
    const payload = {
      ...line,
      runAudit,
      asr: runAudit ? (line.nonverbal ? 'haas-ja-v1.5' : 'qwen3-asr-0.6b') : 'off',
    };
    const res = await apiJson('/api/synthesize/line', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    line.audioUrl = res.audioUrl;
    line.relPath = res.relPath;
    line.audio = res.audio;
    line.asr = res.asr;
    line.issues = res.issues ?? [];
    line.ok = res.ok;
    line.characterCost = res.characterCost;
    showToast(`「${line.id}」生成完成`, res.ok ? 'ok' : 'info');
  } catch (err) {
    showToast(`生成「${line.id}」失败：${err.message}`, 'error');
  } finally {
    line.busy = false;
    renderLines();
  }
}

async function runBatchGeneration() {
  if (state.lines.length === 0) {
    showToast('请先添加台词或加载模板', 'error');
    return;
  }
  const btn = document.getElementById('btn-batch-run');
  const rail = document.getElementById('batch-progress');
  const fill = document.getElementById('batch-progress-fill');
  const label = document.getElementById('batch-progress-label');
  const count = document.getElementById('batch-progress-count');

  btn.disabled = true;
  rail.hidden = false;
  fill.style.width = '5%';
  label.textContent = '已提交批量任务…';
  count.textContent = `0 / ${state.lines.length}`;

  try {
    const { jobId } = await apiJson('/api/synthesize/batch', {
      method: 'POST',
      body: JSON.stringify({
        audit: document.getElementById('batch-audit-toggle').checked,
        lines: state.lines.map((l) => ({
          id: l.id,
          engine: l.engine,
          model: l.model,
          model_id: l.model_id,
          voice: l.voice,
          text: l.text,
          seed: Number(l.seed ?? 42),
          cfg_scale_tag: l.cfg_scale_tag,
          cfg_scale_speaker: l.cfg_scale_speaker,
          stability: l.stability,
          similarity_boost: l.similarity_boost,
          nonverbal: l.nonverbal,
          tail_check: l.tail_check,
          lang: l.nonverbal ? 'ja' : 'zh',
          asr: l.nonverbal ? 'haas-ja-v1.5' : 'qwen3-asr-0.6b',
          asr_lang: l.nonverbal ? undefined : 'zh',
        })),
      }),
    });

    clearInterval(state.batchPollTimer);
    state.batchPollTimer = setInterval(async () => {
      try {
        const job = await apiJson(`/api/jobs/${encodeURIComponent(jobId)}`);
        const pct = job.total > 0 ? Math.round((job.completedCount / job.total) * 100) : 0;
        fill.style.width = `${Math.max(5, pct)}%`;
        count.textContent = `${job.completedCount} / ${job.total}`;
        label.textContent =
          job.status === 'running' ? `正在生成：${job.lastLineId || '初始化'}…` : '处理完成';

        if (job.status === 'completed') {
          clearInterval(state.batchPollTimer);
          btn.disabled = false;
          for (const resLine of job.summary.lines) {
            const target = state.lines.find((l) => l.id === resLine.id);
            if (!target) continue;
            target.ok = resLine.ok;
            target.seed = resLine.seed ?? target.seed;
            target.relPath = resLine.relPath;
            target.audioUrl = resLine.audioUrl;
            target.audio = resLine.audit?.audio ?? null;
            target.asr = resLine.audit?.asr ?? null;
            target.issues = resLine.issues ?? [];
            target.characterCost = resLine.characterCost ?? null;
          }
          renderLines();
          showToast(
            `批量生成完成：${job.summary.passed}/${job.summary.total} 通过质检`,
            job.summary.passed === job.summary.total ? 'ok' : 'info'
          );
        } else if (job.status === 'failed') {
          clearInterval(state.batchPollTimer);
          btn.disabled = false;
          showToast(`批量任务失败：${job.error}`, 'error');
        }
      } catch (err) {
        clearInterval(state.batchPollTimer);
        btn.disabled = false;
        showToast(`查询任务失败：${err.message}`, 'error');
      }
    }, 900);
  } catch (err) {
    btn.disabled = false;
    showToast(`提交批量任务失败：${err.message}`, 'error');
  }
}

async function refreshVoices() {
  try {
    const localData = await apiJson('/api/voices');
    state.voices.local = localData.local ?? [];
    const localHost = document.getElementById('local-voices-list');
    localHost.innerHTML = state.voices.local.length
      ? state.voices.local
          .map(
            (v) => `<div class="voice-row">
              <div class="voice-row-meta">
                <span class="voice-row-name">${esc(v.name)}</span>
                <span class="muted mono">${esc(v.file)}</span>
              </div>
              <span class="engine-tag is-${esc(v.engine === 'other' ? 'drama3' : v.engine)}">${esc(v.engine)}</span>
            </div>`
          )
          .join('')
      : '<div class="muted mono">voices/ 目录下暂无 .voice.gguf 文件</div>';
  } catch (err) {
    showToast(`读取本地音色失败：${err.message}`, 'error');
  }

  const elHost = document.getElementById('el-voices-list');
  if (!state.config?.elevenLabsConfigured) {
    state.voices.elevenlabs = [];
    elHost.innerHTML = '<div class="muted mono">配置 ElevenLabs API Key 后自动加载云端音色</div>';
    renderLines();
    return;
  }
  try {
    const elData = await apiJson('/api/elevenlabs/voices');
    state.voices.elevenlabs = elData.voices ?? [];
    elHost.innerHTML = state.voices.elevenlabs.length
      ? state.voices.elevenlabs
          .slice(0, 30)
          .map(
            (v) => `<div class="voice-row">
              <div class="voice-row-meta">
                <span class="voice-row-name">${esc(v.name)}</span>
                <span class="muted mono">${esc(v.voice_id)} · ${esc(v.category)}</span>
              </div>
              ${v.preview_url ? `<audio controls preload="none" src="${esc(v.preview_url)}" style="height:26px;width:140px;color-scheme:dark"></audio>` : ''}
            </div>`
          )
          .join('')
      : '<div class="muted mono">账户下没有可用音色</div>';
  } catch (err) {
    elHost.innerHTML = `<div class="muted mono">加载 ElevenLabs 音色失败：${esc(err.message)}</div>`;
  }
  renderLines();
}

function fileToBase64(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = String(reader.result ?? '');
      resolve(result.includes(',') ? result.split(',')[1] : result);
    };
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
}

async function handleWavUpload(file, kind) {
  try {
    const dataBase64 = await fileToBase64(file);
    const res = await apiJson('/api/uploads/wav', {
      method: 'POST',
      body: JSON.stringify({ filename: file.name, dataBase64, kind }),
    });
    if (kind === 'reference') {
      state.refUpload = res;
      document.getElementById('ref-upload-meta').textContent =
        `${file.name} · ${res.durationSec}s · ${res.sampleRate} Hz`;
      const player = document.getElementById('ref-audio-preview');
      player.src = res.audioUrl;
      player.hidden = false;
      document.getElementById('btn-detect-spans').disabled = false;
      document.getElementById('btn-build-voice').disabled = false;
      showToast('参考音频已上传', 'ok');
    } else {
      state.bedUpload = res;
      document.getElementById('bed-meta').textContent = `${file.name} · ${res.durationSec}s`;
      document.getElementById('btn-clear-bed').hidden = false;
      showToast('环境底噪已挂载', 'ok');
    }
  } catch (err) {
    showToast(`上传 WAV 失败：${err.message}`, 'error');
  }
}

async function assembleMaster() {
  const ready = state.lines.filter((l) => l.relPath);
  if (ready.length === 0) {
    showToast('没有已生成的音频片段可供混音', 'error');
    return;
  }
  const btn = document.getElementById('btn-assemble-master');
  btn.disabled = true;
  try {
    const srRaw = document.getElementById('master-sample-rate').value;
    const payload = {
      sample_rate: srRaw === 'auto' ? 'auto' : Number(srRaw),
      channels: Number(document.getElementById('master-channels').value),
      soft_knee: Number(document.getElementById('master-soft-knee').value),
      clips: ready.map((l) => ({
        id: l.id,
        relPath: l.relPath,
        gap_ms: l.crossfade_ms > 0 ? undefined : Number(l.gap_ms ?? 0),
        crossfade_ms: l.crossfade_ms > 0 ? Number(l.crossfade_ms) : undefined,
        gain_db: Number(l.gain_db ?? 0),
        pan: Number(l.pan ?? 0),
        pan_end: l.pan_end !== undefined ? Number(l.pan_end) : undefined,
      })),
    };
    if (state.bedUpload) {
      payload.bed = {
        relPath: state.bedUpload.relPath,
        gain_db: Number(document.getElementById('bed-gain-db').value),
        loop: document.getElementById('bed-loop').checked,
      };
    }
    const res = await apiJson('/api/master/assemble', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    const box = document.getElementById('master-result');
    box.hidden = false;
    document.getElementById('master-stats').textContent =
      `${res.summary.durationSec}s · ${res.summary.sampleRate} Hz · ${res.summary.channels}ch · peak ${res.summary.peakDb} dB · rms ${res.summary.rmsDb} dB`;
    document.getElementById('master-audio-player').src = res.audioUrl;
    document.getElementById('master-download-wav').href = res.audioUrl;
    document.getElementById('master-download-timeline').href = res.timelineUrl;
    await drawWaveform(document.getElementById('master-waveform'), res.audioUrl);
    showToast('母带合成成功', 'ok');
  } catch (err) {
    showToast(`母带合成失败：${err.message}`, 'error');
  } finally {
    btn.disabled = false;
  }
}

function renderMarkdown(md) {
  const lines = String(md ?? '').split(/\r?\n/);
  const html = [];
  let inCode = false;
  let codeLang = '';
  let codeLines = [];
  let inList = false;
  let inTable = false;
  let inQuote = false;

  const inline = (s) =>
    esc(s)
      .replace(/`([^`]+)`/g, '<code>$1</code>')
      .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
      .replace(
        /\[([^\]]+)\]\((https?:\/\/[^)]+)\)/g,
        '<a href="$2" target="_blank" rel="noreferrer">$1</a>'
      );

  const closeList = () => {
    if (inList) {
      html.push('</ul>');
      inList = false;
    }
  };
  const closeTable = () => {
    if (inTable) {
      html.push('</tbody></table>');
      inTable = false;
    }
  };
  const closeQuote = () => {
    if (inQuote) {
      html.push('</blockquote>');
      inQuote = false;
    }
  };

  for (const raw of lines) {
    if (raw.startsWith('```')) {
      closeList();
      closeTable();
      closeQuote();
      if (!inCode) {
        inCode = true;
        codeLang = raw.slice(3).trim();
        codeLines = [];
      } else {
        const text = codeLines.join('\n');
        html.push(
          `<div class="code-block-wrap"><button type="button" class="btn btn-subtle copy-code-btn" data-copy="${esc(text)}">复制</button><pre><code class="lang-${esc(codeLang)}">${esc(text)}</code></pre></div>`
        );
        inCode = false;
      }
      continue;
    }
    if (inCode) {
      codeLines.push(raw);
      continue;
    }
    if (raw.startsWith('|') && raw.includes('|', 1)) {
      closeList();
      closeQuote();
      const cells = raw
        .split('|')
        .slice(1, -1)
        .map((c) => c.trim());
      if (cells.every((c) => /^[-:]+$/.test(c))) continue;
      if (!inTable) {
        html.push(
          '<table><thead><tr>' +
            cells.map((c) => `<th>${inline(c)}</th>`).join('') +
            '</tr></thead><tbody>'
        );
        inTable = true;
      } else {
        html.push('<tr>' + cells.map((c) => `<td>${inline(c)}</td>`).join('') + '</tr>');
      }
      continue;
    }
    closeTable();

    if (/^>\s?/.test(raw)) {
      closeList();
      if (!inQuote) {
        html.push('<blockquote>');
        inQuote = true;
      }
      html.push(`<p>${inline(raw.replace(/^>\s?/, ''))}</p>`);
    } else if (/^###\s+/.test(raw)) {
      closeList();
      closeQuote();
      html.push(`<h3>${inline(raw.slice(4))}</h3>`);
    } else if (/^##\s+/.test(raw)) {
      closeList();
      closeQuote();
      html.push(`<h2>${inline(raw.slice(3))}</h2>`);
    } else if (/^#\s+/.test(raw)) {
      closeList();
      closeQuote();
      html.push(`<h1>${inline(raw.slice(2))}</h1>`);
    } else if (/^[-*]\s+/.test(raw)) {
      closeQuote();
      if (!inList) {
        html.push('<ul>');
        inList = true;
      }
      html.push(`<li>${inline(raw.slice(2))}</li>`);
    } else if (raw.trim() === '') {
      closeList();
      closeQuote();
    } else {
      closeList();
      closeQuote();
      html.push(`<p>${inline(raw)}</p>`);
    }
  }
  closeList();
  closeTable();
  closeQuote();
  return html.join('\n');
}

async function loadDoc(name) {
  state.activeDoc = name;
  document.getElementById('btn-doc-guide').className =
    name === 'guide' ? 'btn btn-primary' : 'btn btn-subtle';
  document.getElementById('btn-doc-cloud').className =
    name === 'cloud' ? 'btn btn-primary' : 'btn btn-subtle';
  document.getElementById('doc-title-label').textContent =
    name === 'guide' ? 'docs/GUIDE.md' : 'docs/CLOUD_DEPLOY.md';
  try {
    const data = await apiJson(`/api/docs/${name}`);
    const body = document.getElementById('doc-content');
    body.innerHTML = renderMarkdown(data.markdown);
    body.querySelectorAll('.copy-code-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        navigator.clipboard?.writeText(btn.dataset.copy ?? '');
        showToast('命令已复制到剪贴板', 'ok');
      });
    });
  } catch (err) {
    document.getElementById('doc-content').textContent = `加载文档失败：${err.message}`;
  }
}

function switchTab(tab) {
  document.querySelectorAll('.nav-tab').forEach((btn) => {
    const active = btn.dataset.tab === tab;
    btn.classList.toggle('is-active', active);
    btn.setAttribute('aria-selected', String(active));
  });
  document.querySelectorAll('.tab-panel').forEach((panel) => {
    const active = panel.id === `panel-${tab}`;
    panel.hidden = !active;
    panel.classList.toggle('is-active', active);
  });
  if (tab === 'voices') refreshVoices();
  if (tab === 'master') renderMasterTimeline();
  if (tab === 'guide') loadDoc(state.activeDoc);
}

function openSettings() {
  const cfg = state.config ?? {};
  document.getElementById('cfg-drama-server').value = cfg.dramaServer ?? '';
  document.getElementById('cfg-irodori-server').value = cfg.irodoriServer ?? '';
  document.getElementById('cfg-asr-server').value = cfg.asrServer ?? '';
  document.getElementById('cfg-el-base').value =
    cfg.elevenLabsBaseUrl ?? 'https://api.elevenlabs.io';
  document.getElementById('cfg-el-format').value = cfg.elevenLabsOutputFormat ?? 'auto';
  document.getElementById('cfg-el-key').value = '';
  document.getElementById('cfg-el-clear').checked = false;
  document.getElementById('cfg-el-hint').textContent = cfg.elevenLabsConfigured
    ? `(已配置: ${cfg.elevenLabsKeyHint})`
    : '(未配置)';
  document.getElementById('settings-modal').hidden = false;
}

async function saveSettings(testAfter = false) {
  try {
    const body = {
      dramaServer: document.getElementById('cfg-drama-server').value.trim(),
      irodoriServer: document.getElementById('cfg-irodori-server').value.trim(),
      asrServer: document.getElementById('cfg-asr-server').value.trim(),
      elevenLabsBaseUrl: document.getElementById('cfg-el-base').value.trim(),
      elevenLabsOutputFormat: document.getElementById('cfg-el-format').value,
      elevenLabsApiKey: document.getElementById('cfg-el-key').value.trim(),
      clearElevenLabsApiKey: document.getElementById('cfg-el-clear').checked,
    };
    state.config = await apiJson('/api/config', { method: 'POST', body: JSON.stringify(body) });
    document.getElementById('cfg-el-hint').textContent = state.config.elevenLabsConfigured
      ? `(已配置: ${state.config.elevenLabsKeyHint})`
      : '(未配置)';
    showToast('设置已保存', 'ok');
    if (testAfter) {
      const h = await refreshHealth();
      const logEl = document.getElementById('health-detail-log');
      logEl.textContent = JSON.stringify(h, null, 2);
      logEl.hidden = false;
    } else {
      document.getElementById('settings-modal').hidden = true;
      refreshHealth();
    }
  } catch (err) {
    showToast(`保存失败：${err.message}`, 'error');
  }
}

function bindEvents() {
  document.querySelectorAll('.nav-tab').forEach((btn) => {
    btn.addEventListener('click', () => switchTab(btn.dataset.tab));
  });

  document.getElementById('btn-open-settings').addEventListener('click', openSettings);
  document.getElementById('btn-close-settings').addEventListener('click', () => {
    document.getElementById('settings-modal').hidden = true;
  });
  document.getElementById('btn-save-settings').addEventListener('click', () => saveSettings(false));
  document
    .getElementById('btn-test-connections')
    .addEventListener('click', () => saveSettings(true));

  document.getElementById('btn-load-preset').addEventListener('click', () => {
    const id = document.getElementById('preset-select').value || state.presets.scripts[0]?.id;
    const preset = state.presets.scripts.find((s) => s.id === id);
    if (!preset) return;
    state.lines = preset.lines.map((l) => ({
      ...l,
      audioUrl: null,
      relPath: null,
      audit: null,
      issues: [],
      busy: false,
    }));
    renderLines();
    showToast(`已加载模板：${preset.label}`, 'ok');
  });

  document.getElementById('btn-add-drama').addEventListener('click', () => {
    state.lines.push(newLine('drama3'));
    renderLines();
  });
  document.getElementById('btn-add-irodori').addEventListener('click', () => {
    state.lines.push(newLine('irodori'));
    renderLines();
  });
  document.getElementById('btn-add-elevenlabs').addEventListener('click', () => {
    state.lines.push(newLine('elevenlabs'));
    renderLines();
  });
  document.getElementById('btn-batch-run').addEventListener('click', runBatchGeneration);

  document.getElementById('btn-export-json').addEventListener('click', () => {
    const data = {
      lines: state.lines.map(({ audioUrl, relPath, audit, issues, busy, ok, ...rest }) => rest),
    };
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'zh-asmr-script.json';
    a.click();
    URL.revokeObjectURL(a.href);
  });

  document.getElementById('import-json-input').addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const parsed = JSON.parse(await file.text());
      if (!Array.isArray(parsed.lines)) throw new Error('JSON 缺少 lines 数组');
      state.lines = parsed.lines.map((l) => ({
        ...(parsed.defaults ?? {}),
        ...l,
        engine:
          l.engine ||
          (/^eleven/i.test(l.model ?? '')
            ? 'elevenlabs'
            : /irodori/i.test(l.model ?? '')
              ? 'irodori'
              : 'drama3'),
        audioUrl: null,
        relPath: null,
        audit: null,
        issues: [],
        busy: false,
      }));
      renderLines();
      showToast(`已导入 ${state.lines.length} 行台词`, 'ok');
    } catch (err) {
      showToast(`导入失败：${err.message}`, 'error');
    }
    e.target.value = '';
  });

  const container = document.getElementById('lines-container');
  const syncVoiceSibling = (el, val) => {
    const host = el.closest('.line-head-left');
    if (!host) return;
    if (el.tagName === 'SELECT') {
      const input = host.querySelector('input[data-field="voice"]');
      if (input && input.value !== val) input.value = val;
    } else if (el.tagName === 'INPUT') {
      const select = host.querySelector('select[data-field="voice"]');
      if (select) {
        const hasOpt = Array.from(select.options).some((opt) => opt.value === val);
        select.value = hasOpt ? val : '';
      }
    }
  };

  container.addEventListener('input', (e) => {
    const el = e.target;
    const idx = Number(el.dataset.idx);
    const field = el.dataset.field;
    if (!Number.isInteger(idx) || !field || !state.lines[idx]) return;
    const val = el.value;
    if (
      [
        'seed',
        'gap_ms',
        'crossfade_ms',
        'gain_db',
        'pan',
        'cfg_scale_tag',
        'cfg_scale_speaker',
        'stability',
      ].includes(field)
    ) {
      state.lines[idx][field] = val === '' ? undefined : Number(val);
      if (field === 'pan') {
        const label = el.closest('.pan-control')?.querySelector('span');
        if (label) {
          const v = Number(val);
          label.textContent = `双耳声像 (${v < -0.1 ? `左 ${Math.round(Math.abs(v) * 100)}%` : v > 0.1 ? `右 ${Math.round(v * 100)}%` : '居中'})`;
        }
        renderMasterTimeline();
      }
    } else {
      state.lines[idx][field] = val;
      if (field === 'voice') syncVoiceSibling(el, val);
    }
  });

  container.addEventListener('change', (e) => {
    const el = e.target;
    const idx = Number(el.dataset.idx);
    const field = el.dataset.field;
    if (field === 'voice' && Number.isInteger(idx) && state.lines[idx]) {
      state.lines[idx].voice = el.value;
      syncVoiceSibling(el, el.value);
      return;
    }
    if (field === 'engine') {
      const next = el.value;
      const line = state.lines[idx];
      if (!line) return;
      line.engine = next;
      line.model =
        next === 'irodori' ? 'irodori-tts-v5' : next === 'drama3' ? 'drama-3' : undefined;
      if (next === 'elevenlabs') {
        line.model_id = line.model_id || 'eleven_v3';
        if (!line.voice || line.voice === 'none') {
          line.voice = state.voices.elevenlabs[0]?.voice_id ?? '';
        }
      } else if (!line.voice) {
        line.voice = 'none';
      }
      line.nonverbal = next === 'irodori';
      line.tail_check = next === 'irodori' ? false : undefined;
      renderLines();
    }
  });

  container.addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-action]');
    if (!btn) return;
    const idx = Number(btn.dataset.idx);
    const action = btn.dataset.action;
    if (action === 'delete') {
      state.lines.splice(idx, 1);
      renderLines();
    } else if (action === 'move-up' && idx > 0) {
      [state.lines[idx - 1], state.lines[idx]] = [state.lines[idx], state.lines[idx - 1]];
      renderLines();
    } else if (action === 'move-down' && idx < state.lines.length - 1) {
      [state.lines[idx], state.lines[idx + 1]] = [state.lines[idx + 1], state.lines[idx]];
      renderLines();
    } else if (action === 'synth') {
      synthesizeOne(idx, false);
    } else if (action === 'reroll') {
      synthesizeOne(idx, true);
    } else if (action === 'insert-tag') {
      const line = state.lines[idx];
      const tagItem = state.presets.tags?.[line.engine]?.[Number(btn.dataset.ti)];
      if (!tagItem) return;
      if (tagItem.text) {
        line.text = tagItem.text;
        line.cfg_scale_tag = tagItem.cfg_scale_tag;
        line.cfg_scale_speaker = tagItem.cfg_scale_speaker;
        line.nonverbal = Boolean(tagItem.nonverbal);
      } else if (tagItem.kind === 'scope') {
        line.text = `${line.text} ${tagItem.tag}`.trim();
      } else {
        line.text = `${tagItem.tag} ${line.text}`.trim();
      }
      renderLines();
    }
  });

  // Voice Lab
  document.getElementById('btn-pick-ref').addEventListener('click', () => {
    document.getElementById('ref-wav-input').click();
  });
  document.getElementById('ref-wav-input').addEventListener('change', (e) => {
    if (e.target.files?.[0]) handleWavUpload(e.target.files[0], 'reference');
  });
  const dz = document.getElementById('ref-drop-zone');
  dz.addEventListener('dragover', (e) => {
    e.preventDefault();
    dz.classList.add('is-drag');
  });
  dz.addEventListener('dragleave', () => dz.classList.remove('is-drag'));
  dz.addEventListener('drop', (e) => {
    e.preventDefault();
    dz.classList.remove('is-drag');
    const file = e.dataTransfer?.files?.[0];
    if (file) handleWavUpload(file, 'reference');
  });
  document.getElementById('btn-refresh-voices').addEventListener('click', refreshVoices);
  document.getElementById('btn-detect-spans').addEventListener('click', async () => {
    if (!state.refUpload) return;
    try {
      const res = await apiJson('/api/voices/detect-spans', {
        method: 'POST',
        body: JSON.stringify({ relPath: state.refUpload.relPath }),
      });
      const el = document.getElementById('spans-output');
      el.textContent = JSON.stringify(res.spans, null, 2);
      el.hidden = false;
    } catch (err) {
      showToast(`检测片段失败：${err.message}`, 'error');
    }
  });
  document.getElementById('btn-build-voice').addEventListener('click', async () => {
    if (!state.refUpload) return;
    const name = document.getElementById('voice-build-name').value.trim();
    if (!name) {
      showToast('请输入音色名称', 'error');
      return;
    }
    const btn = document.getElementById('btn-build-voice');
    btn.disabled = true;
    try {
      const res = await apiJson('/api/voices/build', {
        method: 'POST',
        body: JSON.stringify({
          engine: document.getElementById('voice-build-engine').value,
          name,
          relPath: state.refUpload.relPath,
          transcript: document.getElementById('voice-build-transcript').value.trim(),
        }),
      });
      showToast(`音色已构建：${res.voiceFile}`, 'ok');
      refreshVoices();
    } catch (err) {
      showToast(`构建音色失败：${err.message}`, 'error');
    } finally {
      btn.disabled = false;
    }
  });

  // Mastering
  document.getElementById('bed-wav-input').addEventListener('change', (e) => {
    if (e.target.files?.[0]) handleWavUpload(e.target.files[0], 'bed');
  });
  document.getElementById('btn-clear-bed').addEventListener('click', () => {
    state.bedUpload = null;
    document.getElementById('bed-meta').textContent = '未挂载环境底噪';
    document.getElementById('btn-clear-bed').hidden = true;
  });
  document.getElementById('btn-assemble-master').addEventListener('click', assembleMaster);

  // Guide
  document.getElementById('btn-doc-guide').addEventListener('click', () => loadDoc('guide'));
  document.getElementById('btn-doc-cloud').addEventListener('click', () => loadDoc('cloud'));
}

async function init() {
  bindEvents();
  try {
    const [config, presets] = await Promise.all([apiJson('/api/config'), apiJson('/api/presets')]);
    state.config = config;
    state.presets = presets;

    const sel = document.getElementById('preset-select');
    sel.innerHTML = presets.scripts
      .map((s) => `<option value="${esc(s.id)}">${esc(s.label)}</option>`)
      .join('');

    if (presets.scripts[0]) {
      state.lines = presets.scripts[0].lines.map((l) => ({
        ...l,
        audioUrl: null,
        relPath: null,
        audit: null,
        issues: [],
        busy: false,
      }));
    }
    renderLines();
    await Promise.all([refreshHealth(), refreshVoices()]);
  } catch (err) {
    showToast(`初始化失败：${err.message}`, 'error');
  }
}

init();
