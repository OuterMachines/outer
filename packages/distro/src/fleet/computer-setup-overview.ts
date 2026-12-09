import {
  COMPUTER_SETUP_SCHEMA_VERSION,
  type ComputerPluginSetupEntry,
  type ComputerSetupChangeInput,
  type ComputerSetupOverview,
  type ComputerSetupPlugin,
  type ComputerSetupRow,
  type PluginComputerSetup,
} from "@outer/gate/contracts/computer-setup"
import { personRef } from "@outer/gate/contracts/context-identity"
import { Data, Duration, Effect, Option, Redacted, type Types } from "effect"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import {
  type ComputerPlaces,
  readComputerPlaces,
} from "#outer/execution-host/computer-places"
import { attachedPlacesHere } from "#outer/execution-host/place-provisioning-startup"
import { SpacePlaceAttachments } from "#outer/execution-host/space-place-attachments"
import { askComputerService } from "#outer/fleet/computer-services"
import { ComputerAway } from "#outer/lead/computer-away"
import { ComputerSetup, setupWantedOn } from "#outer/fleet/computer-setup"
import { setupRefusalOn } from "#outer/plugins/computer-support"
import { announceComputerSetupChanged } from "#outer/fleet/computer-setup-records"
import {
  askComputerStatus,
  type ComputerStatusRead,
} from "#outer/fleet/computer-status"
import { ProductDistributionService } from "#outer/distribution/product-distribution"
import { changeNetworkOptionOfComputer } from "#outer/network-options/peer"
import {
  networkOptionAccountWants,
  networkOptionSetupEntries,
} from "#outer/network-options/service"
import { namingComputer } from "#outer/computers/computer-wording"
import { LocalComputerIdentity } from "#outer/computers/local-computer-identity"
import { OuterComputerPairingRepository } from "#outer/computers/pairing-repository"
import { computerKind } from "#outer/plugins/loaded-plugins"
import { LoadedPlugins } from "#outer/plugins/loaded-plugins-service"
import { ProductPluginLifecycleService } from "#outer/plugins/product-plugins"
import { AccountSettingsReader } from "#outer/users/account-files"

export class ComputerSetupChangeRefused extends Data.TaggedError(
  "ComputerSetupChangeRefused",
)<{ readonly message: string }> {}

const refuse = (message: string) => new ComputerSetupChangeRefused({ message })

const computersOf = (personId: string) =>
  Effect.gen(function* () {
    const pairs = yield* OuterComputerPairingRepository
    const computer = yield* (yield* LocalComputerIdentity).current()
    const attachments = yield* SpacePlaceAttachments
    const owner = yield* attachments.hostOwner
    const named = (yield* attachments.computers).find(
      (listed) => listed.computerId === computer.computerId,
    )
    const paired = (yield* pairs.listActivePairedComputers({ personId })).map(
      (pair) => ({
        computerId: pair.peer.computerId,
        name: pair.peer.displayName,
        thisComputer: false,
      }),
    )
    return owner?.contextIdentityId === personId
      ? [
          {
            computerId: computer.computerId,
            name: named?.name ?? "This computer",
            thisComputer: true,
          },
          ...paired,
        ]
      : paired
  })

export const reachableComputers = (
  computerIds: ReadonlyArray<string>,
  personId?: string,
) =>
  Effect.gen(function* () {
    const availability = yield* Effect.serviceOption(ComputerAway)
    if (Option.isNone(availability)) return new Set<string>()
    const online = new Set<string>()
    for (const id of computerIds) {
      const seen = yield* availability.value.judged(id, personId)
      if (seen.heard && seen.ready) online.add(id)
    }
    return online
  })

const rowFor = (input: {
  readonly computer: {
    readonly computerId: string
    readonly name: string
    readonly thisComputer: boolean
  }
  readonly online: boolean
  readonly wanted: boolean
  readonly entry: ComputerPluginSetupEntry | undefined
  readonly unknown: string | undefined
}): ComputerSetupRow => {
  const row: Types.Mutable<ComputerSetupRow> = {
    ...input.computer,
    online: input.online,
    wanted: input.wanted,
    reported: input.entry !== undefined,
    state: input.entry?.state ?? "not_set_up",
  }
  if (input.unknown !== undefined) row.message = input.unknown
  const entry = input.entry
  if (entry?.stage !== undefined) row.stage = entry.stage
  if (entry?.download !== undefined) row.download = entry.download
  if (entry?.message !== undefined)
    row.message = input.computer.thisComputer
      ? entry.message
      : namingComputer(entry.message, input.computer.name)
  if (entry?.updateAvailable !== undefined)
    row.updateAvailable = entry.updateAvailable
  if (entry?.administrator !== undefined)
    row.administrator = {
      command: entry.administrator.command,
      canEnterPassword: entry.administrator.canSudo,
      passwordRefused: entry.administrator.refused,
    }
  return row
}

export const livePluginSetups = (input: {
  readonly personId: string
  readonly computers: ReadonlyArray<{
    readonly computerId: string
    readonly name: string
  }>
}) =>
  Effect.forEach(
    input.computers,
    (computer) =>
      askComputerStatus({
        personId: input.personId,
        computerId: computer.computerId,
        name: computer.name,
        ask: { plugins: true },
      }).pipe(Effect.map((read) => [computer.computerId, read] as const)),
    { concurrency: "unbounded" },
  ).pipe(Effect.map((reads) => new Map<string, ComputerStatusRead>(reads)))

const reportedOf = (reads: ReadonlyMap<string, ComputerStatusRead>) =>
  new Map(
    [...reads].flatMap(([computerId, read]) =>
      read.kind === "status" && read.status.plugins !== undefined
        ? [[computerId, read.status.plugins] as const]
        : [],
    ),
  )

const systemsOf = (personId: string) =>
  Effect.gen(function* () {
    const database = yield* Effect.serviceOption(SqliteGatewayDatabase)
    if (Option.isNone(database))
      return new Map<string, ComputerPlaces["system"]>()
    const computers = yield* readComputerPlaces({
      database: database.value,
      person: personRef(personId),
    }).pipe(Effect.orElseSucceed(() => []))
    return new Map(
      computers.map(
        (computer) => [computer.computerId, computer.system] as const,
      ),
    )
  })

const judgedEntry = (input: {
  readonly pluginId: string
  readonly setup: PluginComputerSetup
  readonly displayName: string
  readonly system:
    | {
        readonly os?: "linux" | "macos" | "windows"
        readonly arch?: string
      }
    | undefined
  readonly reported: ComputerPluginSetupEntry | undefined
}): ComputerPluginSetupEntry | undefined => {
  const os = input.system?.os
  if (
    os === undefined ||
    (input.reported !== undefined && input.reported.state !== "not_set_up")
  )
    return input.reported
  const message = setupRefusalOn({
    setup: input.setup,
    displayName: input.displayName,
    os,
    arch: input.system?.arch,
  })
  return message === undefined
    ? input.reported
    : { pluginId: input.pluginId, state: "not_supported", message }
}

const unknownOf = (reads: ReadonlyMap<string, ComputerStatusRead>) =>
  new Map(
    [...reads].flatMap(([computerId, read]) =>
      read.kind === "unknown" ? [[computerId, read.message] as const] : [],
    ),
  )

export function computerSetupOverview(input: { readonly personId: string }) {
  return Effect.gen(function* () {
    const loaded = yield* LoadedPlugins
    const setup = yield* ComputerSetup
    const computers = yield* computersOf(input.personId)
    const others = computers.filter((computer) => !computer.thisComputer)
    const reachable = yield* reachableComputers(
      others.map((computer) => computer.computerId),
      input.personId,
    )
    const reads = yield* livePluginSetups({
      personId: input.personId,
      computers: others,
    })
    const reported = reportedOf(reads)
    const unknown = unknownOf(reads)
    const here = yield* setup.entries
    const systems = yield* systemsOf(input.personId)
    const pinned = yield* loaded.accountPinsFor({ person: input.personId })
    const plugins = pinned.flatMap((entry) => {
      if (!("artifact" in entry)) return []
      const declared = entry.artifact.manifest.computerSetup
      if (declared === undefined) return []
      const place = entry.places.find((candidate) => candidate.account)
      const rows = computers.map((computer) =>
        rowFor({
          computer,
          online: computer.thisComputer || reachable.has(computer.computerId),
          wanted: setupWantedOn({
            setupComputers: place?.setupComputers,
            newComputers: declared.newComputers,
            computerId: computer.computerId,
          }),
          entry: judgedEntry({
            pluginId: entry.pluginId,
            setup: declared,
            displayName: entry.artifact.manifest.displayName,
            system: computer.thisComputer
              ? {
                  os: computerKind() === "mac" ? "macos" : "linux",
                  arch: process.arch,
                }
              : systems.get(computer.computerId),
            reported: (computer.thisComputer
              ? here
              : (reported.get(computer.computerId) ?? [])
            ).find((row) => row.pluginId === entry.pluginId),
          }),
          unknown: unknown.get(computer.computerId),
        }),
      )
      return [
        {
          pluginId: entry.pluginId,
          displayName: entry.artifact.manifest.displayName,
          summary: declared.summary,
          ...(declared.bytes === undefined ? {} : { bytes: declared.bytes }),
          everyComputer:
            place?.setupComputers === "every" ||
            (place?.setupComputers === undefined &&
              declared.newComputers === "automatic"),
          computers: rows,
        },
      ]
    })
    const networkPlugins = yield* networkOptionPlugins({
      personId: input.personId,
      computers,
      reachable,
      reported,
      unknown,
    })
    const listed = new Set(plugins.map((plugin) => plugin.pluginId))
    return {
      plugins: [
        ...plugins,
        ...networkPlugins.filter((plugin) => !listed.has(plugin.pluginId)),
      ],
    } satisfies ComputerSetupOverview
  })
}

type NetworkOptionPlugin = {
  readonly pluginId: string
  readonly displayName: string
  readonly summary: string
  readonly onByDefault: boolean
}

const networkOptionPluginsListed = Effect.gen(function* () {
  const distribution = yield* Effect.serviceOption(ProductDistributionService)
  if (Option.isNone(distribution)) return []
  return distribution.value.plugins.flatMap(
    (plugin): ReadonlyArray<NetworkOptionPlugin> => {
      const declaration = plugin.pluginJson.networkOption
      if (!plugin.isDefault || declaration === undefined) return []
      return [
        {
          pluginId: plugin.pluginJson.id,
          displayName: plugin.pluginJson.displayName ?? declaration.label,
          summary: declaration.summary,
          onByDefault: declaration.onByDefault,
        },
      ]
    },
  )
})

const accountPluginSettings = (personId: string) =>
  Effect.gen(function* () {
    const reader = yield* Effect.serviceOption(AccountSettingsReader)
    if (Option.isNone(reader)) return {}
    const settings = yield* reader.value
      .settingsFor(personId)
      .pipe(Effect.orElseSucceed(() => null))
    return settings?.plugins ?? {}
  })

const isOn = (entry: ComputerPluginSetupEntry) =>
  entry.state !== "not_set_up" && entry.state !== "not_supported"

function networkOptionPlugins(input: {
  readonly personId: string
  readonly computers: ReadonlyArray<{
    readonly computerId: string
    readonly name: string
    readonly thisComputer: boolean
  }>
  readonly reachable: ReadonlySet<string>
  readonly reported: ReadonlyMap<
    string,
    ReadonlyArray<ComputerPluginSetupEntry>
  >
  readonly unknown: ReadonlyMap<string, string>
}) {
  return Effect.gen(function* () {
    const listed = yield* networkOptionPluginsListed
    if (listed.length === 0) return []
    const here = yield* networkOptionSetupEntries
    const settings = yield* accountPluginSettings(input.personId)
    return listed.map((plugin) => {
      const setupComputers = settings[plugin.pluginId]?.setupComputers
      const rows = input.computers.map((computer) => {
        const entry = (
          computer.thisComputer
            ? here
            : (input.reported.get(computer.computerId) ?? [])
        ).find((row) => row.pluginId === plugin.pluginId)
        return rowFor({
          computer,
          online:
            computer.thisComputer || input.reachable.has(computer.computerId),
          wanted:
            entry === undefined
              ? (networkOptionAccountWants(
                  setupComputers,
                  computer.computerId,
                ) ?? plugin.onByDefault)
              : isOn(entry),
          entry,
          unknown: input.unknown.get(computer.computerId),
        })
      })
      return {
        pluginId: plugin.pluginId,
        displayName: plugin.displayName,
        summary: plugin.summary,
        everyComputer:
          setupComputers === "every" ||
          (setupComputers === undefined && plugin.onByDefault),
        computers: rows,
      } satisfies ComputerSetupPlugin
    })
  })
}

const isNetworkOptionPlugin = (pluginId: string) =>
  networkOptionPluginsListed.pipe(
    Effect.map((listed) =>
      listed.some((plugin) => plugin.pluginId === pluginId),
    ),
  )

const changeNetworkOptionSetup = (input: {
  readonly personId: string
  readonly plugin: ComputerSetupPlugin
  readonly input: ComputerSetupChangeInput
}) =>
  Effect.gen(function* () {
    const change = input.input
    if (!("computerId" in change)) {
      yield* (yield* ProductPluginLifecycleService).setSetupComputers({
        personId: input.personId,
        pluginId: input.plugin.pluginId,
        setupComputers:
          change.action === "every_computer"
            ? "every"
            : input.plugin.computers
                .filter((row) => row.wanted)
                .map((row) => row.computerId),
      })
      return yield* announceComputerSetupChanged(input.personId)
    }
    const computer = input.plugin.computers.find(
      (row) => row.computerId === change.computerId,
    )
    if (computer === undefined)
      return yield* refuse("That is not one of your computers.")
    if (change.action === "retry" && computer.state !== "failed")
      return yield* Effect.void
    yield* changeNetworkOptionOfComputer({
      personId: input.personId,
      computerId: change.computerId,
      optionId: input.plugin.pluginId,
      change: { on: change.action !== "remove" },
    }).pipe(
      Effect.catchTag("NetworkOptionsRefused", (cause) =>
        Effect.fail(refuse(cause.message)),
      ),
    )
    return yield* Effect.void
  })

const askPeerSetup = (input: {
  readonly personId: string
  readonly pluginId: string
  readonly computerId: string
  readonly name: string
  readonly action:
    | { readonly action: "retry" }
    | { readonly action: "password"; readonly password: string }
}) =>
  Effect.gen(function* () {
    const retry = input.action.action === "retry"
    const reply = yield* askComputerService({
      personId: input.personId,
      computerId: input.computerId,
      computerName: input.name,
      service: "setup",
      name: "computer-setup.request",
      value: {
        schemaVersion: COMPUTER_SETUP_SCHEMA_VERSION,
        person: personRef(input.personId),
        pluginId: input.pluginId,
        ...input.action,
      },
      within: Duration.seconds(20),
      what: retry
        ? "Setting it up again"
        : "Entering its administrator password",
      cannot: retry
        ? "set a plugin up again when another computer asks"
        : "take its administrator password from another computer",
      changes: true,
    })
    if (reply.kind === "refused") return yield* refuse(reply.message)
    return yield* Effect.void
  })

const placeAttachedHere = (pluginId: string) =>
  Effect.gen(function* () {
    const attachments = yield* SpacePlaceAttachments
    const provisioner = (yield* attachments.provisioning.provisioners).find(
      (candidate) => candidate.pluginId === pluginId,
    )
    return (
      provisioner !== undefined &&
      (yield* attachedPlacesHere).has(provisioner.place.placeId)
    )
  })

export function changeComputerSetup(input: {
  readonly personId: string
  readonly pluginId: string
  readonly input: ComputerSetupChangeInput
}) {
  return Effect.gen(function* () {
    const overview = yield* computerSetupOverview({ personId: input.personId })
    const plugin = overview.plugins.find(
      (candidate) => candidate.pluginId === input.pluginId,
    )
    if (plugin === undefined)
      return yield* refuse(
        `${input.pluginId} is not installed, or sets nothing up on a computer.`,
      )
    if (yield* isNetworkOptionPlugin(input.pluginId))
      return yield* changeNetworkOptionSetup({
        personId: input.personId,
        plugin,
        input: input.input,
      })
    const lifecycle = yield* ProductPluginLifecycleService
    const write = (setupComputers: "every" | ReadonlyArray<string>) =>
      lifecycle
        .setSetupComputers({
          personId: input.personId,
          pluginId: input.pluginId,
          setupComputers,
        })
        .pipe(Effect.andThen(announceComputerSetupChanged(input.personId)))
    const change = input.input
    const chosen = plugin.computers.filter((row) => row.wanted)
    if (!("computerId" in change))
      return yield* write(
        change.action === "every_computer"
          ? "every"
          : chosen.map((row) => row.computerId),
      )
    const computer = plugin.computers.find(
      (row) => row.computerId === change.computerId,
    )
    if (computer === undefined)
      return yield* refuse("That is not one of your computers.")
    if (change.action === "install" && computer.state === "not_supported")
      return yield* refuse(
        computer.message ??
          `${plugin.displayName} does not run on ${computer.name}.`,
      )
    if (change.action === "install")
      return yield* plugin.everyComputer
        ? Effect.void
        : write([...chosen.map((row) => row.computerId), change.computerId])
    if (change.action === "remove") {
      if (computer.thisComputer && (yield* placeAttachedHere(input.pluginId)))
        return yield* refuse(
          `Take ${plugin.displayName} off the Spaces using it on this computer first.`,
        )
      return yield* write(
        chosen
          .filter((row) => row.computerId !== change.computerId)
          .map((row) => row.computerId),
      )
    }
    if (computer.thisComputer)
      return yield* (yield* ComputerSetup).retry(input.pluginId)
    return yield* askPeerSetup({
      personId: input.personId,
      pluginId: input.pluginId,
      computerId: computer.computerId,
      name: computer.name,
      action: { action: "retry" },
    })
  })
}

export function enterComputerSetupPassword(input: {
  readonly personId: string
  readonly pluginId: string
  readonly computerId: string
  readonly password: Redacted.Redacted
}) {
  return Effect.gen(function* () {
    const computer = (yield* computersOf(input.personId)).find(
      (candidate) => candidate.computerId === input.computerId,
    )
    if (computer === undefined)
      return yield* refuse("That is not one of your computers.")
    if (!computer.thisComputer)
      return yield* askPeerSetup({
        personId: input.personId,
        pluginId: input.pluginId,
        computerId: computer.computerId,
        name: computer.name,
        action: {
          action: "password",
          password: Redacted.value(input.password),
        },
      })
    const attachments = yield* SpacePlaceAttachments
    const provisioner = (yield* attachments.provisioning.provisioners).find(
      (candidate) => candidate.pluginId === input.pluginId,
    )
    if (provisioner === undefined)
      return yield* (yield* ComputerSetup).enterPassword(input.password)
    return yield* attachments.provisioning.administratorPassword({
      placeId: provisioner.place.placeId,
      password: input.password,
    })
  })
}
