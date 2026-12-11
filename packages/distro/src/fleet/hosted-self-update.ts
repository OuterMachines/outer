import {
  compareReleaseVersions,
  type OuterRelease,
} from "@outer/gate/contracts/computer-pairing"
import { createHash } from "node:crypto"
import {
  Cause,
  Config,
  Context,
  Duration,
  Effect,
  Exit,
  FileSystem,
  Layer,
  Option,
  Path,
  Ref,
  Scope,
  Stream,
} from "effect"
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/http"
import {
  AnsweredStatus,
  fetchBoundedBytes,
} from "#outer/distribution/downloadable-plugin"
import {
  MARKETPLACE_CATALOG_URL_ENV,
  releaseFeedOf,
} from "#outer/distribution/hosted-marketplace"
import { HostedUpdates } from "#outer/distribution/product-distribution"
import {
  PeerDial,
  type PeerDialPair,
  type PeerProxy,
} from "#outer/fleet/peer-dial"
import {
  type HostedReleaseNote,
  HostedReleaseRefused,
  type HostedUpdateSettings,
  hostedArchiveFor,
  hostedReleaseNoteName,
  hostedReleaseSignatureName,
  hostedTargetOfThisComputer,
  verifyHostedReleaseNote,
} from "#outer/fleet/hosted-release-note"
import {
  gatewayUpdateProbation,
  HOSTED_UPDATE_PROBATION_SECONDS,
} from "#outer/gateway/update-probation"
import { OuterComputerPairingRepository } from "#outer/computers/pairing-repository"
import { currentRuntimeExecutableIdentity } from "#outer/runtime-executable/identity"
import { afterGatewayStarted } from "#outer/runtime/gateway-started"
import * as EffectLogger from "#outer/effect/logger"

type OuterReleaseUpdate = NonNullable<OuterRelease["update"]>

export class HostedSelfUpdate extends Context.Service<
  HostedSelfUpdate,
  {
    readonly request: Effect.Effect<void, HostedReleaseRefused>
    readonly check: Effect.Effect<void, HostedReleaseRefused>
    readonly release: Effect.Effect<OuterRelease["update"] | undefined>
  }
>()("@outer/distro/HostedSelfUpdate") {}

const log = EffectLogger.create({ service: "fleet.hosted-self-update" })

const NOTE_MAXIMUM_BYTES = 262_144
const ARCHIVE_MAXIMUM_BYTES = 1_073_741_824
const CHECK_EVERY = "1 hour"
const CHECK_AGAIN_AFTER_FAILURE = "1 minute"
const PROBATION_TRY_EVERY = "15 seconds"
const PROBATION_ROUTE_ANSWERS_WITHIN = "5 seconds"
const PROBATION_COMPUTER_ANSWERS_WITHIN = "30 seconds"
const PROBATION_TRIES_WITH_NO_PAIRED_COMPUTER = 4
const PROBATION_GIVES_UP_AFTER = Duration.seconds(
  HOSTED_UPDATE_PROBATION_SECONDS - 60,
)
const APPLY_WAIT_POLLS = 600
const FEED_MAXIMUM_BYTES = 1_048_576
const RELEASE_TAG_PREFIX = "outer-v"
const FEED_TAG = /href="[^"]*?releases\/tag\/([^"/?#]+)"/gu

const onChannel = (version: string, channel: string) => {
  if (channel === "beta")
    return version.includes("-") && !/-local\./u.test(version)
  return version.includes(`-${channel}.`)
}

const newestFeedRelease = (input: {
  readonly feed: string
  readonly channel: string
}) => {
  let newest: { readonly tag: string; readonly version: string } | undefined
  for (const match of input.feed.matchAll(FEED_TAG)) {
    let tag: string
    try {
      tag = decodeURIComponent(match[1] ?? "")
    } catch {
      continue
    }
    if (!tag.startsWith(RELEASE_TAG_PREFIX)) continue
    const version = tag.slice(RELEASE_TAG_PREFIX.length)
    if (!onChannel(version, input.channel)) continue
    if (
      newest === undefined ||
      compareReleaseVersions(version, newest.version) > 0
    )
      newest = { tag, version }
  }
  return newest
}

const refused = (message: string, cause?: unknown) =>
  new HostedReleaseRefused({
    message,
    ...(cause === undefined ? {} : { cause }),
  })

type Checked = {
  readonly folder: string
  readonly note: HostedReleaseNote
  readonly noteBytes: Uint8Array
  readonly signatureBytes: Uint8Array
}

type State = {
  readonly update: OuterReleaseUpdate
  readonly checked?: Checked
  readonly busy: boolean
}

const optionalString = (name: string) =>
  Config.String(name).pipe(
    Config.option,
    Effect.map(Option.map((value) => value.trim())),
    Effect.map(Option.filter((value) => value !== "")),
    Effect.orElseSucceed(() => Option.none<string>()),
  )

const releaseServerOf = (settings: HostedUpdateSettings) =>
  Effect.gen(function* () {
    const marketplace = yield* optionalString(MARKETPLACE_CATALOG_URL_ENV)
    const releaseFolder = Option.flatMap(
      Option.filter(marketplace, (address) => URL.canParse(address)),
      (address) => Option.fromUndefinedOr(releaseFeedOf(address).releaseFolder),
    )
    if (Option.isSome(releaseFolder)) return releaseFolder
    return Option.fromNullishOr(settings.releaseServer).pipe(
      Option.filter((address) => URL.canParse(address)),
      Option.map((address) =>
        address.endsWith("/") ? address : `${address}/`,
      ),
    )
  })

const runningVersion = Effect.try(
  () => currentRuntimeExecutableIdentity().releaseVersion,
).pipe(Effect.orElseSucceed((): string | undefined => undefined))

const makeHostedSelfUpdate = Effect.gen(function* () {
  const settings = (yield* HostedUpdates).settings()
  if (settings === null) return Option.none<HostedSelfUpdate["Service"]>()
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const peerDial = yield* PeerDial
  const pairs = yield* OuterComputerPairingRepository
  const scope = yield* Scope.Scope
  const spool = yield* optionalString("OUTER_UPDATE_SPOOL")
  const server = yield* releaseServerOf(settings)
  const version = yield* runningVersion
  const state = yield* Ref.make<State>({
    update: { status: "unavailable" },
    busy: false,
  })
  const http = yield* HttpClient.HttpClient.pipe(
    Effect.provide(FetchHttpClient.layer),
  )
  const runnable =
    Option.isSome(spool) &&
    Option.isSome(server) &&
    version !== undefined &&
    settings.signingKeys.length > 0

  const setUpdate = (update: OuterReleaseUpdate) =>
    Ref.update(state, (current) => ({ ...current, update }))

  const fetchSmall = (url: string) =>
    fetchBoundedBytes(url, NOTE_MAXIMUM_BYTES).pipe(
      Effect.timeout("30 seconds"),
      Effect.provideService(PeerDial, peerDial),
      Effect.mapError((cause) =>
        refused(`The release server at ${url} could not be read.`, cause),
      ),
    )

  const releaseFolder = (base: string) =>
    Effect.gen(function* () {
      const address = new URL("releases.atom", base).href
      const feed = yield* fetchBoundedBytes(address, FEED_MAXIMUM_BYTES).pipe(
        Effect.timeout("30 seconds"),
        Effect.provideService(PeerDial, peerDial),
        Effect.map((bytes) => Option.some(new TextDecoder().decode(bytes))),
        Effect.catch((cause) =>
          cause instanceof AnsweredStatus && cause.status === 404
            ? Effect.succeed(Option.none<string>())
            : Effect.fail(
                refused(
                  `The release feed at ${address} could not be read.`,
                  cause,
                ),
              ),
        ),
      )
      if (Option.isNone(feed)) return base
      if (settings.channel === "latest")
        return new URL("releases/latest/download/", base).href
      const newest = newestFeedRelease({
        feed: feed.value,
        channel: settings.channel,
      })
      if (newest === undefined)
        return yield* refused(
          `The release feed at ${address} lists no release on the ${settings.channel} channel.`,
        )
      return new URL(
        `releases/download/${encodeURIComponent(newest.tag)}/`,
        base,
      ).href
    })

  const check = Effect.gen(function* () {
    if (Option.isNone(server) || version === undefined || !runnable)
      return yield* refused("This computer cannot update itself.")
    const folder = yield* releaseFolder(server.value)
    const noteBytes = yield* fetchSmall(
      new URL(hostedReleaseNoteName(settings.channel), folder).href,
    )
    const signatureBytes = yield* fetchSmall(
      new URL(hostedReleaseSignatureName(settings.channel), folder).href,
    )
    const note = yield* verifyHostedReleaseNote({
      note: noteBytes,
      signature: signatureBytes,
      settings,
    })
    yield* hostedArchiveFor({ note, target: hostedTargetOfThisComputer() })
    const newer = compareReleaseVersions(note.version, version) > 0
    yield* log.info("This computer checked its release server", {
      running: version,
      offered: note.version,
      newer,
    })
    yield* Ref.update(state, (current) =>
      current.busy
        ? current
        : {
            ...current,
            checked: { folder, note, noteBytes, signatureBytes },
            update: newer
              ? ({
                  status: "available",
                  availableVersion: note.version,
                } satisfies OuterReleaseUpdate)
              : ({ status: "up-to-date" } satisfies OuterReleaseUpdate),
          },
    )
    return newer
  })

  const checkLogged = (first: boolean) =>
    check.pipe(
      Effect.as(true),
      Effect.catchCause((cause) =>
        Cause.hasInterruptsOnly(cause)
          ? Effect.failCause(cause)
          : (first
              ? log.info(
                  "This computer's release server could not be checked yet after start; it tries again in a minute",
                  { errorMessage: Cause.pretty(cause) },
                )
              : log.warn(
                  "This computer's release server could not be checked",
                  { errorMessage: Cause.pretty(cause) },
                )
            ).pipe(Effect.as(false)),
      ),
    )

  const download = (input: {
    readonly url: string
    readonly into: string
    readonly bytes: number
    readonly onProgress: (percent: number) => Effect.Effect<void>
  }) =>
    Effect.gen(function* () {
      const proxy = peerDial.proxyTo(input.url)
      const fetchWith = (withProxy: PeerProxy | undefined) => {
        const init: RequestInit & { proxy?: PeerProxy } = {
          credentials: "omit",
          redirect: "follow",
        }
        if (withProxy !== undefined) init.proxy = withProxy
        return Effect.tryPromise({
          try: (signal) => fetch(input.url, { ...init, signal }),
          catch: (cause) =>
            refused(
              `The Gateway could not be downloaded from ${input.url}.`,
              cause,
            ),
        }).pipe(
          Effect.timeoutOrElse({
            duration: "30 seconds",
            orElse: () =>
              Effect.fail(
                refused(
                  `The release server at ${input.url} did not answer in time.`,
                ),
              ),
          }),
        )
      }
      const response =
        proxy === undefined
          ? yield* fetchWith(undefined)
          : yield* fetchWith(proxy).pipe(
              Effect.catch(() => fetchWith(undefined)),
            )
      if (!response.ok || response.body === null)
        return yield* refused(
          `The release server answered HTTP ${response.status} for ${input.url}.`,
        )
      const body = response.body
      const hash = createHash("sha256")
      let received = 0
      let reported = -1
      yield* Stream.fromReadableStream({
        evaluate: () => body,
        onError: (cause) =>
          refused(`The download from ${input.url} was cut off.`, cause),
      }).pipe(
        Stream.mapEffect((chunk) =>
          Effect.gen(function* () {
            received += chunk.byteLength
            if (received > ARCHIVE_MAXIMUM_BYTES || received > input.bytes)
              return yield* refused(
                "The download is larger than its signed release names; nothing was changed.",
              )
            hash.update(chunk)
            const percent = Math.floor((received / input.bytes) * 100)
            if (percent !== reported) {
              reported = percent
              yield* input.onProgress(percent)
            }
            return chunk
          }),
        ),
        Stream.run(fs.sink(input.into)),
        Effect.timeoutOrElse({
          duration: "10 minutes",
          orElse: () =>
            Effect.fail(
              refused(
                `The download from ${input.url} timed out before finishing.`,
              ),
            ),
        }),
        Effect.mapError((cause) =>
          cause instanceof HostedReleaseRefused
            ? cause
            : refused("The downloaded Gateway could not be saved.", cause),
        ),
      )
      return { bytes: received, sha256: hash.digest("hex") }
    })

  const awaitApply = (folder: string, target: string) =>
    Effect.gen(function* () {
      const failed = path.join(folder, "apply.failed")
      const applyRequest = path.join(folder, "apply.request")
      const applyRunning = path.join(folder, "apply.running")
      const maxPolls = 3_700
      for (let poll = 0; poll < maxPolls; poll += 1) {
        yield* Effect.sleep("1 second")
        const recorded = yield* fs
          .readFileString(failed)
          .pipe(Effect.orElseSucceed((): string | null => null))
        if (recorded !== null) {
          const [code, ...reason] = recorded.split("\n")
          yield* fs.remove(failed).pipe(Effect.ignore)
          yield* log.warn(
            "This computer's root step refused to install the update",
            { exitCode: code?.trim() ?? "", reason: reason.join(" ").trim() },
          )
          yield* Ref.update(state, (current) => ({
            ...current,
            busy: false,
            update: {
              status: "failed",
              availableVersion: target,
            } satisfies OuterReleaseUpdate,
          }))
          return
        }
        if (poll >= APPLY_WAIT_POLLS) {
          const stillQueuedOrRunning =
            (yield* fs
              .exists(applyRunning)
              .pipe(Effect.orElseSucceed(() => false))) ||
            (yield* fs
              .exists(applyRequest)
              .pipe(Effect.orElseSucceed(() => false)))
          if (!stillQueuedOrRunning) break
        }
      }
      yield* Ref.update(state, (current) => ({ ...current, busy: false }))
    })

  const install = (checked: Checked, folder: string) =>
    Effect.gen(function* () {
      if (
        yield* fs
          .exists(path.join(folder, "apply.running"))
          .pipe(Effect.orElseSucceed(() => false))
      )
        return yield* refused(
          "An update is already being applied by this computer's root step.",
        )
      const entry = yield* hostedArchiveFor({
        note: checked.note,
        target: hostedTargetOfThisComputer(),
      })
      const target = checked.note.version
      const archive = path.join(folder, "gateway.tar.gz")
      yield* Effect.forEach(
        [
          "apply.request",
          "apply.failed",
          "gateway.tar.gz",
          "gateway.tar.gz.partial",
        ],
        (name) => fs.remove(path.join(folder, name)).pipe(Effect.ignore),
      )
      const fetched = yield* download({
        url: new URL(entry.archive, checked.folder).href,
        into: `${archive}.partial`,
        bytes: entry.bytes,
        onProgress: (percent) =>
          setUpdate({
            status: "downloading",
            availableVersion: target,
            downloadPercent: percent,
          }),
      })
      if (fetched.bytes !== entry.bytes || fetched.sha256 !== entry.sha256) {
        yield* fs.remove(`${archive}.partial`).pipe(Effect.ignore)
        return yield* refused(
          "The downloaded Gateway does not match its signed release; nothing was changed.",
        )
      }
      yield* fs.rename(`${archive}.partial`, archive)
      yield* fs.writeFile(path.join(folder, "release.json"), checked.noteBytes)
      yield* fs.writeFile(
        path.join(folder, "release.json.sig"),
        checked.signatureBytes,
      )
      yield* fs.writeFileString(
        path.join(folder, "apply.request.partial"),
        `${target}\n`,
      )
      yield* fs.rename(
        path.join(folder, "apply.request.partial"),
        path.join(folder, "apply.request"),
      )
      yield* setUpdate({ status: "downloaded", availableVersion: target })
      yield* log.info(
        "This computer's update is downloaded and handed to its root step",
        { version: target },
      )
      return yield* awaitApply(folder, target)
    }).pipe(
      Effect.mapError((cause) =>
        cause instanceof HostedReleaseRefused
          ? cause
          : refused("The update could not be handed to the root step.", cause),
      ),
    )

  const request = Effect.gen(function* () {
    if (!runnable || Option.isNone(spool) || Option.isNone(server))
      return yield* refused(
        "This computer was built without a release server or signing key, so it cannot update itself.",
      )
    if ((yield* Ref.get(state)).busy) return yield* Effect.void
    yield* check
    const checked = (yield* Ref.get(state)).checked
    if (
      checked === undefined ||
      version === undefined ||
      compareReleaseVersions(checked.note.version, version) <= 0
    )
      return yield* refused(
        `This computer runs Outer ${version ?? ""}, the newest its release server offers.`,
      )
    const claimed = yield* Ref.modify(state, (now): [boolean, State] =>
      now.busy ? [false, now] : [true, { ...now, busy: true }],
    )
    if (!claimed) return yield* Effect.void
    return yield* install(checked, spool.value).pipe(
      Effect.catchCause((cause) =>
        Cause.hasInterruptsOnly(cause)
          ? Ref.update(state, (now) => ({ ...now, busy: false })).pipe(
              Effect.andThen(Effect.failCause(cause)),
            )
          : Effect.gen(function* () {
              yield* log.warn("This computer's update did not finish", {
                errorMessage: Cause.pretty(cause),
              })
              yield* Ref.update(state, (now) => ({
                ...now,
                busy: false,
                update: {
                  status: "failed",
                  availableVersion: checked.note.version,
                } satisfies OuterReleaseUpdate,
              }))
            }),
      ),
      Effect.ensuring(Ref.update(state, (now) => ({ ...now, busy: false }))),
      Effect.forkIn(scope),
      Effect.asVoid,
    )
  })

  const keepUpdate = (folder: string, reason: string) =>
    fs
      .writeFileString(path.join(folder, "commit.request"), "\n")
      .pipe(Effect.andThen(log.info(reason)), Effect.uninterruptible)

  const reaches = (pair: PeerDialPair) =>
    peerDial
      .execute(http, pair, HttpClientRequest.get("/gateway/health"), {
        eachRouteWithin: PROBATION_ROUTE_ANSWERS_WITHIN,
      })
      .pipe(
        Effect.map((response) => response.status < 500),
        Effect.timeout(PROBATION_COMPUTER_ANSWERS_WITHIN),
        Effect.orElseSucceed(() => false),
      )

  const activePairs = pairs
    .listActivePairedComputers()
    .pipe(Effect.orElseSucceed(() => []))

  const keepOnceReached = (folder: string) =>
    Effect.gen(function* () {
      for (let attempt = 0; ; attempt += 1) {
        const active = yield* activePairs
        if (
          active.length === 0 &&
          attempt >= PROBATION_TRIES_WITH_NO_PAIRED_COMPUTER
        )
          return yield* keepUpdate(
            folder,
            "The updated Gateway is up and this computer has no paired computer to reach, so it keeps its update",
          )
        for (const pair of active)
          if (peerDial.known(pair) && (yield* reaches(pair)))
            return yield* keepUpdate(
              folder,
              "The updated Gateway reached a paired computer, so this computer keeps its update",
            )
        yield* Effect.sleep(PROBATION_TRY_EVERY)
      }
    })

  const reachedNone = Effect.gen(function* () {
    const active = yield* activePairs
    yield* log.warn(
      "The updated Gateway reached none of this computer's paired computers; its probation puts the previous Gateway back",
      {
        unreached: active
          .map((pair) =>
            peerDial.known(pair)
              ? (peerDial.standing(pair.pairId).unreachableMessage ??
                `${pair.peer.displayName} did not answer.`)
              : `${pair.peer.displayName} has told this computer no address it can reach.`,
          )
          .join(" "),
      },
    )
  })

  const keepAfterProbation = (folder: string) =>
    keepOnceReached(folder).pipe(
      Effect.timeoutOption(PROBATION_GIVES_UP_AFTER),
      Effect.flatMap(
        Option.match({
          onNone: () => reachedNone,
          onSome: () => Effect.void,
        }),
      ),
      Effect.catch((cause) =>
        log.error("This computer could not record that its update is kept", {
          errorMessage: String(cause),
        }),
      ),
    )

  const checkNow = Effect.gen(function* () {
    if (!runnable)
      return yield* refused(
        "This computer was built without a release server or signing key, so it cannot check for updates.",
      )
    const before = yield* Ref.modify(
      state,
      (now): [OuterReleaseUpdate | undefined, State] =>
        now.busy || now.update.status === "checking"
          ? [undefined, now]
          : [now.update, { ...now, update: { status: "checking" } }],
    )
    if (before === undefined) return yield* Effect.void
    return yield* checkLogged(false).pipe(
      Effect.onExit((exit) =>
        Exit.isSuccess(exit) && exit.value
          ? Effect.void
          : Ref.update(state, (now) =>
              now.update.status === "checking"
                ? { ...now, update: before }
                : now,
            ),
      ),
      Effect.forkIn(scope),
      Effect.asVoid,
    )
  })

  const checkForever = Effect.gen(function* () {
    let first = true
    for (;;) {
      const worked = yield* checkLogged(first)
      first = false
      yield* Effect.sleep(worked ? CHECK_EVERY : CHECK_AGAIN_AFTER_FAILURE)
    }
  })

  if (runnable && Option.isSome(spool)) {
    const folder = spool.value
    yield* Ref.set(state, { update: { status: "checking" }, busy: false })
    yield* checkForever.pipe(afterGatewayStarted, Effect.forkIn(scope))
    if (yield* gatewayUpdateProbation)
      yield* keepAfterProbation(folder).pipe(
        afterGatewayStarted,
        Effect.forkIn(scope),
      )
  } else
    yield* log.info("This hosted computer cannot update itself", {
      hasSpool: Option.isSome(spool),
      hasReleaseServer: Option.isSome(server),
      hasSigningKey: settings.signingKeys.length > 0,
    })

  return Option.some(
    HostedSelfUpdate.of({
      request,
      check: checkNow,
      release: Ref.get(state).pipe(Effect.map((current) => current.update)),
    }),
  )
})

export const hostedSelfUpdateLayer = Layer.effectContext(
  makeHostedSelfUpdate.pipe(
    Effect.map(
      Option.match({
        onNone: () => Context.empty(),
        onSome: (service) => Context.make(HostedSelfUpdate, service),
      }),
    ),
  ),
)
