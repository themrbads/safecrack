# Safecrack UI standards

One product, one look. Every screen is built from the shared parts in `app/src/components/ui/` and the tokens in `app/src/tokens.css`. Nothing is styled by hand if a shared part or a token already does the job.

- Live examples of every part: open `/play/ui?flags=ui_gallery` on the dev server. A production build leaves the gallery out unless it was built with `VITE_UI_GALLERY=1` (CI does this for e2e), so the flag alone cannot turn it on for anyone.
- Owner of this file and the parts: the UI-system workstream. Need something that isn't here? Add it to `components/ui/` (small PR, with a gallery entry), don't build a one-off in your feature folder.
- Brand words: **vault, pot, call, ticket**. Never "bet", "market", "wager", "odds" in the UI.

## 1. The look in one paragraph

A precision instrument built into a vault door. Steel neutrals carry almost everything; **ink** (near-black in light, near-white in dark) is the action colour; **brass** appears only on the vault hardware. Colour carries meaning only where it has to: `hit` (a call came right), `signal` (live, last call) and `danger`. YES and NO are never coloured: a YES is filled, a NO is outlined, and both are always written out. Font is IBM Plex Sans (Plex Mono for addresses). Corners are small. Depth comes from lines, not shadows.

## 2. Tokens

Use the variable, never the raw value. A hex, `rgb()`, `oklch()`, a pixel size from the lists below, or a bare `z-index` number in a feature stylesheet is a review failure. Light and dark both work because every colour is a token that the dark block re-points.

| What | Tokens | Rule |
|---|---|---|
| Surfaces | `--bg-1` page, `--bg-2` raised panel / card, `--bg-3` control well and quiet areas, `--bg-4` hover, `--bg-5` pressed | Page is bg-1; a card on it is bg-2; an input inside a card is bg-3. |
| Lines | `--line-1` hairline between rows, `--line-2` card border and dividers, `--line-3` control boundary (3:1 contrast) | Every control that can be clicked or typed in has a `--line-3` boundary or a fill. |
| Text | `--ink-1` titles and values, `--ink-2` body, `--ink-3` meta and labels, `--ink-4` disabled only, `--on-ink` text on an ink fill | `--ink-3` is the lightest text allowed for anything a person must read. `--ink-4` only for disabled. |
| Meaning | `--hit` / `-subtle` / `-line`, `--signal` / `-subtle`, `--danger` / `-subtle`, `--brass` (hardware), `--brass-ink` (brass as text) | Never decorative. A page with no result, live state or error has none of these. |
| Type | `--fs-label` 11 (caps), `--fs-meta` 13, `--fs-ui` 15 (body, buttons, inputs), `--fs-lead` 17, `--fs-h3` 20, `--fs-h2` 24–32, `--fs-h1` 32–56, `--fs-figure` 44–72 | Weights `--w-regular`, `--w-medium`, `--w-strong` only. Never a literal `font-weight`. |
| Space | `--s-1` 4, `--s-2` 8, `--s-3` 12, `--s-4` 16, `--s-5` 24, `--s-6` 32, `--s-7` 48, `--s-8` 64, `--s-9` 96 | Inside a card `--s-4` (`--s-5` large). Between sections `--s-6`. Page top padding `--s-6` (`--s-4` on a phone). No 5px, 10px, 14px. |
| Radius | `--r-1` 3 (chips, badges, pins), `--r-2` 6 (cards, buttons, inputs, sheets), `--r-round` (avatars, switches, dots) | Nothing else. No 8, 12, 16. |
| Depth | `--edge` raised small control, `--edge-seated` pressed, `--float` the one floating card, `--pop` toasts and menus | A screen has at most one `--float` surface. Cards use a 1px line, not a shadow. |
| Motion | `--t-instant` 90ms, `--t-quick` 160ms, `--t-base` 240ms, `--t-weighty` 600ms; `--ease-std`, `--ease-out`, `--ease-exit`, `--ease-emph` | Hover and press 90–160ms. Things arriving 240ms. The 600ms curve is for the vault lock and the reveal only. |
| Layers | `--z-dock` 10, `--z-header` 20, `--z-bar` 30, `--z-toast` 40, `--z-sheet` 50, `--scrim` | Every fixed or sticky element takes one. |
| Sizes | `--control-h` 44px, `--page-max` 1200px in `tokens.css`. `--top-h` 56px and `--bar-h` 60px (phones) live in `styles.css`, next to the shell that uses them. | |

Type roles (use the shared parts and these map for you):

| Role | Style |
|---|---|
| Page title | `<PageHeader>` → h1 at `--fs-h2`, medium |
| Section title | `<Section>` → h2 at `--fs-h3`; level 3 inside another section |
| Card title | `<Card title>` → h3 at `--fs-lead` |
| Body | `--fs-ui` (15), `--ink-2` |
| Meta, hints, captions | `--fs-meta` (13), `--ink-3` |
| Plate label (column heads, stat labels) | `.label`: 11px caps, `--ink-3` |
| Big numbers (pot, balance) | `--fs-figure`, `<Figure>` or `.num`; digits are tabular by default |
| Addresses, hashes | `.mono`, truncated in the middle, copy button next to it |

## 3. Layout

Breakpoints (media queries can't read variables, so write the numbers): **phone ≤ 639px, tablet 640–1023px, desktop ≥ 1024px**. Design at **1440** and **400** first; the sizes in between must not break.

### At 1440 px (a real website, not a phone in a frame)

- The header is a 56px sticky bar with the logo, the main tabs, then alerts / theme / sound / balance on the right. Content sits in a centred column of at most `--page-max` (1200px) with `--s-4`+ gutters.
- **Never leave a lone 400px column floating in the middle.** Pick the page type:
  - **Reading and forms** (settings, create, guidelines): `<Page width="narrow">` (640px).
  - **Lists and feeds** (inbox, discussions, communities): `<Page>` (880px), or main column plus a 320–360px aside (filters, your stats, a related vault) on desktop. The aside moves under the main column on tablet and phone.
  - **Dashboards and boards** (insights, leaderboards, live, vault): `<Page width="wide">`, with `<Grid>` / `<StatGrid>` for cards so they fill the width.
- Tables stay tables on desktop. Rows align, numbers are right-aligned and tabular.
- Hover states exist for everything clickable. Keyboard focus is always visible.

### At 400 px (phone and PWA)

- One column. Side gutter `--s-4` (16px) plus the safe-area inset. No horizontal scroll on the page, ever (a table or the tab strip may scroll inside its own box).
- The main tabs move to a **fixed bottom bar** (60px + safe area). Anything else that is fixed (the lock dock, toasts) sits above it using `--bar-h`.
- Tap targets are **44 × 44px** (see §8). Buttons that are `size="sm"` grow to 44 on touch screens automatically.
- Two-column layouts stack: the main task first, the aside after it.
- Wide tables become rows: put the key fact in the title, the rest in the meta line (`<ListRow>`), or hide a column below 640px with a note on where it went.
- Sheets rise from the bottom and their buttons stack full width, primary on top.
- Text inputs are 16px on touch screens (the shared `Input` does this) so iOS doesn't zoom the page when one is focused. Hand-made inputs break this, which is one more reason not to make them.

### Screen skeleton

```
<Page width="…">
  <PageHeader title description actions back />
  <Section title>…</Section>
  <Section title>…</Section>
</Page>
```

One h1 per screen (the `PageHeader`). Sections are h2, and sections inside them h3. Don't skip levels.

## 4. The shared parts

Import from `app/src/components/ui`. Existing parts outside that folder stay and are listed at the end.

| Part | Use it for | Don't |
|---|---|---|
| `Button` (`primary`, `secondary`, `quiet`, `danger`; `size="sm"`; `wide`; `loading`) | Every action. **One primary per screen or sheet** (the thing you most want done). Secondary is the default. Quiet for cancel and low-key actions. Danger only for destructive steps, after a confirm. | Don't use a link for an action or a button for navigation. Don't put two primaries side by side. |
| `LinkButton` | Navigation that should look like a button (`to` for in-app, `href` outside) | |
| `IconButton` | Close, search, bell, theme. `label` is required: it's the name and the tooltip. | Don't use an icon alone to carry a meaning that text can say. |
| `Card` (`flat`, `raised`, `sunken`; `to` / `onClick`) | A group of related things. Flat is the default; `raised` once per screen at most; `sunken` for a quiet well inside a card. | Don't nest cards more than one level. Don't use a card as page layout. |
| `PageHeader` | Top of every routed screen. | No hand-made `<h1>`/`<h2>` page titles. |
| `Section` | A titled block in a screen. | No `.sub-head`-style caps titles for sections (caps are for column and stat labels). |
| `Page`, `Stack`, `Row`, `Grid` | Width, vertical rhythm, side-by-side items that wrap, responsive card grids. | No `style={{ margin… }}` or one-off flex rows. |
| `Tabs` + `TabPanel` | Switching **views of the same screen** (period, filter, sub-page). 2–5 items. | Not for moving between screens: that is a route and uses the top bar or a link. |
| `Sheet` (alias `Modal`) | A short task or confirmation over the page: report, edit, confirm. Dialog on desktop, bottom sheet on phone. | Not for whole screens, not for reading long content. One at a time. |
| `Field`, `Input`, `Textarea`, `Select`, `Checkbox`, `Switch` | Every form. `Field` gives the label, hint and error and wires them to the control for screen readers. `Switch` applies at once; `Checkbox` is saved with a form. | No bare `<input>` with its own CSS. No placeholder as the only label. |
| `Badge` (`neutral`, `ink`, `outline`, `hit`, `signal`, `danger`) | Status and counts (Open, Locked, Paid, Live). | Not for buttons or long text. |
| `Avatar` | A player or community. Image if there is one, initials otherwise. | No random bright colours. |
| `Stat`, `StatGrid` | A number with a label (pot, hit rate, streak). | Don't use a stat for a sentence. |
| `List`, `ListRow` | Rows with leading, title + meta, trailing. `to` makes the whole row a link. | |
| `Notice` (`info`, `signal`, `danger`, `hit`) | A message inside the page (a warning, a result). `danger` announces itself. | Not for things that disappear: that is a toast. |
| `Toast` | A short result of what the person just did ("Ticket sent"). Shown by the app's toast host: ok fades after 5s, bad stays until dismissed. | Not for errors the person must act on while the screen is still showing them: use `Notice` or a field error. |
| `EmptyState`, `ErrorState` | Nothing here yet; a load failed. | See §5. |
| `Skeleton`, `SkeletonGroup`, `SkeletonText` | Loading. | No spinners for page loads. |

Parts that live elsewhere and stay: `Vault` (the door), `Pins` and `DraftPins` (five calls), `Figure` (rolling money), `Chip` (round status, to be folded into `Badge`), `Brand`, `Icon`. Feature-specific parts (the ticket builder, the reveal, charts) stay in their feature but are built from the parts above.

### Rules of thumb

- **Before you write CSS, look for the part.** If you need something the parts can't do, extend the part.
- A feature stylesheet may position things and style feature-only visuals (a chart, the vault card, a crest). It may not restyle buttons, inputs, cards, tabs, badges, avatars, skeletons, sheets or toasts.
- Class names from a feature stylesheet are prefixed with the feature (`lb-`, `dz-`). Don't reuse another feature's classes.
- Anything repeated in two features becomes a shared part.

## 5. States: empty, loading, error

Every screen that loads data handles all four: **loading, empty, error, content**. A PR that adds a data screen without the first three is not done.

- **Loading**: `SkeletonGroup` with `Skeleton`s shaped like the content, the same height as what will replace them so nothing jumps. Show nothing for the first 150ms if the data is likely cached. Never a blank page, never a bare "Loading…" line, never a spinner for a whole page. A button waiting on an action uses `Button loading`.
- **Empty**: `EmptyState` with a plain title that says what's missing ("No alerts yet"), one sentence on when something will appear, and **one** next step as a button or link when there is one ("Play a vault"). Empty is never an error: no red, no "Error".
- **Error**: `ErrorState` (or `EmptyState tone="error"`) with what happened in plain words, that the person's money and tickets are safe when that is true, and **Try again**. Never raw error text, status codes or stack traces. Errors on one part of a screen replace only that part. An error for a field sits under the field (`Field error`).
- **Offline or stale**: say so ("Showing your last results. You're offline.") with a `Notice`; keep showing what you have.
- **Double submit / pending**: the button shows `loading` and ignores clicks; the result lands as a toast or in place.
- **Destructive**: ask in a `Sheet` first, name the thing ("Delete this post?"), danger button on the right, cancel (quiet) on the left.

## 6. Copy tone

Plain, short, kind, in the voice of a calm instrument. Heris explains this to people who have never used crypto.

- Sentences, not slogans. Sentence case everywhere ("Lock ticket", not "Lock Ticket"). Buttons start with a verb.
- Say the thing: **vault, pot, call, ticket**, "play-USDC". YES and NO in caps when naming the answers.
- No jargon on the surface: not "transaction signature", "PDA", "RPC", "lamports". If a technical word is needed (a wallet address), put it in the meta line, not the headline.
- Errors say what happened, what is safe, and what to do: "Couldn't send your ticket. You weren't charged. Try again."
- No exclamation marks, no emoji, no "Oops", no "Please".
- Numbers: `2,450.00` with two decimals for money, always with the unit (`play-USDC`) the first time on a screen. Times are relative for under a day ("3 min ago") and a date after.
- Never promise winnings. Never "bet", "gamble", "odds", "market".

## 7. Dark and light

Both are first-class. The theme follows the device unless the person picks one (`data-theme` on `<html>`).

- Use tokens and both themes work. Never `color: #000` or `background: white`.
- Don't use `prefers-color-scheme` in feature CSS: tokens already do it. The only theme-specific CSS allowed is for artwork (the vault door and the logo).
- Check every screen in both themes at both widths (§9). Text on `--hit-subtle`, `--signal-subtle` and `--danger-subtle` must use `--ink-1`.
- Images and charts: use `currentColor` or tokens, or give a dark variant.

## 8. Accessibility (WCAG 2.2 AA)

- **Contrast**: body text 4.5:1, large text and control boundaries 3:1. The tokens are tuned for this; keep to the text roles in §2. Don't place `--ink-3` on a tinted fill.
- **Focus**: every interactive element shows the global 2px ink outline (`:focus-visible`). Never `outline: none` without a replacement. Don't remove it from custom controls. Focus order follows reading order. After opening a `Sheet`, focus goes inside; on close it returns (the part does this).
- **Targets**: **44 × 44px minimum** on touch (`--control-h`). `size="sm"` buttons and icon buttons are 36px with a mouse and 44px with a finger. Controls close together need 8px between them.
- **Labels**: every input has a visible label (`Field`). Every icon-only button has a `label`. Images that carry meaning have alt text; decorative ones have `alt=""`. Status that is shown by colour or by a shape (a pin, a dot) is also written out.
- **Keyboard**: everything works with the keyboard. Tabs use arrow keys. Sheets close with Escape. Don't trap focus except inside a sheet.
- **Announcements**: toasts and `Notice tone="danger"` are live regions. Loading groups say "Loading". Errors under fields are announced.
- **Motion**: respect `prefers-reduced-motion` (the global rule in `tokens.css` already shortens everything; don't override it). No auto-playing motion longer than 5s. Nothing flashes more than 3 times a second.
- **Zoom and text size**: the page must work at 200% zoom and with the browser's larger text; use `rem`/tokens, not fixed heights on text containers.
- **Headings**: one h1 per screen, no skipped levels. Landmarks: header, nav ("Main"), main.
- Automated: Playwright specs run `@axe-core/playwright` on each new screen (see the gallery spec). Zero violations.

## 9. Pre-merge UI checklist

Copy this into the PR description and tick each line. Reviewers (and the orchestrator) will not merge a UI PR without it.

```
### UI checklist
- [ ] Built from components/ui parts; no restyled buttons, inputs, cards, tabs, badges, avatars, skeletons, sheets or toasts in a feature stylesheet
- [ ] Only tokens: no raw colours, no off-scale spacing, radius, font sizes or z-index numbers
- [ ] One h1 (PageHeader), headings in order; the screen sits in <Page> with the right width
- [ ] Loading, empty, error and content states all built and screenshotted
- [ ] Copy follows the tone rules (sentence case, brand words, no jargon, no raw errors)
- [ ] Light and dark both checked
- [ ] 1440 px: uses the width (columns or grid), not a lone narrow column
- [ ] 400 px: one column, no sideways scroll, 44px targets, nothing hidden behind the bottom bar
- [ ] Keyboard: tab through the whole screen, focus visible, sheets trap and return focus
- [ ] axe check passes in the Playwright spec
- [ ] Duplicate CSS deleted (not just left unused)
- [ ] Behaviour and existing tests unchanged and green
- [ ] Anything new that is user-facing is behind its flag, off by default
```

### Required screenshots

Attach to the PR (drag into the description or link the files) for **every screen you touched or added**:

| Screen state | 1440 light | 1440 dark | 400 light | 400 dark |
|---|---|---|---|---|
| Content | ✔ | ✔ | ✔ | ✔ |
| Loading | | | ✔ | |
| Empty | | | ✔ | |
| Error | | | ✔ | |
| Any sheet / form with an error | | | ✔ | |

How: `cd app && UI_SHOTS=/some/folder wt run npx playwright test <your-spec>` with `await page.screenshot(...)` in the spec when `UI_SHOTS` is set, as `e2e/ui-gallery.spec.ts` does. Playwright uses Chrome from the machine (`channel: "chrome"` is set in the config). **Never run `npx playwright install`.** For a quick look: `wt run npm run dev -w app` and open the page with `?flags=<flag>` to turn a flag on in your own browser only.

### Review-time red flags

A hand-rolled `<input>` with its own CSS · a `<div onClick>` instead of a button · `style={{ color: "#…" }}` · a spinner for a page load · "Error: 500" on screen · a screen that is a 400px column at 1440 · a title that is a bare `<div>` · red used for emphasis · a second primary button · a new modal that isn't `Sheet`.
