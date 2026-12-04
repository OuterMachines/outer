import { Context, Effect, Layer } from "effect"

declare const readLater: unique symbol

interface ReadLater<Service> {
  readonly [readLater]: Service
}

type EachReadLater<Service> = Service extends unknown
  ? ReadLater<Service>
  : never

export type ServicesReadLater<Requirement> =
  Requirement extends ReadLater<infer Service> ? Service : never

export type ServicesReadAtBuild<Requirement> =
  Requirement extends ReadLater<unknown> ? never : Requirement

type EachIsNeeded<Later, Needed> = [Exclude<Later, Needed>] extends [never]
  ? unknown
  : { readonly notNeeded: Exclude<Later, Needed> }

const nothingYet = <Later>() =>
  Layer.effectContext(
    Effect.as(
      Effect.context<EachReadLater<Later>>(),
      Context.makeUnsafe<Later>(new Map()),
    ),
  )

export const readsLater =
  <Later>() =>
  <ROut, E, RIn>(
    layer: Layer.Layer<ROut, E, RIn> & EachIsNeeded<Later, RIn>,
  ): Layer.Layer<ROut, E, Exclude<RIn, Later> | EachReadLater<Later>> =>
    layer.pipe(Layer.provide(nothingYet<Later>()))
