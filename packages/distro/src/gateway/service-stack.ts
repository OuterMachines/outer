import type {
  GatewayDatabase,
  GatewayModule,
  GatewayObservability,
  GatewayRouteContribution,
  GatewayRuntimeContribution,
  GatewayService,
  GatewayTransportRoute,
} from "@outer/gate"
import type { GatewayUnknownValue } from "@outer/gate/contracts/common"
import type { GatewayRuntimeFoundation } from "@outer/gate/runtime"
import type { Effect, Layer, Scope } from "effect"
import type { HttpRouter, HttpServerRequest } from "effect/http"
import type {
  ServicesReadAtBuild,
  ServicesReadLater,
} from "#outer/gateway/reads-later"

type StackedService<ROut, E, RIn> = {
  readonly id: string
  readonly displayName?: string
  readonly provides?: string[]
  readonly layer: Layer.Layer<ROut, E, RIn>
}

type StackTypes<Requires, Provides> = {
  readonly requires: Requires
  readonly provides: Provides
}

type GatewayServiceStack<Requires, Provides> = {
  readonly services: GatewayService[]
  readonly types?: (
    types: StackTypes<Requires, Provides>,
  ) => StackTypes<Requires, Provides>
  readonly with: <ROut, E, RIn>(
    service: StackedService<ROut, E, RIn>,
  ) => GatewayServiceStack<Requires | Exclude<RIn, Provides>, Provides | ROut>
}

const stackOf = <Requires, Provides>(
  services: GatewayService[],
): GatewayServiceStack<Requires, Provides> => ({
  services,
  with: (service) => stackOf([...services, service]),
})

export const gatewayServiceStack = () => stackOf<never, never>([])

type Hook<R> = () => Effect.Effect<void, GatewayUnknownValue, R>

type Declared<R> = {
  readonly run: Effect.Effect<void, GatewayUnknownValue, R>
}

type ModuleParts<
  Base,
  BaseNeeds,
  Stored,
  StoredNeeds,
  Schema,
  Seeded,
  Observed,
  ObservedNeeds,
  Routed,
  Projects,
  Starts,
  PreparesStop,
  Stops,
> = Pick<GatewayModule, "id" | "displayName" | "description" | "requires"> & {
  readonly routes?: Array<Omit<GatewayRouteContribution, "register">>
  readonly repositories?: Layer.Layer<Base, GatewayUnknownValue, BaseNeeds>
  readonly transportRoutes?: Array<
    Omit<GatewayTransportRoute, "layer"> & {
      readonly layer: Layer.Layer<never, never, Routed>
    }
  >
  readonly runtime?: Pick<
    GatewayRuntimeContribution,
    "apps" | "auth" | "plugins" | "spaces"
  > & {
    readonly database?: Omit<
      GatewayDatabase,
      "layer" | "schemaDeclaration" | "seeds"
    > & {
      readonly layer: Layer.Layer<Stored, GatewayUnknownValue, StoredNeeds>
      readonly schemaDeclaration?: Declared<Schema>
      readonly seeds?: Array<Declared<Seeded> & { readonly id: string }>
    }
    readonly observability?: Omit<GatewayObservability, "layer"> & {
      readonly layer: Layer.Layer<Observed, GatewayUnknownValue, ObservedNeeds>
    }
  }
  readonly lifecycle?: {
    readonly project?: Hook<Projects>
    readonly start?: Hook<Starts>
    readonly prepareStop?: Hook<PreparesStop>
    readonly stop?: Hook<Stops>
  }
}

type RouteNeeds<Routed> = Exclude<
  | Exclude<Routed, HttpRouter.Request<string, unknown>>
  | HttpRouter.Request.Only<"Requires", Routed>,
  HttpRouter.HttpRouter | HttpServerRequest.HttpServerRequest
>

type Parts = {
  readonly requires: unknown
  readonly provides: unknown
  readonly base: unknown
  readonly baseNeeds: unknown
  readonly stored: unknown
  readonly storedNeeds: unknown
  readonly foundationNeeds: unknown
  readonly runs: unknown
}

type Composition<Composed extends Parts> = {
  readonly parts?: (parts: Composed) => Composed
}

type ComposedGatewayModule<Composed extends Parts> = GatewayModule & {
  readonly composition: Composition<Composed>
}

type AnyComposedGatewayModule = GatewayModule & {
  readonly composition: { readonly parts?: (parts: never) => object }
}

export const composedGatewayModule = <
  Requires,
  Provides,
  Base = never,
  BaseNeeds = never,
  Stored = never,
  StoredNeeds = never,
  Schema = never,
  Seeded = never,
  Observed = never,
  ObservedNeeds = never,
  Routed = never,
  Projects = never,
  Starts = never,
  PreparesStop = never,
  Stops = never,
>(
  module: ModuleParts<
    Base,
    BaseNeeds,
    Stored,
    StoredNeeds,
    Schema,
    Seeded,
    Observed,
    ObservedNeeds,
    Routed,
    Projects,
    Starts,
    PreparesStop,
    Stops
  >,
  stack: GatewayServiceStack<Requires, Provides>,
): ComposedGatewayModule<{
  readonly requires: ServicesReadAtBuild<Requires>
  readonly provides: Provides
  readonly base: Base
  readonly baseNeeds: BaseNeeds
  readonly stored: Stored
  readonly storedNeeds: StoredNeeds | Exclude<Schema, Stored>
  readonly foundationNeeds: ObservedNeeds
  readonly runs:
    | ServicesReadLater<Requires>
    | RouteNeeds<Routed>
    | Seeded
    | Projects
    | Starts
    | PreparesStop
    | Stops
}> => ({ ...module, services: stack.services, composition: {} })

type Of<Module, Part extends keyof Parts> = Module extends {
  readonly composition: {
    readonly parts?: (parts: never) => infer Composed extends Parts
  }
}
  ? Composed[Part]
  : never

export type ProvidedBy<Module> =
  | Of<Module, "stored">
  | Of<Module, "base">
  | Of<Module, "provides">

type AlwaysThere<Modules extends ReadonlyArray<unknown>> = {
  readonly [Index in keyof Modules]: null extends Modules[Index]
    ? never
    : Modules[Index]
}[number]

type OneOfSeveral<Alternatives, Each = Alternatives> = Each extends unknown
  ? [Alternatives] extends [Each]
    ? never
    : { readonly oneOfSeveral: Each }
  : never

declare const providedByNoLayer: unique symbol

interface ProvidedByNoLayer {
  readonly [providedByNoLayer]: never
}

type MissingInOrder<
  Provided,
  Modules extends ReadonlyArray<unknown>,
> = Modules extends readonly []
  ? never
  : Modules extends readonly [infer Module, ...infer Rest]
    ? [NonNullable<Module>] extends [AnyComposedGatewayModule]
      ? [OneOfSeveral<NonNullable<Module>>] extends [never]
        ? [ProvidedByNoLayer] extends [ProvidedBy<Module>]
          ? { readonly providesAnything: Module }
          :
              | Exclude<Of<Module, "requires">, Provided>
              | MissingInOrder<
                  | Provided
                  | (null extends Module ? never : Of<Module, "provides">),
                  Rest
                >
        : OneOfSeveral<NonNullable<Module>>
      : { readonly notComposed: Module }
    : { readonly notInOrder: Modules }

type Founded<Host, Module> =
  | GatewayRuntimeFoundation
  | Host
  | Of<Module, "stored">
  | Of<Module, "base">

type Refused<Lacking> = Lacking extends infer Service
  ? { readonly missing: Service }
  : never

type MissingAtRun<Host, There, Modules extends ReadonlyArray<unknown>> = {
  readonly [Index in keyof Modules]: Exclude<
    Of<Modules[Index], "runs">,
    | Founded<Host, There>
    | Of<There, "provides">
    | ProvidedBy<Modules[Index]>
    | Scope.Scope
  >
}[number]

type Missing<Host, Served, Modules extends ReadonlyArray<unknown>> =
  | Exclude<
      | Of<Modules[number], "foundationNeeds">
      | Of<Modules[number], "storedNeeds">,
      GatewayRuntimeFoundation | Host
    >
  | Exclude<
      Of<Modules[number], "baseNeeds">,
      GatewayRuntimeFoundation | Host | Of<AlwaysThere<Modules>, "stored">
    >
  | MissingInOrder<Founded<Host, AlwaysThere<Modules>>, Modules>
  | MissingAtRun<Host, AlwaysThere<Modules>, Modules>
  | Exclude<
      Served,
      Founded<Host, AlwaysThere<Modules>> | Of<AlwaysThere<Modules>, "provides">
    >
  | OneOfSeveral<Modules>

export const gatewayModulesInOrder =
  <Host, Served>() =>
  <const Modules extends ReadonlyArray<AnyComposedGatewayModule | null>>(
    modules: Modules &
      ([Missing<Host, Served, Modules>] extends [never]
        ? unknown
        : Refused<Missing<Host, Served, Modules>>),
  ): GatewayModule[] =>
    modules.filter((module) => module !== null)
