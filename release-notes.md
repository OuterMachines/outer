Outer 0.10.2-beta.2 adds a Markdown render toggle to the file viewer, hardens Lead failover, MCP server preparation, egress brokering, and place session concurrency, and speeds up storage measurement and live thread updates.

## File viewer and app stability

- **Markdown render toggle.** Switch between rendered Markdown and raw source directly in the file viewer.
- **No page-router crashes on teardown.** Fixed a command-registration teardown race that could tear down the page router when a surface closed.
- **Faster storage measurement and quieter live updates.** Computer storage measurement now runs off the Gateway event loop, and live Space updates no longer repeat redundant thread lookups for non-child tasks.

## Tasks, MCP, and paired computers

- **Isolated MCP preparation and recovery.** A slow or unreachable paired computer no longer blocks MCP listing for the rest of a Space, and degraded kept sessions automatically recover MCP tools once the server is reachable again.
- **Keep triggered Tasks standing.** Triggered root Tasks stay waiting for future triggers rather than settling after a single run.
- **Remote guest sessions stay alive.** Parent hosted place sessions remain open while attached guest dev servers or workspaces are active instead of timing out after 5 minutes of parent inactivity.
- **Hardened Lead failover and follower intake.** Fixed Lead failover wedges, stale backfill resurrections, channel framing desyncs, multi-part writer corruption, and slow follower lazy-content table scans.

## Places and egress security

- **Place session and local-place keeper fixes.** Resolved concurrency and resource-leak bugs across place workers, host sessions, spare VM preparation, descriptor handover, spooling, and kept background jobs.
- **Egress broker hardening.** Fixed security, budget, and concurrency issues in model egress and the egress broker.
