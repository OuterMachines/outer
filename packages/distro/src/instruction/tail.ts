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
    selection: NonEmptyStringSchema,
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
  "Use the model, reasoning and place the person asked for in their messages; for anything they did not name, use this Space's orchestration rule (.outer/rules/orchestration.md), if it has one."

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
    Match.discriminator("kind")(
      "budget_state",
      (item): TailSegment => ({
        text: `Budget: ${item.modelTokensRemaining ?? "uncapped"} model tokens and ${item.wallClockMsRemaining ?? "uncapped"} ms remain.`,
        source: template("tail.budget_state"),
      }),
    ),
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
        text: [
          `This Attempt runs on the ${item.harness} harness with the model ${item.model} (execution selection ${item.selection}).`,
          ...(item.spaceDefault
            ? [
                "That is this Space's default, so a Task you create that names no model runs on it too.",
              ]
            : []),
        ].join(" "),
        source: template("tail.execution"),
      }),
    ),
    Match.discriminator("kind")(
      "agent_harnesses",
      (item): TailSegment => ({
        text: [
          `This Space's agent can run Tasks on these harnesses: ${item.harnesses.join(", ")}.`,
          ...item.options.map(
            (option) =>
              `On ${option.harness}, "${option.label}" is on: ${option.description}`,
          ),
          ...(item.harnesses.length === 1
            ? []
            : [
                "A Task on another harness has that harness's tools, not yours: what your own tools lack may be there.",
              ]),
          "The models tool lists each harness's models in the form create_task's model takes.",
        ].join("\n"),
        source: template("tail.agent_harnesses"),
      }),
    ),
    Match.discriminator("kind")(
      "sent_from_another_space",
      (item): TailSegment => ({
        text: item.modelChosen
          ? "You were sent here from another Space by a Task that chose the model you run on for this work, so do the work yourself; for anything it left open, use this Space's rules."
          : `You were sent here from another Space, so you plan this work under this Space's rules. ${PERSON_THEN_RULE} If that differs from what you run on, create one child with those values, give it the whole goal and wait on it; otherwise do the work yourself.`,
        source: template("tail.sent_from_another_space"),
      }),
    ),
    Match.discriminator("kind")(
      "task_model_choice",
      (): TailSegment => ({
        text: `${PERSON_THEN_RULE} Make that place the one in use for your own calls with places use.`,
        source: template("tail.task_model_choice"),
      }),
    ),
    Match.discriminator("kind")(
      "place_rule",
      (): TailSegment => ({
        text: "When the person or this Space's orchestration rule (.outer/rules/orchestration.md) names a place for this work, make it the one in use with places use.",
        source: template("tail.place_rule"),
      }),
    ),
    Match.discriminator("kind")(
      "standing_task",
      (item): TailSegment => ({
        text: item.hasTriggers
          ? "This is a standing Task that runs each time its triggers fire. End each run with your last message and do not call update_task settle when a run finishes: calling update_task settle permanently ends this Task and stops its triggers. Call update_task settle only if you mean to permanently end it."
          : "This is a standing Task that stays open across runs. End each turn with your last message and do not call update_task settle when a turn finishes: calling update_task settle permanently ends this Task. Call update_task settle only if you mean to permanently end it.",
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
