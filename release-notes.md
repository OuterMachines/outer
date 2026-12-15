Outer 0.10.6 introduces the Goals plugin with tree-wide Task budgets, improves Git Space Folder merges and Task progress summaries, tightens Code Mode and raise handling, and fixes image sizing and side-thread spacing in conversations.

> **Update note for paired computers:** Paired computers move to protocol 106 in this release and must update together.

## Goals and Task budgets

- **Goals plugin and tree-wide budgets.** Added the Goals plugin and updated Task budgets to be counted across a Task's entire subtree, with settlement resource measurements aggregated deterministically across Attempts.

## Tasks, Code Mode, and Folders

- **Compact Task progress on `read_task`.** Default `read_task` output now includes a bounded progress summary covering active calls, recent completed operations, the latest assistant text update, and the latest saved branch note so parent Tasks do not need to scan raw transcripts.
- **Direct `create_task` on live-call harnesses.** Kept `create_task` exposed directly on live-call harnesses instead of hiding it behind Code Mode.
- **Cleaner Git Space Folder merges.** Merging a Git Space Folder with clean committed history now fast-forwards directly when possible instead of synthesizing a merge commit, and `task_files` `merge` now accepts `folders` consistently with `checkout` and `save`.
- **Code Mode and shell ergonomics.** Tool Program `wait()` and `cancel()` now unwrap thenables cleanly, `program_run` starts commands at the session folder without mutating the shared working directory, resource listing descriptions are clearer, and constant temporary shell variables are resolved safely in temporary-directory cleanup checks.
- **Cleaner raise lifecycle.** Ended raises are now withdrawn from queued inputs and filtered or rewritten across turns, recoveries, forks, and fresh sessions so stale raises do not leak across restarts.

## Conversations and dependencies

- **Attachment sizing and side-thread layout.** Sent image attachments now size to their real aspect ratio before animating in, and the timestamp under the last message in a side thread now stays clear of the bottom fade.
- **Security and tooling updates.** Updated `insomniacslk/dhcp` past GO-2026-6237 and bumped `@hey-api/openapi-ts` to `0.97.3`.
