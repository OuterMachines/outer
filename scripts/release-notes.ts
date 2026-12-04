import { BunRuntime } from "@effect/platform-bun"
import { Effect, Path, Schema } from "effect"
import { getProductVersion } from "#outer-product-version"
import {
  readReleaseRepository,
  releaseRepositoryAddress,
} from "#outer-release-repository"
import { capture, succeeded } from "#outer-local-release-build"
import {
  describeReleaseNotesDraft,
  preparedReleaseNotes,
  RELEASE_NOTES_FILE,
  releaseNotesDraft,
  stablePromotion,
  type ReleasePlace,
} from "#outer-release-notes"
import * as BunServices from "@outer/utils/bun-services"

const USAGE =
  "Usage: bun run release:notes [-- beta|stable] [--ref <revision>] [--to <folder>]"

const NextBetaSchema = Schema.fromJsonString(
  Schema.Struct({ tag: Schema.String }),
)

const valueAfter = (args: ReadonlyArray<string>, option: string) => {
  const index = args.indexOf(option)
  return index === -1 ? undefined : args[index + 1]
}

const nextBeta = (input: {
  readonly repoRoot: string
  readonly where: ReadonlyArray<string>
  readonly ref: string
}) =>
  Effect.gen(function* () {
    const resolved = yield* capture(
      "bun",
      [
        "--conditions=development",
        "scripts/resolve-release.mjs",
        "--channel",
        "beta",
        ...input.where,
        "--fallback-base",
        getProductVersion().replace(/-.*$/u, ""),
      ],
      { cwd: input.repoRoot, purpose: "release_publisher" },
    )
    if (!succeeded(resolved))
      return yield* Effect.fail(new Error(resolved.stderr.trim()))
    const head = yield* capture(
      "git",
      ["rev-parse", "--verify", "--end-of-options", `${input.ref}^{commit}`],
      { cwd: input.repoRoot, purpose: "release_publisher" },
    )
    if (!succeeded(head))
      return yield* Effect.fail(new Error(`${input.ref} names no commit.`))
    const { tag } = yield* Schema.decodeUnknownEffect(NextBetaSchema)(
      resolved.stdout.trim(),
    )
    return { tag, beta: undefined, sourceCommit: head.stdout.trim() }
  })

const parseArguments = (args: ReadonlyArray<string>) => {
  const channel =
    args[0] === undefined || args[0].startsWith("--") ? "beta" : args[0]
  const ref = valueAfter(args, "--ref")
  const to = valueAfter(args, "--to")
  const values = new Set([ref, to])
  const refused =
    (channel !== "beta" && channel !== "stable") ||
    [ref, to].some((value) => value?.startsWith("--") === true) ||
    (channel === "stable" && ref !== undefined) ||
    args.some(
      (argument, index) =>
        !(index === 0 && argument === channel) &&
        argument !== "--ref" &&
        argument !== "--to" &&
        !values.has(argument),
    )
  return refused
    ? Effect.fail(new Error(USAGE))
    : Effect.succeed({ stable: channel === "stable", ref, to })
}

const program = Effect.gen(function* () {
  const path = yield* Path.Path
  const repoRoot = path.resolve(import.meta.dirname, "..")
  const { stable, ref, to } = yield* parseArguments(
    process.argv.slice(2).filter((argument) => argument !== "--"),
  )
  const repository = readReleaseRepository(repoRoot)
  const folder = to === undefined ? undefined : path.resolve(to)
  const place: ReleasePlace =
    folder === undefined
      ? {
          kind: "repository",
          fullName: repository.fullName,
          releasePage: (tag) =>
            `${releaseRepositoryAddress(repository)}/releases/tag/${tag}`,
        }
      : { kind: "folder", folder }
  const target = stable
    ? yield* stablePromotion(repoRoot, place)
    : yield* nextBeta({
        repoRoot,
        where:
          folder === undefined
            ? ["--repository", repository.fullName]
            : ["--folder", folder],
        ref: ref ?? "HEAD",
      })
  const draft = yield* releaseNotesDraft({
    repoRoot,
    place,
    tag: target.tag,
    sourceCommit: target.sourceCommit,
    promotes: target.beta,
  })
  const prepared = yield* preparedReleaseNotes({
    repoRoot,
    place,
    tag: target.tag,
  })
  console.log(draft.text)
  console.error(
    [
      "",
      `${target.tag}${target.beta === undefined ? ` from ${ref ?? "HEAD"}` : `, promoting ${target.beta}`}: ${describeReleaseNotesDraft(draft)}.`,
      prepared.problem !== undefined
        ? `${prepared.problem}: summarise these changes there before release:publish.`
        : prepared.repeats
          ? `${RELEASE_NOTES_FILE} is still ${prepared.last}'s notes: summarise these changes there before release:publish.`
          : `${RELEASE_NOTES_FILE} holds new notes for ${target.tag}.`,
    ].join("\n"),
  )
})

BunRuntime.runMain(program.pipe(Effect.provide(BunServices.layer)))
