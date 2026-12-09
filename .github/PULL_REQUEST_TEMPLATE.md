## What changed

<!-- One or two sentences. Link the issue if there is one: Closes #123 -->

## Why

## How it was verified

- [ ] `npm run typecheck`
- [ ] `npm run build:server`
- [ ] `npm --prefix web run build`
- [ ] `npm test` (all contract checks pass)
- [ ] If auth/API behavior changed: exercised it against a running instance (`npm run dev:demo` or the demo worker)

## Checklist

- [ ] New or changed endpoints are covered by a contract test in `tests/contract.test.ts`
- [ ] `README.md` and the localized READMEs are updated when user-facing behavior changes
- [ ] No personal data, tokens, or `.dev.vars` values in the diff
- [ ] Public read-only demo stays read-only (writes must still return `403 ERR|demo_read_only`)
