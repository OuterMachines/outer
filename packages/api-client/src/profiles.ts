import { Effect, FileSystem, Path, Schema } from "effect"
import {
  ApiConnectionSchema,
  ApiCredentialSchema,
  type ApiConnection,
  type ApiCredential,
  CLIENT_CONNECTION_SCHEMA_VERSION,
} from "#api-client/contracts"
import { apiClientError } from "#api-client/errors"

export const OuterProfileNameSchema = Schema.String.check(
  Schema.isPattern(/^[a-z0-9][a-z0-9_-]{0,63}$/u),
)

type ClientEnvironment = Readonly<Record<string, string | undefined>>

export function outerConfigRoot(environment: ClientEnvironment) {
  return Effect.gen(function* () {
    const path = yield* Path.Path
    const configHome =
      environment.XDG_CONFIG_HOME?.trim() ||
      (environment.HOME?.trim()
        ? path.join(environment.HOME.trim(), ".config")
        : undefined)
    if (!configHome || !path.isAbsolute(configHome))
      return yield* apiClientError(
        "invalid_configuration",
        "Set HOME or XDG_CONFIG_HOME, or select an absolute --connection file.",
      )
    return path.join(configHome, "outer")
  })
}

export function selectedProfile(
  explicit: string | undefined,
  environment: ClientEnvironment,
) {
  const name = explicit ?? environment.OUTER_PROFILE?.trim()
  if (name === undefined || name === "") return Effect.succeed(undefined)
  return Schema.decodeUnknownEffect(OuterProfileNameSchema)(name).pipe(
    Effect.mapError(() =>
      apiClientError(
        "invalid_arguments",
        "A profile name is lowercase letters, digits, - and _, at most 64.",
      ),
    ),
  )
}

function canonicalPath(
  file: string,
): Effect.Effect<string, never, FileSystem.FileSystem | Path.Path> {
  return Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const resolved = yield* fs
      .realPath(file)
      .pipe(Effect.orElseSucceed(() => undefined))
    if (resolved !== undefined) return resolved
    const parent = path.dirname(file)
    if (parent === file) return file
    return path.join(yield* canonicalPath(parent), path.basename(file))
  })
}

export function loginFiles(input: {
  readonly profile: string | undefined
  readonly environment: ClientEnvironment
}) {
  return Effect.gen(function* () {
    const path = yield* Path.Path
    const root = yield* canonicalPath(yield* outerConfigRoot(input.environment))
    const folder =
      input.profile === undefined
        ? root
        : path.join(root, "profiles", input.profile)
    return {
      folder,
      connection: path.join(folder, "client.json"),
      credential: path.join(folder, "credential.json"),
    }
  })
}

export function clientConfigFile(input: {
  readonly explicit: string | undefined
  readonly profile?: string
  readonly environment: ClientEnvironment
}) {
  return Effect.gen(function* () {
    if (input.explicit) return input.explicit
    const profile = yield* selectedProfile(input.profile, input.environment)
    if (profile === undefined && input.environment.OUTER_CLIENT_CONFIG)
      return input.environment.OUTER_CLIENT_CONFIG
    return (yield* loginFiles({ profile, environment: input.environment }))
      .connection
  })
}

function writePrivateJson(file: string, value: ApiConnection | ApiCredential) {
  return Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const staged = `${file}.${process.pid}.${globalThis.crypto.randomUUID()}.staged`
    const payload = new TextEncoder().encode(
      `${JSON.stringify(value, null, 2)}\n`,
    )
    yield* Effect.scoped(
      Effect.gen(function* () {
        const handle = yield* fs.open(staged, { flag: "wx", mode: 0o600 })
        yield* handle.writeAll(payload)
      }),
    ).pipe(
      Effect.andThen(fs.chmod(staged, 0o600)),
      Effect.andThen(fs.rename(staged, file)),
      Effect.onError(() =>
        fs.remove(staged, { force: true }).pipe(Effect.ignore),
      ),
    )
  })
}

export function writeLogin(input: {
  readonly files: Effect.Success<ReturnType<typeof loginFiles>>
  readonly connection: Omit<ApiConnection, "credentialFile" | "schemaVersion">
  readonly credential: ApiCredential
}) {
  return Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const connection = yield* Schema.decodeUnknownEffect(ApiConnectionSchema)({
      ...input.connection,
      schemaVersion: CLIENT_CONNECTION_SCHEMA_VERSION,
      credentialFile: input.files.credential,
    })
    const credential = yield* Schema.decodeUnknownEffect(ApiCredentialSchema)(
      input.credential,
    )
    yield* fs.makeDirectory(input.files.folder, {
      recursive: true,
      mode: 0o700,
    })
    const realFolder = yield* fs.realPath(input.files.folder)
    if (realFolder !== path.normalize(input.files.folder))
      yield* apiClientError(
        "invalid_configuration",
        "The Outer profile folder cannot be a symbolic link.",
      )
    yield* fs.chmod(input.files.folder, 0o700)
    yield* writePrivateJson(input.files.credential, credential)
    yield* writePrivateJson(input.files.connection, connection)
  }).pipe(
    Effect.asVoid,
    Effect.mapError(() =>
      apiClientError(
        "invalid_configuration",
        "The login could not be saved under the Outer config folder.",
      ),
    ),
  )
}

export function removeLogin(
  files: Effect.Success<ReturnType<typeof loginFiles>>,
) {
  return Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    yield* fs.remove(files.connection, { force: true })
    yield* fs.remove(files.credential, { force: true })
  }).pipe(
    Effect.mapError(() =>
      apiClientError(
        "invalid_configuration",
        "The saved login could not be removed.",
      ),
    ),
  )
}
