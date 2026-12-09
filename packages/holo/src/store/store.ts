import type {
  arrivals,
  branches,
  CheckoutState,
  held,
  merges,
  prewarmBases,
  repositories,
  saved,
  versions,
} from "#holo/store/schema"
import { Context, Data, type Effect } from "effect"

export class StoreError extends Data.TaggedError("StoreError")<{
  readonly message: string
  readonly cause?: unknown
}> {}

export type Repository = typeof repositories.$inferSelect
export type Version = typeof versions.$inferSelect
export type Branch = typeof branches.$inferSelect
export type Held = typeof held.$inferSelect
export type Saved = typeof saved.$inferSelect
export type Merge = typeof merges.$inferSelect
export type Arrival = typeof arrivals.$inferSelect
export type PrewarmBase = typeof prewarmBases.$inferSelect

export type Head = {
  readonly repository: string
  readonly version: string
  readonly generation: number
}

type Io<A> = Effect.Effect<A, StoreError>

export type HoloStoreApi = {
  readonly transaction: <A, E, R>(
    effect: Effect.Effect<A, E, R>,
  ) => Effect.Effect<A, E | StoreError, R>
  readonly putRepository: (row: Repository) => Io<void>
  readonly repository: (id: string) => Io<Repository | undefined>
  readonly repositoryAt: (path: string) => Io<Repository | undefined>
  readonly repositoryList: () => Io<ReadonlyArray<Repository>>
  readonly putVersion: (row: Version) => Io<void>
  readonly version: (id: string) => Io<Version | undefined>
  readonly head: (repository: string) => Io<Head | undefined>
  readonly startHead: (repository: string, version: string) => Io<void>
  readonly moveHead: (input: {
    readonly repository: string
    readonly expected: string
    readonly next: string
  }) => Io<boolean>
  readonly putBranch: (row: Branch) => Io<void>
  readonly branch: (id: string) => Io<Branch | undefined>
  readonly branchNamed: (
    repository: string,
    name: string,
  ) => Io<Branch | undefined>
  readonly branchList: (repository: string) => Io<ReadonlyArray<Branch>>
  readonly setBranchBase: (id: string, base: string) => Io<void>
  readonly setBranchCheckout: (
    id: string,
    checkout: CheckoutState | null,
  ) => Io<void>
  readonly dropBranch: (id: string) => Io<void>
  readonly heldOf: (branch: string) => Io<ReadonlyArray<Held>>
  readonly putHeld: (row: Held) => Io<void>
  readonly removeHeld: (branch: string, path: string) => Io<void>
  readonly clearHeld: (branch: string) => Io<void>
  readonly noteRead: (input: {
    readonly branch: string
    readonly path: string
    readonly version: string
  }) => Io<void>
  readonly readAt: (branch: string, path: string) => Io<string | undefined>
  readonly nextSavedNumber: (group: string) => Io<number>
  readonly putSaved: (row: Saved) => Io<void>
  readonly savedOf: (group: string) => Io<ReadonlyArray<Saved>>
  readonly putMerge: (row: Merge) => Io<void>
  readonly mergesOf: (branch: string) => Io<ReadonlyArray<Merge>>
  readonly putArrival: (row: Arrival) => Io<void>
  readonly arrivalsOnto: (branch: string) => Io<ReadonlyArray<Arrival>>
  readonly log: (input: {
    readonly repository: string | null
    readonly branch: string | null
    readonly operation: string
    readonly detail: unknown
  }) => Io<void>
  readonly putPrewarmBase: (row: PrewarmBase) => Io<void>
  readonly prewarmBasesOf: (
    repository: string,
  ) => Io<ReadonlyArray<PrewarmBase>>
  readonly putContent: (bytes: Uint8Array) => Io<string>
  readonly content: (address: string) => Io<Uint8Array>
}

export class HoloStore extends Context.Service<HoloStore, HoloStoreApi>()(
  "@outermachines/holo/HoloStore",
) {}
