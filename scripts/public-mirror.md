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
force-pushes: it refuses a `beta` it did not make, submodules, an empty
snapshot and snapshots containing forbidden files, private keys, secret tokens
or local user paths, and `main` only ever fast-forwards to a commit `beta`
holds. A repository with no `beta` yet takes its first snapshot on top of its
`main`, whoever made it.

Preview what goes public, from the repository root:

```sh
bun run mirror:preview -- --list
bun run mirror:preview -- --compare
bun run mirror:preview -- --plugins --list
bun run mirror:preview -- --terminals --list
bun run mirror:preview -- --holo --list
bun run mirror:preview -- --cryo --list
bun run mirror:preview -- --visor --list
```

`--ref <revision>` previews another committed revision; `--compare` also says
whether the public `beta` already holds that snapshot; `--to <empty folder>`
writes the snapshot into a folder.

A source marked `standalone` in `scripts/lib/public-mirror.ts`, as flauxde's
and visor's are, is a workspace package whose snapshot must build on its own:
`scripts/lib/standalone-package.ts` rewrites its `package.json` with the root
catalog's versions in place of `catalog:`, without `private`, and with the
root tools the source names (such as `@effect/tsgo`) as dev dependencies, and
every `tsconfig*.json` whose `extends` chain leaves the package with the files
outside it merged in; a chain inside the package stays as written. It reads
them from the snapshot's commit and refuses a `workspace:` dependency. For the
standalone tool commands (`release:flauxde`, `release:publish:terminals`,
`release:publish:holo` and `release:publish:visor`), `--mirror <bare repository>`
is for trial runs and accepts only a local path or a `file://` URL to an
existing bare repository, refusing every other destination. With `--to <folder>`,
`release:publish:*` writes the snapshot into `<folder>/source.git` unless
`--mirror` names another local bare repository, and `release:flauxde` pushes no
snapshot unless `--publish` is passed.

flauxde's repository, `outerFlauxdeRepository` (OuterMachines/flauxde), holds
`packages/flauxde` as a standalone package: `bun run release:flauxde -- --to
<folder> --publish` pushes its snapshot to `beta`, moves `main` to it and tags
`v<version>`.

The terminals tool's repository, `outerTerminalsRepository`
(OuterMachines/terminals), holds `packages/terminals` as a standalone package:
`bun run release:publish:terminals -- beta` pushes its snapshot to `beta`,
and the GitHub release it publishes tags `v<version>` on it; `-- stable` tags
the same way and then fast-forwards `main` to it. It is not public yet.

The holo tool's repository, `outerHoloRepository` (OuterMachines/holo),
holds `packages/holo` the same way, through `bun run release:publish:holo`.
It does not exist yet.

The cryo tool's repository, `outerCryoRepository` (OuterMachines/cryo),
holds `packages/cryo` as a standalone package the same way, through
`bun run release:publish:cryo`; `mirror:preview -- --cryo` previews its
snapshot.

visor's repository, `outerVisorRepository` (OuterMachines/visor), holds
`packages/visor` the same way, through `bun run release:publish:visor`.
It does not exist yet.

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

## Volume

Run `bun run mirror:preview -- --volume --to <empty folder>` to prepare
Volume by itself. The snapshot includes the package's source, the shared
compiler settings it uses and exact workspace catalog resolutions.
Run `bun install`, `bun run typecheck`, `bun run build` and `bun pm pack`
inside the snapshot to create a local package. The package is a library
and has no platform binary or dependency on the Gateway.
