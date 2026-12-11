Outer 0.10.3-beta.1 introduces a unified accent-aware navigation rail, refreshes the mobile Spaces drawer, upgrades all five agent harnesses, adds direct peer transfers with on-demand lead relays, reduces Gateway CPU usage, and delivers a comprehensive security and reliability hardening sweep across the entire stack.

## Navigation, messaging, and mobile

- **Unified accent-aware rail.** Spaces and top-level app navigation now live together in one accent-aware rail.
- **Cleaner message reading and Find.** Long messages fold behind **Show more**, code blocks in message Markdown render with syntax highlighting, popovers inside outgoing bubbles keep proper thread styling, and using Find no longer causes transcript flashing or snap-back.
- **Refreshed mobile Spaces drawer.** Mobile Spaces now feature per-space highlights and a seamless swipe blur.

## Harnesses, transfers, and performance

- **All five harnesses upgraded.** Updated Claude, Codex, Cursor, OpenCode, and Pi with place RPC and model-cache conformance fixes, routed native attachments according to model and harness MIME types, and kept prewarm and pinned programs pinned to their target place.
- **Direct peer transfers and lower Gateway CPU.** Peer transfers now route directly with an on-demand lead relay fallback, Gateway CPU load is reduced across SQLite, projections, and exec framing (plus a Pi place failover cache fix), and Task view patches remain compatible across Gateway revisions.

## End-to-end hardening

- **Full-stack security and reliability pass.** Hardened Spaces, Collectives, apps, Handles, MCP, runtime, SQLite/Drizzle storage, retention, history, search, model graph, redaction, telemetry, execution sandboxes, VM networking, kernel primitives, desktop/web/mobile/CLI shells, SDK, authoring, all capability/harness/messaging/VM/Swarm plugins, and the installer, updater, and gateway infrastructure scripts; removed the unused TUI surface.
