import { personRef } from "@outer/gate/contracts/context-identity"
import {
  type ContextIdentityOwnerPrincipalRef,
  type OwnerPrincipalRef,
  ownerPrincipalRefsEqual,
} from "@outer/gate/contracts/owner-principal"
import { placeKey } from "@outer/gate/contracts/place"
import {
  type DeclaredPlaceSettings,
  declaredSpacePermission,
  effectiveWebAccess,
  type SpaceCommandRule,
  type SpacePermissionChoice,
  type SpacePermissionSettings,
} from "@outer/gate/contracts/space-place-permission"
import type {
  SpacePlacePermission,
  SpaceRules,
} from "@outer/gate/contracts/space-rules"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { canonicalJson } from "@outer/utils/canonical-json"
import { Effect } from "effect"
import { currentCollectiveMembers } from "#outer/collectives/collective-standing"
import { outerServerSettings } from "#outer/database/identity-auth-schema"
import { readComputerPlaces } from "#outer/execution-host/computer-places"
import { offeredPlaceReports } from "#outer/execution-host/offered-places"
import { PlaceRegistry } from "#outer/execution-host/registry"
import { readSpaceOwnPlaces } from "#outer/execution-host/space-own-places"
import { LocalComputerIdentity } from "#outer/computers/local-computer-identity"

export type PlacePermissionKey = {
  readonly placeId: string
  readonly computer: string
}

export type PlacePermissionFact = PlacePermissionKey & {
  readonly owner: ContextIdentityOwnerPrincipalRef | null
  readonly declared: DeclaredPlaceSettings | undefined
}

type PermissionReach = SpacePermissionSettings

const choiceReach = {
  ask_for_approval: 0,
  approve_for_me: 1,
  full_access: 2,
} as const satisfies Record<SpacePermissionChoice, number>

const decisionReach = {
  forbidden: 0,
  ask: 1,
  allow: 2,
} as const satisfies Record<SpaceCommandRule["decision"], number>

function strictestByPrefix(rules: ReadonlyArray<SpaceCommandRule>) {
  const strictest = new Map<string, number>()
  for (const rule of rules) {
    const prefix = canonicalJson(rule.prefix)
    const reach = decisionReach[rule.decision]
    strictest.set(prefix, Math.min(strictest.get(prefix) ?? reach, reach))
  }
  return strictest
}

function settingsWiden(before: PermissionReach, after: PermissionReach) {
  if (choiceReach[after.choice] > choiceReach[before.choice]) return true
  if (after.webAccess.enabled && !before.webAccess.enabled) return true
  if (after.webAccess.commandNetwork && !before.webAccess.commandNetwork)
    return true
  if (after.whoMayRun === "space" && before.whoMayRun === "owner") return true
  const was = strictestByPrefix(before.commandRules)
  const now = strictestByPrefix(after.commandRules)
  for (const [prefix, reach] of was) {
    const next = now.get(prefix)
    if (next === undefined ? reach < decisionReach.allow : next > reach)
      return true
  }
  for (const [prefix, reach] of now)
    if (!was.has(prefix) && reach === decisionReach.allow) return true
  return false
}

function entrySettings(
  entry: SpacePlacePermission,
  declared: PermissionReach,
): PermissionReach {
  return {
    choice: entry.choice ?? declared.choice,
    commandRules: entry.commandRules,
    webAccess:
      entry.webAccess === undefined
        ? declared.webAccess
        : effectiveWebAccess(entry.webAccess),
    whoMayRun: entry.whoMayRun ?? declared.whoMayRun,
  }
}

function keyOf(key: PlacePermissionKey) {
  return placeKey(key.placeId, key.computer)
}

function permissionWidens(input: {
  readonly before: SpacePlacePermission | undefined
  readonly after: SpacePlacePermission | undefined
  readonly declared: PlacePermissionFact["declared"]
}) {
  const declared = declaredSpacePermission(input.declared)
  const before =
    input.before === undefined
      ? declared
      : entrySettings(input.before, declared)
  const after =
    input.after === undefined
      ? declaredSpacePermission(
          input.declared ?? { defaultPermission: "full_access" },
        )
      : entrySettings(input.after, declared)
  return settingsWiden(before, after)
}

function entryAt(
  rules: Pick<SpaceRules, "permissions"> | null,
  key: PlacePermissionKey,
) {
  return rules?.permissions.find((entry) => keyOf(entry) === keyOf(key))
}

export function changedPermissionKeys(
  before: Pick<SpaceRules, "permissions"> | null,
  after: Pick<SpaceRules, "permissions">,
) {
  const keys = new Map<string, PlacePermissionKey>()
  for (const entry of [...(before?.permissions ?? []), ...after.permissions])
    if (
      canonicalJson(entryAt(before, entry) ?? null) !==
      canonicalJson(entryAt(after, entry) ?? null)
    )
      keys.set(keyOf(entry), {
        placeId: entry.placeId,
        computer: entry.computer,
      })
  return [...keys.values()]
}

export function widenedPermissions(input: {
  readonly before: Pick<SpaceRules, "permissions"> | null
  readonly after: Pick<SpaceRules, "permissions">
  readonly facts: ReadonlyArray<PlacePermissionFact>
}) {
  return input.facts.filter((fact) =>
    permissionWidens({
      before: entryAt(input.before, fact),
      after: entryAt(input.after, fact),
      declared: fact.declared,
    }),
  )
}

export function foreignWidenings(input: {
  readonly widened: ReadonlyArray<PlacePermissionFact>
  readonly actor: ContextIdentityOwnerPrincipalRef | null
}) {
  return input.widened.filter(
    (fact) =>
      fact.owner === null ||
      input.actor === null ||
      !ownerPrincipalRefsEqual(fact.owner, input.actor),
  )
}

export function foreignWideningMessage(
  foreign: ReadonlyArray<PlacePermissionFact>,
) {
  const widened = foreign
    .map((fact) => `${fact.placeId} on ${fact.computer}`)
    .join(", ")
  return `Only a place's owner may widen its permissions in a Space; this change widens ${widened}, so it may only narrow them. Ask the place's owner for the change as a rules change to this Space's space.json; it commits once they approve it.`
}

export function withPlacePermission(
  rules: SpaceRules,
  entry: PlacePermissionKey &
    Partial<Omit<SpacePlacePermission, "placeId" | "computer">>,
): SpaceRules {
  const key = keyOf(entry)
  return {
    ...rules,
    permissions: rules.permissions.some((candidate) => keyOf(candidate) === key)
      ? rules.permissions.map((candidate) =>
          keyOf(candidate) === key ? { ...candidate, ...entry } : candidate,
        )
      : [...rules.permissions, { commandRules: [], ...entry }],
  }
}

const hostPerson = Effect.gen(function* () {
  const database = yield* SqliteGatewayDatabase
  const host = yield* database.db
    .select({ personId: outerServerSettings.hostOwnerPersonId })
    .from(outerServerSettings)
    .get()
  if (host?.personId === null || host?.personId === undefined) return null
  return personRef(host.personId)
})

function spacePeople(owner: OwnerPrincipalRef) {
  return Effect.gen(function* () {
    if (owner.kind === "context_identity") return [owner]
    const database = yield* SqliteGatewayDatabase
    return (yield* currentCollectiveMembers(
      database,
      owner.collectiveContextId,
    )).map(
      (member): ContextIdentityOwnerPrincipalRef => ({
        kind: "context_identity",
        contextIdentityId: member.contextIdentityId,
      }),
    )
  })
}

export function withComputerPorts(
  rules: SpaceRules,
  entry: {
    readonly computer: string
    readonly ports: ReadonlyArray<number>
    readonly names: Readonly<Record<string, number>> | undefined
  },
): SpaceRules {
  const listed = rules.privateNetwork?.computers ?? []
  const others = listed.filter(
    (computer) => computer.computer !== entry.computer,
  )
  const names =
    entry.names ??
    Object.fromEntries(
      Object.entries(
        listed.find((computer) => computer.computer === entry.computer)
          ?.names ?? {},
      ).filter(([, port]) => entry.ports.includes(port)),
    )
  const computers =
    entry.ports.length === 0
      ? others
      : [
          ...others,
          {
            computer: entry.computer,
            ports: [...new Set(entry.ports)],
            ...(Object.keys(names).length === 0 ? {} : { names }),
          },
        ]
  const { privateNetwork: _previous, ...rest } = rules
  return computers.length === 0
    ? rest
    : { ...rest, privateNetwork: { computers } }
}

export function addedComputerPorts(
  before: Pick<SpaceRules, "privateNetwork"> | null,
  after: Pick<SpaceRules, "privateNetwork">,
) {
  const was = new Map(
    (before?.privateNetwork?.computers ?? []).map(
      (computer) => [computer.computer, new Set(computer.ports)] as const,
    ),
  )
  return (after.privateNetwork?.computers ?? []).flatMap((computer) => {
    const ports = computer.ports.filter(
      (port) => !(was.get(computer.computer)?.has(port) ?? false),
    )
    return ports.length === 0 ? [] : [{ computer: computer.computer, ports }]
  })
}

export function computerOwners(input: {
  readonly spaceOwner: OwnerPrincipalRef
  readonly computers: ReadonlyArray<string>
}) {
  return Effect.gen(function* () {
    const owners = new Map<string, ContextIdentityOwnerPrincipalRef>()
    if (input.computers.length === 0) return owners
    const database = yield* SqliteGatewayDatabase
    const local = (yield* (yield* LocalComputerIdentity).current()).computerId
    const host = yield* hostPerson
    if (host !== null) owners.set(local, host)
    for (const person of yield* spacePeople(input.spaceOwner))
      for (const computer of yield* readComputerPlaces({
        database,
        person,
      }))
        if (!owners.has(computer.computerId))
          owners.set(computer.computerId, person)
    return owners
  })
}

export function foreignComputerPortsMessage(
  foreign: ReadonlyArray<{
    readonly computer: string
    readonly ports: ReadonlyArray<number>
  }>,
) {
  return `Only a computer's owner may list its ports for a Space; this change lists ${foreign
    .map((entry) => `port ${entry.ports.join(", ")} on ${entry.computer}`)
    .join(" and ")}, which is not your computer, so it may only remove them.`
}

export function placePermissionFacts(input: {
  readonly spaceId: string
  readonly spaceOwner: OwnerPrincipalRef
  readonly keys: ReadonlyArray<PlacePermissionKey>
}) {
  return Effect.gen(function* () {
    if (input.keys.length === 0) return []
    const database = yield* SqliteGatewayDatabase
    const attached = yield* readSpaceOwnPlaces({
      database,
      spaceId: input.spaceId,
      owner: input.spaceOwner,
    })
    const host = yield* hostPerson
    const local = (yield* (yield* LocalComputerIdentity).current()).computerId
    const offered = yield* offeredPlaceReports(yield* PlaceRegistry)
    const people = [
      ...new Map(
        [
          ...(host === null ? [] : [host]),
          ...(yield* spacePeople(input.spaceOwner)),
        ].map((person) => [person.contextIdentityId, person]),
      ).values(),
    ]
    const computers = new Map<
      string,
      {
        readonly person: ContextIdentityOwnerPrincipalRef
        readonly declared: ReadonlyMap<string, PlacePermissionFact["declared"]>
      }
    >()
    for (const person of people)
      for (const computer of yield* readComputerPlaces({
        database,
        person,
      }))
        if (!computers.has(computer.computerId))
          computers.set(computer.computerId, {
            person,
            declared: new Map(
              computer.places.map((place) => [place.placeId, place]),
            ),
          })
    return input.keys.map((key): PlacePermissionFact => {
      const ownAttachment = attached.find(
        (candidate) =>
          candidate.value.placeId === key.placeId &&
          candidate.value.computer.computerId === key.computer,
      )
      const declared = offered.find(
        (report) =>
          report.computerId === key.computer &&
          report.declared.placeId === key.placeId,
      )?.declared
      const computer = computers.get(key.computer)
      return {
        ...key,
        owner:
          ownAttachment?.value.ownedBy ??
          (key.computer === local ? host : (computer?.person ?? null)),
        declared: declared ?? computer?.declared.get(key.placeId),
      }
    })
  })
}
