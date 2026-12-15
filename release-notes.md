Outer 0.10.4 upgrades the agent harnesses with Claude Code subscription support in OpenCode, makes Space folder and file references clickable in-app, improves compact link cards with site icons, fixes Local Computer macOS shell and Seatbelt approvals, and polishes remote Folder prewarming and browser previews.

## Harnesses and OpenCode

- **Upgraded harnesses and Claude Code subscriptions in OpenCode.** Updated agent harnesses and added Claude Code subscription support to OpenCode, alongside fixes for OpenCode discovery caching, provider labels, and multi-provider agent UI.

## Conversations, links, and UI polish

- **Clickable Space folder and file references.** Folder and file references mentioned in a Space are now clickable and open directly in-app.
- **Compact link cards with site icons.** Links without a preview image now render as compact rows displaying the site's favicon/touch icon (falling back to a globe), while image link cards cap their preview height cleanly.
- **Browser preview, sidebar, and dialog fixes.** Fixed browser preview thread routing, person turn attribution, and webview recovery; announced deleted Spaces so the sidebar drops them live without a refresh; and removed stale modal `backdrop-filter` rules so dialogs stay opaque without flashing while scrolling on macOS.
- **Cleaner Task search and forwarding.** Refused accidentally forwarding a message back into its own conversation, ranked the Space conversation last in Task search results, and routed cross-Space `$conversation` relays to the target Space.

## Local Computer and remote Folder prewarming

- **Approved Local Computer commands run outside Seatbelt.** All authorized Local Computer commands (Full access, Approve for me, and Ask for approval) now run outside Seatbelt while keeping sandboxed places, read-only sessions, offline places, and managed workspace-write policies sandboxed. On macOS, login shells now keep Outer's `process-tools` ahead of `/bin` after `path_helper`.
- **Reliable remote Folder prewarming.** Preserved ignored prewarm outputs on the hosting computer, applied prepared Folders to fresh writable remote checkouts, honored partial checkouts, and verified hosted checkouts against the current Space registration.
