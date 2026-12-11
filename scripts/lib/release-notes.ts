import { Effect, FileSystem, Path, Schema } from "effect"
import { capture, succeeded } from "#outer-local-release-build"
import {
  compareReleases,
  parseReleaseTag,
  releaseTag,
} from "#outer-release-channels"
import { releaseSourceLine } from "#outer-release-publication"

export const RELEASE_NOTES_FILE = "release-notes.md"
export const SEAL_COMMIT_PREFIX =
  "Seal the store, contract and model prices for"
const RELEASE_NOTES_MAXIMUM_CHARACTERS = 40_000
const SHIPPED_PATHS = [
  "packages",
  "products/desktop",
  "products/web",
  "products/outer",
  "capabilities/plugins",
  ":(exclude)packages/environment-driver",
  ":(exclude)packages/flauxde",
  ":(exclude)packages/scripted-tailnet-server",
  ":(exclude)packages/storybook",
  ":(exclude)capabilities/plugins/fake-email",
  ":(exclude,glob)**/scenarios/**",
]
const COMMIT_SEPARATOR = "\u001e"
const SOURCE_COMMIT = /Source commit: ([0-9a-f]{40})(?![0-9a-f])/gu
const SOURCE_COMMIT_LINE = /^Source commit: [0-9a-f]{40}$/gmu
const ATOM_ENTRY = /<entry>[\s\S]*?<\/entry>/gu
const ATOM_TAG = /releases\/tag\/([^"/]+)"/u
const SENTENCE_END = /[.!?](?=\s)/u
const CODE_SPAN = /(`[^`\n]+`)/u
const MENTION = /((?<![\w`])@[\w-]+(?:\/[\w.-]+)?|(?<!\w)#\d+)/u
const MARKDOWN_PUNCTUATION = /[\\`*_~<>[\]&]/gu

export type ReleasePlace =
  | {
      readonly kind: "repository"
      readonly fullName: string
      readonly releasePage: (tag: string) => string
    }
  | { readonly kind: "folder"; readonly folder: string }

type PublishedRelease = {
  readonly tag: string
  readonly sourceCommit: string | undefined
  readonly notes: string
}

export type PreparedReleaseNotes = {
  readonly text: string | undefined
  readonly last: string | undefined
  readonly repeats: boolean
  readonly problem: string | undefined
}

type ReleaseNotesDraft = {
  readonly text: string
  readonly previous: string | undefined
  readonly changes: number
}

const PublishedLineSchema = Schema.fromJsonString(
  Schema.Struct({ tag: Schema.String, body: Schema.String }),
)

const recordedSource = (text: string) =>
  [...text.matchAll(SOURCE_COMMIT)].at(-1)?.[1]

const publishedNotes = (body: string) =>
  body.replace(/\r\n/gu, "\n").replace(SOURCE_COMMIT_LINE, "").trim()

const repositoryReleases = (repoRoot: string, repository: string) =>
  Effect.gen(function* () {
    const listed = yield* capture(
      "gh",
      [
        "api",
        `repos/${repository}/releases`,
        "--paginate",
        "--jq",
        '.[] | select(.draft == false) | {tag: .tag_name, body: (.body // "")}',
      ],
      { cwd: repoRoot, purpose: "release_publisher" },
    )
    if (!succeeded(listed))
      return yield* Effect.fail(
        new Error(
          `The releases of ${repository} could not be listed: ${listed.stderr.trim()}`,
        ),
      )
    return yield* Effect.forEach(
      listed.stdout.split("\n").filter((line) => line.trim() !== ""),
      (line) =>
        Schema.decodeUnknownEffect(PublishedLineSchema)(line).pipe(
          Effect.map(
            (release): PublishedRelease => ({
              tag: release.tag,
              sourceCommit: recordedSource(release.body),
              notes: publishedNotes(release.body),
            }),
          ),
        ),
    )
  })

const folderReleases = (folder: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const atom = path.join(folder, "releases.atom")
    if (!(yield* fs.exists(atom))) return []
    const entries = [...(yield* fs.readFileString(atom)).matchAll(ATOM_ENTRY)]
    return yield* Effect.forEach(
      entries.flatMap(([entry]) => {
        const tag = ATOM_TAG.exec(entry)?.[1]
        return tag === undefined ? [] : [{ tag, entry }]
      }),
      ({ tag, entry }) =>
        Effect.gen(function* () {
          const page = path.join(folder, "releases", "tag", `${tag}.md`)
          return {
            tag,
            sourceCommit: recordedSource(entry),
            notes: (yield* fs.exists(page))
              ? publishedNotes(yield* fs.readFileString(page))
              : "",
          } satisfies PublishedRelease
        }),
    )
  })

const publishedReleases = (repoRoot: string, place: ReleasePlace) =>
  place.kind === "repository"
    ? repositoryReleases(repoRoot, place.fullName)
    : folderReleases(place.folder)

const ordered = (tags: ReadonlyArray<string>) =>
  tags
    .flatMap((tag) => {
      const parsed = parseReleaseTag(tag)
      return parsed === undefined ? [] : [{ ...parsed, tag }]
    })
    .sort(compareReleases)

export const stablePromotion = (repoRoot: string, place: ReleasePlace) =>
  Effect.gen(function* () {
    const published = yield* publishedReleases(repoRoot, place)
    const releases = ordered(published.map((release) => release.tag))
    const beta = releases.filter((release) => release.beta !== undefined).at(-1)
    if (beta === undefined)
      return yield* Effect.fail(
        new Error("There is no public beta to promote; publish a beta first."),
      )
    const newestStable = releases
      .filter((release) => release.beta === undefined)
      .at(-1)
    if (
      releases.some(
        (release) => release.beta === undefined && release.base === beta.base,
      )
    )
      return yield* Effect.fail(
        new Error(
          `${releaseTag(beta.base)} is already released; ${beta.tag} has nothing left to promote.`,
        ),
      )
    if (newestStable !== undefined && compareReleases(beta, newestStable) < 0)
      return yield* Effect.fail(
        new Error(
          `${beta.tag} is older than published stable release ${newestStable.tag}; publish a newer beta before promoting.`,
        ),
      )
    const sourceCommit = published.find(
      (release) => release.tag === beta.tag,
    )?.sourceCommit
    if (sourceCommit === undefined)
      return yield* Effect.fail(
        new Error(`${beta.tag} does not record its source commit.`),
      )
    return { tag: releaseTag(beta.base), beta: beta.tag, sourceCommit }
  })

const earlierReleases = (
  published: ReadonlyArray<PublishedRelease>,
  tag: string,
) => {
  const releases = ordered([
    ...published.map((release) => release.tag).filter((name) => name !== tag),
    tag,
  ])
  return releases.slice(
    0,
    releases.findIndex((release) => release.tag === tag),
  )
}

const firstSentence = (message: string) => {
  const paragraph = (message.trim().split(/\n\s*\n/u)[0] ?? "")
    .replace(/\s+/gu, " ")
    .trim()
  const end = SENTENCE_END.exec(paragraph)
  return end === null ? paragraph : paragraph.slice(0, end.index + 1)
}

const markdownText = (text: string) =>
  text
    .split(CODE_SPAN)
    .map((part, index) =>
      index % 2 === 1
        ? part
        : part
            .split(MENTION)
            .map((piece, pieceIndex) =>
              pieceIndex % 2 === 1
                ? `\`${piece}\``
                : piece.replace(MARKDOWN_PUNCTUATION, (mark) => `\\${mark}`),
            )
            .join(""),
    )
    .join("")

const commitPresent = (repoRoot: string, commit: string) =>
  capture("git", ["cat-file", "-e", `${commit}^{commit}`], {
    cwd: repoRoot,
    purpose: "release_publisher",
  }).pipe(Effect.map(succeeded))

const changesBetween = (
  repoRoot: string,
  previous: { readonly tag: string; readonly sourceCommit: string },
  sourceCommit: string,
) =>
  Effect.gen(function* () {
    if (!(yield* commitPresent(repoRoot, previous.sourceCommit)))
      yield* capture(
        "git",
        ["fetch", "--quiet", "origin", previous.sourceCommit],
        {
          cwd: repoRoot,
          purpose: "release_publisher",
        },
      )
    if (!(yield* commitPresent(repoRoot, previous.sourceCommit)))
      return yield* Effect.fail(
        new Error(
          `${previous.tag} was built from ${previous.sourceCommit}, which is neither in this checkout nor on origin, so the changes since it cannot be listed.`,
        ),
      )
    const log = yield* capture(
      "git",
      [
        "log",
        "--no-merges",
        "--full-history",
        "--reverse",
        `--format=%B${COMMIT_SEPARATOR}`,
        `${previous.sourceCommit}..${sourceCommit}`,
        "--",
        ...SHIPPED_PATHS,
      ],
      { cwd: repoRoot, purpose: "release_publisher" },
    )
    if (!succeeded(log))
      return yield* Effect.fail(
        new Error(
          `The changes since ${previous.tag} could not be read: ${log.stderr.trim()}`,
        ),
      )
    return [
      ...new Set(
        log.stdout
          .split(COMMIT_SEPARATOR)
          .map((message) => message.trim())
          .filter(
            (message) =>
              message !== "" && !message.startsWith(SEAL_COMMIT_PREFIX),
          )
          .map(firstSentence),
      ),
    ]
  })

export const releaseNotesDraft = (input: {
  readonly repoRoot: string
  readonly place: ReleasePlace
  readonly tag: string
  readonly sourceCommit: string
  readonly promotes: string | undefined
}) =>
  Effect.gen(function* () {
    const current = parseReleaseTag(input.tag)
    if (current === undefined)
      return yield* Effect.fail(
        new Error(`${input.tag} is not an Outer release tag.`),
      )
    const stable = current.beta === undefined
    const named = (tag: string) => {
      const text = `Outer ${parseReleaseTag(tag)?.version ?? tag}`
      return input.place.kind === "repository"
        ? `[${text}](${input.place.releasePage(tag)})`
        : text
    }
    const published = yield* publishedReleases(input.repoRoot, input.place)
    const earlier = earlierReleases(published, input.tag)
    const previousIndex = earlier.findLastIndex(
      (release) => !stable || release.beta === undefined,
    )
    const previous = earlier[previousIndex]
    const betas = stable
      ? earlier
          .slice(previousIndex + 1)
          .filter((release) => release.beta !== undefined)
      : []
    const lead = [
      ...(input.promotes === undefined
        ? []
        : [
            `Outer ${current.version} is the build of ${named(input.promotes)}.`,
          ]),
      ...(betas.length === 0
        ? []
        : [
            `It gathers ${betas.map((release) => named(release.tag)).join(", ")}.`,
          ]),
    ]
    if (previous === undefined)
      return {
        text: [
          stable
            ? "The first stable release of Outer."
            : "The first public release of Outer.",
          ...lead,
        ].join("\n\n"),
        previous: undefined,
        changes: 0,
      } satisfies ReleaseNotesDraft
    const sourceCommit = published.find(
      (release) => release.tag === previous.tag,
    )?.sourceCommit
    if (sourceCommit === undefined)
      return yield* Effect.fail(
        new Error(
          `${previous.tag} does not record its source commit, so the changes since it cannot be listed.`,
        ),
      )
    const changes = yield* changesBetween(
      input.repoRoot,
      { tag: previous.tag, sourceCommit },
      input.sourceCommit,
    )
    return {
      text: [
        ...lead,
        changes.length === 0
          ? `Nothing Outer ships changed since ${named(previous.tag)}.`
          : `Changes since ${named(previous.tag)}:\n\n${changes.map((change) => `- ${markdownText(change)}`).join("\n")}`,
      ].join("\n\n"),
      previous: previous.tag,
      changes: changes.length,
    } satisfies ReleaseNotesDraft
  })

export const describeReleaseNotesDraft = (draft: ReleaseNotesDraft) =>
  draft.previous === undefined
    ? "the first release, so no changes are listed"
    : `${draft.changes} change${draft.changes === 1 ? "" : "s"} since ${draft.previous}`

export const releaseBody = (notes: string, sourceCommit: string) =>
  `${notes.trim()}\n\n${releaseSourceLine(sourceCommit)}`

export const preparedReleaseNotes = (input: {
  readonly repoRoot: string
  readonly place: ReleasePlace
  readonly tag: string | undefined
}) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const file = path.join(input.repoRoot, RELEASE_NOTES_FILE)
    const text = (yield* fs.exists(file))
      ? (yield* fs.readFileString(file)).trim()
      : undefined
    const published =
      input.tag === undefined
        ? []
        : yield* publishedReleases(input.repoRoot, input.place)
    const last =
      input.tag === undefined
        ? undefined
        : earlierReleases(published, input.tag).at(-1)?.tag
    const lastNotes = published.find((release) => release.tag === last)?.notes
    return {
      text,
      last,
      repeats: text !== undefined && text !== "" && text === lastNotes,
      problem:
        text === undefined
          ? `${RELEASE_NOTES_FILE} is missing`
          : text === ""
            ? `${RELEASE_NOTES_FILE} is empty`
            : text.length > RELEASE_NOTES_MAXIMUM_CHARACTERS
              ? `${RELEASE_NOTES_FILE} holds ${text.length.toLocaleString("en-US")} characters, more than the ${RELEASE_NOTES_MAXIMUM_CHARACTERS.toLocaleString("en-US")} a release page may carry so that GitHub's release feed, which holds the ten newest pages, stays under the 1 MiB hosted computers read when they update`
              : undefined,
    } satisfies PreparedReleaseNotes
  })
