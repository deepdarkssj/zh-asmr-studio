# Contributing to zh-asmr-studio

Thanks for your interest in contributing to **zh-asmr-studio** (extended from [`shino369/japanese-tts-asmr`](https://github.com/shino369/japanese-tts-asmr))!

This repository packages an Agent Skill, zero-dependency Node.js ESM CLI toolkit, and Studio WebUI for Chinese/Japanese speech synthesis, whispered ASMR production, Irodori-TTS v5 ear-licking SFX, ElevenLabs hybrid TTS, take QA, and binaural stereo mastering with [speech.cpp](https://github.com/nyosegawa/speech.cpp) and [irodori-cpu](https://github.com/nyosegawa/irodori-cpu). See [SKILL.md](../SKILL.md) and `docs/` / `references/` for the workflow and CLI contract.

## Prerequisites

- **Node.js 22+** (`engines.node >=22`)
- **pnpm 12.14.0+**, managed via Corepack (`corepack enable`) — do not use `npm`
- Optional for live synthesis / QA smoke tests: [`speech.cpp`](https://github.com/nyosegawa/speech.cpp) (`0.20.0+` recommended for `haas-ja-v1.5`), [`irodori-cpu`](https://github.com/nyosegawa/irodori-cpu), or `ffmpeg` (for `make-voice.mjs --detect-spans`)

## Local Setup

```bash
git clone https://github.com/deepdarkssj/zh-asmr-studio.git
cd zh-asmr-studio
corepack enable
pnpm install --frozen-lockfile
pnpm check
```

## Making Changes

1. **Branch from `main`** using `<type>/<brief-description>` (for example, `fix/wav-extensible-parser` or `feat/batch-continuation`). Never commit directly on `main`.
2. **Write tests alongside code changes under `scripts/`.** The Vitest suite (`scripts/**/*.mjs`) requires at least **95% coverage** (statements, branches, functions, and lines).
3. **Keep runtime dependencies at zero.** The CLI scripts under `scripts/` use Node.js built-ins alone. `pnpm-workspace.yaml` enforces a 7-day `minimumReleaseAge` and restricts build scripts for dev dependencies.
4. **Keep docs and examples in sync.** Update [SKILL.md](../SKILL.md) and `references/` when behavior changes, keep `examples/*.json` aligned with the quick-start commands, and keep `README.md` and `README.ja.md` in sync.
5. **Never commit generated audio, model weights, voice files, or secrets.** `work/`, `*.wav`, `*.mp3`, `*.flac`, `*.mp4`, `*.gguf`, `.env*`, `*.key`, and `*.pem` must stay untracked. Never upload recordings of a real person without their consent.

## Quality Gate

Before opening a pull request, run the full check suite and verify it passes cleanly:

```bash
pnpm check
```

(`pnpm check` runs `pnpm format:check` and `pnpm test:coverage`.)

## Commit & Pull Request Conventions

- **Conventional Commits**:
  - Format: `<type>(<scope>): <description>` (for example, `fix(wav): support WAVE_FORMAT_EXTENSIBLE 24-bit PCM` or `docs(asmr): add whispered lip-sound anchor tips`)
  - Types: `feat`, `fix`, `refactor`, `docs`, `test`, `chore`, `style`, `perf`, `ci`, `build`
  - Description: imperative mood, lowercase, ≤50 characters, no trailing period
- Do not add attribution lines (`Co-Authored-By`, `Generated with …`) to commits or PRs.
- Use a Conventional Commit title for your PR and fill out the pull request template (what/why, how to verify, breaking changes).

## Security

To report a security issue, please follow [.github/SECURITY.md](./SECURITY.md) instead of opening a public issue.
