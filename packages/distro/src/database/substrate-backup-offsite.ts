import { createHash, createHmac } from "node:crypto"
import { Data, Effect, Option, Predicate, Schema } from "effect"
import { FileSystem } from "effect/FileSystem"
import { Path } from "effect/Path"
import { outerRuntimeRoots } from "#outer/runtime/services/plugin-runtime/runtime-paths"
import {
  verifySubstrateSnapshot,
  SUBSTRATE_SNAPSHOT_MANIFEST_FILENAME,
  SUBSTRATE_SNAPSHOT_SQLITE_FILENAME,
  type SubstrateDatabaseSnapshot,
  type SubstrateDatabaseSnapshotManifest,
  SubstrateDatabaseSnapshotManifestSchema,
} from "#outer/database/substrate-backup"

const OUTER_BACKUP_OFFSITE_ENDPOINT_ENV = "OUTER_BACKUP_OFFSITE_ENDPOINT"
const OUTER_BACKUP_OFFSITE_BUCKET_ENV = "OUTER_BACKUP_OFFSITE_BUCKET"
const OUTER_BACKUP_OFFSITE_REGION_ENV = "OUTER_BACKUP_OFFSITE_REGION"
const OUTER_BACKUP_OFFSITE_ACCESS_KEY_ID_ENV =
  "OUTER_BACKUP_OFFSITE_ACCESS_KEY_ID"
const OUTER_BACKUP_OFFSITE_SECRET_ACCESS_KEY_ENV =
  "OUTER_BACKUP_OFFSITE_SECRET_ACCESS_KEY"
const OUTER_BACKUP_OFFSITE_SESSION_TOKEN_ENV =
  "OUTER_BACKUP_OFFSITE_SESSION_TOKEN"
const OUTER_BACKUP_OFFSITE_PREFIX_ENV = "OUTER_BACKUP_OFFSITE_PREFIX"
const OUTER_BACKUP_OFFSITE_DAILY_RETAIN_COUNT_ENV =
  "OUTER_BACKUP_OFFSITE_DAILY_RETAIN_COUNT"
const OUTER_BACKUP_OFFSITE_WEEKLY_RETAIN_COUNT_ENV =
  "OUTER_BACKUP_OFFSITE_WEEKLY_RETAIN_COUNT"

const DEFAULT_OFFSITE_BACKUP_REGION = "us-east-1"
const DEFAULT_OFFSITE_BACKUP_PREFIX = "substrate"
const DEFAULT_OFFSITE_BACKUP_DAILY_RETAIN_COUNT = 7
const DEFAULT_OFFSITE_BACKUP_WEEKLY_RETAIN_COUNT = 4
const OFFSITE_BACKUP_STATUS_FILENAME = "offsite-backup-status.json"

const OffsiteStatusNonEmptyStringSchema = Schema.Trim.check(
  Schema.isMinLength(1),
)

const SubstrateOffsiteBackupStatusSchema = Schema.Struct({
  schemaVersion: Schema.Literal(1),
  endpoint: OffsiteStatusNonEmptyStringSchema,
  bucket: OffsiteStatusNonEmptyStringSchema,
  prefix: Schema.String,
  updatedAt: OffsiteStatusNonEmptyStringSchema,
  lastSuccessfulAt: Schema.optional(OffsiteStatusNonEmptyStringSchema),
  lastSuccessfulSnapshotId: Schema.optional(OffsiteStatusNonEmptyStringSchema),
  lastSnapshotCreatedAt: Schema.optional(OffsiteStatusNonEmptyStringSchema),
  lastFailureAt: Schema.optional(OffsiteStatusNonEmptyStringSchema),
  lastFailureMessage: Schema.optional(OffsiteStatusNonEmptyStringSchema),
})
type SubstrateOffsiteBackupStatus = Schema.Schema.Type<
  typeof SubstrateOffsiteBackupStatusSchema
>

export type SubstrateOffsiteBackupConfig = {
  readonly endpoint: string
  readonly bucket: string
  readonly region: string
  readonly accessKeyId: string
  readonly secretAccessKey: string
  readonly sessionToken?: string
  readonly prefix: string
}

export type SubstrateOffsiteBackupRetentionConfig = {
  readonly dailyRetainCount: number
  readonly weeklyRetainCount: number
}

export type SubstrateOffsiteBackupScheduleConfig =
  SubstrateOffsiteBackupRetentionConfig & {
    readonly config: SubstrateOffsiteBackupConfig
  }

type SubstrateOffsiteSnapshotRecord = {
  readonly snapshotId: string
  readonly createdAt: string
  readonly manifest: SubstrateDatabaseSnapshotManifest
}

export type SubstrateOffsiteBackupShipment = {
  readonly snapshotId: string
  readonly uploadedKeys: ReadonlyArray<string>
  readonly completedAt: string
}

export type SubstrateOffsiteBackupRetentionResult = {
  readonly retained: ReadonlyArray<string>
  readonly pruned: ReadonlyArray<string>
}

type SubstrateOffsiteBackupHealth =
  | {
      readonly configured: false
      readonly status: "disabled"
      readonly lastSuccessfulAt: null
    }
  | {
      readonly configured: true
      readonly status: "current" | "needs_attention"
      readonly reason?: string
      readonly endpoint?: string
      readonly bucket?: string
      readonly prefix?: string
      readonly lastSuccessfulAt: string | null
      readonly lastSuccessfulSnapshotId?: string
      readonly lastFailureAt?: string
      readonly lastFailureMessage?: string
    }

type S3Method = "DELETE" | "GET" | "PUT"

const decodeSnapshotManifestJson = Schema.decodeUnknownEffect(
  Schema.fromJsonString(SubstrateDatabaseSnapshotManifestSchema),
)
const decodeOffsiteStatusJson = Schema.decodeUnknownEffect(
  Schema.fromJsonString(SubstrateOffsiteBackupStatusSchema),
)

class SubstrateBackupOffsiteError extends Data.TaggedError(
  "SubstrateBackupOffsiteError",
)<{ readonly message: string; readonly details?: object }> {}
function backupOffsiteError(
  message: string,
  details?: SubstrateBackupOffsiteError["details"],
) {
  return new SubstrateBackupOffsiteError({ message, details })
}
function normalizeOffsiteError(error: unknown) {
  if (Predicate.isError(error)) return error
  const decoded = Schema.decodeUnknownOption(
    Schema.Struct({ message: Schema.String }),
  )(error)
  return backupOffsiteError(
    Option.isSome(decoded)
      ? decoded.value.message
      : "Offsite backup operation failed.",
    { error },
  )
}

function trimOptional(value: string | undefined) {
  const trimmed = value?.trim()
  return trimmed || undefined
}

function requiredOffsiteValue(
  env: NodeJS.ProcessEnv,
  key: string,
): string | undefined {
  return trimOptional(env[key])
}

function anyOffsiteEnvPresent(env: NodeJS.ProcessEnv) {
  return [
    OUTER_BACKUP_OFFSITE_ENDPOINT_ENV,
    OUTER_BACKUP_OFFSITE_BUCKET_ENV,
    OUTER_BACKUP_OFFSITE_REGION_ENV,
    OUTER_BACKUP_OFFSITE_ACCESS_KEY_ID_ENV,
    OUTER_BACKUP_OFFSITE_SECRET_ACCESS_KEY_ENV,
    OUTER_BACKUP_OFFSITE_SESSION_TOKEN_ENV,
    OUTER_BACKUP_OFFSITE_PREFIX_ENV,
    OUTER_BACKUP_OFFSITE_DAILY_RETAIN_COUNT_ENV,
    OUTER_BACKUP_OFFSITE_WEEKLY_RETAIN_COUNT_ENV,
  ].some((key) => trimOptional(env[key]) !== undefined)
}

function parseNonNegativeInteger(value: string | undefined): number | null {
  const trimmed = value?.trim()
  if (!trimmed) return null
  const parsed = Number(trimmed)
  return Number.isInteger(parsed) && parsed >= 0 ? parsed : null
}

function normalizeOffsitePrefix(value: string | undefined) {
  return (value ?? DEFAULT_OFFSITE_BACKUP_PREFIX)
    .trim()
    .replace(/^\/+|\/+$/g, "")
}

function assertRetentionConfig(input: SubstrateOffsiteBackupRetentionConfig) {
  if (
    !Number.isInteger(input.dailyRetainCount) ||
    !Number.isInteger(input.weeklyRetainCount) ||
    input.dailyRetainCount < 0 ||
    input.weeklyRetainCount < 0 ||
    input.dailyRetainCount + input.weeklyRetainCount < 1
  ) {
    throw backupOffsiteError(
      "Offsite backup retention requires a non-negative daily and weekly count with at least one retained snapshot.",
      input,
    )
  }
}

function offsiteBackupConfigFromEnv(
  env: NodeJS.ProcessEnv = process.env,
): SubstrateOffsiteBackupConfig | null {
  if (!anyOffsiteEnvPresent(env)) return null
  const endpoint = requiredOffsiteValue(env, OUTER_BACKUP_OFFSITE_ENDPOINT_ENV)
  const bucket = requiredOffsiteValue(env, OUTER_BACKUP_OFFSITE_BUCKET_ENV)
  const accessKeyId = requiredOffsiteValue(
    env,
    OUTER_BACKUP_OFFSITE_ACCESS_KEY_ID_ENV,
  )
  const secretAccessKey = requiredOffsiteValue(
    env,
    OUTER_BACKUP_OFFSITE_SECRET_ACCESS_KEY_ENV,
  )
  const missing = [
    [OUTER_BACKUP_OFFSITE_ENDPOINT_ENV, endpoint],
    [OUTER_BACKUP_OFFSITE_BUCKET_ENV, bucket],
    [OUTER_BACKUP_OFFSITE_ACCESS_KEY_ID_ENV, accessKeyId],
    [OUTER_BACKUP_OFFSITE_SECRET_ACCESS_KEY_ENV, secretAccessKey],
  ]
    .filter(([, value]) => !value)
    .map(([key]) => key)
  if (missing.length > 0) {
    throw backupOffsiteError("Offsite backup configuration is incomplete.", {
      missing,
    })
  }
  if (!endpoint || !bucket || !accessKeyId || !secretAccessKey) {
    throw backupOffsiteError("Offsite backup configuration is incomplete.", {
      missing,
    })
  }
  return {
    endpoint,
    bucket,
    region:
      trimOptional(env[OUTER_BACKUP_OFFSITE_REGION_ENV]) ??
      DEFAULT_OFFSITE_BACKUP_REGION,
    accessKeyId,
    secretAccessKey,
    sessionToken: trimOptional(env[OUTER_BACKUP_OFFSITE_SESSION_TOKEN_ENV]),
    prefix: normalizeOffsitePrefix(env[OUTER_BACKUP_OFFSITE_PREFIX_ENV]),
  }
}

export function offsiteBackupScheduleConfigFromEnv(
  env: NodeJS.ProcessEnv = process.env,
): SubstrateOffsiteBackupScheduleConfig | null {
  const config = offsiteBackupConfigFromEnv(env)
  if (!config) return null
  const retention = {
    dailyRetainCount:
      parseNonNegativeInteger(
        env[OUTER_BACKUP_OFFSITE_DAILY_RETAIN_COUNT_ENV],
      ) ?? DEFAULT_OFFSITE_BACKUP_DAILY_RETAIN_COUNT,
    weeklyRetainCount:
      parseNonNegativeInteger(
        env[OUTER_BACKUP_OFFSITE_WEEKLY_RETAIN_COUNT_ENV],
      ) ?? DEFAULT_OFFSITE_BACKUP_WEEKLY_RETAIN_COUNT,
  }
  assertRetentionConfig(retention)
  return {
    config,
    ...retention,
  }
}

function offsiteStatusPath(path: Path) {
  const roots = outerRuntimeRoots(path)
  return path.join(roots.dataRoot, "backups", OFFSITE_BACKUP_STATUS_FILENAME)
}

function nowIso() {
  return new Date().toISOString()
}

function canonicalDestination(input: SubstrateOffsiteBackupConfig) {
  return {
    endpoint: input.endpoint.replace(/\/+$/g, ""),
    bucket: input.bucket,
    prefix: input.prefix,
  }
}

function readOffsiteBackupStatus(input?: {
  readonly statusPath?: string
}): Effect.Effect<
  SubstrateOffsiteBackupStatus | null,
  Error,
  FileSystem | Path
> {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem
    const path = yield* Path
    const statusPath = input?.statusPath ?? offsiteStatusPath(path)
    const exists = yield* fileSystem.exists(statusPath)
    if (!exists) return null
    const statusJson = yield* fileSystem.readFileString(statusPath)
    return yield* decodeOffsiteStatusJson(statusJson)
  }).pipe(Effect.mapError(normalizeOffsiteError))
}

function writeOffsiteBackupStatus(input: {
  readonly status: SubstrateOffsiteBackupStatus
  readonly statusPath?: string
}): Effect.Effect<void, Error, FileSystem | Path> {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem
    const path = yield* Path
    const statusPath = input.statusPath ?? offsiteStatusPath(path)
    yield* fileSystem.makeDirectory(path.dirname(statusPath), {
      recursive: true,
    })
    yield* fileSystem.writeFileString(
      statusPath,
      `${JSON.stringify(input.status, null, 2)}\n`,
    )
  }).pipe(Effect.mapError(normalizeOffsiteError))
}

function recordOffsiteBackupSuccess(input: {
  readonly config: SubstrateOffsiteBackupConfig
  readonly snapshotId: string
  readonly snapshotCreatedAt: string
  readonly completedAt?: string
  readonly statusPath?: string
}): Effect.Effect<SubstrateOffsiteBackupStatus, Error, FileSystem | Path> {
  return Effect.gen(function* () {
    const destination = canonicalDestination(input.config)
    const completedAt = input.completedAt ?? nowIso()
    const previous = yield* readOffsiteBackupStatus({
      statusPath: input.statusPath,
    }).pipe(Effect.catch(() => Effect.succeed(null)))
    const status: SubstrateOffsiteBackupStatus = {
      schemaVersion: 1,
      ...destination,
      updatedAt: completedAt,
      lastSuccessfulAt: completedAt,
      lastSuccessfulSnapshotId: input.snapshotId,
      lastSnapshotCreatedAt: input.snapshotCreatedAt,
      lastFailureAt: previous?.lastFailureAt,
      lastFailureMessage: previous?.lastFailureMessage,
    }
    yield* writeOffsiteBackupStatus({
      status,
      statusPath: input.statusPath,
    })
    return status
  })
}

export function recordOffsiteBackupFailure(input: {
  readonly config: SubstrateOffsiteBackupConfig
  readonly error: unknown
  readonly failedAt?: string
  readonly statusPath?: string
}): Effect.Effect<SubstrateOffsiteBackupStatus, Error, FileSystem | Path> {
  return Effect.gen(function* () {
    const destination = canonicalDestination(input.config)
    const failedAt = input.failedAt ?? nowIso()
    const previous = yield* readOffsiteBackupStatus({
      statusPath: input.statusPath,
    }).pipe(Effect.catch(() => Effect.succeed(null)))
    const status: SubstrateOffsiteBackupStatus = {
      schemaVersion: 1,
      ...destination,
      updatedAt: failedAt,
      lastSuccessfulAt: previous?.lastSuccessfulAt,
      lastSuccessfulSnapshotId: previous?.lastSuccessfulSnapshotId,
      lastSnapshotCreatedAt: previous?.lastSnapshotCreatedAt,
      lastFailureAt: failedAt,
      lastFailureMessage:
        input.error instanceof Error
          ? input.error.message
          : String(input.error),
    }
    yield* writeOffsiteBackupStatus({
      status,
      statusPath: input.statusPath,
    })
    return status
  })
}

export function offsiteBackupHealthFromEnv(
  env: NodeJS.ProcessEnv = process.env,
): Effect.Effect<SubstrateOffsiteBackupHealth, never, FileSystem | Path> {
  return Effect.gen(function* () {
    let config: SubstrateOffsiteBackupConfig | null
    try {
      config = offsiteBackupConfigFromEnv(env)
    } catch (error) {
      return {
        configured: true as const,
        status: "needs_attention" as const,
        reason: "config_invalid",
        lastSuccessfulAt: null,
        lastFailureMessage:
          error instanceof Error ? error.message : String(error),
      }
    }
    if (!config) {
      return {
        configured: false as const,
        status: "disabled" as const,
        lastSuccessfulAt: null,
      }
    }
    const status = yield* readOffsiteBackupStatus().pipe(
      Effect.catch(() => Effect.succeed(null)),
    )
    const destination = canonicalDestination(config)
    if (!status?.lastSuccessfulAt) {
      return {
        configured: true as const,
        status: "needs_attention" as const,
        reason: "never_succeeded",
        ...destination,
        lastSuccessfulAt: null,
        lastFailureAt: status?.lastFailureAt,
        lastFailureMessage: status?.lastFailureMessage,
      }
    }
    const latestAttemptFailed =
      status.lastFailureAt !== undefined &&
      status.lastFailureAt.localeCompare(status.lastSuccessfulAt) > 0
    return {
      configured: true as const,
      status: latestAttemptFailed ? "needs_attention" : "current",
      reason: latestAttemptFailed ? "last_attempt_failed" : undefined,
      ...destination,
      lastSuccessfulAt: status.lastSuccessfulAt,
      lastSuccessfulSnapshotId: status.lastSuccessfulSnapshotId,
      lastFailureAt: status.lastFailureAt,
      lastFailureMessage: status.lastFailureMessage,
    }
  })
}

function sha256Hex(bytes: Uint8Array | string) {
  return createHash("sha256").update(bytes).digest("hex")
}

function hmac(key: Uint8Array | string, value: string) {
  return createHmac("sha256", key).update(value).digest()
}

function hmacHex(key: Uint8Array | string, value: string) {
  return createHmac("sha256", key).update(value).digest("hex")
}

function awsDate(date: Date) {
  return date.toISOString().replace(/[:-]|\.\d{3}/g, "")
}

function shortAwsDate(date: Date) {
  return awsDate(date).slice(0, 8)
}

function encodePathSegment(value: string) {
  return encodeURIComponent(value).replace(
    /[!'()*]/g,
    (character) => `%${character.charCodeAt(0).toString(16).toUpperCase()}`,
  )
}

function encodeS3KeyPath(value: string) {
  return value.split("/").map(encodePathSegment).join("/")
}

function canonicalQuery(searchParams: URLSearchParams) {
  return [...searchParams.entries()]
    .sort(
      ([leftKey, leftValue], [rightKey, rightValue]) =>
        leftKey.localeCompare(rightKey) || leftValue.localeCompare(rightValue),
    )
    .map(
      ([key, value]) => `${encodePathSegment(key)}=${encodePathSegment(value)}`,
    )
    .join("&")
}

function canonicalHeaderValue(value: string) {
  return value.trim().replace(/\s+/g, " ")
}

function snapshotIdFromDir(snapshotDir: string) {
  const segments = snapshotDir.split(/[\\/]+/)
  return segments.at(-1) ?? snapshotDir
}

function snapshotKeyPrefix(input: {
  readonly config: SubstrateOffsiteBackupConfig
  readonly snapshotId: string
}) {
  return [input.config.prefix, input.snapshotId].filter(Boolean).join("/")
}

function snapshotKey(input: {
  readonly config: SubstrateOffsiteBackupConfig
  readonly snapshotId: string
  readonly relativePath: string
}) {
  return `${snapshotKeyPrefix(input)}/${input.relativePath}`
}

function s3Url(input: {
  readonly config: SubstrateOffsiteBackupConfig
  readonly key?: string
  readonly query?: ReadonlyArray<readonly [string, string]>
}) {
  const base = new URL(`${input.config.endpoint.replace(/\/+$/g, "")}/`)
  const keyPath = input.key ? `/${encodeS3KeyPath(input.key)}` : ""
  base.pathname = `${base.pathname.replace(/\/+$/g, "")}/${encodePathSegment(
    input.config.bucket,
  )}${keyPath}`
  for (const [key, value] of input.query ?? []) {
    base.searchParams.append(key, value)
  }
  return base
}

function s3Headers(input: {
  readonly method: S3Method
  readonly url: URL
  readonly config: SubstrateOffsiteBackupConfig
  readonly body: Uint8Array
  readonly now: Date
}) {
  const payloadHash = sha256Hex(input.body)
  const timestamp = awsDate(input.now)
  const date = shortAwsDate(input.now)
  const credentialScope = `${date}/${input.config.region}/s3/aws4_request`
  const headers = new Headers({
    host: input.url.host,
    "x-amz-content-sha256": payloadHash,
    "x-amz-date": timestamp,
  })
  if (input.config.sessionToken) {
    headers.set("x-amz-security-token", input.config.sessionToken)
  }
  const signedHeaderKeys = [...headers.keys()].sort()
  const canonicalHeaders = signedHeaderKeys
    .map((key) => `${key}:${canonicalHeaderValue(headers.get(key) ?? "")}\n`)
    .join("")
  const signedHeaders = signedHeaderKeys.join(";")
  const canonicalRequest = [
    input.method,
    input.url.pathname,
    canonicalQuery(input.url.searchParams),
    canonicalHeaders,
    signedHeaders,
    payloadHash,
  ].join("\n")
  const stringToSign = [
    "AWS4-HMAC-SHA256",
    timestamp,
    credentialScope,
    sha256Hex(canonicalRequest),
  ].join("\n")
  const signingKey = hmac(
    hmac(
      hmac(
        hmac(`AWS4${input.config.secretAccessKey}`, date),
        input.config.region,
      ),
      "s3",
    ),
    "aws4_request",
  )
  const signature = hmacHex(signingKey, stringToSign)
  headers.set(
    "authorization",
    `AWS4-HMAC-SHA256 Credential=${input.config.accessKeyId}/${credentialScope}, SignedHeaders=${signedHeaders}, Signature=${signature}`,
  )
  return headers
}

function s3Request(input: {
  readonly method: S3Method
  readonly config: SubstrateOffsiteBackupConfig
  readonly key?: string
  readonly query?: ReadonlyArray<readonly [string, string]>
  readonly body?: Uint8Array
}): Effect.Effect<Uint8Array, Error> {
  return Effect.tryPromise({
    try: async () => {
      const body = input.body ?? new Uint8Array()
      const url = s3Url(input)
      const bodyInit =
        input.method === "PUT" ? new Uint8Array(body).buffer : undefined
      const response = await fetch(url, {
        method: input.method,
        headers: s3Headers({
          method: input.method,
          url,
          config: input.config,
          body,
          now: new Date(),
        }),
        body: bodyInit,
        redirect: "manual",
      })
      if (response.status >= 300 && response.status < 400) {
        const bucketRegion = response.headers.get("x-amz-bucket-region")
        throw backupOffsiteError(
          bucketRegion === null || bucketRegion === input.config.region
            ? "The S3-compatible backup endpoint redirected the request. Set the backup endpoint to the bucket's own endpoint."
            : `The backup bucket is in ${bucketRegion}, not ${input.config.region}. Set the backup region to ${bucketRegion} and its endpoint to that region's.`,
          {
            method: input.method,
            url: url.toString(),
            status: response.status,
            location: response.headers.get("location"),
            bucketRegion,
          },
        )
      }
      if (!response.ok) {
        throw backupOffsiteError("S3-compatible backup request failed.", {
          method: input.method,
          url: url.toString(),
          status: response.status,
          body: await response.text().catch(() => ""),
        })
      }
      return new Uint8Array(await response.arrayBuffer())
    },
    catch: normalizeOffsiteError,
  })
}

function putObject(input: {
  readonly config: SubstrateOffsiteBackupConfig
  readonly key: string
  readonly body: Uint8Array
}) {
  return s3Request({
    method: "PUT",
    config: input.config,
    key: input.key,
    body: input.body,
  }).pipe(Effect.asVoid)
}

function getObject(input: {
  readonly config: SubstrateOffsiteBackupConfig
  readonly key: string
}) {
  return s3Request({
    method: "GET",
    config: input.config,
    key: input.key,
  })
}

function deleteObject(input: {
  readonly config: SubstrateOffsiteBackupConfig
  readonly key: string
}) {
  return s3Request({
    method: "DELETE",
    config: input.config,
    key: input.key,
  }).pipe(Effect.asVoid)
}

function xmlEntityDecode(value: string) {
  return value
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&")
}

function xmlValues(xml: string, tagName: string) {
  const pattern = new RegExp(`<${tagName}>([\\s\\S]*?)</${tagName}>`, "g")
  return [...xml.matchAll(pattern)].map((match) =>
    xmlEntityDecode(match[1] ?? ""),
  )
}

function listObjects(input: {
  readonly config: SubstrateOffsiteBackupConfig
  readonly prefix: string
  readonly delimiter?: string
}): Effect.Effect<ReadonlyArray<string>, Error> {
  return Effect.gen(function* () {
    const collected: Array<string> = []
    let continuationToken: string | undefined
    for (let page = 0; page < 1_000; page += 1) {
      const query: Array<readonly [string, string]> = [
        ["list-type", "2"],
        ["prefix", input.prefix],
      ]
      if (input.delimiter) {
        query.push(["delimiter", input.delimiter])
      }
      if (continuationToken) {
        query.push(["continuation-token", continuationToken])
      }
      const response = yield* s3Request({
        method: "GET",
        config: input.config,
        query,
      })
      const xml = new TextDecoder().decode(response)
      if (input.delimiter) {
        for (const common of xmlValues(xml, "CommonPrefixes")) {
          collected.push(...xmlValues(common, "Prefix"))
        }
      } else {
        collected.push(...xmlValues(xml, "Key"))
      }
      const truncated = xmlValues(xml, "IsTruncated")[0] === "true"
      const nextToken = xmlValues(xml, "NextContinuationToken")[0]
      if (!truncated || !nextToken) break
      continuationToken = nextToken
    }
    return collected
  })
}

function snapshotUploadFiles(snapshot: SubstrateDatabaseSnapshot) {
  return [
    SUBSTRATE_SNAPSHOT_SQLITE_FILENAME,
    ...snapshot.manifest.runtimeTree.files.map((entry) => entry.path),
    SUBSTRATE_SNAPSHOT_MANIFEST_FILENAME,
  ].filter((value, index, values) => values.indexOf(value) === index)
}

function safeLocalSnapshotPath(input: {
  readonly path: Path
  readonly snapshotDir: string
  readonly relativePath: string
}) {
  const segments = input.relativePath.split("/")
  if (
    input.relativePath.startsWith("/") ||
    segments.some(
      (segment) => segment === "" || segment === "." || segment === "..",
    )
  ) {
    return Effect.fail(
      backupOffsiteError("Snapshot file path is unsafe for offsite backup.", {
        relativePath: input.relativePath,
      }),
    )
  }
  return Effect.succeed(
    input.path.join(
      input.snapshotDir,
      input.path.sep === "/"
        ? input.relativePath
        : input.relativePath.split("/").join(input.path.sep),
    ),
  )
}

export function shipSubstrateSnapshotOffsite(input: {
  readonly snapshot: SubstrateDatabaseSnapshot
  readonly config?: SubstrateOffsiteBackupConfig
  readonly statusPath?: string
}): Effect.Effect<SubstrateOffsiteBackupShipment, Error, FileSystem | Path> {
  return Effect.gen(function* () {
    const config = input.config ?? offsiteBackupConfigFromEnv()
    if (!config) {
      return yield* Effect.fail(
        backupOffsiteError("Offsite backup destination is not configured."),
      )
    }
    const fileSystem = yield* FileSystem
    const path = yield* Path
    yield* verifySubstrateSnapshot({ snapshotDir: input.snapshot.snapshotDir })
    const snapshotId = snapshotIdFromDir(input.snapshot.snapshotDir)
    const uploadedKeys: string[] = []
    for (const relativePath of snapshotUploadFiles(input.snapshot)) {
      const localPath = yield* safeLocalSnapshotPath({
        path,
        snapshotDir: input.snapshot.snapshotDir,
        relativePath,
      })
      const body = yield* fileSystem.readFile(localPath)
      const key = snapshotKey({ config, snapshotId, relativePath })
      yield* putObject({ config, key, body })
      uploadedKeys.push(key)
    }
    const completedAt = nowIso()
    yield* recordOffsiteBackupSuccess({
      config,
      snapshotId,
      snapshotCreatedAt: input.snapshot.manifest.createdAt,
      completedAt,
      statusPath: input.statusPath,
    })
    return {
      snapshotId,
      uploadedKeys,
      completedAt,
    }
  }).pipe(Effect.mapError(normalizeOffsiteError))
}

function listOffsiteSubstrateSnapshots(input?: {
  readonly config?: SubstrateOffsiteBackupConfig
}): Effect.Effect<ReadonlyArray<SubstrateOffsiteSnapshotRecord>, Error> {
  return Effect.gen(function* () {
    const config = input?.config ?? offsiteBackupConfigFromEnv()
    if (!config) {
      return yield* Effect.fail(
        backupOffsiteError("Offsite backup destination is not configured."),
      )
    }
    const basePrefix = config.prefix ? `${config.prefix}/` : ""
    const prefixes = yield* listObjects({
      config,
      prefix: basePrefix,
      delimiter: "/",
    })
    const records: SubstrateOffsiteSnapshotRecord[] = []
    for (const prefix of prefixes) {
      const snapshotId = prefix.replace(/\/+$/g, "").split("/").at(-1)
      if (!snapshotId) continue
      const manifestBytes = yield* getObject({
        config,
        key: `${prefix}${SUBSTRATE_SNAPSHOT_MANIFEST_FILENAME}`,
      }).pipe(Effect.catch(() => Effect.succeed(null)))
      if (!manifestBytes) continue
      const manifest = yield* decodeSnapshotManifestJson(
        new TextDecoder().decode(manifestBytes),
      ).pipe(Effect.option)
      if (Option.isNone(manifest)) continue
      records.push({
        snapshotId,
        createdAt: manifest.value.createdAt,
        manifest: manifest.value,
      })
    }
    return records.sort(
      (left, right) =>
        right.createdAt.localeCompare(left.createdAt) ||
        right.snapshotId.localeCompare(left.snapshotId),
    )
  }).pipe(Effect.mapError(normalizeOffsiteError))
}

function utcDayKey(value: string) {
  return value.slice(0, 10)
}

function utcWeekKey(value: string) {
  const date = new Date(value)
  const day = date.getUTCDay() || 7
  date.setUTCDate(date.getUTCDate() + 4 - day)
  const yearStart = new Date(Date.UTC(date.getUTCFullYear(), 0, 1))
  const week = Math.ceil(
    ((date.getTime() - yearStart.getTime()) / 86_400_000 + 1) / 7,
  )
  return `${date.getUTCFullYear()}-W${String(week).padStart(2, "0")}`
}

function retainedOffsiteSnapshotIds(input: {
  readonly records: ReadonlyArray<SubstrateOffsiteSnapshotRecord>
  readonly dailyRetainCount: number
  readonly weeklyRetainCount: number
}) {
  const retained = new Set<string>()
  const retainedDays = new Set<string>()
  const retainedWeeks = new Set<string>()
  for (const record of input.records) {
    const dayKey = utcDayKey(record.createdAt)
    if (
      retainedDays.size < input.dailyRetainCount &&
      !retainedDays.has(dayKey)
    ) {
      retainedDays.add(dayKey)
      retained.add(record.snapshotId)
    }
    const weekKey = utcWeekKey(record.createdAt)
    if (
      retainedWeeks.size < input.weeklyRetainCount &&
      !retainedWeeks.has(weekKey)
    ) {
      retainedWeeks.add(weekKey)
      retained.add(record.snapshotId)
    }
  }
  return retained
}

export function pruneOffsiteSubstrateSnapshots(input: {
  readonly config?: SubstrateOffsiteBackupConfig
  readonly dailyRetainCount: number
  readonly weeklyRetainCount: number
}): Effect.Effect<SubstrateOffsiteBackupRetentionResult, Error> {
  return Effect.gen(function* () {
    assertRetentionConfig(input)
    const config = input.config ?? offsiteBackupConfigFromEnv()
    if (!config) {
      return yield* Effect.fail(
        backupOffsiteError("Offsite backup destination is not configured."),
      )
    }
    const records = yield* listOffsiteSubstrateSnapshots({ config })
    const retainedIds = retainedOffsiteSnapshotIds({
      records,
      dailyRetainCount: input.dailyRetainCount,
      weeklyRetainCount: input.weeklyRetainCount,
    })
    const retained = records
      .filter((record) => retainedIds.has(record.snapshotId))
      .map((record) => record.snapshotId)
    const pruned = records
      .filter((record) => !retainedIds.has(record.snapshotId))
      .map((record) => record.snapshotId)
    for (const snapshotId of pruned) {
      const keyPrefix = `${snapshotKeyPrefix({ config, snapshotId })}/`
      const keys = yield* listObjects({ config, prefix: keyPrefix })
      for (const key of keys) {
        yield* deleteObject({ config, key })
      }
    }
    return { retained, pruned }
  }).pipe(Effect.mapError(normalizeOffsiteError))
}
