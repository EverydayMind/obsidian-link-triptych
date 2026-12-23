# Link Triptych

[한국어](README.ko.md)

Link Triptych opens your note between its connections. The editor stays in the middle, exactly as Obsidian draws it. Notes that link to it appear as cards on the left, and the notes it links to appear as cards on the right. Curves tie each card to the words in the note that make the connection.

## What it does

- **Three panes in one tab.** Backlinks on the left, the note itself in the middle, outgoing links on the right. The middle pane is Obsidian's own editor, so editing, cursor, folding and other plugins keep working.
- **Only the panes you want.** Show both panes, only the backlinks, only the outlinks, or just the note. The note takes the room of a pane you leave out.
- **Cards tied to the text.** Each outgoing link card is joined by a curve to the link in the text. Each backlink card shows the passage that mentions this note and is joined to the title, heading or block it points at.
- **Scrolling that follows the text.** As you scroll the note, the side panes move so that each card sits beside the line it belongs to. Scroll a side pane yourself and it detaches. Scroll the note again and it catches up, unless **Re-sync on center scroll** is off. The link button in each pane header locks or releases syncing.
- **Curves that move with you.** Curves are redrawn every frame while you scroll, type or resize. Hovering a card highlights its links in the text.
- **Move through your notes.** Click a card and it glides into the middle as the new center note. The panes rebuild around it, and cards that stay connected slide to their new places. Attachments, and cards in a pinned tab, open in a new tab instead. Ctrl-click (Cmd-click on macOS), with Alt or Alt and Shift added, opens a card in a new tab, a split or a window, as Obsidian links do. Cards for notes not created yet do nothing when clicked.
- **Keyboard friendly.** Jump to either pane with a command, move between cards with the arrow keys, Home and End, open a card with Enter or Space, and return to the note with Escape.
- **Similar notes, with Verbex.** If you also use the [Verbex](https://github.com/EverydayMind/obsidian-verbex) plugin, a folded **Similar notes** row sits above the cards. Open it to see the notes Verbex finds similar to this one, then go to one of them or merge it with the current note. Without Verbex, nothing changes.

Unresolved links (notes not created yet) can be shown as cards too.

## Getting started

1. Open a Markdown note.
2. Click the ribbon icon or the button in the tab header, and choose what to show in that tab:
   - **Note only**
   - **Note + backlinks**
   - **Note + outlinks**
   - **Backlinks + note + outlinks**
3. Choose **Note only** to turn Link Triptych off again. Your scroll position is kept.

The **Toggle in current tab** command does the same without the menu: it turns the panes on or off and brings back the ones you last chose in that tab.

To open Link Triptych in every Markdown tab, set **Enable automatically** to **Markdown tabs**. **Panes to show** sets which panes open in tabs where you have not chosen any.

### Commands

| Command | What it does |
| --- | --- |
| Toggle in current tab | Turns the side panes on or off for the active tab. |
| Show both panes | Shows backlinks and outlinks in the active tab, turning Link Triptych on if needed. |
| Show only the backlinks pane | Does the same with the backlinks alone. |
| Show only the outlinks pane | Does the same with the outlinks alone. |
| Re-sync side panes | Brings detached side panes back in line with the note. |
| Focus backlinks pane | Moves the keyboard focus to the first visible card on the left, opening a folded pane first. Not available while that pane is left out. |
| Focus outlinks pane | Does the same for the right pane. |

No command has a default hotkey. You can assign them under **Settings → Hotkeys**.

### Similar notes

While Verbex is enabled, a **Similar notes** row sits above the cards in the right pane, or in the left pane when the right one is left out or folded. Click it to open the list. Click it again or press Escape to fold it. While it is folded, Verbex is not asked anything.

- **Click a title** to go to that note, as with a card. Ctrl-click and the other combinations work too.
- **Click Merge…** to choose which of the two notes to keep. **Merge** then adds the other note's contents to the end of the note you keep, points its links there, and removes the other note according to Obsidian's **Deleted files** setting.

Obsidian's Note composer core plugin does the merging. If it is off, a notice tells you how to turn it on.

## Settings

| Setting | Default | |
| --- | --- | --- |
| Enable automatically | Off | Off, or every Markdown tab. |
| Panes to show | Backlinks + note + outlinks | The panes that open in tabs where you have not chosen any. |
| Show tab header button | On | |
| Show similar notes | On | Listed only while Verbex is enabled. |
| Left pane width / Right pane width | 300 px | 200–560 px. |
| Show unresolved links | On | |
| Include embeds | On | Count `![[embeds]]` as links. |
| Include links in properties | On | |
| Preview format | Plain text | Plain text or rendered Markdown. |
| Preview character limit | 500 | |
| Snippet character limit | 280 | |
| Backlink sort order | Recently modified | For backlinks to the whole note, shown at the top of the left pane. |
| Title group limit | 8 | |
| Outlink grouping distance | 30 lines | Repeated links to the same note within this many lines of the first one share one card. |
| Sync scrolling | On | |
| Re-sync on center scroll | On | |
| Re-sync duration | 250 ms | |
| Transition duration | 420 ms | 0 makes note transitions immediate. |
| Curve opacity | 0.35 | |
| Card limit per pane | 200 | |
| Curve limit | 300 | |

Animations also follow your system's reduced motion setting.

## Limits

- **Desktop only.**
- **Reading view is partly supported.** Curves are drawn to links, headings, blocks and the title, but the side panes do not follow scrolling, so a curve shows only while its card is in view. Right after an edit, curves can disappear for a moment until Obsidian has re-indexed the note. Links inside comments (`%%`) and footnotes get cards but no curves. Switch to editing view for synced scrolling.
- **Narrow tabs.** The middle pane keeps at least 420 px. When the tab is too narrow for that and both panes, the panes shrink first, then one pane folds into a thin rail that you can click to switch sides. With only one pane chosen there is no rail, so it fits in a narrower tab. A tab too narrow even for that shows a notice and recovers when you widen it.
- Only Markdown notes can be the center note.
- Very long notes with hundreds of links may scroll less smoothly.

## Privacy and safety

- Link Triptych does not create, edit or move notes on its own. The one exception is a merge you start with **Merge…** in the **Similar notes** list and confirm with **Merge**. It first saves unsaved edits in the two notes, then leaves the rest to Obsidian's Note composer.
- It makes no network requests itself. Two things it shows are drawn by Obsidian and can load remote images, media or web pages that a note contains, just as opening the note does: card previews when **Preview format** is **Rendered Markdown**, and Obsidian's page preview when you hover a card title.
- Its only file is its own settings file in the plugin folder.
- It has no accounts, payments, ads or telemetry, and it reads nothing outside your vault.

## License

[MIT](LICENSE)

## Manual installation

1. Download `main.js`, `manifest.json` and `styles.css` from the latest release.
2. Put them in `<your vault>/.obsidian/plugins/link-triptych/`. If you changed the configuration folder, use that folder instead of `.obsidian`.
3. Reload Obsidian. Under **Settings → Community plugins**, turn off Restricted mode if it is on, then turn on **Link Triptych**.

## Development

```sh
npm install
npm run verify   # text checks, typecheck, lint, tests, build
```

Requires Node 22.13 or later on the 22 line, Node 24, or Node 26 and later (`.nvmrc` pins Node 24). On Windows PowerShell use `npm.cmd`.
