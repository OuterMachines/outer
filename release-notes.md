Outer 0.10.7 adds isolated Task jobs for offline MCP tools, strengthens Place-pinned Browser and Terminal handles, improves Code Mode, Swarm, Auto Approve, and Gateway SQLite performance, and adds document-preview quoting to side threads.

> **Update note for paired computers:** Paired computers move to peer protocol 107 (contract revision 17) in this release and must update together.

## Managed tools, handles, and Places

- **Isolated jobs for offline MCP tools.** Declared offline MCP tools now plan and run inside isolated Task jobs with read-only sealed inputs, verified tool receipts preserved across Code Mode and the invocation bridge, and private output staging while a Task holder is offline.
- **Place-pinned Browser and Terminal handles.** Gateway handles stay pinned to their original host across turns until a Task settles, guard against reusing closed tabs or terminals, keep other Tasks intact when browser web access changes, and scope file references and delivery to authorized Task folders.
- **Explicit external media choices.** External image and audio tools now require an explicit Space/service choice before reading Task recordings or image references, honoring local transcription policies.

## Tasks, Swarm, Memory, and Code Mode

- **Atomic message forwarding and safer settlement.** Forwarded Task messages and optional notes now deliver together in a single turn, `sendMessage` returns clearer hints on invalid arguments, settlement guards against running programs and Swarm feed steers, and Tasks with running Workspace command children can finish their turn and wake parents.
- **Code Mode ergonomics.** Added `run` `timeoutMs`, bounded `wait({ timeoutMs })`, QuickJS `Buffer` and web globals, typed feed results, pinned input revisions on file references, and preservation of completed tool results when an advisory after-hook fails.
- **Swarm, Goals, and Memory reliability.** Cached Space MCP preparation, added `feed_read` hints and filters, fixed Swarm MCP validation and large Code Mode results, saved Goal replies together with mutations, and pre-validated/repaired Memory maintenance plans (including `null` `expiresAt`).

## Permissions, fleet, and Gateway performance

- **Quieter Auto Approve and long-lived grants.** Eliminated Auto Approve storms on scratch binaries, tilde tools, and pid `rm`, fixed workspace path alias and child/detached command approvals, and kept repository route grants alive across long sessions.
- **Faster Gateway and steadier fleet recovery.** Eliminated Gateway SQLite read stalls and writer-lock contention, batched Usage pricing lookups, settled dual-lead handoffs and unreachable-computer detection cleanly, and let standing Tasks resume on their next scheduled occurrence after a crash hold.

## Conversations and UI

- **Quote from document previews.** You can now quote selected text from a document preview directly into the side thread composer with a file reference.
- **Cleaner Task rows and smoother UI.** Consecutive Auto Approve child Task rows collapse into one expandable row, diff artifact cards keep a steady height as stats load, the rail marker stays visible on the update button while an update is pending, and glass pills and dialog backdrops drop `backdrop-filter` for smoother rendering.
