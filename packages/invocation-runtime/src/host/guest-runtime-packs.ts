import { BunFileSystem, BunPath } from "@effect/platform-bun"
import type { RunnerAttemptApi } from "@outer/invocation-runtime-protocol"
import { Effect, Layer, Schema } from "effect"
import { FileSystem } from "effect/FileSystem"
import { Path } from "effect/Path"

const GUEST_SYSTEM_CERTIFICATE_BUNDLES = [
  "/etc/ssl/certs/ca-certificates.crt",
  "/etc/ssl/cert.pem",
]

const attemptApiServices = Layer.mergeAll(BunFileSystem.layer, BunPath.layer)

const AttemptApiBrokerSchema = Schema.Record(Schema.String, Schema.Unknown)

export function adoptGuestAttemptApi(attemptApi: RunnerAttemptApi) {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem
    const path = yield* Path
    const directory = yield* fileSystem
      .makeTempDirectory({ prefix: "outer-api-" })
      .pipe(Effect.flatMap(fileSystem.realPath))
    const cleanup = fileSystem
      .remove(directory, { recursive: true, force: true })
      .pipe(Effect.ignore)
    return yield* Effect.gen(function* () {
      yield* fileSystem.chmod(directory, 0o700)
      const certificateAuthorityFile = path.join(directory, "ca.pem")
      const certificateBundleFile = path.join(directory, "ca-bundle.pem")
      const credentialFile = path.join(directory, "credential.json")
      const connectionFile = path.join(directory, "client.json")
      const client = path.join(directory, "outer")
      const broker = yield* Schema.decodeUnknownEffect(AttemptApiBrokerSchema)(
        attemptApi.connection.broker,
      )
      yield* fileSystem.writeFileString(
        certificateAuthorityFile,
        attemptApi.certificateAuthorityPem,
        { mode: 0o600 },
      )
      const system = yield* Effect.firstSuccessOf(
        GUEST_SYSTEM_CERTIFICATE_BUNDLES.map((bundle) =>
          fileSystem.readFileString(bundle),
        ),
      ).pipe(Effect.orElseSucceed(() => ""))
      yield* fileSystem.writeFileString(
        certificateBundleFile,
        `${[system.trimEnd(), attemptApi.certificateAuthorityPem.trimEnd()]
          .filter((part) => part.length > 0)
          .join("\n")}\n`,
        { mode: 0o644 },
      )
      yield* fileSystem.writeFileString(
        credentialFile,
        JSON.stringify(attemptApi.credential),
        { mode: 0o600 },
      )
      yield* fileSystem.writeFileString(
        connectionFile,
        JSON.stringify({
          ...attemptApi.connection,
          credentialFile,
          broker: { ...broker, certificateAuthorityFile },
        }),
        { mode: 0o600 },
      )
      yield* fileSystem.writeFileString(
        client,
        `#!/bin/sh\nNO_PROXY= no_proxy= exec '${process.execPath.replaceAll("'", `'\\''`)}' "$@"\n`,
        { mode: 0o700 },
      )
      return {
        environment: {
          OUTER_API_CLIENT: client,
          OUTER_CLIENT_CONFIG: connectionFile,
          SSL_CERT_FILE: certificateBundleFile,
          CURL_CA_BUNDLE: certificateBundleFile,
          REQUESTS_CA_BUNDLE: certificateBundleFile,
          GIT_SSL_CAINFO: certificateBundleFile,
          NODE_EXTRA_CA_CERTS: certificateAuthorityFile,
        },
        dispose: () =>
          Effect.runPromise(cleanup.pipe(Effect.provide(attemptApiServices))),
      }
    }).pipe(Effect.onError(() => cleanup))
  }).pipe(Effect.provide(attemptApiServices))
}
