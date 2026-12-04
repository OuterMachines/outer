import {
  SUBSTRATE_SNAPSHOT_ATTESTATION_FILENAME,
  SUBSTRATE_SNAPSHOT_ATTESTATION_DOMAIN,
  SubstrateSnapshotAttestationPayloadSchema,
  SubstrateSnapshotAttestationSchema,
  SubstrateSnapshotAttestationSourceSchema,
  type SubstrateSnapshotAttestationSource,
  type SubstrateSnapshotAttestation,
  SUBSTRATE_SNAPSHOT_ATTESTATION_SCHEMA_VERSION,
} from "@outer/gate/contracts/substrate-snapshot-attestation"
import { FleetEd25519Verifier } from "@outer/gate/contracts/fleet-fact"
import { Clock, Data, Effect, Schema } from "effect"
import { FileSystem } from "effect/FileSystem"
import { Path } from "effect/Path"
import { CertifiedComputerAuthorLifecycle } from "#outer/fleet/certified-computer-author-lifecycle"
import { FleetFactRepository } from "#outer/fleet/fact-repository"
import { canonicalJson } from "#outer/space-lanes/canonical-json"

export {
  SUBSTRATE_SNAPSHOT_ATTESTATION_FILENAME,
  SubstrateSnapshotAttestationSchema,
  type SubstrateSnapshotAttestationSource,
} from "@outer/gate/contracts/substrate-snapshot-attestation"

export class SubstrateSnapshotAttestationError extends Data.TaggedError(
  "SubstrateSnapshotAttestationError",
)<{
  readonly message: string
}> {}
const refuse = (message: string) =>
  Effect.fail(new SubstrateSnapshotAttestationError({ message }))

function substrateSnapshotAttestationDigest(
  payload: SubstrateSnapshotAttestation["payload"],
) {
  return Effect.gen(function* () {
    const verifier = yield* FleetEd25519Verifier
    const encoded = yield* Schema.encodeEffect(
      SubstrateSnapshotAttestationPayloadSchema,
    )(payload)
    return yield* verifier.sha256(
      new TextEncoder().encode(canonicalJson(encoded)),
    )
  })
}

export function publishSubstrateSnapshotAttestation(input: {
  readonly manifestPath: string
  readonly currentSchemaIdentity: SubstrateSnapshotAttestation["payload"]["currentSchemaIdentity"]
  readonly source: SubstrateSnapshotAttestationSource
}) {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem
    const path = yield* Path
    const verifier = yield* FleetEd25519Verifier
    const facts = yield* FleetFactRepository
    const authors = yield* CertifiedComputerAuthorLifecycle
    const source = yield* Schema.decodeUnknownEffect(
      SubstrateSnapshotAttestationSourceSchema,
    )(input.source)
    const current = yield* facts.resolveCurrentCertifiedComputerAuthor({
      context: source.owner,
      computer: source.computer,
      lawFrontierDigest: source.lawFrontierDigest,
    })
    const at = yield* Clock.currentTimeMillis
    const attestedAt = new Date(at).toISOString()
    const signer = yield* authors.resolveLocalAuthor({
      computer: source.computer,
      lawFrontierDigest: source.lawFrontierDigest,
      issuedAt: attestedAt,
      expiresAt: new Date(at + 1).toISOString(),
      signatureDomain: SUBSTRATE_SNAPSHOT_ATTESTATION_DOMAIN,
    })
    if (canonicalJson(signer.identity) !== canonicalJson(current.identity))
      return yield* refuse(
        "The admitted source certificate changed before snapshot signing.",
      )
    const frontier = yield* facts.resolveFrontier({
      frontierId: current.frontierId,
    })
    if (frontier.gaps.length !== 0)
      return yield* refuse(
        "Snapshot source authority has an incomplete admitted frontier.",
      )
    const manifestSha256 = yield* verifier.sha256(
      yield* fileSystem.readFile(input.manifestPath),
    )
    const payload = yield* Schema.decodeUnknownEffect(
      SubstrateSnapshotAttestationPayloadSchema,
    )({
      schemaVersion: SUBSTRATE_SNAPSHOT_ATTESTATION_SCHEMA_VERSION,
      domain: SUBSTRATE_SNAPSHOT_ATTESTATION_DOMAIN,
      manifestSha256,
      currentSchemaIdentity: input.currentSchemaIdentity,
      source,
      sourceAuthorIdentity: current.identity,
      sourceAuthorFrontier: frontier.frontier,
      admissionClosure: yield* facts.exportAdmissionClosure({
        frontierId: current.frontierId,
      }),
      attestedAt,
    })
    const digest = yield* substrateSnapshotAttestationDigest(payload)
    const signature = yield* signer.signPayloadSha256(digest)
    const attestation = yield* Schema.decodeUnknownEffect(
      SubstrateSnapshotAttestationSchema,
    )({
      payload,
      signature: {
        algorithm: "Ed25519",
        keyId: current.identity.signingKey.keyId,
        signedPayloadSha256: digest,
        signatureMultibase: signature,
      },
    })
    const target = path.join(
      path.dirname(input.manifestPath),
      SUBSTRATE_SNAPSHOT_ATTESTATION_FILENAME,
    )
    const temporaryRoot = yield* fileSystem.makeTempDirectory({
      directory: path.dirname(target),
      prefix: ".snapshot-attestation-",
    })
    yield* Effect.gen(function* () {
      const temporary = path.join(temporaryRoot, "attestation.json")
      yield* fileSystem.writeFileString(
        temporary,
        yield* Schema.encodeEffect(
          Schema.fromJsonString(SubstrateSnapshotAttestationSchema),
        )(attestation),
      )
      const latest = yield* facts.resolveCurrentCertifiedComputerAuthor({
        context: source.owner,
        computer: source.computer,
        lawFrontierDigest: source.lawFrontierDigest,
      })
      if (
        canonicalJson(latest) !== canonicalJson(current) ||
        manifestSha256 !==
          (yield* verifier.sha256(
            yield* fileSystem.readFile(input.manifestPath),
          ))
      )
        return yield* refuse(
          "The source authority or snapshot manifest changed before attestation publication.",
        )
      yield* fileSystem.link(temporary, target)
      return yield* Effect.void
    }).pipe(
      Effect.ensuring(
        fileSystem
          .remove(temporaryRoot, { recursive: true, force: true })
          .pipe(Effect.orDie),
      ),
    )
    return { attestationPath: target, attestation }
  })
}

export function verifySubstrateSnapshotAttestationSignature(input: {
  readonly attestation: SubstrateSnapshotAttestation
  readonly manifestSha256: string
}) {
  return Effect.gen(function* () {
    const verifier = yield* FleetEd25519Verifier
    const attestation = yield* Schema.decodeUnknownEffect(
      SubstrateSnapshotAttestationSchema,
      { onExcessProperty: "error" },
    )(input.attestation)
    const { payload, signature } = attestation
    const digest = yield* substrateSnapshotAttestationDigest(payload)
    if (
      payload.manifestSha256 !== input.manifestSha256 ||
      signature.signedPayloadSha256 !== digest ||
      signature.keyId !== payload.sourceAuthorIdentity.signingKey.keyId ||
      !(yield* verifier.verifyEd25519({
        payload: new TextEncoder().encode(digest),
        publicKeyMultibase:
          payload.sourceAuthorIdentity.signingKey.publicKeyMultibase,
        signature: signature.signatureMultibase,
      }))
    )
      return yield* refuse(
        "Snapshot attestation content or source signature is invalid.",
      )
    return attestation
  })
}
