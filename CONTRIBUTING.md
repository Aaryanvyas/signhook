# Contributing to `signhook`

Contributions are welcome!

## Development Setup

Requirements: **Node.js 20+** and **npm**.

```bash
git clone https://github.com/Aaryanvyas/signhook.git
cd signhook
npm install
npm test
```

## Guidelines

- Keep **zero runtime npm dependencies** (`dependencies` stays empty).
- Every new webhook signature provider in `src/signing.ts` or preset in `src/presets.ts` should include unit + server integration tests in `src/tests/`.
- Comment on an open issue to claim it before opening a PR.
