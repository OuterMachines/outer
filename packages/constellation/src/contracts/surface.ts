import { Context, Result, Schema } from "effect"

import { type ActionDefinitionId } from "#contracts/action"
import type { ViewStateDefinition } from "#contracts/view-state"
import * as Base64Url from "effect/encoding/Base64Url"

type ContextFreeCodec = Schema.Codec<unknown, unknown>
type SurfaceViewStateCodec = ContextFreeCodec & {
  readonly "~type.optionality": "required"
  readonly "~encoded.optionality": "required"
}
export type SurfaceViewStateDefinition = ViewStateDefinition<
  SurfaceViewStateCodec,
  SurfaceViewStateCodec,
  ReadonlyArray<Context.Service.Any>,
  "acquired"
>

export const SurfaceDefinitionIdSchema = Schema.String.check(
  Schema.isMinLength(1),
  Schema.isMaxLength(128),
  Schema.isPattern(/^[a-z][a-z0-9]*(?:[.-][a-z0-9]+)*$/u),
).pipe(Schema.brand("SurfaceDefinitionId"))
export type SurfaceDefinitionId = Schema.Schema.Type<
  typeof SurfaceDefinitionIdSchema
>

export const SurfaceOccurrenceKeySchema = Schema.String.check(
  Schema.isMinLength(2),
  Schema.isMaxLength(342),
  Schema.makeFilter((occurrenceKey) =>
    Result.match(Base64Url.decode(occurrenceKey), {
      onFailure: () => "Expected canonical unpadded base64url",
      onSuccess: (bytes) =>
        bytes.length >= 1 &&
        bytes.length <= 256 &&
        Base64Url.encode(bytes) === occurrenceKey
          ? undefined
          : "Expected 1-256 canonical base64url bytes",
    }),
  ),
).pipe(Schema.brand("SurfaceOccurrenceKey"))
export type SurfaceOccurrenceKey = Schema.Schema.Type<
  typeof SurfaceOccurrenceKeySchema
>

export const SurfaceRendererKindSchema = Schema.Literals([
  "react-dom",
  "react-native",
  "opentui",
])
export type SurfaceRendererKind = Schema.Schema.Type<
  typeof SurfaceRendererKindSchema
>

export const SurfaceRendererRegistrationIdSchema = Schema.String.check(
  Schema.isMinLength(1),
  Schema.isMaxLength(128),
  Schema.isPattern(/^[a-z][a-z0-9]*(?:[.-][a-z0-9]+)*$/u),
).pipe(Schema.brand("SurfaceRendererRegistrationId"))
export type SurfaceRendererRegistrationId = Schema.Schema.Type<
  typeof SurfaceRendererRegistrationIdSchema
>

export const SurfaceRendererKeySchema = Schema.Struct({
  renderer: SurfaceRendererKindSchema,
  id: SurfaceRendererRegistrationIdSchema,
})
export type SurfaceRendererKey = Schema.Schema.Type<
  typeof SurfaceRendererKeySchema
>

export const SurfaceDetachedResidenceSchema = Schema.Literals([
  "release-required",
  "retention-allowed",
])
export type SurfaceDetachedResidence = Schema.Schema.Type<
  typeof SurfaceDetachedResidenceSchema
>

export const SurfaceRequiredCapabilityIdSchema = Schema.String.check(
  Schema.isMinLength(1),
  Schema.isMaxLength(128),
  Schema.isPattern(/^[a-z][a-z0-9]*(?:[.-][a-z0-9]+)*$/u),
).pipe(Schema.brand("SurfaceRequiredCapabilityId"))
export type SurfaceRequiredCapabilityId = Schema.Schema.Type<
  typeof SurfaceRequiredCapabilityIdSchema
>

export const SurfaceSyntheticFixtureIdSchema = Schema.String.check(
  Schema.isMinLength(1),
  Schema.isMaxLength(128),
  Schema.isPattern(/^[a-z][a-z0-9]*(?:[.-][a-z0-9]+)*$/u),
).pipe(Schema.brand("SurfaceSyntheticFixtureId"))
export type SurfaceSyntheticFixtureId = Schema.Schema.Type<
  typeof SurfaceSyntheticFixtureIdSchema
>

export const SurfaceDefinitionTypeId: unique symbol = Symbol(
  "@outer/constellation/SurfaceDefinition",
)

export interface SurfaceRequiredCapabilityDescriptor<
  Codec extends ContextFreeCodec = ContextFreeCodec,
> {
  readonly id: SurfaceRequiredCapabilityId
  readonly codec: Codec
}

export interface SurfaceActionDescriptor {
  readonly id: ActionDefinitionId
}

export interface SurfaceSemanticDescriptor<
  Codec extends ContextFreeCodec = ContextFreeCodec,
> {
  readonly codec: Codec
}

export interface SurfaceSyntheticFixtureDescriptor<
  Data extends ContextFreeCodec = ContextFreeCodec,
> {
  readonly id: SurfaceSyntheticFixtureId
  readonly kind: "synthetic"
  readonly data: Data
}

export interface SurfaceDefinition<
  Input extends ContextFreeCodec = ContextFreeCodec,
  RequiredCapabilities extends readonly SurfaceRequiredCapabilityDescriptor[] =
    readonly SurfaceRequiredCapabilityDescriptor[],
  Actions extends readonly SurfaceActionDescriptor[] =
    readonly SurfaceActionDescriptor[],
  Semantics extends SurfaceSemanticDescriptor = SurfaceSemanticDescriptor,
  Fixtures extends readonly SurfaceSyntheticFixtureDescriptor[] =
    readonly SurfaceSyntheticFixtureDescriptor[],
  ViewStates extends readonly SurfaceViewStateDefinition[] =
    readonly SurfaceViewStateDefinition[],
> {
  readonly [SurfaceDefinitionTypeId]: typeof SurfaceDefinitionTypeId
  readonly id: SurfaceDefinitionId
  readonly version: 1
  readonly input: Input
  readonly requiredCapabilities: RequiredCapabilities
  readonly actions: Actions
  readonly semantics: Semantics
  readonly fixtures: Fixtures
  readonly viewStates: ViewStates
}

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

export interface SurfaceDefinitionConstructor {
  <
    Input extends ContextFreeCodec,
    const RequiredCapabilities extends
      readonly SurfaceRequiredCapabilityAuthorDescriptor[],
    const Actions extends readonly SurfaceActionDescriptor[],
    Semantic extends ContextFreeCodec,
    const Fixtures extends readonly SurfaceSyntheticFixtureAuthorDescriptor[],
    const ViewStates extends readonly SurfaceViewStateDefinition[] =
      readonly [],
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
  >
}

export const SurfaceActivitySchema = Schema.Struct({
  attachment: Schema.Literals(["attached", "detached"]),
  visibility: Schema.Literals(["visible", "hidden"]),
  focus: Schema.Literals(["focused", "unfocused"]),
  application: Schema.Literals(["foreground", "background", "inactive"]),
})
export type SurfaceActivity = Schema.Schema.Type<typeof SurfaceActivitySchema>

export const SurfaceReleaseReasonSchema = Schema.Literals([
  "identity-replaced",
  "product-released",
  "partition-replaced",
  "application-disposed",
])
export type SurfaceReleaseReason = Schema.Schema.Type<
  typeof SurfaceReleaseReasonSchema
>

export const SurfaceResidenceSchema = Schema.Union([
  Schema.Struct({
    status: Schema.Literal("resident"),
    activity: SurfaceActivitySchema,
  }),
  Schema.Struct({
    status: Schema.Literal("released"),
    reason: SurfaceReleaseReasonSchema,
  }),
])
export type SurfaceResidence = Schema.Schema.Type<typeof SurfaceResidenceSchema>
