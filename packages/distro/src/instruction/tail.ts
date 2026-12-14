import {
  EffectiveExternalContextTrustedExplanationSchema,
  EffectiveExternalContextManifestEntrySchema,
  EXTERNAL_CONTEXT_MAX_ENTRIES,
} from "@outer/gate/contracts/effective-external-context"
import {
  type RenderProvenanceMap,
  RenderProvenanceMapSchema,
  type RenderProvenanceSource,
} from "@outer/gate/contracts/instruction-artifacts"
import { serviceEnvironmentName } from "#outer/private-network/service-forwarders"
import { Effect, Match, Schema } from "effect"

const NonEmptyStringSchema = Schema.Trim.check(Schema.isMinLength(1))
const NonNegativeIntegerSchema = Schema.Number.check(
  Schema.isInt(),
  Schema.isGreaterThanOrEqualTo(0),
)
const ContentAddressSchema = Schema.String.check(
  Schema.isPattern(/^sha256:[a-f0-9]{64}$/u),
)

const VolatileInstructionTailItemSchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("external_context"),
    ...EffectiveExternalContextTrustedExplanationSchema.fields,
    sources: Schema.Array(EffectiveExternalContextManifestEntrySchema).check(
      Schema.isMaxLength(EXTERNAL_CONTEXT_MAX_ENTRIES),
    ),
  }),
  Schema.Struct({
    kind: Schema.Literal("referenced_task"),
    title: NonEmptyStringSchema,
    text: NonEmptyStringSchema,
    sourceRef: NonEmptyStringSchema,
    revision: ContentAddressSchema,
  }),
  Schema.Struct({
    kind: Schema.Literal("budget_state"),
    modelTokensRemaining: Schema.optional(NonNegativeIntegerSchema),
    wallClockMsRemaining: Schema.optional(NonNegativeIntegerSchema),
  }),
  Schema.Struct({
    kind: Schema.Literal("bound_scope"),
    primaryCwd: NonEmptyStringSchema,
  }),
  Schema.Struct({
    kind: Schema.Literal("interrupted_attempt"),
  }),
  Schema.Struct({
    kind: Schema.Literal("left_out_folders"),
    folders: Schema.Array(
      Schema.Struct({
        name: NonEmptyStringSchema,
        reason: NonEmptyStringSchema,
      }),
    ).check(Schema.isMinLength(1)),
  }),
  Schema.Struct({
    kind: Schema.Literal("unreachable_services"),
    names: Schema.Array(NonEmptyStringSchema).check(Schema.isMinLength(1)),
  }),
  Schema.Struct({
    kind: Schema.Literal("execution"),
    harness: NonEmptyStringSchema,
    model: NonEmptyStringSchema,
    spaceDefault: Schema.Boolean,
  }),
  Schema.Struct({
    kind: Schema.Literal("agent_harnesses"),
    harnesses: Schema.Array(NonEmptyStringSchema).check(Schema.isMinLength(1)),
    options: Schema.Array(
      Schema.Struct({
        harness: NonEmptyStringSchema,
        label: NonEmptyStringSchema,
        description: NonEmptyStringSchema,
      }),
    ),
  }),
  Schema.Struct({
    kind: Schema.Literal("sent_from_another_space"),
    modelChosen: Schema.Boolean,
  }),
  Schema.Struct({
    kind: Schema.Literal("task_model_choice"),
  }),
  Schema.Struct({
    kind: Schema.Literal("place_rule"),
  }),
  Schema.Struct({
    kind: Schema.Literal("standing_task"),
    hasTriggers: Schema.Boolean,
  }),
])
type VolatileInstructionTailItem = Schema.Schema.Type<
  typeof VolatileInstructionTailItemSchema
>

export const VolatileInstructionTailSchema = Schema.Struct({
  items: Schema.Array(VolatileInstructionTailItemSchema),
})
type VolatileInstructionTail = Schema.Schema.Type<
  typeof VolatileInstructionTailSchema
>

export type RenderedVolatileInstructionTail = {
  readonly renderedBytes: string
  readonly provenanceMap: RenderProvenanceMap
}

type TailSegment = {
  readonly text: string
  readonly source: RenderProvenanceSource
}

function template(templateId: string): RenderProvenanceSource {
  return { kind: "renderer_template", templateId, version: "1" }
}

const PERSON_THEN_RULE =
  "Honor the person's model, reasoning and Place choices. For the rest, follow .outer/rules/orchestration.md if present."

function listed(values: ReadonlyArray<string>) {
  return values.length === 0 ? "none" : values.join(", ")
}

function leftOutFoldersLine(
  folders: ReadonlyArray<{ readonly name: string; readonly reason: string }>,
) {
  return folders.length === 0
    ? ""
    : `Outer left these Folders out of this Task because they cannot be used here, so they are not in your Task folder: ${folders.map((folder) => `${folder.name}/ (${folder.reason})`).join("; ")}. Use your judgement on whether the work needs them and whether to tell your person.`
}

function renderTailItem(item: VolatileInstructionTailItem): TailSegment {
  return Match.value(item).pipe(
    Match.discriminator("kind")(
      "referenced_task",
      (item): TailSegment => ({
        text: `${item.title}: ${item.text}`,
        source: {
          kind: "graph_data",
          graphRef: item.sourceRef,
          revision: item.revision,
        },
      }),
    ),
    Match.discriminator("kind")("budget_state", (item): TailSegment => {
      const parts = [
        ...(item.modelTokensRemaining === undefined
          ? []
          : [`${item.modelTokensRemaining} tokens`]),
        ...(item.wallClockMsRemaining === undefined
          ? []
          : [`${item.wallClockMsRemaining} ms`]),
      ]
      return {
        text:
          parts.length === 0 ? "" : `Budget remaining: ${parts.join(", ")}.`,
        source: template("tail.budget_state"),
      }
    }),
    Match.discriminator("kind")(
      "bound_scope",
      (item): TailSegment => ({
        text: `Working directory: ${item.primaryCwd}`,
        source: template("tail.bound_scope"),
      }),
    ),
    Match.discriminator("kind")(
      "interrupted_attempt",
      (): TailSegment => ({
        text: "An earlier try at this Task was interrupted when its computer stopped; carry on from what it left.",
        source: template("tail.interrupted_attempt"),
      }),
    ),
    Match.discriminator("kind")(
      "left_out_folders",
      (item): TailSegment => ({
        text: leftOutFoldersLine(item.folders),
        source: template("tail.left_out_folders"),
      }),
    ),
    Match.discriminator("kind")(
      "unreachable_services",
      (item): TailSegment => ({
        text: item.names
          .map(
            (name) =>
              `${name} is not reachable from the Linux sandbox yet: Outer does not carry raw TCP out of this Task's sandbox, so you have no ${serviceEnvironmentName(name, "HOST")} or ${serviceEnvironmentName(name, "PORT")} for it.`,
          )
          .join("\n"),
        source: template("tail.unreachable_services"),
      }),
    ),
    Match.discriminator("kind")(
      "execution",
      (item): TailSegment => ({
        text: `Attempt runs on ${item.harness} (${item.model})${item.spaceDefault ? ", Space default" : ""}.`,
        source: template("tail.execution"),
      }),
    ),
    Match.discriminator("kind")(
      "agent_harnesses",
      (item): TailSegment => ({
        text: [
          ...(item.harnesses.length === 1
            ? []
            : [
                `Allowed harnesses: ${item.harnesses.join(", ")} (other harnesses expose their own tool sets).`,
              ]),
          ...item.options.map(
            (option) =>
              `On ${option.harness} (${option.label}): ${option.description}`,
          ),
          "Use the available model list to choose a model for a child Task.",
        ].join("\n"),
        source: template("tail.agent_harnesses"),
      }),
    ),
    Match.discriminator("kind")(
      "sent_from_another_space",
      (item): TailSegment => ({
        text: item.modelChosen
          ? "Another Space chose your model. Do the work yourself under this Space's other rules."
          : `Plan under this Space's rules. ${PERSON_THEN_RULE} If this requires another selection, delegate the goal to one child and wait. Otherwise do the work yourself.`,
        source: template("tail.sent_from_another_space"),
      }),
    ),
    Match.discriminator("kind")(
      "task_model_choice",
      (): TailSegment => ({
        text: `${PERSON_THEN_RULE} Name the requested Place on each call that needs it.`,
        source: template("tail.task_model_choice"),
      }),
    ),
    Match.discriminator("kind")(
      "place_rule",
      (): TailSegment => ({
        text: "If the person or .outer/rules/orchestration.md names a Place, specify it on each relevant call.",
        source: template("tail.place_rule"),
      }),
    ),
    Match.discriminator("kind")(
      "standing_task",
      (item): TailSegment => ({
        text: item.hasTriggers
          ? "Standing Task with triggers. End each run with your final message. Settle the Task only to end it permanently and stop its triggers."
          : "Standing Task. End each turn with your final message. Settle only to end it permanently.",
        source: template("tail.standing_task"),
      }),
    ),
    Match.discriminator("kind")(
      "external_context",
      (item): TailSegment => ({
        text: [
          `This Task came from outside Outer: ${listed(
            item.sources.map(
              (source) =>
                `${source.sourceExplanation.declaration.displayName} (${source.sourceExplanation.declaration.description})`,
            ),
          )}.`,
          `Source: ${item.sourceClass}; events: ${listed(item.semanticEventClasses)}; operations you may use: ${listed(item.operationNames)}.`,
          `Why it reached you: ${item.selectionReason}`,
        ].join(" "),
        source: template("tail.external_context"),
      }),
    ),
    Match.exhaustive,
  )
}

export function renderVolatileInstructionTail(
  input: VolatileInstructionTail,
): Effect.Effect<RenderedVolatileInstructionTail> {
  return Effect.sync(() => {
    const encoder = new TextEncoder()
    let renderedBytes = ""
    let byteOffset = 0
    const spans: Array<RenderProvenanceMap["spans"][number]> = []
    for (const [index, item] of input.items.entries()) {
      const segment = renderTailItem(item)
      const text = `${index === 0 ? "" : "\n"}${segment.text}`
      const byteLength = encoder.encode(text).byteLength
      spans.push({
        byteStart: byteOffset,
        byteEnd: byteOffset + byteLength,
        source: segment.source,
      })
      byteOffset += byteLength
      renderedBytes += text
    }
    return {
      renderedBytes,
      provenanceMap: Schema.decodeUnknownSync(RenderProvenanceMapSchema)({
        byteLength: byteOffset,
        spans,
      }),
    }
  })
}
