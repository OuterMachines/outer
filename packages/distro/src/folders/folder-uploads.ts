import { APP_UPLOAD_SCHEMA_VERSION } from "@outer/gate/contracts/apps"
import { peerGapSentence } from "#outer/fleet/peer-protocol"
import { personRef } from "@outer/gate/contracts/context-identity"
import {
  FOLDER_PACK_FILE_NAME,
  FOLDER_PACK_MEDIA_TYPE,
  FOLDER_UPLOAD_PEER_PATH,
  FOLDER_UPLOAD_SCHEMA_VERSION,
  type FolderUploadAnswer,
  type FolderUploadPeerRequest,
  FolderUploadPeerRequestSchema,
  type FolderUploadStep,
  folderMentionHandle,
} from "@outer/gate/contracts/folder-upload"
import { ACCOUNT_SPACE_SLUG } from "@outer/gate/contracts/space-rules"
import {
  type SpaceFolderId,
  SpaceFolderIdSchema,
  SpaceFolderSpaceIdSchema,
} from "@outer/gate/contracts/space-folders"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { canonicalJson } from "@outer/utils/canonical-json"
import { Clock, Effect, FileSystem, Option, Path, Result, Schema } from "effect"
import {
  type PairedUploadAuthority,
  PairedUploadConflictError,
  PairedUploadNotFoundError,
  PairedUploadPolicyError,
  PairedUploadService,
} from "#outer/apps/paired-upload-service"
import { ContentObjects } from "#outer/content-objects/content-objects"
import { outerContentCollections } from "#outer/database/content-mention-schema"
import { outerAccountFolderPreparations } from "#outer/database/space-folder-schema"
import {
  askComputer,
  pairedComputerOf,
} from "#outer/fleet/computer-peer-request"
import { LocalComputerIdentity } from "#outer/computers/local-computer-identity"
import {
  folderUploadFolder,
  unpackFolderPack,
} from "#outer/folders/folder-pack"
import { NativeManagedFileTreeKindMetadata } from "#outer/folders/kind-registry"
import { SpaceFolderRepository } from "#outer/folders/repository"
import { makeKeyedPermits } from "#outer/fleet/keyed-permits"
import { OuterSpacesRepository } from "#outer/spaces/repository"
import { AccountAuthority } from "#outer/users/account-authority"
import { AccountFolderCreationSchema } from "#outer/users/account-folders"

const FOLDER_UPLOAD_CONNECTION_ID = "folder-upload"
const RELAYED_STEP_WAIT = "2 minutes"
const RELAYED_CREATE_WAIT = "30 minutes"

type Refusal = Extract<FolderUploadAnswer, { kind: "refused" }>
type CreateStep = Extract<FolderUploadStep, { step: "create" }>

const refusal = (code: Refusal["code"], message: string): Refusal => ({
  kind: "refused",
  code,
  message,
})

function uploadRefusal(
  failure:
    | PairedUploadConflictError
    | PairedUploadNotFoundError
    | PairedUploadPolicyError,
): Refusal {
  if (failure instanceof PairedUploadNotFoundError)
    return refusal(
      "not_found",
      "This upload is no longer on that computer. Choose the files again.",
    )
  return refusal(failure.code, failure.message)
}

const uploadAnswer = <E extends Parameters<typeof uploadRefusal>[0]>(
  effect: Effect.Effect<
    Extract<FolderUploadAnswer, { kind: "status" }>["status"],
    E
  >,
) =>
  effect.pipe(
    Effect.map((status): FolderUploadAnswer => ({ kind: "status", status })),
    Effect.catch((failure) => Effect.succeed(uploadRefusal(failure))),
  )

function accountAuthority(personId: string) {
  return Effect.gen(function* () {
    const owner = personRef(personId)
    const account = yield* (yield* OuterSpacesRepository)
      .getUserSpace(owner, ACCOUNT_SPACE_SLUG)
      .pipe(Effect.orElseSucceed(() => null))
    if (account === null) return Option.none<PairedUploadAuthority>()
    return Option.some<PairedUploadAuthority>({
      personId,
      ownerPrincipal: owner,
      connectionId: FOLDER_UPLOAD_CONNECTION_ID,
      approvedSpaceIds: new Set([account.id]),
    })
  })
}

const uploadEvidenceId = (uploadId: string) => `app-upload:${uploadId}`

function uploadedDefinition(input: {
  readonly uploadId: string
  readonly step: CreateStep
  readonly mentionHandle: string
}) {
  return Schema.decodeUnknownEffect(AccountFolderCreationSchema)({
    displayName: input.step.displayName,
    mentionHandle: input.mentionHandle,
    family: NativeManagedFileTreeKindMetadata.family,
    kindId: NativeManagedFileTreeKindMetadata.kindId,
    descriptorSchemaVersion:
      NativeManagedFileTreeKindMetadata.descriptorSchemaVersion,
    descriptor: {
      initialState: {
        kind: "imported",
        importEvidenceId: uploadEvidenceId(input.uploadId),
      },
    },
    boundaryRequirement: null,
    credentialBinding: null,
    upload: {
      uploadId: input.uploadId,
      contentSha256: input.step.contentSha256,
    },
  })
}

const PreparedUploadSchema = Schema.Struct({
  displayName: Schema.String,
  upload: Schema.optional(
    Schema.Struct({ uploadId: Schema.String, contentSha256: Schema.String }),
  ),
})
const decodePreparedUpload = Schema.decodeUnknownOption(
  Schema.fromJsonString(PreparedUploadSchema),
)

const ImportedSchema = Schema.Struct({
  initialState: Schema.Struct({
    kind: Schema.Literal("imported"),
    importEvidenceId: Schema.String,
  }),
})
const decodeImported = Schema.decodeUnknownOption(ImportedSchema)

type EarlierCreate =
  | {
      readonly kind: "preparing" | "failed"
      readonly folderId: SpaceFolderId
      readonly displayName: string
      readonly message: string | null
    }
  | {
      readonly kind: "registered"
      readonly folderId: SpaceFolderId
      readonly displayName: string
    }

function earlierCreate(input: {
  readonly personId: string
  readonly uploadId: string
  readonly contentSha256: string
}) {
  return Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const rows = yield* database.db
      .select()
      .from(outerAccountFolderPreparations)
      .all()
    for (const row of rows) {
      const prepared = decodePreparedUpload(row.definitionJson)
      if (
        row.ownerJson !== canonicalJson(personRef(input.personId)) ||
        Option.isNone(prepared) ||
        prepared.value.upload?.uploadId !== input.uploadId ||
        prepared.value.upload.contentSha256 !== input.contentSha256
      )
        continue
      const folderId = yield* Schema.decodeUnknownEffect(SpaceFolderIdSchema)(
        row.folderId,
      )
      return Option.some<EarlierCreate>({
        kind: row.state === "failed" ? "failed" : "preparing",
        folderId,
        displayName: prepared.value.displayName,
        message: row.message,
      })
    }
    const folders = yield* (yield* SpaceFolderRepository).accessible(
      personRef(input.personId),
    )
    const found = folders.find(
      (folder) =>
        folder.status === "active" &&
        folder.kindId === NativeManagedFileTreeKindMetadata.kindId &&
        Option.exists(
          decodeImported(folder.descriptor),
          (descriptor) =>
            descriptor.initialState.importEvidenceId ===
            uploadEvidenceId(input.uploadId),
        ),
    )
    return found === undefined
      ? Option.none<EarlierCreate>()
      : Option.some<EarlierCreate>({
          kind: "registered",
          folderId: found.folderId,
          displayName: found.displayName,
        })
  })
}

function letPackGo(contentAddress: string) {
  return Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const stagedAt = new Date(yield* Clock.currentTimeMillis).toISOString()
    yield* database.db
      .insert(outerContentCollections)
      .values({ address: contentAddress, stagedAt })
      .onConflictDoNothing()
      .run()
  }).pipe(Effect.ignore)
}

function earlierAnswer(earlier: EarlierCreate): FolderUploadAnswer {
  if (earlier.kind === "failed")
    return refusal(
      "not_created",
      earlier.message ??
        `${earlier.displayName} could not be created from the files sent.`,
    )
  return {
    kind: "created",
    folderId: earlier.folderId,
    displayName: earlier.displayName,
    preparing: earlier.kind === "preparing",
  }
}

const createUploadLocks = makeKeyedPermits()

function createHere(input: {
  readonly personId: string
  readonly uploadId: string
  readonly authority: PairedUploadAuthority
  readonly step: CreateStep
}) {
  return createUploadLocks.withPermit(
    input.uploadId,
    Effect.gen(function* () {
      const owner = personRef(input.personId)
      const lookup = {
        personId: input.personId,
        uploadId: input.uploadId,
        contentSha256: input.step.contentSha256,
      }
      const before = yield* earlierCreate(lookup)
      if (Option.isSome(before)) return earlierAnswer(before.value)
      const uploads = yield* PairedUploadService
      const status = yield* uploads
        .status(input.authority, input.uploadId)
        .pipe(Effect.result)
      if (Result.isFailure(status)) return uploadRefusal(status.failure)
      const reference = status.success.reference
      if (status.success.state !== "completed" || reference === undefined)
        return refusal(
          "incomplete",
          "Not every part of the files has arrived yet.",
        )
      if (reference.contentSha256 !== input.step.contentSha256)
        return refusal(
          "content_changed",
          "The files that arrived are not the ones this folder names.",
        )
      const repository = yield* SpaceFolderRepository
      const spaces = [
        ...(input.authority.approvedSpaceIds ?? []),
        ...input.step.attachTo,
      ]
      const listed = yield* Effect.forEach(spaces, (spaceId) =>
        Schema.decodeUnknownEffect(SpaceFolderSpaceIdSchema)(spaceId).pipe(
          Effect.flatMap((id) => repository.list(owner, { spaceId: id })),
          Effect.orElseSucceed(() => []),
        ),
      )
      const taken = [
        ...(yield* repository.accessible(owner)),
        ...listed.flat(),
      ].map((folder) => folder.mentionHandle)
      const decoded = yield* uploadedDefinition({
        uploadId: input.uploadId,
        step: input.step,
        mentionHandle: folderMentionHandle(input.step.displayName, taken),
      }).pipe(Effect.result)
      if (Result.isFailure(decoded))
        return refusal(
          "invalid_upload",
          "The new folder's name could not be used. Choose another name.",
        )
      const path = yield* Path.Path
      const pack = yield* (yield* ContentObjects)
        .file({
          contentAddress: reference.contentSha256,
          byteLength: reference.sizeBytes,
        })
        .pipe(Effect.option)
      if (Option.isNone(pack))
        return refusal(
          "not_found",
          "The files that arrived are no longer on that computer. Send them again.",
        )
      const unpacked = yield* unpackFolderPack({
        pack: pack.value,
        packBytes: reference.sizeBytes,
        target: folderUploadFolder(path, input.uploadId),
      }).pipe(Effect.result)
      if (Result.isFailure(unpacked)) {
        yield* (yield* FileSystem.FileSystem)
          .remove(folderUploadFolder(path, input.uploadId), {
            recursive: true,
            force: true,
          })
          .pipe(Effect.ignore)
        yield* uploads.cancel(input.authority, input.uploadId)
        yield* letPackGo(reference.contentSha256)
        return refusal("invalid_upload", unpacked.failure.message)
      }
      yield* Effect.logInfo("folder_upload.unpacked", {
        uploadId: input.uploadId,
        ...unpacked.success,
      })
      const performed = yield* AccountAuthority.use((authority) =>
        authority.performFolders({
          owner,
          folders: [
            {
              kind: "create",
              definition: decoded.success,
              attachTo: input.step.attachTo,
            },
          ],
        }),
      ).pipe(Effect.result)
      if (Result.isFailure(performed)) {
        yield* (yield* FileSystem.FileSystem)
          .remove(folderUploadFolder(path, input.uploadId), {
            recursive: true,
            force: true,
          })
          .pipe(Effect.ignore)
        return refusal("not_created", performed.failure.message)
      }
      yield* uploads.release(input.uploadId)
      yield* letPackGo(reference.contentSha256)
      const after = yield* earlierCreate(lookup)
      return Option.isSome(after)
        ? earlierAnswer(after.value)
        : refusal(
            "not_created",
            `${decoded.success.displayName} was sent, but this computer did not record the new folder.`,
          )
    }),
  )
}

function folderUploadStepHere(input: {
  readonly personId: string
  readonly uploadId: string
  readonly step: FolderUploadStep
}) {
  return Effect.gen(function* () {
    const found = yield* accountAuthority(input.personId)
    if (Option.isNone(found))
      return refusal(
        "space_forbidden",
        "This computer does not hold your account yet, so it cannot keep a folder for you.",
      )
    const authority = found.value
    const uploads = yield* PairedUploadService
    const { step } = input
    switch (step.step) {
      case "start":
        return yield* uploadAnswer(
          uploads.startInSpace(authority, input.uploadId, {
            schemaVersion: APP_UPLOAD_SCHEMA_VERSION,
            spaceId: [...(authority.approvedSpaceIds ?? [])][0] ?? "",
            fileName: FOLDER_PACK_FILE_NAME,
            mediaType: FOLDER_PACK_MEDIA_TYPE,
            sizeBytes: step.sizeBytes,
          }),
        )
      case "status":
        return yield* uploadAnswer(uploads.status(authority, input.uploadId))
      case "append":
        return yield* uploadAnswer(
          uploads.append(authority, input.uploadId, step.chunk),
        )
      case "complete":
        return yield* uploadAnswer(
          uploads.complete(authority, input.uploadId, {
            schemaVersion: APP_UPLOAD_SCHEMA_VERSION,
            ...(step.expectedContentSha256 === undefined
              ? {}
              : { expectedContentSha256: step.expectedContentSha256 }),
          }),
        )
      case "cancel":
        yield* uploads.cancel(authority, input.uploadId)
        return { kind: "cancelled" } satisfies FolderUploadAnswer
      default:
        return yield* createHere({
          personId: input.personId,
          uploadId: input.uploadId,
          authority,
          step,
        })
    }
  })
}

export function answerFolderUploadFromPeer(input: {
  readonly personId: string
  readonly request: FolderUploadPeerRequest
}) {
  if (input.request.person.contextIdentityId !== input.personId)
    return Effect.succeed(
      refusal(
        "not_found",
        "A computer passes on only its own person's uploads.",
      ),
    )
  return folderUploadStepHere({
    personId: input.personId,
    uploadId: input.request.uploadId,
    step: input.request.step,
  })
}

export function folderUploadStep(input: {
  readonly personId: string
  readonly computer: string
  readonly uploadId: string
  readonly step: FolderUploadStep
}) {
  return Effect.gen(function* () {
    const here = (yield* (yield* LocalComputerIdentity).current()).computerId
    if (input.computer === here) return yield* folderUploadStepHere(input)
    const pair = yield* pairedComputerOf({
      personId: input.personId,
      computerId: input.computer,
    })
    if (Option.isNone(pair))
      return refusal(
        "not_found",
        "That computer is not one of your paired computers.",
      )
    const computerName = pair.value.peer.displayName
    const gap = peerGapSentence(yield* SqliteGatewayDatabase, {
      computerId: input.computer,
      name: computerName,
    })
    if (gap !== undefined) return refusal("needs_update", gap)
    const person = personRef(input.personId)
    const body = JSON.stringify(
      yield* Schema.encodeEffect(FolderUploadPeerRequestSchema)({
        schemaVersion: FOLDER_UPLOAD_SCHEMA_VERSION,
        person,
        uploadId: input.uploadId,
        step: input.step,
      }),
    )
    return yield* askComputer({
      person,
      computerId: input.computer,
      computerName,
      path: FOLDER_UPLOAD_PEER_PATH,
      body,
      request: "folder-upload.request",
      reply: "folder-upload.reply",
      timeout:
        input.step.step === "create" ? RELAYED_CREATE_WAIT : RELAYED_STEP_WAIT,
    }).pipe(
      Effect.catch((cause) =>
        Effect.succeed(
          refusal(
            cause.callUnknown === true || cause.fieldsUnknown === true
              ? "needs_update"
              : "unreachable",
            cause.message,
          ),
        ),
      ),
    )
  }).pipe(
    Effect.catch(() =>
      Effect.succeed(
        refusal(
          "unreachable",
          "This step of the upload could not be passed to the computer keeping it.",
        ),
      ),
    ),
  )
}
