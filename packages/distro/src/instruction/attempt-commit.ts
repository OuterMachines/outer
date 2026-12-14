import type { ProcessorExecutionCommit } from "@outer/gate/contracts/execution-selection"
import { valueFromAttemptInput } from "#outer/task/invocation/scheduler-internal/coerce"
import { ExecutionPurposeSelectionSchema } from "@outer/gate/contracts/execution-purpose"
import type { ExecutionKind } from "@outer/gate/contracts/callable-admission"
import {
  AttemptInfrastructureReentryReasonSchema,
  instructionContentAddress,
  type AttemptEmissionClass,
  type AttemptInstructionCommitExtension,
  AttemptInstructionCommitExtensionSchema,
  type AttemptProviderRef,
  type AttemptResourceGrant,
  type AttemptStartInput,
  type ResolvedAttemptStartInput,
  standingEmissionContract,
  type TaskView,
} from "@outer/gate/contracts"
import type { InstructionGrantClassInput } from "@outer/gate/contracts/worker-instruction"
import {
  OuterTaskToolNames,
  outerTaskToolAddress,
} from "@outer/gate/contracts/task-tools"
import { Clock, Effect, Predicate, Schema } from "effect"
import type { PlatformError } from "effect/PlatformError"
import {
  type CompiledInstructions,
  compileInstructionContributions,
  type InstructionCompilerError,
} from "#outer/instruction/compiler"
import {
  type AttemptPromptPlaceContext,
  type PlacePromptCandidate,
  resolvePlacePromptContributions,
} from "#outer/instruction/plugin-sections"
import { renderAttemptPrompt } from "#outer/instruction/renderer"
import {
  VolatileInstructionTailSchema,
  renderVolatileInstructionTail,
} from "#outer/instruction/tail"
import type { ReferencedTaskInstructionPart } from "#outer/task/composition/reference-resolution"
import * as Crypto from "@outer/utils/crypto"
import type { SpaceAgentHarness } from "#outer/spaces/space-agent-harnesses"

const AttemptInstructionInputSchema = Schema.Struct({
  primaryCwd: Schema.optional(Schema.Unknown),
  infrastructureReentryReason: Schema.optional(Schema.Unknown),
})

type AttemptInstructionInput = Schema.Schema.Type<
  typeof AttemptInstructionInputSchema
>

function record(value: AttemptStartInput["input"]): AttemptInstructionInput {
  return Predicate.isObject(value) ? value : {}
}

function stringValue(
  input: AttemptInstructionInput,
  key: "primaryCwd",
): string | undefined {
  const value = input[key]
  return Predicate.isString(value) && value.trim().length > 0
    ? value
    : undefined
}

function attemptEmissionClass(input: {
  readonly provider: AttemptProviderRef
  readonly executionKind: ExecutionKind
  readonly processorExecution?: Pick<
    ProcessorExecutionCommit,
    "decision" | "modelRouteCapability"
  > | null
}): AttemptEmissionClass {
  if (input.executionKind === "utility") return "utility"
  if (
    input.executionKind === "primary_task" &&
    input.processorExecution &&
    input.processorExecution.modelRouteCapability.source !==
      "processor_native" &&
    (input.provider.kind === "processor" ||
      input.provider.kind === "task_processor") &&
    input.provider.providerId ===
      input.processorExecution.decision.selection.execution.processorId
  )
    return "conversational_model"
  if (input.provider.kind === "model" || input.provider.kind === "realtime") {
    return "conversational_model"
  }
  if (
    input.provider.kind === "processor" ||
    input.provider.kind === "task_processor" ||
    input.provider.kind === "tool"
  ) {
    return "executor"
  }
  return "utility"
}

export class InstructionGrantAuthorityError extends Schema.TaggedError<InstructionGrantAuthorityError>()(
  "InstructionGrantAuthorityError",
  {
    code: Schema.Literals([
      "grant_task_mismatch",
      "grant_owner_mismatch",
      "authority_binding_invalid",
    ]),
    message: Schema.Trim.check(Schema.isMinLength(1)),
  },
) {}

function instructionGrantClassInputForAttempt(input: {
  readonly grant: AttemptResourceGrant
  readonly task: TaskView
  readonly tools: InstructionGrantClassInput["tools"]
  readonly at: string
}): Effect.Effect<InstructionGrantClassInput, InstructionGrantAuthorityError> {
  const { grant, task } = input
  if (
    grant.taskResourceRoot.taskRef.taskId !== task.taskId ||
    grant.attemptRef.taskId !== task.taskId
  ) {
    return Effect.fail(
      new InstructionGrantAuthorityError({
        code: "grant_task_mismatch",
        message:
          "Instruction grant classes require a resource grant bound to the exact Task.",
      }),
    )
  }
  if (
    grant.taskResourceRoot.owner.personId !== task.identity.personId ||
    grant.taskResourceRoot.owner.spaceId !== task.identity.spaceId
  ) {
    return Effect.fail(
      new InstructionGrantAuthorityError({
        code: "grant_owner_mismatch",
        message:
          "Instruction grant classes require the exact host-bound Task owner.",
      }),
    )
  }
  const ceiling = new Set(grant.capabilityCeiling)
  const consequences = new Set<
    InstructionGrantClassInput["consequences"][number]
  >()
  for (const authorityRef of grant.authorityRefs) {
    const matches = task.authority.grants.filter(
      ({ grantId }) => grantId === authorityRef,
    )
    const authority = matches[0]
    const expiresAt = authority?.expiresAt
    if (
      matches.length !== 1 ||
      !authority ||
      !ceiling.has(authority.scope) ||
      (expiresAt !== undefined &&
        expiresAt !== null &&
        Date.parse(expiresAt) <= Date.parse(input.at))
    ) {
      return Effect.fail(
        new InstructionGrantAuthorityError({
          code: "authority_binding_invalid",
          message:
            "Instruction grant classes require one active Task authority grant inside the Invocation capability ceiling.",
        }),
      )
    }
    if (authority.consequenceClass !== undefined) {
      consequences.add(authority.consequenceClass)
    }
  }
  return Effect.succeed({
    tools: [...input.tools].sort((left, right) =>
      `${left.callableRef}\0${left.version}`.localeCompare(
        `${right.callableRef}\0${right.version}`,
      ),
    ),
    resources: [...ceiling].sort().map((capability) => ({
      resourceRef: capability,
      capabilities: [capability],
    })),
    consequences: [...consequences].sort(),
  })
}

type AttemptPromptInput = {
  readonly processorExecution?: ProcessorExecutionCommit | null
  readonly start: ResolvedAttemptStartInput
  readonly task: TaskView
  readonly attemptGrant: AttemptResourceGrant
  readonly referencedTask: ReadonlyArray<ReferencedTaskInstructionPart>
  readonly grantedTools: InstructionGrantClassInput["tools"]
  readonly system: CompiledInstructions
  readonly placeSections?: ReadonlyArray<PlacePromptCandidate>
  readonly attemptPlace?: AttemptPromptPlaceContext | undefined
  readonly leftOutFolders?: ReadonlyArray<{
    readonly name: string
    readonly reason: string
  }>
  readonly unreachableServices: ReadonlyArray<string>
  readonly agentHarnesses: ReadonlyArray<SpaceAgentHarness>
  readonly sentFromAnotherSpace: boolean
}

function agentHarnessItems(input: AttemptPromptInput) {
  if (
    input.agentHarnesses.length === 0 ||
    !input.grantedTools.some(
      (tool) =>
        tool.callableRef === outerTaskToolAddress(OuterTaskToolNames.models),
    )
  )
    return []
  return [
    {
      kind: "agent_harnesses" as const,
      harnesses: input.agentHarnesses.map((harness) => harness.harness),
      options: input.agentHarnesses.flatMap((harness) =>
        harness.options
          .filter((option) => option.inEffect)
          .map((option) => ({
            harness: harness.harness,
            label: option.label,
            description: option.description,
          })),
      ),
    },
  ]
}

function executionItems(
  processorExecution: ProcessorExecutionCommit | null | undefined,
) {
  if (!processorExecution) return []
  const selection = processorExecution.decision.selection
  return [
    {
      kind: "execution" as const,
      harness: selection.execution.processorId,
      model: selection.modelId,
      spaceDefault: selection.authored.source === "default",
    },
  ]
}

function interruptedAttemptItems(rawInput: AttemptInstructionInput) {
  return Effect.gen(function* () {
    const reentry = valueFromAttemptInput(
      rawInput,
      "infrastructureReentryReason",
    )
    if (reentry === undefined) return []
    yield* Schema.decodeUnknownEffect(
      AttemptInfrastructureReentryReasonSchema,
      { onExcessProperty: "error" },
    )(reentry).pipe(Effect.orDie)
    return [{ kind: "interrupted_attempt" as const }]
  })
}

function referencedTaskItems(
  parts: ReadonlyArray<ReferencedTaskInstructionPart>,
) {
  return Effect.forEach(parts, (part) =>
    instructionContentAddress({
      source: part.source,
      title: part.title,
      content: part.content,
    }).pipe(
      Effect.map((revision) => ({
        kind: "referenced_task" as const,
        title: part.title,
        text: part.content,
        sourceRef: part.source,
        revision,
      })),
    ),
  )
}

export function buildAttemptPrompt(
  input: AttemptPromptInput,
): Effect.Effect<
  AttemptInstructionCommitExtension,
  InstructionCompilerError | InstructionGrantAuthorityError | PlatformError,
  Crypto.Crypto
> {
  return Effect.gen(function* () {
    const rawInput = record(input.start.input)
    const executionPurpose = Schema.decodeUnknownSync(
      ExecutionPurposeSelectionSchema,
    )(input.start)
    yield* instructionGrantClassInputForAttempt({
      grant: input.attemptGrant,
      task: input.task,
      tools: input.grantedTools,
      at: new Date(yield* Clock.currentTimeMillis).toISOString(),
    })
    const attemptClass = attemptEmissionClass({
      provider: input.start.provider,
      executionKind: executionPurpose.executionKind,
      processorExecution: input.processorExecution,
    })
    const resolvedPlaceSections = resolvePlacePromptContributions(
      input.placeSections ?? [],
      input.attemptPlace,
    )
    const compiled =
      resolvedPlaceSections.length === 0
        ? input.system
        : input.system.trimmed === null
          ? yield* compileInstructionContributions({
              sections: [...input.system.sections, ...resolvedPlaceSections],
            })
          : {
              sections: input.system.sections,
              trimmed: {
                shown: input.system.trimmed.shown,
                total:
                  input.system.trimmed.total + resolvedPlaceSections.length,
              },
            }
    const tail = yield* renderVolatileInstructionTail(
      yield* Schema.decodeUnknownEffect(VolatileInstructionTailSchema, {
        onExcessProperty: "error",
      })({
        items: [
          ...(yield* referencedTaskItems(input.referencedTask)),
          ...(yield* interruptedAttemptItems(rawInput)),
          ...(input.leftOutFolders === undefined ||
          input.leftOutFolders.length === 0
            ? []
            : [
                {
                  kind: "left_out_folders" as const,
                  folders: input.leftOutFolders.map(({ name, reason }) => ({
                    name,
                    reason,
                  })),
                },
              ]),
          ...executionItems(input.processorExecution),
          ...agentHarnessItems(input),
          ...(input.sentFromAnotherSpace
            ? [
                {
                  kind: "sent_from_another_space" as const,
                  modelChosen:
                    input.task.executionSelection.source === "task_graph",
                },
              ]
            : input.grantedTools.some(
                  (tool) =>
                    tool.callableRef ===
                    outerTaskToolAddress(OuterTaskToolNames.createTask),
                )
              ? [{ kind: "task_model_choice" as const }]
              : input.grantedTools.some(
                    (tool) =>
                      tool.callableRef ===
                      outerTaskToolAddress(OuterTaskToolNames.places),
                  )
                ? [{ kind: "place_rule" as const }]
                : []),
          ...(input.task.standing === true &&
          input.task.declaration === undefined
            ? [
                {
                  kind: "standing_task" as const,
                  hasTriggers: (input.task.triggers?.length ?? 0) > 0,
                },
              ]
            : []),
          ...(input.unreachableServices.length === 0
            ? []
            : [
                {
                  kind: "unreachable_services" as const,
                  names: input.unreachableServices,
                },
              ]),
          ...(input.attemptGrant.ceilings.modelTokens === undefined &&
          input.attemptGrant.ceilings.wallClockMs === undefined
            ? []
            : [
                {
                  kind: "budget_state" as const,
                  modelTokensRemaining: input.attemptGrant.ceilings.modelTokens,
                  wallClockMsRemaining: input.attemptGrant.ceilings.wallClockMs,
                },
              ]),
          ...((stringValue(rawInput, "primaryCwd") ?? ".") === "."
            ? []
            : [
                {
                  kind: "bound_scope" as const,
                  primaryCwd: stringValue(rawInput, "primaryCwd") ?? ".",
                },
              ]),
        ],
      }).pipe(Effect.orDie),
    )
    const instructionDeliveryArtifact = renderAttemptPrompt({
      sections: compiled,
      taskInstructions:
        input.task.instructions === undefined
          ? undefined
          : {
              taskId: input.task.taskId,
              text: input.task.instructions,
              revision: yield* instructionContentAddress({
                taskInstructions: input.task.instructions,
              }),
            },
      tail,
    })
    const emissionContract = standingEmissionContract(attemptClass)
    return yield* Schema.decodeUnknownEffect(
      AttemptInstructionCommitExtensionSchema,
    )({
      instructionDeliveryArtifact,
      emissionContract,
    }).pipe(Effect.orDie)
  })
}
