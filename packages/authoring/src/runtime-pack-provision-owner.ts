import {
  RuntimePackProvisionSchema,
  type RuntimePackProvision,
  RUNTIME_PACK_PROVISION_SCHEMA_VERSION,
} from "@outer/services/runtime-executable"
import { Effect, Schema } from "effect"
import { RuntimePackProvisionRefreshError } from "#outer-authoring/runtime-pack-provision-refresh"

const OwnerDocumentSchema = Schema.Record(Schema.String, Schema.Json)

function ownerError(message: string) {
  return new RuntimePackProvisionRefreshError({
    code: "invalid_provision",
    message,
  })
}

type ProvisionOwner = {
  readonly provision: RuntimePackProvision
  readonly replace: (provision: RuntimePackProvision) => Schema.Json
}

function selectOwner(owners: ReadonlyArray<ProvisionOwner>, packId?: string) {
  const selected =
    packId === undefined
      ? owners
      : owners.filter((owner) => owner.provision.packId === packId)
  return selected.length === 1 && selected[0]
    ? Effect.succeed(selected[0])
    : Effect.fail(
        ownerError(
          "Select exactly one owning Runtime Pack provision with --pack.",
        ),
      )
}

export function runtimePackProvisionOwner(
  document: Schema.Json,
  packId?: string,
) {
  return Effect.gen(function* () {
    const root =
      yield* Schema.decodeUnknownEffect(OwnerDocumentSchema)(document)
    if (root.schemaVersion === RUNTIME_PACK_PROVISION_SCHEMA_VERSION) {
      const provision = yield* Schema.decodeUnknownEffect(
        RuntimePackProvisionSchema,
      )(root)
      return yield* selectOwner(
        [{ provision, replace: (updated) => updated }],
        packId,
      )
    }
    if (root.runtimePackProvisions !== undefined) {
      const provisions = yield* Schema.decodeUnknownEffect(
        Schema.Array(RuntimePackProvisionSchema),
      )(root.runtimePackProvisions)
      return yield* selectOwner(
        provisions.map(
          (provision): ProvisionOwner => ({
            provision,
            replace: (updated) => ({
              ...root,
              runtimePackProvisions: provisions.map((current) =>
                current.packId === provision.packId ? updated : current,
              ),
            }),
          }),
        ),
        packId,
      )
    }
    const payloads = yield* Schema.decodeUnknownEffect(
      Schema.Array(OwnerDocumentSchema),
    )(root.payloads)
    const owners: ProvisionOwner[] = []
    for (const [index, payload] of payloads.entries()) {
      if (payload.kind !== "provider_code" || payload.artifact === undefined)
        continue
      const artifact = yield* Schema.decodeUnknownEffect(OwnerDocumentSchema)(
        payload.artifact,
      )
      const provisions = yield* Schema.decodeUnknownEffect(
        Schema.Array(RuntimePackProvisionSchema),
      )(artifact.runtimePackProvisions ?? [])
      for (const provision of provisions)
        owners.push({
          provision,
          replace: (updated) => ({
            ...root,
            payloads: payloads.map((current, currentIndex) =>
              currentIndex === index
                ? {
                    ...payload,
                    artifact: {
                      ...artifact,
                      runtimePackProvisions: provisions.map((candidate) =>
                        candidate.packId === provision.packId
                          ? updated
                          : candidate,
                      ),
                    },
                  }
                : current,
            ),
          }),
        })
    }
    return yield* selectOwner(owners, packId)
  }).pipe(
    Effect.mapError((cause) =>
      cause instanceof RuntimePackProvisionRefreshError
        ? cause
        : new RuntimePackProvisionRefreshError({
            code: "invalid_provision",
            message: "Runtime Pack owning source document is invalid.",
            cause,
          }),
    ),
  )
}
