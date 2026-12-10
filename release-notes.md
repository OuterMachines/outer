Outer 0.10.1-beta.2 introduces Synced Folders by default across your computers, adds the 1Password plugin with Touch ID per-use credential approval and AWS SigV4 brokering, speeds up turns and prewarming, and fixes Electron 45 click issues.

## Synced folders and paired computers

- **Synced Folders by default.** New local folders now default to Synced (Lead-canonical) mode so Tasks on any paired computer can check out, fetch, merge, and push even when the originating laptop is offline. Includes bidirectional local sync with smart rebase/merge for Git and Jujutsu, named conflict copies for plain folders, a cross-computer Sync settings dialog, and live switching between Synced and Direct modes. Existing Direct folders stay untouched until you switch them.
- **Faster turns with on-demand remote capture.** Starting a turn no longer blocks waiting for paired computers to capture every attached folder; remote folders are captured on demand when a Task actually reads, edits, or checks them out.
- **Cleaner Jujutsu copies, prewarming, and folder reuse.** Jujutsu edit copies now initialize cleanly from Git without cloning multi-GB `.jj` history, large files stream reliably, prewarm Tasks stay scoped to their target folder's clean committed version, untracked VM workspace copies recover cleanly, and you can reuse the names of deleted or renamed account folders.
- **Non-blocking Space settings and tighter sync.** Updating Space execution settings (places, permissions, ports, folders, and compaction) no longer blocks on declaration convergence, and Collective Space mounts and folder retractions/restrictions stay driven cleanly by the journal.

## Passwords and credentials

- **1Password plugin and pluggable password sources.** Connect 1Password (via the beta plugin marketplace) or other external password sources alongside Outer's built-in vault.
- **Per-use approval with Touch ID.** Require explicit approval—with Touch ID support on macOS—before a Task uses a credential.
- **AWS SigV4 brokering.** Tasks can make SigV4-signed AWS requests through Outer's credential broker without seeing raw AWS keys.

## Desktop and mobile app

- **Settings cog and popover clicks fixed in Electron 45.** Top-layer popovers and the settings header no longer inherit `-webkit-app-region: drag`, so clicking the settings cog and menu controls works reliably.
- **Refined message bubbles.** One-line message bubbles now render as pills, with rounded corners for multi-line messages on web, desktop, and mobile.
