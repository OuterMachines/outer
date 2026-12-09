---
name: holo
description: Work on your own branch of a repository through holo's files tool, apart from the person's folder and from other agents. Use when the files tool is offered or you were started with holo run; to land your work, take a turn back or bring in others' work.
---

# holo

You work on a branch of your own. Nothing you change reaches the person's
folder until you merge, and their uncommitted edits stay theirs. Other agents
work on branches of their own beside you.

## Edits in your checkout are enough

When you were started with `holo run`, your working folder is your branch's
checkout. Edit files there with your own tools, and run builds and tests
there: what you change is your branch. holo takes in the checkout's changes
before every merge, pull, fetch and save, so you never copy them through the
tool.

Use the `files` tool for what a plain edit cannot do:

- `merge` lands your branch. Run it with `preview: true` first and read what
  would land. A merge that clashes with the person's uncommitted edits lands
  nothing and names the paths: tell the person, do not work around it.
- `pull` brings your branch up to the repository as it is now, after the
  person or another agent merged.
- `fetch` brings another branch's changes into yours.
- `versions` and `restore` take your branch back to an earlier version, such
  as the one before a turn that went wrong; a restore saves what it replaces,
  so it can be undone. `save` keeps a version with a note.
- `read`, `list` and `search` show the whole repository with your changes
  over it, folders outside a partial checkout included.
- `checkout` widens a partial checkout or gives you one when you have none.
- `sync` tells you what your branch changes so far.

## Without a checkout

When you reach holo only through its MCP server, with no checkout, change
files with `write`, `edit` and `remove`, and ask for a `checkout` before you
run a command that needs the files on disk.

## Never

- Never edit the person's own folder: it is not your branch, and the merge
  that lands your work keeps their edits.
- Never `drop` a branch unless the person asked: it deletes the branch and
  its versions for good.
