import {
  createHash,
  createPrivateKey,
  generateKeyPairSync,
  X509Certificate,
} from "node:crypto"
import { networkInterfaces } from "node:os"
import {
  COMPUTER_CERTIFICATE_SECRET_REF,
  COMPUTER_TLS_SERVER_NAME,
} from "@outer/gate/contracts/computer-addresses"
import { NetworkOptionError } from "@outer/services/network-option"
import { RuntimeSecretStoreService } from "@outer/services/secret-store"
import { Clock, Effect, Option, Ref, Schema, Semaphore } from "effect"
import { encodeCertificate, pem } from "#outer/crypto/x509"
import { messageFromUnknown } from "#outer/shared/message-from-unknown"

const COMPUTER_TLS_DEFAULT_PORT = 4443
const COMPUTER_TLS_SCHEMA_VERSION = "computer-tls.v1"
const PORT_CANDIDATES = 100
const VALID_FROM_BEFORE_MS = 24 * 60 * 60 * 1000
const LIFETIME_MS = 10 * 365 * 24 * 60 * 60 * 1000
const ORGANIZATION = "Outer computer"
const WILDCARD_IPV4 = "0.0.0.0"
const MAXIMUM_PORT = 65_535
const GENERATION_CLOCK_MS = 1_000

const PortSchema = Schema.Int.check(
  Schema.isBetween({ minimum: 1, maximum: MAXIMUM_PORT }),
)

const ComputerTlsRecordSchema = Schema.Struct({
  schemaVersion: Schema.Literal(COMPUTER_TLS_SCHEMA_VERSION),
  privateKey: Schema.String.check(Schema.isMinLength(1)),
  certificate: Schema.String.check(Schema.isMinLength(1)),
  generation: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)),
  port: Schema.NullOr(PortSchema),
  published: Schema.optional(Schema.String),
})
type ComputerTlsRecord = typeof ComputerTlsRecordSchema.Type

const decodeRecord = Schema.decodeUnknownOption(
  Schema.fromJsonString(ComputerTlsRecordSchema),
)

export type ComputerCertificate = {
  readonly certificatePem: string
  readonly privateKeyPem: string
  readonly der: string
  readonly sha256: string
  readonly generation: number
}

export type ComputerTls = {
  readonly certificate: Effect.Effect<ComputerCertificate, NetworkOptionError>
  readonly port: Effect.Effect<number, NetworkOptionError>
  readonly generationFor: (input: {
    readonly digest: string
    readonly above: number
  }) => Effect.Effect<number, NetworkOptionError>
}

const keyMatchesCertificate = Option.liftThrowable(
  (record: ComputerTlsRecord) =>
    new X509Certificate(
      Buffer.from(record.certificate, "base64"),
    ).checkPrivateKey(createPrivateKey(record.privateKey)),
)

function certificateOf(record: ComputerTlsRecord): ComputerCertificate {
  const der = Buffer.from(record.certificate, "base64")
  return {
    certificatePem: pem("CERTIFICATE", der),
    privateKeyPem: record.privateKey,
    der: record.certificate,
    sha256: createHash("sha256").update(der).digest("hex"),
    generation: record.generation,
  }
}

function newRecord(now: number): ComputerTlsRecord {
  const keys = generateKeyPairSync("ec", { namedCurve: "P-256" })
  const name = {
    commonName: COMPUTER_TLS_SERVER_NAME,
    organizationName: ORGANIZATION,
  }
  const der = encodeCertificate({
    subject: name,
    issuer: name,
    subjectPublicKey: keys.publicKey,
    issuerPrivateKey: keys.privateKey,
    issuerPublicKey: keys.publicKey,
    notBefore: new Date(now - VALID_FROM_BEFORE_MS),
    notAfter: new Date(now + LIFETIME_MS),
    profile: { kind: "self-signed-server", hostname: COMPUTER_TLS_SERVER_NAME },
  })
  return {
    schemaVersion: COMPUTER_TLS_SCHEMA_VERSION,
    privateKey: keys.privateKey
      .export({ type: "pkcs8", format: "pem" })
      .toString(),
    certificate: der.toString("base64"),
    generation: Math.max(1, Math.floor(now / GENERATION_CLOCK_MS)),
    port: null,
  }
}

const storeError = (cause: unknown) =>
  new NetworkOptionError({
    code: "secret",
    message: `This computer's secret store did not keep its certificate: ${messageFromUnknown(cause)}`,
  })

function probeHosts() {
  return [
    WILDCARD_IPV4,
    ...Object.values(networkInterfaces()).flatMap((entries) =>
      (entries ?? [])
        .filter((entry) => entry.family === "IPv4" && !entry.internal)
        .map((entry) => entry.address),
    ),
  ]
}

const ListenFailureSchema = Schema.Struct({ code: Schema.String })
const decodeListenFailure = Schema.decodeUnknownOption(ListenFailureSchema)
const TAKEN_CODES: ReadonlySet<string> = new Set(["EADDRINUSE", "EACCES"])

const listenable = (hostname: string, port: number) =>
  Effect.scoped(
    Effect.acquireRelease(
      Effect.try({
        try: () =>
          Bun.listen({
            hostname,
            port,
            socket: {
              data: (socket) => {
                socket.end()
              },
            },
          }),
        catch: (cause) => cause,
      }),
      (listener) => Effect.sync(() => listener.stop(true)),
    ),
  ).pipe(
    Effect.as(true),
    Effect.catch((cause) =>
      Effect.succeed(
        !Option.exists(decodeListenFailure(cause), (failure) =>
          TAKEN_CODES.has(failure.code),
        ),
      ),
    ),
  )

const portFree = (port: number) =>
  Effect.gen(function* () {
    for (const hostname of probeHosts())
      if (!(yield* listenable(hostname, port))) return false
    return true
  })

const firstFreePort = (from: number) =>
  Effect.gen(function* () {
    const last = Math.min(from + PORT_CANDIDATES - 1, MAXIMUM_PORT)
    for (let port = from; port <= last; port += 1)
      if (yield* portFree(port)) return port
    return yield* new NetworkOptionError({
      code: "configuration",
      message: `Outer found no free port for encrypted connections from ${from} to ${last}.`,
    })
  })

export const makeComputerTls = Effect.gen(function* () {
  const store = yield* RuntimeSecretStoreService
  const permit = yield* Semaphore.make(1)
  const held = yield* Ref.make(Option.none<ComputerTlsRecord>())
  const chosenPort = yield* Ref.make(Option.none<number>())
  const write = (record: ComputerTlsRecord) =>
    store
      .set({
        ref: COMPUTER_CERTIFICATE_SECRET_REF,
        value: JSON.stringify(record),
      })
      .pipe(
        Effect.mapError(storeError),
        Effect.andThen(Ref.set(held, Option.some(record))),
      )
  const loaded = Effect.gen(function* () {
    const cached = yield* Ref.get(held)
    if (Option.isSome(cached)) return cached.value
    const stored = yield* store
      .get({ ref: COMPUTER_CERTIFICATE_SECRET_REF })
      .pipe(Effect.mapError(storeError))
    const kept =
      stored === null
        ? Option.none<ComputerTlsRecord>()
        : Option.filter(decodeRecord(stored.value), (record) =>
            Option.getOrElse(keyMatchesCertificate(record), () => false),
          )
    if (Option.isSome(kept)) {
      yield* Ref.set(held, kept)
      return kept.value
    }
    if (stored !== null)
      yield* Effect.logWarning(
        "This computer's certificate could not be read, so Outer makes a new one; computers and apps that knew the old one must learn the new one.",
      )
    const record = newRecord(yield* Clock.currentTimeMillis)
    yield* write(record)
    yield* Effect.logInfo(
      `Outer made this computer's certificate, sha256 ${certificateOf(record).sha256}.`,
    )
    return record
  })
  const port = Effect.gen(function* () {
    const chosen = yield* Ref.get(chosenPort)
    if (Option.isSome(chosen)) return chosen.value
    const record = yield* loaded
    const wanted = record.port ?? COMPUTER_TLS_DEFAULT_PORT
    const next = yield* firstFreePort(wanted)
    if (next !== record.port) {
      yield* write({ ...record, port: next })
      yield* Effect.logInfo(
        next === wanted
          ? `Outer serves encrypted connections at port ${next} on this computer.`
          : `Port ${wanted} is taken, so Outer serves encrypted connections at port ${next} on this computer.`,
      )
    }
    yield* Ref.set(chosenPort, Option.some(next))
    return next
  })
  const generationFor = (input: {
    readonly digest: string
    readonly above: number
  }) =>
    Effect.gen(function* () {
      const record = yield* loaded
      const kept =
        record.published === undefined || record.published === input.digest
      if (kept && record.generation > input.above) {
        if (record.published === undefined)
          yield* write({ ...record, published: input.digest })
        return record.generation
      }
      const generation = Math.max(record.generation, input.above) + 1
      yield* write({ ...record, generation, published: input.digest })
      return generation
    })
  return {
    certificate: permit.withPermits(1)(loaded).pipe(Effect.map(certificateOf)),
    port: permit.withPermits(1)(port),
    generationFor: (input) => permit.withPermits(1)(generationFor(input)),
  } satisfies ComputerTls
})
