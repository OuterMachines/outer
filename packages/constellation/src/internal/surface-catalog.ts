import { Option, Schema } from "effect"

import {
  type SurfaceCatalog,
  SurfaceCatalogTypeId,
  type SurfaceRendererRegistration,
  SurfaceRendererRegistrationTypeId,
} from "#contracts/surface-admission"
import {
  type SurfaceDefinition,
  type SurfaceDefinitionId,
  type SurfaceDetachedResidence,
  SurfaceDetachedResidenceSchema,
  type SurfaceRendererKey,
  SurfaceRendererKeySchema,
} from "#contracts/surface"
import { inspectSurfaceDefinition } from "#internal/surface-definition"
import type { RuntimeIdentity } from "#internal/runtime-identity"

const SurfaceCatalogDeclarationSchema = Schema.Struct({
  definitions: Schema.Array(Schema.Unknown),
  registrations: Schema.Array(Schema.Unknown),
})

const definitionKey = (id: SurfaceDefinitionId, version: 1): string =>
  `${id}\u0000${version}`

const rendererKey = (key: SurfaceRendererKey): string =>
  `${key.renderer}\u0000${key.id}`

class SurfaceRendererRegistrationImplementation<
  Definition extends SurfaceDefinition,
> implements SurfaceRendererRegistration<Definition> {
  readonly [SurfaceRendererRegistrationTypeId]: typeof SurfaceRendererRegistrationTypeId =
    SurfaceRendererRegistrationTypeId

  constructor(
    readonly definition: Definition,
    readonly key: SurfaceRendererKey,
    readonly detachedResidence: SurfaceDetachedResidence,
  ) {}
}

export const makeSurfaceRendererRegistration = <
  Definition extends SurfaceDefinition,
>(input: {
  readonly definition: Definition
  readonly key: Schema.Codec.Encoded<typeof SurfaceRendererKeySchema>
  readonly detachedResidence: Schema.Codec.Encoded<
    typeof SurfaceDetachedResidenceSchema
  >
}): SurfaceRendererRegistration<Definition> => {
  if (Option.isNone(inspectSurfaceDefinition(input.definition))) {
    throw new TypeError(
      "Surface renderer registration requires a genuine Surface definition.",
    )
  }
  return new SurfaceRendererRegistrationImplementation(
    input.definition,
    Schema.decodeUnknownSync(SurfaceRendererKeySchema)(input.key, {
      onExcessProperty: "error",
    }),
    Schema.decodeUnknownSync(SurfaceDetachedResidenceSchema)(
      input.detachedResidence,
      { onExcessProperty: "error" },
    ),
  )
}

const inspectSurfaceRendererRegistration = (
  candidate: RuntimeIdentity,
): Option.Option<SurfaceRendererRegistration> =>
  candidate instanceof SurfaceRendererRegistrationImplementation
    ? Option.some(candidate)
    : Option.none()

class SurfaceCatalogImplementation implements SurfaceCatalog {
  readonly [SurfaceCatalogTypeId]: typeof SurfaceCatalogTypeId =
    SurfaceCatalogTypeId
  readonly #definitionsByIdentity: ReadonlyMap<string, SurfaceDefinition>
  readonly #registrationsByKey: ReadonlyMap<string, SurfaceRendererRegistration>

  constructor(
    readonly definitions: ReadonlyArray<SurfaceDefinition>,
    readonly registrations: ReadonlyArray<SurfaceRendererRegistration>,
    definitionsByIdentity: ReadonlyMap<string, SurfaceDefinition>,
    registrationsByKey: ReadonlyMap<string, SurfaceRendererRegistration>,
  ) {
    this.#definitionsByIdentity = definitionsByIdentity
    this.#registrationsByKey = registrationsByKey
  }

  readonly lookupDefinition = (identity: {
    readonly id: SurfaceDefinitionId
    readonly version: 1
  }): Option.Option<SurfaceDefinition> =>
    Option.fromNullishOr(
      this.#definitionsByIdentity.get(
        definitionKey(identity.id, identity.version),
      ),
    )

  readonly lookupRegistration = (identity: {
    readonly definitionId: SurfaceDefinitionId
    readonly version: 1
    readonly key: SurfaceRendererKey
  }): Option.Option<SurfaceRendererRegistration> => {
    const registration = this.#registrationsByKey.get(rendererKey(identity.key))
    return registration !== undefined &&
      registration.definition.id === identity.definitionId &&
      registration.definition.version === identity.version
      ? Option.some(registration)
      : Option.none()
  }
}

export const makeSurfaceCatalog = (input: {
  readonly definitions: ReadonlyArray<SurfaceDefinition>
  readonly registrations: ReadonlyArray<SurfaceRendererRegistration>
}): SurfaceCatalog => {
  Schema.decodeUnknownSync(SurfaceCatalogDeclarationSchema)(input, {
    onExcessProperty: "error",
  })
  const definitionsByIdentity = new Map<string, SurfaceDefinition>()
  for (const definition of input.definitions) {
    if (Option.isNone(inspectSurfaceDefinition(definition))) {
      throw new TypeError("Surface catalog requires genuine definitions.")
    }
    const key = definitionKey(definition.id, definition.version)
    if (definitionsByIdentity.has(key)) {
      throw new TypeError(
        `Duplicate Surface definition identity: ${definition.id}@${definition.version}`,
      )
    }
    definitionsByIdentity.set(key, definition)
  }

  const registrationsByKey = new Map<string, SurfaceRendererRegistration>()
  const registrations: Array<SurfaceRendererRegistration> = []
  for (const candidate of input.registrations) {
    const registration = Option.getOrThrow(
      inspectSurfaceRendererRegistration(candidate),
    )
    const ownedDefinition = definitionsByIdentity.get(
      definitionKey(
        registration.definition.id,
        registration.definition.version,
      ),
    )
    if (ownedDefinition !== registration.definition) {
      throw new TypeError(
        "Surface renderer registration requires the catalog's genuine definition object.",
      )
    }
    const key = rendererKey(registration.key)
    if (registrationsByKey.has(key)) {
      throw new TypeError(
        `Duplicate Surface renderer key: ${registration.key.renderer}/${registration.key.id}`,
      )
    }
    registrationsByKey.set(key, registration)
    registrations.push(registration)
  }

  return new SurfaceCatalogImplementation(
    [...definitionsByIdentity.values()],
    registrations,
    definitionsByIdentity,
    registrationsByKey,
  )
}

export const inspectSurfaceCatalog = (
  candidate: RuntimeIdentity,
): Option.Option<SurfaceCatalog> =>
  candidate instanceof SurfaceCatalogImplementation
    ? Option.some(candidate)
    : Option.none()
