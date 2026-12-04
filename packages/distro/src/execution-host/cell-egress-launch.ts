import tls from "node:tls"
import { FileSystem } from "effect/FileSystem"
import { Path } from "effect/Path"
import { Data, Effect, Exit, Scope } from "effect"
import { cellProxyGitCredentialReset } from "#outer/egress/cell-egress-broker"
import type {
  CellEgressBrokerApi,
  CellEgressBrokerBindInput,
  CellEgressBrokerError,
  CellEgressBrokerLaunch,
  CellEgressRenewedAuthority,
  SharedCellEgressListener,
  UnboundCellEgressLaunch,
} from "#outer/egress/cell-egress-broker"
import { CLIENT_CONNECTION_SCHEMA_VERSION } from "@outer/api-client/contracts"
import { unlessStoppingSilently } from "@outer/services/host-process"

const CELL_EGRESS_CERTIFICATE_FILE_NAME = "outer-cell-egress-ca.pem"
const TRUST_BUNDLE_FILE_NAME = "outer-cell-egress-trust.pem"
const LOOPBACK_ADDRESSES = "127.0.0.1,::1"

export class CellEgressLaunchError extends Data.TaggedError(
  "CellEgressLaunchError",
)<{
  readonly code: "trust_materialization_failed"
  readonly message: string
  readonly cause?: unknown
}> {}

export type BoundCellEgressAttachment = {
  readonly launch: CellEgressBrokerLaunch
  readonly certificateAuthorityPath: string
  readonly environment: Readonly<Record<string, string>>
  readonly outboundEndpoint: CellEgressBrokerLaunch["outboundEndpoint"]
}

export type CellEgressLaunchAttachment = {
  readonly launch: UnboundCellEgressLaunch
  readonly trustDirectory: string
  readonly environment: Readonly<Record<string, string>>
  readonly outboundEndpoint: UnboundCellEgressLaunch["outboundEndpoint"]
  readonly bind: (
    input: CellEgressBrokerBindInput,
  ) => Effect.Effect<
    BoundCellEgressAttachment,
    CellEgressBrokerError | CellEgressLaunchError
  >
  readonly release: Effect.Effect<void>
}

type ClientWriter = {
  write:
    | ((fingerprint: string) => Effect.Effect<void, CellEgressLaunchError>)
    | undefined
}

function materializationFailed(message: string) {
  return (cause: unknown) =>
    new CellEgressLaunchError({
      code: "trust_materialization_failed",
      message,
      cause,
    })
}

export function attemptApiClientDocuments(input: {
  readonly apiClient: NonNullable<CellEgressBrokerLaunch["apiClient"]>
  readonly proxyUrl: string
  readonly certificateAuthorityFingerprint: string
}) {
  const grant = input.apiClient.grant
  const audience = {
    gatewayUrl: input.apiClient.endpoint,
    gatewayContext: grant.audience.gatewayContext,
    entryComputer: grant.audience.computer,
  }
  return {
    credential: {
      kind: "managed_workload_handle",
      taskId: grant.taskId,
      ...audience,
      attemptId: grant.attemptId,
      grantDigest: grant.digest,
      expiresAt: grant.expiresAt,
    },
    connection: {
      schemaVersion: CLIENT_CONNECTION_SCHEMA_VERSION,
      ...audience,
      minimumLocationGeneration: grant.audience.locationGeneration,
      broker: {
        proxyUrl: input.proxyUrl,
        certificateAuthorityFingerprint: input.certificateAuthorityFingerprint,
        attemptId: grant.attemptId,
        grantDigest: grant.digest,
      },
    },
  }
}

function gitConfigurationFileText(
  entries: ReadonlyArray<{ readonly key: string; readonly value: string }>,
) {
  return entries
    .map(({ key, value }) => {
      const variableAt = key.lastIndexOf(".")
      const section = key.slice(0, variableAt)
      const subsectionAt = section.indexOf(".")
      const header =
        subsectionAt === -1
          ? `[${section}]`
          : `[${section.slice(0, subsectionAt)} ${JSON.stringify(section.slice(subsectionAt + 1))}]`
      return `${header}\n\t${key.slice(variableAt + 1)} = ${JSON.stringify(value)}\n`
    })
    .join("")
}

function privateDestinationOrigins(destination: {
  readonly host: string
  readonly ports: ReadonlyArray<number>
}) {
  const host = destination.host.includes(":")
    ? `[${destination.host}]`
    : destination.host
  return destination.ports.flatMap((port) =>
    port === 443
      ? [`https://${host}`]
      : port === 80
        ? [`http://${host}`]
        : [`https://${host}:${port}`, `http://${host}:${port}`],
  )
}

export function listenCellEgressLaunch(input: {
  readonly broker: CellEgressBrokerApi
  readonly shared?: SharedCellEgressListener
  readonly directory?: string
  readonly trustDirectory?: string
}): Effect.Effect<
  CellEgressLaunchAttachment,
  CellEgressBrokerError | CellEgressLaunchError,
  FileSystem | Path
> {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem
    const path = yield* Path
    const trustDirectory = yield* (
      input.trustDirectory === undefined
        ? fileSystem.makeTempDirectory({
            prefix: "outer-cell-egress-",
            ...(input.directory === undefined
              ? {}
              : { directory: input.directory }),
          })
        : Effect.succeed(input.trustDirectory)
    ).pipe(
      Effect.flatMap(fileSystem.realPath),
      Effect.mapError(
        materializationFailed(
          "The isolated launch trust directory could not be allocated.",
        ),
      ),
    )
    const scope = yield* Scope.make()
    const release = Scope.close(scope, Exit.void).pipe(
      Effect.andThen(
        unlessStoppingSilently(
          fileSystem
            .remove(trustDirectory, { recursive: true, force: true })
            .pipe(Effect.ignore),
        ),
      ),
    )
    const certificateAuthorityPath = path.join(
      trustDirectory,
      CELL_EGRESS_CERTIFICATE_FILE_NAME,
    )
    const trustBundlePath = path.join(trustDirectory, TRUST_BUNDLE_FILE_NAME)
    const clientFile = path.join(trustDirectory, "outer-client.json")
    const apiSocket = path.join(trustDirectory, "api.sock")
    const credentialFile = path.join(trustDirectory, "outer-principal.json")
    const gitConfigurationFile = path.join(trustDirectory, "gitconfig")
    const writeTrust = (certificateAuthorityPem: string) =>
      fileSystem
        .writeFileString(certificateAuthorityPath, certificateAuthorityPem, {
          mode: 0o644,
        })
        .pipe(
          Effect.andThen(
            fileSystem.writeFileString(
              trustBundlePath,
              [...tls.rootCertificates, certificateAuthorityPem].join("\n"),
              { mode: 0o644 },
            ),
          ),
          Effect.mapError(
            materializationFailed(
              "The launch certificate authority could not be materialized.",
            ),
          ),
        )
    const launch = yield* (input.shared?.listen ?? input.broker.listen).pipe(
      Scope.provide(scope),
      Effect.tap((listened) => writeTrust(listened.certificateAuthorityPem)),
      Effect.onError(() => release),
    )
    const environment = {
      ...launch.environment({
        certificateAuthorityPath,
        trustBundlePath,
        noProxy: LOOPBACK_ADDRESSES,
      }),
      GIT_CONFIG_COUNT: "1",
      GIT_CONFIG_KEY_0: "include.path",
      GIT_CONFIG_VALUE_0: gitConfigurationFile,
    }
    const clientWriter: ClientWriter = { write: undefined }
    const trustRenewed = (renewed: CellEgressRenewedAuthority) =>
      writeTrust(renewed.certificateAuthorityPem).pipe(
        Effect.andThen(
          Effect.suspend(
            () =>
              clientWriter.write?.(renewed.certificateAuthorityFingerprint) ??
              Effect.void,
          ),
        ),
        Effect.catch((error) =>
          Effect.logWarning(
            "A launch's trust files could not take its renewed certificate authority.",
            { trustDirectory, cause: error.message },
          ),
        ),
      )
    const bind: CellEgressLaunchAttachment["bind"] = (bindInput) =>
      Effect.gen(function* () {
        const bound = yield* launch.bind({
          ...bindInput,
          apiSocket,
          trustRenewed,
        })
        if (bound.certificateAuthorityPem !== launch.certificateAuthorityPem)
          yield* writeTrust(bound.certificateAuthorityPem)
        const routes = yield* bound.routeConfiguration()
        yield* fileSystem
          .writeFileString(
            gitConfigurationFile,
            gitConfigurationFileText([
              ...routes.git,
              ...routes.repositories.flatMap((repository) => [
                { key: `http.${repository}.proxy`, value: launch.proxyUrl },
                { key: `http.${repository}.sslCAInfo`, value: trustBundlePath },
              ]),
              ...routes.privateDestinations
                .flatMap(privateDestinationOrigins)
                .map((origin) => ({
                  key: `http.${origin}.proxy`,
                  value: launch.proxyUrl,
                })),
              cellProxyGitCredentialReset(launch.proxyUrl),
            ]),
            { mode: 0o644 },
          )
          .pipe(
            Effect.mapError(
              materializationFailed(
                "The launch's repository configuration could not be written.",
              ),
            ),
          )
        const apiClient = bound.apiClient
        if (apiClient) {
          const writeClient = (certificateAuthorityFingerprint: string) => {
            const documents = attemptApiClientDocuments({
              apiClient,
              proxyUrl: launch.proxyUrl,
              certificateAuthorityFingerprint,
            })
            return fileSystem
              .writeFileString(
                credentialFile,
                JSON.stringify(documents.credential),
                { mode: 0o600 },
              )
              .pipe(
                Effect.andThen(
                  fileSystem.writeFileString(
                    clientFile,
                    JSON.stringify({
                      ...documents.connection,
                      credentialFile,
                      broker: {
                        ...documents.connection.broker,
                        ...(bound.apiSocket === undefined
                          ? {}
                          : { apiSocket: bound.apiSocket }),
                        certificateAuthorityFile: certificateAuthorityPath,
                      },
                    }),
                    { mode: 0o600 },
                  ),
                ),
                Effect.mapError(
                  materializationFailed(
                    "Protected Attempt client files could not be materialized.",
                  ),
                ),
              )
          }
          yield* writeClient(bound.certificateAuthorityFingerprint)
          clientWriter.write = writeClient
        }
        const attachment: BoundCellEgressAttachment = {
          launch: bound,
          certificateAuthorityPath,
          environment: {
            ...environment,
            ...routes.githubCli,
            ...(apiClient === undefined
              ? {}
              : { OUTER_CLIENT_CONFIG: clientFile }),
          },
          outboundEndpoint: bound.outboundEndpoint,
        }
        return attachment
      })
    const attachment: CellEgressLaunchAttachment = {
      launch,
      trustDirectory,
      environment,
      outboundEndpoint: launch.outboundEndpoint,
      bind,
      release,
    }
    return attachment
  })
}
