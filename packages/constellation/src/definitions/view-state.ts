import { Effect, Schema } from "effect"

import {
  type ViewStateDefinition,
  type ViewStateDefinitionConstructor,
} from "#contracts/view-state"
import { makeViewStateDefinition } from "#internal/view-state-definition"
import {
  readActionViewState,
  transitionActionViewState,
} from "#internal/action-view-state-transition"

type ContextFreeCodec = Schema.Codec<unknown, unknown>

interface ViewStateNamespace {
  readonly define: ViewStateDefinitionConstructor
  readonly read: <
    State extends ContextFreeCodec,
    Event extends ContextFreeCodec,
  >(
    definition: ViewStateDefinition<State, Event>,
  ) => Effect.Effect<State["Type"]>
  readonly transition: <
    State extends ContextFreeCodec,
    Event extends ContextFreeCodec,
  >(
    definition: ViewStateDefinition<State, Event>,
    encodedEvent: Schema.Codec.Encoded<Event>,
  ) => Effect.Effect<void>
}

export const ViewState: ViewStateNamespace = {
  define: makeViewStateDefinition,
  read: <State extends ContextFreeCodec, Event extends ContextFreeCodec>(
    definition: ViewStateDefinition<State, Event>,
  ): Effect.Effect<State["Type"]> => readActionViewState(definition),
  transition: <State extends ContextFreeCodec, Event extends ContextFreeCodec>(
    definition: ViewStateDefinition<State, Event>,
    encodedEvent: Schema.Codec.Encoded<Event>,
  ): Effect.Effect<void> => transitionActionViewState(definition, encodedEvent),
}
