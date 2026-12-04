import { BunRuntime } from "@effect/platform-bun"
import { Effect, Path } from "effect"
import { ChildProcess, ChildProcessSpawner } from "effect/process"
import {
  type ContractBreak,
  ContractRevisionCheckError,
  checkContractRevision,
  MAIN_PEER_BASELINE_PATH,
  MainPeerBaselineText,
  recordPeerBaseline,
  sealContractRevision,
  stepContractRevision,
} from "#outer/gateway/http/contract-baseline"
import * as BunServices from "@outer/utils/bun-services"

function described(broken: ContractBreak) {
  const message = broken.message.startsWith("peer:")
    ? broken.message
    : `${broken.message} ${broken.direction}`
  return `${message} ${broken.pointer || "(whole message)"}: ${broken.change}`
}

const mainPeerBaselineText = (repositoryRoot: string) =>
  Effect.gen(function* () {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
    const git = (args: ReadonlyArray<string>) =>
      ChildProcess.make("git", ["-C", repositoryRoot, ...args], {
        stdin: "ignore",
      })
    const given = process.env["OUTER_PEER_BASELINE_BASE_REF"]?.trim() ?? ""
    const isCommit = (ref: string) =>
      spawner.exitCode(git(["cat-file", "-e", `${ref}^{commit}`])).pipe(
        Effect.map((code) => Number(code) === 0),
        Effect.orElseSucceed(() => false),
      )
    if (given.length > 0) {
      if (!/^[0-9a-f]{40}$/u.test(given) || !(yield* isCommit(given)))
        return {
          kind: "unread",
          reason: `OUTER_PEER_BASELINE_BASE_REF is ${JSON.stringify(given.slice(0, 80))}, which is not the full sha of a commit in ${repositoryRoot}`,
        } satisfies MainPeerBaselineText
    }
    const changed = yield* spawner
      .string(git(["status", "--porcelain", "--untracked-files=no"]))
      .pipe(
        Effect.map((text) => text.trim().length > 0),
        Effect.orElseSucceed(() => true),
      )
    const parent = changed ? "HEAD" : "HEAD^"
    const revision = (ref: string) =>
      spawner
        .string(git(["rev-parse", "--verify", "--quiet", `${ref}^{commit}`]))
        .pipe(
          Effect.map((text) => text.trim()),
          Effect.orElseSucceed(() => ""),
        )
    const firstParent = yield* revision("HEAD^")
    const allowed = changed
      ? [yield* revision("HEAD"), firstParent]
      : [firstParent]
    if (given.length > 0 && !allowed.includes(given))
      return {
        kind: "unread",
        reason: `OUTER_PEER_BASELINE_BASE_REF is ${given.slice(0, 10)}, which is not the first parent of the commit checked (${firstParent.slice(0, 10) || "none"})${changed ? " nor the commit this tree's changes sit on" : ""}`,
      } satisfies MainPeerBaselineText
    const commit = given.length > 0 ? given : yield* revision(parent)
    if (!/^[0-9a-f]{40}$/u.test(commit))
      return {
        kind: "unread",
        reason: `${repositoryRoot} has no ${parent} commit to make the file from`,
      } satisfies MainPeerBaselineText
    const exists = yield* spawner
      .exitCode(git(["cat-file", "-e", `${commit}:${MAIN_PEER_BASELINE_PATH}`]))
      .pipe(
        Effect.map((code) => Number(code) === 0),
        Effect.orElseSucceed(() => false),
      )
    if (!exists) return { kind: "none", commit } satisfies MainPeerBaselineText
    return yield* spawner
      .string(git(["show", `${commit}:${MAIN_PEER_BASELINE_PATH}`]))
      .pipe(
        Effect.map(
          (text) =>
            ({ kind: "read", commit, text }) satisfies MainPeerBaselineText,
        ),
        Effect.orElseSucceed(
          () =>
            ({
              kind: "unread",
              reason: `git could not show main's ${MAIN_PEER_BASELINE_PATH} at ${commit.slice(0, 10)}`,
            }) satisfies MainPeerBaselineText,
        ),
      )
  })

const program = Effect.gen(function* () {
  const path = yield* Path.Path
  const location = yield* path.fromFileUrl(new URL(import.meta.url))
  const repositoryRoot = path.resolve(path.dirname(location), "../../..")
  const main = yield* mainPeerBaselineText(repositoryRoot)
  const againstMain = Effect.provideService(MainPeerBaselineText, main)
  if (process.argv.includes("--peer-baseline")) {
    const recorded = yield* recordPeerBaseline(repositoryRoot).pipe(againstMain)
    const at =
      recorded.onMain === null
        ? ", from this tree alone since its parent commit holds none at this protocol"
        : ` on ${recorded.onMain.slice(0, 10)}`
    return yield* Effect.log(
      recorded.added === 0
        ? `The peer wire baseline at peer protocol ${recorded.peerProtocol}${at} is unchanged: this tree adds no form to its ${recorded.landings} landing(s).`
        : `Recorded the peer wire baseline at peer protocol ${recorded.peerProtocol}${at}: landing ${recorded.landing} holds ${recorded.added} new form(s). The peer wire messages, fleet fact payloads and Journal kinds' signed bodies are checked against every landing until PEER_PROTOCOL_OLDEST moves again.`,
    )
  }
  if (process.argv.includes("--seal")) {
    const sealed = yield* sealContractRevision(repositoryRoot).pipe(againstMain)
    return yield* Effect.log(
      `Sealed contract revision ${sealed.revision} with ${sealed.rules} pending rule(s), and wrote its baseline.`,
    )
  }
  if (process.argv.includes("--step")) {
    const rerecorded = new Set(
      process.argv.flatMap((argument, index) =>
        process.argv[index - 1] === "--rerecord" ? [argument] : [],
      ),
    )
    const stepped = yield* stepContractRevision(
      repositoryRoot,
      rerecorded,
    ).pipe(againstMain)
    return yield* Effect.log(
      stepped.recorded === "unchanged"
        ? `The contract is unchanged since revision ${stepped.revision}; nothing to record.`
        : stepped.recorded === "folded"
          ? `Recorded the contract change in revision ${stepped.revision}, which no release has sealed yet, with ${stepped.rules} pending rule(s).`
          : `Recorded contract revision ${stepped.revision} with ${stepped.rules} pending rule(s).`,
    )
  }
  const report = yield* checkContractRevision(repositoryRoot).pipe(againstMain)
  if (report.baseline === null)
    yield* Effect.log(
      `No sealed contract baseline yet; contract revision ${report.revision}, the event payloads, the Journal kinds, the fleet fact payloads and the peer wire messages of peer protocol ${report.peerProtocol.current} have nothing to be checked against.`,
    )
  else
    yield* Effect.log(
      `Contract revision ${report.revision}, the event payloads, the Journal kinds, the fleet fact payloads and the peer wire messages of peer protocol ${report.peerProtocol.current} against the sealed baseline of revision ${report.baseline} and, for the peer wire messages and fleet fact payloads, the peer wire baseline recorded at peer protocol ${report.peerProtocol.recorded ?? "none"}: ${report.breaks.length} breaking change(s), ${report.uncovered.length} without a rule or the oldest peer protocol moved past the recorded one.`,
    )
  for (const broken of report.coveredByPeerProtocol)
    yield* Effect.log(
      `Moving the oldest peer protocol past the one its baseline records covers ${described(broken)}`,
    )
  for (const broken of report.breaks)
    if (
      !report.uncovered.includes(broken) &&
      !report.coveredByPeerProtocol.includes(broken)
    )
      yield* Effect.log(`A rule covers ${described(broken)}`)
  for (const broken of report.uncovered)
    yield* Effect.logError(
      broken.message.startsWith("peer:")
        ? `No peer protocol bump covers ${described(broken)}`
        : `No rule covers ${described(broken)}`,
    )
  for (const problem of report.problems) yield* Effect.logError(problem)
  if (report.uncovered.length > 0 || report.problems.length > 0)
    return yield* new ContractRevisionCheckError({
      message:
        "Every breaking contract change needs its rule, pending for the next revision; a Journal kind's or fleet fact's stored shape changes only with a new version, and a Journal kind's new version needs its rule from the previous one in JOURNAL_RULES; a change to a peer wire message, or one an older computer could not read in a fleet fact or inside a signed body of a Journal kind, needs PEER_PROTOCOL_OLDEST moved past the one its baseline records instead of a rule, since the build then no longer speaks that peer protocol, and the commit that moves it records the peer wire baseline again with bun run contract:peer-baseline; every rule must be one the check accepts.",
    })
  return yield* Effect.void
})

BunRuntime.runMain(program.pipe(Effect.provide(BunServices.layer)))
