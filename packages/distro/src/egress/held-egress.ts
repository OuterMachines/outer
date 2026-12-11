import { makeExplicitProcessEnvironment } from "@outer/process-environment/host"
import { spawn } from "@outer/process-environment/native"
import { observeLocalProcessCommand } from "@outer/services/host-process"
import * as Crypto from "@outer/utils/crypto"
import type { PlaceNetworkHolder } from "@outer/services/place"
import type { KeptTrustAuthority } from "@outermachines/visor/swap/trust-authority"
import { HELD_EGRESS_FORWARDER_BUNDLE } from "#outer/egress/held-egress-forwarder-bundle"
import {
  apiClientShim,
  apiClientShimTarget,
  HELD_EGRESS_AUTHORITIES_FOLDER,
  HELD_EGRESS_CLIENT_FOLDER,
  HELD_EGRESS_CLIENTS_FOLDER,
  HELD_EGRESS_FORWARDER_FILE,
  HELD_EGRESS_INSIDE,
  HELD_EGRESS_LISTENING_FILE,
  HELD_EGRESS_PROGRAMS_FOLDER,
  HELD_EGRESS_SERVES,
  HELD_EGRESS_TRUST_FOLDER,
  type HeldEgressForwarder,
  HeldEgressForwarderSchema,
  HeldEgressListeningSchema,
  KeptCellAuthoritySchema,
  loopbackAnswers,
  processAlive,
} from "#outer/egress/held-egress-files"
import {
  outerRuntimeRoots,
  runtimePackContentRoot,
  runtimePackStoreRoot,
} from "#outer/runtime/storage-roots"
import { X509Certificate } from "node:crypto"
import tls from "node:tls"
import { Clock, Data, Duration, Effect, Option, Schema } from "effect"
import * as Hex from "effect/encoding/Hex"
import { FileSystem } from "effect/FileSystem"
import { Path } from "effect/Path"

const LOOPBACK = "127.0.0.1"
const OUTSIDE_THE_GATEWAY = '"$@" </dev/null >/dev/null 2>&1 &'
const FORWARDER_STARTS_WITHIN = Duration.seconds(10)
const FORWARDER_LOOKS_EVERY = Duration.millis(50)
const PROXY_VARIABLES = [
  "https_proxy",
  "HTTPS_PROXY",
  "http_proxy",
  "HTTP_PROXY",
]
const BUNDLE_VARIABLES = [
  "GIT_SSL_CAINFO",
  "SSL_CERT_FILE",
  "CURL_CA_BUNDLE",
  "REQUESTS_CA_BUNDLE",
]
const AUTHORITY_VARIABLE = "NODE_EXTRA_CA_CERTS"
const GIT_CONFIGURATION_VARIABLE = "GIT_CONFIG_VALUE_0"
const CLIENT_CONFIGURATION_VARIABLE = "OUTER_CLIENT_CONFIG"
const AUTHORITY_FILE = "ca.pem"
const BUNDLE_FILE = "bundle.pem"
const AUTHORITIES_LIST_FILE = "authorities.json"
const CLIENT_CONFIGURATION_FILE = "outer-client.json"
const CLIENT_CREDENTIAL_FILE = "outer-principal.json"
const CLIENT_AUTHORITY_FILE = "client-ca.pem"
const FORWARDER_PROGRAM_PREFIX = "forwarder-"
const CLIENT_COMMAND = "outer"
const CLIENT_VARIABLE = "OUTER_API_CLIENT"
const RUNTIME_PACK_FILES = "files"
const UNHELD_AUTHORITY_GRACE = Duration.minutes(1)
const UNUSED_CLIENT_GRACE = Duration.minutes(1)
const GENERATION_NAME = /^[0-9a-f]{64}$/u

export class HeldEgressError extends Data.TaggedError("HeldEgressError")<{
  readonly message: string
}> {}

export type HeldEgress = {
  readonly environment: Readonly<Record<string, string>>
  readonly readPaths: ReadonlyArray<string>
  readonly executablePaths: ReadonlyArray<string>
  readonly outboundEndpoints: ReadonlyArray<{
    readonly address: string
    readonly port: number
    readonly inside: PlaceNetworkHolder
  }>
}

const AuthoritiesListSchema = Schema.fromJsonString(
  Schema.Array(Schema.NonEmptyString),
)

const JsonRecordSchema = Schema.Record(Schema.String, Schema.Json)

const ClientConfigurationSchema = Schema.fromJsonString(JsonRecordSchema)

const ClientFilesSchema = Schema.Struct({
  credentialFile: Schema.NonEmptyString,
  broker: Schema.Struct({ certificateAuthorityFile: Schema.NonEmptyString }),
})

const heldEgressRoot = Effect.map(Path, (path) =>
  path.join(outerRuntimeRoots(path).dataRoot, "held-place-servers", "egress"),
)

const folderName = (taskId: string, placeId: string) =>
  Buffer.from(`${taskId}\u0000${placeId}`).toString("base64url")

const heldEgressFolder = (taskId: string, placeId: string) =>
  Effect.gen(function* () {
    const path = yield* Path
    return path.join(yield* heldEgressRoot, folderName(taskId, placeId))
  })

const keptAuthorityFile = (taskId: string) =>
  Effect.gen(function* () {
    const path = yield* Path
    return path.join(
      yield* heldEgressRoot,
      HELD_EGRESS_AUTHORITIES_FOLDER,
      `${Buffer.from(taskId).toString("base64url")}.json`,
    )
  })

export const readKeptAuthority = (taskId: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem
    return Schema.decodeUnknownOption(
      Schema.fromJsonString(KeptCellAuthoritySchema),
    )(
      yield* fs
        .readFileString(yield* keptAuthorityFile(taskId))
        .pipe(Effect.orElseSucceed(() => "")),
    )
  })

export const keptAuthorityHeld = (taskId: string) =>
  Effect.flatMap(FileSystem, (fs) =>
    Effect.flatMap(keptAuthorityFile(taskId), (file) =>
      fs.exists(file).pipe(Effect.orElseSucceed(() => false)),
    ),
  )

let privateWriteNonce = 0

const writePrivately = (file: string, content: string | Uint8Array) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem
    privateWriteNonce += 1
    const written = `${file}.${String(process.pid)}.${String(privateWriteNonce)}`
    yield* Effect.gen(function* () {
      yield* typeof content === "string"
        ? fs.writeFileString(written, content, { mode: 0o600 })
        : fs.writeFile(written, content, { mode: 0o600 })
      yield* fs.chmod(written, 0o600)
      yield* fs.rename(written, file)
    }).pipe(
      Effect.onError(() =>
        fs.remove(written, { force: true }).pipe(Effect.ignore),
      ),
    )
  })

export const writeKeptAuthority = (taskId: string, kept: KeptTrustAuthority) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem
    const path = yield* Path
    const file = yield* keptAuthorityFile(taskId)
    yield* fs.makeDirectory(path.dirname(file), {
      recursive: true,
      mode: 0o700,
    })
    yield* writePrivately(file, JSON.stringify(kept))
  })

const sessionProxyOf = (environment: Readonly<Record<string, string>>) => {
  const raw = environment.HTTPS_PROXY ?? environment.https_proxy
  if (raw === undefined || !URL.canParse(raw)) return undefined
  const url = new URL(raw)
  if (url.username.length === 0 || url.password.length === 0) return undefined
  const username = decodeURIComponent(url.username)
  return {
    raw,
    username,
    target: {
      address: url.hostname,
      port: Number(url.port),
      authorization: `Basic ${Buffer.from(`${username}:${decodeURIComponent(url.password)}`, "utf8").toString("base64")}`,
    },
  }
}

export const proxyAuthorizationOf = (
  environment: Readonly<Record<string, string>>,
) => sessionProxyOf(environment)?.target.authorization

const basicFor = (username: string, secret: string) =>
  `Basic ${Buffer.from(`${username}:${secret}`, "utf8").toString("base64")}`

const secretIn = (accepts: string, username: string) => {
  const decoded = Buffer.from(
    accepts.replace(/^Basic /u, ""),
    "base64",
  ).toString("utf8")
  return decoded.startsWith(`${username}:`)
    ? decoded.slice(username.length + 1)
    : undefined
}

const textOf = (file: string) =>
  Effect.flatMap(FileSystem, (fs) =>
    fs.readFileString(file).pipe(Effect.orElseSucceed(() => "")),
  )

const readListening = (file: string) =>
  Effect.map(
    textOf(file),
    Schema.decodeUnknownOption(
      Schema.fromJsonString(HeldEgressListeningSchema),
    ),
  )

const readForwarder = (file: string) =>
  Effect.map(
    textOf(file),
    Schema.decodeUnknownOption(
      Schema.fromJsonString(HeldEgressForwarderSchema),
    ),
  )

const servesEverything = (known: { readonly serves?: ReadonlyArray<string> }) =>
  HELD_EGRESS_SERVES.every((what) => (known.serves ?? []).includes(what))

const runningForwarder = (listening: string) =>
  Effect.gen(function* () {
    const known = yield* readListening(listening)
    if (Option.isNone(known)) return Option.none<number>()
    if (!servesEverything(known.value)) return Option.none<number>()
    if (!(yield* processAlive(known.value.pid))) return Option.none<number>()
    return (yield* loopbackAnswers(known.value.port))
      ? Option.some(known.value.port)
      : Option.none<number>()
  })

const FORWARDER_ENDS_WITHIN = Duration.seconds(5)

const endOutdatedForwarder = (folder: string, listening: string) =>
  Effect.gen(function* () {
    const known = yield* readListening(listening)
    if (Option.isNone(known) || servesEverything(known.value)) return
    const pid = known.value.pid
    if (!(yield* processAlive(pid))) return
    const looked = yield* observeLocalProcessCommand(pid).pipe(
      Effect.orElseSucceed(() => ({ kind: "gone" as const })),
    )
    if (looked.kind !== "observed" || !looked.words.includes(folder)) return
    yield* Effect.logInfo(
      "A held session's egress forwarder from an older build serves less than this build needs, so it is replaced on its port.",
      { folder, pid, serves: known.value.serves ?? [] },
    )
    yield* Effect.try(() => process.kill(pid, "SIGTERM")).pipe(Effect.ignore)
    const deadline =
      (yield* Clock.currentTimeMillis) +
      Duration.toMillis(FORWARDER_ENDS_WITHIN)
    while (
      (yield* processAlive(pid)) &&
      (yield* Clock.currentTimeMillis) < deadline
    )
      yield* Effect.sleep(FORWARDER_LOOKS_EVERY)
  })

const sha256Of = (bytes: Uint8Array) =>
  Effect.flatMap(Crypto.Crypto, (crypto) =>
    crypto.digest("SHA-256", bytes).pipe(Effect.map(Hex.encode)),
  )

const bundledForwarder = (bundle: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem
    const path = yield* Path
    const bytes = yield* fs.readFile(bundle)
    const digest = yield* sha256Of(bytes)
    const folder = path.join(yield* heldEgressRoot, HELD_EGRESS_PROGRAMS_FOLDER)
    const file = path.join(folder, `${FORWARDER_PROGRAM_PREFIX}${digest}.mjs`)
    const onDisk = yield* fs.readFile(file).pipe(Effect.option)
    const intact =
      Option.isSome(onDisk) && (yield* sha256Of(onDisk.value)) === digest
    if (!intact) {
      yield* fs.makeDirectory(folder, { recursive: true, mode: 0o700 })
      yield* writePrivately(file, bytes)
    }
    return [file]
  })

const forwarderProgram = Effect.gen(function* () {
  if (HELD_EGRESS_FORWARDER_BUNDLE !== undefined)
    return yield* bundledForwarder(HELD_EGRESS_FORWARDER_BUNDLE)
  const fs = yield* FileSystem
  const path = yield* Path
  const entry = yield* path.fromFileUrl(
    new URL("./held-egress-forwarder.ts", import.meta.url),
  )
  if (!(yield* fs.exists(entry).pipe(Effect.orElseSucceed(() => false))))
    return yield* new HeldEgressError({
      message: `the forwarder's program ${entry} is not on this computer's disk`,
    })
  return ["--conditions=development", entry]
})

const insideHolder = (folder: string, port: number) =>
  Effect.gen(function* () {
    const program = yield* forwarderProgram
    const environment = yield* makeExplicitProcessEnvironment({
      purpose: "what serves a held session's egress inside a sandbox's network",
      environment: {
        BUN_BE_BUN: "1",
        PATH: process.env.PATH ?? "/usr/bin:/bin",
        HOME: process.env.HOME ?? folder,
      },
    })
    const holder: PlaceNetworkHolder = {
      argv: [
        "/bin/sh",
        "-c",
        OUTSIDE_THE_GATEWAY,
        "outer-held-egress",
        process.execPath,
        ...program,
        HELD_EGRESS_INSIDE,
        folder,
        String(port),
      ],
      environment,
    }
    return holder
  })

const startForwarder = (folder: string, recordedPort: number | undefined) =>
  Effect.gen(function* () {
    const path = yield* Path
    const program = yield* forwarderProgram
    const environment = yield* makeExplicitProcessEnvironment({
      purpose: "a held session's egress forwarder",
      environment: {
        BUN_BE_BUN: "1",
        PATH: process.env.PATH ?? "/usr/bin:/bin",
        HOME: process.env.HOME ?? folder,
      },
    })
    const listening = path.join(folder, HELD_EGRESS_LISTENING_FILE)
    const child = yield* Effect.try({
      try: () =>
        spawn(
          "/bin/sh",
          [
            "-c",
            OUTSIDE_THE_GATEWAY,
            "outer-held-egress",
            process.execPath,
            ...program,
            folder,
            String(recordedPort ?? 0),
          ],
          { cwd: folder, detached: true, stdio: "ignore", env: environment },
        ),
      catch: (cause) =>
        new HeldEgressError({
          message: `the forwarder could not be started: ${String(cause)}`,
        }),
    })
    child.unref()
    const deadline =
      (yield* Clock.currentTimeMillis) +
      Duration.toMillis(FORWARDER_STARTS_WITHIN)
    while ((yield* Clock.currentTimeMillis) < deadline) {
      const running = yield* runningForwarder(listening)
      if (
        Option.isSome(running) &&
        (recordedPort === undefined || running.value === recordedPort)
      )
        return running.value
      yield* Effect.sleep(FORWARDER_LOOKS_EVERY)
    }
    return yield* new HeldEgressError({
      message:
        recordedPort === undefined
          ? "the forwarder did not start listening in time"
          : `the forwarder did not take back its port ${String(recordedPort)} in time`,
    })
  })

const forwarderPort = (folder: string) =>
  Effect.gen(function* () {
    const path = yield* Path
    const listening = path.join(folder, HELD_EGRESS_LISTENING_FILE)
    const running = yield* runningForwarder(listening)
    if (Option.isSome(running)) return running.value
    yield* endOutdatedForwarder(folder, listening)
    const recorded = yield* readListening(listening)
    if (Option.isNone(recorded)) return yield* startForwarder(folder, undefined)
    if (yield* loopbackAnswers(recorded.value.port))
      return yield* new HeldEgressError({
        message: `another program listens on the forwarder's port ${String(recorded.value.port)}, which this Task's terminals use`,
      })
    return yield* startForwarder(folder, recorded.value.port)
  })

const keptGitConfiguration = (input: {
  readonly environment: Readonly<Record<string, string>>
  readonly sessionProxy: string
  readonly forwarderProxy: string
  readonly bundle: string
  readonly file: string
}) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem
    const source = input.environment[GIT_CONFIGURATION_VARIABLE]
    if (source === undefined) return Option.none<string>()
    const text = yield* fs.readFileString(source).pipe(Effect.option)
    if (Option.isNone(text)) return Option.none<string>()
    const sessionBundle = input.environment.SSL_CERT_FILE
    const rewritten = text.value
      .replaceAll(input.sessionProxy, input.forwarderProxy)
      .replaceAll(sessionBundle ?? input.bundle, input.bundle)
    yield* writePrivately(input.file, rewritten)
    return Option.some(input.file)
  })

const writeTrustFiles = (trust: string, authorities: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const path = yield* Path
    yield* writePrivately(
      path.join(trust, AUTHORITIES_LIST_FILE),
      JSON.stringify(authorities),
    )
    yield* writePrivately(
      path.join(trust, AUTHORITY_FILE),
      authorities.join("\n"),
    )
    yield* writePrivately(
      path.join(trust, BUNDLE_FILE),
      [...tls.rootCertificates, ...authorities].join("\n"),
    )
  })

const recordOf = (value: Schema.Json | undefined) =>
  Option.getOrUndefined(Schema.decodeUnknownOption(JsonRecordSchema)(value))

const keptClientConfiguration = (input: {
  readonly environment: Readonly<Record<string, string>>
  readonly forwarderProxy: string
  readonly trust: string
}) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem
    const path = yield* Path
    const source = input.environment[CLIENT_CONFIGURATION_VARIABLE]
    if (source === undefined) return Option.none<string>()
    const connection = Schema.decodeUnknownOption(ClientConfigurationSchema)(
      yield* textOf(source),
    )
    if (Option.isNone(connection)) return Option.none<string>()
    const broker = recordOf(connection.value.broker)
    const files = Schema.decodeUnknownOption(ClientFilesSchema)(
      connection.value,
    )
    if (broker === undefined || Option.isNone(files))
      return Option.none<string>()
    const credential = yield* fs
      .readFileString(files.value.credentialFile)
      .pipe(Effect.option)
    const authority = yield* fs
      .readFileString(files.value.broker.certificateAuthorityFile)
      .pipe(Effect.option)
    if (Option.isNone(credential) || Option.isNone(authority))
      return Option.none<string>()
    const keptCredential = path.join(input.trust, CLIENT_CREDENTIAL_FILE)
    const keptAuthority = path.join(input.trust, CLIENT_AUTHORITY_FILE)
    const keptConfiguration = path.join(input.trust, CLIENT_CONFIGURATION_FILE)
    yield* writePrivately(keptCredential, credential.value)
    yield* writePrivately(keptAuthority, authority.value)
    const throughProxy = Object.fromEntries(
      Object.entries(broker).filter(([name]) => name !== "apiSocket"),
    )
    yield* writePrivately(
      keptConfiguration,
      JSON.stringify({
        ...connection.value,
        credentialFile: keptCredential,
        broker: {
          ...throughProxy,
          proxyUrl: input.forwarderProxy,
          certificateAuthorityFile: keptAuthority,
        },
      }),
    )
    return Option.some(keptConfiguration)
  })

type HeldClient = {
  readonly command: string
  readonly folders: ReadonlyArray<string>
}

type PackedClient = {
  readonly generation: string
  readonly within: string
}

const heldClientsRoot = Effect.gen(function* () {
  const path = yield* Path
  return path.join(yield* heldEgressRoot, HELD_EGRESS_CLIENTS_FOLDER)
})

const packedClient = (shim: string | undefined) =>
  Effect.gen(function* () {
    const path = yield* Path
    const target =
      shim === undefined ? undefined : apiClientShimTarget(yield* textOf(shim))
    if (target === undefined) return Option.none<PackedClient>()
    const content = runtimePackContentRoot(path, runtimePackStoreRoot(path))
    const [generation, files, ...within] = path
      .relative(content, target)
      .split(path.sep)
    return generation === undefined ||
      !GENERATION_NAME.test(generation) ||
      files !== RUNTIME_PACK_FILES ||
      within.length === 0 ||
      within.includes("..")
      ? Option.none<PackedClient>()
      : Option.some({
          generation,
          within: path.join(...within),
        })
  })

const warmedApiClients = new Set<string>()

export const warmApiClient = (command: string) =>
  Effect.gen(function* () {
    if (warmedApiClients.has(command)) return
    warmedApiClients.add(command)
    const environment = yield* makeExplicitProcessEnvironment({
      purpose: "the first run of a copy of Outer's API client",
      environment: {
        PATH: process.env.PATH ?? "/usr/bin:/bin",
        HOME: process.env.HOME ?? "/",
      },
    })
    yield* Effect.try({
      try: () =>
        spawn(command, ["--version"], {
          detached: true,
          stdio: "ignore",
          env: environment,
        }).unref(),
      catch: (cause) =>
        new HeldEgressError({
          message: `the copy of Outer's API client could not be run: ${String(cause)}`,
        }),
    })
  })

const heldClient = (folder: string, instanceShim: string | undefined) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem
    const path = yield* Path
    const packed = yield* packedClient(instanceShim)
    if (Option.isNone(packed)) return Option.none<HeldClient>()
    yield* fs.makeDirectory(yield* heldClientsRoot, {
      recursive: true,
      mode: 0o700,
    })
    const clients = yield* fs.realPath(yield* heldClientsRoot)
    const copy = path.join(clients, packed.value.generation)
    const command = path.join(copy, packed.value.within)
    if (!(yield* fs.exists(copy))) {
      privateWriteNonce += 1
      const staged = `${copy}.${String(process.pid)}.${String(privateWriteNonce)}`
      yield* fs.remove(staged, { recursive: true, force: true })
      yield* fs.copy(
        path.join(
          runtimePackContentRoot(path, runtimePackStoreRoot(path)),
          packed.value.generation,
          RUNTIME_PACK_FILES,
        ),
        staged,
      )
      yield* fs
        .rename(staged, copy)
        .pipe(
          Effect.catch((error) =>
            fs
              .exists(copy)
              .pipe(
                Effect.flatMap((exists) =>
                  exists
                    ? fs.remove(staged, { recursive: true, force: true })
                    : Effect.fail(error),
                ),
              ),
          ),
        )
      yield* warmApiClient(command)
    }
    yield* fs.makeDirectory(path.join(folder, HELD_EGRESS_CLIENT_FOLDER), {
      recursive: true,
      mode: 0o700,
    })
    const shimFolder = yield* fs.realPath(
      path.join(folder, HELD_EGRESS_CLIENT_FOLDER),
    )
    const shim = path.join(shimFolder, CLIENT_COMMAND)
    yield* writePrivately(shim, apiClientShim(command))
    yield* fs.chmod(shim, 0o700)
    return Option.some<HeldClient>({
      command: shim,
      folders: [clients, shimFolder],
    })
  })

const sweepClients = Effect.gen(function* () {
  const fs = yield* FileSystem
  const path = yield* Path
  const found = yield* fs.realPath(yield* heldClientsRoot).pipe(Effect.option)
  if (Option.isNone(found)) return
  const clients = found.value
  const used = new Set<string>()
  for (const held of yield* heldEgressTasks) {
    const target = apiClientShimTarget(
      yield* textOf(
        path.join(
          yield* heldEgressFolder(held.taskId, held.placeId),
          HELD_EGRESS_CLIENT_FOLDER,
          CLIENT_COMMAND,
        ),
      ),
    )
    const generation =
      target === undefined
        ? undefined
        : path.relative(clients, target).split(path.sep)[0]
    if (generation !== undefined) used.add(generation)
  }
  const now = yield* Clock.currentTimeMillis
  for (const name of yield* fs
    .readDirectory(clients)
    .pipe(Effect.orElseSucceed(() => []))) {
    const [generation = "", stagedBy] = name.split(".")
    if (
      stagedBy === undefined
        ? used.has(generation)
        : yield* processAlive(Number(stagedBy))
    )
      continue
    const copy = path.join(clients, name)
    const changed = yield* fs.stat(copy).pipe(
      Effect.map((info) => Option.getOrUndefined(info.mtime)?.getTime()),
      Effect.orElseSucceed(() => undefined),
    )
    if (
      changed === undefined ||
      now - changed < Duration.toMillis(UNUSED_CLIENT_GRACE)
    )
      continue
    yield* fs.remove(copy, { recursive: true, force: true })
  }
}).pipe(
  Effect.catch((cause) =>
    Effect.logWarning(
      "The copies of Outer's API client kept for held terminals could not all be cleared.",
      { cause: String(cause) },
    ),
  ),
)

export const holdEgress = (input: {
  readonly taskId: string
  readonly placeId: string
  readonly environment: Readonly<Record<string, string>>
  readonly certificateAuthorities: ReadonlyArray<string>
}) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem
    const path = yield* Path
    const crypto = yield* Crypto.Crypto
    const session = sessionProxyOf(input.environment)
    if (session === undefined) return Option.none<HeldEgress>()
    const folder = yield* heldEgressFolder(input.taskId, input.placeId)
    yield* fs.makeDirectory(path.join(folder, HELD_EGRESS_TRUST_FOLDER), {
      recursive: true,
      mode: 0o700,
    })
    const trust = yield* fs.realPath(
      path.join(folder, HELD_EGRESS_TRUST_FOLDER),
    )
    const stateFile = path.join(folder, HELD_EGRESS_FORWARDER_FILE)
    const known = yield* readForwarder(stateFile)
    const secret =
      (Option.isSome(known)
        ? secretIn(known.value.accepts, session.username)
        : undefined) ??
      Array.from(yield* crypto.randomBytes(24), (byte) =>
        byte.toString(16).padStart(2, "0"),
      ).join("")
    const state: HeldEgressForwarder = {
      accepts: basicFor(session.username, secret),
      target: session.target,
    }
    yield* writePrivately(stateFile, JSON.stringify(state))
    const port = yield* forwarderPort(folder)
    yield* writeTrustFiles(trust, input.certificateAuthorities)
    const authority = path.join(trust, AUTHORITY_FILE)
    const bundle = path.join(trust, BUNDLE_FILE)
    const forwarderProxy = `http://${encodeURIComponent(session.username)}:${secret}@${LOOPBACK}:${String(port)}`
    const gitConfiguration = yield* keptGitConfiguration({
      environment: input.environment,
      sessionProxy: session.raw,
      forwarderProxy,
      bundle,
      file: path.join(trust, "gitconfig"),
    })
    const clientConfiguration = yield* keptClientConfiguration({
      environment: input.environment,
      forwarderProxy,
      trust,
    })
    const environment: Record<string, string> = {}
    for (const name of PROXY_VARIABLES)
      if (input.environment[name] !== undefined)
        environment[name] = forwarderProxy
    for (const name of BUNDLE_VARIABLES)
      if (input.environment[name] !== undefined) environment[name] = bundle
    if (input.environment[AUTHORITY_VARIABLE] !== undefined)
      environment[AUTHORITY_VARIABLE] = authority
    if (Option.isSome(gitConfiguration))
      environment[GIT_CONFIGURATION_VARIABLE] = gitConfiguration.value
    if (Option.isSome(clientConfiguration))
      environment[CLIENT_CONFIGURATION_VARIABLE] = clientConfiguration.value
    const client = Option.isSome(clientConfiguration)
      ? yield* heldClient(folder, input.environment[CLIENT_VARIABLE]).pipe(
          Effect.catch((cause) =>
            Effect.logWarning(
              "Outer's API client could not be kept for a Task's held terminals, so after an update their outer command may not run.",
              { taskId: input.taskId, cause: String(cause) },
            ).pipe(Effect.as(Option.none<HeldClient>())),
          ),
        )
      : Option.none<HeldClient>()
    if (Option.isSome(client))
      environment[CLIENT_VARIABLE] = client.value.command
    yield* sweepClients
    const clientFolders = Option.isSome(client) ? client.value.folders : []
    return Option.some<HeldEgress>({
      environment,
      readPaths: [trust, ...clientFolders],
      executablePaths: clientFolders,
      outboundEndpoints: [
        { address: LOOPBACK, port, inside: yield* insideHolder(folder, port) },
      ],
    })
  })

const publicKeyOf = (certificate: string) =>
  Effect.try(() =>
    new X509Certificate(certificate).publicKey
      .export({ type: "spki", format: "der" })
      .toString("base64"),
  ).pipe(Effect.option)

const sameKey = (left: string, right: string) =>
  Effect.gen(function* () {
    const first = yield* publicKeyOf(left)
    const second = yield* publicKeyOf(right)
    return (
      Option.isSome(first) &&
      Option.isSome(second) &&
      first.value === second.value
    )
  })

const refreshFolder = (
  trust: string,
  renewed: {
    readonly certificateAuthorityPem: string
    readonly certificateAuthorityFingerprint: string
  },
) =>
  Effect.gen(function* () {
    const path = yield* Path
    const listed = Schema.decodeUnknownOption(AuthoritiesListSchema)(
      yield* textOf(path.join(trust, AUTHORITIES_LIST_FILE)),
    )
    if (Option.isSome(listed)) {
      const authorities: Array<string> = []
      for (const authority of listed.value)
        authorities.push(
          (yield* sameKey(authority, renewed.certificateAuthorityPem))
            ? renewed.certificateAuthorityPem
            : authority,
        )
      yield* writeTrustFiles(trust, [...new Set(authorities)])
    }
    const clientAuthority = path.join(trust, CLIENT_AUTHORITY_FILE)
    const configurationFile = path.join(trust, CLIENT_CONFIGURATION_FILE)
    const configuration = Schema.decodeUnknownOption(ClientConfigurationSchema)(
      yield* textOf(configurationFile),
    )
    const broker = Option.isSome(configuration)
      ? recordOf(configuration.value.broker)
      : undefined
    if (
      Option.isNone(configuration) ||
      broker === undefined ||
      !(yield* sameKey(
        yield* textOf(clientAuthority),
        renewed.certificateAuthorityPem,
      ))
    )
      return
    yield* writePrivately(clientAuthority, renewed.certificateAuthorityPem)
    yield* writePrivately(
      configurationFile,
      JSON.stringify({
        ...configuration.value,
        broker: {
          ...broker,
          certificateAuthorityFingerprint:
            renewed.certificateAuthorityFingerprint,
        },
      }),
    )
  })

export const refreshHeldTrust = (
  taskId: string,
  renewed: {
    readonly certificateAuthorityPem: string
    readonly certificateAuthorityFingerprint: string
  },
) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem
    const path = yield* Path
    let refreshed = 0
    for (const held of yield* heldEgressTasks) {
      if (held.taskId !== taskId) continue
      const trust = path.join(
        yield* heldEgressFolder(held.taskId, held.placeId),
        HELD_EGRESS_TRUST_FOLDER,
      )
      if (!(yield* fs.exists(trust).pipe(Effect.orElseSucceed(() => false))))
        continue
      yield* refreshFolder(trust, renewed)
      refreshed += 1
    }
    return refreshed
  })

export const heldEgressTasks = Effect.gen(function* () {
  const fs = yield* FileSystem
  const root = yield* heldEgressRoot
  const names = yield* fs
    .readDirectory(root)
    .pipe(Effect.orElseSucceed(() => []))
  return names.flatMap((name) => {
    if (
      name === HELD_EGRESS_AUTHORITIES_FOLDER ||
      name === HELD_EGRESS_CLIENTS_FOLDER ||
      name === HELD_EGRESS_PROGRAMS_FOLDER
    )
      return []
    const [taskId, placeId] = Buffer.from(name, "base64url")
      .toString("utf8")
      .split("\u0000")
    return taskId === undefined || placeId === undefined
      ? []
      : [{ taskId, placeId }]
  })
})

export const releaseHeldEgress = (taskId: string, placeId: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem
    const folder = yield* heldEgressFolder(taskId, placeId)
    const held = yield* fs
      .exists(folder)
      .pipe(Effect.orElseSucceed(() => false))
    if (held) yield* fs.remove(folder, { recursive: true, force: true })
    const others = (yield* heldEgressTasks).some(
      (kept) => kept.taskId === taskId,
    )
    if (!others)
      yield* fs.remove(yield* keptAuthorityFile(taskId), { force: true })
    return held
  }).pipe(
    Effect.orElseSucceed(() => false),
    Effect.tap(() => sweepClients),
  )

export const taskHoldsEgress = (taskId: string) =>
  Effect.map(heldEgressTasks, (held) =>
    held.some((kept) => kept.taskId === taskId),
  )

export const sweepUnheldAuthorities = Effect.gen(function* () {
  const fs = yield* FileSystem
  const path = yield* Path
  const folder = path.join(
    yield* heldEgressRoot,
    HELD_EGRESS_AUTHORITIES_FOLDER,
  )
  const holding = new Set((yield* heldEgressTasks).map((held) => held.taskId))
  const now = yield* Clock.currentTimeMillis
  const swept: Array<string> = []
  for (const name of yield* fs
    .readDirectory(folder)
    .pipe(Effect.orElseSucceed(() => []))) {
    const kept = name.endsWith(".json")
      ? Buffer.from(name.slice(0, -".json".length), "base64url").toString(
          "utf8",
        )
      : undefined
    if (kept !== undefined && holding.has(kept)) continue
    const file = path.join(folder, name)
    const changed = yield* fs.stat(file).pipe(
      Effect.map((info) => Option.getOrUndefined(info.mtime)?.getTime()),
      Effect.orElseSucceed(() => undefined),
    )
    if (
      changed === undefined ||
      now - changed < Duration.toMillis(UNHELD_AUTHORITY_GRACE)
    )
      continue
    yield* fs.remove(file, { force: true })
    swept.push(kept ?? name)
  }
  return swept
})

export const keepHeldForwardersRunning = Effect.gen(function* () {
  const path = yield* Path
  const started: Array<{ readonly taskId: string; readonly port: number }> = []
  for (const held of yield* heldEgressTasks) {
    const folder = yield* heldEgressFolder(held.taskId, held.placeId)
    if (
      Option.isNone(
        yield* readForwarder(path.join(folder, HELD_EGRESS_FORWARDER_FILE)),
      )
    )
      continue
    const listening = path.join(folder, HELD_EGRESS_LISTENING_FILE)
    const recorded = yield* readListening(listening)
    if (Option.isNone(recorded)) continue
    if (Option.isSome(yield* runningForwarder(listening))) continue
    if (yield* loopbackAnswers(recorded.value.port)) continue
    started.push({
      taskId: held.taskId,
      port: yield* startForwarder(folder, recorded.value.port),
    })
  }
  return started
})
