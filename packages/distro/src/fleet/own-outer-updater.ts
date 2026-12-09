import {
  type ComputerReleaseReportInput,
  type ComputerReleaseReportResult,
  compareReleaseVersions,
  type OuterRelease,
  type PairedComputerUpdate,
} from "@outer/gate/contracts/computer-pairing"
import { LEAD_PROTOCOLS_SPOKEN } from "@outer/gate/contracts/lead-connection-wire"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { publishRecordsChanges } from "#outer/journal/records-admitted"
import { Clock, Context, Data, Effect, Layer, Option, type Types } from "effect"
import { HostedSelfUpdate } from "#outer/fleet/hosted-self-update"
import { currentRuntimeExecutableIdentity } from "#outer/runtime-executable/identity"

const DESKTOP_RELEASE_FRESH_MS = 60_000
const ASKED_AGAIN_AFTER_MILLIS = 60 * 60_000
const REFUSED_ASKED_AGAIN_AFTER_MILLIS = 60_000
const FOUND_NOTHING_NEWER: ReadonlySet<string | undefined> = new Set([
  "up-to-date",
  "idle",
])

export class OwnOuterUpdateRefused extends Data.TaggedError(
  "OwnOuterUpdateRefused",
)<{ readonly message: string }> {}

type NewerElsewhere =
  | { readonly kind: "unknown_record"; readonly why: string }
  | {
      readonly kind: "protocol"
      readonly key: string
      readonly why: string
    }
  | {
      readonly kind: "release"
      readonly version: string
      readonly why: string
    }

type ProtocolRange = { readonly oldest: number; readonly newest: number }

type UpdaterState = {
  desktop:
    | {
        readonly report: ComputerReleaseReportInput
        readonly at: number
      }
    | undefined
  updateRequested: boolean
  checkRequested: boolean
  checkHandedOver: boolean
}

export class OwnOuterUpdater extends Context.Service<
  OwnOuterUpdater,
  {
    readonly release: Effect.Effect<OuterRelease | undefined>
    readonly report: (
      report: ComputerReleaseReportInput,
    ) => Effect.Effect<ComputerReleaseReportResult>
    readonly update: Effect.Effect<void, OwnOuterUpdateRefused>
    readonly check: Effect.Effect<void, OwnOuterUpdateRefused>
    readonly heardLeadProtocol: (
      computer: string,
      incompatible: ProtocolRange | null,
    ) => Effect.Effect<void>
    readonly leadUpdate: (peer: {
      readonly computerId: string
      readonly displayName: string
    }) => PairedComputerUpdate | undefined
    readonly heardNewer: (newer: NewerElsewhere) => Effect.Effect<void>
  }
>()("@outer/distro/OwnOuterUpdater") {}

export const ownOuterUpdaterLayer = Layer.effect(
  OwnOuterUpdater,
  Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const changed = publishRecordsChanges(database, [{ scope: "computers" }])
    const hosted = yield* Effect.serviceOption(HostedSelfUpdate)
    const state: UpdaterState = {
      desktop: undefined,
      updateRequested: false,
      checkRequested: false,
      checkHandedOver: false,
    }
    const askAgainAt = new Map<string, number>()

    const freshDesktop = Clock.currentTimeMillis.pipe(
      Effect.map((at) =>
        state.desktop !== undefined &&
        at - state.desktop.at <= DESKTOP_RELEASE_FRESH_MS
          ? state.desktop.report
          : undefined,
      ),
    )

    const hostedUpdateStatus = Option.match(hosted, {
      onNone: () => Effect.succeed(undefined),
      onSome: (service) => service.release,
    })

    const release = Effect.gen(function* () {
      const reported = yield* freshDesktop
      const version =
        reported?.version ??
        Option.getOrUndefined(
          yield* Effect.try(
            () => currentRuntimeExecutableIdentity().releaseVersion,
          ).pipe(Effect.option),
        )
      if (version === undefined) return undefined
      const own: Types.Mutable<OuterRelease> = { version }
      const update =
        reported === undefined ? yield* hostedUpdateStatus : reported.update
      if (update !== undefined)
        own.update =
          (state.checkRequested || state.checkHandedOver) &&
          update.status !== "downloading"
            ? { status: "checking" }
            : update
      if (state.updateRequested) own.updateRequested = true
      return own
    })

    const desktopAnswers = (what: string) =>
      Effect.gen(function* () {
        const reported = yield* freshDesktop
        if (
          reported?.update === undefined ||
          reported.update.status === "unavailable"
        )
          return yield* new OwnOuterUpdateRefused({
            message: `Only the Outer desktop app can ${what} this computer, and it is not running here.`,
          })
        return yield* Effect.void
      })

    const hostedRefused = (refused: { readonly message: string }) =>
      new OwnOuterUpdateRefused({ message: refused.message })

    const update = Option.match(hosted, {
      onSome: (service) => service.request.pipe(Effect.mapError(hostedRefused)),
      onNone: () =>
        desktopAnswers("update").pipe(
          Effect.andThen(
            Effect.sync(() => {
              state.updateRequested = true
            }),
          ),
        ),
    })

    const check = Option.match(hosted, {
      onSome: (service) => service.check.pipe(Effect.mapError(hostedRefused)),
      onNone: () =>
        desktopAnswers("check for updates on").pipe(
          Effect.andThen(
            Effect.sync(() => {
              state.checkRequested = true
            }),
          ),
        ),
    })

    const report = (input: ComputerReleaseReportInput) =>
      Effect.gen(function* () {
        state.desktop = { report: input, at: yield* Clock.currentTimeMillis }
        const answer = {
          updateRequested: state.updateRequested,
          checkRequested: state.checkRequested,
        }
        state.checkHandedOver = state.checkRequested
        state.updateRequested = false
        state.checkRequested = false
        return answer satisfies ComputerReleaseReportResult
      })

    const heardNewer = (newer: NewerElsewhere) =>
      Effect.gen(function* () {
        const at = yield* Clock.currentTimeMillis
        const key =
          newer.kind === "release"
            ? `release:${newer.version}`
            : newer.kind === "protocol"
              ? `protocol:${newer.key}`
              : "unknown_record"
        if ((askAgainAt.get(key) ?? 0) > at) return
        if (newer.kind === "release") {
          const own = yield* release
          if (
            own === undefined ||
            compareReleaseVersions(newer.version, own.version) <= 0 ||
            !FOUND_NOTHING_NEWER.has(own.update?.status)
          )
            return
        }
        askAgainAt.set(key, at + ASKED_AGAIN_AFTER_MILLIS)
        const install = newer.kind === "protocol"
        const refused = yield* (install ? update : check).pipe(
          Effect.as(null),
          Effect.catch((cause) => Effect.succeed(cause.message)),
        )
        if (refused !== null)
          askAgainAt.set(key, at + REFUSED_ASKED_AGAIN_AFTER_MILLIS)
        else yield* changed
        yield* Effect.logInfo(
          refused === null
            ? `${newer.why} This computer asked its own updater to ${install ? "update" : "check for updates"}.`
            : `${newer.why} This computer could not ask its own updater to ${install ? "update" : "check for updates"}: ${refused}`,
        ).pipe(
          Effect.annotateLogs({
            event: "computers.update_asked_here",
            install,
            reason: refused ?? "",
          }),
        )
      })

    const apart = new Map<string, { range: ProtocolRange; since: string }>()
    const here = LEAD_PROTOCOLS_SPOKEN
    const heardLeadProtocol = (
      computer: string,
      incompatible: ProtocolRange | null,
    ) =>
      Effect.gen(function* () {
        if (incompatible === null) {
          if (apart.delete(computer)) yield* changed
          return
        }
        const previous = apart.get(computer)
        if (
          previous?.range.oldest !== incompatible.oldest ||
          previous.range.newest !== incompatible.newest
        ) {
          apart.set(computer, {
            range: incompatible,
            since: new Date(yield* Clock.currentTimeMillis).toISOString(),
          })
          yield* changed
        }
        if (incompatible.oldest > here.newest)
          yield* heardNewer({
            kind: "protocol",
            key: `lead:${computer}:${incompatible.oldest}-${incompatible.newest}`,
            why: `Computer ${computer} speaks lead protocols ${incompatible.oldest} to ${incompatible.newest}, newer than this computer's ${here.oldest} to ${here.newest}.`,
          }).pipe(Effect.forkDetach)
      })
    const leadUpdate = (peer: {
      readonly computerId: string
      readonly displayName: string
    }): PairedComputerUpdate | undefined => {
      const gap = apart.get(peer.computerId)
      if (gap === undefined) return undefined
      const pairedOlder = gap.range.newest < here.oldest
      return {
        computer: pairedOlder ? "paired" : "this",
        thisProtocol: here.newest,
        pairedProtocol: gap.range.newest,
        message: `Update Outer on ${pairedOlder ? peer.displayName : "this computer"} so these computers can share a lead. ${peer.displayName} speaks lead protocols ${gap.range.oldest} to ${gap.range.newest} and this computer speaks ${here.oldest} to ${here.newest}.`,
        since: gap.since,
      }
    }
    return OwnOuterUpdater.of({
      release,
      report,
      update,
      check,
      heardNewer,
      heardLeadProtocol,
      leadUpdate,
    })
  }),
)
