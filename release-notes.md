Outer 0.10.2-beta.1 adds an interactive folder file explorer, an in-app browser preview modal, redesigned file and diff previews, task thread replies/reactions/quotes, a multi-computer update modal, faster message sends, richer mobile document viewing, and sandbox and sync security fixes.

## Folders, previews, and browser

- **Interactive folder file explorer.** Browse folder trees and inspect files directly from Spaces and the Folders tab.
- **In-app browser preview modal.** Preview forwarded web ports inside Outer with toolbar actions, or pop them out from web port cards.
- **Redesigned file and diff previews.** Agent file preview modals include a collapsible originating thread, and diff previews feature a collapsible left file tree with file cards.

## Conversations and app polish

- **Task thread replies, reactions, and quoting.** Reply to, react on, and quote messages in task threads, highlight text to quote via tooltip, and see grouped quotes and attachments in the composer.
- **Inline link and document embeds.** Fixed link preview fetching and added inline link and document embeds in rich messages.
- **Faster sends and UI refinements.** Eliminated growing-over-time latency on message send and live reconciliation, added a search bar for routine tasks, fixed new Space sidebar order, showed Space avatars in toggles, and restored outgoing bubble styling and root row projection.
- **Multi-computer update modal.** View per-computer update progress and update individual computers from a single modal, with live Manager computer updates when lead changes.

## Mobile

- **Broader document previews and smoother scrolling.** Preview Markdown, CSV/TSV, HTML, syntax-highlighted code, EPUB books, and ZIP contents inside the mobile sheet, view PDFs in place and share real files on Android, open unsupported attachments in Quick Look or external apps, and enjoy faster transcript rendering.

## Security and reliability

- **Sandbox, credential, and terminal hardening.** Closed swap reflection and inspector leaks in `visor`, blocked `AsyncGeneratorFunction` eval escapes and host prototype pollution in `cryo`, fixed OAuth single-flight races and held-egress temp-file collisions, and fixed macOS `NODEV` signaling, lifecycle leaks, and pairing code resurrection in `terminals` and pairing.
- **Stronger sync and task coordination.** Serialized concurrent `holo` branch writes and checkouts while keeping deleted files removed, imported drifted Git refs in colocated Jujutsu mirror sync, hardened task holder claim/takeover reconciliation, unified subtree authority on commissioned turns, guarded steering against closed or consumed inputs, fixed Auto Approve delegation lookups, and woke Tasks immediately when questions or approvals are answered while delivering already-settled child results on start.
