import { Context, Schema } from "effect"

import type { Projection } from "#contracts/projection"
import type { ResourceDefinition } from "#contracts/resource"

export type ProductReadFamilyContextFreeCodec = Schema.Codec<
  unknown,
  unknown
> & {
  readonly "~type.optionality": "required"
  readonly "~encoded.optionality": "required"
}
export type ProductReadFamilyCanonicalKeyCodec = Schema.Codec<
  unknown,
  string
> & {
  readonly "~type.optionality": "required"
  readonly "~encoded.optionality": "required"
}

export type ProductReadFamilyResourceDefinition = ResourceDefinition<
  Schema.Codec<unknown, unknown>,
  Schema.Codec<unknown, unknown>,
  Schema.Codec<unknown, unknown>,
  ReadonlyArray<Context.Service.Any>,
  Schema.Codec<unknown, string>,
  "request" | "observer",
  Schema.Codec<unknown, unknown>
>

export const ProductReadFamilyDefinitionIdSchema = Schema.String.check(
  Schema.isMinLength(1),
  Schema.isMaxLength(128),
  Schema.isPattern(/^[a-z][a-z0-9]*(?:[.-][a-z0-9]+)*$/u),
).pipe(Schema.brand("ProductReadFamilyDefinitionId"))
export type ProductReadFamilyDefinitionId = Schema.Schema.Type<
  typeof ProductReadFamilyDefinitionIdSchema
>

export const ProductReadFamilyDependencyIndexIdSchema = Schema.String.check(
  Schema.isMinLength(1),
  Schema.isMaxLength(128),
  Schema.isPattern(/^[a-z][a-z0-9]*(?:[.-][a-z0-9]+)*$/u),
).pipe(Schema.brand("ProductReadFamilyDependencyIndexId"))
export type ProductReadFamilyDependencyIndexId = Schema.Schema.Type<
  typeof ProductReadFamilyDependencyIndexIdSchema
>

export const ProductReadFamilyDefinitionTypeId: unique symbol = Symbol(
  "@outer/constellation/ProductReadFamilyDefinition",
)
export const ProductReadFamilyCatalogTypeId: unique symbol = Symbol(
  "@outer/constellation/ProductReadFamilyCatalog",
)
export const ProductReadFamilyDependencyTypeId: unique symbol = Symbol(
  "@outer/constellation/ProductReadFamilyDependency",
)

export interface ProductReadFamilyContribution<
  Key extends ProductReadFamilyCanonicalKeyCodec,
  Value extends ProductReadFamilyContextFreeCodec,
> {
  readonly key: Schema.Codec.Encoded<Key>
  readonly value: Schema.Codec.Encoded<Value>
}

type SourcePublication<
  Sources extends ReadonlyArray<ProductReadFamilyResourceDefinition>,
> = {
  readonly [Index in keyof Sources]: Sources[Index] extends ResourceDefinition
    ? {
        readonly definition: Sources[Index]
        readonly canonicalKey: string
        readonly value: Sources[Index]["value"]["Type"]
      }
    : never
}[number]

export interface ProductReadFamilyDefinition {
  readonly [ProductReadFamilyDefinitionTypeId]: typeof ProductReadFamilyDefinitionTypeId
  readonly id: ProductReadFamilyDefinitionId
  readonly key: ProductReadFamilyCanonicalKeyCodec
  readonly value: ProductReadFamilyContextFreeCodec
  readonly sources: ReadonlyArray<ProductReadFamilyResourceDefinition>
  readonly dependencies: ReadonlyArray<ProductReadFamilyDependency>
  readonly cardinalityLimit: number
  readonly maximumOutputsPerPublication: number
  readonly initial: ReadonlyArray<
    ProductReadFamilyContribution<
      ProductReadFamilyCanonicalKeyCodec,
      ProductReadFamilyContextFreeCodec
    >
  >
  readonly kind: "source" | "derived"
}

export interface ProductReadFamilySameKeyDependency<
  Family extends ProductReadFamilyDefinition = ProductReadFamilyDefinition,
> {
  readonly [ProductReadFamilyDependencyTypeId]: typeof ProductReadFamilyDependencyTypeId
  readonly kind: "same-key"
  readonly family: Family
}

export interface ProductReadFamilyIndexedDependency<
  Family extends ProductReadFamilyDefinition = ProductReadFamilyDefinition,
  TargetKey extends ProductReadFamilyCanonicalKeyCodec =
    ProductReadFamilyCanonicalKeyCodec,
> {
  readonly [ProductReadFamilyDependencyTypeId]: typeof ProductReadFamilyDependencyTypeId
  readonly kind: "indexed"
  readonly id: ProductReadFamilyDependencyIndexId
  readonly family: Family
  readonly targetKey: TargetKey
  readonly maximumTargetsPerSource: number
  readonly maximumSourcesPerTarget: number
  readonly targetKeys: (input: {
    readonly key: Family["key"]["Type"]
    readonly value: Family["value"]["Type"]
  }) => ReadonlyArray<Schema.Codec.Encoded<TargetKey>>
}

export type ProductReadFamilyDependency<
  Family extends ProductReadFamilyDefinition = ProductReadFamilyDefinition,
  TargetKey extends ProductReadFamilyCanonicalKeyCodec =
    ProductReadFamilyCanonicalKeyCodec,
> =
  | ProductReadFamilySameKeyDependency<Family>
  | ProductReadFamilyIndexedDependency<Family, TargetKey>

export interface ProductReadFamilyDependencyConstructor {
  readonly sameKey: <Family extends ProductReadFamilyDefinition>(input: {
    readonly family: Family
  }) => ProductReadFamilySameKeyDependency<Family>
  readonly indexed: <
    Family extends ProductReadFamilyDefinition,
    TargetKey extends ProductReadFamilyCanonicalKeyCodec,
  >(input: {
    readonly id: Schema.Codec.Encoded<
      typeof ProductReadFamilyDependencyIndexIdSchema
    >
    readonly family: Family
    readonly targetKey: TargetKey
    readonly maximumTargetsPerSource: number
    readonly maximumSourcesPerTarget: number
    readonly targetKeys: ProductReadFamilyIndexedDependency<
      Family,
      TargetKey
    >["targetKeys"]
  }) => ProductReadFamilyIndexedDependency<Family, TargetKey>
}

export interface ProductReadFamilyIndexedSource<Value> {
  readonly canonicalSourceKey: string
  readonly value: Value
}

type DependencyValue<Dependency extends ProductReadFamilyDependency> =
  Dependency extends ProductReadFamilySameKeyDependency<infer Family>
    ? Family["value"]["Type"] | undefined
    : Dependency extends ProductReadFamilyIndexedDependency<infer Family>
      ? ReadonlyArray<ProductReadFamilyIndexedSource<Family["value"]["Type"]>>
      : never

type DependencyValues<
  Dependencies extends ReadonlyArray<ProductReadFamilyDependency>,
> = {
  readonly [Index in keyof Dependencies]: Dependencies[Index] extends ProductReadFamilyDependency
    ? DependencyValue<Dependencies[Index]>
    : never
}

interface ProductReadFamilyCommonAuthorInput<
  Key extends ProductReadFamilyCanonicalKeyCodec,
  Value extends ProductReadFamilyContextFreeCodec,
> {
  readonly id: Schema.Codec.Encoded<typeof ProductReadFamilyDefinitionIdSchema>
  readonly key: Key
  readonly value: Value
  readonly cardinalityLimit: number
  readonly maximumOutputsPerPublication: number
  readonly initial: ReadonlyArray<ProductReadFamilyContribution<Key, Value>>
}

export interface ProductReadFamilyDefinitionConstructor {
  <
    Key extends ProductReadFamilyCanonicalKeyCodec,
    Value extends ProductReadFamilyContextFreeCodec,
    const Sources extends ReadonlyArray<ProductReadFamilyResourceDefinition>,
  >(
    input: ProductReadFamilyCommonAuthorInput<Key, Value> & {
      readonly kind: "source"
      readonly sources: Sources
      readonly dependencies: readonly []
      readonly normalize: (
        publication: SourcePublication<Sources>,
      ) => ReadonlyArray<ProductReadFamilyContribution<Key, Value>>
    },
  ): ProductReadFamilyDefinition
  <
    Key extends ProductReadFamilyCanonicalKeyCodec,
    Value extends ProductReadFamilyContextFreeCodec,
    const Dependencies extends ReadonlyArray<ProductReadFamilyDependency>,
  >(
    input: ProductReadFamilyCommonAuthorInput<Key, Value> & {
      readonly kind: "derived"
      readonly sources: readonly []
      readonly dependencies: Dependencies
      readonly derive: (input: {
        readonly key: Key["Type"]
        readonly dependencies: DependencyValues<Dependencies>
      }) => Schema.Codec.Encoded<Value> | undefined
    },
  ): ProductReadFamilyDefinition
}

export interface ProductReadFamilyCatalog {
  readonly [ProductReadFamilyCatalogTypeId]: typeof ProductReadFamilyCatalogTypeId
  readonly definitions: ReadonlyArray<ProductReadFamilyDefinition>
}

export interface ProductReadFamilyCatalogConstructor {
  (input: {
    readonly definitions: ReadonlyArray<ProductReadFamilyDefinition>
  }): ProductReadFamilyCatalog
}

export const ProductReadFamilyReadStateSchema = <
  Value extends ProductReadFamilyContextFreeCodec,
>(
  value: Value,
) =>
  Schema.Union([
    Schema.Struct({ status: Schema.Literal("pending") }),
    Schema.Struct({ status: Schema.Literal("absent") }),
    Schema.Struct({ status: Schema.Literal("ready"), value }),
  ])

export type ProductReadFamilyReadState<
  Value extends ProductReadFamilyContextFreeCodec,
> = Schema.Schema.Type<
  ReturnType<typeof ProductReadFamilyReadStateSchema<Value>>
>

export interface ProductReadFamilyProjectionBinding<
  Value extends ProductReadFamilyContextFreeCodec,
> {
  readonly projection: Projection<
    ReturnType<typeof ProductReadFamilyReadStateSchema<Value>>
  >
}
