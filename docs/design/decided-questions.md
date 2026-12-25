# Design questions the owner decided

Moved here unchanged from the "Decided questions" sections of the four design detail documents, which were removed on 2026-12-07 (tokens.md, motion.md, transitions.md, states.md, last present in 67ddaec1c). These are decision records, not rules to read before every change.

## From tokens.md

| ID | Decision (2026-11-14) | Rules |
|---|---|---|
| TK-Q1 | (a) Add an accent text colour that, where the accent falls short, mixes a little toward the foreground until it reaches 4.5:1, the way `--term-danger-text` works; chips stay accent-coloured and every hue stays selectable. `--term-accent-text` (`accentTextFor()`, 5% steps) clears bg, surface, alt, `--term-accent-f` and the 12% and 18% chip tints, and every accent word uses it. | TK-06, TK-02, TK-15, TK-34, TK-35; also states.md ST-01, ST-07, ST-18, ST-34; motion.md MO-13 |
| TK-Q3 | (b) `--ui-radius` (4px by default), the radius most used by cards today (5 of 21): every in-flow card or box that is neither a chat frame nor paper. The branch hover card floats and keeps `--ui-radius-lg`. For the ask card and receipts, TK-Q17 replaces this. | TK-22, TK-20, TK-21 |
| TK-Q4 | (a) On phones, round together with the composer (8px by default): the shell notice and its tab, the branch anchors list and the interrupted-task list join the composer family; desktop stays square. Conversation cards no longer round on phones (TK-Q17). | TK-20 |
| TK-Q5 | (c) On the dark palettes, a light red fill with red words: `--term-danger-f` with `--term-danger-text` (5.47 / 5.16:1), hovering at danger 14% → `--term-surface`, through `--term-danger-btn-*`; Bone and Slate keep the solid fill. | TK-04, TK-08; also states.md ST-01, ST-07, ST-16, ST-35 |
| TK-Q6 | (b) All green: a finished run's mark, its nodes and its segments take `--term-digest` on every surface; steps inside a turn keep the quiet dot. | TK-05; also states.md ST-19 |
| TK-Q7 | (a) The file-type labels switch to the palette's colours and follow the palette: each type family takes a text token on that hue's opaque soft fill. The workspace badge half moved to TK-Q13, decided (b) the same day. | TK-35, TK-02 |
| TK-Q8 | (b) Every inline code chip takes the prose chip's fill, currentColor 12%: in messages, the composer and Export too. | TK-08, TK-03 |
| TK-Q9 | (a) Every prose surface reads like the chat: body text in `--term-fg`, list markers one step dimmer in `--term-mid`. | TK-34 |
| TK-Q10 | (a) Take the nearest step by role: 26 and 32px → 28 (`--fs-5xl`), 20 → 22 (`--fs-4xl`), 16.5 → 16 (`--fs-2xl`), 15 → 14 (`--fs-xl`); no document steps. | TK-10 |
| TK-Q11 | (b) All eleven literal-radius cards and boxes take `--ui-radius`. | TK-22 |
| TK-Q12 | (b) Drop the paper cards' resting shadows and keep only the 1px `--term-line` edge. | TK-24, TK-08 |
| TK-Q13 | (b) The workspace badge's initial is decorative (the workspace name sits beside it): mark it `aria-hidden`; the badge keeps its white initial and its look. Decided in chat on 2026-11-14. | TK-02 |
| TK-Q14 | (a) Remove Settings › Appearance › Advanced › Glass blur and Glass saturation: their prefs (`glassBlur`, `glassSaturate`: type fields, defaults, storage scopes, normalization and the effect that writes the variables), the tokens `--term-glass-blur` and `--term-glass-saturate` with the sidebar `backdrop-filter` that reads them, their Settings rows and their search entries. Sidebar glass (`sidebarTranslucency`) and Sidebar material (`sidebarVibrancy`) stay, and Glass defaults resets only those two. It follows motion.md MO-Q12 (c): with the phone drawer opaque, nothing reads the two tokens. Decided in chat on 2026-11-14. | TK-25, TK-01; also motion.md MO-16; transitions.md TR-24 |
| TK-Q15 | (2026-11-26, after the colour review and its real-interface mock) Running takes each palette's own accent and tool calls the muted ink, so four hues carry state; waiting, done and failed move where they merged for colour-blind readers (Bone, Monokai, Gruvbox) and dark text tiers follow APCA (Monokai, Gruvbox); two neutral palettes join, White and Black, whose accent is their ink. | TK-05, TK-03 |
| TK-Q16 | (2026-11-29, after the running-colour mock built from real interface shots) White and Black run in a steel blue, `#3e5c84` and `#8ea6c6`, rather than in their ink; the rest of both palettes stays neutral, the composer's Stop fills with that running colour under the surface's ink (`--term-stop-btn-*`), and the sidebar's running afterglow keeps its glow. A neutral grey was measured and dropped: on Black it sat 6.2 from the tool-call ink for colour-blind readers. | TK-05, TK-Q15 |
| TK-Q17 | (2026-11-25, after the conversation-card review and its real-interface B/A; phones 2026-12-02) Conversation cards are square at every width and share one grammar: `--term-surface`, a 1px `--term-line` edge, the kind's icon instead of an uppercase eyebrow, the 2px `--term-waiting` bar and the Needs you chip while waiting, the default Button for the card's decision (40px on a coarse pointer), and an answered card as one row. It replaces TK-Q3 for the ask card and receipts and TK-Q4 for the workflow and multi-model cards on phones. | TK-22, TK-20, TK-Q3, TK-Q4 |

Related questions owned by other docs, all decided on 2026-11-14, recorded there and followed here: states.md ST-Q1 and ST-Q3 (the derived `--focus-ring`, and the 1px rings moving to it: TK-28, TK-06), ST-Q2 and ST-Q4 (the ghost press step and the selected pill tab: TK-07), ST-Q6 (the empty-state icon: TK-10, TK-19); motion.md MO-Q1 (the five duration tokens: TK-29, TK-32), MO-Q3 (literal overshoot curves: TK-30), MO-Q4 (the replaced loops: TK-29), MO-Q12 (opaque moving phone surfaces: TK-09, TK-25) and MO-Q13 (the caption veil and edit mode's opacity: TK-27).

## From motion.md

| ID | Decision (2026-11-14) | Rules |
|---|---|---|
| MO-Q1 | (a) Add tokens in both CSS and JS, and give 160 ms and 140 ms a CSS version too: `--t-brief` / `DUR.brief` 120 ms, `--t-dismiss` / `DUR.dismiss` 80 ms, `--t-move` / `DUR.move` 220 ms, CSS `--t-collapse` 160 ms and `--t-scrim-exit` 140 ms; the literals are replaced. | MO-04, MO-05, MO-06; also tokens.md TK-29, TK-32; transitions.md TR-01, TR-08, TR-09, TR-12, TR-13, TR-34, TR-44 |
| MO-Q3 | (c) Drop the overshoot from the frequent unread dot, which settles on `EASE.out`, and keep it on the two arrivals that play once (`.map-card--in`, the caption dot's `pane-entrance-dot`). | MO-08; also tokens.md TK-30; transitions.md TR-34, TR-44 |
| MO-Q4 | (b) Replace them all: the live labels breathe as a whole (`termBreathe`) instead of shimmering, the Map's glows become a layer that only changes opacity, the settings-history skeleton pulses like the other loading bars, and the Map's feeding edge keeps its flowing dashes (refined 2026-11-15: the owner kept that one effect because it costs little). | MO-13, MO-07, MO-15, MO-17; also tokens.md TK-29; transitions.md TR-32, TR-44 |
| MO-Q5 | (b) Under reduced motion, either trigger, show streamed text as soon as it arrives, chunk by chunk, as in a backgrounded window. | MO-18, MO-13, MO-15; also transitions.md TR-33 |
| MO-Q6 | (c) Copy the nearest existing recipe: card grids follow Home (from 90 ms, 35 ms apart), document blocks follow Pages Home (40 ms apart, at most 6). | MO-05, MO-04, MO-23; also transitions.md TR-29 |
| MO-Q7 | (b) A desktop pane scrolled off the strip freezes and catches up in one render when it scrolls back; hidden phone panes keep the per-chunk renders of c:d7. | MO-25 (new), MO-17, MO-13, MO-18; also transitions.md TR-32 |
| MO-Q8 | (a) Write the follow pin, the thought-viewport follow, the tool-list follow and the send glide into the rule as allowed exceptions; no code change. | MO-16, MO-11; also transitions.md TR-32 |
| MO-Q9 | (a) Like the answer: live thought prose re-parses its Markdown at most 3 times a second. | MO-18 |
| MO-Q10 | (a) Accept: a few app-wide renders per turn (the send, the title, up to three follow-up lines, done) are not many. | MO-17 |
| MO-Q11 | (b) Copy the in-app toggle's catch-all for the OS setting: one rule covers both triggers, inline styles included, and CSS colour and opacity fades land at once too. | MO-14, MO-15, MO-13; also transitions.md TR-01, TR-08, TR-24, TR-40, TR-42, TR-44 |
| MO-Q12 | (c) Moving phone surfaces become opaque, as on the desktop: no frosted glass on the sidebar drawer or the long-press layers. | MO-16; also tokens.md TK-09, TK-25; transitions.md TR-09, TR-11, TR-24, TR-32 |
| MO-Q13 | (b) A separate veil layer: an unfocused caption cell dims with the top bar's background, like the pane below, and edit mode only lowers opacity. | MO-16; also tokens.md TK-27; transitions.md TR-21 |

## From transitions.md

| ID | Decision (2026-11-14) | Rules |
|---|---|---|
| TR-Q1 | (a) Every desktop menu and anchored popover moves like the right-click menu (`ContextMenu`): a 34 ms placement hold, then opacity and scale .97→1 over 120 ms `EASE.out`, and an 80 ms fade-out. The 31 call sites on `ActionMenu`, `DbPopover`, `MichiMenu` and the five single popovers that open and close in one frame today converge on it; the confirm blink keeps its scope. | TR-13 (decided), TR-12, TR-01, TR-03; also motion.md MO-02, MO-05; states.md ST-10 |
| TR-Q5 | (a) A drawer that closes because the user opened something from it (an artifact, a pane or chat from Background work) closes in one frame, panel and scrim together; every close the user asks for keeps the 160 ms slide-out. | TR-39 (decided), TR-08, TR-03, TR-01, TR-41; also motion.md MO-05, MO-06 |
| TR-Q6 | (b) Only agent blocks, receipts and the long text of a message (tool blocks, change lists, long messages) animate their height and scroll into view; every other transcript toggle (follow-ups, reply sources, in-chat multi-model steps, comment and quote chips) mounts its rows in one frame and turns one › 90°. | TR-18, TR-19, TR-01, TR-41; also motion.md MO-05, MO-12 |

## From states.md

| ID | Decision (2026-11-14) | Rules |
|---|---|---|
| ST-Q1 | (a) The derived `--focus-ring` is the plain accent where it reaches 3:1 on bg, surface and alt; otherwise the accent mixed toward `--term-fg` in 5% steps until it does (the `dangerTextFor()` pattern). `cssVarsFor()` emits it, and a `frontend/src/components/terminal/tokens.test.ts` case over `PALETTES` × `ACCENT_HUES` pins it. | ST-07; also tokens.md TK-28, TK-06 |
| ST-Q2 | (b) Only ghost (borderless) buttons press one step darker, `color-mix(in srgb, var(--term-hover-bg, var(--term-alt)) 90%, var(--term-fg))`; every other control presses with its hover fill, and no press transform remains. | ST-06, ST-01, ST-02; also tokens.md TK-07; motion.md MO-02, MO-05, MO-14, MO-15 |
| ST-Q3 | (a) The 1 px accent focus rings are not a deliberate variant: all 27 move to the 2 px `--focus-ring`, placed as ST-07 says. | ST-07; also tokens.md TK-28 |
| ST-Q4 | (a) The selected pill tab takes the light grey `--term-alt` fill with `--term-fg` ink. | ST-18, ST-01; also tokens.md TK-07 |
| ST-Q5 | (a) On touch, a tap selects a page block (`data-active`) and shows its toolbar and margin handles; the next tap on a control acts; a tap elsewhere or Esc clears the selection. | ST-04 |
| ST-Q6 | (a) An empty state's glyph is a 30 px line icon at stroke 1.3 in `--term-faint`, as Scheduled draws it. | ST-15; also tokens.md TK-10, TK-19 |
| ST-Q7 | (a) Toast action buttons take Michi's secondary button look: transparent, a thin `--term-line` border, the hover fill, `--focus-ring`. | ST-01 |
| ST-Q8 | (a) A destructive action that can be undone (a move to Trash) runs at once with Undo in its toast; it never asks first. | ST-35, ST-17 |
| ST-Q9 | (b) "↗" marks only links that leave Michi; the 6 controls that open inside Michi drop it. | ST-34 |
| ST-Q10 | (c) A tap on a card row's header opens the conversation, as today; the row-end caret gets its own column with a hit area of 40×40 on touch and 24×24 with a mouse, and only expands or collapses the card (`stopPropagation()`). The visible glyph stays small, and the title truncates a little earlier to make room. Decided (b), changed to (c) in chat on 2026-11-14. | ST-21 |
| ST-Q11 | Resolved by ST-Q10 (c) on 2026-11-14. It asked how the phone drawer would open a branching thread's own conversation under ST-Q10 (b); under (c) a tap on the row's header opens it, so no new path is needed. | ST-21 |
