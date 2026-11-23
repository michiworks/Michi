# Focused verification

Choose coverage using the testing workflow in `AGENTS.md`. Run commands from
the repository root.

- Frontend tests: pass all selected files for the same configuration to one
  `npm test -w frontend --` invocation. Paths are relative to `frontend/`.
  Keep file isolation enabled.
- Browser tests: pass the selected specs for the same browser and server
  configuration to one `npm run test:e2e --` invocation. Set `E2E_PORT` to an
  unused port for each run. This entry point builds shared code. Run development
  and production checks separately.
- Static screenshots: wait for the expected content, layout and relevant
  animations to settle. When font loading affects the result, await
  `document.fonts.ready` before capturing. For flicker, streaming, long-press
  and motion checks, preserve the observation window and frame cadence being
  tested.
