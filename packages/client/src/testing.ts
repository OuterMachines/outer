import type { ConstellationPartitionProducer } from "@outer/constellation"
import type { SpaceThreadFixtureOptions } from "#internal/space-thread-fixture-options"
import type { makeSetupFixtureLayer } from "#internal/setup-fixture"
import { Effect, Layer, Scope } from "effect"

import type {
  OuterClientRuntimeController,
  OuterClientServerReadinessInput,
} from "#index"
import { makeEmptyShellFixturePartitionProducer } from "#internal/empty-shell-fixture-partition-producer"
import { makeOuterClientEmptyShellHostFixture as makeInternalEmptyShellHostFixture } from "#internal/empty-shell-host-fixture"
import { makeOuterClientFixtureAppearanceLocalStateHostLayer as makeFixtureAppearanceLocalStateHostLayer } from "#internal/fixture-appearance-local-state-host"
import { makeSpaceThreadFixturePartitionProducer } from "#internal/space-thread-fixture-partition-producer"
import { OuterClientLocalStateHost } from "#local-state-host"

export {
  OuterClientFixtureCommandKeymap,
  OuterClientFixtureSpaceCatalog,
} from "#fixture-shell"

interface OuterClientEmptyShellHostFixture {
  readonly initialServer: OuterClientServerReadinessInput
  readonly install: (
    controller: OuterClientRuntimeController<never, never>,
  ) => Effect.Effect<never>
}

export const makeOuterClientEmptyShellFixturePartitionProducer: () => Effect.Effect<
  ConstellationPartitionProducer<never, never, never>,
  never,
  Scope.Scope
> = () =>
  makeEmptyShellFixturePartitionProducer().pipe(
    Effect.map((internalProducer) => {
      const producer: ConstellationPartitionProducer<never, never, never> = (
        identity,
      ) => internalProducer(identity)
      return producer
    }),
  )

export type { SpaceThreadFixtureOptions as OuterClientSpaceThreadFixtureOptions } from "#internal/space-thread-fixture-options"
export {
  readSpaceThreadFixtureOptions as readOuterClientSpaceThreadFixtureOptions,
  SPACE_THREAD_FIXTURE_PRELOAD_STORAGE_KEY as OUTER_CLIENT_SPACE_THREAD_FIXTURE_PRELOAD_STORAGE_KEY,
  SPACE_THREAD_FIXTURE_STREAM_STORAGE_KEY as OUTER_CLIENT_SPACE_THREAD_FIXTURE_STREAM_STORAGE_KEY,
} from "#internal/space-thread-fixture-options"

export const makeOuterClientSpaceThreadFixturePartitionProducer: (options?: {
  readonly spaceThread?: SpaceThreadFixtureOptions | undefined
  readonly setup?: Parameters<typeof makeSetupFixtureLayer>[0] | undefined
}) => Effect.Effect<
  ConstellationPartitionProducer<never, never, never>,
  never,
  Scope.Scope
> = (options) =>
  makeSpaceThreadFixturePartitionProducer(options).pipe(
    Effect.map((internalProducer) => {
      const producer: ConstellationPartitionProducer<never, never, never> = (
        identity,
      ) => internalProducer(identity)
      return producer
    }),
  )

export const makeOuterClientFixtureAppearanceLocalStateHostLayer: () => Layer.Layer<OuterClientLocalStateHost> =
  () => makeFixtureAppearanceLocalStateHostLayer()

export const makeOuterClientEmptyShellHostFixture: () => Effect.Effect<
  OuterClientEmptyShellHostFixture,
  never,
  Scope.Scope
> = () => makeInternalEmptyShellHostFixture()
