import { prewarmListedFor } from "#outer/folders/prewarm"
import {
  SpaceFolderError,
  type SpaceFolderId,
  SpaceFolderService,
  type SpaceFolderServiceApi,
} from "@outer/gate/contracts/space-folders"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { Effect, Layer, Option } from "effect"
import { SeatHandoff } from "#outer/fleet/seat-handoff"
import { announceDiscardedEdit } from "#outer/folders/folder-merge-refusals"
import { SpaceFolderRepository } from "#outer/folders/repository"
import { takeFolderHeadHere } from "#outer/folders/folder-head-here"
import { FolderHeadSeat } from "#outer/folders/folder-head-seat"
import { TaskCommandService } from "#outer/task/commands/service"
import {
  SpaceFolderRuntimeService,
  spaceFolderRuntimeServiceLayer,
} from "#outer/folders/service"
import * as Crypto from "@outer/utils/crypto"

const spaceFolderGatewayServiceWithDependenciesLayer = Layer.effect(
  SpaceFolderService,
  SpaceFolderRepository.use((repository) =>
    SpaceFolderRuntimeService.use((runtime) =>
      TaskCommandService.use((commands) =>
        Effect.gen(function* () {
          const heads = yield* FolderHeadSeat
          const handoff = yield* SeatHandoff
          const database = yield* SqliteGatewayDatabase
          const crypto = yield* Crypto.Crypto
          const withHeadHere = <A>(
            folderId: SpaceFolderId,
            write: Effect.Effect<A, SpaceFolderError>,
          ) =>
            write.pipe(
              Effect.catchIf(
                (cause) => cause.code === "folder_writer_unavailable",
                (refusal) =>
                  takeFolderHeadHere(folderId).pipe(
                    Effect.provideService(SpaceFolderRepository, repository),
                    Effect.provideService(FolderHeadSeat, heads),
                    Effect.provideService(SeatHandoff, handoff),
                    Effect.provideService(SqliteGatewayDatabase, database),
                    Effect.provideService(Crypto.Crypto, crypto),
                    Effect.mapError(() => refusal),
                    Effect.andThen(write),
                  ),
              ),
            )
          return SpaceFolderService.of({
            bindTask: repository.bindTask,
            get: repository.get,
            getDiffArtifact: runtime.getDiffArtifact,
            getVersion: repository.getVersion,
            head: repository.head,
            taskHead: repository.taskHead,
            issueFetchGrant: runtime.issueFetchGrant,
            listKinds: () => runtime.listKinds(),
            list: (actor, input) =>
              Effect.all([
                repository.list(actor, input),
                repository.listAttached(actor, input.spaceId),
              ]).pipe(
                Effect.flatMap(([own, attached]) => {
                  const listed = new Set(own.map(({ folderId }) => folderId))
                  const folders = [
                    ...own,
                    ...attached.filter(({ folderId }) => !listed.has(folderId)),
                  ]
                  return prewarmListedFor({
                    database,
                    reads: repository,
                    files: runtime,
                    actor,
                    spaceId: input.spaceId,
                  }).pipe(
                    Effect.map((prewarmed) =>
                      Option.match(prewarmed, {
                        onNone: () => ({ folders }),
                        onSome: (on) => ({ folders, prewarmed: [...on] }),
                      }),
                    ),
                    Effect.catch((cause) =>
                      Effect.logWarning(
                        "A Space's prewarm settings could not be read, so its Folders are listed without them.",
                        { spaceId: input.spaceId, cause: String(cause) },
                      ).pipe(Effect.as({ folders })),
                    ),
                  )
                }),
              ),
            lookupMentions: repository.lookupMentions,
            listReceipts: (actor, input) =>
              repository
                .listReceipts(actor, input)
                .pipe(Effect.map((receipts) => ({ receipts }))),
            register: runtime.register,
            sharing: repository.sharing,
            attach: (actor, input) =>
              withHeadHere(input.folderId, repository.attach(actor, input)),
            detach: (actor, input) =>
              withHeadHere(input.folderId, repository.detach(actor, input)),
            proposeTaskBindings: (actor, input) =>
              repository
                .lookupMentions(actor, {
                  handles: input.selections.map(
                    ({ mentionHandle }) => mentionHandle,
                  ),
                })
                .pipe(
                  Effect.flatMap(({ matches }) =>
                    runtime.assertFoldersAvailable(
                      actor,
                      matches.map(({ folderId }) => folderId),
                    ),
                  ),
                  Effect.andThen(repository.proposeTaskBindings(actor, input)),
                ),
            renameMention: repository.renameMention,
            restrict: (actor, input) =>
              repository.restrict(actor, input).pipe(
                Effect.tap(({ withdrawnFrom, discardedIn }) =>
                  runtime.withdrawReleasedFolders([
                    ...new Set([...withdrawnFrom, ...discardedIn]),
                  ]),
                ),
                Effect.tap(({ restriction, discardedIn }) =>
                  Effect.forEach(
                    discardedIn,
                    (taskId) =>
                      commands
                        .recordLandingNotes({
                          taskId,
                          notes: [
                            {
                              kind: "restricted_edit_discarded",
                              folderId: restriction.folderId,
                              recordedAt: restriction.createdAt,
                            },
                          ],
                        })
                        .pipe(
                          Effect.andThen(
                            announceDiscardedEdit(database, {
                              taskId,
                              folderId: restriction.folderId,
                              at: restriction.createdAt,
                            }),
                          ),
                        ),
                    { discard: true },
                  ).pipe(
                    Effect.mapError(
                      (cause) =>
                        new SpaceFolderError({
                          code: "provider_unavailable",
                          message:
                            "The restriction discarded a Task's edit, but the Task's record could not say so.",
                          folderId: restriction.folderId,
                          cause,
                        }),
                    ),
                  ),
                ),
                Effect.tap(() => runtime.sweepRetiredCopies),
                Effect.tap(({ restriction, discardedIn }) =>
                  Effect.forEach(
                    discardedIn,
                    (taskId) => commands.advanceTask({ taskId }),
                    { discard: true },
                  ).pipe(
                    Effect.mapError(
                      (cause) =>
                        new SpaceFolderError({
                          code: "provider_unavailable",
                          message:
                            "The restriction discarded a Task's edit, but the Task could not move on from waiting to merge it.",
                          folderId: restriction.folderId,
                          cause,
                        }),
                    ),
                  ),
                ),
                Effect.map(({ restriction }) => restriction),
              ),
            liftRestriction: repository.liftRestriction,
            revoke: repository.revoke,
            openFetchExchange: runtime.openFetchExchange,
            authorizeFetch: runtime.authorizeFetch,
            authorizeComputerFetch: runtime.authorizeComputerFetch,
            serveFetch: runtime.serveFetch,
            serveComputerFetch: runtime.serveComputerFetch,
          } satisfies SpaceFolderServiceApi)
        }),
      ),
    ),
  ),
)

export const spaceFolderGatewayServiceLayer =
  spaceFolderGatewayServiceWithDependenciesLayer.pipe(
    Layer.provideMerge(spaceFolderRuntimeServiceLayer),
  )
