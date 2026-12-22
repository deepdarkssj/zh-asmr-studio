# Security Policy

## Supported Versions

Security fixes are applied to the latest `0.x` release and the `main` branch.

| Version        | Supported |
| -------------- | --------- |
| `1.x` (latest) | Yes       |
| `main`         | Yes       |
| Older releases | No        |

## Reporting a Vulnerability

**Please do not report security vulnerabilities through public GitHub issues, discussions, or pull requests.**

Instead, use [GitHub Private Vulnerability Reporting](https://github.com/deepdarkssj/zh-asmr-studio/security/advisories/new) to submit a confidential report directly to the maintainer.

When submitting a report, please include as much of the following as you can:

- The affected script or module (for example: `scripts/audit-take.mjs`, `scripts/batch-tts.mjs`, `scripts/assemble-asmr.mjs`, `scripts/make-voice.mjs`, `scripts/webui-server.mjs`, `scripts/lib/elevenlabs.mjs`, `scripts/lib/wav.mjs`, or `scripts/lib/cli.mjs`)
- The commit SHA or version, OS, and Node.js / pnpm / `speech.cpp` versions
- Clear reproduction steps or a minimal proof of concept
- The potential impact and any suggested remediation

> Never include real API keys, access tokens, credentials, `.env` file contents, or private voice recordings in your report.

## Response Process

`zh-asmr-studio` is maintained on a best-effort basis. You can expect an initial acknowledgment within 7 days. Once a report is confirmed, we will work on a fix and coordinate disclosure before publishing details.
