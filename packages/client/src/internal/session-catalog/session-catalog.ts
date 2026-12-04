import type {
  ConstellationApplication,
  Projection,
  ProjectionSnapshot,
} from "@outer/constellation"
import {
  installReactDomCommandShortcuts,
  type ReactDomCommandKeymapV1,
  ReactDomCommandKeymapV1Schema,
} from "@outer/constellation/react-dom"
import { SpaceListResultSchema } from "@outer/gate/contracts/spaces"
import { Effect, Exit, Option, Queue, Schema, Scope } from "effect"

import { OuterClientSpaceCatalogSchema } from "#internal/client-root-contract"
import {
  commandKeymapFromKeybindings,
  GatewayClientKeybindingsSchema,
} from "#internal/command-keymap-rules"
import type { ClientGatewayFetch } from "#internal/gateway-request"
import {
  identityColorValue,
  OuterIdentityColorIdSchema,
} from "#internal/identity-palette"

const OuterClientSessionCatalogSchema = Schema.Struct({
  commandKeymap: ReactDomCommandKeymapV1Schema,
  spaceCatalog: OuterClientSpaceCatalogSchema,
})

export type OuterClientSessionCatalog =
  typeof OuterClientSessionCatalogSchema.Type

export interface OuterClientSessionCatalogStore extends Projection<
  typeof OuterClientSessionCatalogSchema
> {
  readonly get: () => OuterClientSessionCatalog
  readonly set: (next: OuterClientSessionCatalog) => void
}

export const emptyOuterClientSessionCatalog: OuterClientSessionCatalog =
  Object.freeze({
    commandKeymap: Object.freeze({ version: 1 as const, entries: [] }),
    spaceCatalog: [],
  })

export const makeOuterClientSessionCatalogStore = (
  initial: OuterClientSessionCatalog = emptyOuterClientSessionCatalog,
): OuterClientSessionCatalogStore => {
  let snapshot: ProjectionSnapshot<typeof OuterClientSessionCatalogSchema> =
    Object.freeze({ version: 0, value: initial })
  const listeners = new Set<() => void>()
  return {
    id: "outer.client.session-catalog",
    schema: OuterClientSessionCatalogSchema,
    getSnapshot: () => snapshot,
    get: () => snapshot.value,
    subscribe: (listener) => {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    set: (next) => {
      snapshot = Object.freeze({ version: snapshot.version + 1, value: next })
      for (const listener of listeners) listener()
    },
  }
}

export const sessionSpaceCatalog = (
  spaces: ReadonlyArray<{
    readonly slug: string
    readonly displayName: string
    readonly description?: string | null | undefined
    readonly spaceAvatar?: string | null | undefined
    readonly spaceColor?: string | null | undefined
  }>,
): OuterClientSessionCatalog["spaceCatalog"] =>
  spaces.map((space) => ({
    id: space.slug,
    label: space.displayName,
    avatar: space.spaceAvatar || undefined,
    color: identityColorValue(
      Option.getOrUndefined(
        Schema.decodeUnknownOption(OuterIdentityColorIdSchema)(
          space.spaceColor,
        ),
      ),
    ),
    description: space.description ?? "",
  }))

const okData = <A, I>(schema: Schema.Codec<A, I>) =>
  Schema.Struct({ ok: Schema.Literal(true), data: schema })

const getJson = (request: ClientGatewayFetch, path: string) =>
  Effect.tryPromise((signal) => request({ method: "GET", path, signal })).pipe(
    Effect.timeout("30 seconds"),
    Effect.flatMap((response) =>
      response.status >= 200 && response.status < 300
        ? Effect.succeed(response.body)
        : Effect.fail(new Error(`The Gateway refused ${path}.`)),
    ),
  )

export const loadOuterClientSessionCatalog = (input: {
  readonly request: ClientGatewayFetch
  readonly platform: string
}): Effect.Effect<OuterClientSessionCatalog, Error> =>
  Effect.all(
    {
      spaces: getJson(input.request, "/gateway/v1/internal/spaces").pipe(
        Effect.flatMap(
          Schema.decodeUnknownEffect(okData(SpaceListResultSchema)),
        ),
      ),
      keybindings: getJson(
        input.request,
        "/gateway/v1/internal/users/me/keybindings",
      ).pipe(
        Effect.flatMap(
          Schema.decodeUnknownEffect(okData(GatewayClientKeybindingsSchema)),
        ),
      ),
    },
    { concurrency: 2 },
  ).pipe(
    Effect.map(
      ({ spaces, keybindings }): OuterClientSessionCatalog => ({
        spaceCatalog: sessionSpaceCatalog(spaces.data.spaces),
        commandKeymap: commandKeymapFromKeybindings({
          rules: keybindings.data.rules,
          platform: input.platform,
        }),
      }),
    ),
    Effect.mapError(
      () => new Error("Could not load your Spaces and keyboard shortcuts."),
    ),
  )

export const installSessionCommandShortcuts = (input: {
  readonly application: ConstellationApplication
  readonly catalog: OuterClientSessionCatalogStore
}) =>
  Effect.gen(function* () {
    const changes = yield* Queue.unbounded<void>()
    const unsubscribe = input.catalog.subscribe(() => {
      Queue.offerUnsafe(changes, undefined)
    })
    yield* Effect.addFinalizer(() => Effect.sync(unsubscribe))
    const install = (keymap: ReactDomCommandKeymapV1) =>
      Effect.gen(function* () {
        const scope = yield* Scope.make("sequential")
        yield* Scope.provide(scope)(
          installReactDomCommandShortcuts({
            application: input.application,
            keymap,
          }),
        )
        return { keymap, scope }
      })
    let installed = yield* install(input.catalog.get().commandKeymap)
    yield* Effect.addFinalizer(() => Scope.close(installed.scope, Exit.void))
    yield* Effect.forkScoped(
      Effect.forever(
        Queue.take(changes).pipe(
          Effect.andThen(
            Effect.gen(function* () {
              const next = input.catalog.get().commandKeymap
              if (next === installed.keymap) return
              yield* Scope.close(installed.scope, Exit.void)
              installed = yield* install(next)
            }),
          ),
        ),
      ).pipe(Effect.catch(() => Effect.void)),
    )
  })
