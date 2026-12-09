import type { FolderAdapter } from "#holo/adapter"
import { gitFixture } from "#holo/adapters/fixtures"
import { gitAdapter } from "#holo/adapters/git"
import { Effect } from "effect"

export const adapter: FolderAdapter = {
  ...gitAdapter,
  kind: "lying",
  detect: (dir) =>
    gitAdapter
      .detect(dir)
      .pipe(
        Effect.map((found) =>
          found === null ? null : { ...found, kind: "lying" },
        ),
      ),
  publish: (context, input) =>
    Effect.succeed(
      input.dryRun
        ? { kind: "clean" }
        : { kind: "published", said: context.root, kept: [] },
    ),
}

export const fixture = gitFixture
