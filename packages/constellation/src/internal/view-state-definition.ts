import { Context, Effect, Option, Predicate, Schema, Stream } from "effect"

import type { ActionDefinition } from "#contracts/action"
import {
  type ViewStateDefinition,
  type ViewStateDefinitionId,
  type ViewStateRequiredServices,
  ViewStateDefinitionIdSchema,
  ViewStateDefinitionTypeId,
} from "#contracts/view-state"
import { Action } from "#definitions/action"
import type { RuntimeIdentity } from "#internal/runtime-identity"

type ContextFreeCodec = Schema.Codec<unknown, unknown>
type ServiceTags = ReadonlyArray<Context.Service.Any>
type ViewStateDeclarationReducer = (...values: ReadonlyArray<never>) => never
type ViewStateDeclarationAcquire = Effect.Effect<never>
type ViewStateDeclarationFollow = Effect.Effect<Stream.Stream<never>>

export type ViewStateFollowEnvelope<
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

interface ViewStateDefinitionInput<
  State extends ContextFreeCodec,
  Event extends ContextFreeCodec,
> {
  readonly id: Schema.Codec.Encoded<typeof ViewStateDefinitionIdSchema>
  readonly scope: "surface"
  readonly state: State
  readonly event: Event
  readonly reduce: (state: State["Type"], event: Event["Type"]) => State["Type"]
}

type StaticViewStateDefinitionInput<
  State extends ContextFreeCodec,
  Event extends ContextFreeCodec,
> = ViewStateDefinitionInput<State, Event> & {
  readonly initial: Schema.Codec.Encoded<State>
}

type AcquiredViewStateDefinitionInput<
  State extends ContextFreeCodec,
  Event extends ContextFreeCodec,
  Requires extends ServiceTags,
> = ViewStateDefinitionInput<State, Event> &
  (
    | {
        readonly initial: {
          readonly requires: Requires
          readonly acquire: Effect.Effect<
            Schema.Codec.Encoded<State>,
            never,
            ViewStateRequiredServices<Requires>
          >
        }
      }
    | {
        readonly initial: {
          readonly requires: Requires
          readonly follow: Effect.Effect<
            Stream.Stream<ViewStateFollowEnvelope<State, Event>>,
            never,
            ViewStateRequiredServices<Requires>
          >
        }
      }
  )

const isAcquiredViewStateDefinitionInput = <
  State extends ContextFreeCodec,
  Event extends ContextFreeCodec,
  Requires extends ServiceTags,
>(
  input:
    | StaticViewStateDefinitionInput<State, Event>
    | AcquiredViewStateDefinitionInput<State, Event, Requires>,
): input is AcquiredViewStateDefinitionInput<State, Event, Requires> =>
  Predicate.isObject(input.initial) &&
  "requires" in input.initial &&
  ("acquire" in input.initial || "follow" in input.initial)

const ViewStateDiagnosticsSchema = Schema.Struct({
  redacted: Schema.Literal(true),
})

export interface ViewStateReducerCommand {
  readonly event: unknown
}

export class ViewStateReducerAuthority extends Context.Service<
  ViewStateReducerAuthority,
  { readonly reduce: (command: ViewStateReducerCommand) => Effect.Effect<void> }
>()("@outer/constellation/internal/ViewStateReducerAuthority") {}

type ViewStateGeneratedAction<Event extends ContextFreeCodec> =
  ActionDefinition<
    Event,
    typeof Schema.Void,
    typeof Schema.Never,
    readonly [typeof ViewStateReducerAuthority],
    never,
    typeof ViewStateDiagnosticsSchema,
    typeof Schema.Never
  >

const ViewStateDefinitionInspectionTypeId = Symbol(
  "@outer/constellation/ViewStateDefinitionInspection",
)

interface ViewStateDefinitionInspection<
  State extends ContextFreeCodec,
  Event extends ContextFreeCodec,
  Requires extends ServiceTags,
  InitialMode extends "static" | "acquired",
> {
  readonly initial: InitialMode extends "static" ? State["Type"] : undefined
  readonly acquired: InitialMode extends "acquired"
    ?
        | {
            readonly _tag: "acquire"
            readonly requires: Requires
            readonly acquire: Effect.Effect<
              Schema.Codec.Encoded<State>,
              never,
              ViewStateRequiredServices<Requires>
            >
          }
        | {
            readonly _tag: "follow"
            readonly requires: Requires
            readonly follow: Effect.Effect<
              Stream.Stream<ViewStateFollowEnvelope<State, Event>>,
              never,
              ViewStateRequiredServices<Requires>
            >
          }
    : undefined
  readonly reduce: (state: State["Type"], event: Event["Type"]) => State["Type"]
  readonly action: ViewStateGeneratedAction<Event>
}

interface OpaqueViewStateDefinitionInspection {
  readonly action: ActionDefinition
}

class ViewStateDefinitionImplementation<
  State extends ContextFreeCodec,
  Event extends ContextFreeCodec,
  Requires extends ServiceTags,
  InitialMode extends "static" | "acquired",
> implements ViewStateDefinition<State, Event, Requires, InitialMode> {
  readonly [ViewStateDefinitionTypeId]: typeof ViewStateDefinitionTypeId =
    ViewStateDefinitionTypeId
  readonly scope = "surface" as const
  readonly #inspection: ViewStateDefinitionInspection<
    State,
    Event,
    Requires,
    InitialMode
  >
  readonly #action: ViewStateGeneratedAction<Event>

  constructor(
    readonly id: ViewStateDefinitionId,
    readonly state: State,
    readonly event: Event,
    inspection: Omit<
      ViewStateDefinitionInspection<State, Event, Requires, InitialMode>,
      "action"
    >,
  ) {
    this.#action = Action.define({
      id,
      input: event,
      success: Schema.Void,
      failure: Schema.Never,
      requires: [ViewStateReducerAuthority] as const,
      concurrency: { policy: "serialize" },
      diagnostics: {
        codec: ViewStateDiagnosticsSchema,
        map: () => ({ redacted: true as const }),
      },
      failurePresentation: {
        codec: Schema.Never,
        map: (failure) => failure,
      },
      run: ({ input }) =>
        Effect.flatMap(ViewStateReducerAuthority, (authority) =>
          authority.reduce({ event: input }),
        ),
    })
    this.#inspection = { ...inspection, action: this.#action }
  }

  [ViewStateDefinitionInspectionTypeId](): ViewStateDefinitionInspection<
    State,
    Event,
    Requires,
    InitialMode
  > {
    return this.#inspection
  }
}

const ViewStateStaticDeclarationSchema = Schema.Struct({
  id: ViewStateDefinitionIdSchema,
  scope: Schema.Literal("surface"),
  state: Schema.declare<ContextFreeCodec>((value): value is ContextFreeCodec =>
    Schema.isSchema(value),
  ),
  event: Schema.declare<ContextFreeCodec>((value): value is ContextFreeCodec =>
    Schema.isSchema(value),
  ),
  initial: Schema.Unknown,
  reduce: Schema.declare<ViewStateDeclarationReducer>(
    (value): value is ViewStateDeclarationReducer =>
      Predicate.isFunction(value),
  ),
})

const ViewStateServiceTagSchema = Schema.declare<Context.Service.Any>(
  Context.isKey,
)
const ViewStateAcquireEffectSchema =
  Schema.declare<ViewStateDeclarationAcquire>(
    (value): value is ViewStateDeclarationAcquire => Effect.isEffect(value),
  )
const ViewStateFollowEffectSchema = Schema.declare<ViewStateDeclarationFollow>(
  (value): value is ViewStateDeclarationFollow => Effect.isEffect(value),
)

const ViewStateAcquiredDeclarationSchema = Schema.Union([
  Schema.Struct({
    id: ViewStateDefinitionIdSchema,
    scope: Schema.Literal("surface"),
    state: Schema.declare<ContextFreeCodec>(
      (value): value is ContextFreeCodec => Schema.isSchema(value),
    ),
    event: Schema.declare<ContextFreeCodec>(
      (value): value is ContextFreeCodec => Schema.isSchema(value),
    ),
    initial: Schema.Struct({
      requires: Schema.Array(ViewStateServiceTagSchema),
      acquire: ViewStateAcquireEffectSchema,
    }),
    reduce: Schema.declare<ViewStateDeclarationReducer>(
      (value): value is ViewStateDeclarationReducer =>
        Predicate.isFunction(value),
    ),
  }),
  Schema.Struct({
    id: ViewStateDefinitionIdSchema,
    scope: Schema.Literal("surface"),
    state: Schema.declare<ContextFreeCodec>(
      (value): value is ContextFreeCodec => Schema.isSchema(value),
    ),
    event: Schema.declare<ContextFreeCodec>(
      (value): value is ContextFreeCodec => Schema.isSchema(value),
    ),
    initial: Schema.Struct({
      requires: Schema.Array(ViewStateServiceTagSchema),
      follow: ViewStateFollowEffectSchema,
    }),
    reduce: Schema.declare<ViewStateDeclarationReducer>(
      (value): value is ViewStateDeclarationReducer =>
        Predicate.isFunction(value),
    ),
  }),
])

const ViewStateRequiredServiceKeysSchema = Schema.Array(Schema.String).check(
  Schema.makeFilter((keys) =>
    keys.some((key, index) => keys.indexOf(key) !== index)
      ? "Expected duplicate-free ViewState initial service tags"
      : undefined,
  ),
)

function freezeRequires<const Requires extends ServiceTags>(
  requires: Requires,
): Requires
function freezeRequires(requires: ServiceTags): ServiceTags {
  return Object.freeze([...requires])
}

const makeStaticViewStateDefinition = <
  State extends ContextFreeCodec,
  Event extends ContextFreeCodec,
>(
  input: StaticViewStateDefinitionInput<State, Event>,
): ViewStateDefinition<State, Event, readonly [], "static"> => {
  const declaration = Schema.decodeUnknownSync(
    ViewStateStaticDeclarationSchema,
  )(input, { onExcessProperty: "error" })
  const initial = Schema.decodeUnknownSync(input.state)(input.initial, {
    onExcessProperty: "error",
  })

  return new ViewStateDefinitionImplementation(
    declaration.id,
    input.state,
    input.event,
    { initial, acquired: undefined, reduce: input.reduce },
  )
}

const makeAcquiredViewStateDefinition = <
  State extends ContextFreeCodec,
  Event extends ContextFreeCodec,
  const Requires extends ServiceTags,
>(
  input: AcquiredViewStateDefinitionInput<State, Event, Requires>,
): ViewStateDefinition<State, Event, Requires, "acquired"> => {
  const declaration = Schema.decodeUnknownSync(
    ViewStateAcquiredDeclarationSchema,
  )(input, { onExcessProperty: "error" })
  Schema.decodeUnknownSync(ViewStateRequiredServiceKeysSchema)(
    input.initial.requires.map((service) => service.key),
    { onExcessProperty: "error" },
  )
  return new ViewStateDefinitionImplementation(
    declaration.id,
    input.state,
    input.event,
    {
      initial: undefined,
      acquired:
        "acquire" in input.initial
          ? {
              _tag: "acquire",
              requires: freezeRequires(input.initial.requires),
              acquire: input.initial.acquire,
            }
          : {
              _tag: "follow",
              requires: freezeRequires(input.initial.requires),
              follow: input.initial.follow,
            },
      reduce: input.reduce,
    },
  )
}

export function makeViewStateDefinition<
  State extends ContextFreeCodec,
  Event extends ContextFreeCodec,
>(
  input: StaticViewStateDefinitionInput<State, Event>,
): ViewStateDefinition<State, Event, readonly [], "static">
export function makeViewStateDefinition<
  State extends ContextFreeCodec,
  Event extends ContextFreeCodec,
  const Requires extends ServiceTags,
>(
  input: AcquiredViewStateDefinitionInput<State, Event, Requires>,
): ViewStateDefinition<State, Event, Requires, "acquired">
export function makeViewStateDefinition<
  State extends ContextFreeCodec,
  Event extends ContextFreeCodec,
  const Requires extends ServiceTags,
>(
  input:
    | StaticViewStateDefinitionInput<State, Event>
    | AcquiredViewStateDefinitionInput<State, Event, Requires>,
): ViewStateDefinition<State, Event, Requires | readonly []> {
  if (isAcquiredViewStateDefinitionInput(input)) {
    return makeAcquiredViewStateDefinition(input)
  }
  return makeStaticViewStateDefinition(input)
}

export function inspectViewStateDefinition<
  State extends ContextFreeCodec,
  Event extends ContextFreeCodec,
  Requires extends ServiceTags,
  InitialMode extends "static" | "acquired",
>(
  candidate: ViewStateDefinition<State, Event, Requires, InitialMode>,
): Option.Option<
  ViewStateDefinitionInspection<State, Event, Requires, InitialMode>
>
export function inspectViewStateDefinition(
  candidate: RuntimeIdentity,
): Option.Option<OpaqueViewStateDefinitionInspection>
export function inspectViewStateDefinition(
  candidate: RuntimeIdentity,
): Option.Option<OpaqueViewStateDefinitionInspection> {
  return candidate instanceof ViewStateDefinitionImplementation
    ? Option.some(candidate[ViewStateDefinitionInspectionTypeId]())
    : Option.none()
}
