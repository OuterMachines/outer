import { makePermitsInTurn } from "@outer/utils/permits-in-turn"
import { compareCanonicalText } from "@outer/utils/canonical-json"
import { canonicalJson as sharedCanonicalJson } from "@outer/utils/canonical-json"
import { createHash } from "node:crypto"
import { lstatSync, readlinkSync, statSync } from "node:fs"
import {
  decodeAdmittedRuntimePackProvision,
  type AdmittedRuntimePackProvision,
  type RuntimePackAmbientWitness,
} from "@outer/services/runtime-executable"
import { Context, Data, Effect, Layer, Schema } from "effect"
import { FileSystem } from "effect/FileSystem"
import { Path } from "effect/Path"
import {
  RuntimePackRepository,
  type RuntimePackStoredAmbientWitness,
} from "#outer/runtime-packs/repository"

import { type GatewayUnknownValue } from "@outer/gate"
import { resolveRuntimePackAmbientClosurePath } from "#outer/runtime-packs/ambient-closure-path"

const RUNTIME_PACK_PRIVATE_WITNESS_SCHEMA_VERSION =
  "outer.runtime-pack-private-witness.v1" as const

const NonEmptyStringSchema = Schema.Trim.check(Schema.isMinLength(1))
const Sha256Schema = Schema.TemplateLiteral(["sha256:", Schema.String]).check(
  Schema.isPattern(/^sha256:[a-f0-9]{64}$/u),
)
const PrivateReferenceSchema = Schema.String.check(
  Schema.isPattern(/^rpk_[A-Za-z0-9_-]{24,160}$/u),
)

const RuntimePackPrivateAmbientWitnessSchema = Schema.Struct({
  schemaVersion: Schema.Literal(RUNTIME_PACK_PRIVATE_WITNESS_SCHEMA_VERSION),
  privateRealizationRef: PrivateReferenceSchema,
  selectedComputerId: NonEmptyStringSchema,
  packId: NonEmptyStringSchema,
  version: NonEmptyStringSchema,
  observedVersion: Schema.optional(NonEmptyStringSchema),
  provisionFingerprint: Sha256Schema,
  witnessSpecId: NonEmptyStringSchema,
  witnessFingerprint: Sha256Schema,
  closureFingerprint: Sha256Schema,
  candidateIdentity: NonEmptyStringSchema,
  provenanceClass: Schema.Literals([
    "operating-system",
    "signed-application",
    "package-manager",
    "operator-managed",
  ]),
  provenanceIdentity: NonEmptyStringSchema,
  entrypoints: Schema.Array(
    Schema.Struct({ name: NonEmptyStringSchema, path: NonEmptyStringSchema }),
  ).check(Schema.isMinLength(1)),
  closureFiles: Schema.Array(
    Schema.Struct({
      closureId: NonEmptyStringSchema,
      relativePath: NonEmptyStringSchema,
      absolutePath: NonEmptyStringSchema,
      sha256: Sha256Schema,
      bytes: Schema.Number.check(
        Schema.isFinite(),
        Schema.isInt(),
        Schema.isGreaterThanOrEqualTo(0),
      ),
      mode: Schema.Number.check(
        Schema.isFinite(),
        Schema.isInt(),
        Schema.isGreaterThanOrEqualTo(0),
      ),
    }),
  ).check(Schema.isMinLength(1)),
  environment: Schema.Record(Schema.String, Schema.String),
  allowedRoots: Schema.Array(NonEmptyStringSchema).check(Schema.isMinLength(1)),
  observedAt: NonEmptyStringSchema,
})

type RuntimePackPrivateAmbientWitness = Schema.Schema.Type<
  typeof RuntimePackPrivateAmbientWitnessSchema
>

export type RuntimePackAmbientProbeCandidate = {
  readonly candidateIdentity: string
  readonly versionOutput: string
  readonly entrypoints: ReadonlyArray<{
    readonly name: string
    readonly path: string
  }>
  readonly closures: ReadonlyArray<{
    readonly closureId: string
    readonly path: string
    readonly commandOutput?: string
  }>
  readonly provenanceClass:
    | "operating-system"
    | "signed-application"
    | "package-manager"
    | "operator-managed"
  readonly provenanceIdentity: string
  readonly environment: Readonly<Record<string, string>>
}

type RuntimePackAmbientProbeApi = {
  readonly discover: (input: {
    readonly selectedComputerId: string
    readonly packId: string
    readonly witness: RuntimePackAmbientWitness
    readonly allowedRoots: ReadonlyArray<string>
    readonly maximumCandidates: number
    readonly maximumOutputBytes: number
    readonly timeoutMilliseconds: number
  }) => Effect.Effect<
    ReadonlyArray<RuntimePackAmbientProbeCandidate>,
    RuntimePackAmbientProbeError
  >
}

export class RuntimePackAmbientProbe extends Context.Service<
  RuntimePackAmbientProbe,
  RuntimePackAmbientProbeApi
>()("@outer/distro/RuntimePackAmbientProbe") {}

export class RuntimePackAmbientProbeError extends Data.TaggedError(
  "RuntimePackAmbientProbeError",
)<{
  readonly code: "unavailable" | "timeout" | "unsafe" | "io"
  readonly message: string
  readonly cause?: unknown
}> {}

export class RuntimePackAmbientWitnessError extends Data.TaggedError(
  "RuntimePackAmbientWitnessError",
)<{
  readonly code:
    | "invalid_provision"
    | "missing"
    | "unsafe"
    | "incompatible"
    | "unwitnessable"
    | "changed"
    | "revoked"
    | "storage_failed"
  readonly message: string
  readonly cause?: unknown
}> {}

type RuntimePackAmbientWitnessResolution = {
  readonly privateRealizationRef: string
  readonly selectedComputerId: string
  readonly packId: string
  readonly version: string
  readonly observedVersion?: string
  readonly provisionFingerprint: `sha256:${string}`
  readonly witnessSpecId: string
  readonly witnessFingerprint: `sha256:${string}`
  readonly closureFingerprint: `sha256:${string}`
  readonly entrypoints: ReadonlyArray<string>
  readonly provenanceClass: RuntimePackAmbientProbeCandidate["provenanceClass"]
  readonly observedAt: string
}

type RuntimePackAmbientWitnessRequest = {
  readonly selectedComputerId: string
  readonly provision: AdmittedRuntimePackProvision
  readonly allowedRoots: ReadonlyArray<string>
}

type RuntimePackAmbientPrivateResolution = {
  readonly command: string
  readonly environment: Readonly<Record<string, string>>
  readonly witnessFingerprint: `sha256:${string}`
}

const RuntimePackWitnessedClosureMemberSelectorSchema = Schema.Struct({
  closureId: NonEmptyStringSchema,
  relativePath: Schema.String.check(
    Schema.isPattern(
      /^(?![A-Za-z]:)(?!\/)(?!.*\\)(?!.*\u0000)(?!.*(?:^|\/)\.{1,2}(?:\/|$))[^/]+(?:\/[^/]+)*$/u,
    ),
  ),
})

export type RuntimePackWitnessedClosureMember = {
  readonly command: string
  readonly sha256: `sha256:${string}`
  readonly bytes: number
  readonly mode: number
  readonly closureId: string
  readonly relativePath: string
  readonly witnessedMemberDigest: `sha256:${string}`
  readonly witnessFingerprint: `sha256:${string}`
  readonly closureFingerprint: `sha256:${string}`
}

type RuntimePackAmbientWitnessServiceApi = {
  readonly resolveClosureMember?: (request: {
    readonly selectedComputerId: string
    readonly provision: AdmittedRuntimePackProvision
    readonly privateRealizationRef: string
    readonly closureId: string
    readonly relativePath: string
  }) => Effect.Effect<
    RuntimePackWitnessedClosureMember,
    RuntimePackAmbientWitnessError
  >
  readonly witness: (
    request: RuntimePackAmbientWitnessRequest,
  ) => Effect.Effect<
    RuntimePackAmbientWitnessResolution,
    RuntimePackAmbientWitnessError
  >
  readonly revalidate: (
    request: RuntimePackAmbientWitnessRequest & {
      readonly privateRealizationRef: string
    },
  ) => Effect.Effect<
    RuntimePackAmbientWitnessResolution,
    RuntimePackAmbientWitnessError
  >
  readonly resolvePrivate: (request: {
    readonly selectedComputerId: string
    readonly provision: AdmittedRuntimePackProvision
    readonly privateRealizationRef: string
    readonly entrypoint: string
  }) => Effect.Effect<
    RuntimePackAmbientPrivateResolution,
    RuntimePackAmbientWitnessError
  >
}

export class RuntimePackAmbientWitnessService extends Context.Service<
  RuntimePackAmbientWitnessService,
  RuntimePackAmbientWitnessServiceApi
>()("@outer/distro/RuntimePackAmbientWitnessService") {}

function witnessError(
  code: RuntimePackAmbientWitnessError["code"],
  message: string,
  cause?: unknown,
) {
  return new RuntimePackAmbientWitnessError({
    code,
    message,
    ...(cause === undefined ? {} : { cause }),
  })
}

const canonicalJson = sharedCanonicalJson

function fingerprint(value: GatewayUnknownValue): `sha256:${string}` {
  return `sha256:${createHash("sha256").update(canonicalJson(value)).digest("hex")}`
}

function bytesFingerprint(value: Uint8Array): `sha256:${string}` {
  return `sha256:${createHash("sha256").update(value).digest("hex")}`
}

function privateReference(witnessFingerprint: string) {
  return `rpk_${Buffer.from(
    witnessFingerprint.slice("sha256:".length),
    "hex",
  ).toString("base64url")}`
}

function parseVersion(output: string, pattern: string) {
  const match = new RegExp(pattern, "u").exec(output)
  return match?.groups?.version ?? match?.[1] ?? null
}

function acceptsVersion(
  version: string,
  provision: AdmittedRuntimePackProvision,
  witness: RuntimePackAmbientWitness,
) {
  if (witness.versionPolicy !== "minimum") return version === provision.version
  const stableVersion = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/u
  if (!stableVersion.test(version) || !stableVersion.test(provision.version))
    return false
  const candidate = version.split(".").map(BigInt)
  const minimum = provision.version.split(".").map(BigInt)
  for (let index = 0; index < 3; index += 1) {
    if (candidate[index]! !== minimum[index]!)
      return candidate[index]! > minimum[index]!
  }
  return true
}

function isContained(
  path: typeof Path.Service,
  root: string,
  candidate: string,
) {
  return candidate === root || candidate.startsWith(`${root}${path.sep}`)
}

function resolutionFromPrivate(
  witness: RuntimePackPrivateAmbientWitness,
): RuntimePackAmbientWitnessResolution {
  return {
    privateRealizationRef: witness.privateRealizationRef,
    selectedComputerId: witness.selectedComputerId,
    packId: witness.packId,
    version: witness.version,
    observedVersion: witness.observedVersion ?? witness.version,
    provisionFingerprint: witness.provisionFingerprint,
    witnessSpecId: witness.witnessSpecId,
    witnessFingerprint: witness.witnessFingerprint,
    closureFingerprint: witness.closureFingerprint,
    entrypoints: witness.entrypoints.map(({ name }) => name),
    provenanceClass: witness.provenanceClass,
    observedAt: witness.observedAt,
  }
}

export const runtimePackAmbientWitnessServiceLayer = Layer.effect(
  RuntimePackAmbientWitnessService,
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem
    const path = yield* Path
    const probe = yield* RuntimePackAmbientProbe
    const repository = yield* RuntimePackRepository
    const semaphore = yield* makePermitsInTurn(1)
    const revalidatedStamps = new Map<string, string>()

    const storage = <A, E>(
      effect: Effect.Effect<A, E>,
      message: string,
    ): Effect.Effect<A, RuntimePackAmbientWitnessError> =>
      effect.pipe(
        Effect.mapError((cause) =>
          cause instanceof RuntimePackAmbientWitnessError
            ? cause
            : witnessError("storage_failed", message, cause),
        ),
      )

    const canonicalAllowedRoots = (roots: ReadonlyArray<string>) =>
      Effect.forEach(
        roots,
        (root) =>
          Effect.gen(function* () {
            const linked = yield* Effect.match(fileSystem.readLink(root), {
              onFailure: () => false,
              onSuccess: () => true,
            })
            if (linked) {
              return yield* Effect.fail(
                witnessError(
                  "unsafe",
                  "Ambient witness policy roots may not be symbolic links.",
                ),
              )
            }
            const canonical = yield* fileSystem.realPath(root)
            const stat = yield* fileSystem.stat(canonical)
            if (
              stat.type !== "Directory" ||
              canonical === path.parse(canonical).root ||
              (stat.mode & 0o002) !== 0
            ) {
              return yield* Effect.fail(
                witnessError(
                  "unsafe",
                  "Ambient witness policy root is unsafe or over-broad.",
                ),
              )
            }
            return canonical
          }).pipe(
            Effect.mapError((cause) =>
              cause instanceof RuntimePackAmbientWitnessError
                ? cause
                : witnessError(
                    "unsafe",
                    `Ambient witness policy root ${root} is unavailable.`,
                    cause,
                  ),
            ),
          ),
        { concurrency: "unbounded" },
      ).pipe(
        Effect.map((values) => [...new Set(values)].sort()),
        Effect.flatMap((values) =>
          values.length > 0
            ? Effect.succeed(values)
            : Effect.fail(
                witnessError(
                  "unsafe",
                  "Ambient witnessing requires at least one computer-policy root.",
                ),
              ),
        ),
      )

    const canonicalPath = (input: {
      readonly candidate: string
      readonly roots: ReadonlyArray<string>
    }) =>
      Effect.gen(function* () {
        const linked = yield* Effect.match(
          fileSystem.readLink(input.candidate),
          { onFailure: () => false, onSuccess: () => true },
        )
        if (linked) {
          return yield* Effect.fail(
            witnessError(
              "unsafe",
              "Ambient witness candidates may not be symbolic links.",
            ),
          )
        }
        const canonical = yield* fileSystem.realPath(input.candidate)
        if (!input.roots.some((root) => isContained(path, root, canonical))) {
          return yield* Effect.fail(
            witnessError(
              "unsafe",
              "Ambient witness candidate escaped computer-policy roots.",
            ),
          )
        }
        return canonical
      }).pipe(
        Effect.mapError((cause) =>
          cause instanceof RuntimePackAmbientWitnessError
            ? cause
            : witnessError(
                "missing",
                "Ambient witness candidate is unavailable.",
                cause,
              ),
        ),
      )

    const hashClosure = (input: {
      readonly closureId: string
      readonly root: string
      readonly kind: "file" | "tree"
      readonly maximumFiles: number
      readonly maximumBytes: number
      readonly allowedRoots: ReadonlyArray<string>
    }) =>
      Effect.gen(function* () {
        const root = yield* canonicalPath({
          candidate: input.root,
          roots: input.allowedRoots,
        })
        const files: Array<{
          closureId: string
          relativePath: string
          absolutePath: string
          sha256: `sha256:${string}`
          bytes: number
          mode: number
        }> = []
        let totalBytes = 0
        const caseFolded = new Set<string>()
        const symlinkTargets = new Map<
          string,
          { readonly fingerprint: `sha256:${string}`; readonly bytes: number }
        >()
        const visit = (
          current: string,
        ): Effect.Effect<void, RuntimePackAmbientWitnessError> =>
          Effect.gen(function* () {
            const linkTarget = yield* Effect.match(
              fileSystem.readLink(current),
              {
                onFailure: () => null,
                onSuccess: (value) => value,
              },
            )
            if (linkTarget !== null) {
              const target = yield* fileSystem.realPath(current)
              if (
                !input.allowedRoots.some(
                  (allowedRoot) =>
                    target === allowedRoot ||
                    target.startsWith(`${allowedRoot}${path.sep}`),
                )
              ) {
                return yield* Effect.fail(
                  witnessError(
                    "unsafe",
                    "Ambient witness closure symlink escaped computer-policy roots.",
                  ),
                )
              }
              const targetStat = yield* fileSystem.stat(target)
              if (
                targetStat.type !== "File" ||
                (targetStat.mode & 0o002) !== 0
              ) {
                return yield* Effect.fail(
                  witnessError(
                    "unsafe",
                    "Ambient witness closure symlink does not resolve to a safe regular file.",
                  ),
                )
              }
              const relativePath = path
                .relative(root, current)
                .replace(/\\/gu, "/")
              const folded = relativePath.toLocaleLowerCase("en-US")
              if (
                !relativePath ||
                relativePath.startsWith("../") ||
                caseFolded.has(folded)
              ) {
                return yield* Effect.fail(
                  witnessError(
                    "unsafe",
                    "Ambient witness closure has an unsafe symlink roster.",
                  ),
                )
              }
              caseFolded.add(folded)
              let targetIdentity = symlinkTargets.get(target)
              if (!targetIdentity) {
                const targetBytes = yield* fileSystem.readFile(target)
                targetIdentity = {
                  fingerprint: bytesFingerprint(targetBytes),
                  bytes: targetBytes.byteLength,
                }
                symlinkTargets.set(target, targetIdentity)
                totalBytes += targetIdentity.bytes
              }
              const linkBytes = Buffer.byteLength(linkTarget)
              totalBytes += linkBytes
              files.push({
                closureId: input.closureId,
                relativePath,
                absolutePath: current,
                sha256: bytesFingerprint(
                  Buffer.from(
                    sharedCanonicalJson([
                      "symlink",
                      linkTarget,
                      targetIdentity.fingerprint,
                    ]),
                  ),
                ),
                bytes: linkBytes,
                mode: targetStat.mode & 0o777,
              })
              if (
                files.length > input.maximumFiles ||
                totalBytes > input.maximumBytes
              ) {
                return yield* Effect.fail(
                  witnessError(
                    "unwitnessable",
                    `Ambient witness closure exceeds provision-declared bounds (${files.length}/${input.maximumFiles} files, ${totalBytes}/${input.maximumBytes} bytes).`,
                  ),
                )
              }
              return yield* Effect.void
            }
            const canonical = yield* canonicalPath({
              candidate: current,
              roots: input.allowedRoots,
            })
            const stat = yield* fileSystem.stat(canonical)
            if ((stat.mode & 0o002) !== 0) {
              return yield* Effect.fail(
                witnessError(
                  "unsafe",
                  "Ambient witness closure contains world-writable content.",
                ),
              )
            }
            if (stat.type === "File") {
              const relativePath =
                canonical === root
                  ? path.basename(canonical)
                  : path.relative(root, canonical).replace(/\\/gu, "/")
              const folded = relativePath.toLocaleLowerCase("en-US")
              if (caseFolded.has(folded)) {
                return yield* Effect.fail(
                  witnessError(
                    "unsafe",
                    "Ambient witness closure has a case-colliding file roster.",
                  ),
                )
              }
              caseFolded.add(folded)
              const bytes = yield* fileSystem.readFile(canonical)
              totalBytes += bytes.byteLength
              files.push({
                closureId: input.closureId,
                relativePath,
                absolutePath: canonical,
                sha256: bytesFingerprint(bytes),
                bytes: bytes.byteLength,
                mode: stat.mode & 0o777,
              })
              if (
                files.length > input.maximumFiles ||
                totalBytes > input.maximumBytes
              ) {
                return yield* Effect.fail(
                  witnessError(
                    "unwitnessable",
                    `Ambient witness closure exceeds provision-declared bounds (${files.length}/${input.maximumFiles} files, ${totalBytes}/${input.maximumBytes} bytes).`,
                  ),
                )
              }
              return yield* Effect.void
            }
            if (stat.type !== "Directory" || input.kind !== "tree") {
              return yield* Effect.fail(
                witnessError(
                  "unsafe",
                  "Ambient witness closure has an unexpected file type.",
                ),
              )
            }
            for (const entry of (yield* fileSystem.readDirectory(
              canonical,
            )).sort((left, right) => compareCanonicalText(left, right))) {
              yield* visit(path.join(canonical, entry))
            }
            return yield* Effect.void
          }).pipe(
            Effect.mapError((cause) =>
              cause instanceof RuntimePackAmbientWitnessError
                ? cause
                : witnessError(
                    "unsafe",
                    "Ambient witness closure could not be inspected safely.",
                    cause,
                  ),
            ),
          )
        yield* visit(root)
        if (files.length === 0) {
          return yield* Effect.fail(
            witnessError(
              "missing",
              "Ambient witness closure contains no regular files.",
            ),
          )
        }
        return files.sort(
          (left, right) =>
            compareCanonicalText(left.closureId, right.closureId) ||
            compareCanonicalText(left.relativePath, right.relativePath),
        )
      })

    const evaluateCandidate = (input: {
      readonly request: RuntimePackAmbientWitnessRequest
      readonly provision: AdmittedRuntimePackProvision
      readonly witness: RuntimePackAmbientWitness
      readonly candidate: RuntimePackAmbientProbeCandidate
      readonly allowedRoots: ReadonlyArray<string>
      readonly observedAt: string
    }) =>
      Effect.gen(function* () {
        if (
          input.candidate.versionOutput.length > 8_192 ||
          input.candidate.candidateIdentity.length > 512 ||
          input.candidate.provenanceIdentity.length > 2_048
        ) {
          return yield* Effect.fail(
            witnessError(
              "unwitnessable",
              "Ambient probe returned unbounded identity or version output.",
            ),
          )
        }
        const version = parseVersion(
          input.candidate.versionOutput,
          input.witness.versionCommand.outputPattern,
        )
        if (
          version === null ||
          !acceptsVersion(version, input.provision, input.witness)
        ) {
          return yield* Effect.fail(
            witnessError(
              "incompatible",
              `Ambient candidate does not satisfy ${input.provision.packId}@${input.witness.versionPolicy === "minimum" ? ">=" : ""}${input.provision.version}.`,
            ),
          )
        }
        if (
          !input.witness.provenanceClasses.includes(
            input.candidate.provenanceClass,
          )
        ) {
          return yield* Effect.fail(
            witnessError(
              "unsafe",
              "Ambient candidate provenance is not admitted by the provision.",
            ),
          )
        }
        const requiredEntrypoints = [
          ...input.witness.requiredEntrypoints,
        ].sort()
        const candidateEntrypoints = [...input.candidate.entrypoints].sort(
          (left, right) => compareCanonicalText(left.name, right.name),
        )
        if (
          canonicalJson(candidateEntrypoints.map(({ name }) => name)) !==
          canonicalJson(requiredEntrypoints)
        ) {
          return yield* Effect.fail(
            witnessError(
              "missing",
              "Ambient candidate entrypoint roster is incomplete or excessive.",
            ),
          )
        }
        const entrypoints = yield* Effect.forEach(
          candidateEntrypoints,
          (entrypoint) =>
            canonicalPath({
              candidate: entrypoint.path,
              roots: input.allowedRoots,
            }).pipe(
              Effect.map((candidatePath) => ({
                name: entrypoint.name,
                path: candidatePath,
              })),
            ),
          { concurrency: "unbounded" },
        )
        const environment: Record<string, string> = {}
        for (const name of input.witness.requiredEnvironment) {
          const value = input.candidate.environment[name]
          if (
            value === undefined ||
            value.includes("\0") ||
            value.length > 8_192
          ) {
            return yield* Effect.fail(
              witnessError(
                "missing",
                `Ambient candidate lacks required environment ${name}.`,
              ),
            )
          }
          environment[name] = value
        }
        const closures = new Map(
          input.candidate.closures.map((closure) => [
            closure.closureId,
            closure,
          ]),
        )
        if (
          closures.size !== input.candidate.closures.length ||
          closures.size !== input.witness.closureRequirements.length
        ) {
          return yield* Effect.fail(
            witnessError(
              "missing",
              "Ambient candidate closure roster is incomplete or excessive.",
            ),
          )
        }
        const closureGroups = yield* Effect.forEach(
          input.witness.closureRequirements,
          (requirement) =>
            Effect.gen(function* () {
              const closure = closures.get(requirement.closureId)
              if (!closure) {
                return yield* Effect.fail(
                  witnessError(
                    "missing",
                    `Ambient candidate lacks closure ${requirement.closureId}.`,
                  ),
                )
              }
              const entrypoint = entrypoints.find(
                ({ name }) => name === requirement.source.entrypointName,
              )
              if (!entrypoint) {
                return yield* Effect.fail(
                  witnessError(
                    "missing",
                    `Ambient closure ${requirement.closureId} lacks its entrypoint.`,
                  ),
                )
              }
              if (
                requirement.source.kind === "entrypoint" &&
                (yield* fileSystem.realPath(closure.path)) !== entrypoint.path
              ) {
                return yield* Effect.fail(
                  witnessError(
                    "unsafe",
                    `Ambient closure ${requirement.closureId} does not bind its declared entrypoint.`,
                  ),
                )
              }
              if (requirement.source.kind === "command-output") {
                const output = closure.commandOutput
                if (output === undefined || output.length > 8_192) {
                  return yield* Effect.fail(
                    witnessError(
                      "unwitnessable",
                      `Ambient closure ${requirement.closureId} lacks bounded command output.`,
                    ),
                  )
                }
                const outputPath = yield* resolveRuntimePackAmbientClosurePath({
                  source: requirement.source,
                  commandOutput: output,
                  allowedRoots: input.allowedRoots,
                }).pipe(
                  Effect.provideService(FileSystem, fileSystem),
                  Effect.provideService(Path, path),
                  Effect.mapError((cause) =>
                    witnessError(cause.code, cause.message, cause),
                  ),
                )
                if (
                  !outputPath ||
                  (yield* fileSystem.realPath(outputPath)) !==
                    (yield* fileSystem.realPath(closure.path))
                ) {
                  return yield* Effect.fail(
                    witnessError(
                      "unsafe",
                      `Ambient closure ${requirement.closureId} command output changed identity.`,
                    ),
                  )
                }
              }
              const files = yield* hashClosure({
                closureId: requirement.closureId,
                root: closure.path,
                kind: requirement.kind,
                maximumFiles: requirement.maximumFiles,
                maximumBytes: requirement.maximumBytes,
                allowedRoots: input.allowedRoots,
              })
              return {
                closureId: requirement.closureId,
                rootPathFingerprint: fingerprint(
                  yield* fileSystem.realPath(closure.path),
                ),
                files,
              }
            }),
          { concurrency: 1 },
        )
        const closureFiles = closureGroups.flatMap(({ files }) => files)
        const closureFingerprint = fingerprint(
          closureGroups.map(({ closureId, rootPathFingerprint, files }) => ({
            closureId,
            rootPathFingerprint,
            files: files.map(({ relativePath, sha256, bytes, mode }) => ({
              relativePath,
              sha256,
              bytes,
              mode,
            })),
          })),
        )
        const witnessed = {
          schemaVersion: RUNTIME_PACK_PRIVATE_WITNESS_SCHEMA_VERSION,
          selectedComputerId: input.request.selectedComputerId,
          packId: input.provision.packId,
          version: input.provision.version,
          ...(input.witness.versionPolicy === "minimum"
            ? { observedVersion: version }
            : {}),
          provisionFingerprint: yield* Schema.decodeUnknownEffect(Sha256Schema)(
            input.provision.provisionFingerprint,
          ),
          witnessSpecId: input.witness.witnessId,
          closureFingerprint,
          candidateIdentity: input.candidate.candidateIdentity,
          provenanceClass: input.candidate.provenanceClass,
          provenanceIdentity: input.candidate.provenanceIdentity,
          entrypoints,
          closureFiles,
          environment,
          allowedRoots: input.allowedRoots,
        }
        const witnessFingerprint = fingerprint({
          witnessSpec: input.witness,
          witnessed,
        })
        return {
          ...witnessed,
          privateRealizationRef: privateReference(witnessFingerprint),
          witnessFingerprint,
          observedAt: input.observedAt,
        } satisfies RuntimePackPrivateAmbientWitness
      }).pipe(
        Effect.mapError((cause) =>
          cause instanceof RuntimePackAmbientWitnessError
            ? cause
            : witnessError(
                "unsafe",
                "Ambient candidate validation failed closed.",
                cause,
              ),
        ),
      )

    const evaluate = (request: RuntimePackAmbientWitnessRequest) =>
      Effect.gen(function* () {
        const provision = yield* decodeAdmittedRuntimePackProvision(
          request.provision,
        ).pipe(
          Effect.mapError((cause) =>
            witnessError(
              "invalid_provision",
              "Ambient witnessing requires a strict admitted provision.",
              cause,
            ),
          ),
        )
        if (provision.revoked) {
          return yield* Effect.fail(
            witnessError(
              "revoked",
              `Provision ${provision.packId} is revoked.`,
            ),
          )
        }
        const allowedRoots = yield* canonicalAllowedRoots(request.allowedRoots)
        if (provision.ambientWitnesses.length === 0) {
          return yield* Effect.fail(
            witnessError(
              "missing",
              `Provision ${provision.packId} has no ambient witness specification.`,
            ),
          )
        }
        const successes: RuntimePackPrivateAmbientWitness[] = []
        const failures: RuntimePackAmbientWitnessError[] = []
        for (const witness of provision.ambientWitnesses) {
          const candidates = yield* probe
            .discover({
              selectedComputerId: request.selectedComputerId,
              packId: provision.packId,
              witness,
              allowedRoots,
              maximumCandidates: 16,
              maximumOutputBytes: 8_192,
              timeoutMilliseconds: 5_000,
            })
            .pipe(
              Effect.mapError((cause) =>
                witnessError(
                  cause.code === "unsafe" ? "unsafe" : "unwitnessable",
                  cause.message,
                  cause,
                ),
              ),
            )
          if (candidates.length > 16) {
            return yield* Effect.fail(
              witnessError(
                "unwitnessable",
                "Ambient probe exceeded its candidate bound.",
              ),
            )
          }
          for (const candidate of candidates) {
            const result = yield* evaluateCandidate({
              request,
              provision,
              witness,
              candidate,
              allowedRoots,
              observedAt: new Date().toISOString(),
            }).pipe(
              Effect.map((value) => ({ ok: true as const, value })),
              Effect.catch((error) =>
                Effect.succeed({ ok: false as const, error }),
              ),
            )
            if (result.ok) successes.push(result.value)
            else failures.push(result.error)
          }
        }
        const selected = successes.sort((left, right) =>
          compareCanonicalText(
            left.witnessFingerprint,
            right.witnessFingerprint,
          ),
        )[0]
        if (!selected) {
          return yield* Effect.fail(
            failures.sort((left, right) =>
              compareCanonicalText(left.code, right.code),
            )[0] ??
              witnessError(
                "missing",
                `No ambient candidate was found for ${provision.packId}.`,
              ),
          )
        }
        return selected
      })

    const persist = (witness: RuntimePackPrivateAmbientWitness) => {
      const summary = {
        schemaVersion: "outer.runtime-pack-witness-summary.v1",
        selectedComputerId: witness.selectedComputerId,
        packId: witness.packId,
        version: witness.version,
        ...(witness.observedVersion === undefined
          ? {}
          : { observedVersion: witness.observedVersion }),
        provisionFingerprint: witness.provisionFingerprint,
        witnessSpecId: witness.witnessSpecId,
        witnessFingerprint: witness.witnessFingerprint,
        closureFingerprint: witness.closureFingerprint,
        entrypoints: witness.entrypoints.map(({ name }) => name),
        provenanceClass: witness.provenanceClass,
        requiredEnvironment: Object.keys(witness.environment).sort(),
        observedAt: witness.observedAt,
      }
      return repository
        .persistAmbientWitness({
          witnessId: witness.privateRealizationRef,
          selectedComputerId: witness.selectedComputerId,
          packId: witness.packId,
          provisionFingerprint: witness.provisionFingerprint,
          witnessSpecId: witness.witnessSpecId,
          witnessFingerprint: witness.witnessFingerprint,
          closureFingerprint: witness.closureFingerprint,
          state: "valid",
          summaryJson: canonicalJson(summary),
          privatePayloadJson: canonicalJson(witness),
          observedAt: witness.observedAt,
          validatedAt: witness.observedAt,
        } satisfies RuntimePackStoredAmbientWitness)
        .pipe(
          Effect.mapError((cause) =>
            witnessError(
              "storage_failed",
              "Ambient witness could not be persisted.",
              cause,
            ),
          ),
          Effect.as(resolutionFromPrivate(witness)),
        )
    }

    const witness = (request: RuntimePackAmbientWitnessRequest) =>
      semaphore.withPermit(evaluate(request).pipe(Effect.flatMap(persist)))

    const decodedWitnesses = new WeakMap<
      RuntimePackStoredAmbientWitness,
      RuntimePackPrivateAmbientWitness
    >()
    const loadPrivateWitness = (privateRealizationRef: string) =>
      storage(
        repository.loadAmbientWitness(privateRealizationRef),
        "Ambient witness could not be loaded for revalidation.",
      ).pipe(
        Effect.flatMap((stored) => {
          const known = decodedWitnesses.get(stored)
          return known !== undefined
            ? Effect.succeed(known)
            : Schema.decodeUnknownEffect(
                Schema.fromJsonString(RuntimePackPrivateAmbientWitnessSchema),
                {
                  onExcessProperty: "error",
                },
              )(stored.privatePayloadJson).pipe(
                Effect.tap((decoded) =>
                  Effect.sync(() => decodedWitnesses.set(stored, decoded)),
                ),
                Effect.mapError((cause) =>
                  witnessError(
                    "storage_failed",
                    "Private ambient witness state is malformed.",
                    cause,
                  ),
                ),
              )
        }),
      )

    const revalidateUnlocked = (
      request: RuntimePackAmbientWitnessRequest & {
        readonly privateRealizationRef: string
      },
    ) =>
      Effect.sync(() =>
        revalidatedStamps.delete(request.privateRealizationRef),
      ).pipe(
        Effect.andThen(loadPrivateWitness(request.privateRealizationRef)),
        Effect.flatMap((previous) =>
          previous.selectedComputerId !== request.selectedComputerId ||
          previous.provisionFingerprint !==
            request.provision.provisionFingerprint
            ? Effect.fail(
                witnessError(
                  "changed",
                  "Ambient witness computer or provision identity changed.",
                ),
              )
            : evaluate(request).pipe(
                Effect.flatMap((current) =>
                  current.witnessFingerprint === previous.witnessFingerprint
                    ? repository
                        .setAmbientWitnessState({
                          witnessId: previous.privateRealizationRef,
                          state: "valid",
                          validatedAt: new Date().toISOString(),
                        })
                        .pipe(
                          Effect.mapError((cause) =>
                            witnessError(
                              "storage_failed",
                              "Ambient witness validation time could not be persisted.",
                              cause,
                            ),
                          ),
                          Effect.as(current),
                        )
                    : repository
                        .setAmbientWitnessState({
                          witnessId: previous.privateRealizationRef,
                          state: "changed",
                          validatedAt: new Date().toISOString(),
                        })
                        .pipe(
                          Effect.ignore,
                          Effect.andThen(
                            Effect.fail(
                              witnessError(
                                "changed",
                                "Ambient witness identity changed before redemption.",
                              ),
                            ),
                          ),
                        ),
                ),
              ),
        ),
      )

    const revalidate: RuntimePackAmbientWitnessServiceApi["revalidate"] = (
      request,
    ) =>
      semaphore.withPermit(
        revalidateUnlocked(request).pipe(Effect.map(resolutionFromPrivate)),
      )

    const resolveClosureMember: NonNullable<
      RuntimePackAmbientWitnessServiceApi["resolveClosureMember"]
    > = (request) =>
      semaphore.withPermit(
        Effect.gen(function* () {
          const selector = yield* Schema.decodeUnknownEffect(
            RuntimePackWitnessedClosureMemberSelectorSchema,
          )({
            closureId: request.closureId,
            relativePath: request.relativePath,
          }).pipe(
            Effect.mapError((cause) =>
              witnessError(
                "unsafe",
                "Ambient closure member selector is malformed.",
                cause,
              ),
            ),
          )
          const previous = yield* loadPrivateWitness(
            request.privateRealizationRef,
          )
          const current = yield* revalidateUnlocked({
            selectedComputerId: request.selectedComputerId,
            provision: request.provision,
            privateRealizationRef: request.privateRealizationRef,
            allowedRoots: previous.allowedRoots,
          })
          if (
            current.privateRealizationRef !== request.privateRealizationRef ||
            canonicalJson(current.closureFiles) !==
              canonicalJson(previous.closureFiles)
          )
            return yield* Effect.fail(
              witnessError(
                "changed",
                "Ambient closure member roster or private paths changed after admission.",
              ),
            )
          const matches = current.closureFiles.filter(
            (member) =>
              member.closureId === selector.closureId &&
              member.relativePath === selector.relativePath,
          )
          if (matches.length !== 1)
            return yield* Effect.fail(
              witnessError(
                "missing",
                "Ambient witness does not contain the exact requested closure member.",
              ),
            )
          const member = matches[0]!
          const command = yield* fileSystem.realPath(member.absolutePath)
          const roots = yield* canonicalAllowedRoots(current.allowedRoots)
          if (!roots.some((root) => isContained(path, root, command)))
            return yield* Effect.fail(
              witnessError(
                "unsafe",
                "Ambient closure member escaped its witnessed policy roots.",
              ),
            )
          const linkTarget = yield* Effect.match(
            fileSystem.readLink(member.absolutePath),
            { onFailure: () => null, onSuccess: (value) => value },
          )
          const info = yield* fileSystem.stat(command)
          if (
            info.type !== "File" ||
            (info.mode & 0o111) === 0 ||
            (info.mode & 0o002) !== 0
          )
            return yield* Effect.fail(
              witnessError(
                "unsafe",
                "Ambient closure member is not a safe executable file.",
              ),
            )
          const bytes = yield* fileSystem.readFile(command)
          const sha256 = bytesFingerprint(bytes)
          if (linkTarget !== null) {
            const matchesTarget = (
              candidate: RuntimePackPrivateAmbientWitness["closureFiles"][number],
            ) =>
              candidate.absolutePath === command &&
              candidate.sha256 === sha256 &&
              candidate.bytes === bytes.byteLength &&
              candidate.mode === (info.mode & 0o777)
            if (
              path.resolve(path.dirname(member.absolutePath), linkTarget) !==
                command ||
              !previous.closureFiles.some(matchesTarget) ||
              !current.closureFiles.some(matchesTarget)
            )
              return yield* Effect.fail(
                witnessError(
                  "unsafe",
                  "Ambient helper symlink must directly target an exact witnessed regular closure member.",
                ),
              )
          }
          const memberDigest =
            linkTarget === null
              ? sha256
              : bytesFingerprint(
                  Buffer.from(
                    sharedCanonicalJson(["symlink", linkTarget, sha256]),
                  ),
                )
          const memberBytes =
            linkTarget === null
              ? bytes.byteLength
              : Buffer.byteLength(linkTarget)
          if (
            memberDigest !== member.sha256 ||
            memberBytes !== member.bytes ||
            (info.mode & 0o777) !== member.mode ||
            (linkTarget === null && command !== member.absolutePath)
          )
            return yield* Effect.fail(
              witnessError(
                "changed",
                "Ambient closure member changed after full witness revalidation.",
              ),
            )
          return {
            command,
            sha256,
            bytes: bytes.byteLength,
            mode: info.mode & 0o777,
            closureId: member.closureId,
            relativePath: member.relativePath,
            witnessedMemberDigest: member.sha256,
            witnessFingerprint: current.witnessFingerprint,
            closureFingerprint: current.closureFingerprint,
          }
        }).pipe(
          Effect.mapError((cause) =>
            cause instanceof RuntimePackAmbientWitnessError
              ? cause
              : witnessError(
                  "changed",
                  "Ambient closure member could not be revalidated.",
                  cause,
                ),
          ),
        ),
      )

    const witnessStamps = (witness: RuntimePackPrivateAmbientWitness) =>
      Effect.try(() =>
        [
          ...new Set([
            ...witness.entrypoints.map((entrypoint) => entrypoint.path),
            ...witness.closureFiles.flatMap((member) => [
              member.absolutePath,
              path.dirname(member.absolutePath),
            ]),
          ]),
        ]
          .sort()
          .map((entry) => {
            const info = lstatSync(entry)
            const base = `${entry}\0${info.dev}:${info.ino}:${info.mode}:${info.nlink}:${info.size}:${info.mtimeMs}:${info.ctimeMs}`
            if (!info.isSymbolicLink()) return base
            const targetLink = readlinkSync(entry)
            const targetInfo = statSync(entry)
            return `${base}\0link:${targetLink}\0${targetInfo.dev}:${targetInfo.ino}:${targetInfo.mode}:${targetInfo.nlink}:${targetInfo.size}:${targetInfo.mtimeMs}:${targetInfo.ctimeMs}`
          })
          .join("\n"),
      ).pipe(Effect.orElseSucceed(() => null))

    const resolvePrivate: RuntimePackAmbientWitnessServiceApi["resolvePrivate"] =
      (request) =>
        semaphore.withPermit(
          Effect.gen(function* () {
            const previous = yield* loadPrivateWitness(
              request.privateRealizationRef,
            )
            const stamped = yield* witnessStamps(previous)
            if (
              stamped === null ||
              revalidatedStamps.get(request.privateRealizationRef) !==
                stamped ||
              previous.selectedComputerId !== request.selectedComputerId ||
              previous.provisionFingerprint !==
                request.provision.provisionFingerprint
            ) {
              yield* revalidateUnlocked({
                selectedComputerId: request.selectedComputerId,
                provision: request.provision,
                privateRealizationRef: request.privateRealizationRef,
                allowedRoots: previous.allowedRoots,
              })
              if (
                stamped !== null &&
                (yield* witnessStamps(previous)) === stamped
              )
                revalidatedStamps.set(request.privateRealizationRef, stamped)
            }
            const entrypoint = previous.entrypoints.find(
              (candidate) => candidate.name === request.entrypoint,
            )
            if (!entrypoint) {
              return yield* Effect.fail(
                witnessError(
                  "missing",
                  `Ambient witness does not authorize entrypoint ${request.entrypoint}.`,
                ),
              )
            }
            const command = yield* fileSystem.realPath(entrypoint.path)
            const allowedRoots = yield* canonicalAllowedRoots(
              previous.allowedRoots,
            )
            if (
              command !== entrypoint.path ||
              !allowedRoots.some(
                (root) =>
                  command === root || command.startsWith(`${root}${path.sep}`),
              )
            ) {
              return yield* Effect.fail(
                witnessError(
                  "changed",
                  "Ambient entrypoint changed identity before redemption.",
                ),
              )
            }
            const info = yield* fileSystem.stat(command)
            if (info.type !== "File") {
              return yield* Effect.fail(
                witnessError(
                  "unsafe",
                  "Ambient entrypoint is not a regular file.",
                ),
              )
            }
            return {
              command,
              environment: previous.environment,
              witnessFingerprint: previous.witnessFingerprint,
            }
          }).pipe(
            Effect.mapError((cause) =>
              cause instanceof RuntimePackAmbientWitnessError
                ? cause
                : witnessError(
                    "changed",
                    "Ambient entrypoint could not be revalidated at redemption.",
                    cause,
                  ),
            ),
          ),
        )

    return RuntimePackAmbientWitnessService.of({
      witness,
      revalidate,
      resolvePrivate,
      resolveClosureMember,
    })
  }),
)
