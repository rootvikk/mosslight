# Project Rules: Mosslight

Follow these permanent project rules for every task in this workspace.

## 1. Context7 MCP (`context7`) — Library & Tool Documentation

ALWAYS use the `context7` MCP server (`resolve-library-id` and `query-docs` via `call_mcp_tool`) to fetch current documentation **before** writing code, configuration, tests, or answering questions that rely on any external library, framework, SDK, API, or CLI tool—even when you think you know the API. Prefer Context7 over web search or memory.

Key project libraries and tools to verify with Context7 whenever using or modifying their APIs or options:
- `pixi.js` (`^8.10.2` — PixiJS v8 has major API changes from v7)
- `@playwright/test` (`^1.66.1`)
- `vite` (`^6.3.5`)
- `typescript` (`^5.8.3`)
- Python asset tools in `tools/` (`pillow`, `numpy`, `scipy`)
- Any newly introduced dependency or Web/WebGL/Web Audio API whose versioned syntax or options you are checking

### How to query Context7
1. Call `resolve-library-id` with `libraryName` (official name, e.g., `PixiJS`, `Playwright`, `Vite`) and `query` (what you are looking up), unless you already have an exact `/org/project` library ID.
2. Select the best official/primary match based on name similarity, source reputation, code snippet count, and benchmark score.
3. Call `query-docs` with:
   - `libraryId`: the selected library ID
   - `query`: a specific, single-concept query (split distinct topics into separate `query-docs` calls)
   - `language`: e.g., `TypeScript` or `Python` when applicable
   - `version`: the version pinned in `package.json` (e.g., `8.10.2` for `pixi.js`, `1.66.1` for `@playwright/test`, `6.3.5` for `vite`) or the version asked about
4. If Context7 is unavailable, returns an error, or has no match, do not retry the exact same failing query repeatedly; proceed carefully and note what could not be verified.

### Exceptions
Skip Context7 only for pure local refactors/reviews that use no new library APIs, general language syntax/math, documentation already fetched or pasted in the current conversation, or routine build/test commands (`npm run typecheck`, `npm run build`, `npm run test:e2e`).

## 2. Playwright MCP (`playwright`) — Live Browser & Visual Verification

ALWAYS use the `playwright` MCP server (via `call_mcp_tool`) whenever verifying, inspecting, or debugging live browser behavior, WebGL/PixiJS canvas rendering, visual/art/lighting changes, shaders (`PostProcessFilter`), UI/DOM overlays (`MainMenu`, `TimeCapsuleHud`), camera/input interactions, layout/responsiveness, or runtime console/network errors.

Do **not** treat `npm run typecheck` or `npm run build` alone as sufficient verification for visual, rendering, UI, or interaction changes.

### How to use Playwright MCP in this project
1. **Serve via Vite (never `file://`)**: The app uses TypeScript and ES modules bundled by Vite. Start or reuse a local dev/preview server (e.g., `npm run dev -- --host 127.0.0.1 --port 4179 --strictPort` or Vite's default port) before calling `browser_navigate`, and clean up (`browser_close` and stop any background server you started) when finished.
2. **Wait for full boot**: Before inspecting or interacting, wait until `#boot` has class `done` and `window.__game?.app?.renderer` is ready (e.g., via `browser_wait_for` / `browser_evaluate`).
3. **Check errors every run**: Check `browser_console_messages` (`level: "error"`) and `browser_network_requests` for console, WebGL, or asset-loading errors (ignoring missing `/favicon.ico` if absent).
4. **Use the right tools for DOM vs. Canvas**:
   - Use `browser_snapshot` and `browser_click` for DOM overlays (`MainMenu`, `TimeCapsuleHud`, buttons).
   - Use `browser_take_screenshot` (`scale: "css"` or `"device"`) to visually inspect `<canvas id="game">`, art/water/foliage rendering, and time-of-day phases, since canvas pixels are not exposed in accessibility snapshots. Avoid leaving temporary screenshot files in the project root after inspection.
   - Use `browser_evaluate` against `window.__game` (`app`, `world`, `cam`, `sprites`, `terrain`, `character`, `timeCycle`, `audio`, `ripples`, `wildlife`) to verify state alongside visual checks.
   - Use `browser_press_key` (`W`/`A`/`S`/`D`/Arrows, `Space`, `E`, `C`, `T`, `P`) and coordinate mouse tools (`browser_mouse_click_xy`, `browser_mouse_drag_xy`, `browser_mouse_wheel`) for in-game controls.
5. **Keep E2E tests passing**: Use Playwright MCP for interactive inspection, visual verification, and live debugging, and run `npm run test:e2e` (`playwright test`) as well when changing game runtime behavior or `tests/mosslight.spec.ts`.
