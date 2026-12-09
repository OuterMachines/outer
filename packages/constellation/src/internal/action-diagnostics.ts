import { Effect, Schema, Scope } from "effect"

import {
  type ActionDefinitionId,
  ActionDefinitionIdSchema,
} from "#contracts/action"
import {
  type DiagnosticLocalId,
  DiagnosticLocalIdSchema,
  PartitionDiagnosticHandleSchema,
  SurfaceScopeDiagnosticHandleSchema,
} from "#contracts/diagnostics"

const ActionExecutionDiagnosticHandleSchema = Schema.Struct({
  kind: Schema.Literal("action-execution"),
  localId: DiagnosticLocalIdSchema,
})
type ActionExecutionDiagnosticHandle = Schema.Schema.Type<
  typeof ActionExecutionDiagnosticHandleSchema
>

const ActionDispatchDiagnosticFields = {
  partition: PartitionDiagnosticHandleSchema,
  surfaceScope: SurfaceScopeDiagnosticHandleSchema,
  definitionId: ActionDefinitionIdSchema,
}
const ActionExecutionDiagnosticFields = {
  ...ActionDispatchDiagnosticFields,
  handle: ActionExecutionDiagnosticHandleSchema,
}

export const ActionExecutionDiagnosticEventSchema = Schema.Union([
  Schema.Struct({
    _tag: Schema.Literal("action-dispatch-dropped"),
    ...ActionDispatchDiagnosticFields,
  }),
  Schema.Struct({
    _tag: Schema.Literal("action-execution-admitted"),
    ...ActionExecutionDiagnosticFields,
  }),
  Schema.Struct({
    _tag: Schema.Literal("action-execution-started"),
    ...ActionExecutionDiagnosticFields,
  }),
  Schema.Struct({
    _tag: Schema.Literal("action-execution-succeeded"),
    ...ActionExecutionDiagnosticFields,
    definitionDiagnosticsValidated: Schema.Literal(true),
  }),
  Schema.Struct({
    _tag: Schema.Literal("action-execution-expected-failure"),
    ...ActionExecutionDiagnosticFields,
    definitionDiagnosticsValidated: Schema.Literal(true),
  }),
  Schema.Struct({
    _tag: Schema.Literal("action-execution-interrupted"),
    ...ActionExecutionDiagnosticFields,
  }),
  Schema.Struct({
    _tag: Schema.Literal("action-execution-defected"),
    ...ActionExecutionDiagnosticFields,
  }),
  Schema.Struct({
    _tag: Schema.Literal("action-execution-released"),
    ...ActionExecutionDiagnosticFields,
  }),
])

const ActionExecutionDiagnosticCapabilityMint = Object.freeze({})

export class ActionExecutionDiagnosticCapability {
  readonly #mint: typeof ActionExecutionDiagnosticCapabilityMint

  constructor(
    mint: typeof ActionExecutionDiagnosticCapabilityMint,
    readonly observation: ActionExecutionDiagnosticHandle,
  ) {
    if (mint !== ActionExecutionDiagnosticCapabilityMint) {
      throw new TypeError(
        "Action diagnostic capabilities require the application runtime mint.",
      )
    }
    this.#mint = mint
  }

  get isRuntimeMinted(): boolean {
    return this.#mint === ActionExecutionDiagnosticCapabilityMint
  }
}

export const mintActionExecutionDiagnosticCapability = (
  localId: DiagnosticLocalId,
): ActionExecutionDiagnosticCapability =>
  new ActionExecutionDiagnosticCapability(
    ActionExecutionDiagnosticCapabilityMint,
    { kind: "action-execution", localId },
  )

export type ActionDiagnosticPublicationOutcome =
  | { readonly _tag: "accepted" }
  | { readonly _tag: "closed" }

export type ActionExecutionTerminalTag =
  | "action-execution-succeeded"
  | "action-execution-expected-failure"
  | "action-execution-interrupted"
  | "action-execution-defected"

export interface ActionDiagnosticCapabilityCandidate {
  readonly kind?: unknown
  readonly observation?: unknown
}

export interface ActionDiagnosticPublication {
  readonly definitionId: ActionDefinitionId
  readonly emitDropped: Effect.Effect<ActionDiagnosticPublicationOutcome>
  readonly issueExecution: Effect.Effect<
    ActionExecutionDiagnosticCapability,
    never,
    Scope.Scope
  >
  readonly isIssuedExecution: (
    candidate: ActionDiagnosticCapabilityCandidate,
  ) => Effect.Effect<boolean>
  readonly emitAdmitted: (
    capability: ActionExecutionDiagnosticCapability,
  ) => Effect.Effect<ActionDiagnosticPublicationOutcome>
  readonly emitStarted: (
    capability: ActionExecutionDiagnosticCapability,
  ) => Effect.Effect<ActionDiagnosticPublicationOutcome>
  readonly emitTerminal: (
    capability: ActionExecutionDiagnosticCapability,
    tag: ActionExecutionTerminalTag,
  ) => Effect.Effect<ActionDiagnosticPublicationOutcome>
  readonly emitReleased: (
    capability: ActionExecutionDiagnosticCapability,
  ) => Effect.Effect<ActionDiagnosticPublicationOutcome>
}
