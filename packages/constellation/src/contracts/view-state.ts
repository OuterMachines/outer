import { Context, Effect, Schema, Stream } from "effect"

type ContextFreeCodec = Schema.Codec<unknown, unknown>
type ServiceTags = ReadonlyArray<Context.Service.Any>

type DuplicateServiceKeys<
  Requires extends ServiceTags,
  Seen extends string = never,
> = Requires extends readonly [
  infer Head extends Context.Service.Any,
  ...infer Tail extends ServiceTags,
]
  ? Head["key"] extends Seen
    ? Head["key"] | DuplicateServiceKeys<Tail, Seen>
    : DuplicateServiceKeys<Tail, Seen | Head["key"]>
  : never

type DuplicateFreeRequires<Requires extends ServiceTags> = [
  DuplicateServiceKeys<Requires>,
] extends [never]
  ? Requires
  : never

export type ViewStateRequiredServices<Requires extends ServiceTags> =
  Context.Service.Identifier<Requires[number]>

export const ViewStateDefinitionIdSchema = Schema.String.check(
  Schema.isMinLength(1),
  Schema.isMaxLength(128),
  Schema.isPattern(/^[a-z][a-z0-9]*(?:[.-][a-z0-9]+)*$/u),
).pipe(Schema.brand("ViewStateDefinitionId"))
export type ViewStateDefinitionId = Schema.Schema.Type<
  typeof ViewStateDefinitionIdSchema
>

export const ViewStateDefinitionTypeId: unique symbol = Symbol(
  "@outer/constellation/ViewStateDefinition",
)
declare const ViewStateDefinitionInitialTypeId: unique symbol

export interface ViewStateDefinition<
  State extends ContextFreeCodec = ContextFreeCodec,
  Event extends ContextFreeCodec = ContextFreeCodec,
  Requires extends ServiceTags = ServiceTags,
  InitialMode extends "static" | "acquired" = "static" | "acquired",
> {
  readonly [ViewStateDefinitionTypeId]: typeof ViewStateDefinitionTypeId
  readonly id: ViewStateDefinitionId
  readonly scope: "surface"
  readonly state: State
  readonly event: Event
  readonly [ViewStateDefinitionInitialTypeId]?: {
    readonly requires: Requires
    readonly mode: InitialMode
  }
}

interface ViewStateDefinitionCommonInput<
  State extends ContextFreeCodec,
  Event extends ContextFreeCodec,
> {
  readonly id: Schema.Codec.Encoded<typeof ViewStateDefinitionIdSchema>
  readonly scope: "surface"
  readonly state: State
  readonly event: Event
  readonly reduce: (state: State["Type"], event: Event["Type"]) => State["Type"]
}

type ViewStateFollowEnvelope<
  State extends ContextFreeCodec,
  Event extends ContextFreeCodec,
> =
  | {
      readonly version: 1
      readonly _tag: "initial"
      readonly state: Schema.Codec.Encoded<State>
    }
  | {
      readonly version: 1
      readonly _tag: "event"
      readonly event: Schema.Codec.Encoded<Event>
    }

export interface ViewStateDefinitionConstructor {
  <
    State extends ContextFreeCodec,
    Event extends ContextFreeCodec,
    const Requires extends ServiceTags,
  >(
    input: ViewStateDefinitionCommonInput<State, Event> & {
      readonly initial: {
        readonly requires: Requires & DuplicateFreeRequires<NoInfer<Requires>>
        readonly acquire: Effect.Effect<
          Schema.Codec.Encoded<State>,
          never,
          ViewStateRequiredServices<Requires>
        >
      }
    },
  ): ViewStateDefinition<State, Event, Requires, "acquired">
  <
    State extends ContextFreeCodec,
    Event extends ContextFreeCodec,
    const Requires extends ServiceTags,
  >(
    input: ViewStateDefinitionCommonInput<State, Event> & {
      readonly initial: {
        readonly requires: Requires & DuplicateFreeRequires<NoInfer<Requires>>
        readonly follow: Effect.Effect<
          Stream.Stream<ViewStateFollowEnvelope<State, Event>>,
          never,
          ViewStateRequiredServices<Requires>
        >
      }
    },
  ): ViewStateDefinition<State, Event, Requires, "acquired">
  <State extends ContextFreeCodec, Event extends ContextFreeCodec>(
    input: ViewStateDefinitionCommonInput<State, Event> & {
      readonly initial: Schema.Codec.Encoded<State>
    },
  ): ViewStateDefinition<State, Event, readonly [], "static">
}
