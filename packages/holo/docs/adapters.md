# Writing a holo adapter

holo keeps every repository's history as Git objects in a copy of its own
(`custody`). An adapter is what connects that copy to the person's folder:
how to find a repository, read what the person has, land a merge in their
folder, and lay out a branch's checkout. Git and Jujutsu are built in. A tool
whose history is Git objects, or that can import and export them, gets one
more.

## The package

An adapter package exports two values:

```ts
import type { AdapterFixture, FolderAdapter } from "@outermachines/holo/adapter"

export const adapter: FolderAdapter = { kind: "mytool", ... }
export const fixture: AdapterFixture = { create, commit, line }
```

Give `kind` a name of its own, and use `effect` at the version holo uses.

The `holo` command installed from npm is one compiled binary, and it cannot
look up an adapter's own dependencies on disk. Publish the adapter as one
module with its dependencies inside, and point the package's `exports` (`.`,
or its `bun`, `import` or `default` condition) at it:

```bash
bun build --target=bun --format=esm src/index.ts --outfile dist/adapter.js
```

Run from source or through the library, holo loads an unbundled package as
well.

## The operations

Every operation returns an Effect. `context` names the person's repository
(`root`), holo's Git copy of it (`custody`), whether holo owns that copy's
settings (`ownsCustody`: false when the program embedding holo keeps its own
custody, so an adapter must not rewrite its config), a scratch folder and the
person's identity.

An adapter starts every process through `runCommand`, `runText` or
`spawnCommand` from holo's command module, never `Bun.spawn`, so a program
embedding holo can run them its own way (a `CommandRunner`). Each command
says its `scope`: `custody` for holo's copy, which never reads the person's
global Git settings, or `person` for the person's own folder. Its `env` holds
only what that command needs, such as an index file or an identity; holo adds
the rest.

| Operation | What it must mean |
|---|---|
| `detect(dir)` | The repository's root (a real path) and `kind` when `dir` is inside one; `null` otherwise. |
| `attach(context)` | Fill `custody` with the repository's history; answer the person's current line, or `null`. |
| `capture(context)` | The commit the person's folder sits on, and `folder`: that commit if the folder is clean, else a commit of the folder as it is. Both must be in `custody`. |
| `publish(context, { expected, next, dryRun })` | Land commit `next` in the person's folder if it still sits on `expected`, keeping their uncommitted edits to other paths. Answer `moved` if the folder moved, `clash` naming every path where the person's edit, a link, a file or a folder stands in the way (landing nothing), `clean` for a dry run that would land, else `published`. |
| `advance(context, { line, expected, next })` | Move the named line from `expected` to `next`: `advanced`, `already` if it is at `next`, `moved` if it is somewhere else, `checked_out` if another folder has it checked out. |
| `checkout(context, { dir, head, patterns })` | Lay out `head` in `dir`, only `patterns` when given. |
| `widen(context, { dir, patterns })` | Optional: add folders to a narrow checkout. |
| `release(context, dir)` | Remove a checkout and anything that names it. |
| `seal(context, dir)` | Commit the checkout as it is; answer the commit and its tree. |
| `prepareMerge(context, { onto, changes, resolutions })` | Merge `changes` onto commit `onto` in `custody`: `clean` with the tree and what merged, `conflict` naming each path and why, or `unsupported`. |
| `materialize(context, { commit, dir, paths })` | Write a commit's files into `dir`: the named `paths`, none when the list is empty, every file when `paths` is `null`. Prewarm runs the repository's script there. |
| `changes(context, { from, to, paths })` | Every path that differs between two commits or trees in `custody`, with its status (`A`, `M`, `D`), modes and objects; only paths under `paths` when given. The diffs holo seals, restores, pulls and fetches with come from it, between two commits or a commit and a tree id. |
| `lines.tip(context, name)` | Optional: the commit a named line points at, fetched into `custody`, or `null`. |

`words` names a merge's message and a line in the tool's own terms, such as
`bookmark` for Jujutsu; holo uses them in what it tells the person.

## The fixture

`holo adapter check` makes scratch repositories with the fixture, so it
never touches one of yours:

- `create(dir, files)` makes `dir` a repository whose folder holds `files`,
  committed, and clean.
- `commit(dir, files, message)` commits those changes as the person, on the
  line the folder is on; `null` removes a file.
- `line(dir, name)` (optional) makes a line named `name` at the folder's
  commit without moving the folder.

## Checking it

```bash
holo adapter check ./dist/adapter.js
holo adapter check @me/holo-mytool
holo adapter check git
```

With the `holo` installed from npm, name the bundled module or the installed
package; holo run from source also takes `./src/index.ts`.

The check starts a holo of its own in a temporary folder, makes a fresh
repository for each operation and drives it through holo's own commands:
checkout, write, merge into the folder, a merge over the person's edit, two
branches that conflict, a commit by the person in between, a merge onto a
named line, dropping a branch and prewarm. It also calls the adapter
directly where holo's own commands would never get it wrong: `changes`
between two commits, `publish` expecting a commit the folder has moved
past (it must answer `moved` and write nothing), and `advance` expecting a
commit the line is not at (it must answer `moved` and leave the line). Each line of its answer is `ok`,
`failed` with what was wrong, or `skipped` with why (an operation the
adapter does not have, or no sandbox for prewarm). It exits 1 when any check
failed.

The check imports the package into holo's process and runs it with your
rights, as holo would: check only an adapter you would run.

## Using it

Install the package, then tell holo to use it:

```bash
npm install -g @me/holo-mytool
holo adapter add @me/holo-mytool
holo adapter ls
```

`holo adapter add` finds a package installed in a `node_modules` above the
current folder or beside holo itself (so one installed with `npm install -g`
next to an npm-installed holo), or takes a module's path. It loads the
package, refuses one that is not an adapter or takes a built-in kind, and
records where it lives in `adapters.json` under holo's state root. Every holo command, `holo mcp` and `holo serve` then use
it, ahead of Git and Jujutsu, for any folder its `detect` claims; adding or
removing one stops a running `holo serve`, so the next command starts one
that loads the new list. `holo adapter remove mytool` stops using it; a
repository registered through an adapter that is removed or no longer loads
is refused by name until it is back. An added adapter's `detect` runs before
Git's and Jujutsu's; if it fails rather than answering `null`, holo moves on
to the next adapter.

The library loads the same list when it starts (a running library process
keeps the list it started with) and takes more beside it:

```ts
import { startHolo } from "@outermachines/holo/library"
import { adapter } from "@me/holo-mytool"

const holo = yield* startHolo({ adapters: [adapter] })
```

An adapter runs in holo's process with your rights: add only one you would
run.
