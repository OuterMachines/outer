Outer 0.10.1-beta.1 fixes folder merges and revocations across paired computers, hardens lead failover and Space rule sync, and keeps controls near the top of the desktop window clickable.

## Folders and paired computers

- **Attached folders merge cleanly and self-heal.** Attaching or detaching a folder no longer overwrites its version pointer on the lead, preventing stalled merges. Any folder already affected heals automatically on its next merge.
- **Folder revocations carry through to running Tasks.** Revoking a folder on one paired computer now clears its active Task bindings, leases, and grants on every peer so standing Tasks keep running cleanly on their next turn.
- **Safer lead failover and Space rule sync.** Lead failover now waits for a majority quorum of caught-up computers before taking over, lets an ahead computer reclaim lead on reconnect without rolling back, and respects the holder grace period. Space rules also stay in sync with committed folder heads across catch-up and startup.

## Desktop app

- **Top-bar workspace controls stay clickable.** The Electron titlebar drag layer now sits below workspace content and narrow-view drawer controls so buttons extending into the top strip remain clickable instead of triggering window drag.
