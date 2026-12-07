@AGENTS.md

## UI: one product, one look

Every screen in `app/` must be built from the shared parts in `app/src/components/ui/` (Button, IconButton, Card, PageHeader, Section, Tabs, Sheet/Modal, Field/Input/Select, Badge, Avatar, EmptyState/ErrorState, Skeleton, Toast, Stat, ListRow, Page/Stack/Row/Grid) and the tokens in `app/src/tokens.css`, and must follow `docs/design/UI-STANDARDS.md`. Read it before you touch any UI.

- Look for a shared part before writing CSS. Never restyle buttons, inputs, cards, tabs, badges, avatars, skeletons, sheets or toasts in a feature stylesheet. If a part is missing something, extend the part (with a gallery entry) instead of making a one-off.
- Tokens only: no raw colours, off-scale spacing, radius, font sizes or bare z-index numbers. Works in light and dark.
- Every data screen has loading, empty and error states (`SkeletonGroup`, `EmptyState`, `ErrorState`), a single h1 from `PageHeader`, and uses the width at 1440 px while staying one column at 400 px with 44 px tap targets.
- Look at it before you ship it: `/play/ui?flags=ui_gallery` shows every part. Take screenshots of your screens at 1440 and 400 px, light and dark (Playwright with `channel: "chrome"`, never `npx playwright install`).
- Paste the **UI checklist** from section 9 of `UI-STANDARDS.md` into every PR that touches `app/src`, ticked, with the required screenshots. A UI PR without it is not ready for review.

