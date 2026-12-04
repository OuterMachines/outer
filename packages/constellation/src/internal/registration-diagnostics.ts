import { Effect, Schema, Scope } from "effect"

import {
  type DiagnosticLocalId,
  DiagnosticLocalIdSchema,
  SurfaceScopeDiagnosticHandleSchema,
} from "#contracts/diagnostics"
import {
  type CommandDefinitionId,
  CommandDefinitionIdSchema,
} from "#contracts/registration"

const CommandRegistrationConflictReasonSchema = Schema.Literals([
  "definition-conflict",
  "selection-tie",
])

export const CommandRegistrationConflictSchema = Schema.Struct({
  commandId: CommandDefinitionIdSchema,
  reason: CommandRegistrationConflictReasonSchema,
  redacted: Schema.Literal(true),
})
export type CommandRegistrationConflict = Schema.Schema.Type<
  typeof CommandRegistrationConflictSchema
>

const RegistrationInstanceDiagnosticHandleSchema = Schema.Struct({
  kind: Schema.Literal("registration-instance"),
  localId: DiagnosticLocalIdSchema,
})
type RegistrationInstanceDiagnosticHandle = Schema.Schema.Type<
  typeof RegistrationInstanceDiagnosticHandleSchema
>

const CommandRegistrationInstanceFields = {
  surfaceScope: SurfaceScopeDiagnosticHandleSchema,
  handle: RegistrationInstanceDiagnosticHandleSchema,
  commandId: CommandDefinitionIdSchema,
}

export const CommandRegistrationDiagnosticEventSchema = Schema.Union([
  Schema.Struct({
    _tag: Schema.Literal("command-registration-admitted"),
    ...CommandRegistrationInstanceFields,
  }),
  Schema.Struct({
    _tag: Schema.Literal("command-registration-updated"),
    ...CommandRegistrationInstanceFields,
  }),
  Schema.Struct({
    _tag: Schema.Literal("command-registration-conflicted"),
    conflict: CommandRegistrationConflictSchema,
  }),
  Schema.Struct({
    _tag: Schema.Literal("command-registration-released"),
    ...CommandRegistrationInstanceFields,
  }),
])

const RegistrationInstanceDiagnosticCapabilityMint = Object.freeze({})

export class RegistrationInstanceDiagnosticCapability {
  constructor(
    mint: typeof RegistrationInstanceDiagnosticCapabilityMint,
    readonly observation: RegistrationInstanceDiagnosticHandle,
  ) {
    if (mint !== RegistrationInstanceDiagnosticCapabilityMint) {
      throw new TypeError(
        "Registration diagnostic capabilities require the application runtime mint.",
      )
    }
  }
}

export const mintRegistrationInstanceDiagnosticCapability = (
  localId: DiagnosticLocalId,
): RegistrationInstanceDiagnosticCapability =>
  new RegistrationInstanceDiagnosticCapability(
    RegistrationInstanceDiagnosticCapabilityMint,
    { kind: "registration-instance", localId },
  )

export type CommandRegistrationDiagnosticPublicationOutcome =
  | { readonly _tag: "accepted" }
  | { readonly _tag: "closed" }

export interface RegistrationDiagnosticCapabilityCandidate {
  readonly kind?: unknown
  readonly observation?: unknown
}

export interface CommandRegistrationDiagnosticPublication {
  readonly commandId: CommandDefinitionId
  readonly issueInstance: Effect.Effect<
    RegistrationInstanceDiagnosticCapability,
    never,
    Scope.Scope
  >
  readonly isIssuedInstance: (
    candidate: RegistrationDiagnosticCapabilityCandidate,
  ) => Effect.Effect<boolean>
  readonly emitAdmitted: (
    capability: RegistrationInstanceDiagnosticCapability,
  ) => Effect.Effect<CommandRegistrationDiagnosticPublicationOutcome>
  readonly emitUpdated: (
    capability: RegistrationInstanceDiagnosticCapability,
  ) => Effect.Effect<CommandRegistrationDiagnosticPublicationOutcome>
  readonly emitReleased: (
    capability: RegistrationInstanceDiagnosticCapability,
  ) => Effect.Effect<CommandRegistrationDiagnosticPublicationOutcome>
}
