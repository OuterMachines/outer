import {
  WorkspaceDeniedAccessExplanationSchema,
  WorkspaceReflectionInputSchema,
  WorkspaceReflectionSchema,
  type WorkspaceReflectionInput,
} from "@outer/gate/contracts/workspace"
import {
  WorkspaceAuthorityService,
  WorkspaceReflectionService,
} from "@outer/services/workspace"
import { Effect, Layer, Schema } from "effect"
import { FileSystem } from "effect/FileSystem"
import { Path } from "effect/Path"
import { OuterWorkspaceRepository } from "./repository.js"
import {
  canonicalizeHostPathWithAncestor,
  workspaceServiceError,
} from "./workspace-authority-service.js"

const decodeReflectionInput = Schema.decodeUnknownSync(
  WorkspaceReflectionInputSchema,
)
const decodeReflection = Schema.decodeUnknownSync(WorkspaceReflectionSchema)
const decodeDeniedAccessExplanation = Schema.decodeUnknownSync(
  WorkspaceDeniedAccessExplanationSchema,
)

function isPathInsideRoot(input: {
  readonly pathApi: Path
  readonly requestedPath: string
  readonly rootPath: string
}): boolean {
  if (input.requestedPath === input.rootPath) return true
  const relative = input.pathApi.relative(input.rootPath, input.requestedPath)
  return (
    relative.length > 0 &&
    relative !== ".." &&
    !relative.startsWith(`..${input.pathApi.sep}`) &&
    !input.pathApi.isAbsolute(relative)
  )
}

export const outerWorkspaceReflectionServiceLayer = Layer.effect(
  WorkspaceReflectionService,
  Effect.gen(function* () {
    const authority = yield* WorkspaceAuthorityService
    const repository = yield* OuterWorkspaceRepository
    const fileSystem = yield* FileSystem
    const pathApi = yield* Path

    const describe = (rawInput: WorkspaceReflectionInput) =>
      Effect.gen(function* () {
        const input = decodeReflectionInput(rawInput)
        const state = yield* authority.resolveEffectiveWorkspace(input)
        const grants = (yield* repository
          .listGrants({
            personId: input.personId,
            spaceId: input.spaceId,
            includeExpired: true,
          })
          .pipe(
            Effect.mapError(() =>
              workspaceServiceError(
                "workspace_storage_error",
                "Unable to list workspace grants for reflection.",
              ),
            ),
          )).filter((grant) => {
          if (
            grant.siteRef !== null &&
            (input.siteRef === undefined ||
              input.siteRef === null ||
              grant.siteRef.computerId !== input.siteRef.computerId)
          ) {
            return false
          }
          const threadId = input.threadId ?? null
          const runId = input.runId ?? null
          if (grant.threadId && grant.threadId !== threadId) return false
          if (grant.runId && grant.runId !== runId) return false
          if (grant.scope === "thread" && !threadId) return false
          if (grant.scope === "run" && !runId) return false
          return true
        })

        return decodeReflection({
          state,
          roots: state.accessRoots.map((root) => ({
            root,
            origin: {
              sourceKind: root.sourceKind,
              sourceId: root.sourceId,
              producerKind: root.producerKind,
              producerId: root.producerId,
            },
            materialization: {
              targetPath: root.targetPath,
              readonly: root.readonly,
            },
          })),
          grants,
        })
      })

    const canonicalize = (rawPath: string) =>
      canonicalizeHostPathWithAncestor({
        fileSystem,
        pathApi,
        hostPath: rawPath,
      })

    return WorkspaceReflectionService.of({
      describeSpace: describe,
      describeSession: describe,
      describeRun: describe,
      explainDeniedAccess: (input) =>
        Effect.gen(function* () {
          const state = yield* authority.resolveEffectiveWorkspace({
            personId: input.personId,
            spaceId: input.spaceId,
            siteRef: input.siteRef ?? null,
            threadId: input.threadId ?? null,
            runId: input.runId ?? null,
          })
          const requestedPath = yield* canonicalize(input.requestedPath)
          const containingRoots = state.accessRoots.filter((root) =>
            isPathInsideRoot({
              pathApi,
              requestedPath,
              rootPath: root.canonicalHostPath,
            }),
          )
          const nearestRoots =
            containingRoots.length > 0
              ? containingRoots
              : state.accessRoots.slice(0, 5)

          return decodeDeniedAccessExplanation({
            personId: input.personId,
            spaceId: input.spaceId,
            siteRef: input.siteRef ?? null,
            threadId: input.threadId ?? null,
            runId: input.runId ?? null,
            requestedPath,
            reason:
              containingRoots.length > 0
                ? "Requested path is inside a root but not allowed for the requested access mode."
                : "Requested path is outside the effective workspace roots.",
            nearestRoots,
          })
        }),
    })
  }),
)
