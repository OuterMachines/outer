Outer 0.10.2-beta.3 introduces windowed transcripts with in-app Find across conversations, pages, and artifacts, adds the unified Handles primitive and Swarm feed plugin, cuts Gateway/machine log bloat and mobile socket churn, and lands broad security and concurrency hardening across folders, places, fleet, and task execution.

## Conversations, search, and performance

- **Windowed transcripts and smoother scrolling.** Space conversations, Task threads, and preview threads now window mounted rows so scrolling stays flat and responsive as long histories load. Eliminated media pop-in, empty Ask bubbles, loader flicker, and scroll resets when switching Spaces.
- **Find across conversations, pages, and artifacts.** Search directly inside conversations, pages, and rendered artifacts.
- **Clearer waiting task icons.** Waiting Task status marks now show a clock icon.

## Handles and plugins

- **Unified Handles, `outer/classify`, and Swarm feed plugin.** Added the unified Handles primitive, the `outer/classify` service, and the new Swarm feed plugin in the beta plugin marketplace.

## Security, logging, and reliability

- **Broad hardening across Gateway auth, egress, folders, fleet, places, and tasks.** Hardened the Gateway HTTP/WebSocket auth boundary, users, passwords, webhooks, pairing, egress, plugin runtime, runtime packs, and invocation runtime; fixed security, symlink, GC, authority, concurrency, and recovery bugs across folders; security, revocation, and transport bugs across computers and fleet; and lifecycle, interrupt, and concurrency races across execution hosts, execution cells, joined/local places, task invocation, triggers, scheduler, harness sessions, and runner runtimes.
- **Lower log footprint and calmer mobile connections.** Cut Gateway and telemetry log bloat, capped machine logs, and stopped unnecessary mobile socket reconnect churn.
