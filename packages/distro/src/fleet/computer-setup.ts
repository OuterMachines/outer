import {
  COMPUTER_SETUP_NOT_SUPPORTED_EXIT_CODE,
  COMPUTER_SETUP_ROOT_NEEDED_EXIT_CODE,
  type ComputerPluginSetupEntry,
  type PluginComputerSetup,
} from "@outer/gate/contracts/computer-setup"
import { personRef } from "@outer/gate/contracts/context-identity"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import type { RuntimePackRequirement } from "@outer/services/runtime-executable"
import {
  canonicalJson,
  compareCanonicalText,
} from "@outer/utils/canonical-json"
import {
  Cause,
  Clock,
  Context,
  Data,
  Deferred,
  Duration,
  Effect,
  FiberMap,
  FileSystem,
  Layer,
  Option,
  Path,
  Queue,
  Redacted,
  Ref,
  Schema,
  Semaphore,
  Stream,
  type Types,
} from "effect"
import { sha256Hex } from "#outer/crypto/hash"
import { spaceRulesChanges } from "#outer/spaces/space-rules-changes"
import { withoutSqliteTransaction } from "#outer/database/sqlite-transaction"
import { NO_DUE_TIME, watchTableWrites } from "#outer/database/table-writes"
import {
  recheckListeners,
  recheckWanted,
} from "#outer/fleet/plugin-setup-rechecks"
import {
  lastLine,
  shellQuote,
  sudo,
  sudoFailure,
  sudoNotPermitted,
  sudoRefusedPassword,
} from "#outer/execution-host/administrator-sudo"
import { runAccountStep } from "#outer/execution-host/account-step"
import { attachedPlacesHere } from "#outer/execution-host/place-provisioning-startup"
import { PlaceDriverRegistry } from "#outer/execution-host/place-driver-registry"
import { PlaceRegistry } from "#outer/execution-host/registry"
import { SpacePlaceAttachments } from "#outer/execution-host/space-place-attachments"
import { openOwnPlaceChanges } from "#outer/execution-host/space-own-places"
import {
  announceComputerSetupChanged,
  keepOwnPluginSetups,
  readOwnPluginSetups,
} from "#outer/fleet/computer-setup-records"
import { noticeComputerStatusChanged } from "#outer/fleet/computer-status"
import {
  computerSetupSpool,
  type SpooledRootStep,
  spoolRootStep,
} from "#outer/fleet/computer-setup-spool"
import {
  networkOptionSetupEntries,
  networkOptionsChanges,
} from "#outer/network-options/service"
import { LocalComputerIdentity } from "#outer/computers/local-computer-identity"
import { computerKind } from "#outer/plugins/loaded-plugins"
import {
  provisionerRefusalHere,
  setupRefusalHere,
} from "#outer/plugins/computer-support"
import {
  type LoadedPlugin,
  LoadedPlugins,
} from "#outer/plugins/loaded-plugins-service"
import {
  bindProvisionedRuntimePacks,
  providesPlaces,
  releaseProvisionedRuntimePacks,
} from "#outer/plugins/plugin-activation"
import { sourceFromLoadedPlugin } from "#outer/plugins/plugin-sources"
import {
  landPluginRuntimePacks,
  pluginRuntimePackStatus,
  runtimePackLandingServices,
} from "#outer/runtime-packs/land-runtime-packs"
import {
  PluginArtifactHost,
  stablePluginArtifactScopeKey,
} from "#outer/runtime/services/plugin-runtime/artifact-host"
import { buildArtifactServiceContext } from "#outer/runtime/services/plugin-runtime/artifact-service-proxies"
import { outerRuntimeRoots } from "#outer/runtime/storage-roots"
import * as Crypto from "@outer/utils/crypto"

const DUE_RECONCILE_SPACING_MILLIS = 60_000
const SETUP_INPUT_TABLES = [
  "outer_server_settings",
  "outer_user_spaces",
  "outer_collective_policies",
  "outer_collective_gateways",
]
const PUBLISH_SPACING = "1 second"
const FIRST_RETRY_MS = 60_000
const LAST_RETRY_MS = 60 * 60_000
const DOWNLOAD_QUIET_LIMIT = 10
const READY_WAIT_ATTEMPTS = 15

export class ComputerSetupError extends Data.TaggedError("ComputerSetupError")<{
  readonly message: string
}> {}

const CheckSchema = Schema.Union([
  Schema.Struct({ state: Schema.Literal("ready") }),
  Schema.Struct({
    state: Schema.Literal("needed"),
    root: Schema.optional(Schema.Boolean),
    reason: Schema.optional(Schema.String),
  }),
  Schema.Struct({
    state: Schema.Literal("not_supported"),
    reason: Schema.String,
  }),
])
type Check = Schema.Schema.Type<typeof CheckSchema>

type Held = ComputerPluginSetupEntry & {
  readonly password?: Deferred.Deferred<Redacted.Redacted>
  readonly retryAt?: number
  readonly checkedAt?: number
}

type RunReason = "pass" | "update" | "ran_by_hand"

type AccountStepOutcome =
  | { readonly kind: "applied"; readonly note: string | undefined }
  | { readonly kind: "root_needed" }
  | { readonly kind: "failed"; readonly message: string }
  | { readonly kind: "not_supported"; readonly message: string }

type Target = {
  readonly plugin: LoadedPlugin
  readonly setup: PluginComputerSetup
  readonly person: string
  readonly computerId: string
  readonly wanted: boolean
}

type Runner = {
  readonly retry: (pluginId: string) => Effect.Effect<void>
  readonly reconcile: Effect.Effect<void>
}

type ComputerSetupApi = {
  readonly entries: Effect.Effect<ReadonlyArray<ComputerPluginSetupEntry>>
  readonly entryOf: (
    pluginId: string,
  ) => Effect.Effect<ComputerPluginSetupEntry | undefined>
  readonly retry: (pluginId: string) => Effect.Effect<void, ComputerSetupError>
  readonly reconcile: Effect.Effect<void>
  readonly enterPassword: (
    password: Redacted.Redacted,
  ) => Effect.Effect<void, ComputerSetupError>
  readonly held: Ref.Ref<ReadonlyMap<string, Held>>
  readonly runs: FiberMap.FiberMap<string>
  readonly rootLock: Semaphore.Semaphore
  readonly publishPending: Ref.Ref<boolean>
  readonly runner: Ref.Ref<Option.Option<Runner>>
}

export class ComputerSetup extends Context.Service<
  ComputerSetup,
  ComputerSetupApi
>()("@outer/distro/ComputerSetup") {}

const publicEntry = (held: Held): ComputerPluginSetupEntry => {
  const {
    password: _password,
    retryAt: _retryAt,
    checkedAt: _checkedAt,
    ...entry
  } = held
  return entry
}

export const computerSetupLayer = Layer.effect(
  ComputerSetup,
  Effect.gen(function* () {
    const held = yield* Ref.make<ReadonlyMap<string, Held>>(new Map())
    const runs = yield* FiberMap.make<string>()
    const rootLock = yield* Semaphore.make(1)
    const publishPending = yield* Ref.make(false)
    const runner = yield* Ref.make(Option.none<Runner>())
    return ComputerSetup.of({
      held,
      runs,
      rootLock,
      publishPending,
      runner,
      entries: Ref.get(held).pipe(
        Effect.map((current) => [...current.values()].map(publicEntry)),
      ),
      entryOf: (pluginId) =>
        Ref.get(held).pipe(
          Effect.map((current) => {
            const entry = current.get(pluginId)
            return entry === undefined ? undefined : publicEntry(entry)
          }),
        ),
      retry: (pluginId) =>
        Ref.get(runner).pipe(
          Effect.flatMap(
            Option.match({
              onNone: () =>
                Effect.fail(
                  new ComputerSetupError({
                    message: "This computer is still starting up.",
                  }),
                ),
              onSome: (running) => running.retry(pluginId),
            }),
          ),
        ),
      reconcile: Ref.get(runner).pipe(
        Effect.flatMap(
          Option.match({
            onNone: () => Effect.void,
            onSome: (running) => running.reconcile,
          }),
        ),
      ),
      enterPassword: (password) =>
        Effect.gen(function* () {
          const waiting = [...(yield* Ref.get(held)).values()].flatMap(
            (entry) =>
              entry.password !== undefined &&
              entry.administrator?.canSudo === true
                ? [entry.password]
                : [],
          )
          if (waiting.length === 0)
            return yield* new ComputerSetupError({
              message: "This computer is not waiting for its password.",
            })
          yield* Effect.forEach(
            waiting,
            (deferred) => Deferred.succeed(deferred, password),
            { discard: true },
          )
          return yield* Effect.void
        }),
    })
  }),
)

export const setupWantedOn = (input: {
  readonly setupComputers: "every" | ReadonlyArray<string> | undefined
  readonly newComputers: PluginComputerSetup["newComputers"]
  readonly computerId: string
}) =>
  input.setupComputers === undefined
    ? input.newComputers === "automatic"
    : input.setupComputers === "every" ||
      input.setupComputers.includes(input.computerId)

const platformOf = (setup: PluginComputerSetup) =>
  computerKind() === "mac" ? setup.mac : setup.linux

const runsScripts = (setup: PluginComputerSetup) =>
  platformOf(setup)?.rootScript !== undefined ||
  platformOf(setup)?.userScript !== undefined

const nameOf = (plugin: LoadedPlugin) => plugin.artifact.manifest.displayName

const requirementsOf = (
  plugin: LoadedPlugin,
): ReadonlyArray<RuntimePackRequirement> =>
  plugin.artifact.manifest.runtimePacks ?? []

const pluginForPacks = (plugin: LoadedPlugin) => ({
  pluginJson: {
    id: plugin.pluginId,
    displayName: nameOf(plugin),
    runtimePacks: requirementsOf(plugin),
  },
})

const stepsDigest = (target: Target) =>
  sha256Hex([
    canonicalJson({
      rootScript: platformOf(target.setup)?.rootScript ?? null,
      ...(platformOf(target.setup)?.userScript === undefined
        ? {}
        : { userScript: platformOf(target.setup)?.userScript }),
      packs: requirementsOf(target.plugin).map((requirement) => ({
        packId: requirement.packId,
        versionRange: requirement.versionRange,
      })),
    }),
  ])

const DOWNLOAD_STEPS = 10
const UNSIZED_DOWNLOAD_STEP_BYTES = 100_000_000

const downloadStep = (
  download: NonNullable<ComputerPluginSetupEntry["download"]>,
) =>
  download.expectedBytes === null || download.expectedBytes === 0
    ? Math.floor(download.receivedBytes / UNSIZED_DOWNLOAD_STEP_BYTES)
    : Math.floor(
        (download.receivedBytes * DOWNLOAD_STEPS) / download.expectedBytes,
      )

const shownMeaningOf = (plugins: ReadonlyArray<ComputerPluginSetupEntry>) =>
  canonicalJson(
    plugins.map(({ download, ...entry }) =>
      download === undefined
        ? entry
        : { ...entry, downloadStep: downloadStep(download) },
    ),
  )

const recheckWantedFor = (pluginId: string) => recheckWanted.has(pluginId)

const retryDelay = (attempts: number) =>
  Math.min(FIRST_RETRY_MS * 2 ** attempts, LAST_RETRY_MS)

const nextDueAt = (held: ReadonlyMap<string, Held>) =>
  [...held.values()].reduce(
    (earliest, entry) =>
      entry.state === "failed" && entry.retryAt !== undefined
        ? Math.min(earliest, entry.retryAt)
        : entry.state === "ready" &&
            entry.checkedAt !== undefined &&
            recheckWantedFor(entry.pluginId)
          ? Math.min(earliest, entry.checkedAt + DUE_RECONCILE_SPACING_MILLIS)
          : earliest,
    NO_DUE_TIME,
  )

const decodeCheck = Schema.decodeUnknownEffect(CheckSchema)

const decodeDownload = Schema.decodeUnknownEffect(
  Schema.NullOr(
    Schema.Struct({
      receivedBytes: Schema.Number,
      expectedBytes: Schema.NullOr(Schema.Number),
    }),
  ),
)

const pluginStep = (
  target: Target,
  step: "check" | "run" | "remove" | "progress",
) =>
  Effect.gen(function* () {
    const host = yield* PluginArtifactHost
    if (host.runComputerSetup === undefined)
      return yield* new ComputerSetupError({
        message: "This Gateway does not run plugin setup.",
      })
    const source = sourceFromLoadedPlugin(target.plugin, {
      person: target.person,
      scope: null,
    })
    const response = yield* host.runComputerSetup({
      source,
      scopeKey: stablePluginArtifactScopeKey({
        scope: "owner",
        ownerPrincipal: personRef(target.person),
      }),
      step,
      context: yield* buildArtifactServiceContext({
        source,
        personId: target.person,
      }),
    })
    if (!response.ok)
      return yield* new ComputerSetupError({ message: response.error.message })
    return response.result
  })

const pluginCheck = (target: Target) =>
  pluginStep(target, "check").pipe(
    Effect.flatMap(decodeCheck),
    Effect.mapError(
      (cause) =>
        new ComputerSetupError({
          message:
            cause instanceof ComputerSetupError
              ? cause.message
              : `${nameOf(target.plugin)} could not check this computer.`,
        }),
    ),
  )

export const startComputerSetup = Effect.gen(function* () {
  const state = yield* ComputerSetup
  const loaded = yield* LoadedPlugins
  const attachments = yield* SpacePlaceAttachments
  const registry = yield* PlaceRegistry
  const placeDrivers = yield* Effect.serviceOption(PlaceDriverRegistry)
  const localComputer = yield* LocalComputerIdentity
  const database = yield* SqliteGatewayDatabase
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const publishSoon = Effect.gen(function* () {
    if (yield* Ref.getAndSet(state.publishPending, true)) return
    const provide = yield* Effect.context()
    yield* Effect.sleep(PUBLISH_SPACING).pipe(
      Effect.andThen(Ref.set(state.publishPending, false)),
      Effect.andThen(publishRows.pipe(Effect.provide(provide))),
      Effect.forkDetach,
    )
  })

  const crypto = yield* Crypto.Crypto
  const startedAs = yield* crypto.randomUUIDv4
  const lookedAgain = yield* Ref.make<ReadonlyMap<string, number>>(new Map())
  const lookAgainFor = (target: Target) =>
    Ref.get(lookedAgain).pipe(
      Effect.map((counts) =>
        !runsScripts(target.setup)
          ? undefined
          : `${startedAs}:${counts.get(target.plugin.pluginId) ?? 0}`,
      ),
    )
  const lookAgainNextTime = (pluginId: string) =>
    Ref.update(lookedAgain, (counts) =>
      new Map(counts).set(pluginId, (counts.get(pluginId) ?? 0) + 1),
    )
  const bindPacks = (target: Target) =>
    lookAgainFor(target).pipe(
      Effect.flatMap((lookAgain) =>
        bindProvisionedRuntimePacks({
          pluginId: target.plugin.pluginId,
          requirements: requirementsOf(target.plugin),
          ...(lookAgain === undefined ? {} : { lookAgain }),
        }),
      ),
    )

  const placeEntry = (target: Target, placeId: string) =>
    Effect.all([
      attachments.provisioning.entryOf(placeId),
      attachments.provisioning.updateAvailable(placeId),
    ]).pipe(
      Effect.map(([entry, updateAvailable]): Held | undefined => {
        if (entry === undefined) return undefined
        const row: Types.Mutable<Held> = {
          pluginId: target.plugin.pluginId,
          state:
            entry.state === "provisioning"
              ? "setting_up"
              : entry.state === "needs_setup"
                ? "needs_you"
                : entry.state,
        }
        if (entry.stage !== undefined) row.stage = entry.stage
        if (entry.download !== undefined) row.download = entry.download
        if (entry.message !== undefined) row.message = entry.message
        if (entry.administrator !== undefined)
          row.administrator = entry.administrator
        if (updateAvailable) row.updateAvailable = true
        return row
      }),
    )

  const provisionerFor = (target: Target) =>
    attachments.provisioning.provisioners.pipe(
      Effect.map((provisioners) =>
        provisioners.find(
          (provisioner) => provisioner.pluginId === target.plugin.pluginId,
        ),
      ),
    )

  const targets = Effect.gen(function* () {
    const owner = yield* attachments.hostOwner
    if (owner === null) return []
    const computer = yield* localComputer.current()
    const pinned = yield* loaded.accountPinsFor({
      person: owner.contextIdentityId,
      computer: { computerId: computer.computerId, kind: computerKind() },
    })
    return pinned.flatMap((entry): ReadonlyArray<Target> => {
      if (!("artifact" in entry)) return []
      const setup = entry.artifact.manifest.computerSetup
      if (setup === undefined) return []
      const place = entry.places.find((candidate) => candidate.account)
      return [
        {
          plugin: entry,
          setup,
          person: owner.contextIdentityId,
          computerId: computer.computerId,
          wanted: setupWantedOn({
            setupComputers: place?.setupComputers,
            newComputers: setup.newComputers,
            computerId: computer.computerId,
          }),
        },
      ]
    })
  })

  const announced = yield* Ref.make<string | null>(null)
  const noticed = yield* Ref.make<string | null>(null)
  const publishRows = Effect.gen(function* () {
    const owner = yield* attachments.hostOwner
    if (owner === null) return yield* Effect.void
    const held = [...(yield* Ref.get(state.held)).values()].map(publicEntry)
    const setUp = new Set(held.map((entry) => entry.pluginId))
    const rows = [
      ...held,
      ...(yield* networkOptionSetupEntries).filter(
        (entry) => !setUp.has(entry.pluginId),
      ),
    ].toSorted((left, right) =>
      compareCanonicalText(left.pluginId, right.pluginId),
    )
    yield* keepOwnPluginSetups(database, held)
    const shown = canonicalJson(rows)
    if ((yield* Ref.getAndSet(announced, shown)) !== shown)
      yield* announceComputerSetupChanged(owner.contextIdentityId)
    const meaning = shownMeaningOf(rows)
    if ((yield* Ref.getAndSet(noticed, meaning)) !== meaning)
      yield* noticeComputerStatusChanged({ plugins: true })
    return yield* Effect.void
  }).pipe(
    Effect.catchCause((cause) =>
      Effect.logWarning(
        "How this computer's plugins are set up was not kept or told to the person's other computers yet; the next change does it.",
        cause,
      ),
    ),
  )

  const heldChanged = yield* Queue.sliding<void>(1)
  const setEntry = (entry: Held) =>
    Ref.update(state.held, (current) =>
      new Map(current).set(entry.pluginId, entry),
    ).pipe(
      Effect.andThen(Queue.offer(heldChanged, undefined)),
      Effect.andThen(publishSoon),
    )

  const failedRuns = yield* Ref.make<ReadonlyMap<string, number>>(new Map())
  const forgetFailures = (pluginId: string) =>
    Ref.update(failedRuns, (runs) => {
      const next = new Map(runs)
      next.delete(pluginId)
      return next
    })

  const failed = (target: Target, message: string) =>
    Effect.gen(function* () {
      const pluginId = target.plugin.pluginId
      const previous = (yield* Ref.get(state.held)).get(pluginId)
      const runs = ((yield* Ref.get(failedRuns)).get(pluginId) ?? 0) + 1
      yield* Ref.update(failedRuns, (current) =>
        new Map(current).set(pluginId, runs),
      )
      const appliedDigest = previous?.appliedDigest
      if (previous?.state !== "failed" || previous.message !== message)
        yield* Effect.logWarning(
          `${nameOf(target.plugin)} could not be set up on this computer: ${message}`,
        )
      yield* setEntry({
        pluginId,
        state: "failed",
        message,
        retryAt: Date.now() + retryDelay(runs - 1),
        ...(appliedDigest === undefined ? {} : { appliedDigest }),
      })
    })

  const notSupported = (target: Target, digest: string, message: string) =>
    setEntry({
      pluginId: target.plugin.pluginId,
      state: "not_supported",
      message,
      appliedDigest: digest,
    })

  const safeSetupScriptName = (pluginId: string) =>
    /^[a-z0-9][a-z0-9._-]*$/iu.test(pluginId) && !pluginId.includes("..")
      ? Effect.succeed(pluginId)
      : Effect.fail(
          new ComputerSetupError({
            message: `Plugin id "${pluginId}" is not safe for a setup script filename.`,
          }),
        )

  const rootWithSudo = (input: {
    readonly target: Target
    readonly script: string
    readonly appliedDigest: string | undefined
  }) =>
    Effect.gen(function* () {
      const pluginId = yield* safeSetupScriptName(input.target.plugin.pluginId)
      const folderPath = path.join(
        outerRuntimeRoots(path).root,
        "computer-setup",
      )
      yield* fs.makeDirectory(folderPath, { recursive: true, mode: 0o700 })
      const file = path.join(folderPath, `${pluginId}.sh`)
      yield* fs.writeFileString(file, input.script)
      const finished = (run: {
        readonly exitCode: number
        readonly stderr: string
      }): SpooledRootStep =>
        run.exitCode === 0
          ? { kind: "applied" }
          : run.exitCode === COMPUTER_SETUP_NOT_SUPPORTED_EXIT_CODE
            ? {
                kind: "not_supported",
                message:
                  lastLine(run.stderr) ??
                  `${nameOf(input.target.plugin)} cannot run on this computer.`,
              }
            : {
                kind: "failed",
                message:
                  sudoFailure(run.stderr, (lines) => lines.at(-1)) ??
                  "The setup script failed on this computer.",
              }
      const passwordless = yield* sudo({
        arguments: ["-n", "true"],
        password: Option.none(),
      })
      if (passwordless.exitCode === 0)
        return finished(
          yield* sudo({
            arguments: ["-n", "--", "/bin/sh", file],
            password: Option.none(),
          }).pipe(state.rootLock.withPermits(1)),
        )
      let canSudo =
        passwordless.exitCode !== 127 && !sudoNotPermitted(passwordless.stderr)
      let refused = false
      for (;;) {
        const password = yield* Deferred.make<Redacted.Redacted>()
        yield* setEntry({
          pluginId,
          state: "needs_you",
          stage: "administrator",
          message: canSudo
            ? "This computer's administrator password is needed to finish setting this up."
            : "Run the setup command as root on this computer, then try again.",
          administrator: {
            command: ["sudo", "sh", file].map(shellQuote).join(" "),
            canSudo,
            refused,
          },
          password,
          ...(input.appliedDigest === undefined
            ? {}
            : { appliedDigest: input.appliedDigest }),
        })
        const entered = yield* Deferred.await(password)
        yield* setEntry({
          pluginId,
          state: "setting_up",
          stage: "administrator",
          ...(input.appliedDigest === undefined
            ? {}
            : { appliedDigest: input.appliedDigest }),
        })
        const ran = yield* sudo({
          arguments: ["-S", "-k", "-p", "", "--", "/bin/sh", file],
          password: Option.some(entered),
        }).pipe(state.rootLock.withPermits(1))
        if (ran.exitCode !== 0 && sudoRefusedPassword(ran.stderr)) {
          refused = true
          continue
        }
        if (ran.exitCode !== 0 && sudoNotPermitted(ran.stderr)) {
          canSudo = false
          refused = false
          continue
        }
        return finished(ran)
      }
    })

  const rootStep = (input: {
    readonly target: Target
    readonly script: string
    readonly appliedDigest: string | undefined
    readonly runAgain: boolean
  }) =>
    Effect.gen(function* () {
      const spool = yield* computerSetupSpool
      if (Option.isSome(spool))
        return yield* spoolRootStep({
          spool: spool.value,
          name: input.target.plugin.pluginId,
          request: input.script,
          runAgain: input.runAgain,
        })
      return yield* rootWithSudo(input)
    })

  const accountStep = (input: {
    readonly target: Target
    readonly script: string
  }) =>
    Effect.gen(function* () {
      const pluginId = yield* safeSetupScriptName(input.target.plugin.pluginId)
      const folderPath = path.join(
        outerRuntimeRoots(path).root,
        "computer-setup",
      )
      yield* fs.makeDirectory(folderPath, { recursive: true, mode: 0o700 })
      const file = path.join(folderPath, `${pluginId}.own.sh`)
      yield* fs.writeFileString(file, input.script)
      const ran = yield* runAccountStep(file)
      const outcome: AccountStepOutcome =
        ran.exitCode === 0
          ? { kind: "applied", note: lastLine(ran.stdout) }
          : ran.exitCode === COMPUTER_SETUP_ROOT_NEEDED_EXIT_CODE
            ? { kind: "root_needed" }
            : ran.exitCode === COMPUTER_SETUP_NOT_SUPPORTED_EXIT_CODE
              ? {
                  kind: "not_supported",
                  message:
                    lastLine(ran.stderr) ??
                    `${nameOf(input.target.plugin)} cannot run on this computer.`,
                }
              : {
                  kind: "failed",
                  message:
                    lastLine(ran.stderr) ??
                    "The setup script failed on this computer.",
                }
      return outcome
    })

  const syncPlace = (target: Target, placeId: string) =>
    placeEntry(target, placeId).pipe(
      Effect.flatMap((entry) =>
        entry === undefined ? Effect.void : setEntry(entry),
      ),
    )

  const syncPlaces = Effect.gen(function* () {
    for (const target of yield* targets) {
      const provisioner = yield* provisionerFor(target)
      if (provisioner !== undefined)
        yield* syncPlace(target, provisioner.place.placeId)
    }
  })

  const landPacks = (target: Target, appliedDigest: string | undefined) =>
    Effect.gen(function* () {
      const pluginId = target.plugin.pluginId
      const requirements = requirementsOf(target.plugin)
      if (requirements.length === 0) return null
      const forPacks = pluginForPacks(target.plugin)
      const services = yield* runtimePackLandingServices
      const report = (
        download: {
          readonly receivedBytes: number
          readonly expectedBytes: number | null
        },
        interrupted: string | undefined,
      ) =>
        Effect.suspend(() => {
          const entry: Types.Mutable<Held> = {
            pluginId,
            state: "setting_up",
            stage: "download",
            download: {
              receivedBytes: download.receivedBytes,
              expectedBytes: download.expectedBytes,
            },
          }
          if (interrupted !== undefined) entry.message = interrupted
          if (appliedDigest !== undefined) entry.appliedDigest = appliedDigest
          return setEntry(entry)
        })
      const reporting = yield* Effect.context()
      if (yield* bindPacks(target)) return null
      let landed = yield* pluginRuntimePackStatus({
        services,
        plugin: forPacks,
      })
      if (!landed.available && !landed.acquiring) {
        const refused = yield* landPluginRuntimePacks({
          services,
          plugin: forPacks,
          progress: (landing, interrupted) =>
            report(landing, interrupted).pipe(Effect.provide(reporting)),
        }).pipe(Effect.orElseSucceed(() => null))
        if (refused !== null) return refused
        yield* bindProvisionedRuntimePacks({ pluginId, requirements })
        landed = yield* pluginRuntimePackStatus({ services, plugin: forPacks })
      }
      for (let quiet = 0; !landed.available && quiet < DOWNLOAD_QUIET_LIMIT; ) {
        if (landed.acquiring) {
          quiet = 0
          yield* report(
            {
              receivedBytes: landed.receivedBytes,
              expectedBytes: landed.expectedBytes,
            },
            landed.interrupted,
          )
        } else quiet += 1
        yield* Effect.sleep("1 second")
        landed = yield* pluginRuntimePackStatus({ services, plugin: forPacks })
      }
      if (!landed.available)
        return (
          landed.message ??
          `${nameOf(target.plugin)} could not be downloaded to this computer.`
        )
      yield* bindProvisionedRuntimePacks({ pluginId, requirements })
      return null
    })

  const finishedReady = (input: {
    readonly target: Target
    readonly updateAvailable: boolean
    readonly appliedDigest: string
    readonly note: string | undefined
  }) =>
    Effect.suspend(() => {
      const entry: Types.Mutable<Held> = {
        pluginId: input.target.plugin.pluginId,
        state: "ready",
        appliedDigest: input.appliedDigest,
        checkedAt: Date.now(),
      }
      if (input.note !== undefined) entry.message = input.note
      if (input.updateAvailable) entry.updateAvailable = true
      return forgetFailures(input.target.plugin.pluginId).pipe(
        Effect.andThen(setEntry(entry)),
      )
    })

  const rootAsksNobody = Effect.gen(function* () {
    if (Option.isSome(yield* computerSetupSpool)) return true
    const passwordless = yield* sudo({
      arguments: ["-n", "true"],
      password: Option.none(),
    })
    return passwordless.exitCode === 0
  })

  const recordedEntry = (target: Target) =>
    Effect.gen(function* () {
      const held = (yield* Ref.get(state.held)).get(target.plugin.pluginId)
      if (held !== undefined) return held
      const kept = yield* readOwnPluginSetups(database).pipe(
        Effect.orElseSucceed(() => []),
      )
      return kept.find((plugin) => plugin.pluginId === target.plugin.pluginId)
    })

  const runGeneric = (target: Target, reason: RunReason) =>
    Effect.gen(function* () {
      const pluginId = target.plugin.pluginId
      const platform = platformOf(target.setup)
      const digest = yield* stepsDigest(target)
      const prior = yield* recordedEntry(target)
      const applied = prior?.appliedDigest
      const progress = applied === undefined ? {} : { appliedDigest: applied }
      if (reason === "pass" && prior?.state === "ready" && applied === digest)
        yield* setEntry({ ...prior, checkedAt: Date.now() })
      else yield* setEntry({ pluginId, state: "setting_up", ...progress })
      const requirements = requirementsOf(target.plugin)
      if (reason !== "pass") yield* lookAgainNextTime(pluginId)
      const packsHere = requirements.length === 0 || (yield* bindPacks(target))
      const checked: Check | undefined =
        target.setup.checks === true && packsHere
          ? yield* pluginCheck(target)
          : undefined
      if (checked?.state === "not_supported")
        return yield* notSupported(target, digest, checked.reason)
      const rootScript = platform?.rootScript
      const userScript = platform?.userScript
      const keptNote =
        prior?.state === "ready" && applied === digest
          ? prior.message
          : undefined
      const noteNow = (kept: string | undefined) =>
        kept !== undefined || userScript === undefined
          ? Effect.succeed(kept)
          : accountStep({ target, script: userScript }).pipe(
              Effect.map((own) =>
                own.kind === "applied" ? own.note : undefined,
              ),
            )
      if (
        checked?.state === "ready" &&
        (!runsScripts(target.setup) ||
          applied === digest ||
          reason === "ran_by_hand")
      )
        return yield* finishedReady({
          target,
          updateAvailable: false,
          appliedDigest: digest,
          note: yield* noteNow(keptNote),
        })
      const scriptsNeeded =
        runsScripts(target.setup) &&
        (target.setup.checks === true
          ? checked === undefined ||
            checked.state === "ready" ||
            checked.root === true
          : applied !== digest)
      let note: string | undefined = undefined
      let rootAsked = rootScript !== undefined && userScript === undefined
      if (scriptsNeeded && userScript !== undefined) {
        yield* setEntry({ pluginId, state: "setting_up", ...progress })
        const own = yield* accountStep({ target, script: userScript })
        if (own.kind === "not_supported")
          return yield* notSupported(target, digest, own.message)
        if (own.kind === "failed") return yield* failed(target, own.message)
        if (own.kind === "applied") {
          note = own.note
          yield* lookAgainNextTime(pluginId)
        }
        if (own.kind === "root_needed" && rootScript === undefined)
          return yield* failed(
            target,
            `${nameOf(target.plugin)} asked for a root step it does not have.`,
          )
        rootAsked = own.kind === "root_needed"
      }
      const rootNeeded = scriptsNeeded && rootAsked
      if (rootNeeded && rootScript !== undefined) {
        if (
          checked?.state === "ready" &&
          reason === "pass" &&
          !(yield* rootAsksNobody)
        )
          return yield* finishedReady({
            target,
            updateAvailable: true,
            appliedDigest: applied ?? digest,
            note: prior?.state === "ready" ? prior.message : undefined,
          })
        yield* setEntry({
          pluginId,
          state: "setting_up",
          stage: "administrator",
          ...progress,
        })
        const outcome = yield* rootStep({
          target,
          script: rootScript,
          appliedDigest: applied,
          runAgain: target.setup.checks === true || reason !== "pass",
        })
        if (outcome.kind === "not_supported")
          return yield* notSupported(target, digest, outcome.message)
        if (outcome.kind === "failed")
          return yield* failed(target, outcome.message)
        yield* lookAgainNextTime(pluginId)
        if (userScript !== undefined) {
          const after = yield* accountStep({ target, script: userScript })
          if (after.kind === "not_supported")
            return yield* notSupported(target, digest, after.message)
          if (after.kind === "failed")
            return yield* failed(target, after.message)
          if (after.kind === "root_needed")
            return yield* failed(
              target,
              `${nameOf(target.plugin)}'s root step finished, and its own step still asks for it.`,
            )
          note = after.note
        }
      }
      const refused = yield* landPacks(target, applied)
      if (refused !== null) return yield* failed(target, refused)
      if (target.setup.runs === true && checked?.state !== "ready") {
        const stepProgress = Effect.sleep("1 second").pipe(
          Effect.andThen(pluginStep(target, "progress")),
          Effect.flatMap(decodeDownload),
          Effect.orElseSucceed(() => null),
          Effect.flatMap((download) =>
            setEntry({
              pluginId,
              state: "setting_up",
              ...(download === null
                ? { stage: "plugin" as const }
                : { stage: "download" as const, download }),
              ...progress,
            }),
          ),
          Effect.forever,
        )
        yield* setEntry({
          pluginId,
          state: "setting_up",
          stage: "plugin",
          ...progress,
        })
        yield* pluginStep(target, "run").pipe(Effect.raceFirst(stepProgress))
      }
      if (target.setup.checks === true) {
        let after = yield* pluginCheck(target)
        for (
          let attempt = 1;
          after.state === "needed" && attempt < READY_WAIT_ATTEMPTS;
          attempt += 1
        ) {
          yield* Effect.sleep("1 second")
          after = yield* pluginCheck(target)
        }
        if (after.state === "not_supported")
          return yield* notSupported(target, digest, after.reason)
        if (after.state === "needed")
          return yield* failed(
            target,
            after.reason ??
              `${nameOf(target.plugin)} is not set up on this computer yet.`,
          )
      }
      const scriptsRan =
        rootNeeded || (scriptsNeeded && userScript !== undefined)
      const staysBehind =
        !scriptsRan &&
        runsScripts(target.setup) &&
        applied !== undefined &&
        applied !== digest
      return yield* finishedReady({
        target,
        updateAvailable: staysBehind,
        appliedDigest: staysBehind ? applied : digest,
        note: yield* noteNow(
          note ??
            (scriptsRan || prior?.state !== "ready"
              ? undefined
              : prior.message),
        ),
      })
    }).pipe(
      Effect.catchCause((cause) =>
        Cause.hasInterruptsOnly(cause)
          ? Effect.interrupt
          : failed(
              target,
              cause.reasons.flatMap((reason) =>
                reason._tag === "Fail" &&
                reason.error instanceof ComputerSetupError
                  ? [reason.error.message]
                  : [],
              )[0] ??
                `${nameOf(target.plugin)} could not be set up on this computer.`,
            ),
      ),
    )

  const removeHere = (target: Target) =>
    Effect.gen(function* () {
      const pluginId = target.plugin.pluginId
      yield* FiberMap.remove(state.runs, pluginId)
      if (target.setup.checks === true || target.setup.runs === true)
        yield* pluginStep(target, "remove").pipe(Effect.ignore)
      const removeScript = platformOf(target.setup)?.userRemoveScript
      if (removeScript !== undefined && target.plugin.product) {
        const safePluginId = yield* safeSetupScriptName(pluginId)
        const folderPath = path.join(
          outerRuntimeRoots(path).root,
          "computer-setup",
        )
        yield* fs.makeDirectory(folderPath, { recursive: true, mode: 0o700 })
        const file = path.join(folderPath, `${safePluginId}.own-remove.sh`)
        yield* fs.writeFileString(file, removeScript)
        const ran = yield* runAccountStep(file)
        if (ran.exitCode !== 0)
          yield* Effect.logWarning(
            `${nameOf(target.plugin)} could not take what it installed off this computer: ${lastLine(ran.stderr) ?? `its removal step exited with ${ran.exitCode}`}`,
          )
      }
      const requirements = requirementsOf(target.plugin)
      if (requirements.length > 0)
        yield* releaseProvisionedRuntimePacks({ pluginId, requirements })
    }).pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning(
          "A plugin's files could not be taken off this computer.",
          cause,
        ),
      ),
    )

  const consider = (target: Target, attached: ReadonlySet<string>) =>
    Effect.gen(function* () {
      const pluginId = target.plugin.pluginId
      const refusal =
        setupRefusalHere({
          setup: target.setup,
          displayName: nameOf(target.plugin),
        }) ?? (yield* provisionerRefusalHere(pluginId))
      if (refusal !== undefined)
        return yield* setEntry({
          pluginId,
          state: "not_supported",
          message: refusal,
        })
      const provisioner = yield* provisionerFor(target)
      if (provisioner !== undefined) {
        const placeId = provisioner.place.placeId
        const denied = yield* attachments.managedDenial({ placeId })
        if (denied !== undefined)
          return yield* setEntry({
            pluginId,
            state: "not_supported",
            message: denied,
          })
        if (target.wanted || attached.has(placeId)) {
          yield* attachments.provisioning.ensure(placeId)
          return yield* syncPlace(target, placeId)
        }
        if ((yield* attachments.provisioning.entryOf(placeId)) !== undefined)
          yield* attachments.provisioning.forget(placeId)
        return yield* setEntry({ pluginId, state: "not_set_up" })
      }
      if (providesPlaces(target.plugin))
        return yield* setEntry({ pluginId, state: "not_set_up" })
      if (runsScripts(target.setup) && !target.plugin.product)
        return yield* setEntry({
          pluginId,
          state: "not_supported",
          message:
            platformOf(target.setup)?.rootScript === undefined
              ? `${nameOf(target.plugin)} did not come with Outer or its marketplace, so it does not run its setup on this computer.`
              : `${nameOf(target.plugin)} did not come with Outer or its marketplace, so it does not run as root on this computer.`,
        })
      const prior = yield* recordedEntry(target)
      if (!target.wanted) {
        if (prior !== undefined && prior.state !== "not_set_up")
          yield* removeHere(target)
        return prior?.state === "not_set_up"
          ? yield* Effect.void
          : yield* setEntry({ pluginId, state: "not_set_up" })
      }
      if (yield* FiberMap.has(state.runs, pluginId)) return yield* Effect.void
      const held = (yield* Ref.get(state.held)).get(pluginId)
      const digest = yield* stepsDigest(target)
      if (
        held === undefined &&
        prior?.state === "not_supported" &&
        prior.appliedDigest === digest
      )
        return yield* setEntry(prior)
      const now = Date.now()
      const settled =
        held?.state === "needs_you" ||
        (held?.state === "not_supported" && held.appliedDigest === digest) ||
        (held?.state === "failed" && now < (held.retryAt ?? 0)) ||
        (held?.state === "ready" &&
          (!recheckWantedFor(pluginId) ||
            now < (held.checkedAt ?? 0) + DUE_RECONCILE_SPACING_MILLIS) &&
          held.appliedDigest !== undefined &&
          (held.appliedDigest === digest || held.updateAvailable === true))
      if (settled) return yield* Effect.void
      recheckWanted.delete(pluginId)
      yield* FiberMap.run(state.runs, pluginId, runGeneric(target, "pass"), {
        onlyIfMissing: true,
      })
      return yield* Effect.void
    })

  const reconcileWith = Effect.gen(function* () {
    const listed = yield* targets
    const attached = yield* attachedPlacesHere
    if (recheckWanted.delete("*"))
      for (const target of listed) recheckWanted.add(target.plugin.pluginId)
    for (const target of listed) yield* consider(target, attached)
    const pinned = new Set(listed.map((target) => target.plugin.pluginId))
    const current = yield* Ref.get(state.held)
    const gone = [...current.keys()].filter((pluginId) => !pinned.has(pluginId))
    if (gone.length > 0) {
      yield* Effect.forEach(
        gone,
        (pluginId) => FiberMap.remove(state.runs, pluginId),
        { discard: true },
      )
      yield* Ref.update(state.held, (entries) => {
        const next = new Map(entries)
        for (const pluginId of gone) next.delete(pluginId)
        return next
      })
    }
    yield* publishSoon
  }).pipe(
    Effect.catchCause((cause) =>
      Effect.logWarning("This computer's plugins were not set up.", cause),
    ),
  )

  const retryWith = (pluginId: string) =>
    Effect.gen(function* () {
      const target = (yield* targets).find(
        (candidate) => candidate.plugin.pluginId === pluginId,
      )
      if (target === undefined) return yield* Effect.void
      const refusal =
        setupRefusalHere({
          setup: target.setup,
          displayName: nameOf(target.plugin),
        }) ?? (yield* provisionerRefusalHere(pluginId))
      if (refusal !== undefined)
        return yield* setEntry({
          pluginId,
          state: "not_supported",
          message: refusal,
        })
      const provisioner = yield* provisionerFor(target)
      if (provisioner !== undefined) {
        const denied = yield* attachments.managedDenial({
          placeId: provisioner.place.placeId,
        })
        if (denied !== undefined)
          return yield* setEntry({
            pluginId,
            state: "not_supported",
            message: denied,
          })
        return yield* attachments.provisioning.restart(
          provisioner.place.placeId,
        )
      }
      if (providesPlaces(target.plugin)) return yield* Effect.void
      if (runsScripts(target.setup) && !target.plugin.product)
        return yield* setEntry({
          pluginId,
          state: "not_supported",
          message:
            platformOf(target.setup)?.rootScript === undefined
              ? `${nameOf(target.plugin)} did not come with Outer or its marketplace, so it does not run its setup on this computer.`
              : `${nameOf(target.plugin)} did not come with Outer or its marketplace, so it does not run as root on this computer.`,
        })
      if (!target.wanted) return yield* Effect.void
      const ranByHand =
        (yield* Ref.get(state.held)).get(pluginId)?.state === "needs_you"
      yield* forgetFailures(pluginId)
      yield* FiberMap.remove(state.runs, pluginId)
      yield* FiberMap.run(
        state.runs,
        pluginId,
        runGeneric(target, ranByHand ? "ran_by_hand" : "update"),
      )
      return yield* Effect.void
    }).pipe(
      Effect.catchCause((cause) =>
        Cause.hasInterruptsOnly(cause)
          ? Effect.interrupt
          : Effect.logWarning("A plugin's setup was not started again.", cause),
      ),
      Effect.asVoid,
    )

  const services = withoutSqliteTransaction(
    yield* Effect.context<
      | Effect.Services<typeof reconcileWith>
      | Effect.Services<ReturnType<typeof retryWith>>
    >(),
    database,
  )
  const reconcile = reconcileWith.pipe(Effect.provide(services))
  const retry = (pluginId: string) =>
    retryWith(pluginId).pipe(Effect.provide(services))

  yield* Ref.set(state.runner, Option.some({ retry, reconcile }))
  const wake = yield* Queue.sliding<void>(1)
  const recheckListener = () => {
    Queue.offerUnsafe(wake, undefined)
    Queue.offerUnsafe(heldChanged, undefined)
  }
  yield* Effect.acquireRelease(
    Effect.sync(() => recheckListeners.add(recheckListener)),
    () => Effect.sync(() => recheckListeners.delete(recheckListener)),
  )
  const inputs = yield* watchTableWrites(database, SETUP_INPUT_TABLES)
  yield* inputs
    .wait(NO_DUE_TIME)
    .pipe(
      Effect.andThen(Queue.offer(wake, undefined)),
      Effect.forever,
      Effect.forkScoped,
    )
  const rules = yield* spaceRulesChanges(database)
  yield* rules.next.pipe(
    Effect.andThen(Queue.offer(wake, undefined)),
    Effect.forever,
    Effect.forkScoped,
  )
  yield* Effect.gen(function* () {
    const dueAt = nextDueAt(yield* Ref.get(state.held))
    const now = yield* Clock.currentTimeMillis
    if (dueAt > now)
      return yield* Number.isFinite(dueAt)
        ? Effect.raceFirst(
            Queue.take(heldChanged),
            Effect.sleep(Duration.millis(dueAt - now)),
          )
        : Queue.take(heldChanged)
    yield* Queue.offer(wake, undefined)
    return yield* Effect.sleep(Duration.millis(DUE_RECONCILE_SPACING_MILLIS))
  }).pipe(Effect.forever, Effect.forkScoped)
  const networkChanges = yield* networkOptionsChanges
  if (Option.isSome(networkChanges))
    yield* Stream.fromPubSub(networkChanges.value).pipe(
      Stream.runForEach(() => publishSoon),
      Effect.forkScoped,
    )
  const ownPlaces = yield* openOwnPlaceChanges(database)
  yield* Stream.make(undefined).pipe(
    Stream.merge(loaded.changes),
    Stream.merge(
      registry.changes.pipe(
        Stream.filter((registrations) =>
          registrations.some(
            (registration) => registration.pluginId !== undefined,
          ),
        ),
      ),
    ),
    Stream.merge(Stream.fromPubSub(ownPlaces)),
    Stream.merge(
      Option.isSome(placeDrivers)
        ? placeDrivers.value.loadedChanges
        : Stream.empty,
    ),
    Stream.merge(Stream.fromQueue(wake)),
    Stream.runForEach(() => reconcile),
    Effect.forkScoped,
  )
  yield* attachments.provisioning.changes.pipe(
    Stream.runForEach(() =>
      syncPlaces.pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning(
            "A computer's place setup was not shown on its plugin.",
            cause,
          ),
        ),
        Effect.provide(services),
      ),
    ),
    Effect.forkScoped,
  )
})
