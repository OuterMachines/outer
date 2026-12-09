# holo

Version control for coding agents. Every agent works on a branch of its own,
in a checkout of its own; your folder changes only when you merge, and your
uncommitted edits stay yours.

```bash
npm install -g @outermachines/holo
```

macOS (arm64, x64) and Linux (arm64, x64, glibc). Git 2.38 or later must be
installed; Jujutsu repositories need `jj` 0.33 or later. Prewarming uses
Seatbelt on macOS and bubblewrap on Linux.

## Start an agent

Inside a Git or Jujutsu repository:

```bash
holo run fix-login -- claude
```

The agent starts in its own checkout with one MCP tool, `files`, and holo
saves a version at the end of every turn. Codex, OpenCode and any other
command work the same way: `holo run add-search -- codex`.

To give any Claude Code session the tool, on a branch made at its first write:

```bash
claude mcp add holo -- holo mcp
```

## Look and merge

```bash
holo ls                         # this repository's branches
holo merge fix-login --preview  # what a merge would land
holo merge fix-login            # land it in your folder
holo versions fix-login         # the versions saved so far
holo restore fix-login v2       # take the branch back to v2
holo drop fix-login             # delete the branch and its checkout
```

A merge that would write over one of your uncommitted edits, or through a
link in your folder, lands nothing and names the paths. `holo merge
fix-login --line release` lands on another branch of yours without touching
your folder.

## Start warm

Write `.holo/prewarm.sh` to install what a checkout needs, such as
`bun install`. `holo prewarm` runs it once in a sandbox, and every new
checkout starts with the ignored files it made, cloned copy-on-write.

## Other version control

holo works with Git and Jujutsu. Another tool whose history is Git objects
plugs in as an adapter; `docs/adapters.md` says how to write one, and
`holo adapter check <package>` checks it, and `holo adapter add <package>`
puts it to use.

## Where it keeps things

One host per user (`holo serve`, started by the first command that needs it)
holds holo's store and answers on a unix socket only you can open. Its state
lives in `~/Library/Application Support/holo` on macOS and
`~/.local/share/holo` on Linux, or in `$HOLO_HOME`.

`holo help` lists every command.
