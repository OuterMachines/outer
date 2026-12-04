import { GatewayJsonObjectSchema } from "@outer/gate/contracts/common"
import { encodeCanonicalJson } from "@outer/utils/canonical-json"
import { Effect, FileSystem, Path, Schema } from "effect"
import {
  assertGatewayApiRegistryProjection,
  generateOuterOpenApi,
} from "#outer/gateway/http/openapi-target"

export class OuterOpenApiArtifactError extends Schema.TaggedError<OuterOpenApiArtifactError>()(
  "OuterOpenApiArtifactError",
  { artifact: Schema.String, message: Schema.String },
) {}

const decodeJson = Schema.decodeUnknownEffect(
  Schema.fromJsonString(GatewayJsonObjectSchema),
)

export function verifyOuterOpenApiArtifacts(input: {
  readonly repositoryRoot: string
  readonly includeDocs?: boolean
}): Effect.Effect<
  ReadonlyArray<string>,
  | OuterOpenApiArtifactError
  | Schema.SchemaError
  | import("effect/PlatformError").PlatformError
  | Effect.Error<ReturnType<typeof generateOuterOpenApi>>
  | Effect.Error<ReturnType<typeof encodeCanonicalJson>>,
  FileSystem.FileSystem | Path.Path
> {
  return Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const source = yield* decodeJson(
      yield* fs.readFileString(
        path.join(
          input.repositoryRoot,
          "packages/distro/src/gateway/http/openapi-hand-written.json",
        ),
      ),
    )
    const generated = yield* generateOuterOpenApi({ source })
    yield* assertGatewayApiRegistryProjection(generated).pipe(
      Effect.mapError(
        (error) =>
          new OuterOpenApiArtifactError({
            artifact: "packages/distro/src/gateway/http/openapi.json",
            message: error.message,
          }),
      ),
    )
    const artifacts = [
      {
        artifact: "packages/distro/src/gateway/http/openapi.json",
        expected: yield* encodeCanonicalJson(generated),
      },
      ...(input.includeDocs
        ? [
            {
              artifact: "products/docs/public/openapi.json",
              expected: yield* encodeCanonicalJson(generated),
            },
          ]
        : []),
    ]
    for (const { artifact, expected } of artifacts) {
      const actual = yield* decodeJson(
        yield* fs.readFileString(path.join(input.repositoryRoot, artifact)),
      )
      if ((yield* encodeCanonicalJson(actual)) !== expected) {
        return yield* new OuterOpenApiArtifactError({
          artifact,
          message:
            "Generated contract is stale. Run bun run generate:sdk before building the Gateway.",
        })
      }
    }
    return artifacts.map(({ artifact }) => artifact)
  })
}
