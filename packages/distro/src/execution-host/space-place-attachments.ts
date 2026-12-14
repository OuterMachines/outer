import { recordedJobGpus } from "#outer/execution-host/computer-job-gpus"
import {
  PlaceProvisioningService,
  type PlaceProvisioningApi,
  placeProvisioningLayer,
} from "#outer/execution-host/place-provisioning"
import { personRef } from "@outer/gate/contracts/context-identity"
import { placeKey } from "@outer/gate/contracts/place"
import { managedPlaceDenialOf } from "@outer/gate/contracts/managed-policy"
import type { ComputerCandidate } from "@outer/gate/contracts/place"
import type {
  ContextIdentityOwnerPrincipalRef,
  OwnerPrincipalRef,
} from "@outer/gate/contracts/owner-principal"
import {
  initialSpacePlaces,
  runsAsItsOwner,
  type OfferedPlaces,
  type OfferedPlace,
  type ProductPlaceRules,
  type SpacePlaceAttachment,
  type SpacePlaces,
  sortedSpacePlaceAttachments,
} from "@outer/gate/contracts/space-places"
import type {
  SpaceRules,
  SpaceRulesPlaceRef,
  SpaceRulesPlaces,
} from "@outer/gate/contracts/space-rules"
import type { TaskPlaceEntry } from "@outer/gate/contracts/place"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { compareCanonicalText } from "@outer/utils/canonical-json"
import { SqliteTransactionContext } from "#outer/database/sqlite-transaction"
import { Context, Data, Effect, Exit, Layer, Option, type Types } from "effect"
import { outerServerSettings } from "#outer/database/identity-auth-schema"
import { tableReadFamily } from "#outer/database/table-read-cache"
import { ProductDistributionService } from "#outer/distribution/product-distribution"
import { offeredPlaceReports } from "#outer/execution-host/offered-places"
import { readComputerPlaces } from "#outer/execution-host/computer-places"
import { readComputerVmPlaces } from "#outer/execution-host/computer-vm-places"
import {
  type ComputerPlaceProvisioning,
  readComputerPlaceProvisioning,
} from "#outer/execution-host/computer-place-provisioning"
import { PlaceRegistry } from "#outer/execution-host/registry"
import { readSpaceOwnPlaces } from "#outer/execution-host/space-own-places"
import { LocalComputerIdentity } from "#outer/computers/local-computer-identity"
import {
  OuterComputerPairingRepository,
  removedComputersAmong,
} from "#outer/computers/pairing-repository"
import { type SpaceRulesPin, SpaceRulesStore } from "#outer/spaces/space-rules"

export class SpacePlaceLookupError extends Data.TaggedError(
  "SpacePlaceLookupError",
)<{
  readonly message: string
  readonly cause?: unknown
}> {}

export type SpacePlaceRules = {
  readonly spaceId: string
  readonly spaceSlug: string
  readonly owner: OwnerPrincipalRef
  readonly places: SpacePlaces | null
  readonly rules: SpaceRules
  readonly chosen: {
    readonly agents: ReadonlyArray<TaskPlaceEntry> | null
    readonly programs: ReadonlyArray<TaskPlaceEntry> | null
  }
}

export type SpacePlaceTaskPin = {
  readonly rules: SpaceRulesPin | undefined
  readonly standing: boolean
}

function refEntry(ref: SpaceRulesPlaceRef): TaskPlaceEntry {
  return ref.computer === undefined
    ? { placeId: ref.placeId }
    : { placeId: ref.placeId, host: { computerId: ref.computer } }
}

function orderedList(input: {
  readonly listed: ReadonlyArray<SpaceRulesPlaceRef> | undefined
  readonly attached: ReadonlyArray<TaskPlaceEntry>
}): ReadonlyArray<TaskPlaceEntry> {
  const attachedKeys = new Set(
    input.attached.map((entry) =>
      placeKey(entry.placeId, entry.host?.computerId),
    ),
  )
  const attachedIds = new Set(input.attached.map((entry) => entry.placeId))
  const chosen = (input.listed ?? [])
    .map(refEntry)
    .filter((entry) =>
      entry.host === undefined
        ? attachedIds.has(entry.placeId)
        : attachedKeys.has(placeKey(entry.placeId, entry.host.computerId)),
    )
  return [
    ...chosen,
    ...input.attached.filter(
      (entry) => !chosen.some((first) => samePlace(first, entry)),
    ),
  ]
}

export function samePlace(chosen: TaskPlaceEntry, attached: TaskPlaceEntry) {
  return (
    chosen.placeId === attached.placeId &&
    (chosen.host === undefined ||
      chosen.host.computerId === attached.host?.computerId)
  )
}

function chosenAmong(input: {
  readonly listed: ReadonlyArray<SpaceRulesPlaceRef> | undefined
  readonly ordered: ReadonlyArray<TaskPlaceEntry> | undefined
}) {
  const listed = input.listed
  return listed === undefined
    ? null
    : (input.ordered ?? []).filter((entry) =>
        listed.some((ref) => samePlace(refEntry(ref), entry)),
      )
}

function effectiveSpacePlaces(input: {
  readonly rules: SpaceRulesPlaces | undefined
  readonly personal: ReadonlyArray<SpacePlaceAttachment>
  readonly joined: ReadonlyArray<SpacePlaceAttachment>
}): SpacePlaces | null {
  const personalKeys = new Set(
    input.personal.map((attached) =>
      placeKey(attached.placeId, attached.computer.computerId),
    ),
  )
  const shared = (input.rules?.attached ?? [])
    .filter(
      (attachment) =>
        !personalKeys.has(placeKey(attachment.placeId, attachment.computer)),
    )
    .map(({ computer, ...attachment }) => ({
      ...attachment,
      computer: { computerId: computer },
      ownedBy: null,
    }))
  const listedKeys = new Set(
    [...input.personal, ...shared].map((attached) =>
      placeKey(attached.placeId, attached.computer.computerId),
    ),
  )
  const joined = input.joined.filter(
    (attached) =>
      !listedKeys.has(placeKey(attached.placeId, attached.computer.computerId)),
  )
  const attached = sortedSpacePlaceAttachments([
    ...input.personal,
    ...shared,
    ...joined,
  ])
  if (attached.length === 0) return null
  const derived = [
    ...[...input.personal].sort((left, right) =>
      compareCanonicalText(left.placeId, right.placeId),
    ),
    ...shared,
  ].map((attachment) => ({
    placeId: attachment.placeId,
    host: attachment.computer,
  }))
  return {
    attached,
    agents: orderedList({ listed: input.rules?.agents, attached: derived }),
    programs: orderedList({ listed: input.rules?.programs, attached: derived }),
  }
}

export type SpacePlaceAttachmentsApi = {
  readonly product: ProductPlaceRules
  readonly declarations: Effect.Effect<OfferedPlaces, SpacePlaceLookupError>
  readonly computers: Effect.Effect<
    ReadonlyArray<ComputerCandidate>,
    SpacePlaceLookupError
  >
  readonly removedComputers: (
    computerIds: ReadonlyArray<string>,
  ) => Effect.Effect<ReadonlyMap<string, string>, SpacePlaceLookupError>
  readonly localComputerId: Effect.Effect<string, SpacePlaceLookupError>
  readonly hostOwner: Effect.Effect<
    ContextIdentityOwnerPrincipalRef | null,
    SpacePlaceLookupError
  >
  readonly initial: (
    creator: ContextIdentityOwnerPrincipalRef | null,
  ) => Effect.Effect<SpacePlaces | null, SpacePlaceLookupError>
  readonly forSpace: (
    spaceId: string,
    task?: SpacePlaceTaskPin,
  ) => Effect.Effect<SpacePlaceRules, SpacePlaceLookupError>
  readonly attachment: (input: {
    readonly spaceId: string
    readonly placeId: string
  }) => Effect.Effect<SpacePlaceAttachment | null, SpacePlaceLookupError>
  readonly managedDenial: (input: {
    readonly placeId: string
    readonly spaceId?: string
  }) => Effect.Effect<string | undefined>
  readonly provisioning: PlaceProvisioningApi
  readonly computerProvisioning: Effect.Effect<
    ReadonlyArray<ComputerPlaceProvisioning>
  >
}

export class OfferedPlacesGathered extends Context.Service<
  OfferedPlacesGathered,
  {
    readonly offered: Exit.Exit<OfferedPlaces, SpacePlaceLookupError>
  }
>()("@outer/distro/OfferedPlacesGathered") {}

const gatheredForThisTransaction = Effect.gen(function* () {
  const held = yield* Effect.serviceOption(OfferedPlacesGathered)
  return Option.isSome(yield* SqliteTransactionContext)
    ? held
    : Option.none<OfferedPlacesGathered["Service"]>()
})

export function gatherOfferedPlaces(
  declarations: Effect.Effect<OfferedPlaces, SpacePlaceLookupError>,
) {
  return gatheredForThisTransaction.pipe(
    Effect.flatMap((held) =>
      Option.isSome(held)
        ? Effect.succeed(held.value)
        : Effect.exit(declarations).pipe(
            Effect.map((offered) => OfferedPlacesGathered.of({ offered })),
          ),
    ),
  )
}

export type OfferedPlacesHeld = <A, E, R>(
  effect: Effect.Effect<A, E, R>,
) => Effect.Effect<A, E, R>

export const nothingGathered: OfferedPlacesHeld = (effect) => effect

export function withOfferedPlaces(
  gathered: OfferedPlacesGathered["Service"],
): OfferedPlacesHeld {
  return (effect) =>
    Effect.provideService(effect, OfferedPlacesGathered, gathered)
}

export class SpacePlaceAttachments extends Context.Service<
  SpacePlaceAttachments,
  SpacePlaceAttachmentsApi
>()("@outer/distro/SpacePlaceAttachments") {}

const keptHostOwners = tableReadFamily<
  { readonly hostOwnerPersonId: string | null } | undefined
>()

const lookupError = (message: string) => (cause: unknown) =>
  new SpacePlaceLookupError({ message, cause })

export const spacePlaceAttachmentsLayer = Layer.effect(
  SpacePlaceAttachments,
  Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const rules = yield* SpaceRulesStore
    const registry = yield* PlaceRegistry
    const localComputer = yield* LocalComputerIdentity
    const provisioning = yield* PlaceProvisioningService
    const managedDenial: SpacePlaceAttachmentsApi["managedDenial"] = (input) =>
      (input.spaceId === undefined
        ? rules.managedPolicies.forGateway
        : rules.managedPolicies.forSpaceId(input.spaceId)
      ).pipe(
        Effect.map(({ policy }) =>
          managedPlaceDenialOf(policy)?.(input.placeId),
        ),
      )
    const unlessRuledOut =
      (start: PlaceProvisioningApi["ensure"]) => (placeId: string) =>
        managedDenial({ placeId }).pipe(
          Effect.flatMap((denied) =>
            denied === undefined ? start(placeId) : Effect.void,
          ),
        )
    const pairings = yield* Effect.serviceOption(OuterComputerPairingRepository)
    const distribution = yield* ProductDistributionService
    const product: ProductPlaceRules = distribution.executionHostPolicy.rules
      .places ?? { defaults: [] }
    const onByDefault = new Set(
      distribution.plugins.flatMap((plugin) =>
        plugin.isDefault ? [plugin.pluginJson.id] : [],
      ),
    )
    const hostOwner: SpacePlaceAttachmentsApi["hostOwner"] = keptHostOwners(
      database,
    )
      .read(
        "host-owner",
        "",
        database.db
          .select({
            hostOwnerPersonId: outerServerSettings.hostOwnerPersonId,
          })
          .from(outerServerSettings)
          .get(),
      )
      .pipe(
        Effect.flatMap((row) =>
          row?.hostOwnerPersonId === undefined || row.hostOwnerPersonId === null
            ? Effect.succeed(null)
            : Effect.succeed(personRef(row.hostOwnerPersonId)),
        ),
        Effect.mapError(
          lookupError("The person this host belongs to could not be read."),
        ),
      )
    const thisComputer = localComputer.named()
    const computerProvisioning: SpacePlaceAttachmentsApi["computerProvisioning"] =
      Effect.gen(function* () {
        const owner = yield* hostOwner
        if (owner === null) return []
        return yield* readComputerPlaceProvisioning({
          database,
          person: owner,
        })
      }).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning(
            "How the person's other computers are setting up their places could not be read; their places show no setup.",
            cause,
          ).pipe(Effect.as([])),
        ),
      )
    const computers: SpacePlaceAttachmentsApi["computers"] = Effect.gen(
      function* () {
        const local = yield* thisComputer
        const paired = Option.isSome(pairings)
          ? yield* pairings.value.listActivePairedComputers()
          : []
        const found = new Map<string, ComputerCandidate>([
          [local.computerId, local],
        ])
        for (const pair of paired)
          if (!found.has(pair.peer.computerId))
            found.set(pair.peer.computerId, {
              computerId: pair.peer.computerId,
              name: pair.peer.displayName,
            })
        return [...found.values()]
      },
    ).pipe(Effect.mapError(lookupError("The computers could not be listed.")))
    const removedComputers: SpacePlaceAttachmentsApi["removedComputers"] = (
      computerIds,
    ) =>
      Effect.gen(function* () {
        if (Option.isNone(pairings)) return new Map<string, string>()
        const current = new Set(
          (yield* computers).map((computer) => computer.computerId),
        )
        return yield* removedComputersAmong(
          pairings.value,
          computerIds.filter((computerId) => !current.has(computerId)),
        )
      })
    const readDeclarations: SpacePlaceAttachmentsApi["declarations"] =
      Effect.gen(function* () {
        const owner = yield* hostOwner
        const names = new Map(
          (yield* computers).map((computer) => [
            computer.computerId,
            computer.name,
          ]),
        )
        const local = yield* thisComputer
        const found = new Map<string, OfferedPlace>()
        const reports = yield* offeredPlaceReports(registry)
        const provisioners = yield* provisioning.provisioners
        const offeringPlugins = new Map<string, string>([
          ...provisioners.map(
            (provisioner) =>
              [provisioner.place.placeId, provisioner.pluginId] as const,
          ),
          ...reports.flatMap((offered) =>
            offered.pluginId === undefined
              ? []
              : [[offered.declared.placeId, offered.pluginId] as const],
          ),
        ])
        const offeringPlugin = (placeId: string) => {
          const pluginId = offeringPlugins.get(placeId)
          return pluginId === undefined ? {} : { pluginId }
        }
        for (const offered of reports) {
          const declared = offered.declared
          const entry: Types.Mutable<OfferedPlace> = {
            ...declared,
            owner,
            host: { computerId: offered.computerId },
            hostName:
              offered.computerId === local.computerId
                ? local.name
                : (names.get(offered.computerId) ?? offered.computerId),
            ...(offered.pluginId === undefined
              ? offeringPlugin(declared.placeId)
              : { pluginId: offered.pluginId }),
            available:
              offered.available &&
              !(yield* provisioning.blocks(declared.placeId)),
            confinement: offered.confinement,
          }
          if (offered.offeredDevices !== undefined)
            entry.offeredDevices = offered.offeredDevices
          if (offered.jobGpus) entry.jobGpus = offered.jobGpus
          if (offered.joined !== undefined) entry.joined = offered.joined
          found.set(placeKey(declared.placeId, offered.computerId), entry)
        }
        for (const provisioner of provisioners) {
          if (!(yield* provisioning.listable(provisioner))) continue
          const key = placeKey(provisioner.place.placeId, local.computerId)
          if (!found.has(key))
            found.set(key, {
              ...provisioner.place,
              owner,
              host: { computerId: local.computerId },
              hostName: local.name,
              pluginId: provisioner.pluginId,
              available: false,
              confinement: "vm_confined",
            })
        }
        const others =
          owner === null
            ? []
            : yield* readComputerPlaces({ database, person: owner })
        const gpus = yield* recordedJobGpus(database, owner)
        const vmPlugins = new Map(
          (owner === null
            ? []
            : yield* readComputerVmPlaces({ database, person: owner })
          ).flatMap((computer) =>
            computer.places.flatMap((place) =>
              place.pluginId === undefined
                ? []
                : [
                    [
                      placeKey(place.placeId, computer.computerId),
                      place.pluginId,
                    ] as const,
                  ],
            ),
          ),
        )
        const offeredBy = (placeId: string, computerId: string) => {
          const pluginId = vmPlugins.get(placeKey(placeId, computerId))
          return pluginId === undefined ? offeringPlugin(placeId) : { pluginId }
        }
        const setUp = owner === null ? [] : yield* computerProvisioning
        const unsettledOn = (computerId: string, placeId: string) =>
          setUp.some(
            (computer) =>
              computer.computerId === computerId &&
              computer.places.some(
                (place) => place.placeId === placeId && place.state !== "ready",
              ),
          )
        for (const computer of others) {
          const hostName = names.get(computer.computerId)
          if (
            computer.computerId === local.computerId ||
            hostName === undefined
          )
            continue
          for (const declared of computer.places)
            if (
              !declared.unbound &&
              !found.has(placeKey(declared.placeId, computer.computerId))
            )
              found.set(placeKey(declared.placeId, computer.computerId), {
                ...declared,
                ...offeredBy(declared.placeId, computer.computerId),
                jobGpus: gpus.get(
                  placeKey(declared.placeId, computer.computerId),
                ),
                owner,
                host: { computerId: computer.computerId },
                hostName,
                available: !unsettledOn(computer.computerId, declared.placeId),
              })
        }
        for (const computer of setUp) {
          const hostName = names.get(computer.computerId)
          if (
            computer.computerId === local.computerId ||
            hostName === undefined
          )
            continue
          for (const provisionable of computer.provisionable) {
            const key = placeKey(provisionable.placeId, computer.computerId)
            if (!found.has(key))
              found.set(key, {
                ...provisionable,
                ...offeredBy(provisionable.placeId, computer.computerId),
                owner,
                host: { computerId: computer.computerId },
                hostName,
                available: false,
              })
          }
        }
        return found
      }).pipe(
        Effect.mapError((cause) =>
          cause instanceof SpacePlaceLookupError
            ? cause
            : lookupError("The places computers offer could not be read.")(
                cause,
              ),
        ),
      )
    const declarations: SpacePlaceAttachmentsApi["declarations"] =
      gatheredForThisTransaction.pipe(
        Effect.flatMap((held) =>
          Option.isSome(held) ? held.value.offered : readDeclarations,
        ),
      )
    const withPluginsOn = (rules: SpaceRules) =>
      Effect.gen(function* () {
        const places = rules.places
        if (
          places === undefined ||
          places.attached.every((attachment) =>
            product.defaults.includes(attachment.placeId),
          )
        )
          return places
        const offered = yield* declarations
        const pinned = new Set(rules.plugins.map((pin) => pin.id))
        const attached = places.attached.filter((attachment) => {
          const pluginId = offered.get(
            placeKey(attachment.placeId, attachment.computer),
          )?.pluginId
          return (
            pluginId === undefined ||
            onByDefault.has(pluginId) ||
            pinned.has(pluginId)
          )
        })
        return attached.length === places.attached.length
          ? places
          : { ...places, attached }
      })
    const forSpace: SpacePlaceAttachmentsApi["forSpace"] = (spaceId) =>
      Effect.gen(function* () {
        const view = yield* rules.current(spaceId)
        const own = (yield* readSpaceOwnPlaces({
          database,
          spaceId,
          owner: view.owner,
        })).filter((entry) => entry.value.attached)
        const here = (yield* localComputer.current()).computerId
        const elsewhere = own
          .map((entry) => entry.value.computer.computerId)
          .filter((computerId) => computerId !== here)
        const removed =
          elsewhere.length === 0
            ? new Map<string, string>()
            : yield* removedComputers(elsewhere)
        const joined = (yield* registry.list).flatMap(
          (registration): ReadonlyArray<SpacePlaceAttachment> =>
            registration.joined?.spaceId === view.spaceId &&
            registration.joined.state === "running"
              ? [
                  {
                    placeId: registration.joined.placeId,
                    computer: { computerId: here },
                    ownedBy: null,
                  },
                ]
              : [],
        )
        const places = effectiveSpacePlaces({
          joined,
          rules: yield* withPluginsOn(view.rules),
          personal: own
            .filter((entry) => !removed.has(entry.value.computer.computerId))
            .map((entry) => ({
              placeId: entry.value.placeId,
              computer: entry.value.computer,
              ownedBy: entry.value.ownedBy,
            })),
        })
        return {
          spaceId: view.spaceId,
          spaceSlug: view.spaceSlug,
          owner: view.owner,
          rules: view.rules,
          chosen: {
            agents: chosenAmong({
              listed: view.rules.places?.agents,
              ordered: places?.agents,
            }),
            programs: chosenAmong({
              listed: view.rules.places?.programs,
              ordered: places?.programs,
            }),
          },
          places,
        }
      }).pipe(
        Effect.mapError(
          lookupError(`The places of Space ${spaceId} could not be read.`),
        ),
      )
    const localComputerId = localComputer.current().pipe(
      Effect.map((computer) => computer.computerId),
      Effect.mapError(lookupError("This computer could not be read.")),
    )
    return SpacePlaceAttachments.of({
      product,
      declarations,
      computers,
      removedComputers,
      localComputerId,
      hostOwner,
      initial: (creator) =>
        Effect.gen(function* () {
          const offered = yield* declarations
          const here = yield* localComputerId
          return [...offered.values()].some(
            (place) =>
              runsAsItsOwner(place) &&
              place.host.computerId === here &&
              place.owner === null,
          )
            ? null
            : initialSpacePlaces({
                product,
                offered,
                creator,
                thisComputer: here,
              })
        }),
      forSpace,
      attachment: (input) =>
        Effect.gen(function* () {
          const current = yield* forSpace(input.spaceId)
          const local = yield* localComputerId
          const matching = (current.places?.attached ?? []).filter(
            (candidate) => candidate.placeId === input.placeId,
          )
          return (
            matching.find(
              (candidate) => candidate.computer.computerId === local,
            ) ??
            matching[0] ??
            null
          )
        }),
      managedDenial,
      provisioning: {
        ...provisioning,
        ensure: unlessRuledOut(provisioning.ensure),
        restart: unlessRuledOut(provisioning.restart),
      },
      computerProvisioning,
    })
  }),
).pipe(Layer.provide(placeProvisioningLayer))

function initialSpaceRulesPlaces(initial: SpacePlaces): SpaceRulesPlaces {
  return {
    attached: initial.attached
      .filter((attachment) => attachment.ownedBy === null)
      .map(({ ownedBy: _ownedBy, computer, ...attachment }) => ({
        ...attachment,
        computer: computer.computerId,
      })),
  }
}

export function withInitialSpacePlaces(
  rules: SpaceRules,
  creator: OwnerPrincipalRef | null,
) {
  const noOwn: ReadonlyArray<SpacePlaceAttachment> = []
  return Effect.gen(function* () {
    if (rules.places !== undefined) return { rules, own: noOwn }
    const initial = yield* (yield* SpacePlaceAttachments).initial(
      creator?.kind === "context_identity" ? creator : null,
    )
    if (initial === null) return { rules, own: noOwn }
    return {
      rules: {
        ...rules,
        places: initialSpaceRulesPlaces(initial),
      } satisfies SpaceRules,
      own: initial.attached.filter((attachment) => attachment.ownedBy !== null),
    }
  })
}
