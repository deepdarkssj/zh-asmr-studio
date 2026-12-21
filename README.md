<p align="center">
  <img src="assets/banner.png" alt="japanese-tts-asmr — Local Japanese TTS & Whispered ASMR Toolkit" width="100%" />
</p>

# japanese-tts-asmr

[日本語](README.ja.md) · [Listen to A Whispered Goodnight · Japanese ASMR (2:16)](https://shino369.github.io/japanese-tts-asmr/)

An Agent Skill and zero-dependency Node.js CLI toolkit for generating **local Japanese speech, character lines, narration, and whispered ASMR tracks** with [speech.cpp](https://github.com/nyosegawa/speech.cpp) and [irodori-cpu](https://github.com/nyosegawa/irodori-cpu).

## Install as an Agent Skill

```bash
npx skills add shino369/japanese-tts-asmr
```

Works with Claude Code, OpenAI Codex CLI, Antigravity (`agy`), DeepSeek Harness (`dsh`), and any Agent Skills–compatible harness. The skill entry point is [`SKILL.md`](SKILL.md).

## What's inside

- **Production skill & field guides**
  - [`SKILL.md`](SKILL.md) — runtime/model selection, voice design, native tags, streaming, long-form narration, QA loop, and pitfalls
  - [`references/asmr.md`](references/asmr.md) — whispered ASMR direction, `<soft>` vs `<whisper>` isolation, wet/mouth-sound anchoring (`cfg_scale_tag` / `cfg_scale_speaker`), hypnotic pacing, and Haas-ja-v1.5 SFX-leak screening
  - [`references/irodori.md`](references/irodori.md) — Irodori-TTS v5 (RF, MF, PDD4, PDD2) and v4.1 tags, voice captions, and v5 continuation
  - [`references/drama3ja.md`](references/drama3ja.md) & [`references/drama3ja-tags.md`](references/drama3ja-tags.md) — Drama-3-Japanese setup, reference prep, and tag guide
  - [`references/irodori-cpu.md`](references/irodori-cpu.md) — CPU-only v5 runtime (`irodori-cpu`)
  - [`references/benchmark.md`](references/benchmark.md) — memory, first-audio latency, CER, and RTFx measurements
- **Bundled CLI scripts** (Node.js ≥ 24, pure ESM, zero runtime dependencies)
  - [`scripts/audit-take.mjs`](scripts/audit-take.mjs) — WAV clipping/silence check, Irodori 50 ms `-35 dB` tail cut-off detection, and `speech asr haas-ja-v1.5` word coverage or `--nonverbal` SFX-leak screening
  - [`scripts/batch-tts.mjs`](scripts/batch-tts.mjs) — UTF-8 safe JSON manifest synthesis (`speech serve` HTTP or `speech tts` CLI) with automatic QA seed retry and Irodori v5 continuation auto-trimming
  - [`scripts/assemble-asmr.mjs`](scripts/assemble-asmr.mjs) — seamless 48 kHz WAV mastering with cosine fades, raised-cosine crossfades, C¹ soft-knee limiting, and timestamped timeline JSON output
  - [`scripts/make-voice.mjs`](scripts/make-voice.mjs) — UTF-8 safe `speech voice` wrapper (avoids Windows PowerShell 5.1 Japanese encoding issues), reference duration checks, Drama 3 `--auto-transcript` via `haas-ja-v1.5`, and `ffmpeg` silence span suggestions

## Quick start (CLI scripts)

Requires **Node.js ≥ 24** and [`speech.cpp`](https://github.com/nyosegawa/speech.cpp) (`0.20.0+` recommended for `haas-ja-v1.5` QA).

```bash
# 1. Build a voice file safely on any OS (including Windows PowerShell)
node scripts/make-voice.mjs --model irodori-tts-v5 --out voices/echan-irodori.voice.gguf ref.wav

# For Drama-3-Japanese (uses local GGUF path): auto-transcribe reference WAV with Haas-ja-v1.5
node scripts/make-voice.mjs --model "./models/Drama-3-Japanese-Q4_K.gguf" --out voices/echan.voice.gguf --auto-transcript ref.wav

# 2. Start a local speech.cpp server with your voice registered (or omit --server to use `speech tts` CLI with manifest `voice_file`)
speech serve irodori-tts-v5 --port 8199 --add-voice echan=voices/echan-irodori.voice.gguf

# 3. Batch-generate an ASMR script with automatic tail-check & Haas QA retry (manifest paths resolve relative to the manifest)
node scripts/batch-tts.mjs examples/whisper-asmr.json --out-dir work/takes --server http://127.0.0.1:8199

# 4. Audit a single take or directory of takes (use --nonverbal for ear-licking / chupa takes)
node scripts/audit-take.mjs work/takes --asr haas-ja-v1.5
node scripts/audit-take.mjs work/takes/03_ear_lick_sfx.wav --asr haas-ja-v1.5 --nonverbal --no-tail-check

# 5. Assemble takes into a seamless 48 kHz master WAV + timestamped timeline JSON
node scripts/assemble-asmr.mjs examples/timeline.json --out work/master.wav --timeline work/timeline.json
```

> **Note (`speech.cpp 0.20.0`):** Do not co-load a TTS model + `haas-ja-v1.5` with `--add-voice` in one `speech serve` process ([nyosegawa/speech.cpp#307](https://github.com/nyosegawa/speech.cpp/issues/307)). Run `speech asr haas-ja-v1.5` standalone (which `audit-take.mjs` and `batch-tts.mjs` do automatically).

## Development

```bash
pnpm install
pnpm check   # prettier --check + vitest run --coverage (95% threshold)
```

## License

MIT — see [`LICENSE`](LICENSE). Model weights carry their own upstream licenses (see [`SKILL.md`](SKILL.md)).

The [E-chan](https://github.com/shino369/echan#license) artwork, banner, animation and demo video are excluded from the MIT license. © shino369. All rights reserved.
