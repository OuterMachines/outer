import {
  type ContextIdentityOwnerPrincipalRef,
  ownerPrincipalRefsEqual,
} from "@outer/gate/contracts/owner-principal"
import type { SpaceRules } from "@outer/gate/contracts/space-rules"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { canonicalJson } from "@outer/utils/canonical-json"
import { Effect } from "effect"
import { gatewayListenerPorts } from "#outer/egress/gateway-own-api-route"
import { LocalComputerIdentity } from "#outer/computers/local-computer-identity"
import { personComputers } from "#outer/private-network/computer-names"
import {
  addedComputerPorts,
  changedPermissionKeys,
  computerOwners,
  placePermissionFacts,
  widenedPermissions,
} from "#outer/spaces/space-place-permissions"
import {
  readRulesSpace,
  readSpaceRulesView,
} from "#outer/spaces/space-rules-read"
import { spaceStanding } from "#outer/spaces/space-standing"

type PermissionChange = {
  readonly spaceId: string
  readonly rules: SpaceRules
  readonly baseVersionId?: string | null
}

function rulesBefore(input: PermissionChange) {
  return Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const space = yield* readRulesSpace(database, input.spaceId)
    const before = yield* readSpaceRulesView({
      database,
      spaceId: input.spaceId,
      versionId: input.baseVersionId ?? null,
      mainVersionId: undefined,
    }).pipe(
      Effect.map((view): SpaceRules | null => view.file),
      Effect.catchIf(
        (cause) => cause.code === "rules_missing",
        () => Effect.succeed(null),
      ),
    )
    return { space, before }
  })
}

function changedPermissionFacts(input: PermissionChange) {
  return Effect.gen(function* () {
    const { space, before } = yield* rulesBefore(input)
    const facts = yield* placePermissionFacts({
      spaceId: input.spaceId,
      spaceOwner: space.owner,
      keys: changedPermissionKeys(before, input.rules),
    })
    return { before, facts }
  })
}

export function refusedComputerPorts(
  input: PermissionChange & {
    readonly actor: ContextIdentityOwnerPrincipalRef | null
  },
) {
  return Effect.gen(function* () {
    const { space, before } = yield* rulesBefore(input)
    const added = addedComputerPorts(before, input.rules)
    const local = (yield* (yield* LocalComputerIdentity).current()).computerId
    const listeners = yield* gatewayListenerPorts
    const gateway = added.flatMap((entry) =>
      entry.computer === local
        ? entry.ports.filter((port) => listeners.includes(port))
        : [],
    )
    const owners = yield* computerOwners({
      spaceOwner: space.owner,
      computers: added.map((entry) => entry.computer),
    })
    const foreign = added.filter((entry) => {
      const owner = owners.get(entry.computer)
      return (
        owner === undefined ||
        input.actor === null ||
        !ownerPrincipalRefsEqual(owner, input.actor)
      )
    })
    const named = new Set(
      (before?.privateNetwork?.computers ?? []).flatMap((computer) =>
        Object.keys(computer.names ?? {}),
      ),
    )
    const { computers } = yield* personComputers
    const clashing = (input.rules.privateNetwork?.computers ?? []).flatMap(
      (computer) =>
        Object.keys(computer.names ?? {}).flatMap((name) => {
          if (named.has(name)) return []
          const holder = computers.find(
            (candidate) => candidate.outerName === name,
          )
          return holder === undefined ? [] : [{ name, computer: holder.name }]
        }),
    )
    return { gateway, foreign, clashing }
  })
}

export function spacePermissionWidenings(input: PermissionChange) {
  return changedPermissionFacts(input).pipe(
    Effect.map(({ before, facts }) =>
      widenedPermissions({ before, after: input.rules, facts }),
    ),
  )
}

function withoutPermissions(rules: SpaceRules) {
  return canonicalJson({ ...rules, permissions: [] })
}

export function changesOnlyOwnPlaces(
  input: PermissionChange & {
    readonly person: ContextIdentityOwnerPrincipalRef
    readonly files: ReadonlyArray<{ readonly path: string }>
  },
) {
  return Effect.gen(function* () {
    if (input.files.length > 0) return false
    const { before, facts } = yield* changedPermissionFacts(input)
    if (
      before === null ||
      facts.length === 0 ||
      withoutPermissions(before) !== withoutPermissions(input.rules) ||
      !facts.every(
        (fact) =>
          fact.owner !== null &&
          ownerPrincipalRefsEqual(fact.owner, input.person),
      )
    )
      return false
    return (
      (yield* spaceStanding(yield* SqliteGatewayDatabase, {
        spaceId: input.spaceId,
        contextIdentityId: input.person.contextIdentityId,
      })) !== null
    )
  })
}
