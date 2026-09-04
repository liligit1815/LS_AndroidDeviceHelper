# Prototype Instructions

Run the local server yourself and open the preview in the browser available to this environment. Do not give the user server-start instructions when you can run it.

Before making substantial visual changes, use the Product Design plugin's `get-context` skill when the visual source is unclear or no longer matches the current goal. When the user gives durable prototype-specific design feedback, preferences, or decisions, record them in `AGENTS.md`.

When implementing from a selected generated mock, treat that image as the source of truth for layout, component anatomy, density, spacing, color, typography, visible content, and hierarchy.

Durable UI decisions from browser annotations:

- Keep connected devices in a horizontal tab strip. Device labels may adapt to available width and device count, but the selected device and connection state must remain legible.
- Keep the top-right control region aligned to the task rail and drive both expanded widths from the same layout token.
- The task rail collapses toward the right and restores from the compact rail without losing the current task state.
- Do not expose 投屏 as a standalone primary-navigation item. Keep the full scrcpy entry inside the ADB workspace; the device overview may retain a high-frequency start/stop shortcut.

Build app UI in `src/`. Keep `.openai/hosting.json`, `worker/index.js`, `scripts/prepare-sites-build.mjs`, and `tests/sites-worker.test.mjs` intact so the same local prototype can be handed to Sites. Before a Sites handoff, run `npm run build` and `npm run test:sites`; the build must leave `dist/client/index.html`, `dist/server/index.js`, and `dist/.openai/hosting.json`.
