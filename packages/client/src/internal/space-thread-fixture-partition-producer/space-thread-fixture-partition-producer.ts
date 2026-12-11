import { makeSetupProviderFixtureLayer } from "#internal/setup-provider-fixture"
import {
  SpaceThreadTranscriptSchema,
  type SpaceThreadTranscript,
} from "#internal/space-thread-contract"
import { SPACE_THREAD_FIXTURE_VIEWER } from "#internal/space-thread-fixture"
import type { SpaceThreadFixtureOptions } from "#internal/space-thread-fixture-options"
import { makeCreationFixtureLayer } from "#internal/creation-fixture"
import type { OuterClientCreation } from "#creation-data"
import type { OuterClientProviderConnections } from "#provider-connections-data"
import type {
  ConstellationPartitionBinding,
  ConstellationPartitionProducer,
} from "@outer/constellation"
import { OuterNameSchema } from "@outer/gate/contracts/addresses"
import { Effect, Layer, Schema, Scope } from "effect"

import type { OuterClientAppSettings } from "#internal/app-settings"
import { makeAppSettingsFixtureLayer } from "#internal/app-settings-fixture"
import { makeEmptyShellFixturePartitionProducer } from "#internal/empty-shell-fixture-partition-producer"
import type { OuterClientComputers } from "#internal/computers"
import { makeComputersFixtureLayer } from "#internal/computers-fixture"
import { makeComputerStorageFixtureLayer } from "#internal/computer-storage-fixture"
import { makeNetworkOptionsFixtureLayer } from "#internal/network-options-fixture"
import type { OuterClientPlugins } from "#internal/plugins"
import { makePluginsFixtureLayer } from "#internal/plugins-fixture"
import type { OuterClientSetup } from "#internal/setup"
import { setupUnavailable } from "#internal/setup-contract"
import { makeSetupFixtureLayer } from "#internal/setup-fixture"
import { OuterClientSpaceThread } from "#internal/space-thread"
import { makeSpaceThreadFixtureLayer } from "#internal/space-thread-fixture"

type SpaceThreadFixtureServices =
  | OuterClientSpaceThread
  | OuterClientAppSettings
  | OuterClientPlugins
  | OuterClientComputers
  | OuterClientSetup
  | OuterClientProviderConnections
  | OuterClientCreation

/**
 * The empty-shell fixture partition plus an in-memory Space Thread for every
 * fixture Space and an in-memory application settings record, so the client
 * fixture can open a Space route, author turns, and change settings without
 * a Gateway.
 */
export interface SpaceThreadFixturePartitionProducerOptions {
  /** Options forwarded to the Space Thread fixture; see makeSpaceThreadFixtureLayer. */
  readonly spaceThread?: Parameters<typeof makeSpaceThreadFixtureLayer>[1] &
    SpaceThreadFixtureOptions
  readonly setup?: Parameters<typeof makeSetupFixtureLayer>[0]
}

export const makeSpaceThreadFixturePartitionProducer = (
  options?: SpaceThreadFixturePartitionProducerOptions,
): Effect.Effect<
  ConstellationPartitionProducer<SpaceThreadFixtureServices, never, never>,
  never,
  Scope.Scope
> =>
  makeEmptyShellFixturePartitionProducer().pipe(
    Effect.map((emptyShellProducer) => {
      const producer: ConstellationPartitionProducer<
        SpaceThreadFixtureServices,
        never,
        never
      > = (identity) =>
        emptyShellProducer(identity).pipe(
          Effect.map(
            (
              binding,
            ): ConstellationPartitionBinding<
              SpaceThreadFixtureServices,
              never
            > => {
              const createdTranscripts = new Map<
                string,
                SpaceThreadTranscript
              >()
              const voiceLayer = makeSpaceThreadFixtureLayer(undefined, {
                ...options?.spaceThread,
                transcriptFor: (slug) =>
                  createdTranscripts.get(slug) ??
                  options?.spaceThread?.transcriptFor?.(slug),
              })
              const setupLayer = Layer.unwrap(
                Effect.map(OuterClientSpaceThread, (spaceThread) =>
                  makeSetupFixtureLayer(
                    { ...options?.setup, slug: "outer" },
                    (main) =>
                      spaceThread
                        .updateSettings({
                          space:
                            Schema.decodeUnknownSync(OuterNameSchema)("outer"),
                          patch: {
                            displayName: main.name,
                            spaceAvatar: main.avatar,
                            ...(main.color === null
                              ? {}
                              : { spaceColor: main.color }),
                          },
                        })
                        .pipe(
                          Effect.mapError(() =>
                            setupUnavailable(
                              "request-refused",
                              "Your bot’s appearance could not be saved.",
                            ),
                          ),
                        ),
                  ),
                ),
              ).pipe(Layer.provide(voiceLayer))
              return Object.freeze({
                layer: Layer.mergeAll(
                  binding.layer,
                  voiceLayer,
                  makeAppSettingsFixtureLayer(),
                  makePluginsFixtureLayer(),
                  makeCreationFixtureLayer(
                    options?.spaceThread?.spaceCount,
                    (space) => {
                      createdTranscripts.set(
                        space.slug,
                        Schema.decodeUnknownSync(SpaceThreadTranscriptSchema)({
                          version: 1,
                          viewer: SPACE_THREAD_FIXTURE_VIEWER,
                          space: {
                            slug: space.slug,
                            name: space.displayName,
                            avatar: space.spaceAvatar,
                            color: space.spaceColor ?? undefined,
                          },
                          settings: { description: space.description ?? "" },
                          runningRoots: 0,
                          messages: [],
                          threadRepliesSupported: true,
                          reactionsSupported: true,
                        }),
                      )
                    },
                  ),
                  makeComputersFixtureLayer(),
                  makeComputerStorageFixtureLayer(),
                  makeNetworkOptionsFixtureLayer(),
                  setupLayer,
                  makeSetupProviderFixtureLayer.pipe(Layer.provide(setupLayer)),
                ),
                retire: binding.retire,
              })
            },
          ),
        )
      return producer
    }),
  )
