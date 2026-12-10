Outer 0.10.1-beta.3 adds in-app Office document previews, Unified Card embeds and docked asks, drag-to-reorder Spaces, per-place folder prewarm controls, safer Synced Folder VCS sync, and faster agent coordination.

## Conversations, cards, and documents

- **Office document previews.** Open `.docx`, `.pptx`, and `.xlsx` attachments directly inside Outer with BetterOffice rendering.
- **Unified Card embeds, docked asks, and ordered delivery.** Cards now support inline Markdown embeds, pending asks dock cleanly in the thread, and channel messages arrive in order.
- **Sidebar, composer, and bubble polish.** Drag Spaces in the sidebar to reorder them (also reflected in the command palette), right-click images and videos in the composer attachment tray to copy or save them, and enjoy refined outgoing message bubbles with properly styled task, reference, and Space chips and hover popovers.

## Folders, prewarming, and paired computers

- **Per-place folder prewarm toggles.** Folder prewarming now runs strictly in places attached to the Space rather than silently redirecting unconfined places to unattached sandboxes. Confined places (VMs and sandboxed local computers) default on; unconfined local computers default off and can be toggled per place under Prewarm in the folder details dialog.
- **Safer Synced Folder VCS sync and live Sync settings.** Bidirectional VCS sync preserves pushed origin history and intentional local rebases/resets without creating empty merges, pauses safely during in-progress Git operations or Jujutsu conflicts, recovers read-only Jujutsu resets, and adds Sync settings directly to the Space folder details dialog with live updates and button loading spinners.
- **Tighter paired-computer and exec-server reliability.** Fixed paired catch-up deadlocks, offline solo-lead takeovers, silent-route peer failover, fast-exiting command attaches in the exec server, and shared runtime-pack broker teardown.

## Tasks and agents

- **Better dev-server waits and stuck-task recovery.** Agents can wait on forwarded server ports through the Gateway with immediate failure wakeups, interrupt stuck Attempts cleanly to deliver new guidance, discard settled task updates, keep forwarded web sessions on page origin, and wake Claude right away when a foreground shell child crashes.
