Outer 0.10.3-beta.2 adds fleet continuity for offline Tasks, Folder access, and live transfers, upgrades the Codex harness to 0.177.3 for GPT-6.3 Astra audio input, and hardens the product entrypoint, shared utilities, and flauxde.

## Fleet continuity and live transfers

- **Keep working through fleet interruptions.** Live peer transfers now negotiate route quality and stream migration, share egress capacity, and display connection decisions in Computers settings.
- **Scoped offline collaboration.** Tasks and Folder access continue working during disconnects using scoped, expiring offline grants, durable Task receipts, cancellation recovery, and Folder conflict review.

## Harnesses and runtime hardening

- **Codex 0.177.3 with GPT-6.3 Astra audio input.** Updated Outer's Codex harness to `0.177.3` with support for GPT-6.3 Astra audio input.
- **Entrypoint and utility hardening.** Hardened the product entrypoint against leaking host paths to confined child processes, tightened logging/JSON/cache utilities in distro, and hardened standalone `flauxde`.
