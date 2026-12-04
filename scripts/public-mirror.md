# Public source mirrors

Outer's source goes public in two repositories, each with a branch per release
channel:

| Repository | What it holds | `beta` | `main` |
|:--|:--|:--|:--|
| `outerReleaseRepository` (OuterMachines/outer) | Outer's source, without `capabilities/plugins` | each app beta's source | the newest stable's source |
| `outerPluginRepository` (OuterMachines/plugins) | `capabilities/plugins`, each plugin a folder at the root | each beta plugin publication's source | the newest stable plugins' source |

`bun run release:publish -- beta` (and an emergency `--from-head` stable)
pushes a filtered snapshot of the release's source commit to the release
repository's `beta` and tags the release on that snapshot commit, so GitHub's
"Source code" downloads on each release page are exactly the source of that
build. A stable release promotes its beta: it is tagged on the beta's snapshot
commit, and once it is public, `main` fast-forwards to that commit and becomes
the repository's default branch. `bun run release:publish:plugins -- beta` and
`-- stable` do the same in the plugin repository, and the beta records its
snapshot in `publication.json` beside the beta catalog so the promotion moves
`main` to exactly that commit.

Each snapshot is one commit on `beta` with only the release title and a marker
line. Private history, messages, authors, branches and tags are not published.
Each app release's page is `release-notes.md` from the repository root, which
the snapshot carries too; the plugin repository's front page is
`capabilities/plugins/README.md`.
An identical snapshot reuses the commit already there. The mirror never
force-pushes: it refuses a `beta` it did not make, submodules and an empty
snapshot, and `main` only ever fast-forwards to a commit `beta` holds. A
repository with no `beta` yet takes its first snapshot on top of its `main`,
whoever made it.

Preview what goes public, from the repository root:

```sh
bun run mirror:preview -- --list
bun run mirror:preview -- --compare
bun run mirror:preview -- --plugins --list
```

`--ref <revision>` previews another committed revision; `--compare` also says
whether the public `beta` already holds that snapshot. A release built with
`--to <folder>` pushes no snapshot unless `--mirror <git destination>` names
one, such as a local bare repository.

`.mirrorignore` decides what the release repository leaves out, and
`capabilities/plugins/.mirrorignore` what the plugin repository leaves out,
relative to `capabilities/plugins`. Both use Git ignore syntax: rooted paths,
directory patterns, `*`, `**`, and `!` exceptions. To include a file under an
excluded directory, re-include its parent directories too. Source `.gitignore`
files do not affect them: tracked files are included unless the policy
excludes them. A policy is read from disk, so you can preview an exclusion
before committing it.

Adding an exclusion removes that path from the next snapshot but does not erase
it from earlier ones. Use a new empty repository if you need a fresh history.
