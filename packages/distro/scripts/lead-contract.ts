import { BunRuntime } from "@effect/platform-bun"
import { LEAD_PROTOCOL } from "@outer/gate/contracts/lead"
import { LEAD_PROTOCOL_OLDEST } from "@outer/gate/contracts/lead-connection-wire"
import { Effect, FileSystem, Path } from "effect"
import { ChildProcess, ChildProcessSpawner } from "effect/process"
import type { ContractBreak } from "#outer/gateway/http/contract-baseline"
import {
  checkLeadContract,
  LEAD_BASELINE_PATH,
  LeadContractError,
  type ParentLeadBaseline,
  recordLeadBaseline,
} from "#outer/gateway/http/lead-contract"
import * as BunServices from "@outer/utils/bun-services"

const described = (broken: ContractBreak) =>
  `${broken.message} ${broken.direction} ${broken.pointer || "(whole message)"}: ${broken.change}`

const parentBaseline = (repositoryRoot: string) =>
  Effect.gen(function* () {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
    const git = (args: ReadonlyArray<string>) =>
      ChildProcess.make("git", ["-C", repositoryRoot, ...args], {
        stdin: "ignore",
      })
    const revision = (ref: string) =>
      spawner
        .string(git(["rev-parse", "--verify", "--quiet", `${ref}^{commit}`]))
        .pipe(
          Effect.map((text) => text.trim()),
          Effect.orElseSucceed(() => ""),
        )
    const given = process.env["OUTER_LEAD_BASELINE_BASE_REF"]?.trim() ?? ""
    const changed = yield* spawner
      .string(git(["status", "--porcelain", "--untracked-files=no"]))
      .pipe(
        Effect.map((text) => text.trim().length > 0),
        Effect.orElseSucceed(() => true),
      )
    const merging = yield* revision(changed ? "MERGE_HEAD" : "HEAD^2")
    if (merging.length > 0)
      return { kind: "merge", commit: merging } satisfies ParentLeadBaseline
    const firstParent = yield* revision("HEAD^")
    const allowed = changed
      ? [yield* revision("HEAD"), firstParent]
      : [firstParent]
    if (given.length > 0 && !allowed.includes(given))
      return {
        kind: "unread",
        reason: `OUTER_LEAD_BASELINE_BASE_REF is ${given.slice(0, 80)}, which is not the full sha of the first parent of the commit checked (${firstParent.slice(0, 10) || "none"})${changed ? " nor of the commit this tree's changes sit on" : ""}`,
      } satisfies ParentLeadBaseline
    const commit =
      given.length > 0 ? given : yield* revision(changed ? "HEAD" : "HEAD^")
    if (!/^[0-9a-f]{40}$/u.test(commit))
      return {
        kind: "unread",
        reason: `${repositoryRoot} has no ${changed ? "HEAD" : "HEAD^"} commit to make ${LEAD_BASELINE_PATH} from`,
      } satisfies ParentLeadBaseline
    const exists = yield* spawner
      .exitCode(git(["cat-file", "-e", `${commit}:${LEAD_BASELINE_PATH}`]))
      .pipe(
        Effect.map((code) => Number(code) === 0),
        Effect.orElseSucceed(() => false),
      )
    if (!exists) return { kind: "none", commit } satisfies ParentLeadBaseline
    return yield* spawner
      .string(git(["show", `${commit}:${LEAD_BASELINE_PATH}`]))
      .pipe(
        Effect.map(
          (text) =>
            ({ kind: "read", commit, text }) satisfies ParentLeadBaseline,
        ),
        Effect.orElseSucceed(
          () =>
            ({
              kind: "unread",
              reason: `git could not show ${LEAD_BASELINE_PATH} at ${commit.slice(0, 10)}`,
            }) satisfies ParentLeadBaseline,
        ),
      )
  })

const program = Effect.gen(function* () {
  const path = yield* Path.Path
  const fileSystem = yield* FileSystem.FileSystem
  const location = yield* path.fromFileUrl(new URL(import.meta.url))
  const repositoryRoot = path.resolve(path.dirname(location), "../../..")
  const file = path.join(repositoryRoot, LEAD_BASELINE_PATH)
  const parent = yield* parentBaseline(repositoryRoot)
  if (process.argv.includes("--record")) {
    const recorded = yield* recordLeadBaseline(parent)
    yield* fileSystem.writeFileString(file, recorded.text)
    return yield* Effect.log(
      `Recorded the lead wire baseline at lead protocols ${LEAD_PROTOCOL_OLDEST}..${LEAD_PROTOCOL}${parent.kind === "merge" ? `, afresh from this tree at the merge of ${parent.commit.slice(0, 10)}` : recorded.parent === null ? ", from this tree alone" : ` on ${recorded.parent.slice(0, 10)}`}: ${recorded.landings} landing(s), ${recorded.added} message(s) with a form at the newest.`,
    )
  }
  const committed = yield* fileSystem
    .readFileString(file)
    .pipe(Effect.orElseSucceed(() => null))
  const report = yield* checkLeadContract({ parent, committed })
  yield* Effect.log(
    `The lead's verbs, socket frames, channel messages and wire constants at lead protocols ${LEAD_PROTOCOL_OLDEST}..${LEAD_PROTOCOL} against ${report.spoken.length} landing(s) of ${LEAD_BASELINE_PATH}: ${report.breaks.length} change(s) an older build could not read, ${report.uncovered.length} without a rule in LEAD_CONNECTION_RULES or LEAD_PROTOCOL_OLDEST moved past them.`,
  )
  for (const broken of report.uncovered)
    yield* Effect.logError(`No lead rule covers ${described(broken)}`)
  for (const problem of report.problems) yield* Effect.logError(problem)
  if (report.uncovered.length > 0 || report.problems.length > 0)
    return yield* new LeadContractError({
      message:
        "A change to the lead's wire that an older build could not read needs a rule in LEAD_CONNECTION_RULES at a new LEAD_PROTOCOL, or LEAD_PROTOCOL_OLDEST moved past every build that spoke the old form; an optional field added or removed outside a signed body is free. The commit that changes the wire records the baseline again with bun run contract:lead-baseline.",
    })
  return yield* Effect.void
})

BunRuntime.runMain(program.pipe(Effect.provide(BunServices.layer)))
