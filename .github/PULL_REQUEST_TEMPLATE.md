## What & Why

<!-- Summarize what changed and why it is needed. Link related issues if any (e.g. Closes #123). -->

## How to Verify

<!-- List the commands run or manual steps needed to verify this change (e.g. pnpm check, live speech.cpp smoke test). -->

- `pnpm check`

## Breaking Changes

<!-- Describe any breaking changes and migration steps, or leave as "None." -->

None.

## Checklist

- [ ] PR title follows Conventional Commits (`<type>(<scope>): <description>`)
- [ ] `pnpm check` passes locally (Prettier + Vitest ≥95% coverage)
- [ ] Scripts under `scripts/` remain zero runtime dependencies and UTF-8 safe across Windows / macOS / Linux
- [ ] No generated audio, model weights, voice files, or credentials are committed (`work/`, `*.wav`, `*.gguf`, `.env*`, `*.key`, `*.pem`)
