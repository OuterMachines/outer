import type { ContextMemberRecord } from "@outer/gate/contracts/context-identity"
import type {
  LeadCursor,
  LeadOwner,
  LeadTerm,
} from "@outer/gate/contracts/lead"
import type { LeadConnectionServerFrame } from "@outer/gate/contracts/lead-connection"
import {
  Context,
  Data,
  type Effect,
  type Option,
  type PubSub,
  type Scope,
} from "effect"

export const newerCopy = (left: LeadCursor, right: LeadCursor) => {
  const leftTerm = left.term?.term ?? -1
  const rightTerm = right.term?.term ?? -1
  return leftTerm === rightTerm
    ? left.revision > right.revision
    : leftTerm > rightTerm
}

export type LeadPresent = {
  readonly computer: string
  readonly since: string
}

export type LeadPresenceChange = {
  readonly owner: LeadOwner
  readonly computer: string
  readonly change: "began" | "ended"
  readonly at: string
  readonly removedTold?: true
}

export type LeadRoleApi<Standing = { readonly storeStuck: boolean }> = {
  readonly heldCursor: (
    owner: LeadOwner,
  ) => Effect.Effect<Option.Option<LeadCursor>>
  readonly heardLeadProtocol: (
    computer: string,
    incompatible: { readonly oldest: number; readonly newest: number } | null,
  ) => Effect.Effect<void>
  readonly provisional: (owner: LeadOwner) => Effect.Effect<boolean>
  readonly followsNow: (owner: LeadOwner) => Effect.Effect<string | null>
  readonly wakeOwner: (owner: LeadOwner) => Effect.Effect<void>
  readonly asleep: Effect.Effect<boolean>
  readonly heardHello: (
    owner: LeadOwner,
    computer: string,
    heard: number,
    declines: boolean,
  ) => Effect.Effect<void>
  readonly heardDisplaces: (
    owner: LeadOwner,
    computer: string,
    heard: LeadCursor,
    terms: ReadonlyArray<LeadTerm>,
  ) => Effect.Effect<void>
  readonly servedLevel: (
    owner: LeadOwner,
    computer: string,
    revision: number,
  ) => Effect.Effect<void>
  readonly standingOf: (owner: LeadOwner) => Effect.Effect<Standing>
  readonly leads: (owner: LeadOwner) => Effect.Effect<boolean>
  readonly followed: (owner: LeadOwner) => Effect.Effect<string | null>
  readonly serving: (
    owner: LeadOwner,
    computer: string,
    close: Effect.Effect<void>,
  ) => Effect.Effect<void, never, Scope.Scope>
  readonly present: (
    owner: LeadOwner,
  ) => Effect.Effect<ReadonlyArray<LeadPresent>>
  readonly toldRemoved: (
    owner: LeadOwner,
    computer: string,
  ) => Effect.Effect<void>
  readonly presence: Effect.Effect<
    PubSub.Subscription<LeadPresenceChange>,
    never,
    Scope.Scope
  >
}

export class LeadRole extends Context.Service<LeadRole, LeadRoleApi>()(
  "@outer/distro/LeadRole",
) {}

type LeadWrittenHereApi = {
  readonly written: (input: {
    readonly owner: string
    readonly key: string
  }) => Effect.Effect<void>
}

export class LeadWrittenHere extends Context.Service<
  LeadWrittenHere,
  LeadWrittenHereApi
>()("@outer/distro/LeadWrittenHere") {}

export class LeadHereError extends Data.TaggedError("LeadHereError")<{
  readonly message: string
  readonly cause?: unknown
}> {}

type LeadOwnKey = {
  readonly computer: string
  readonly keyId: string
  readonly publicKeyMultibase: string
}

type LeadOwnersHereApi = {
  readonly holds: (owner: LeadOwner) => Effect.Effect<boolean>
  readonly ownKey: Effect.Effect<LeadOwnKey, LeadHereError>
  readonly removedComputers: (
    owner: LeadOwner,
  ) => Effect.Effect<ReadonlyArray<string>>
}

export class LeadOwnersHere extends Context.Service<
  LeadOwnersHere,
  LeadOwnersHereApi
>()("@outer/distro/LeadOwnersHere") {}

type LeadIdentitiesHereApi = {
  readonly firstMember: (
    contextIdentityId: string,
  ) => Effect.Effect<Option.Option<ContextMemberRecord>, LeadHereError>
  readonly verifiedMemberKey: (
    contextIdentityId: string,
    computer: string,
  ) => Effect.Effect<
    Option.Option<{
      readonly keyId: string
      readonly publicKeyMultibase: string
    }>,
    LeadHereError
  >
  readonly order: (input: {
    readonly contextIdentityId: string
    readonly numbered: ReadonlyArray<ContextMemberRecord>
    readonly dropped: ReadonlyArray<ContextMemberRecord>
  }) => Effect.Effect<void, LeadHereError>
}

export class LeadIdentitiesHere extends Context.Service<
  LeadIdentitiesHere,
  LeadIdentitiesHereApi
>()("@outer/distro/LeadIdentitiesHere") {}

type LeadFollowedHere = NonNullable<
  Extract<LeadConnectionServerFrame, { readonly type: "welcome" }>["followed"]
>

type LeadCallerProof = {
  readonly computerPairId: string
  readonly computerId: string
  readonly expiresAt: string
}

type LeadCallersHereApi = {
  readonly renewed: (
    token: string,
  ) => Effect.Effect<Option.Option<LeadCallerProof>>
  readonly followed: (input: {
    readonly personId: string
    readonly computer: string
  }) => Effect.Effect<Option.Option<LeadFollowedHere>>
  readonly stillPaired: (input: {
    readonly computerPairId: string
    readonly computerId: string
  }) => Effect.Effect<boolean>
  readonly heard: (computerPairId: string) => Effect.Effect<void>
}

export class LeadCallersHere extends Context.Service<
  LeadCallersHere,
  LeadCallersHereApi
>()("@outer/distro/LeadCallersHere") {}

type LeadFoldersHereApi = {
  readonly maySend: (
    owner: LeadOwner,
    address: string,
    folderId?: string,
  ) => Effect.Effect<boolean>
  readonly pathOf: (address: string) => string
  readonly copyTo: (
    address: string,
    targetPath: string,
  ) => Effect.Effect<void, LeadHereError>
  readonly sizeOf: (address: string) => Effect.Effect<Option.Option<number>>
  readonly has: (address: string) => Effect.Effect<boolean, LeadHereError>
  readonly readChunk: (input: {
    readonly address: string
    readonly offset: number
    readonly maxBytes: number
  }) => Effect.Effect<Uint8Array, LeadHereError>
  readonly importFile: (file: string) => Effect.Effect<string, LeadHereError>
  readonly receiveWhole: (
    address: string,
    bytes: Uint8Array,
  ) => Effect.Effect<void, LeadHereError>
  readonly versionObjects: (
    root: string,
    from: Option.Option<string>,
  ) => Effect.Effect<ReadonlyArray<string>, LeadHereError>
}

type LeadContentHereApi = {
  readonly journalHeld: (
    owner: string,
    addresses: ReadonlyArray<string>,
  ) => Effect.Effect<ReadonlySet<string>, LeadHereError>
  readonly journalBytes: (
    address: string,
  ) => Effect.Effect<Option.Option<Uint8Array>, LeadHereError>
  readonly carrySizeOf: (
    owner: string,
    address: string,
  ) => Effect.Effect<Option.Option<number>, LeadHereError>
  readonly carryReadChunk: (input: {
    readonly owner: string
    readonly address: string
    readonly offset: number
    readonly maxBytes: number
  }) => Effect.Effect<Uint8Array, LeadHereError>
  readonly folders: Option.Option<LeadFoldersHereApi>
  readonly contentFolder: string
}

export class LeadContentHere extends Context.Service<
  LeadContentHere,
  LeadContentHereApi
>()("@outer/distro/LeadContentHere") {}

export type LeadPolicy = {
  readonly keepsFiles: boolean
  readonly historyRevisions: number | null
}

type LeadSettingsHereApi = {
  readonly policy: (owner: LeadOwner) => Effect.Effect<LeadPolicy>
  readonly policyOf: (
    owner: LeadOwner,
    computerId: string,
  ) => Effect.Effect<Option.Option<LeadPolicy>>
}

export class LeadSettingsHere extends Context.Service<
  LeadSettingsHere,
  LeadSettingsHereApi
>()("@outer/distro/LeadSettingsHere") {}

type LeadOpenTasksHereApi = {
  readonly taskDispositions: (
    owner: LeadOwner,
    records: ReadonlyArray<string>,
    cut: number,
  ) => Effect.Effect<
    ReadonlyMap<string, "confirmed" | "set_aside">,
    LeadHereError
  >

  readonly checkpoint: (
    owner: LeadOwner,
    revision: number,
    chain: string,
    computer: string,
  ) => Effect.Effect<string | null, LeadHereError>
}

export class LeadOpenTasksHere extends Context.Service<
  LeadOpenTasksHere,
  LeadOpenTasksHereApi
>()("@outer/distro/LeadOpenTasksHere") {}
