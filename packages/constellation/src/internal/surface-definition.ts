import { Option, Schema } from "effect"

import { ActionDefinitionIdSchema } from "#contracts/action"
import {
  type SurfaceActionDescriptor,
  type SurfaceDefinition,
  type SurfaceDefinitionId,
  SurfaceDefinitionIdSchema,
  SurfaceDefinitionTypeId,
  type SurfaceRequiredCapabilityDescriptor,
  SurfaceRequiredCapabilityIdSchema,
  type SurfaceSemanticDescriptor,
  type SurfaceSyntheticFixtureDescriptor,
  SurfaceSyntheticFixtureIdSchema,
  type SurfaceViewStateDefinition,
} from "#contracts/surface"
import type { RuntimeIdentity } from "#internal/runtime-identity"
import { inspectViewStateDefinition } from "#internal/view-state-definition"

type ContextFreeCodec = Schema.Codec<unknown, unknown>

interface SurfaceRequiredCapabilityAuthorDescriptor<
  Codec extends ContextFreeCodec = ContextFreeCodec,
> {
  readonly id: Schema.Codec.Encoded<typeof SurfaceRequiredCapabilityIdSchema>
  readonly codec: Codec
}

interface SurfaceSyntheticFixtureAuthorDescriptor<
  Data extends ContextFreeCodec = ContextFreeCodec,
> {
  readonly id: Schema.Codec.Encoded<typeof SurfaceSyntheticFixtureIdSchema>
  readonly data: Data
}

type NormalizedRequiredCapabilities<
  Descriptors extends readonly SurfaceRequiredCapabilityAuthorDescriptor[],
> = {
  readonly [Index in keyof Descriptors]: Descriptors[Index] extends SurfaceRequiredCapabilityAuthorDescriptor<
    infer Codec
  >
    ? SurfaceRequiredCapabilityDescriptor<Codec>
    : never
}

type NormalizedActions<Descriptors extends readonly SurfaceActionDescriptor[]> =
  {
    readonly [Index in keyof Descriptors]: Descriptors[Index] extends SurfaceActionDescriptor
      ? SurfaceActionDescriptor
      : never
  }

type NormalizedFixtures<
  Descriptors extends readonly SurfaceSyntheticFixtureAuthorDescriptor[],
> = {
  readonly [Index in keyof Descriptors]: Descriptors[Index] extends SurfaceSyntheticFixtureAuthorDescriptor<
    infer Data
  >
    ? SurfaceSyntheticFixtureDescriptor<Data>
    : never
}

const SurfaceStaticDeclarationSchema = Schema.Struct({
  id: SurfaceDefinitionIdSchema,
  version: Schema.Literal(1),
  input: Schema.Unknown,
  requiredCapabilities: Schema.Array(
    Schema.Struct({
      id: SurfaceRequiredCapabilityIdSchema,
      codec: Schema.Unknown,
    }),
  ),
  actions: Schema.Array(
    Schema.Struct({
      id: ActionDefinitionIdSchema,
    }),
  ),
  semantics: Schema.Struct({
    codec: Schema.Unknown,
  }),
  fixtures: Schema.Array(
    Schema.Struct({
      id: SurfaceSyntheticFixtureIdSchema,
      data: Schema.Unknown,
    }),
  ),
  viewStates: Schema.optional(Schema.Array(Schema.Unknown)),
})

const SurfaceRequiredCapabilityIdsSchema = Schema.Array(
  SurfaceRequiredCapabilityIdSchema,
).check(
  Schema.makeFilter((ids) =>
    ids.some((id, index) => ids.indexOf(id) !== index)
      ? "Expected duplicate-free Surface required capability identifiers"
      : undefined,
  ),
)

const SurfaceActionIdsSchema = Schema.Array(ActionDefinitionIdSchema).check(
  Schema.makeFilter((ids) =>
    ids.some((id, index) => ids.indexOf(id) !== index)
      ? "Expected duplicate-free Surface Action identifiers"
      : undefined,
  ),
)

const SurfaceSyntheticFixtureIdsSchema = Schema.Array(
  SurfaceSyntheticFixtureIdSchema,
).check(
  Schema.makeFilter((ids) =>
    ids.some((id, index) => ids.indexOf(id) !== index)
      ? "Expected duplicate-free Surface synthetic fixture identifiers"
      : undefined,
  ),
)

const SurfaceViewStateIdsSchema = Schema.Array(Schema.String).check(
  Schema.makeFilter((ids) =>
    ids.some((id, index) => ids.indexOf(id) !== index)
      ? "Expected duplicate-free Surface acquired ViewState identifiers"
      : undefined,
  ),
)

function normalizeRequiredCapabilities<
  const Descriptors extends
    readonly SurfaceRequiredCapabilityAuthorDescriptor[],
>(descriptors: Descriptors): NormalizedRequiredCapabilities<Descriptors>
function normalizeRequiredCapabilities(
  descriptors: readonly SurfaceRequiredCapabilityAuthorDescriptor[],
): readonly SurfaceRequiredCapabilityDescriptor[] {
  return descriptors.map((descriptor) => ({
    id: Schema.decodeUnknownSync(SurfaceRequiredCapabilityIdSchema)(
      descriptor.id,
      { onExcessProperty: "error" },
    ),
    codec: descriptor.codec,
  }))
}

function normalizeActions<
  const Descriptors extends readonly SurfaceActionDescriptor[],
>(descriptors: Descriptors): NormalizedActions<Descriptors>
function normalizeActions(
  descriptors: readonly SurfaceActionDescriptor[],
): readonly SurfaceActionDescriptor[] {
  return descriptors.map((descriptor) => ({
    id: Schema.decodeUnknownSync(ActionDefinitionIdSchema)(descriptor.id, {
      onExcessProperty: "error",
    }),
  }))
}

function normalizeFixtures<
  const Descriptors extends readonly SurfaceSyntheticFixtureAuthorDescriptor[],
>(descriptors: Descriptors): NormalizedFixtures<Descriptors>
function normalizeFixtures(
  descriptors: readonly SurfaceSyntheticFixtureAuthorDescriptor[],
): readonly SurfaceSyntheticFixtureDescriptor[] {
  return descriptors.map((descriptor) => ({
    id: Schema.decodeUnknownSync(SurfaceSyntheticFixtureIdSchema)(
      descriptor.id,
      { onExcessProperty: "error" },
    ),
    kind: "synthetic",
    data: descriptor.data,
  }))
}

function normalizeViewStates<
  const Definitions extends readonly SurfaceViewStateDefinition[],
>(definitions: Definitions | undefined): Definitions
function normalizeViewStates(
  definitions: readonly SurfaceViewStateDefinition[] | undefined,
): readonly SurfaceViewStateDefinition[] {
  return Object.freeze([...(definitions ?? [])])
}

class SurfaceDefinitionImplementation<
  Input extends ContextFreeCodec,
  RequiredCapabilities extends readonly SurfaceRequiredCapabilityDescriptor[],
  Actions extends readonly SurfaceActionDescriptor[],
  Semantics extends SurfaceSemanticDescriptor,
  Fixtures extends readonly SurfaceSyntheticFixtureDescriptor[],
  ViewStates extends readonly SurfaceViewStateDefinition[],
> implements SurfaceDefinition<
  Input,
  RequiredCapabilities,
  Actions,
  Semantics,
  Fixtures,
  ViewStates
> {
  readonly [SurfaceDefinitionTypeId]: typeof SurfaceDefinitionTypeId =
    SurfaceDefinitionTypeId

  constructor(
    readonly id: SurfaceDefinitionId,
    readonly version: 1,
    readonly input: Input,
    readonly requiredCapabilities: RequiredCapabilities,
    readonly actions: Actions,
    readonly semantics: Semantics,
    readonly fixtures: Fixtures,
    readonly viewStates: ViewStates,
  ) {}
}

export const makeSurfaceDefinition = <
  Input extends ContextFreeCodec,
  const RequiredCapabilities extends
    readonly SurfaceRequiredCapabilityAuthorDescriptor[],
  const Actions extends readonly SurfaceActionDescriptor[],
  Semantic extends ContextFreeCodec,
  const Fixtures extends readonly SurfaceSyntheticFixtureAuthorDescriptor[],
  const ViewStates extends readonly SurfaceViewStateDefinition[] = readonly [],
>(input: {
  readonly id: Schema.Codec.Encoded<typeof SurfaceDefinitionIdSchema>
  readonly version: 1
  readonly input: Input
  readonly requiredCapabilities: RequiredCapabilities
  readonly actions: Actions
  readonly semantics: { readonly codec: Semantic }
  readonly fixtures: Fixtures
  readonly viewStates?: ViewStates
}): SurfaceDefinition<
  Input,
  NormalizedRequiredCapabilities<RequiredCapabilities>,
  NormalizedActions<Actions>,
  SurfaceSemanticDescriptor<Semantic>,
  NormalizedFixtures<Fixtures>,
  ViewStates
> => {
  const declaration = Schema.decodeUnknownSync(SurfaceStaticDeclarationSchema)(
    input,
    { onExcessProperty: "error" },
  )
  Schema.decodeUnknownSync(SurfaceRequiredCapabilityIdsSchema)(
    declaration.requiredCapabilities.map(({ id }) => id),
    { onExcessProperty: "error" },
  )
  Schema.decodeUnknownSync(SurfaceActionIdsSchema)(
    declaration.actions.map(({ id }) => id),
    { onExcessProperty: "error" },
  )
  Schema.decodeUnknownSync(SurfaceSyntheticFixtureIdsSchema)(
    declaration.fixtures.map(({ id }) => id),
    { onExcessProperty: "error" },
  )
  const viewStates = normalizeViewStates(input.viewStates)
  for (const definition of viewStates) {
    const inspection = Option.getOrUndefined(
      inspectViewStateDefinition(definition),
    )
    if (inspection === undefined || inspection.acquired === undefined) {
      throw new TypeError(
        "Surface acquired ViewState rosters require genuine nominal acquired definitions.",
      )
    }
  }
  Schema.decodeUnknownSync(SurfaceViewStateIdsSchema)(
    viewStates.map((definition) => definition.id),
    { onExcessProperty: "error" },
  )

  return new SurfaceDefinitionImplementation(
    declaration.id,
    declaration.version,
    input.input,
    normalizeRequiredCapabilities(input.requiredCapabilities),
    normalizeActions(input.actions),
    { codec: input.semantics.codec },
    normalizeFixtures(input.fixtures),
    viewStates,
  )
}

export function inspectSurfaceDefinition<Definition extends SurfaceDefinition>(
  candidate: Definition,
): Option.Option<Definition>
export function inspectSurfaceDefinition(
  candidate: RuntimeIdentity,
): Option.Option<SurfaceDefinition>
export function inspectSurfaceDefinition(
  candidate: RuntimeIdentity,
): Option.Option<SurfaceDefinition> {
  return candidate instanceof SurfaceDefinitionImplementation
    ? Option.some(candidate)
    : Option.none()
}
