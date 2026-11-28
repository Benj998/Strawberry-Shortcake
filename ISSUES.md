# Issues

File bugs as `[A]`, `[B]` or `[C]` (or `[shared]` for the contract). The part's owner fixes it, adding a regression test first.

## Open

- **[shared]** On Windows, `npm test` and `npm run test:*` run **zero tests** and still report a pass. npm runs scripts through cmd.exe there, which keeps the single quotes around the globs (`'client/test/**/b-*.test.js'`), so no file matches. Fix: use escaped double quotes in `package.json` so Node expands the globs on every OS. Workaround until then: run `node --test 'client/test/**/b-*.test.js'` from Git Bash.
- **[A] suggestion** `visible` entries carry no radius, so the client has to guess the size of rocks and wrecks (it seeds one from the id). An optional `r` on `visible` items (allowed under "adding is fine") would let the view draw them at their true size. The client already uses `item.r` when it is there.

## Cut list

In cut order, from PLAN.md section 10: second-order bounces, proximity engine noise, thermal layers, view atmosphere (vignette, sway), spectator echo lines. Audio and the end-of-round reveal are never cut.
