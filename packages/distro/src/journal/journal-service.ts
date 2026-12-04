import type {
  FleetEd25519Verifier,
  FleetFactJsonValue,
  FleetFactRef,
  FleetOwnerRef,
} from "@outer/gate/contracts/fleet-fact"
import type {
  JournalActor,
  JournalChange,
  JournalContentObject,
} from "@outer/gate/contracts/journal"
import type { CanonicalJsonEncoder } from "@outer/utils/canonical-json"
import { Data, Effect, Context as EffectContext } from "effect"
import type {
  JournalEntry,
  JournalRefusal,
  JournalSeatedFamily,
} from "#outer/journal/entry"
import type { JournalKind } from "#outer/journal/registry"

export type JournalProposal = {
  readonly kind: JournalKind
  readonly value: FleetFactJsonValue
  readonly changes: ReadonlyArray<JournalChange>
  readonly causes: ReadonlyArray<FleetFactRef>
  readonly content: ReadonlyArray<JournalContentObject>
  readonly storedContent?: ReadonlyArray<string>
}

export type JournalPersonAuthor = {
  readonly kind: JournalActor["kind"]
  readonly personId: string
}

export type JournalAuthorInput = JournalActor | JournalPersonAuthor

export type JournalSeatedStream = {
  readonly family: JournalSeatedFamily
  readonly objectId: string
  readonly spaceId: string
}

export type JournalCommand<E, R> = {
  readonly encoder?: CanonicalJsonEncoder
  readonly owner: FleetOwnerRef
  readonly stream?: JournalSeatedStream
  readonly spaceId?: string
  readonly kind: string
  readonly subject: string
  readonly idempotencyKey: string
  readonly input: FleetFactJsonValue
  readonly author: JournalAuthorInput
  readonly prepare?: Effect.Effect<void, NoInfer<E>, NoInfer<R>>
  readonly decide: Effect.Effect<ReadonlyArray<JournalProposal>, E, R>
  readonly outbox?: (
    entries: ReadonlyArray<JournalEntry>,
  ) => Effect.Effect<void, E, R>
}

export type JournalCommitResult = {
  readonly status: "committed" | "replayed"
  readonly entries: ReadonlyArray<JournalEntry>
}

export class JournalCommandConflict extends Data.TaggedError(
  "JournalCommandConflict",
)<{
  readonly commandId: string
  readonly message: string
}> {}

export class JournalCommitError extends Data.TaggedError("JournalCommitError")<{
  readonly code:
    | "context_unavailable"
    | "author_unavailable"
    | "seat_not_held"
    | "admission_refused"
    | "secret_detected"
    | "persistence_failure"
  readonly message: string
  readonly cause?: unknown
}> {}

export type JournalApi = {
  readonly commit: <E, R>(
    command: JournalCommand<E, R>,
  ) => Effect.Effect<
    JournalCommitResult,
    E | JournalCommandConflict | JournalCommitError | JournalRefusal,
    Exclude<R, FleetEd25519Verifier>
  >
  readonly content: (
    value: FleetFactJsonValue,
  ) => Effect.Effect<JournalContentObject, JournalCommitError>
  readonly shownContent: (
    value: FleetFactJsonValue,
  ) => Effect.Effect<JournalContentObject, JournalCommitError>
  readonly establishAuthor: (input: {
    readonly owner: FleetOwnerRef
    readonly spaceId: string
  }) => Effect.Effect<void, JournalCommitError>
  readonly rebuild: () => Effect.Effect<void, JournalCommitError>
  readonly resumeHeld: () => Effect.Effect<void, JournalCommitError>
}

export class Journal extends EffectContext.Service<Journal, JournalApi>()(
  "@outer/distro/Journal",
) {}
