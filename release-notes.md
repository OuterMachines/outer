Outer 0.10.3 introduces Volumes and distributed storage across your computers, adds SmolVM and Smol Machines Cloud VM places, ships Fleet Continuity with direct peer transfers and offline collaboration, adds live browser previews and OpenTelemetry/TraceRoot observability, unifies app navigation, and upgrades all five agent harnesses alongside a full-stack hardening pass.

## Distributed storage, Volumes, and Fleet Continuity

- **Volumes across computers.** Browse, stream, conditionally publish, copy, and move Volumes across paired computers right from Explorer, with owner authority checks, chunk storage, and catalog reconciliation.
- **Direct peer transfers and Fleet Continuity.** Peer transfers route directly with on-demand lead relays, negotiate route quality and stream migration, share egress capacity, and surface connection decisions in Computers settings. Tasks and Folder access keep working through disconnects with scoped expiring offline grants, durable Task receipts, cancellation recovery, Folder conflict review, and a lead disconnect takeover dialog.
- **Scoped Folders.** Review and narrow existing Folder attachments directly in a Space.

## Places, VMs, and new marketplace plugins

- **SmolVM and Smol Machines Cloud VM places.** Run isolated, disposable Linux VMs locally with `place-smolvm` or in the cloud with the Smol Machines Cloud VM place driver, complete with verified image blobs, shared base tools, guest process tracking, and template memory reclamation.
- **Notte cloud browser and TraceRoot.** Install the opt-in Notte cloud browser plugin and TraceRoot (with hosted MCP sign-in) from the plugin marketplace.
- **OpenTelemetry tracing.** Export Gateway and standalone agent GenAI model and tool traces over OTLP and configure tracing in Developer settings.

## Navigation, previews, and mobile

- **Unified accent-aware rail.** Spaces and app navigation are combined into one accent-aware rail.
- **Live browser preview and richer document previews.** Preview forwarded web ports and web link cards in a live Desktop webview / Web iframe by default, zoom images/slides/pages with pinch or Ctrl+scroll (plus trackpad zoom in gallery), and comment directly on slides, Word lines, and spreadsheet cells in document preview.
- **Cleaner message reading.** Long messages fold behind **Show more**, code blocks in message Markdown highlight cleanly, failed messages show their reason in one shell under the bubble, and Find no longer flashes or snaps back.
- **Mobile upgrades.** Refreshed Spaces drawer with per-space highlights and seamless swipe blur, folder browsing, rich conversations, shared management, sync and offline access views, Space info from the drawer, and smoother closing sheet transitions.

## Harnesses, Code Mode, and full-stack hardening

- **All five harnesses upgraded and improved Code Mode.** Upgraded Claude, Codex (`0.177.3` with GPT-6.3 Astra audio input), Cursor, OpenCode (Browse `0.4.0`), and Pi; routed native attachments by model and harness MIME types; deferred Outer platform tools behind ToolSearch on Claude; and improved Code Mode search, pagination, image downscaling, MCP unwrapping, and cross-turn `program_resume`.
- **Lower Gateway CPU and end-to-end hardening.** Reduced Gateway CPU across SQLite, projections, and exec framing; shared desktop sleep deadlines for lead handoff; prevented premature Task self-settlement; kept installed marketplace plugins across feed drift; and hardened Spaces, Collectives, Handles, MCP, storage, execution sandboxes, VM networking, clients, SDK, plugins, and installer/updater infrastructure.
