import type { ComputerSpaceVmSetupStatus } from "@outer/gate/contracts/computer-setup"
import { SPACE_NETWORK_POSTURE_DEFAULT } from "@outer/gate/contracts/execution-egress"
import type { ContextIdentityOwnerPrincipalRef } from "@outer/gate/contracts/owner-principal"
import type { PlaceStandingSpace } from "@outer/services/place"
import type { VmSetupStatus } from "@outer/gate/contracts/vm-setup"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import {
  canonicalJson,
  compareCanonicalText,
} from "@outer/utils/canonical-json"
import { Cause, Effect, Option, Ref, Stream } from "effect"
import { outerUserSpaces } from "#outer/database/space-ownership-schema"
import { wakeWaitingAttempts } from "#outer/execution-host/attempt-wakes"
import { PlaceHostBroker } from "#outer/execution-host/host-broker-service"
import { announceSpacePlacesChanged } from "#outer/execution-host/offered-places-announcement"
import { PlaceRegistry } from "#outer/execution-host/registry"
import { SpacePlaceAttachments } from "#outer/execution-host/space-place-attachments"
import { openOwnPlaceChanges } from "#outer/execution-host/space-own-places"
import { spaceVmSetupLaunch } from "#outer/execution-host/space-vm-place"
import {
  askComputerStatus,
  askSpaceVmSetupStatus,
  noticeComputerStatusChanged,
} from "#outer/fleet/computer-status"
import {
  EVERY_SPACE,
  type SpaceRulesChanged,
  spaceRulesChanges,
} from "#outer/spaces/space-rules-changes"
import { projectVmSetupStatus, VmSetupService } from "#outer/vm-setup/service"

const VM_SETUP_OFFERS_SETTLE = "500 millis"

const attachedVmSetupPass = (input: {
  readonly only: string | null
  readonly prebuild: boolean
}) =>
  Effect.gen(function* () {
    const vmSetup = yield* Effect.serviceOption(VmSetupService)
    const attachments = yield* Effect.serviceOption(SpacePlaceAttachments)
    const database = yield* Effect.serviceOption(SqliteGatewayDatabase)
    if (
      Option.isNone(vmSetup) ||
      Option.isNone(attachments) ||
      Option.isNone(database)
    )
      return
    const here = yield* attachments.value.localComputerId
    const hostedVms = [...(yield* attachments.value.declarations).values()]
      .filter(
        (declaration) =>
          declaration.confinement === "vm_confined" &&
          declaration.host.computerId === here,
      )
      .map((declaration) => ({
        placeId: declaration.placeId,
        available: declaration.available,
      }))
    if (hostedVms.length === 0) return
    const offeredVms = new Set(
      hostedVms
        .filter((hosted) => hosted.available)
        .map((hosted) => hosted.placeId),
    )
    const attachingSpaces = new Map(
      hostedVms.map((hosted) => [hosted.placeId, new Set<string>()]),
    )
    const standingSpaces = new Map(
      hostedVms.map((hosted) => [
        hosted.placeId,
        new Array<PlaceStandingSpace>(),
      ]),
    )
    const spaces = yield* database.value.db
      .select({ spaceId: outerUserSpaces.id })
      .from(outerUserSpaces)
      .all()
    for (const { spaceId } of spaces) {
      if (input.only !== null && spaceId !== input.only) continue
      const space = yield* attachments.value.forSpace(spaceId)
      for (const attached of space.places?.attached ?? []) {
        if (attached.computer.computerId === here) {
          attachingSpaces.get(attached.placeId)?.add(spaceId)
          standingSpaces.get(attached.placeId)?.push({
            spaceId,
            spaceName: space.rules.name,
            count: attached.vmCount ?? 1,
            networkPosture: attached.network ?? SPACE_NETWORK_POSTURE_DEFAULT,
          })
        }
        if (
          !input.prebuild ||
          attached.computer.computerId !== here ||
          !offeredVms.has(attached.placeId)
        )
          continue
        const key = { spaceId, placeId: attached.placeId }
        const readiness = yield* vmSetup.value.readiness(key)
        if (readiness.setup === null) continue
        const person =
          attached.ownedBy ??
          (space.owner.kind === "context_identity" ? space.owner : null)
        if (person === null) continue
        const launch = yield* spaceVmSetupLaunch({
          placeId: attached.placeId,
          ownerPrincipal: space.owner,
          personId: person.contextIdentityId,
        })
        if (launch.kind === "unlaunchable") {
          yield* Effect.logWarning(
            "A Space's VM setup cannot start on this computer yet; it is tried again at the Space's next visit, change or Task.",
            {
              code: "vm_setup_unlaunchable",
              spaceId,
              placeId: attached.placeId,
              reason: launch.reason,
            },
          )
          continue
        }
        yield* vmSetup.value.rememberLaunchContext({
          spaceId,
          context: launch.context,
        })
        yield* vmSetup.value.inputsChanged({ spaceId })
      }
    }
    const hostBroker = yield* Effect.serviceOption(PlaceHostBroker)
    if (input.only === null && Option.isSome(hostBroker)) {
      for (const [placeId, spaceIds] of attachingSpaces)
        yield* hostBroker.value.vmSetupAttachedSpaces({
          placeId,
          spaceIds: [...spaceIds],
        })
      const owner = yield* attachments.value.hostOwner
      if (owner !== null)
        for (const [placeId, spaces] of standingSpaces)
          if (offeredVms.has(placeId))
            yield* keepStandingPlace({
              placeId,
              owner,
              spaces,
            })
    }
  }).pipe(
    Effect.catchCause((cause) =>
      Cause.hasInterruptsOnly(cause)
        ? Effect.interrupt
        : Effect.logWarning(
            "The VM setups of the Spaces that attach this computer's VMs could not be started; each starts with the Space's next change or Task.",
            cause,
          ),
    ),
  )

const keepStandingPlace = (input: {
  readonly placeId: string
  readonly owner: ContextIdentityOwnerPrincipalRef
  readonly spaces: ReadonlyArray<PlaceStandingSpace>
}) =>
  Effect.gen(function* () {
    const hostBroker = yield* Effect.serviceOption(PlaceHostBroker)
    if (Option.isNone(hostBroker)) return
    const launch = yield* spaceVmSetupLaunch({
      placeId: input.placeId,
      ownerPrincipal: input.owner,
      personId: input.owner.contextIdentityId,
    })
    if (launch.kind === "unlaunchable") return
    if ((yield* hostBroker.value.standing(launch.context.binding)) === null)
      return
    const started = yield* hostBroker.value.keepStanding({
      binding: launch.context.binding,
      spaces: input.spaces,
    })
    const vmSetup = yield* Effect.serviceOption(VmSetupService)
    if (Option.isSome(vmSetup))
      for (const spaceId of started)
        yield* vmSetup.value.inputsChanged({ spaceId })
  }).pipe(
    Effect.catch((cause) =>
      Effect.logWarning(
        "The VMs a place keeps running for its Spaces could not be checked; they are checked again at the next change or in 5 minutes.",
        { placeId: input.placeId, cause: cause.message },
      ),
    ),
  )

export const standingPlaceWait = (key: {
  readonly spaceId: string
  readonly placeId: string
  readonly taskId?: string | undefined
}) =>
  Effect.gen(function* () {
    const hostBroker = yield* Effect.serviceOption(PlaceHostBroker)
    const attachments = yield* Effect.serviceOption(SpacePlaceAttachments)
    if (Option.isNone(hostBroker) || Option.isNone(attachments)) return null
    const owner = yield* attachments.value.hostOwner
    if (owner === null) return null
    const launch = yield* spaceVmSetupLaunch({
      placeId: key.placeId,
      ownerPrincipal: owner,
      personId: owner.contextIdentityId,
    })
    if (launch.kind === "unlaunchable") return null
    return yield* hostBroker.value.standingWait({
      binding: launch.context.binding,
      spaceId: key.spaceId,
      taskId: key.taskId,
    })
  }).pipe(
    Effect.catchCause((cause) =>
      Cause.hasInterruptsOnly(cause)
        ? Effect.interrupt
        : Effect.logWarning(
            "Whether a Space's running VM holds a Task up could not be read, so the Task is placed as if it did not.",
            { ...key, cause },
          ).pipe(Effect.as(null)),
    ),
  )

const VM_SETUP_ATTACHMENTS_RECHECK = "5 minutes"

const prebuildAttachedVmSetups = attachedVmSetupPass({
  only: null,
  prebuild: true,
})

export const reportAttachedVmSpaces = attachedVmSetupPass({
  only: null,
  prebuild: false,
})

export const prebuildSpaceVmSetups = (spaceId: string) =>
  attachedVmSetupPass({ only: spaceId, prebuild: true })

export const vmSetupHostElsewhere = (key: {
  readonly spaceId: string
  readonly placeId: string
  readonly computer?: string | undefined
}) =>
  Effect.gen(function* () {
    const attachments = yield* Effect.serviceOption(SpacePlaceAttachments)
    if (Option.isNone(attachments)) return Option.none()
    const here = yield* attachments.value.localComputerId
    const hosts = new Set(
      ((yield* attachments.value.forSpace(key.spaceId)).places?.attached ?? [])
        .filter(
          (attached) =>
            attached.placeId === key.placeId &&
            (key.computer === undefined ||
              attached.computer.computerId === key.computer),
        )
        .map((attached) => attached.computer.computerId),
    )
    const [host, ...others] = hosts
    if (host === undefined || host === here || others.length > 0)
      return Option.none()
    const owner = yield* attachments.value.hostOwner
    if (owner === null) return Option.none()
    const name =
      (yield* attachments.value.computers).find(
        (computer) => computer.computerId === host,
      )?.name ?? host
    return Option.some({
      computerId: host,
      name,
      personId: owner.contextIdentityId,
    })
  })

export const vmSetupStatusElsewhere = (key: {
  readonly spaceId: string
  readonly placeId: string
  readonly computer?: string | undefined
}) =>
  Effect.gen(function* () {
    const host = yield* vmSetupHostElsewhere(key)
    if (Option.isNone(host)) return Option.none<VmSetupStatus>()
    const asked = {
      personId: host.value.personId,
      computerId: host.value.computerId,
      name: host.value.name,
      spaceId: key.spaceId,
      placeId: key.placeId,
    }
    const known = projectVmSetupStatus({
      key: { spaceId: key.spaceId, placeId: key.placeId },
      record: null,
    })
    const read = yield* askComputerStatus({
      ...asked,
      ask: { spaceSetups: [key.spaceId] },
    })
    if (read.kind === "unknown")
      return Option.some<VmSetupStatus>({ ...known, unreadable: read.message })
    const full = yield* askSpaceVmSetupStatus(asked)
    if (full.kind === "status") return Option.some(full.status)
    if (full.kind === "away")
      return Option.some<VmSetupStatus>({ ...known, unreadable: full.message })
    const setup = read.status.spaceSetups.find(
      (candidate) =>
        candidate.spaceId === key.spaceId && candidate.placeId === key.placeId,
    )
    return Option.some({
      ...known,
      state: setup?.state ?? "none",
    })
  }).pipe(
    Effect.catchCause((cause) =>
      Cause.hasInterruptsOnly(cause)
        ? Effect.interrupt
        : Effect.logWarning(
            "How another computer is setting up a Space's VM could not be read; the VM's setup reads as this computer's.",
            cause,
          ).pipe(Effect.as(Option.none<VmSetupStatus>())),
    ),
  )

export const vmSetupsHere = (spaceIds: ReadonlySet<string> | null) =>
  Effect.gen(function* () {
    const vmSetup = yield* Effect.serviceOption(VmSetupService)
    const attachments = yield* Effect.serviceOption(SpacePlaceAttachments)
    const database = yield* Effect.serviceOption(SqliteGatewayDatabase)
    const setups: Array<ComputerSpaceVmSetupStatus> = []
    if (
      Option.isNone(vmSetup) ||
      Option.isNone(attachments) ||
      Option.isNone(database)
    )
      return setups
    const here = yield* attachments.value.localComputerId
    const hostedVms = new Set(
      [...(yield* attachments.value.declarations).values()]
        .filter(
          (declaration) =>
            declaration.confinement === "vm_confined" &&
            declaration.host.computerId === here,
        )
        .map((declaration) => declaration.placeId),
    )
    if (hostedVms.size === 0) return setups
    const spaces = yield* database.value.db
      .select({ spaceId: outerUserSpaces.id })
      .from(outerUserSpaces)
      .all()
    for (const { spaceId } of spaces) {
      if (spaceIds !== null && !spaceIds.has(spaceId)) continue
      const space = yield* attachments.value.forSpace(spaceId)
      for (const attached of space.places?.attached ?? []) {
        if (
          attached.computer.computerId !== here ||
          !hostedVms.has(attached.placeId)
        )
          continue
        const { setup } = yield* vmSetup.value.readiness({
          spaceId,
          placeId: attached.placeId,
        })
        if (setup !== null)
          setups.push({
            spaceId,
            placeId: attached.placeId,
            state: setup.state,
            rebuild: setup.rebuild,
          })
      }
    }
    return setups
  })

const stated = new WeakMap<object, ReadonlyMap<string, string>>()

const stateAttachedVmSetups = Effect.gen(function* () {
  const database = yield* Effect.serviceOption(SqliteGatewayDatabase)
  if (Option.isNone(database)) return
  const bySpace = new Map<string, Array<ComputerSpaceVmSetupStatus>>()
  for (const setup of yield* vmSetupsHere(null))
    bySpace.set(setup.spaceId, [...(bySpace.get(setup.spaceId) ?? []), setup])
  const now = new Map(
    [...bySpace].map(([spaceId, setups]) => [
      spaceId,
      canonicalJson(
        setups.toSorted((left, right) =>
          compareCanonicalText(left.placeId, right.placeId),
        ),
      ),
    ]),
  )
  const before = stated.get(database.value.db) ?? new Map<string, string>()
  stated.set(database.value.db, now)
  const changed = [...new Set([...before.keys(), ...now.keys()])].filter(
    (spaceId) => before.get(spaceId) !== now.get(spaceId),
  )
  if (changed.length > 0)
    yield* noticeComputerStatusChanged({ spaces: changed })
}).pipe(
  Effect.catchCause((cause) =>
    Cause.hasInterruptsOnly(cause)
      ? Effect.interrupt
      : Effect.logWarning(
          "The person's other computers were not told that this computer's VMs changed how they are set up for a Space; they see it on their next read.",
          cause,
        ),
  ),
)

export function startVmSetupForAttachedPlaces() {
  return Effect.gen(function* () {
    const vmSetup = yield* Effect.serviceOption(VmSetupService)
    if (Option.isNone(vmSetup)) return
    yield* vmSetup.value.readinessChanges.pipe(
      Stream.runForEach((key) =>
        wakeWaitingAttempts(["host", "setup"]).pipe(
          Effect.andThen(announceSpacePlacesChanged(key.spaceId)),
        ),
      ),
      Effect.forkScoped,
    )
    const hostBroker = yield* Effect.serviceOption(PlaceHostBroker)
    if (Option.isSome(hostBroker))
      yield* hostBroker.value.standingChanges.pipe(
        Stream.runForEach(() => wakeWaitingAttempts(["setup"])),
        Effect.forkScoped,
      )
    const registry = yield* Effect.serviceOption(PlaceRegistry)
    yield* Stream.concat(
      Stream.succeed(undefined),
      Stream.merge(
        Option.isSome(registry) ? registry.value.offersChanged : Stream.empty,
        vmSetup.value.changes.pipe(
          Stream.filter((change) => change.spaceId === undefined),
          Stream.map(() => undefined),
        ),
      ),
    ).pipe(
      Stream.debounce(VM_SETUP_OFFERS_SETTLE),
      Stream.runForEach(() => prebuildAttachedVmSetups),
      Effect.forkScoped,
    )
    const database = yield* Effect.serviceOption(SqliteGatewayDatabase)
    if (Option.isSome(database)) {
      const rules = yield* spaceRulesChanges(database.value)
      const ownPlaces = yield* openOwnPlaceChanges(database.value)
      const changed = yield* Ref.make<SpaceRulesChanged>([])
      yield* Stream.fromEffectRepeat(rules.next).pipe(
        Stream.merge(
          Stream.fromPubSub(ownPlaces).pipe(Stream.map((spaceId) => [spaceId])),
        ),
        Stream.tap((spaces) =>
          Ref.update(changed, (held) =>
            held === EVERY_SPACE || spaces === EVERY_SPACE
              ? EVERY_SPACE
              : [...new Set([...held, ...spaces])],
          ),
        ),
        Stream.debounce(VM_SETUP_OFFERS_SETTLE),
        Stream.runForEach(() =>
          Ref.getAndSet(changed, []).pipe(
            Effect.flatMap((spaces) =>
              spaces === EVERY_SPACE
                ? prebuildAttachedVmSetups
                : Effect.forEach(spaces, prebuildSpaceVmSetups, {
                    discard: true,
                  }),
            ),
          ),
        ),
        Effect.forkScoped,
      )
    }
    yield* Stream.tick(VM_SETUP_ATTACHMENTS_RECHECK).pipe(
      Stream.runForEach(() => reportAttachedVmSpaces),
      Effect.forkScoped,
    )
    yield* Stream.concat(
      Stream.succeed(undefined),
      Stream.merge(
        vmSetup.value.readinessChanges.pipe(Stream.map(() => undefined)),
        Stream.merge(
          vmSetup.value.changes.pipe(Stream.map(() => undefined)),
          Stream.tick(VM_SETUP_ATTACHMENTS_RECHECK),
        ),
      ),
    ).pipe(
      Stream.debounce(VM_SETUP_OFFERS_SETTLE),
      Stream.runForEach(() => stateAttachedVmSetups),
      Effect.forkScoped,
    )
  })
}
