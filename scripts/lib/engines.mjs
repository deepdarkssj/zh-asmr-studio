/**
 * Engine registry, capability profiles, server routing, and curated ASMR tag recipes
 * for Drama-3 (Chinese/multilingual), Irodori-TTS v5 (non-verbal ear-licking SFX),
 * ElevenLabs (cloud v3/v4/multilingual), Qwen3-TTS, and OpenAI-compatible HTTP servers.
 */

export const ASMR_TAG_PRESETS = {
  drama3: [
    { label: '耳边轻声', tag: '[轻声贴耳]', kind: 'cue' },
    { label: '气声低语', tag: '[气声低语]', kind: 'cue' },
    { label: '极近耳语', tag: '[whispering]', kind: 'cue' },
    { label: '轻叹息', tag: '[轻叹]', kind: 'event' },
    { label: '深呼吸', tag: '[soft inhale]', kind: 'event' },
    { label: '轻呼气', tag: '[breathy sigh]', kind: 'event' },
    { label: '轻笑', tag: '[soft chuckle]', kind: 'event' },
    { label: '长停顿', tag: '[long pause]', kind: 'event' },
    { label: '耳语包裹', tag: '<whisper>...</whisper>', kind: 'scope' },
    { label: '轻柔包裹', tag: '<soft>...</soft>', kind: 'scope' },
    { label: '放慢语速', tag: '<slow>...</slow>', kind: 'scope' },
  ],
  irodori: [
    {
      label: '轻啄吻',
      text: '<soft>[playful, teasing, breathy][soft kissing sound]ちゅっ……[lip smack]ちゅっ……ふふ。</soft>',
      cfg_scale_tag: 7.5,
      cfg_scale_speaker: 3.2,
      nonverbal: true,
    },
    {
      label: '湿吻/吸吮',
      text: '<soft>[breathy, intimate][wet sucking and lip-smacking sounds]んむっ……[wet kissing sound]ちゅぱっ……[wet mouth sound and breathy sigh]はぁ……</soft>',
      cfg_scale_tag: 8.1,
      cfg_scale_speaker: 3.1,
      nonverbal: true,
    },
    {
      label: '经典舔耳 (SFX)',
      text: '<soft>[intimate, breathy][wet mouth and tongue sounds]んっ……[wet licking and sucking sounds]れろっ……ちゅるっ……ぺろっ……[wet sucking and slurping sounds]じゅるっ……ちゅぱっ……[wet mouth sound and breathy sigh]はぁ……</soft>',
      cfg_scale_tag: 8.1,
      cfg_scale_speaker: 3.1,
      nonverbal: true,
    },
    {
      label: '一镜到底吻→舔耳',
      text: '<soft>[intimate, breathy][soft inhale][wet kissing sound]んちゅっ……[wet mouth sound and breathy sigh]はぁ……[wet mouth and tongue sounds]んっ……[wet licking and sucking sounds]れろっ……ちゅぱっ……ぺろっ……[wet sucking and slurping sounds]ちゅるっ……ちゅぱっ……[wet mouth sound and breathy sigh]ふぅ……はぁ……</soft>',
      cfg_scale_tag: 8.2,
      cfg_scale_speaker: 3.0,
      nonverbal: true,
    },
    {
      label: '短节奏啾啪',
      text: '<soft>[intimate, breathy][accompanied by continuous wet mouth sounds]んむっ……[rhythmic wet mouth sounds]ちゅぷっ……ちゅぱっ……ちゅっ……[wet sucking and lip-smacking sounds]んっ……[wet mouth sound and breathy sigh]はぁ……</soft>',
      cfg_scale_tag: 8.0,
      cfg_scale_speaker: 3.1,
      nonverbal: true,
    },
    {
      label: '轻吞咽音',
      text: '<soft>[intimate, breathy][soft kissing sound]ちゅっ……[pause][audible swallow]んくっ……ごくん……[wet mouth sound and breathy sigh]はぁ……</soft>',
      cfg_scale_tag: 8.0,
      cfg_scale_speaker: 3.1,
      nonverbal: true,
    },
  ],
  elevenlabs: [
    { label: '耳语 [whispers]', tag: '[whispers]', kind: 'cue' },
    { label: '低语 [whispering]', tag: '[whispering]', kind: 'cue' },
    { label: '轻柔 [softly]', tag: '[softly]', kind: 'cue' },
    { label: '轻叹 [sighs]', tag: '[sighs]', kind: 'event' },
    { label: '呼气 [exhales]', tag: '[exhales]', kind: 'event' },
    { label: '轻笑 [chuckles]', tag: '[chuckles]', kind: 'event' },
    { label: '停顿 [long pause]', tag: '[long pause]', kind: 'event' },
  ],
};

const ENGINE_ALIASES = new Map([
  ['drama3', 'drama3'],
  ['drama-3', 'drama3'],
  ['irodori', 'irodori'],
  ['irodori-v5', 'irodori'],
  ['irodori-tts', 'irodori'],
  ['elevenlabs', 'elevenlabs'],
  ['eleven', 'elevenlabs'],
  ['qwen3-tts', 'qwen3-tts'],
  ['qwen3', 'qwen3-tts'],
  ['openai', 'openai-compat'],
  ['openai-compat', 'openai-compat'],
]);

const ENGINE_PROFILES = {
  drama3: {
    engine: 'drama3',
    sampleRate: 44100,
    defaultTailCheck: false,
    defaultLang: 'auto',
    defaultAsr: 'qwen3-asr-0.6b',
    supportsContinuation: false,
    disallowedOpts: new Set([
      'instructions',
      'voice_caption',
      'speed',
      'seconds',
      'duration_scale',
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
      'cfg_guidance_mode',
      'speaker_kv_scale',
      'speaker_kv_min_t',
      'speaker_kv_max_layers',
      'codec_decoder',
      'do_sample',
      'code_predictor_do_sample',
      'code_predictor_top_k',
      'code_predictor_top_p',
      'code_predictor_temperature',
    ]),
  },
  irodori: {
    engine: 'irodori',
    sampleRate: 48000,
    defaultTailCheck: true,
    defaultLang: 'ja',
    defaultAsr: 'haas-ja-v1.5',
    supportsContinuation: true,
    disallowedOpts: new Set([
      'experts_on_cpu',
      'do_sample',
      'code_predictor_do_sample',
      'code_predictor_top_k',
      'code_predictor_top_p',
      'code_predictor_temperature',
    ]),
  },
  elevenlabs: {
    engine: 'elevenlabs',
    sampleRate: 44100,
    defaultTailCheck: false,
    defaultLang: 'zh',
    defaultAsr: 'qwen3-asr-0.6b',
    supportsContinuation: false,
    disallowedOpts: new Set(),
  },
  'qwen3-tts': {
    engine: 'qwen3-tts',
    sampleRate: 24000,
    defaultTailCheck: false,
    defaultLang: 'zh',
    defaultAsr: 'qwen3-asr-0.6b',
    supportsContinuation: false,
    disallowedOpts: new Set([
      'voice_caption',
      'speed',
      'seconds',
      'duration_scale',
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
      'cfg_guidance_mode',
      'speaker_kv_scale',
      'speaker_kv_min_t',
      'speaker_kv_max_layers',
      'codec_decoder',
      'experts_on_cpu',
    ]),
  },
  'openai-compat': {
    engine: 'openai-compat',
    sampleRate: 44100,
    defaultTailCheck: false,
    defaultLang: 'auto',
    defaultAsr: 'qwen3-asr-0.6b',
    supportsContinuation: false,
    disallowedOpts: new Set(),
  },
};

/** Resolve canonical engine id from explicit engine/provider or model name. */
export function resolveEngine(line = {}) {
  const explicit = line.engine ?? line.provider;
  if (typeof explicit === 'string' && explicit.trim()) {
    const key = explicit.trim().toLowerCase();
    const mapped = ENGINE_ALIASES.get(key);
    if (!mapped) {
      throw new Error(`Unknown engine/provider "${explicit}"`);
    }
    return mapped;
  }
  const model = String(line.model ?? '');
  if (/^eleven/i.test(model)) return 'elevenlabs';
  if (/drama/i.test(model)) return 'drama3';
  if (/irodori/i.test(model)) return 'irodori';
  if (/qwen3-tts/i.test(model)) return 'qwen3-tts';
  return 'openai-compat';
}

/** Return capability profile for a canonical engine id. */
export function getEngineProfile(engine) {
  return ENGINE_PROFILES[engine] ?? ENGINE_PROFILES['openai-compat'];
}

/** Resolve HTTP server base URL for an engine with explicit per-engine override priority. */
export function resolveServerForEngine(engine, merged = {}, opts = {}) {
  if (merged.server) return merged.server;
  if (opts.servers?.[engine]) return opts.servers[engine];
  if (engine === 'drama3' && opts.dramaServer) return opts.dramaServer;
  if (engine === 'irodori' && opts.irodoriServer) return opts.irodoriServer;
  if (merged.servers?.[engine]) return merged.servers[engine];
  return opts.server;
}

/**
 * Parse a speech.cpp HTTP 404 error body (raw text or JSON with escaped quotes)
 * and return a one-shot retry directive when the server names its served model
 * or allows omitting "model".
 */
export function resolveServedModelRetry(errText, currentModel) {
  let msg = String(errText);
  if (msg.trim().startsWith('{')) {
    try {
      const parsed = JSON.parse(msg);
      const extracted = parsed?.error?.message ?? parsed?.message;
      if (typeof extracted === 'string') msg = extracted;
    } catch {
      // Keep raw string for truncated or non-JSON bodies.
    }
  }
  const servedMatch = msg.match(/this server serves \\?"([^"\\]+)\\?"/i);
  const servedModel = servedMatch ? servedMatch[1] : null;
  if (servedModel && servedModel !== currentModel) {
    return { retry: true, model: servedModel };
  }
  if (/leave \\?"model\\?" out/i.test(msg) && currentModel) {
    return { retry: true, model: null };
  }
  return { retry: false, model: null };
}
