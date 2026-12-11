import { PlaceDriverRegistry } from "#outer/execution-host/place-driver-registry"
import type { PlaceProvisioning } from "@outer/gate/contracts/space-messages"
import {
  type PlaceInstalledPart,
  type PlaceLocalBuild,
  type PlaceProvisioner,
  type PlaceProvisionReadiness,
} from "@outer/services/place"
import { RuntimeExecutable } from "@outer/services/runtime-executable"
import {
  Config,
  Context,
  Data,
  Deferred,
  Effect,
  FiberMap,
  FileSystem,
  Layer,
  Option,
  Path,
  Predicate,
  PubSub,
  Redacted,
  Ref,
  Semaphore,
  Stream,
  type Types,
} from "effect"
import {
  administratorArguments,
  failureLine,
  shellQuote,
  sudo,
  sudoNotPermitted,
  sudoRefusedPassword,
} from "#outer/execution-host/administrator-sudo"
import {
  MARKETPLACE_CATALOG_URL_ENV,
  releaseFeedOf,
} from "#outer/distribution/hosted-marketplace"
import {
  type ComputerPlaceProvisioningEntry,
  placeProvisioningView,
  publishComputerPlaceProvisioning,
  shownProvisioningMeaning,
} from "#outer/execution-host/computer-place-provisioning"
import { noticeComputerStatusChanged } from "#outer/fleet/computer-status"
import { withoutSqliteTransaction } from "#outer/database/sqlite-transaction"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { ProductDistributionService } from "#outer/distribution/product-distribution"
import { announceOfferedPlacesChanged } from "#outer/execution-host/offered-places-announcement"
import { offeredPlaceReports } from "#outer/execution-host/offered-places"
import { PlaceRegistry } from "#outer/execution-host/registry"
import { LocalComputerIdentity } from "#outer/computers/local-computer-identity"
import {
  accountGenerations,
  accountsChangedFor,
  accountsChangedSince,
  openAccountChanges,
} from "#outer/plugins/account-changes"
import { hostOwnerHasAccount } from "#outer/plugins/host-owner-account"
import { OuterUsersRepository } from "#outer/users/repository"
import { OuterSpacesRepository } from "#outer/spaces/repository"
import { bindProvisionedRuntimePacks } from "#outer/plugins/plugin-activation"
import { outerRuntimeRoots } from "#outer/runtime/storage-roots"
import {
  landPluginRuntimePacks,
  removeLandedRuntimePacks,
  pluginRuntimePackStatus,
  runtimePackLandingServices,
} from "#outer/runtime-packs/land-runtime-packs"
import {
  RuntimePackOperationAuthority,
  runtimePackHostEnvironment,
} from "#outer/runtime-packs/operation-authority"
import { VmSetupService } from "#outer/vm-setup/service"
import { pluginAdministratorArguments } from "#outer/runtime-executable/plugin-administrator"
import {
  RuntimePackAdmissionError,
  type RuntimePackOutOfRange,
} from "#outer/runtime-packs/provision-admission"
import {
  machineLocalRuntimePackProvisionsRoot,
  type RetiredMachineLocalProvision,
  retireRetiredProviderMachineLocalProvisions,
} from "#outer/runtime-packs/provision-sources"
import { installedRuntimePackPlugins } from "#outer/runtime-packs/installed-provision-sources"

const DEFAULT_PACK_FEED = "http://127.0.0.1:47100/runtime-packs/"
const START_WAIT_ATTEMPTS = 45
const READY_WAIT_ATTEMPTS = 15
const ANNOUNCE_SPACING_MS = 1500
const DOWNLOAD_QUIET_LIMIT = 10
const PUBLISH_SPACING = "1 second"
const IDLE_CHECK_SPACING = "1 minute"
const SPARE_CLOSE_SETTLE_READS = 10
const SPARE_CLOSE_SETTLE_SPACING = "1 second"
const LOCAL_BUILD_PROGRESS_STEPS = 1000

export class PlaceProvisioningError extends Data.TaggedError(
  "PlaceProvisioningError",
)<{ readonly message: string }> {}

const runtimePackOutOfRangeOf = (
  cause: unknown,
): RuntimePackOutOfRange | undefined => {
  let current = cause
  for (let depth = 0; depth < 8 && Predicate.isObject(current); depth += 1) {
    if (
      current instanceof RuntimePackAdmissionError &&
      current.outOfRange !== undefined
    )
      return current.outOfRange
    current = Predicate.hasProperty(current, "cause") ? current.cause : null
  }
  return undefined
}

const runtimePackMissingOf = (cause: unknown): string | undefined => {
  let current = cause
  for (let depth = 0; depth < 8 && Predicate.isObject(current); depth += 1) {
    if (
      current instanceof RuntimePackAdmissionError &&
      current.code === "missing_dependency"
    )
      return current.missingPackId
    current = Predicate.hasProperty(current, "cause") ? current.cause : null
  }
  return undefined
}

const runtimePackMissingMessage = (input: {
  readonly displayName: string
  readonly packId: string
  readonly versionRange: string
  readonly retired: RetiredMachineLocalProvision | undefined
}) => {
  const action = `Publish this Outer's runtime packs to this computer's release server, or install a release of ${input.packId} in ${input.versionRange} by hand, then choose Set up.`
  if (input.retired === undefined)
    return `${input.displayName} needs ${input.packId} ${input.versionRange}, and this computer has none: its release server lists none, and none is installed on it by hand. ${action}`
  const removed =
    input.retired.removedDirectories.length === 0
      ? input.retired.file
      : [input.retired.file, ...input.retired.removedDirectories].join(" and ")
  const kept =
    input.retired.keptDirectories.length === 0
      ? ""
      : ` Outer left ${input.retired.keptDirectories.join(" and ")} in place, since it holds more than that release.`
  return `${input.displayName} must be set up again: its release on this computer was installed for an earlier Outer, under ${input.retired.providerId}, which this Outer cannot use, so Outer removed it (${removed}).${kept} ${action}`
}

const runtimePackOutOfRangeMessage = (input: {
  readonly displayName: string
  readonly outOfRange: RuntimePackOutOfRange
  readonly handProvisions: string | null
}) => {
  const { packId, versionRange, heldVersion, heldFrom, heldSourceId } =
    input.outOfRange
  const needs = `${input.displayName} needs ${packId} ${versionRange}, and this computer holds ${heldVersion}`
  if (heldFrom === "machine-local") {
    const file =
      input.handProvisions === null
        ? heldSourceId
        : `${input.handProvisions}/${heldSourceId}`
    return `${needs}, installed on this computer by hand (${file}). Install a release in ${versionRange} the same way, or remove that file so this computer takes the one its release server lists, then choose Set up.`
  }
  if (heldFrom === "release-server")
    return `${needs}, the version its release server lists. Publish this Outer's plugins and runtime packs to that release server, then choose Set up.`
  return `${needs}, the version this Outer was built with. Update Outer, then choose Set up.`
}

type Administrator = {
  readonly command: string
  readonly canSudo: boolean
  readonly refused: boolean
}

type InstalledPartNote = {
  readonly sentence: string
  readonly updateAvailable: boolean
}

type Entry = {
  readonly state: PlaceProvisioning["state"]
  readonly part?: InstalledPartNote
  readonly stage?: NonNullable<PlaceProvisioning["stage"]>
  readonly download?: NonNullable<PlaceProvisioning["download"]>
  readonly message?: string
  readonly administrator?: Administrator
  readonly password?: Deferred.Deferred<Redacted.Redacted>
  readonly readiness?: "lapsed" | "awaited"
  readonly awaitsAccount?: true
}

export type IdleVmCloser = (place: {
  readonly placeId: string
  readonly source: string
}) => Effect.Effect<{ readonly spares: number; readonly warm: number }>

export type PlaceProvisioningApi = {
  readonly provisioners: Effect.Effect<ReadonlyArray<PlaceProvisioner>>
  readonly blocks: (placeId: string) => Effect.Effect<boolean>
  readonly listable: (provisioner: PlaceProvisioner) => Effect.Effect<boolean>
  readonly view: (input: {
    readonly placeId: string
    readonly computerName: string
    readonly viewerOwnsComputer: boolean
  }) => Effect.Effect<PlaceProvisioning | undefined>
  readonly ensure: (placeId: string) => Effect.Effect<void>
  readonly restart: (placeId: string) => Effect.Effect<void>
  readonly updateAvailable: (placeId: string) => Effect.Effect<boolean>
  readonly administratorPassword: (input: {
    readonly placeId: string
    readonly password: Redacted.Redacted
  }) => Effect.Effect<void, PlaceProvisioningError>
  readonly publish: Effect.Effect<void>
  readonly entryOf: (
    placeId: string,
  ) => Effect.Effect<ComputerPlaceProvisioningEntry | undefined>
  readonly entries: Effect.Effect<ReadonlyArray<ComputerPlaceProvisioningEntry>>
  readonly changes: Stream.Stream<void>
  readonly readinessChanges: Stream.Stream<void>
  readonly forget: (placeId: string) => Effect.Effect<void>
  readonly closeIdleVmsWith: (close: IdleVmCloser) => Effect.Effect<void>
}

export class PlaceProvisioningService extends Context.Service<
  PlaceProvisioningService,
  PlaceProvisioningApi
>()("@outer/distro/PlaceProvisioningService") {}

const shownMessage = (entry: Entry) => {
  const sentences = [
    entry.message,
    entry.state === "ready" ? entry.part?.sentence : undefined,
  ].filter((sentence) => sentence !== undefined)
  return sentences.length === 0 ? undefined : sentences.join(" ")
}

const publishedEntry = (
  placeId: string,
  entry: Entry,
): ComputerPlaceProvisioningEntry => {
  const published: Types.Mutable<ComputerPlaceProvisioningEntry> = {
    placeId,
    state: entry.state,
  }
  const message = shownMessage(entry)
  if (entry.stage !== undefined) published.stage = entry.stage
  if (entry.download !== undefined) published.download = entry.download
  if (message !== undefined) published.message = message
  if (entry.administrator !== undefined)
    published.administrator = {
      command: entry.administrator.command,
      canSudo: entry.administrator.canSudo,
      refused: entry.administrator.refused,
    }
  return published
}

const packFeedOf = (catalog: string | undefined) =>
  catalog !== undefined && URL.canParse(catalog)
    ? releaseFeedOf(catalog).packs.href
    : DEFAULT_PACK_FEED

const credentialStored = (provisioner: PlaceProvisioner) =>
  Effect.gen(function* () {
    const credential = provisioner.credential
    if (credential === undefined) return true
    const users = yield* Effect.serviceOption(OuterUsersRepository)
    const database = yield* Effect.serviceOption(SqliteGatewayDatabase)
    const spaces = yield* Effect.serviceOption(OuterSpacesRepository)
    if (
      Option.isNone(users) ||
      Option.isNone(database) ||
      Option.isNone(spaces)
    )
      return true
    return yield* hostOwnerHasAccount(credential.providerId).pipe(
      Effect.provideService(OuterUsersRepository, users.value),
      Effect.provideService(SqliteGatewayDatabase, database.value),
      Effect.provideService(OuterSpacesRepository, spaces.value),
    )
  }).pipe(Effect.orElseSucceed(() => true))

export const placeProvisioningLayer = Layer.effect(
  PlaceProvisioningService,
  Effect.gen(function* () {
    const registry = yield* PlaceRegistry
    const distribution = yield* ProductDistributionService
    const localComputer = yield* LocalComputerIdentity
    const path = yield* Path.Path
    const fileSystem = yield* FileSystem.FileSystem
    const configuredCatalog = Option.getOrUndefined(
      Option.filter(
        Option.map(
          yield* Config.option(Config.String(MARKETPLACE_CATALOG_URL_ENV)),
          (address) => address.trim(),
        ),
        (address) => address !== "",
      ),
    )
    const packFeed = packFeedOf(
      configuredCatalog ?? distribution.marketplaceCatalogUrl ?? undefined,
    )
    const gatewayRoot = outerRuntimeRoots(path).root
    const handProvisions = yield* machineLocalRuntimePackProvisionsRoot.pipe(
      Effect.orElseSucceed(() => null),
    )
    const entries = yield* Ref.make(new Map<string, Entry>())
    const retiredProvisions = yield* Ref.make(
      new Map<string, ReadonlyArray<RetiredMachineLocalProvision>>(),
    )
    const ignoredProvisionsLogged = yield* Ref.make(new Set<string>())
    const runs = yield* FiberMap.make<string>()
    const watchers = yield* FiberMap.make<string>()
    const accountWaits = yield* FiberMap.make<string>()
    const idleWaits = yield* FiberMap.make<string>()
    const lastAnnounced = yield* Ref.make(0)
    const publishPending = yield* Ref.make(false)
    const noticed = yield* Ref.make<string | null>(null)
    const changed = yield* PubSub.sliding<void>(1)
    const readinessChanged = yield* PubSub.sliding<void>(1)
    const blocking = (entry: Entry | undefined) =>
      entry !== undefined && entry.state !== "ready"
    const flipped = (before: Entry | undefined, after: Entry | undefined) =>
      blocking(before) === blocking(after) && before?.state === after?.state
        ? Effect.void
        : PubSub.publish(readinessChanged, undefined).pipe(Effect.asVoid)

    const announce = (force: boolean) =>
      Effect.gen(function* () {
        const now = Date.now()
        const previous = yield* Ref.get(lastAnnounced)
        if (!force && now - previous < ANNOUNCE_SPACING_MS) return
        yield* Ref.set(lastAnnounced, now)
        yield* announceOfferedPlacesChanged
      })

    const drivers = yield* Effect.serviceOption(PlaceDriverRegistry)

    const provisioners: PlaceProvisioningApi["provisioners"] = Effect.all([
      registry.list,
      Option.isSome(drivers)
        ? drivers.value.provisioners
        : Effect.succeed<ReadonlyArray<PlaceProvisioner>>([]),
    ]).pipe(
      Effect.map(([registrations, declared]) => {
        const enabled = new Set(
          registrations.flatMap((registration) =>
            registration.pluginId === undefined ? [] : [registration.pluginId],
          ),
        )
        return declared.filter((provisioner) =>
          enabled.has(provisioner.pluginId),
        )
      }),
    )

    const publish = Effect.gen(function* () {
      const enabled = yield* provisioners
      const provisionable = yield* Effect.filter(enabled, credentialStored)
      const current = yield* Ref.get(entries)
      const places = [...current].map(([placeId, entry]) =>
        publishedEntry(placeId, entry),
      )
      const meaning = shownProvisioningMeaning(places)
      if ((yield* Ref.getAndSet(noticed, meaning)) !== meaning)
        yield* noticeComputerStatusChanged({ places: true })
      yield* publishComputerPlaceProvisioning({
        provisionable: provisionable.map((provisioner) => ({
          ...provisioner.place,
          confinement: "vm_confined" as const,
        })),
        places,
      })
    }).pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning(
          "How this computer's places are being set up was not stated on its person's stream yet; the next change or pass states it.",
          cause,
        ),
      ),
    )

    const outsideTransaction = Effect.gen(function* () {
      const database = yield* Effect.serviceOption(SqliteGatewayDatabase)
      const context = yield* Effect.context()
      return Option.isSome(database)
        ? withoutSqliteTransaction(context, database.value)
        : context
    })

    const publishSoon = Effect.uninterruptible(
      Effect.gen(function* () {
        if (yield* Ref.getAndSet(publishPending, true)) return
        yield* Effect.sleep(PUBLISH_SPACING).pipe(
          Effect.andThen(Ref.set(publishPending, false)),
          Effect.andThen(publish),
          Effect.provide(yield* outsideTransaction),
          Effect.forkDetach,
        )
      }),
    )

    const changedFrom = (
      before: Entry | undefined,
      entry: Entry,
      force: boolean,
    ) =>
      flipped(before, entry).pipe(
        Effect.andThen(announce(force)),
        Effect.andThen(publishSoon),
        Effect.andThen(PubSub.publish(changed, undefined)),
        Effect.asVoid,
      )

    const set = (placeId: string, entry: Entry, force = true) =>
      Ref.modify(entries, (current) => [
        current.get(placeId),
        new Map(current).set(placeId, entry),
      ]).pipe(
        Effect.tap((before) =>
          entry.state === "failed" &&
          (before?.state !== "failed" || before.message !== entry.message)
            ? Effect.logWarning(
                `${placeId} could not be set up on this computer${entry.stage === undefined ? "" : ` (stage ${entry.stage})`}: ${entry.message ?? "no reason was given."}`,
              )
            : Effect.void,
        ),
        Effect.flatMap((before) => changedFrom(before, entry, force)),
      )

    const replace = (placeId: string, before: Entry, entry: Entry) =>
      Ref.modify(entries, (current) =>
        current.get(placeId) === before
          ? [true, new Map(current).set(placeId, entry)]
          : [false, current],
      ).pipe(
        Effect.flatMap((replaced) =>
          replaced ? changedFrom(before, entry, true) : Effect.void,
        ),
      )

    const provisionerFor = (placeId: string) =>
      provisioners.pipe(
        Effect.map((found) =>
          Option.fromNullishOr(
            found.find((provisioner) => provisioner.place.placeId === placeId),
          ),
        ),
      )

    const administratorCommand = (
      administrator: NonNullable<PlaceProvisioner["administrator"]>,
      whenIdle: boolean,
    ) =>
      Effect.gen(function* () {
        const runtimeExecutable = yield* Effect.serviceOption(RuntimeExecutable)
        if (Option.isNone(runtimeExecutable))
          return yield* new PlaceProvisioningError({
            message: "Outer cannot run its own setup command on this computer.",
          })
        const command = administratorArguments(
          runtimeExecutable.value.administratorCommand("provision", [
            administrator.command,
            ...pluginAdministratorArguments(administrator.module),
            ...(yield* administrator.arguments({
              packFeed,
              gatewayRoot,
              whenIdle,
            })),
          ]),
        )
        return {
          argv: command.argv,
          display: command.display.map(shellQuote).join(" "),
        }
      }).pipe(
        Effect.mapError((cause) =>
          cause instanceof PlaceProvisioningError
            ? cause
            : new PlaceProvisioningError({
                message:
                  "Outer could not prepare its setup command on this computer.",
              }),
        ),
      )

    const readyEntry = (
      note: string | undefined,
      part?: InstalledPartNote,
    ): Entry => {
      const entry: Types.Mutable<Entry> = { state: "ready" }
      if (note !== undefined) entry.message = note
      if (part !== undefined) entry.part = part
      return entry
    }

    const awaitedEntry = (reason: string, underway: boolean): Entry => ({
      state: underway ? "provisioning" : "needs_setup",
      stage: "start",
      readiness: "awaited",
      message: reason,
    })

    const readyNow = (provisioner: PlaceProvisioner) =>
      provisioner.ready.pipe(
        Effect.map((readiness) =>
          readyEntry(readiness.ready ? readiness.note : undefined),
        ),
      )

    const waitReady = (provisioner: PlaceProvisioner) =>
      Effect.gen(function* () {
        let readiness = yield* provisioner.ready
        for (
          let attempt = 1;
          !readiness.ready && attempt < READY_WAIT_ATTEMPTS;
          attempt += 1
        ) {
          yield* Effect.sleep("1 second")
          readiness = yield* provisioner.ready
        }
        return readiness
      })

    const offeredHere = (placeId: string) =>
      Effect.gen(function* () {
        const here = (yield* localComputer.current()).computerId
        const reports = yield* offeredPlaceReports(registry)
        return reports.some(
          (report) =>
            report.declared.placeId === placeId && report.computerId === here,
        )
      }).pipe(Effect.orElseSucceed(() => false))

    const rereadPlugin = (pluginId: string) =>
      registry.list.pipe(
        Effect.flatMap((registrations) =>
          Effect.forEach(
            registrations.filter(
              (registration) =>
                registration.pluginId === pluginId &&
                registration.executionScope !== "control_plane",
            ),
            (registration) => registry.read(registration).pipe(Effect.ignore),
            { discard: true },
          ),
        ),
      )

    const pluginRefusal = (pluginId: string) =>
      rereadPlugin(pluginId).pipe(
        Effect.andThen(registry.unoffered),
        Effect.map(
          (unoffered) =>
            unoffered.find(
              ({ registration, reason }) =>
                registration.pluginId === pluginId && reason !== undefined,
            )?.reason,
        ),
      )

    const unusable = (provisioner: PlaceProvisioner, reason: string) =>
      `${provisioner.place.displayName} is set up on this computer, but Outer can't use it yet: ${reason}`

    const offeredReadiness = (
      provisioner: PlaceProvisioner,
      readiness: PlaceProvisionReadiness,
    ) =>
      readiness.ready
        ? pluginRefusal(provisioner.pluginId).pipe(
            Effect.map(
              (refusal): PlaceProvisionReadiness =>
                refusal === undefined
                  ? readiness
                  : { ready: false, reason: unusable(provisioner, refusal) },
            ),
          )
        : Effect.succeed(readiness)

    const waitOffered = (placeId: string) =>
      Effect.gen(function* () {
        for (let attempt = 0; attempt < START_WAIT_ATTEMPTS; attempt += 1) {
          if (yield* offeredHere(placeId)) return true
          yield* Effect.sleep("2 seconds")
        }
        return false
      })

    const administer = (
      placeId: string,
      administrator: NonNullable<PlaceProvisioner["administrator"]>,
      notReady: string,
      whenIdle = false,
    ) =>
      Effect.gen(function* () {
        const command = yield* administratorCommand(administrator, whenIdle)
        yield* set(placeId, {
          state: "provisioning",
          stage: "administrator",
        })
        const passwordless = yield* sudo({
          arguments: ["-n", "true"],
          password: Option.none(),
        })
        if (passwordless.exitCode === 0) {
          const ran = yield* sudo({
            arguments: ["-n", "--", ...command.argv],
            password: Option.none(),
          })
          return ran.exitCode === 0
            ? Option.none<string>()
            : Option.some(
                failureLine(ran.stderr) ??
                  "The setup command failed on this computer.",
              )
        }
        let administratorState: Administrator = {
          command: command.display,
          canSudo:
            passwordless.exitCode !== 127 &&
            !sudoNotPermitted(passwordless.stderr),
          refused: false,
        }
        for (;;) {
          const password = yield* Deferred.make<Redacted.Redacted>()
          yield* set(placeId, {
            state: "needs_setup",
            stage: "administrator",
            readiness: "awaited",
            message: `${notReady} ${
              administratorState.canSudo
                ? "This computer's administrator password is needed to finish setting it up."
                : "Run the setup command as root on this computer to finish setting it up."
            }`,
            administrator: administratorState,
            password,
          })
          const entered = yield* Deferred.await(password)
          yield* set(placeId, {
            state: "provisioning",
            stage: "administrator",
          })
          const ran = yield* sudo({
            arguments: ["-S", "-k", "-p", "", "--", ...command.argv],
            password: Option.some(entered),
          })
          if (ran.exitCode === 0) return Option.none<string>()
          if (sudoRefusedPassword(ran.stderr)) {
            administratorState = { ...administratorState, refused: true }
            continue
          }
          if (sudoNotPermitted(ran.stderr)) {
            administratorState = {
              ...administratorState,
              canSudo: false,
              refused: false,
            }
            continue
          }
          return Option.some(
            failureLine(ran.stderr) ??
              "The setup command failed on this computer.",
          )
        }
      })

    const locateBuildTool = (
      provisioner: PlaceProvisioner,
      build: PlaceLocalBuild,
    ) =>
      Effect.gen(function* () {
        const authority = yield* Effect.serviceOption(
          RuntimePackOperationAuthority,
        )
        if (Option.isNone(authority))
          return yield* new PlaceProvisioningError({
            message: `${provisioner.place.displayName}'s setup tools are not available on this computer.`,
          })
        const { computerId } = yield* localComputer.current()
        const operationId = `place-local-build:${provisioner.place.placeId}:${Date.now()}`
        const lease = yield* Effect.acquireRelease(
          authority.value.open({
            owner: {
              operationKind: "host",
              operationId,
              spaceId: `computer:${computerId}`,
            },
            selectedComputerId: computerId,
            requirements: [build.tools],
            environment: yield* runtimePackHostEnvironment,
            trigger: "operation-admission",
          }),
          (opened) => opened.release.pipe(Effect.ignore),
        )
        const member = lease.members.find(
          (candidate) =>
            candidate.packId === build.tools.packId &&
            candidate.entrypoint === build.tools.entrypoint,
        )
        if (member === undefined)
          return yield* new PlaceProvisioningError({
            message: `${provisioner.place.displayName}'s setup tools were not admitted on this computer.`,
          })
        const launch = yield* Effect.acquireRelease(
          lease.redeem({
            grantRef: member.grantRef,
            redemptionId: `${operationId}:${member.grantRef}`,
          }),
          (redeemed) => redeemed.release.pipe(Effect.ignore),
        )
        return launch.command
      })

    const buildLocally = (
      provisioner: PlaceProvisioner,
      build: PlaceLocalBuild,
    ) =>
      Effect.gen(function* () {
        const placeId = provisioner.place.placeId
        if (yield* build.built) return true
        const refused = yield* landPluginRuntimePacks({
          services: yield* runtimePackLandingServices,
          plugin: {
            pluginJson: {
              id: provisioner.pluginId,
              displayName: provisioner.place.displayName,
              runtimePacks: [build.tools],
            },
          },
          progress: (landing, interrupted) =>
            set(
              placeId,
              {
                state: "provisioning",
                stage: "download",
                download: {
                  receivedBytes: landing.receivedBytes,
                  expectedBytes: landing.expectedBytes,
                },
                ...(interrupted === undefined ? {} : { message: interrupted }),
              },
              false,
            ),
        }).pipe(Effect.orElseSucceed(() => null))
        if (refused !== null) {
          yield* Effect.logWarning(
            `${provisioner.place.displayName}'s setup tools could not be landed on this computer: ${refused}`,
          )
          yield* set(placeId, {
            state: "failed",
            stage: "download",
            message: yield* build.toolsUnavailable,
          })
          return false
        }
        const outcome = yield* Effect.scoped(
          locateBuildTool(provisioner, build).pipe(
            Effect.catch((cause) =>
              Effect.logWarning(
                `${provisioner.place.displayName}'s setup tools could not be found on this computer.`,
                { cause },
              ).pipe(
                Effect.andThen(build.toolsUnavailable),
                Effect.flatMap((message) =>
                  Effect.fail(new PlaceProvisioningError({ message })),
                ),
              ),
            ),
            Effect.flatMap((toolPath) =>
              build.run({
                toolPath,
                progress: ({ message, fraction }) =>
                  set(
                    placeId,
                    {
                      state: "provisioning",
                      stage: "download",
                      message,
                      ...(fraction === null
                        ? {}
                        : {
                            download: {
                              receivedBytes: Math.round(
                                fraction * LOCAL_BUILD_PROGRESS_STEPS,
                              ),
                              expectedBytes: LOCAL_BUILD_PROGRESS_STEPS,
                            },
                          }),
                    },
                    false,
                  ),
              }),
            ),
          ),
        ).pipe(
          Effect.catch((cause) =>
            set(placeId, {
              state: "failed",
              stage: "download",
              message:
                cause instanceof Error
                  ? cause.message
                  : `${provisioner.place.displayName} could not be built on this computer.`,
            }).pipe(Effect.as(null)),
          ),
        )
        if (outcome === null) return false
        if (outcome.kind === "needs_setup") {
          yield* set(placeId, {
            state: "needs_setup",
            stage: "start",
            message: outcome.message,
          })
          return false
        }
        return true
      })

    const awaitsAccount = (placeId: string) =>
      Ref.get(entries).pipe(
        Effect.map((current) => current.get(placeId)?.awaitsAccount === true),
      )

    const awaitAccount = (
      placeId: string,
      provisioner: PlaceProvisioner,
    ): Effect.Effect<void> =>
      Effect.gen(function* () {
        const database = yield* Effect.serviceOption(SqliteGatewayDatabase)
        if (Option.isNone(database)) return
        const hub = yield* openAccountChanges(database.value)
        yield* FiberMap.run(
          accountWaits,
          placeId,
          Effect.gen(function* () {
            const arrivals = yield* PubSub.subscribe(hub)
            const accountPlugin =
              provisioner.credential?.providerId ?? provisioner.pluginId
            let seen = accountGenerations(database.value)
            let looked = false
            while (yield* awaitsAccount(placeId)) {
              const now = accountGenerations(database.value)
              const moved = accountsChangedFor(
                accountsChangedSince(seen, now),
                accountPlugin,
              )
              seen = now
              if (looked && !moved) {
                yield* PubSub.take(arrivals)
                continue
              }
              looked = true
              if (yield* credentialStored(provisioner))
                yield* start(placeId, false)
              else yield* PubSub.take(arrivals)
            }
          }).pipe(Effect.scoped, Effect.provide(yield* outsideTransaction)),
        )
      })

    const noted = (placeId: string, part: InstalledPartNote) =>
      Effect.gen(function* () {
        const before = (yield* Ref.get(entries)).get(placeId)
        if (before?.state !== "ready") return yield* Effect.void
        if (
          before.part?.sentence === part.sentence &&
          before.part.updateAvailable === part.updateAvailable
        )
          return yield* Effect.void
        return yield* replace(placeId, before, { ...before, part })
      })

    const idleVmCloser = yield* Ref.make(Option.none<IdleVmCloser>())

    const withoutSpares = (input: {
      readonly provisioner: PlaceProvisioner
      readonly asked: NonNullable<PlaceProvisioner["installedPart"]>
      readonly part: PlaceInstalledPart
      readonly updateNow: boolean
    }) =>
      Effect.gen(function* () {
        const part = input.part
        if (part.kind !== "differs" || part.running === 0) return part
        if (
          !input.updateNow &&
          (yield* sudo({ arguments: ["-n", "true"], password: Option.none() }))
            .exitCode !== 0
        )
          return part
        const closer = yield* Ref.get(idleVmCloser)
        if (Option.isNone(closer)) return part
        const closed = yield* closer.value({
          placeId: input.provisioner.place.placeId,
          source: input.provisioner.pluginId,
        })
        const count = closed.spares + closed.warm
        if (count === 0) return part
        let counted: PlaceInstalledPart = part
        for (let read = 0; read < SPARE_CLOSE_SETTLE_READS; read += 1) {
          yield* Effect.sleep(SPARE_CLOSE_SETTLE_SPACING)
          counted = yield* input.asked({ packFeed })
          if (
            counted.kind !== "differs" ||
            counted.running <= part.running - count
          )
            return counted
        }
        return counted
      })

    const bringUpToDate = (
      provisioner: PlaceProvisioner,
      updateNow: boolean,
    ): Effect.Effect<void, PlaceProvisioningError> =>
      Effect.gen(function* () {
        const placeId = provisioner.place.placeId
        const asked = provisioner.installedPart
        if (asked === undefined) return yield* Effect.void
        const part = yield* asked({ packFeed })
        if (part.kind === "unknown") return yield* Effect.void
        if (part.kind === "current")
          return yield* noted(placeId, {
            sentence: part.sentence,
            updateAvailable: false,
          })
        const behind = (sentence: string) =>
          noted(placeId, {
            sentence: `${part.sentence} ${sentence}`,
            updateAvailable: true,
          })
        const administrator = provisioner.administrator
        if (administrator === undefined)
          return yield* behind("Update it from the plugin's page.")
        if (part.running > 0) {
          const counted = yield* withoutSpares({
            provisioner,
            asked,
            part,
            updateNow,
          })
          if (counted.kind === "unknown") return yield* Effect.void
          if (counted.kind === "current")
            return yield* noted(placeId, {
              sentence: counted.sentence,
              updateAvailable: false,
            })
          if (counted.running > 0) {
            yield* behind(taskVms(counted.running))
            return yield* waitUntilIdle(provisioner, updateNow)
          }
        }
        const passwordless = yield* sudo({
          arguments: ["-n", "true"],
          password: Option.none(),
        })
        if (passwordless.exitCode !== 0 && !updateNow)
          return yield* behind(
            "Press Update to install the one it ships; it asks for this computer's administrator.",
          )
        const failure = yield* administer(
          placeId,
          administrator,
          part.sentence,
          true,
        )
        const readiness = yield* waitReady(provisioner)
        if (!readiness.ready)
          return yield* set(placeId, {
            state: "failed",
            stage: "administrator",
            readiness: "awaited",
            message: Option.getOrElse(failure, () => readiness.reason),
          })
        yield* set(placeId, readyEntry(readiness.note))
        if (Option.isNone(failure))
          return yield* bringUpToDate(provisioner, false)
        if (
          administrator.busyRefusal !== undefined &&
          failure.value.includes(`(${administrator.busyRefusal})`)
        ) {
          yield* behind("It updates once no VM of it is running.")
          return yield* waitUntilIdle(provisioner, updateNow)
        }
        return yield* behind(`Updating it failed: ${failure.value}`)
      })

    const taskVms = (count: number) =>
      count === 1
        ? "One of its VMs is in use by a running Task on this computer, so it updates once that Task is done with it."
        : `${count} of its VMs are in use by running Tasks on this computer, so it updates once those Tasks are done with them.`

    const waitUntilIdle = (provisioner: PlaceProvisioner, updateNow: boolean) =>
      Effect.gen(function* () {
        const placeId = provisioner.place.placeId
        const asked = provisioner.installedPart
        if (asked === undefined) return yield* Effect.void
        const context = yield* outsideTransaction
        return yield* FiberMap.run(
          idleWaits,
          placeId,
          Effect.gen(function* () {
            for (;;) {
              yield* Effect.sleep(IDLE_CHECK_SPACING)
              const entry = (yield* Ref.get(entries)).get(placeId)
              if (
                entry?.state !== "ready" ||
                entry.part?.updateAvailable !== true
              )
                return yield* Effect.void
              const part = yield* withoutSpares({
                provisioner,
                asked,
                part: yield* asked({ packFeed }),
                updateNow,
              })
              if (part.kind !== "differs" || part.running === 0) break
              yield* noted(placeId, {
                sentence: `${part.sentence} ${taskVms(part.running)}`,
                updateAvailable: true,
              })
            }
            const current = (yield* Ref.get(entries)).get(placeId)
            if (
              current?.state !== "ready" ||
              current.part?.updateAvailable !== true
            )
              return yield* Effect.void
            return yield* FiberMap.run(
              runs,
              placeId,
              bringUpToDate(provisioner, updateNow).pipe(
                Effect.catch((cause) =>
                  Effect.logWarning(
                    `${provisioner.place.displayName} could not be brought up to date on this computer: ${cause.message}`,
                  ),
                ),
                Effect.provide(context),
              ),
            ).pipe(Effect.asVoid)
          }).pipe(Effect.provide(context)),
        ).pipe(Effect.asVoid)
      })

    const pluginOf = (provisioner: PlaceProvisioner) =>
      distribution.plugins.find(
        (candidate) => candidate.pluginJson.id === provisioner.pluginId,
      ) ??
      (provisioner.runtimePacks === undefined
        ? undefined
        : {
            pluginJson: {
              id: provisioner.pluginId,
              displayName: provisioner.place.displayName,
              runtimePacks: provisioner.runtimePacks,
            },
          })

    const requirementMissing = (
      provisioner: PlaceProvisioner,
      cause: unknown,
    ) => {
      const packId = runtimePackMissingOf(cause)
      return packId === undefined
        ? undefined
        : pluginOf(provisioner)?.pluginJson.runtimePacks?.find(
            (requirement) => requirement.packId === packId,
          )
    }

    const retireUnknownProviderPins = (
      placeId: string,
      requirements: ReadonlyArray<{ readonly packId: string }>,
    ) =>
      Effect.gen(function* () {
        if (requirements.length === 0) return
        const installed = yield* installedRuntimePackPlugins().pipe(
          Effect.orElseSucceed(() => []),
        )
        const { retired, ignored } =
          yield* retireRetiredProviderMachineLocalProvisions({
            packIds: new Set(requirements.map(({ packId }) => packId)),
            knownProviderIds: new Set([
              ...distribution.plugins.map((plugin) => plugin.pluginJson.id),
              ...installed.map((plugin) => plugin.pluginId),
            ]),
            retiredProviderIds: new Set(
              distribution.retiredRuntimePackProviderIds ?? [],
            ),
          }).pipe(
            Effect.provideService(FileSystem.FileSystem, fileSystem),
            Effect.provideService(Path.Path, path),
            Effect.catch((cause) =>
              Effect.logWarning(
                "Machine-local runtime-pack provisions for an unknown provider could not be removed.",
                cause,
              ).pipe(Effect.as({ retired: [], ignored: [] })),
            ),
          )
        const unlogged = yield* Ref.modify(
          ignoredProvisionsLogged,
          (logged) => {
            const fresh = ignored.filter(
              (provision) =>
                !logged.has(`${provision.file}\0${provision.providerId}`),
            )
            return [
              fresh,
              new Set([
                ...logged,
                ...fresh.map(
                  (provision) => `${provision.file}\0${provision.providerId}`,
                ),
              ]),
            ]
          },
        )
        yield* Effect.forEach(
          unlogged,
          (provision) =>
            Effect.logWarning(
              `Machine-local runtime-pack provision ${provision.file} is ignored: it supplies ${provision.packId} for ${provision.providerId}, a provider this Outer does not know, so this computer's release server supplies ${provision.packId} instead.`,
            ),
          { discard: true },
        )
        if (retired.length > 0)
          yield* Ref.update(retiredProvisions, (current) =>
            new Map(current).set(placeId, retired),
          )
      })

    const run = (provisioner: PlaceProvisioner, updateNow: boolean) =>
      Effect.gen(function* () {
        const placeId = provisioner.place.placeId
        const displayName = provisioner.place.displayName
        yield* set(placeId, { state: "provisioning", stage: "download" })
        if (
          provisioner.credential !== undefined &&
          !(yield* credentialStored(provisioner))
        ) {
          yield* set(placeId, {
            state: "needs_setup",
            stage: "start",
            awaitsAccount: true,
            message: `Waiting for ${provisioner.credential.label}: add it to the plugin's accounts on any of your computers, and ${displayName} sets up on this computer once it holds it.`,
          })
          return yield* awaitAccount(placeId, provisioner)
        }
        const plugin = pluginOf(provisioner)
        const requirements = plugin?.pluginJson.runtimePacks ?? []
        yield* retireUnknownProviderPins(placeId, requirements)
        if (
          provisioner.localBuild !== undefined &&
          !(yield* buildLocally(provisioner, provisioner.localBuild))
        )
          return yield* Effect.void
        if (plugin !== undefined && requirements.length > 0) {
          const builtLocallyMessage =
            provisioner.localBuild === undefined
              ? {}
              : { message: `Checking ${displayName}` }
          const packLanding = yield* runtimePackLandingServices
          yield* bindProvisionedRuntimePacks({
            pluginId: provisioner.pluginId,
            requirements,
            ...(provisioner.localBuild === undefined
              ? {}
              : { lookAgain: "local-build" }),
          })
          let landed = yield* pluginRuntimePackStatus({
            services: packLanding,
            plugin,
          })
          if (!landed.available && !landed.acquiring) {
            const refused = yield* landPluginRuntimePacks({
              services: packLanding,
              plugin,
              progress: (landing, interrupted) =>
                set(
                  placeId,
                  {
                    state: "provisioning",
                    stage: "download",
                    ...builtLocallyMessage,
                    download: {
                      receivedBytes: landing.receivedBytes,
                      expectedBytes: landing.expectedBytes,
                    },
                    ...(interrupted === undefined
                      ? {}
                      : { message: interrupted }),
                  },
                  false,
                ),
            }).pipe(Effect.orElseSucceed(() => null))
            if (refused !== null)
              return yield* set(placeId, {
                state: "failed",
                stage: "download",
                message: refused,
              })
            yield* bindProvisionedRuntimePacks({
              pluginId: provisioner.pluginId,
              requirements,
            })
            landed = yield* pluginRuntimePackStatus({
              services: packLanding,
              plugin,
            })
          }
          for (
            let quiet = 0;
            !landed.available && quiet < DOWNLOAD_QUIET_LIMIT;
          ) {
            if (landed.acquiring) {
              quiet = 0
              yield* set(
                placeId,
                {
                  state: "provisioning",
                  stage: "download",
                  ...builtLocallyMessage,
                  download: {
                    receivedBytes: landed.receivedBytes,
                    expectedBytes: landed.expectedBytes,
                  },
                  ...(landed.interrupted === undefined
                    ? {}
                    : { message: landed.interrupted }),
                },
                false,
              )
            } else quiet += 1
            yield* Effect.sleep("1 second")
            landed = yield* pluginRuntimePackStatus({
              services: packLanding,
              plugin,
            })
          }
          if (!landed.available)
            return yield* set(placeId, {
              state: "failed",
              stage: "download",
              message:
                landed.message ??
                `${displayName} could not be downloaded to this computer.`,
            })
        }
        const readiness = yield* provisioner.ready
        if (!readiness.ready) {
          const administrator = provisioner.administrator
          if (administrator === undefined)
            return yield* set(
              placeId,
              awaitedEntry(readiness.reason, readiness.underway === true),
            )
          const failure = yield* administer(
            placeId,
            administrator,
            readiness.reason,
          )
          if (Option.isSome(failure))
            return yield* set(placeId, {
              state: "failed",
              stage: "administrator",
              readiness: "awaited",
              message: `${readiness.reason} ${failure.value}`,
            })
          const after = yield* waitReady(provisioner)
          if (!after.ready)
            return yield* set(placeId, {
              state: "failed",
              stage: "administrator",
              readiness: "awaited",
              message: after.reason,
            })
        }
        yield* set(placeId, { state: "provisioning", stage: "start" })
        if (!(yield* waitOffered(placeId))) {
          const refusal = yield* pluginRefusal(provisioner.pluginId)
          return yield* set(
            placeId,
            refusal === undefined
              ? {
                  state: "failed",
                  stage: "start",
                  message: `${displayName} did not start on this computer.`,
                }
              : {
                  state: "needs_setup",
                  stage: "start",
                  readiness: "lapsed",
                  message: unusable(provisioner, refusal),
                },
          )
        }
        yield* set(placeId, yield* readyNow(provisioner))
        const vmSetup = yield* Effect.serviceOption(VmSetupService)
        if (Option.isSome(vmSetup))
          yield* vmSetup.value
            .inputsChanged({ baseChanged: true })
            .pipe(Effect.ignore)
        return yield* bringUpToDate(provisioner, updateNow)
      }).pipe(
        Effect.catch((cause) => {
          const outOfRange = runtimePackOutOfRangeOf(cause)
          const missing = requirementMissing(provisioner, cause)
          return (
            cause instanceof PlaceProvisioningError
              ? Effect.void
              : Effect.logWarning(
                  `Setting up ${provisioner.place.displayName} stopped on this error.`,
                  cause,
                )
          ).pipe(
            Effect.andThen(Ref.get(retiredProvisions)),
            Effect.flatMap((retired) =>
              set(provisioner.place.placeId, {
                state: "failed",
                ...(outOfRange === undefined && missing === undefined
                  ? {}
                  : { stage: "download" }),
                message:
                  cause instanceof PlaceProvisioningError
                    ? cause.message
                    : outOfRange !== undefined
                      ? runtimePackOutOfRangeMessage({
                          displayName: provisioner.place.displayName,
                          outOfRange,
                          handProvisions,
                        })
                      : missing !== undefined
                        ? runtimePackMissingMessage({
                            displayName: provisioner.place.displayName,
                            packId: missing.packId,
                            versionRange: missing.versionRange,
                            retired: retired
                              .get(provisioner.place.placeId)
                              ?.find(
                                (provision) =>
                                  provision.packId === missing.packId,
                              ),
                          })
                        : `${provisioner.place.displayName} could not be set up on this computer.`,
              }),
            ),
          )
        }),
      )

    const recheck = (
      placeId: string,
      provisioner: PlaceProvisioner,
    ): Effect.Effect<void> =>
      Effect.gen(function* () {
        const before = (yield* Ref.get(entries)).get(placeId)
        if (before?.awaitsAccount === true)
          return (yield* credentialStored(provisioner)) &&
            (yield* Ref.get(entries)).get(placeId) === before
            ? yield* start(placeId, false)
            : yield* Effect.void
        if (
          before === undefined ||
          (before.state !== "ready" && before.readiness === undefined)
        )
          return yield* Effect.void
        const asked = yield* provisioner.ready
        const readiness =
          before.state === "ready" || before.readiness === "lapsed"
            ? yield* offeredReadiness(provisioner, asked)
            : asked
        if (readiness.ready && before.readiness === "lapsed")
          return yield* replace(
            placeId,
            before,
            readyEntry(readiness.note, before.part),
          )
        if (
          readiness.ready &&
          before.state === "ready" &&
          before.readiness === undefined &&
          before.message !== readiness.note
        )
          return yield* replace(
            placeId,
            before,
            readyEntry(readiness.note, before.part),
          )
        if (
          readiness.ready &&
          before.readiness === "awaited" &&
          (yield* Ref.get(entries)).get(placeId) === before
        )
          return yield* start(placeId, false)
        if (
          !readiness.ready &&
          (before.state === "ready" || before.readiness === "lapsed") &&
          before.message !== readiness.reason
        )
          return yield* replace(placeId, before, {
            state: "needs_setup",
            stage: "start",
            readiness: "lapsed",
            message: readiness.reason,
          })
        if (
          !readiness.ready &&
          before.readiness === "awaited" &&
          before.stage === "start" &&
          before.administrator === undefined &&
          (before.state === "needs_setup" || before.state === "provisioning")
        ) {
          const awaited = awaitedEntry(
            readiness.reason,
            readiness.underway === true,
          )
          if (
            awaited.state !== before.state ||
            awaited.message !== before.message
          )
            return yield* replace(placeId, before, awaited)
        }
        return yield* Effect.void
      })

    const watchedProvisioners = new Map<string, PlaceProvisioner>()
    const watch = (placeId: string, provisioner: PlaceProvisioner) =>
      Effect.gen(function* () {
        if (
          watchedProvisioners.get(placeId) === provisioner &&
          (yield* FiberMap.has(watchers, placeId))
        )
          return
        watchedProvisioners.set(placeId, provisioner)
        const readinessChanges = (
          provisioner.readinessChanges ?? Stream.empty
        ).pipe(Stream.mapEffect(() => rereadPlugin(provisioner.pluginId)))
        yield* FiberMap.run(
          watchers,
          placeId,
          readinessChanges.pipe(
            Stream.merge(registry.offersChanged),
            Stream.runForEach(() => recheck(placeId, provisioner)),
            Effect.provide(yield* outsideTransaction),
          ),
        )
      })

    const placeStarts = new Map<string, Semaphore.Semaphore>()
    const startGateFor = (placeId: string) =>
      Effect.suspend(() => {
        const known = placeStarts.get(placeId)
        if (known !== undefined) return Effect.succeed(known)
        return Semaphore.make(1).pipe(
          Effect.tap((gate) =>
            Effect.sync(() => {
              placeStarts.set(placeId, gate)
            }),
          ),
        )
      })

    const start = (
      placeId: string,
      onlyIfMissing: boolean,
      updateNow = false,
    ): Effect.Effect<void> =>
      startGateFor(placeId).pipe(
        Effect.flatMap((gate) =>
          gate.withPermits(1)(
            Effect.gen(function* () {
              const provisioner = yield* provisionerFor(placeId)
              if (Option.isNone(provisioner)) return yield* Effect.void
              yield* watch(placeId, provisioner.value)
              if (onlyIfMissing && (yield* Ref.get(entries)).has(placeId))
                return yield* recheck(placeId, provisioner.value)
              yield* FiberMap.remove(idleWaits, placeId)
              yield* FiberMap.remove(accountWaits, placeId)
              yield* FiberMap.remove(runs, placeId)
              yield* set(placeId, { state: "provisioning", stage: "download" })
              return yield* FiberMap.run(
                runs,
                placeId,
                run(provisioner.value, updateNow).pipe(
                  Effect.provide(yield* outsideTransaction),
                ),
              ).pipe(Effect.asVoid)
            }),
          ),
        ),
      )

    const removeLocalBuild = (placeId: string) =>
      Effect.gen(function* () {
        const provisioner = yield* provisionerFor(placeId)
        if (
          Option.isNone(provisioner) ||
          provisioner.value.localBuild === undefined
        )
          return
        const requirements =
          pluginOf(provisioner.value)?.pluginJson.runtimePacks ?? []
        yield* provisioner.value.localBuild.remove
        yield* removeLandedRuntimePacks({
          pluginId: provisioner.value.pluginId,
          requirements,
        })
      }).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning(
            "A place's files could not be taken off this computer.",
            cause,
          ),
        ),
      )

    return PlaceProvisioningService.of({
      provisioners,
      listable: credentialStored,
      blocks: (placeId) =>
        Ref.get(entries).pipe(
          Effect.map((current) => blocking(current.get(placeId))),
        ),
      view: ({ placeId, computerName, viewerOwnsComputer }) =>
        Ref.get(entries).pipe(
          Effect.map((current) => {
            const entry = current.get(placeId)
            return entry === undefined
              ? undefined
              : placeProvisioningView(publishedEntry(placeId, entry), {
                  computerName,
                  viewerOwnsComputer,
                  elsewhere: false,
                })
          }),
        ),
      ensure: (placeId) => start(placeId, true),
      closeIdleVmsWith: (close) => Ref.set(idleVmCloser, Option.some(close)),
      restart: (placeId) => start(placeId, false, true),
      updateAvailable: (placeId) =>
        Ref.get(entries).pipe(
          Effect.map((current) => {
            const entry = current.get(placeId)
            return (
              entry?.state === "ready" && entry.part?.updateAvailable === true
            )
          }),
        ),
      administratorPassword: ({ placeId, password }) =>
        Effect.gen(function* () {
          const entry = (yield* Ref.get(entries)).get(placeId)
          if (
            entry?.password === undefined ||
            entry.administrator?.canSudo !== true
          )
            return yield* new PlaceProvisioningError({
              message:
                "This place is not waiting for an administrator password.",
            })
          return yield* Deferred.succeed(entry.password, password).pipe(
            Effect.asVoid,
          )
        }),
      publish,
      entryOf: (placeId) =>
        Effect.gen(function* () {
          const held = (yield* Ref.get(entries)).get(placeId)
          if (held?.readiness !== undefined || held?.awaitsAccount === true) {
            const provisioner = yield* provisionerFor(placeId)
            if (Option.isSome(provisioner))
              yield* recheck(placeId, provisioner.value)
          }
          const entry = (yield* Ref.get(entries)).get(placeId)
          return entry === undefined
            ? undefined
            : publishedEntry(placeId, entry)
        }),
      entries: Ref.get(entries).pipe(
        Effect.map((current) =>
          [...current].map(([placeId, entry]) =>
            publishedEntry(placeId, entry),
          ),
        ),
      ),
      changes: Stream.fromPubSub(changed),
      readinessChanges: Stream.fromPubSub(readinessChanged),
      forget: (placeId) =>
        startGateFor(placeId).pipe(
          Effect.flatMap((gate) =>
            gate.withPermits(1)(
              FiberMap.remove(watchers, placeId).pipe(
                Effect.andThen(
                  Effect.sync(() => {
                    watchedProvisioners.delete(placeId)
                  }),
                ),
                Effect.andThen(FiberMap.remove(accountWaits, placeId)),
                Effect.andThen(FiberMap.remove(idleWaits, placeId)),
                Effect.andThen(FiberMap.remove(runs, placeId)),
                Effect.andThen(
                  Ref.modify(entries, (current) => {
                    const next = new Map(current)
                    next.delete(placeId)
                    return [current.get(placeId), next]
                  }),
                ),
                Effect.flatMap((before) => flipped(before, undefined)),
                Effect.andThen(announce(true)),
                Effect.andThen(publishSoon),
                Effect.andThen(PubSub.publish(changed, undefined)),
                Effect.andThen(
                  FiberMap.run(runs, placeId, removeLocalBuild(placeId)),
                ),
                Effect.asVoid,
              ),
            ),
          ),
        ),
    })
  }),
)
