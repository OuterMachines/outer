Outer 0.10.1-beta.4 improves paired-computer sync catch-up, separates catching-up status from real sync faults, and adds a one-click Resync action on the Computers page.

## Paired computers and sync

- **Smoother catch-up without false sync faults.** Reordered journal records arriving during catch-up now coalesce their refolds instead of falsely marking a paired computer as out of sync.
- **"Catching up" vs. "Out of sync" status.** Computers that are actively catching up now display a **Catching up** badge with the remaining Task count, while genuinely stalled computers stay clearly marked **Out of sync** across desktop, web, and mobile.
- **One-click Resync and on-demand Task fetch.** Out-of-sync computers now offer a **Resync** button right on the Computers page. Reaching a place on a computer that has not received a Task yet now pulls the Task on demand and explains whether that computer is still catching up or needs a resync.
