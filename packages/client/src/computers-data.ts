import { channelDetailOf } from "#internal/computer-continuity"
import type { ResourceObserverPublisher } from "@outer/constellation"
import {
  ComputerLeadOrderResultSchema,
  ComputerLeadTakeOverResultSchema,
  ComputerOfflineResultSchema,
} from "@outer/gate/contracts/computer-lead"
import {
  type AppConnection,
  AppUserConnectionRevokedResultSchema,
  AppUserConnectionsListResultSchema,
} from "@outer/gate/contracts/apps"
import {
  type GatewayAuthTokenInfo,
  GatewayAccessTokenRevokeResultSchema,
  GatewayAccessTokensResultSchema,
  GatewayUserResponseDataSchema,
} from "@outer/gate/contracts/users-auth"
import {
  compareReleaseVersions,
  ComputerContinuitySchema,
  ComputerRemoveResultSchema,
  ComputerResyncResultSchema,
  ComputerPairingOverviewSchema,
  ComputerUpdateOuterResultSchema,
  type ComputerPeer,
  type OuterRelease,
  type PairedComputer,
} from "@outer/gate/contracts/computer-pairing"
import {
  type NetworkOptionsView,
  NetworkOptionsViewSchema,
} from "@outer/gate/contracts/network-option"
import {
  OUTER_NAMES_PATH,
  OuterNamesOnThisComputerSchema,
} from "@outer/gate/contracts/private-network"
import {
  DevicePairingCreatedSchema,
  DevicePairingStateSchema,
} from "@outer/gate/contracts/device-pairing"
import {
  RECORDS_CHANGED_DEVICE_PAIRINGS_SUBJECT,
  RUNTIME_EVENT_COMPUTER_SETUP_CHANGED,
  RUNTIME_EVENT_NETWORK_OPTIONS_CHANGED,
} from "@outer/gate/contracts/runtime-rpc"
import {
  Effect,
  Fiber,
  Layer,
  Option,
  Queue,
  Schema,
  Semaphore,
  type Types,
} from "effect"
import type { ComputerSetupLiveSource } from "#computer-setup-data"
import {
  computerSyncCatchingUpSentence,
  computerSyncFaultSentence,
} from "#computer-sync-fault"
import { computerOuterApartSentence } from "#internal/computer-outer-apart"
import {
  personComputersChanged,
  personRecordsChanged,
  watchLiveChanges,
} from "#internal/records-changed"
import type {
  ClientGatewayFetch,
  ClientGatewayRequest,
} from "#internal/gateway-request"
import {
  DevicePairingKindSchema,
  DevicePairingProgressSchema,
  DevicePairingSchema,
  type DevicePairingUpdate,
  type DeviceAddress,
  type ComputerOuterApart,
  type ComputerOuterUpdate,
  type ComputerKind,
  type ClientRecord,
  type ComputerRecord,
  ComputersPairingCommandSchema,
  type ComputersOuterNames,
  type ComputersRecord,
  type ComputersRecordEncoded,
  ComputersRecordSchema,
} from "#internal/computers-contract"
import {
  OuterClientComputers,
  OuterClientComputersUnavailable,
  computersUnavailable,
} from "#internal/computers"

export { computersUnavailable } from "#internal/computers"

export const ComputersCommandSchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("continuity"),
    taskId: Schema.optional(Schema.NonEmptyString),
  }),
  Schema.Struct({
    kind: Schema.Literal("read"),
    overviewOnly: Schema.optionalKey(Schema.Boolean),
  }),
  Schema.Struct({
    kind: Schema.Literal("pair"),
    command: ComputersPairingCommandSchema,
  }),
  Schema.Struct({
    kind: Schema.Literal("make-pairing"),
    pairingKind: DevicePairingKindSchema,
    interactionRequestId: Schema.optional(
      Schema.String.check(Schema.isMinLength(1)),
    ),
  }),
  Schema.Struct({
    kind: Schema.Literal("pairing-progress"),
    pairingId: Schema.String.check(Schema.isMinLength(1)),
    computerId: Schema.optional(Schema.String.check(Schema.isMinLength(1))),
  }),
])
export type ComputersCommand = typeof ComputersCommandSchema.Type

export const ComputersResultSchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("continuity"),
    value: ComputerContinuitySchema,
  }),
  Schema.Struct({
    kind: Schema.Literal("success"),
    record: ComputersRecordSchema,
  }),
  Schema.Struct({
    kind: Schema.Literal("pairing"),
    pairing: DevicePairingSchema,
  }),
  Schema.Struct({
    kind: Schema.Literal("progress"),
    progress: DevicePairingProgressSchema,
  }),
  Schema.Struct({
    kind: Schema.Literal("failed"),
    failure: OuterClientComputersUnavailable,
  }),
])
export type ComputersResult = typeof ComputersResultSchema.Type

const CHANGES_SETTLE = "100 millis"
const CHECKING_READ_EVERY = "2 seconds"
const CHECKING_READS_AT_MOST = 30
const UPDATING_READS_AT_MOST = 300

export const outerChecking = (record: ComputersRecord) =>
  record.computers.some((computer) => computer.update?.status === "checking")

const outerUpdating = (record: ComputersRecord) =>
  record.computers.some(
    (computer) =>
      computer.update?.status === "running" ||
      computer.readiness === "updating" ||
      computer.readiness === "starting" ||
      computer.outerApart?.state === "updating" ||
      computer.outerApart?.state === "this_updating",
  )

const outerFollowing = (record: ComputersRecord) =>
  outerChecking(record) || outerUpdating(record)

const COMPUTERS_EVENTS: ReadonlySet<string> = new Set([
  RUNTIME_EVENT_COMPUTER_SETUP_CHANGED,
  RUNTIME_EVENT_NETWORK_OPTIONS_CHANGED,
  "fleet.computer_added",
  "fleet.computer_removed",
])

const computersMayHaveChanged = (event: {
  readonly type: string
  readonly properties?: unknown
}) => COMPUTERS_EVENTS.has(event.type) || personComputersChanged(event)

export const makeComputersLayer = (
  invoke: (command: ComputersCommand) => Promise<ComputersResult>,
  live: ComputerSetupLiveSource,
) =>
  Layer.effect(
    OuterClientComputers,
    Effect.gen(function* () {
      const watchers = new Set<Queue.Queue<void>>()
      const continuity = new Set<Queue.Queue<void>>()
      const wakeContinuity = () => {
        for (const watcher of continuity) Queue.offerUnsafe(watcher, undefined)
      }
      const changed = () => {
        for (const watcher of watchers) Queue.offerUnsafe(watcher, undefined)
        wakeContinuity()
      }
      const releaseEvents = live.subscribe((event) => {
        if (computersMayHaveChanged(event)) changed()
      })
      const releaseResumed = live.subscribeResumed(changed)
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => {
          releaseEvents()
          releaseResumed()
        }),
      )
      const semaphore = yield* Semaphore.make(1)
      const subscribers = new Map<
        ResourceObserverPublisher<ComputersRecordEncoded>,
        boolean
      >()
      const request = (command: ComputersCommand) =>
        Effect.tryPromise(() => invoke(command)).pipe(
          Effect.timeout("3 minutes"),
          Effect.flatMap(Schema.decodeUnknownEffect(ComputersResultSchema)),
          Effect.mapError(() => computersUnavailable("computers-unavailable")),
          Effect.flatMap((result) =>
            result.kind === "failed"
              ? Effect.fail(result.failure)
              : Effect.succeed(result),
          ),
        )
      const recordOf = (result: ComputersResult) =>
        result.kind === "success"
          ? Effect.succeed(result.record)
          : Effect.fail(computersUnavailable("computers-unavailable"))
      const publishLive = (
        record: ComputersRecordEncoded,
        overviewOnly: boolean,
      ) =>
        Effect.forEach(
          subscribers,
          ([subscriber, overview]) =>
            overviewOnly && !overview ? Effect.void : subscriber.live(record),
          {
            discard: true,
          },
        )
      let following = false
      const change = (
        command: ComputersCommand,
      ): Effect.Effect<ComputersRecord, OuterClientComputersUnavailable> =>
        semaphore
          .withPermit(
            request(command).pipe(
              Effect.flatMap(recordOf),
              Effect.tap((record) =>
                publishLive(
                  record,
                  command.kind === "read" && command.overviewOnly === true,
                ),
              ),
            ),
          )
          .pipe(Effect.tap(followWhileChecking))
      const changeToTheEnd = (command: ComputersCommand) =>
        change(command).pipe(
          Effect.forkDetach({ startImmediately: true }),
          Effect.flatMap(Fiber.join),
        )
      const followReads = (maxReads: number): Effect.Effect<void> =>
        Effect.suspend(() => {
          if (following) return Effect.void
          following = true
          return Effect.gen(function* () {
            for (let read = 0; read < maxReads; read += 1) {
              yield* Effect.sleep(CHECKING_READ_EVERY)
              const record = yield* change({ kind: "read" })
              if (!outerFollowing(record)) return
            }
          }).pipe(
            Effect.ignore,
            Effect.ensuring(
              Effect.sync(() => {
                following = false
              }),
            ),
            Effect.forkDetach,
            Effect.asVoid,
          )
        })
      const followWhileChecking = (record: ComputersRecord) =>
        outerUpdating(record)
          ? followReads(UPDATING_READS_AT_MOST)
          : outerChecking(record)
            ? followReads(CHECKING_READS_AT_MOST)
            : Effect.void
      return {
        observeContinuity: ({ taskId, publish }) =>
          Effect.gen(function* () {
            const wake = yield* Effect.acquireRelease(
              Queue.dropping<void>(1).pipe(
                Effect.tap((queue) => Effect.sync(() => continuity.add(queue))),
              ),
              (queue) => Effect.sync(() => continuity.delete(queue)),
            )
            const read = request({ kind: "continuity", taskId }).pipe(
              Effect.map((result) =>
                result.kind === "continuity" ? result.value : null,
              ),
              Effect.orElseSucceed(() => null),
            )
            let current = yield* read
            yield* publish.initial(current)
            yield* publish.drain
            for (;;) {
              const active =
                current !== null &&
                ((current.connection.state !== "leading" &&
                  current.connection.state !== "following") ||
                  (current.connection.channels?.length ?? 0) > 0 ||
                  current.offline.some((grant) => grant.state === "pending") ||
                  (current.task?.waiting ?? 0) > 0 ||
                  current.task?.cancellationPending === true)
              yield* Queue.take(wake).pipe(
                Effect.timeoutOption(
                  current === null
                    ? "1 minute"
                    : active
                      ? "3 seconds"
                      : "10 seconds",
                ),
              )
              const next = yield* read
              if (JSON.stringify(next) === JSON.stringify(current)) continue
              current = next
              yield* publish.live(next)
            }
          }),
        observe: ({ publish, overviewOnly }) =>
          Effect.gen(function* () {
            const read = { kind: "read" as const, overviewOnly }
            const changes = yield* Effect.acquireRelease(
              Queue.dropping<void>(1).pipe(
                Effect.tap((watcher) =>
                  Effect.sync(() => {
                    watchers.add(watcher)
                  }),
                ),
              ),
              (watcher) =>
                Effect.sync(() => {
                  watchers.delete(watcher)
                }),
            )
            yield* semaphore.withPermit(
              Effect.gen(function* () {
                const record = yield* request(read).pipe(
                  Effect.flatMap(recordOf),
                )
                yield* publish.initial(record)
                yield* followWhileChecking(record)
                yield* publish.drain
                subscribers.set(publish, overviewOnly)
                yield* Effect.addFinalizer(() =>
                  Effect.sync(() => {
                    subscribers.delete(publish)
                  }),
                )
              }),
            )
            yield* Queue.take(changes).pipe(
              Effect.andThen(Effect.sleep(CHANGES_SETTLE)),
              Effect.andThen(Queue.clear(changes)),
              Effect.andThen(change(read).pipe(Effect.ignore)),
              Effect.forever,
            )
          }),
        updateComputer: () =>
          Effect.fail(computersUnavailable("computers-unavailable")),
        updateScheduling: () =>
          Effect.fail(computersUnavailable("computers-unavailable")),
        pair: (command) =>
          changeToTheEnd({ kind: "pair", command }).pipe(
            Effect.tap(() =>
              command._tag === "offline" ||
              command._tag === "lead-order" ||
              command._tag === "lead-take-over"
                ? Effect.sync(wakeContinuity)
                : Effect.void,
            ),
            Effect.ensuring(
              command._tag === "check-outer-all"
                ? followReads(CHECKING_READS_AT_MOST)
                : command._tag === "update-outer" ||
                    command._tag === "update-outer-all"
                  ? followReads(UPDATING_READS_AT_MOST)
                  : Effect.void,
            ),
            Effect.asVoid,
          ),
        makePairing: (pairingKind, card) =>
          request({
            kind: "make-pairing",
            pairingKind,
            ...(card === undefined
              ? {}
              : { interactionRequestId: card.interactionRequestId }),
          }).pipe(
            Effect.flatMap((result) =>
              result.kind === "pairing"
                ? Effect.succeed(result.pairing)
                : Effect.fail(computersUnavailable("computers-unavailable")),
            ),
          ),
        pairingProgress: (pairingId, computerId) =>
          request({
            kind: "pairing-progress",
            pairingId,
            ...(computerId === undefined ? {} : { computerId }),
          }).pipe(
            Effect.flatMap((result) =>
              result.kind === "progress"
                ? Effect.succeed(result.progress)
                : Effect.fail(computersUnavailable("computers-unavailable")),
            ),
          ),
        pairingChanges: watchLiveChanges(live, (event) =>
          personRecordsChanged(event, RECORDS_CHANGED_DEVICE_PAIRINGS_SUBJECT),
        ),
      }
    }),
  )

const computerPairPath = "/gateway/v1/computers/pair"
const computerLeadPath = "/gateway/v1/computers/lead"
const computerLeadTakeOverPath = "/gateway/v1/computers/lead/take-over"
const appConnectionsPath = "/gateway/v1/internal/users/me/apps"
const currentUserPath = "/gateway/v1/internal/users/me"
const accessTokensPath = (userId: string) =>
  `/gateway/v1/internal/users/${encodeURIComponent(userId)}/auth/tokens`
const devicePairingsPath = "/gateway/v1/internal/users/me/device-pairings"
const networkOptionsPath = (computerId: string) =>
  `/gateway/v1/internal/users/me/network-options/${encodeURIComponent(computerId)}`
const loopbackHosts = new Set(["127.0.0.1", "localhost", "[::1]", "::1"])

const RefusalSchema = Schema.Union([
  Schema.Struct({ message: Schema.String }),
  Schema.Struct({ data: Schema.Struct({ message: Schema.String }) }),
  Schema.Struct({ error: Schema.Struct({ message: Schema.String }) }),
])

const refusalMessage = (body: unknown) =>
  Option.match(Schema.decodeUnknownOption(RefusalSchema)(body), {
    onNone: () => undefined,
    onSome: (refusal) =>
      "message" in refusal
        ? refusal.message
        : "data" in refusal
          ? refusal.data.message
          : refusal.error.message,
  })

type NewerOuter = {
  readonly version: string
  readonly where: string
  readonly offered: boolean
}

const OFFERED_STATUSES: ReadonlySet<string> = new Set([
  "available",
  "downloading",
  "downloaded",
])

const STALE_STATUSES: ReadonlySet<string | undefined> = new Set([
  "up-to-date",
  "idle",
])

const newestOuterOf = (
  computers: ReadonlyArray<{
    readonly where: string
    readonly release: OuterRelease | undefined
  }>,
): NewerOuter | undefined => {
  let newest: NewerOuter | undefined
  const consider = (candidate: NewerOuter) => {
    if (
      newest === undefined ||
      compareReleaseVersions(candidate.version, newest.version) > 0 ||
      (compareReleaseVersions(candidate.version, newest.version) === 0 &&
        newest.offered &&
        !candidate.offered)
    )
      newest = candidate
  }
  for (const { where, release } of computers) {
    if (release === undefined) continue
    consider({ version: release.version, where, offered: false })
    const offered = release.update?.availableVersion
    if (
      offered !== undefined &&
      OFFERED_STATUSES.has(release.update?.status ?? "")
    )
      consider({ version: offered, where, offered: true })
  }
  return newest
}

const olderOuterOf = (
  release: OuterRelease,
  newest: NewerOuter | undefined,
): ComputerOuterUpdate | undefined =>
  newest === undefined ||
  !STALE_STATUSES.has(release.update?.status) ||
  compareReleaseVersions(newest.version, release.version) <= 0
    ? undefined
    : {
        version: newest.version,
        currentVersion: release.version,
        status: "available",
        detail: newest.offered
          ? `Runs Outer ${release.version}, older than Outer ${newest.version}, which ${newest.where} was offered.`
          : `Runs Outer ${release.version}, older than Outer ${newest.version} on ${newest.where}.`,
      }

const releaseUpdateOf = (
  release: OuterRelease | undefined,
  newest: NewerOuter | undefined,
): ComputerOuterUpdate | undefined => {
  if (release === undefined) return undefined
  const current = release.version
  const next = release.update?.availableVersion ?? current
  const older = olderOuterOf(release, newest)
  if (older !== undefined && release.updateRequested !== true) return older
  if (release.update?.status === "downloading")
    return {
      version: next,
      currentVersion: current,
      status: "running",
      phase: "downloading",
      ...(release.update.downloadPercent === undefined
        ? {}
        : { downloadPercent: release.update.downloadPercent }),
      detail:
        release.update.downloadPercent === undefined
          ? `Runs Outer ${current}. Downloading Outer ${next}.`
          : `Runs Outer ${current}. Downloading Outer ${next}, ${Math.round(release.update.downloadPercent)}%.`,
    }
  if (release.updateRequested === true)
    return {
      version: next,
      currentVersion: current,
      status: "running",
      phase: "requested",
      detail: `Runs Outer ${current}. It was asked to update.`,
    }
  switch (release.update?.status) {
    case "available":
      return {
        version: next,
        currentVersion: current,
        status: "available",
        detail: `Runs Outer ${current}. Outer ${next} is available.`,
      }
    case "downloaded":
      return {
        version: next,
        currentVersion: current,
        status: "available",
        phase: "downloaded",
        detail: `Runs Outer ${current}. Outer ${next} is ready to install.`,
      }
    case "checking":
      return {
        version: current,
        currentVersion: current,
        status: "checking",
        detail: `Runs Outer ${current}. Checking for updates.`,
      }
    case "up-to-date":
      return {
        version: current,
        currentVersion: current,
        status: "current",
        detail: `Runs Outer ${current}, the newest.`,
      }
    case "failed":
      return {
        version: next,
        currentVersion: current,
        status: "failed",
        detail: `Runs Outer ${current}. Its last update did not finish.`,
      }
    case "unavailable":
      return {
        version: current,
        currentVersion: current,
        status: "unknown",
        detail: `Runs Outer ${current}. This build doesn't update itself.`,
      }
    default:
      return {
        version: current,
        currentVersion: current,
        status: "unknown",
        detail: `Runs Outer ${current}.`,
      }
  }
}

const updateBeforeExchange = (
  paired: PairedComputer | undefined,
): DevicePairingUpdate | undefined =>
  paired?.update === undefined
    ? undefined
    : paired.update.computer === "this"
      ? "this"
      : "added"

const needsUpdate = (computer: ComputerRecord) =>
  computer.update?.status === "available" ||
  computer.update?.status === "failed"

type OuterHere = {
  readonly computerId: string
  readonly update: ComputerOuterUpdate | undefined
}

const outerApartOf = (
  paired: PairedComputer,
  here: OuterHere,
): ComputerOuterApart | undefined => {
  const update = paired.update
  if (update === undefined) return undefined
  if (update.computer === "this")
    return here.update?.status === "running"
      ? { state: "this_updating" }
      : { state: "this_older", updateComputerId: here.computerId }
  const state = update.state ?? "unanswered"
  return state === "refused"
    ? { state, updateComputerId: paired.computer.identity.computerId }
    : { state }
}

const mayCheck = (computer: ComputerRecord) =>
  computer.readiness === undefined &&
  (computer.update?.status === "available" ||
    computer.update?.status === "failed" ||
    computer.update?.status === "current")

const isReachableHost = (hostname: string) =>
  !loopbackHosts.has(hostname) &&
  !hostname.endsWith(".localhost") &&
  !hostname.startsWith("127.")

const originOf = (text: string) => {
  if (!URL.canParse(text)) return undefined
  const url = new URL(text)
  return (url.protocol === "https:" || url.protocol === "http:") &&
    isReachableHost(url.hostname)
    ? url.origin
    : undefined
}

const plainOrVerified = (origin: string): DeviceAddress["trust"] =>
  origin.startsWith("https:") ? "public-certificate" : "none"

const computerAddressesOf = (
  overview: Pick<
    typeof ComputerPairingOverviewSchema.Type,
    "addresses" | "phoneRoutes" | "defaultAddress"
  >,
  options: NetworkOptionsView | undefined,
): ReadonlyArray<DeviceAddress> => {
  const found = new Map<string, DeviceAddress>()
  const add = (
    url: string,
    label: string | undefined,
    trust: DeviceAddress["trust"],
  ) => {
    const origin = originOf(url)
    if (origin === undefined || found.has(origin)) return
    found.set(origin, {
      origin,
      label: label ?? origin.replace(/^[a-z]+:\/\//u, ""),
      trust,
    })
  }
  for (const option of options?.options ?? [])
    for (const address of option.addresses)
      add(
        address.url,
        address.label,
        !address.encrypted
          ? "none"
          : address.certificateSha256 === null
            ? "public-certificate"
            : "pinned-certificate",
      )
  for (const entry of overview.addresses?.payload.addresses ?? [])
    add(entry.url, entry.label, entry.trust)
  for (const route of overview.phoneRoutes ?? [])
    add(route.origin, undefined, plainOrVerified(route.origin))
  if (overview.defaultAddress !== null)
    add(`https://${overview.defaultAddress}`, undefined, "public-certificate")
  return [...found.values()]
}

const certificateOf = (
  overview: typeof ComputerPairingOverviewSchema.Type,
  options: NetworkOptionsView | undefined,
) =>
  overview.addresses?.payload.certificate?.sha256 ??
  options?.options
    .flatMap((option) => option.addresses)
    .find((address) => address.certificateSha256 !== null)?.certificateSha256 ??
  null

const PLATFORM = {
  macos: { kind: "laptop", label: "macOS" },
  linux: { kind: "desktop", label: "Linux" },
  windows: { kind: "desktop", label: "Windows" },
  "hosted-linux": { kind: "cloud", label: "Cloud" },
  "local-dev": { kind: "desktop", label: "Development" },
} satisfies Readonly<
  Record<
    ComputerPeer["identity"]["platform"],
    { readonly kind: ComputerKind; readonly label: string }
  >
>

const computerOf = (
  peer: ComputerPeer,
  extra: Pick<ComputerRecord, "status" | "removable"> &
    Partial<
      Pick<
        ComputerRecord,
        "label" | "update" | "heldForUpdate" | "syncFault" | "syncCatchingUp"
      >
    >,
): ComputerRecord => ({
  id: peer.identity.computerId,
  name: peer.identity.displayName,
  names: [peer.identity.displayName],
  kind: PLATFORM[peer.identity.platform].kind,
  detail: PLATFORM[peer.identity.platform].label,
  ...extra,
})

const computerLabelOf = (computer: ComputerRecord) =>
  computer.label ?? computer.name

const relativeTime = new Intl.RelativeTimeFormat(undefined, {
  numeric: "auto",
})

type SpanUnit = "minute" | "hour" | "day"

const roundedSpan = (
  milliseconds: number,
): readonly [number, SpanUnit] | undefined => {
  const minutes = Math.round(milliseconds / 60_000)
  if (Math.abs(minutes) < 1) return undefined
  if (Math.abs(minutes) < 60) return [minutes, "minute"]
  const hours = Math.round(minutes / 60)
  if (Math.abs(hours) < 24) return [hours, "hour"]
  return [Math.round(hours / 24), "day"]
}

const agoOf = (iso: string, now: number) => {
  const span = roundedSpan(Date.parse(iso) - now)
  return span === undefined ? "just now" : relativeTime.format(...span)
}

const spanLength = (unit: SpanUnit) =>
  new Intl.NumberFormat(undefined, {
    style: "unit",
    unit,
    unitDisplay: "long",
  })

const SPAN_LENGTHS = {
  minute: spanLength("minute"),
  hour: spanLength("hour"),
  day: spanLength("day"),
} satisfies Record<SpanUnit, Intl.NumberFormat>

const lastedSince = (iso: string, now: number) => {
  const [value, unit] = roundedSpan(
    Math.max(now - Date.parse(iso), 60_000),
  ) ?? [1, "minute"]
  return SPAN_LENGTHS[unit].format(value)
}

const seenOf = (
  item: { readonly createdAt: string; readonly lastUsedAt: string | null },
  now: number,
) =>
  item.lastUsedAt === null
    ? `added ${agoOf(item.createdAt, now)}`
    : `last used ${agoOf(item.lastUsedAt, now)}`

const lastSeen = (item: {
  readonly createdAt: string
  readonly lastUsedAt: string | null
}) => item.lastUsedAt ?? item.createdAt

const phoneOf = (connection: AppConnection, now: number) => ({
  seen: lastSeen(connection),
  client: {
    id: connection.id,
    kind: "phone",
    name: connection.deviceName?.trim() || connection.name,
    detail: `${connection.name} · ${seenOf(connection, now)}`,
    current: false,
  } satisfies ClientRecord,
})

const signInOf = (
  token: GatewayAuthTokenInfo,
  current: boolean,
  now: number,
) => ({
  seen: lastSeen(token),
  client: {
    id: token.id,
    kind: "sign-in",
    name: token.name.trim() || "Signed in",
    detail: current
      ? `Signed in here · ${seenOf(token, now)}`
      : `Signed in · ${seenOf(token, now)}`,
    current,
  } satisfies ClientRecord,
})

const isLive = (
  item: {
    readonly status: "active" | "revoked"
    readonly expiresAt?: string | null
  },
  now: number,
) =>
  item.status === "active" &&
  (item.expiresAt === undefined ||
    item.expiresAt === null ||
    Date.parse(item.expiresAt) > now)

export const makeComputersGatewayCommand = (input: {
  readonly request: ClientGatewayFetch
}) => {
  const call = <A>(
    path: string,
    schema: Schema.Decoder<A>,
    method: ClientGatewayRequest["method"] = "GET",
    body?: unknown,
  ) =>
    Effect.tryPromise((signal) =>
      input.request({
        method,
        path,
        signal,
        ...(body === undefined ? {} : { body }),
      }),
    ).pipe(
      Effect.timeout("3 minutes"),
      Effect.mapError(() => computersUnavailable("computers-unavailable")),
      Effect.flatMap((response) =>
        response.status >= 200 && response.status < 300
          ? Effect.succeed(response.body)
          : Effect.fail(
              computersUnavailable(
                "pairing-refused",
                refusalMessage(response.body),
              ),
            ),
      ),
      Effect.flatMap((body) =>
        Schema.decodeUnknownEffect(
          Schema.Struct({ ok: Schema.Literal(true), data: schema }),
        )(body).pipe(
          Effect.mapError(() => computersUnavailable("computers-unavailable")),
        ),
      ),
      Effect.map((envelope) => envelope.data),
    )

  const pairedComputer = (
    paired: PairedComputer,
    now: number,
    newest: NewerOuter | undefined,
    here: OuterHere,
  ): ComputerRecord => {
    const apart = outerApartOf(paired, here)
    const update =
      apart === undefined ? releaseUpdateOf(paired.release, newest) : undefined
    const computer = computerOf(paired.computer, {
      status: "paired",
      removable: true,
      syncFault: computerSyncFaultSentence(paired.leadStatus?.syncFaults),
      syncCatchingUp: computerSyncCatchingUpSentence(
        paired.leadStatus?.syncCatchingUp,
      ),
      ...(update === undefined ? {} : { update }),
    })
    const readiness = paired.readiness
    if (paired.refused !== undefined)
      return {
        ...computer,
        detail: `${computer.detail} · Doesn't recognise this computer`,
      }
    if (apart !== undefined)
      return {
        ...computer,
        outerApart: apart,
        detail: `${computer.detail} · ${computerOuterApartSentence({
          state: apart.state,
          name: computer.name,
        })}`,
      }
    if (readiness?.state === "updating")
      return {
        ...computer,
        readiness: "updating",
        detail: `${computer.detail} · Finishing an update for ${lastedSince(readiness.since, now)}`,
      }
    if (readiness?.state === "starting")
      return {
        ...computer,
        readiness: "starting",
        detail: `${computer.detail} · Starting up`,
      }
    const unreachableSince =
      paired.unreachable?.since ??
      (readiness?.state === "unreachable" ? readiness.since : undefined)
    if (unreachableSince !== undefined)
      return {
        ...computer,
        readiness: "unreachable",
        detail: `${computer.detail} · Unreachable through the host for ${lastedSince(unreachableSince, now)}`,
      }
    const exchange = paired.exchange
    if (exchange?.state === "out_of_step")
      return {
        ...computer,
        exchange: "out_of_step",
        detail: `${computer.detail} · Out of step for ${lastedSince(exchange.since, now)}: ${exchange.reason ?? "still receiving its records"}`,
      }
    if (exchange?.state === "catching_up")
      return {
        ...computer,
        exchange: "catching_up",
        detail:
          now - Date.parse(exchange.since) < 60_000
            ? `${computer.detail} · Syncing`
            : `${computer.detail} · Syncing for ${lastedSince(exchange.since, now)}`,
      }
    return computer
  }

  const currentUserId = () =>
    call(currentUserPath, GatewayUserResponseDataSchema).pipe(
      Effect.map((result) => result.user.id),
    )

  const readDetails = () =>
    Effect.all(
      {
        outerNames: call(OUTER_NAMES_PATH, OuterNamesOnThisComputerSchema).pipe(
          Effect.option,
        ),
        connections: call(
          appConnectionsPath,
          AppUserConnectionsListResultSchema,
        ).pipe(Effect.map((result) => result.connections)),
        signIns: currentUserId().pipe(
          Effect.flatMap((userId) =>
            call(accessTokensPath(userId), GatewayAccessTokensResultSchema),
          ),
        ),
      },
      { concurrency: "unbounded" },
    )
  const read = (overviewOnly = false) =>
    Effect.gen(function* () {
      const { overview, details } = yield* Effect.all(
        {
          overview: call(computerPairPath, ComputerPairingOverviewSchema),
          details: overviewOnly ? Effect.succeed(undefined) : readDetails(),
        },
        { concurrency: "unbounded" },
      )
      const now = Date.now()
      const self = overview.computer.identity.computerId
      const shown = overview.computers.filter(
        (computer) =>
          computer.status === "active" &&
          computer.computer.identity.computerId !== self,
      )
      const newest = newestOuterOf([
        { where: "this computer", release: overview.release },
        ...shown.map((computer) => ({
          where: computer.computer.identity.displayName,
          release: computer.release,
        })),
      ])
      const selfUpdate = releaseUpdateOf(overview.release, newest)
      const options = overviewOnly
        ? Option.none()
        : yield* call(networkOptionsPath(self), NetworkOptionsViewSchema).pipe(
            Effect.option,
          )
      const ownOptions = Option.getOrUndefined(options)
      const record: Types.Mutable<ComputersRecord> = {
        version: 1,
        offline: overview.offline,
        offlineChoices: overview.offlineChoices,
        computers: [
          computerOf(overview.computer, {
            status: "available",
            removable: false,
            label: "This computer",
            update: selfUpdate,
            heldForUpdate: overview.leadConnection?.behind?.updateRequired,
            syncFault: computerSyncFaultSentence(
              overview.leadConnection?.syncFaults,
            ),
            syncCatchingUp: computerSyncCatchingUpSentence(
              overview.leadConnection?.syncCatchingUp,
            ),
          }),
          ...shown.map((computer) =>
            pairedComputer(computer, now, newest, {
              computerId: self,
              update: selfUpdate,
            }),
          ),
        ].map((computer) => {
          const outerName = overview.outerNames[computer.id]
          const channelDetail = channelDetailOf(
            overview.leadConnection,
            computer.id,
          )
          const row: Types.Mutable<ComputerRecord> = { ...computer }
          if (channelDetail) row.channelDetail = channelDetail
          if (outerName) row.outerName = `${outerName}.outer`
          return row
        }),
        clients:
          details === undefined
            ? []
            : [
                ...details.connections
                  .filter(
                    (connection) =>
                      connection.pairedDevice && isLive(connection, now),
                  )
                  .map((connection) => phoneOf(connection, now)),
                ...details.signIns.tokens
                  .filter((token) => isLive(token, now))
                  .map((token) =>
                    signInOf(
                      token,
                      token.id === details.signIns.currentTokenId,
                      now,
                    ),
                  ),
              ]
                .toSorted((left, right) => right.seen.localeCompare(left.seen))
                .map((entry) => entry.client),
        pairing: {
          address: overview.address,
          addresses: computerAddressesOf(overview, ownOptions),
          certificateSha256: certificateOf(overview, ownOptions),
        },
        computerPairings: Object.fromEntries(
          shown.flatMap((computer) =>
            computer.addresses === undefined
              ? []
              : [
                  [
                    computer.computer.identity.computerId,
                    {
                      address: null,
                      addresses: computerAddressesOf(
                        {
                          addresses: computer.addresses,
                          defaultAddress: null,
                        },
                        undefined,
                      ),
                      certificateSha256:
                        computer.addresses.payload.certificate?.sha256 ?? null,
                    },
                  ] as const,
                ],
          ),
        ),
      }
      const outerNames = details?.outerNames
      if (
        outerNames !== undefined &&
        Option.isSome(outerNames) &&
        outerNames.value.state !== "unavailable"
      ) {
        const names: Types.Mutable<ComputersOuterNames> = {
          state: outerNames.value.state,
        }
        if (outerNames.value.reason !== undefined)
          names.reason = outerNames.value.reason
        record.outerNames = names
      }
      if (overview.lead !== undefined)
        record.lead = {
          order: overview.lead.order,
          acting: overview.lead.acting,
          away: overview.lead.away,
          on: overview.lead.on,
        }
      return record
    })

  const updateOuter = (computerId: string) =>
    call(
      `${computerPairPath}/update`,
      ComputerUpdateOuterResultSchema,
      "POST",
      {
        computerId,
      },
    ).pipe(Effect.asVoid)

  const checkOuter = (computerId: string) =>
    call(`${computerPairPath}/check`, ComputerUpdateOuterResultSchema, "POST", {
      computerId,
    }).pipe(Effect.asVoid)

  const resyncComputer = (computerId: string) =>
    call(`${computerPairPath}/resync`, ComputerResyncResultSchema, "POST", {
      computerId,
    }).pipe(Effect.asVoid)

  const pair = (
    command: typeof ComputersPairingCommandSchema.Type,
  ): Effect.Effect<void, OuterClientComputersUnavailable> => {
    switch (command._tag) {
      case "remove":
        return call(
          `${computerPairPath}/remove`,
          ComputerRemoveResultSchema,
          "POST",
          { computerId: command.computerId },
        ).pipe(Effect.asVoid)
      case "resync":
        return resyncComputer(command.computerId)
      case "update-outer":
        return updateOuter(command.computerId)
      case "update-outer-all":
        return Effect.gen(function* () {
          const overview = yield* call(
            computerPairPath,
            ComputerPairingOverviewSchema,
          )
          const record = yield* read()
          const due = record.computers.filter(
            (computer) =>
              needsUpdate(computer) &&
              (command.includeThisComputer ||
                computer.id !== overview.computer.identity.computerId),
          )
          const refused = yield* Effect.forEach(
            due,
            (computer) =>
              updateOuter(computer.id).pipe(
                Effect.as([]),
                Effect.catch((failure) =>
                  Effect.succeed([
                    failure.message ??
                      `${computerLabelOf(computer)} could not be asked to update.`,
                  ]),
                ),
              ),
            { concurrency: "unbounded" },
          )
          const reasons = refused.flat()
          if (reasons.length > 0)
            yield* Effect.fail(
              computersUnavailable("pairing-refused", reasons.join(" ")),
            )
        })
      case "check-outer-all":
        return Effect.gen(function* () {
          const record = yield* read()
          const refused = yield* Effect.forEach(
            record.computers.filter(mayCheck),
            (computer) =>
              checkOuter(computer.id).pipe(
                Effect.as([]),
                Effect.catch((failure) =>
                  Effect.succeed([
                    failure.message ??
                      `${computerLabelOf(computer)} could not be asked to check for updates.`,
                  ]),
                ),
              ),
            { concurrency: "unbounded" },
          )
          const reasons = refused.flat()
          if (reasons.length > 0)
            yield* Effect.fail(
              computersUnavailable("pairing-refused", reasons.join(" ")),
            )
        })
      case "remove-client":
        return command.kind === "phone"
          ? call(
              `${appConnectionsPath}/${encodeURIComponent(command.clientId)}/revoke`,
              AppUserConnectionRevokedResultSchema,
              "POST",
            ).pipe(Effect.asVoid)
          : currentUserId().pipe(
              Effect.flatMap((userId) =>
                call(
                  `${accessTokensPath(userId)}/${encodeURIComponent(command.clientId)}`,
                  GatewayAccessTokenRevokeResultSchema,
                  "DELETE",
                ),
              ),
              Effect.asVoid,
            )
      case "outer-names":
        return call(OUTER_NAMES_PATH, OuterNamesOnThisComputerSchema, "POST", {
          enabled: command.enabled,
        }).pipe(Effect.asVoid)
      case "lead-order":
        return call(computerLeadPath, ComputerLeadOrderResultSchema, "POST", {
          order: command.order,
        }).pipe(Effect.asVoid)
      case "lead-take-over":
        return call(
          computerLeadTakeOverPath,
          ComputerLeadTakeOverResultSchema,
          "POST",
          { mode: command.mode },
        ).pipe(Effect.asVoid)
      case "offline":
        return call(
          "/gateway/v1/computers/offline",
          ComputerOfflineResultSchema,
          "POST",
          command.access,
        ).pipe(Effect.asVoid)
      default:
        return command satisfies never
    }
  }

  return (value: ComputersCommand): Effect.Effect<ComputersResult> =>
    Effect.gen(function* () {
      const command = yield* Schema.decodeUnknownEffect(
        ComputersCommandSchema,
        {
          onExcessProperty: "error",
        },
      )(value).pipe(
        Effect.mapError(() => computersUnavailable("computers-unavailable")),
      )
      if (command.kind === "continuity") {
        const query =
          command.taskId === undefined
            ? ""
            : `?taskId=${encodeURIComponent(command.taskId)}`
        return {
          kind: "continuity" as const,
          value: yield* call(
            `/gateway/v1/computers/continuity${query}`,
            ComputerContinuitySchema,
          ),
        }
      }
      if (command.kind === "make-pairing")
        return {
          kind: "pairing" as const,
          pairing: yield* call(
            devicePairingsPath,
            DevicePairingCreatedSchema,
            "POST",
            {
              kind: command.pairingKind,
              ...(command.interactionRequestId === undefined
                ? {}
                : { interactionRequestId: command.interactionRequestId }),
            },
          ),
        }
      if (command.kind === "pairing-progress") {
        const state = yield* call(
          `${devicePairingsPath}/${encodeURIComponent(command.pairingId)}${
            command.computerId === undefined
              ? ""
              : `?computer=${encodeURIComponent(command.computerId)}`
          }`,
          DevicePairingStateSchema,
        )
        const added = state.added
        const update =
          added?.kind === "computer"
            ? updateBeforeExchange(
                (yield* call(
                  computerPairPath,
                  ComputerPairingOverviewSchema,
                )).computers.find(
                  (paired) =>
                    paired.status === "active" &&
                    paired.computer.identity.computerId === added.id,
                ),
              )
            : undefined
        return {
          kind: "progress" as const,
          progress: {
            pairingId: state.pairingId,
            status: state.status,
            added:
              added === null
                ? null
                : {
                    kind: added.kind,
                    id: added.id,
                    name: added.name,
                    ...(update === undefined ? {} : { update }),
                  },
          },
        }
      }
      if (command.kind === "pair") yield* pair(command.command)
      return {
        kind: "success" as const,
        record: yield* read(
          command.kind === "read" && command.overviewOnly === true,
        ),
      }
    }).pipe(
      Effect.catch((failure) =>
        Effect.succeed({ kind: "failed" as const, failure }),
      ),
    )
}
