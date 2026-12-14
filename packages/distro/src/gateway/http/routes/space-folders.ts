import { submitOwnerOperation } from "#outer/folders/volume-owner"
import { listVolumes } from "#outer/folders/volume"
import { VolumeUploadQuery } from "#outer/folders/volume-explorer-write"
import { invalid } from "#outer/folders/volume-errors"
import { VolumeInputSchema } from "@outer/gate/contracts/volume"
import { CommittedFolderFilesInputSchema } from "@outer/gate/contracts/committed-folder-files"
import { committedFolderFiles } from "#outer/folders/committed-files"
import { RECORDS_CHANGED_ACCOUNT_FOLDERS_SUBJECT } from "@outer/gate/contracts/runtime-rpc"
import { announceShownChange } from "#outer/journal/records-admitted"
import {
  personalResources,
  personalFolderContent,
} from "#outer/spaces/shared-rooms/shared-resource-view"
import {
  BoundFolderReadSchema,
  SpaceResourcePlanSchema,
  SpaceResourceProposalSchema,
  SpaceTemplateExportSchema,
  type SpaceResourceFailure,
} from "@outer/gate/contracts/space-resources"
import { SpaceIdSchema } from "@outer/gate/contracts/folder-space"
import { exportSpaceTemplate } from "#outer/spaces/resource-templates"
import { planResources, deployResources } from "#outer/spaces/resource-plans"
import { personRef } from "@outer/gate/contracts/context-identity"
import { forgetDetachedFolderPrewarm } from "#outer/spaces/detached-folder-prewarm"
import { ConfigureFolderCredentialBindingInputSchema } from "@outer/gate/contracts/folder-credential-binding"
import { FolderMirrors } from "#outer/folders/folder-mirrors"
import {
  listFolderFiles,
  mutateFolderFiles,
  readFolderFileContent,
} from "#outer/folders/folder-explorer"
import { RepositoryRouteCredentialAuthority } from "#outer/folders/repository-route-grant-credentials"
import {
  FolderAuthoritySetInputSchema,
  FolderFilesMutateInputSchema,
  FolderMirrorBindInputSchema,
  FolderMirrorInspectInputSchema,
  FolderMirrorSyncInputSchema,
  FolderMirrorUnbindInputSchema,
  FolderMirrorUpdateInputSchema,
  IssueFolderFetchGrantInputSchema,
  FolderCustodyFetchInputSchema,
  FolderDiffArtifactInputSchema,
  SpaceFolderAttachmentInputSchema,
  SpaceFolderError,
  SpaceFolderIdSchema,
  type SpaceFolderId,
  SpaceFolderListInputSchema,
  SpaceFolderMentionLookupInputSchema,
  SpaceFolderMentionRenameInputSchema,
  SpaceFolderReceiptListInputSchema,
  SpaceFolderRegistrationInputSchema,
  SpaceFolderRestrictionInputSchema,
  type SpaceFolderRestriction,
  SpaceFolderRevocationInputSchema,
  SpaceFolderService,
  type SpaceFolderServiceApi,
  SpaceFolderVersionIdSchema,
  TaskFolderBindingProposalSchema,
  TaskFolderBindingRequestSchema,
} from "@outer/gate/contracts/space-folders"
import type { GatewayAuthContext } from "@outer/gate"
import { Effect, Exit, Option, Predicate, Scope, Stream } from "effect"
import { HttpServerResponse } from "effect/http"
import { isPrivateNetworkRequest } from "#outer/gateway/http/fields"
import {
  badRequest,
  forbidden,
  headersFor,
  refusal,
  ok,
  readJsonBody,
  unauthorized,
} from "#outer/gateway/http/responses"
import { decodeRequest } from "#outer/gateway/http/request-decode"
import { standingSpaceIdOf } from "#outer/spaces/designations"
import type {
  GatewayOperationHandlers,
  GatewayRouteInput,
} from "#outer/gateway/http/routes/context"
import { routeParameter } from "#outer/gateway/http/routes/context"

function spaceIdNamer(personId: string) {
  return (named: string) =>
    standingSpaceIdOf(personId, named).pipe(
      Effect.map(Option.getOrElse(() => named)),
    )
}

type SpaceFolderControl = {
  readonly auth: GatewayAuthContext
  readonly folders: SpaceFolderServiceApi
  readonly actor: ReturnType<typeof personRef>
  readonly spaceIdNamed: ReturnType<typeof spaceIdNamer>
}

function notifyFolderChanges(actor: SpaceFolderControl["actor"]) {
  return announceShownChange({
    scope: "person",
    id: actor.contextIdentityId,
    subject: RECORDS_CHANGED_ACCOUNT_FOLDERS_SUBJECT,
  })
}

function notifyFolderRestriction(actor: SpaceFolderControl["actor"]) {
  return (restriction: SpaceFolderRestriction) =>
    Effect.gen(function* () {
      yield* notifyFolderChanges(actor)
      if (
        restriction.subject.kind === "principal" &&
        restriction.subject.principal.kind === "context_identity" &&
        restriction.subject.principal.contextIdentityId !==
          actor.contextIdentityId
      )
        yield* announceShownChange({
          scope: "person",
          id: restriction.subject.principal.contextIdentityId,
          subject: RECORDS_CHANGED_ACCOUNT_FOLDERS_SUBJECT,
        })
    })
}

function queriedSpaceId(input: GatewayRouteInput, control: SpaceFolderControl) {
  const named = input.url.searchParams.get("spaceId")
  return named === null ? Effect.succeed(null) : control.spaceIdNamed(named)
}

function missingAuthority(input: GatewayRouteInput) {
  return unauthorized(
    input.request,
    input.options,
    "Space Folders require authenticated authority",
  )
}

function spaceFolderControl<E, R>(
  input: GatewayRouteInput,
  run: (
    control: SpaceFolderControl,
  ) => Effect.Effect<HttpServerResponse.HttpServerResponse, E, R>,
) {
  const { options, request } = input
  return Effect.gen(function* () {
    const auth = input.auth
    if (!auth) return missingAuthority(input)
    const folders = yield* SpaceFolderService
    if (auth.authPrincipal === "computer_token") {
      return unauthorized(
        request,
        options,
        "Space Folder control operations require user authority",
      )
    }
    return yield* run({
      auth,
      folders,
      actor: personRef(auth.personId),
      spaceIdNamed: spaceIdNamer(auth.personId),
    })
  })
}

const reviewVersion = (input: GatewayRouteInput) => {
  const id = input.url.searchParams.get("reviewVersion")
  return id === null
    ? Effect.succeed(undefined)
    : decodeRequest(SpaceFolderVersionIdSchema)(id)
}

function spaceFolderBody(
  input: GatewayRouteInput,
  control: SpaceFolderControl,
) {
  return Effect.gen(function* () {
    const read = yield* readJsonBody(input.request)
    return Predicate.isObject(read) && typeof read.spaceId === "string"
      ? { ...read, spaceId: yield* control.spaceIdNamed(read.spaceId) }
      : read
  })
}

function serveCustodyFetch(input: GatewayRouteInput, advertise: boolean) {
  const { options, request, url } = input
  return Effect.gen(function* () {
    const auth = input.auth
    if (!auth) return missingAuthority(input)
    const folders = yield* SpaceFolderService
    if (!isPrivateNetworkRequest(request)) {
      return forbidden(
        request,
        options,
        "Folder custody fetch is available only over a private network.",
      )
    }
    const folderId = yield* decodeRequest(SpaceFolderIdSchema)(
      routeParameter(input, "folderId"),
    )
    const advertisedService = advertise ? url.searchParams.get("service") : null
    if (advertise && advertisedService !== "git-upload-pack") {
      return badRequest(
        request,
        options,
        "Only authenticated git-upload-pack fetch operations are supported.",
      )
    }
    const grantToken = request.headers["x-outer-folder-fetch-token"]?.trim()
    if (!grantToken) {
      return unauthorized(
        request,
        options,
        "Folder custody fetch requires a short-lived Folder grant",
      )
    }
    const fetchInput = yield* decodeRequest(FolderCustodyFetchInputSchema)({
      folderId,
      operation: advertise ? "advertise" : "upload_pack",
      grantToken,
    })
    yield* auth.authPrincipal === "computer_token"
      ? folders.authorizeComputerFetch(auth.computerId ?? "", fetchInput)
      : folders.authorizeFetch(personRef(auth.personId), fetchInput)
    const exchange = yield* Scope.make()
    return yield* Effect.gen(function* () {
      const spool = yield* folders.openFetchExchange.pipe(
        Scope.provide(exchange),
      )
      if (!advertise)
        yield* request.stream.pipe(
          Stream.mapError(
            (cause) =>
              new SpaceFolderError({
                code: "provider_unavailable",
                message:
                  "The Folder custody fetch request body could not be read.",
                folderId,
                cause,
              }),
          ),
          Stream.runForEach(spool.append),
        )
      const result =
        auth.authPrincipal === "computer_token"
          ? yield* folders.serveComputerFetch(
              auth.computerId ?? "",
              fetchInput,
              spool,
            )
          : yield* folders.serveFetch(
              personRef(auth.personId),
              fetchInput,
              spool,
            )
      const announcement = advertise
        ? new TextEncoder().encode("001e# service=git-upload-pack\n0000")
        : new Uint8Array(0)
      return HttpServerResponse.stream(
        Stream.concat(Stream.make(announcement), spool.response).pipe(
          Stream.ensuring(Scope.close(exchange, Exit.void)),
        ),
        {
          status: 200,
          contentLength: announcement.byteLength + result.byteLength,
          headers: {
            ...headersFor(request, options),
            "cache-control": "no-store",
            "content-type": advertise
              ? "application/x-git-upload-pack-advertisement"
              : result.contentType,
          },
        },
      )
    }).pipe(Effect.onError(() => Scope.close(exchange, Exit.void)))
  })
}

function readFolderId(input: GatewayRouteInput) {
  return decodeRequest(SpaceFolderIdSchema)(
    input.url.searchParams.get("folderId"),
  )
}

function resourceOperation<A, E, R>(
  input: GatewayRouteInput,
  run: (
    control: SpaceFolderControl,
  ) => Effect.Effect<A, E | SpaceResourceFailure, R>,
) {
  return spaceFolderControl(input, (control) => {
    const { auth } = control
    if (
      auth.apiGrant ||
      auth.apiInvocation ||
      auth.fleetSession ||
      auth.roomSession ||
      auth.authPrincipal === "app_token" ||
      auth.authPrincipal === "room_token"
    )
      return Effect.succeed(
        forbidden(
          input.request,
          input.options,
          "Only the person managing the Space can review its resource bindings.",
        ),
      )
    return run(control).pipe(
      Effect.map((value) => ok(input.request, input.options, value)),
      Effect.catchIf(
        (error): error is SpaceResourceFailure =>
          typeof error === "object" &&
          error !== null &&
          "_tag" in error &&
          error._tag === "SpaceResourceFailure",
        (error) =>
          Effect.succeed(
            refusal(input.request, input.options, {
              code: error.code,
              message: error.message,
              status:
                error.code === "not_found"
                  ? 404
                  : error.code === "denied"
                    ? 403
                    : error.code === "invalid_request"
                      ? 400
                      : error.code === "unavailable"
                        ? 503
                        : 409,
            }),
          ),
      ),
    )
  })
}

function explorerSpace(
  input: GatewayRouteInput,
  control: SpaceFolderControl,
  folderId: SpaceFolderId,
  writing: boolean,
) {
  return Effect.gen(function* () {
    if (!folderId.startsWith("volume:")) return undefined
    const query = input.url.searchParams
    if (
      ["reviewVersion", "pendingFrom", "pendingVersion"].some((name) =>
        query.has(name),
      )
    )
      return yield* Effect.fail(
        new SpaceFolderError({
          code: "manifest_invalid",
          folderId,
          message: "Volumes do not have saved Folder versions.",
        }),
      )
    const { auth } = control
    const selected = query.get("spaceId")
    const spaceId =
      selected === null
        ? undefined
        : yield* decodeRequest(SpaceIdSchema)(
            yield* control.spaceIdNamed(selected),
          )
    const allowed =
      auth.authPrincipal === "user_access_token" ||
      (auth.authPrincipal === "app_token" &&
        auth.appScopes?.includes("folders.read") &&
        (!writing || auth.appScopes.includes("folders.manage")) &&
        (auth.appEverySpace ||
          (spaceId !== undefined && auth.appSpaceIds?.includes(spaceId))))
    if (
      !allowed ||
      auth.apiGrant ||
      auth.apiInvocation ||
      auth.fleetSession ||
      auth.roomSession
    )
      return yield* Effect.fail(
        new SpaceFolderError({
          code: "folder_authorization_denied",
          folderId,
          message: "You do not have access to these Volume files.",
        }),
      )
    return spaceId
  })
}

function explorerMutation(input: GatewayRouteInput) {
  return Effect.gen(function* () {
    const mediaType = input.request.headers["content-type"]
      ?.split(";")[0]
      ?.trim()
      .toLowerCase()
    if (mediaType !== "application/octet-stream") {
      return yield* decodeRequest(FolderFilesMutateInputSchema, {
        onExcessProperty: "error",
      })(yield* readJsonBody(input.request))
    }
    const query = input.url.searchParams
    const expected = query.get("expected")
    const { generation, ...file } = yield* decodeRequest(VolumeUploadQuery)({
      path: query.get("path"),
      generation: Number(query.get("generation")),
      expected: expected === "absent" ? null : (expected ?? undefined),
      commitId: query.get("commitId") ?? undefined,
    })
    return {
      kind: "stream" as const,
      generation,
      upload: {
        ...file,
        bytes: input.request.stream.pipe(Stream.mapError(() => invalid)),
      },
    }
  })
}

export const spaceFoldersOperations = {
  "spaceFolders.readResource": (input) =>
    resourceOperation(input, ({ actor }) =>
      Effect.gen(function* () {
        const read = yield* decodeRequest(BoundFolderReadSchema, {
          onExcessProperty: "error",
        })(yield* readJsonBody(input.request))
        return yield* personalFolderContent(actor, read)
      }),
    ),
  "spaceFolders.resources": (input) =>
    resourceOperation(input, (control) =>
      Effect.gen(function* () {
        const id = yield* decodeRequest(SpaceIdSchema)(
          yield* queriedSpaceId(input, control),
        )
        return yield* personalResources(control.actor, id)
      }),
    ),
  "spaceFolders.exportTemplate": (input) =>
    resourceOperation(input, ({ actor }) =>
      Effect.gen(function* () {
        const selection = yield* decodeRequest(SpaceTemplateExportSchema, {
          onExcessProperty: "error",
        })(yield* readJsonBody(input.request))
        return yield* exportSpaceTemplate(actor, selection)
      }),
    ),
  "spaceFolders.planResources": (input) =>
    resourceOperation(input, ({ actor }) =>
      Effect.gen(function* () {
        const proposal = yield* decodeRequest(SpaceResourceProposalSchema, {
          onExcessProperty: "error",
        })(yield* readJsonBody(input.request))
        return (yield* planResources(actor, proposal)).plan
      }),
    ),
  "spaceFolders.deployResources": (input) =>
    resourceOperation(input, ({ actor }) =>
      Effect.gen(function* () {
        const plan = yield* decodeRequest(SpaceResourcePlanSchema, {
          onExcessProperty: "error",
        })(yield* readJsonBody(input.request))
        const result = yield* deployResources(actor, plan)
        if (plan.revision !== result.revision) {
          yield* notifyFolderChanges(actor)
          yield* announceShownChange({
            scope: "space",
            id: result.spaceId,
            subject: RECORDS_CHANGED_ACCOUNT_FOLDERS_SUBJECT,
          })
        }
        return result
      }),
    ),
  "spaceFolders.fetch.advertise": (input) => serveCustodyFetch(input, true),
  "spaceFolders.fetch.uploadPack": (input) => serveCustodyFetch(input, false),
  "spaceFolders.listKinds": (input) =>
    spaceFolderControl(input, ({ folders, actor }) =>
      Effect.gen(function* () {
        return ok(input.request, input.options, yield* folders.listKinds(actor))
      }),
    ),
  "spaceFolders.list": (input) =>
    spaceFolderControl(input, (control) =>
      Effect.gen(function* () {
        const { folders, actor } = control
        const { url } = input
        const listInput = yield* decodeRequest(SpaceFolderListInputSchema, {
          onExcessProperty: "error",
        })({
          spaceId: yield* queriedSpaceId(input, control),
          ...(url.searchParams.has("includeRevoked")
            ? {
                includeRevoked:
                  url.searchParams.get("includeRevoked") === "true",
              }
            : {}),
        })
        return ok(
          input.request,
          input.options,
          yield* folders.list(actor, listInput),
        )
      }),
    ),
  "spaceFolders.lookupMentions": (input) =>
    spaceFolderControl(input, ({ folders, actor, spaceIdNamed }) =>
      Effect.gen(function* () {
        const { url } = input
        const lookup = yield* decodeRequest(
          SpaceFolderMentionLookupInputSchema,
          { onExcessProperty: "error" },
        )({
          handles: url.searchParams.getAll("handle"),
          ...(url.searchParams.has("spaceId")
            ? {
                spaceIds: yield* Effect.forEach(
                  url.searchParams.getAll("spaceId"),
                  spaceIdNamed,
                ),
              }
            : {}),
        })
        return ok(
          input.request,
          input.options,
          yield* folders.lookupMentions(actor, lookup),
        )
      }),
    ),
  "spaceFolders.head": (input) =>
    spaceFolderControl(input, ({ folders, actor }) =>
      Effect.gen(function* () {
        const folderId = yield* readFolderId(input)
        return ok(
          input.request,
          input.options,
          yield* folders.head(actor, folderId),
        )
      }),
    ),
  "spaceFolders.sharing": (input) =>
    spaceFolderControl(input, ({ folders, actor }) =>
      Effect.gen(function* () {
        const folderId = yield* readFolderId(input)
        return ok(
          input.request,
          input.options,
          yield* folders.sharing(actor, folderId),
        )
      }),
    ),
  "spaceFolders.get": (input) =>
    spaceFolderControl(input, ({ folders, actor }) =>
      Effect.gen(function* () {
        const folderId = yield* readFolderId(input)
        return ok(
          input.request,
          input.options,
          yield* folders.get(actor, folderId),
        )
      }),
    ),
  "spaceFolders.getVersion": (input) =>
    spaceFolderControl(input, ({ folders, actor }) =>
      Effect.gen(function* () {
        const versionId = yield* decodeRequest(SpaceFolderVersionIdSchema)(
          input.url.searchParams.get("versionId"),
        )
        return ok(
          input.request,
          input.options,
          yield* folders.getVersion(actor, versionId),
        )
      }),
    ),
  "spaceFolders.getDiffArtifact": (input) =>
    spaceFolderControl(input, ({ folders, actor }) =>
      Effect.gen(function* () {
        const artifact = yield* decodeRequest(FolderDiffArtifactInputSchema, {
          onExcessProperty: "error",
        })({
          folderId: input.url.searchParams.get("folderId"),
          artifactId: input.url.searchParams.get("artifactId"),
        })
        return ok(
          input.request,
          input.options,
          yield* folders.getDiffArtifact(actor, artifact),
        )
      }),
    ),
  "spaceFolders.listReceipts": (input) =>
    spaceFolderControl(input, (control) =>
      Effect.gen(function* () {
        const { folders, actor } = control
        const taskId = input.url.searchParams.get("taskId")
        const receipts = yield* decodeRequest(
          SpaceFolderReceiptListInputSchema,
          { onExcessProperty: "error" },
        )({
          spaceId: yield* queriedSpaceId(input, control),
          folderId: input.url.searchParams.get("folderId") ?? undefined,
          taskRef: taskId ? { kind: "task", taskId } : undefined,
        })
        return ok(
          input.request,
          input.options,
          yield* folders.listReceipts(actor, receipts),
        )
      }),
    ),
  "spaceFolders.configureCredentialBinding": (input) =>
    spaceFolderControl(input, (control) =>
      Effect.gen(function* () {
        const body = yield* spaceFolderBody(input, control)
        const credentials = yield* Effect.serviceOption(
          RepositoryRouteCredentialAuthority,
        )
        if (Option.isNone(credentials))
          return yield* Effect.fail(
            new Error("Folder credential binding authority is unavailable."),
          )
        const configure = yield* decodeRequest(
          ConfigureFolderCredentialBindingInputSchema,
          { onExcessProperty: "error" },
        )(body)
        return ok(
          input.request,
          input.options,
          yield* credentials.value.configure(
            control.actor,
            control.auth.personId,
            configure,
          ),
        )
      }),
    ),
  "spaceFolders.register": (input) =>
    spaceFolderControl(input, (control) =>
      Effect.gen(function* () {
        const body = yield* spaceFolderBody(input, control)
        return ok(
          input.request,
          input.options,
          yield* control.folders.register(
            control.actor,
            yield* decodeRequest(SpaceFolderRegistrationInputSchema, {
              onExcessProperty: "error",
            })(body),
          ),
          201,
        )
      }),
    ),
  "spaceFolders.attach": (input) =>
    spaceFolderControl(input, (control) =>
      Effect.gen(function* () {
        const body = yield* spaceFolderBody(input, control)
        return ok(
          input.request,
          input.options,
          yield* control.folders.attach(
            control.actor,
            yield* decodeRequest(SpaceFolderAttachmentInputSchema, {
              onExcessProperty: "error",
            })(body),
          ),
        )
      }),
    ),
  "spaceFolders.detach": (input) =>
    spaceFolderControl(input, (control) =>
      Effect.gen(function* () {
        const body = yield* spaceFolderBody(input, control)
        const detaching = yield* decodeRequest(
          SpaceFolderAttachmentInputSchema,
          { onExcessProperty: "error" },
        )(body)
        const detached = yield* control.folders.detach(control.actor, detaching)
        yield* forgetDetachedFolderPrewarm({
          actor: control.actor,
          spaceId: detaching.spaceId,
          folderId: detaching.folderId,
        })
        return ok(input.request, input.options, detached)
      }),
    ),
  "spaceFolders.revoke": (input) =>
    spaceFolderControl(input, (control) =>
      Effect.gen(function* () {
        const body = yield* spaceFolderBody(input, control)
        return ok(
          input.request,
          input.options,
          yield* control.folders
            .revoke(
              control.actor,
              yield* decodeRequest(SpaceFolderRevocationInputSchema, {
                onExcessProperty: "error",
              })(body),
            )
            .pipe(Effect.tap(() => notifyFolderChanges(control.actor))),
        )
      }),
    ),
  "spaceFolders.renameMention": (input) =>
    spaceFolderControl(input, (control) =>
      Effect.gen(function* () {
        const body = yield* spaceFolderBody(input, control)
        return ok(
          input.request,
          input.options,
          yield* control.folders.renameMention(
            control.actor,
            yield* decodeRequest(SpaceFolderMentionRenameInputSchema, {
              onExcessProperty: "error",
            })(body),
          ),
        )
      }),
    ),
  "spaceFolders.restrict": (input) =>
    spaceFolderControl(input, (control) =>
      Effect.gen(function* () {
        const body = yield* spaceFolderBody(input, control)
        return ok(
          input.request,
          input.options,
          yield* control.folders
            .restrict(
              control.actor,
              yield* decodeRequest(SpaceFolderRestrictionInputSchema, {
                onExcessProperty: "error",
              })(body),
            )
            .pipe(Effect.tap(notifyFolderRestriction(control.actor))),
          201,
        )
      }),
    ),
  "spaceFolders.liftRestriction": (input) =>
    spaceFolderControl(input, (control) =>
      Effect.gen(function* () {
        const body = yield* spaceFolderBody(input, control)
        return ok(
          input.request,
          input.options,
          yield* control.folders
            .liftRestriction(
              control.actor,
              yield* decodeRequest(SpaceFolderRestrictionInputSchema, {
                onExcessProperty: "error",
              })(body),
            )
            .pipe(Effect.tap(notifyFolderRestriction(control.actor))),
        )
      }),
    ),
  "spaceFolders.bindTask": (input) =>
    spaceFolderControl(input, (control) =>
      Effect.gen(function* () {
        const body = yield* spaceFolderBody(input, control)
        return ok(
          input.request,
          input.options,
          yield* control.folders.bindTask(
            control.actor,
            yield* decodeRequest(TaskFolderBindingRequestSchema, {
              onExcessProperty: "error",
            })(body),
          ),
          201,
        )
      }),
    ),
  "spaceFolders.proposeTaskBindings": (input) =>
    spaceFolderControl(input, (control) =>
      Effect.gen(function* () {
        const body = yield* spaceFolderBody(input, control)
        return ok(
          input.request,
          input.options,
          yield* control.folders.proposeTaskBindings(
            control.actor,
            yield* decodeRequest(TaskFolderBindingProposalSchema, {
              onExcessProperty: "error",
            })(body),
          ),
          201,
        )
      }),
    ),
  "spaceFolders.issueFetchGrant": (input) =>
    spaceFolderControl(input, (control) =>
      Effect.gen(function* () {
        const body = yield* spaceFolderBody(input, control)
        return ok(
          input.request,
          input.options,
          yield* control.folders.issueFetchGrant(
            control.actor,
            yield* decodeRequest(IssueFolderFetchGrantInputSchema, {
              onExcessProperty: "error",
            })(body),
          ),
          201,
        )
      }),
    ),
  "spaceFolders.mirrors.list": (input) =>
    spaceFolderControl(input, (control) =>
      Effect.gen(function* () {
        const mirrors = yield* FolderMirrors
        const rawFolderId = input.url.searchParams.get("folderId")
        const folderId =
          rawFolderId === null
            ? undefined
            : yield* decodeRequest(SpaceFolderIdSchema)(rawFolderId)
        return ok(
          input.request,
          input.options,
          yield* mirrors.list(
            control.actor,
            folderId === undefined ? {} : { folderId },
          ),
        )
      }),
    ),
  "spaceFolders.mirrors.inspect": (input) =>
    spaceFolderControl(input, (control) =>
      Effect.gen(function* () {
        const mirrors = yield* FolderMirrors
        const body = yield* spaceFolderBody(input, control)
        return ok(
          input.request,
          input.options,
          yield* mirrors.inspect(
            control.actor,
            yield* decodeRequest(FolderMirrorInspectInputSchema, {
              onExcessProperty: "error",
            })(body),
          ),
        )
      }),
    ),
  "spaceFolders.mirrors.bind": (input) =>
    spaceFolderControl(input, (control) =>
      Effect.gen(function* () {
        const mirrors = yield* FolderMirrors
        const body = yield* spaceFolderBody(input, control)
        return ok(
          input.request,
          input.options,
          yield* mirrors.bind(
            control.actor,
            yield* decodeRequest(FolderMirrorBindInputSchema, {
              onExcessProperty: "error",
            })(body),
          ),
        )
      }),
    ),
  "spaceFolders.mirrors.unbind": (input) =>
    spaceFolderControl(input, (control) =>
      Effect.gen(function* () {
        const mirrors = yield* FolderMirrors
        const body = yield* spaceFolderBody(input, control)
        return ok(
          input.request,
          input.options,
          yield* mirrors.unbind(
            control.actor,
            yield* decodeRequest(FolderMirrorUnbindInputSchema, {
              onExcessProperty: "error",
            })(body),
          ),
        )
      }),
    ),
  "spaceFolders.mirrors.update": (input) =>
    spaceFolderControl(input, (control) =>
      Effect.gen(function* () {
        const mirrors = yield* FolderMirrors
        const body = yield* spaceFolderBody(input, control)
        return ok(
          input.request,
          input.options,
          yield* mirrors.update(
            control.actor,
            yield* decodeRequest(FolderMirrorUpdateInputSchema, {
              onExcessProperty: "error",
            })(body),
          ),
        )
      }),
    ),
  "spaceFolders.mirrors.sync": (input) =>
    spaceFolderControl(input, (control) =>
      Effect.gen(function* () {
        const mirrors = yield* FolderMirrors
        const body = yield* spaceFolderBody(input, control)
        return ok(
          input.request,
          input.options,
          yield* mirrors.sync(
            control.actor,
            yield* decodeRequest(FolderMirrorSyncInputSchema, {
              onExcessProperty: "error",
            })(body),
          ),
        )
      }),
    ),
  "spaceFolders.setAuthority": (input) =>
    spaceFolderControl(input, (control) =>
      Effect.gen(function* () {
        const mirrors = yield* FolderMirrors
        const body = yield* spaceFolderBody(input, control)
        return ok(
          input.request,
          input.options,
          yield* mirrors.convertAuthority(
            control.actor,
            yield* decodeRequest(FolderAuthoritySetInputSchema, {
              onExcessProperty: "error",
            })(body),
          ),
        )
      }),
    ),
  "spaceFolders.listVolumes": (input) =>
    resourceOperation(input, ({ actor, auth }) =>
      auth.authPrincipal === "user_access_token"
        ? listVolumes(actor)
        : Effect.fail<SpaceResourceFailure>({
            _tag: "SpaceResourceFailure",
            code: "denied",
            next: "stop",
            message: "Sign in as the Folder owner.",
          }),
    ),
  "spaceFolders.volumes": (input) =>
    spaceFolderControl(input, (control) =>
      Effect.gen(function* () {
        const { auth } = control
        if (
          auth.authPrincipal !== "user_access_token" ||
          auth.apiGrant ||
          auth.apiInvocation ||
          auth.fleetSession ||
          auth.roomSession
        )
          return forbidden(
            input.request,
            input.options,
            "Sign in as the Folder owner.",
          )
        const folderId = yield* decodeRequest(SpaceFolderIdSchema)(
          routeParameter(input, "folderId"),
        )
        const body = yield* decodeRequest(VolumeInputSchema, {
          onExcessProperty: "error",
        })(yield* readJsonBody(input.request))
        const result = yield* submitOwnerOperation(
          control.actor,
          folderId,
          body,
        )
        return ok(input.request, input.options, result)
      }),
    ),
  "spaceFolders.files.committed": (input) =>
    spaceFolderControl(input, (control) =>
      Effect.gen(function* () {
        const { auth } = control
        if (
          auth.authPrincipal !== "user_access_token" ||
          auth.apiGrant ||
          auth.apiInvocation ||
          auth.fleetSession ||
          auth.roomSession
        )
          return forbidden(
            input.request,
            input.options,
            "Sign in as the Folder owner.",
          )
        const folderId = yield* decodeRequest(SpaceFolderIdSchema)(
          routeParameter(input, "folderId"),
        )
        const body = yield* decodeRequest(CommittedFolderFilesInputSchema, {
          onExcessProperty: "error",
        })(yield* readJsonBody(input.request))
        const result = yield* committedFolderFiles(
          control.actor,
          folderId,
          body,
        )
        return ok(input.request, input.options, result)
      }),
    ),
  "spaceFolders.files.list": (input) =>
    spaceFolderControl(input, (control) =>
      Effect.gen(function* () {
        const folderId = yield* decodeRequest(SpaceFolderIdSchema)(
          routeParameter(input, "folderId"),
        )
        const rawPath = input.url.searchParams.get("path") ?? undefined
        const rawQuery = input.url.searchParams.get("query") ?? undefined
        const rawLimit = input.url.searchParams.get("limit")
        const parsedLimit =
          rawLimit === null ? undefined : Number.parseInt(rawLimit, 10)
        const result = yield* listFolderFiles({
          actor: control.actor,
          folderId,
          spaceId: yield* explorerSpace(input, control, folderId, false),
          reviewVersion: yield* reviewVersion(input),
          pendingFrom: input.url.searchParams.get("pendingFrom") ?? undefined,
          pendingVersion:
            input.url.searchParams.get("pendingVersion") ?? undefined,
          path: rawPath,
          query: rawQuery,
          limit:
            parsedLimit !== undefined && Number.isFinite(parsedLimit)
              ? parsedLimit
              : undefined,
        })
        const canManage =
          control.auth.authPrincipal !== "app_token" ||
          control.auth.appScopes?.includes("folders.manage")
        return ok(
          input.request,
          input.options,
          canManage ? result : { ...result, writable: false },
        )
      }),
    ),
  "spaceFolders.files.content": (input) =>
    spaceFolderControl(input, (control) =>
      Effect.gen(function* () {
        const folderId = yield* decodeRequest(SpaceFolderIdSchema)(
          routeParameter(input, "folderId"),
        )
        const filePath = input.url.searchParams.get("path") ?? ""
        if (filePath.trim() === "") {
          return badRequest(
            input.request,
            input.options,
            "Query parameter 'path' is required.",
          )
        }
        const download = input.url.searchParams.get("download") === "1"
        const content = yield* readFolderFileContent({
          actor: control.actor,
          folderId,
          spaceId: yield* explorerSpace(input, control, folderId, false),
          reviewVersion: yield* reviewVersion(input),
          pendingFrom: input.url.searchParams.get("pendingFrom") ?? undefined,
          pendingVersion:
            input.url.searchParams.get("pendingVersion") ?? undefined,
          path: filePath,
          range: input.request.headers["range"],
          revision: input.url.searchParams.get("revision") ?? undefined,
        })
        const safeName = content.name.replace(/[^\x20-\x7e]|["\\]/gu, "_")
        const headers = {
          ...headersFor(input.request, input.options),
          "cache-control": "private, no-store",
          "content-disposition": `${download ? "attachment" : "inline"}; filename="${safeName}"`,
          "content-security-policy": "sandbox",
          "x-content-type-options": "nosniff",
        }
        if ("stream" in content) {
          const options = {
            contentType: content.mediaType,
            status: content.status,
            headers: { ...headers, ...content.headers },
          }
          return content.status === 416
            ? HttpServerResponse.empty(options)
            : HttpServerResponse.stream(content.stream, options)
        }
        return HttpServerResponse.uint8Array(content.bytes, {
          contentType: content.mediaType,
          headers: {
            ...headers,
            "content-length": String(content.bytes.byteLength),
          },
        })
      }),
    ),
  "spaceFolders.files.mutate": (input) =>
    spaceFolderControl(input, (control) =>
      Effect.gen(function* () {
        if (
          ["reviewVersion", "pendingFrom", "pendingVersion"].some((name) =>
            input.url.searchParams.has(name),
          )
        )
          return badRequest(
            input.request,
            input.options,
            "A saved version is read-only.",
          )
        const folderId = yield* decodeRequest(SpaceFolderIdSchema)(
          routeParameter(input, "folderId"),
        )
        const spaceId = yield* explorerSpace(input, control, folderId, true)
        const mutation = yield* explorerMutation(input)
        if (control.auth.authPrincipal === "app_token") {
          if (
            (mutation.kind === "upload" || mutation.kind === "stream") &&
            !control.auth.appScopes?.includes("uploads.write")
          )
            return forbidden(
              input.request,
              input.options,
              "This device cannot upload files.",
            )
          if (
            mutation.kind === "copy_from_message_file" &&
            !control.auth.appScopes?.includes("task.read")
          )
            return forbidden(
              input.request,
              input.options,
              "This device cannot read task attachments.",
            )
        }
        return ok(
          input.request,
          input.options,
          yield* mutateFolderFiles({
            actor: control.actor,
            personId: control.auth.personId,
            folderId,
            spaceId,
            allowedSpaces:
              control.auth.authPrincipal === "app_token" &&
              !control.auth.appEverySpace
                ? (control.auth.appSpaceIds ?? [])
                : undefined,
            mutation,
          }),
        )
      }),
    ),
} satisfies GatewayOperationHandlers
