# Isolated Obsidian GUI Harness (`scripts/gui/`)

Zero-dependency Node 24 scripts for launching a real Obsidian desktop instance against an isolated profile and deterministic synthetic vault, then inspecting and measuring it over Chrome DevTools Protocol (CDP).

## Files

- `paths.mjs` — Single source of truth for isolated paths (`artifacts/gui/*`), CDP port (`9334`, override with `LT_CDP_PORT`), Obsidian executable (`LT_OBSIDIAN_EXE`), and `assertIsolated()`.
- `make-vault.mjs` — Deterministic synthetic vault generator (seeded PRNG `20261220`) plus `artifacts/gui/expected.json` (and `--scale <N>` mode writing `artifacts/gui/vault-scale` and `artifacts/gui/expected-scale.json`).
- `cdp.mjs` — CDP client library (`connect`, `send`, `evaluate`, `screenshot`, `click`, `wheel`, `key`, `focusEmulation`, `close`) and CLI (`eval`, `shot`).
- `launch.mjs` — Copies `main.js`, `manifest.json`, `styles.css` into the isolated vault, writes `profile/obsidian.json`, spawns Obsidian with `--user-data-dir` and `--remote-debugging-port`, verifies the vault path, enables `link-triptych`, and writes `artifacts/gui/state.json`.
- `reload-plugin.mjs` — Re-copies the three build files and disables/enables `link-triptych` over CDP.
- `smoke.mjs` — Runs baseline verification against the live isolated instance, saves `artifacts/gui/shots/smoke-long-note.png` and `artifacts/gui/runs/smoke-<timestamp>.json`.
- `host-probe.mjs` — WP-S host probe without the plugin: applies a test padding class and overlay to the active Markdown view, checks position preservation (`lineBlockAtHeight` + ratio), overlay stability while scrolling, and `coordsAtPos` on plain, table, embed, frontmatter and wrapped-line links; removes everything and saves `artifacts/gui/runs/host-probe-<timestamp>.json`. Reads the private `view.editor.cm` for measurement only.
- `wp2b-check.mjs` — WP2b gate with the plugin loaded: toggles Link Triptych on `notes/Hub.md` and `notes/Long Note.md` and checks one overlay root, the `.cm-scroller` width (±2 px), native node and child preservation, the top visible line across enable/disable, non-overlapping cards inside the panes, the collapsed title group, snippets and previews, editor bridge registration (`debugStats`), hover highlights, chip reveal, same-leaf navigation and rebuild, reading mode, repeated toggling and zero `lt-` leftovers. Saves `artifacts/gui/runs/wp2b-check-<timestamp>.json` and `artifacts/gui/shots/wp2b-*.png`.
- `wp3-check.mjs` — WP3 gate: curve endpoints (each card end against the head centre of the card named in the frame's edge spec, also on the Dense Note and after a hover-only CSS head shift), hover emphasis, synced side panes (top, bottom, follow), detaching by side-pane wheel and reattaching by center scroll, resync, the sync lock, reading mode with curves and both panes locked off, and Dense Note frame cost. `recordFrames` samples a frame only when the plugin's `stats().frames` changes, so `frame-work-p95` is the p95 of frames that did plugin work.
- `wp4-check.mjs` — WP4a gate: card-click focus transitions forward and back (landing, no bare cards, focus, typed keys and hotkeys blocked while `is-transitioning`, Enter twice, Escape finishes, mod-click opens without a transition, the destination flash and its computed color, curves after the reveal, zero `lt-` leftovers).
- `wp4b-check.mjs` — WP4b gate: external-navigation ghosts and FLIP, enter and exit motion, exit interrupted by re-enable, view replace, tab close and plugin unload, zero ms and reduced motion, Dense Note frame cost (INFO). It counts only animations whose target is an `lt-` element (the CodeMirror cursor blink is a document animation too).
- `wp5-check.mjs` — WP5a gate: narrow-width fit (full, shrunk, single rail, none and recovery, also when enabled at a single width), the first visible center line kept at fixed baselines across fit steps, rail switching and keyboard activation, the first published frame of an unfolded pane (visible cards, no overlaps, curves, no endpoint misses), sync state across folding, outlinks added while folded, width changes during a card transition, a single-pane transition, the first visible line kept when toggling and when a sidebar opens and closes, in live preview and source mode, dark theme and in-document backlinks at a narrow width, a tab closed with a pending pane focus, and a popout window. Each unfold frame is judged on its last sample, normally the one a sentinel `ResizeObserver` takes after every callback of the frame and its layout, before the paint (see Known Pitfalls). Resizes the isolated window through `@electron/remote` (test code only). At the end it closes the tabs and popouts it opened and restores the window size, plugin settings, theme, in-document backlinks, sidebars and the triptych state of the tabs it found; a failed restore step fails the run.
- `wp5b-check.mjs` — WP5b gate: one tab stop per pane, the pane focus commands from the editor, the command palette and a rail, arrow/Home/End movement, Escape back to the center, and the empty-pane message. Opens its own tab and a temporary note under `__wp5b/` (only what it created is deleted), resizes the window through `@electron/remote` and restores the window, sidebars, active tab and triptych states it found. Saves `artifacts/gui/runs/wp5b-check-<timestamp>.json`.
- `wp5c-check.mjs` — WP5c gate: reading-mode curves on temporary notes under `__wp5c/` (only what it created is deleted). Per occurrence, one path joins the alias element (found by its text) and the named card head within 2 px; links in a closed `%%` comment and in a footnote definition have no curve while their controls do; a link after an inline unclosed `%%` does; the curve follows a reading scroll within two frames with both panes locked off; one record per section after the plugin is re-enabled; curves return without input after `vault.modify`; and two notes with the same name and text draw no curve to each other's sections in any painted frame of a switch, once started from a task and once from inside a rAF callback (which leaves a painted frame still showing the old note). INFO counters: section lookups per frame, invalidations by flag, tabs per frame, post-processor records, frame work. Saves `artifacts/gui/runs/wp5c-check-<timestamp>.json`.
- `switch-check.mjs` — Note switch gate: the outgoing cards are those of the note in the center however the switch and the workspace events interleave. Compares every sample with the cards of the same note opened on its own: a `layout-change` while the note is still being read (the cards stay with the text shown until the new text arrives), leaving an edited note while Obsidian saves it (1.14 empties its editor meanwhile, 1.16 does not), a note opened in an inactive tab, and pairs of quick file explorer clicks with and without a slow disk read. Slows the disk by wrapping `app.vault.read` and `modify` in the page. Opens its own tab and a temporary note under `__switch/` (only what it created is deleted). Takes 35 to 65 seconds. Saves `artifacts/gui/runs/switch-check-<timestamp>.json`.
- `panes-check.mjs` — Pane choice gate: the header and ribbon menus by real clicks, every view (note only, either pane, both) with the center width, the curves, the first visible line and the overlay kept across switches, no flash of a hidden pane while entering, the show and focus commands, card transitions with one pane, a width that fits one pane but not two, a rail that becomes hidden, reading mode, the default setting, and no leftovers when turned off. Opens and closes its own tabs and restores the window size, sidebars and setting. About 50 seconds.
- `similar-check.mjs` — Similar notes gate, with a stand-in for the Verbex plugin object so lists and timing are fixed: nothing differs without Verbex, the strip stays folded and asks nothing until a real click opens it, the center keeps its width and first line, curves stay below the strip, slow, failed, empty and late answers, the pane the strip sits in for every view and rail, sync kept when the browser cuts a pane's scroll, opening a note, a press during an arrival, and merging in both directions through the Note composer core plugin with unsaved edits, properties, links from a third note, the cursor and the scroll position. Works on temporary notes under `__similar/` (only what it created is deleted, also from the vault's `.trash`) and sets `trashOption` to `local` meanwhile, so nothing reaches the system trash. The real Verbex is not needed. About 50 seconds. Saves `artifacts/gui/runs/similar-check-<timestamp>.json`.
- `stop.mjs` — Terminates only the PID stored in `artifacts/gui/state.json`, after confirming (via `proc.mjs`) that its command line carries our `--user-data-dir`, and deletes `state.json`.
- `proc.mjs` — `isIsolatedObsidian(pid)`: reads a process command line on Windows and accepts only the isolated profile.

## Usage Order

Run all commands from the repository root (`obsidian-link-triptych/`):

```powershell
# 1. Build the plugin bundle (skip if running host experiments with --no-build-check)
npm.cmd run build

# 2. Generate the deterministic synthetic vault and expected.json
node scripts/gui/make-vault.mjs

# 3. Launch isolated Obsidian on CDP port 9334
node scripts/gui/launch.mjs

# 4. Run smoke verification and capture native DOM baseline + screenshot
node scripts/gui/smoke.mjs

# 5. Stop the isolated instance when done
node scripts/gui/stop.mjs
```

Additional commands:

```powershell
# Launch without built main.js (e.g. host DOM/CM6 experiments)
node scripts/gui/launch.mjs --no-build-check

# Rebuild and hot-reload plugin into the running isolated instance
npm.cmd run build
node scripts/gui/reload-plugin.mjs

# Ad-hoc CDP evaluation or screenshot
node scripts/gui/cdp.mjs eval "app.vault.getName()"
node scripts/gui/cdp.mjs shot check.png

# Generate large synthetic vault for 10k-note performance testing
node scripts/gui/make-vault.mjs --scale 10000
```

## Safety Rules

- **Isolated paths only**: Every generated or deleted path passes through `assertIsolated()`, which enforces that the path stays strictly under `<repo>/artifacts/gui/` and rejects any path with an `AppData` segment (where the default Obsidian profile lives).
- **Never use Obsidian CLI (`Obsidian.com`)**: The CLI attaches to whichever Obsidian instance started first, which could be the user's production vault. Always launch `Obsidian.exe` directly with `--user-data-dir` and `--remote-debugging-port`.
- **Verify vault path before touching anything**: `launch.mjs`, `reload-plugin.mjs`, and `smoke.mjs` all assert `app.vault.adapter.basePath === artifacts/gui/vault` over CDP before running any vault or plugin operation.
- **Stop by recorded PID only**: `stop.mjs` calls `process.kill(pid)` strictly on the PID recorded in `artifacts/gui/state.json`, and refuses when that PID no longer belongs to the isolated profile (PID reuse). Never kill processes by executable name. The user's own Obsidian may be running at the same time; it is a separate instance because the profile directory differs.
- **Trust dialog**: the first open of the synthetic vault shows "Do you trust the author of this vault?". `launch.mjs` repeats `app.plugins.setEnable(true)` (checked with `isEnabled()`, Obsidian 1.14.4 has no `enabled` property) and clicks the dialog's non-cancel button until the plugin is loaded. A single early `setEnable(true)` is undone by the dialog.
- **Comments are indexed**: Obsidian 1.14.4 indexes `[[...]]` inside `%% ... %%` (but not inside HTML comments, math, quoted fences or after `\[[`). `smoke.mjs` therefore reports `long-note-cache-counts` as INFO with `linksDelta: 1`.

## Known Pitfalls

- **Occluded window pauses `requestAnimationFrame`**: on Windows, Chromium's native occlusion calculation set `document.visibilityState` to `hidden` while the window was covered or the screen was locked, and `rAF` stopped. `focusEmulation(true)` and `Page.bringToFront` did not help. `launch.mjs` therefore passes `--disable-features=CalculateNativeWinOcclusion`, `--disable-renderer-backgrounding`, `--disable-background-timer-throttling` and `--disable-backgrounding-occluded-windows`. An instance started before that change must be restarted (`stop.mjs`, then `launch.mjs`). The frame gates still check `visibilityState` first and stop when it is `hidden`.
- **The older gates do not size the window**: `smoke.mjs` and `wp2b-check.mjs` to `wp4b-check.mjs` run at whatever size the window has. At an inner width near 800 the narrow-width fit folds a pane, and many of their checks fail. A probe that leaves the window narrow invalidates the next run. Set the window to an inner width of about 1240 first (`wp5-check.mjs` restores the size it found).
- **Another Obsidian version**: with the isolated instance stopped, put `obsidian-<version>.asar` (copied, never moved, from an Obsidian profile that updated itself) into `artifacts/gui/profile/`. `launch.mjs` then runs that version. Delete the copy to return to the installed one.
- **A rAF sample may run ahead of the plugin frame**: card content arrives in a task between frames and asks for a plugin frame there. A `requestAnimationFrame` callback the gate registered a frame earlier runs before that plugin frame in the same frame, and sees cards that grew but have not moved yet. The plugin frame fixes them before the paint. A check on what a frame paints therefore samples after every callback of the frame: `wp5-check.mjs` resizes a hidden sentinel in each loop frame and samples in its `ResizeObserver` callback, which runs after all rAF callbacks and the layout, before the paint. The sentinel's observer is made again in each loop frame, so it reports after observers made before it (the panes' own, made when they unfold); an observer made later in the same frame, or a deeper observer pass, can still run after it. `unended` lists loop frames without a sentinel sample. A probe that moves a card from an observer callback after the plugin frame, for one frame only, fails exactly that frame. Elements moved by `translate` send no `ResizeObserver` notice of their own, so observing the cards alone is not enough.
- **Hot-reload limitations**: `reload-plugin.mjs` (`disablePluginAndSave` + `enablePluginAndSave`) is convenient for small changes, but larger updates affecting workspace tab state, CodeMirror extensions, or cached state may require a full restart (`stop.mjs` followed by `launch.mjs`).
- **Spaces in paths on Windows**: Always pass `--user-data-dir=<path>` as an element in `spawn`'s `args` array (never concatenated through a shell command string) so spaces in repository paths are preserved intact.
- **Obsidian parser vs. scanner differences**: `smoke.mjs` records `notes/Long Note.md` `getFileCache().links`/`embeds` count mismatches as `INFO` rather than `FAIL` so differences in how Obsidian parses edge cases (such as HTML comments) remain visible without masking real harness failures.
