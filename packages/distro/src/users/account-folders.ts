import { RECORDS_CHANGED_ACCOUNT_FOLDERS_SUBJECT } from "@outer/gate/contracts/runtime-rpc"
import { announceShownChange } from "#outer/journal/records-admitted"
import {
  folderNameKey,
  AccountFolderDefinitionSchema,
  AccountFolderLineSchema,
  type AccountFolderLine,
  type AccountFolders,
} from "@outer/gate/contracts/account-folders"
import {
  ACCOUNT_FOLDERS_PATH,
  type AccountFileRefusal,
} from "@outer/gate/contracts/account-settings"
import {
  type ContextIdentityRef,
  ContextIdentityRefSchema,
} from "@outer/gate/contracts/context-identity"
import { ownerPrincipalRefsEqual } from "@outer/gate/contracts/owner-principal"
import {
  SpaceFolderError,
  type SpaceFolderId,
  SpaceFolderIdSchema,
  SpaceFolderRegistrationInputSchema,
  SpaceFolderSpaceIdSchema,
} from "@outer/gate/contracts/space-folders"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { canonicalJson } from "@outer/utils/canonical-json"
import { eq } from "drizzle-orm"
import {
  Clock,
  Duration,
  Effect,
  Exit,
  Fiber,
  FileSystem,
  Option,
  Path,
  Predicate,
  Ref,
  Schedule,
  Schema,
  type Types,
} from "effect"
import {
  outerAccountFolderPreparations,
  outerSpaceFolders,
} from "#outer/database/space-folder-schema"
import { providerCouldNotRun } from "#outer/folders/kind-registry"
import { durableIdentityDigest } from "#outer/crypto/hash"
import { SpaceFolderRepository } from "#outer/folders/repository"
import { SpaceFolderRuntimeService } from "#outer/folders/service"
import { OuterSpacesRepository } from "#outer/spaces/repository"
import { ACCOUNT_SPACE_SLUG } from "@outer/gate/contracts/space-rules"
import { folderUploadFolder } from "#outer/folders/folder-pack"
import * as Crypto from "@outer/utils/crypto"

const AccountFolderUploadSchema = Schema.Struct({
  uploadId: Schema.String.check(
    Schema.isPattern(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/),
  ),
  contentSha256: Schema.String.check(Schema.isPattern(/^sha256:[a-f0-9]{64}$/)),
})

export const AccountFolderCreationSchema = Schema.Struct({
  ...AccountFolderDefinitionSchema.fields,
  upload: Schema.optional(AccountFolderUploadSchema),
})

export const AccountFolderChangeSchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("create"),
    definition: AccountFolderCreationSchema,
    attachTo: AccountFolderLineSchema.fields.attachTo,
  }),
  Schema.Struct({
    kind: Schema.Literal("rename"),
    before: AccountFolderLineSchema,
    displayName: SpaceFolderRegistrationInputSchema.fields.displayName,
    mentionHandle: SpaceFolderRegistrationInputSchema.fields.mentionHandle,
  }),
  Schema.Struct({
    kind: Schema.Literal("cancel"),
    folderId: SpaceFolderIdSchema,
  }),
])
export type AccountFolderChange = Schema.Schema.Type<
  typeof AccountFolderChangeSchema
>

export class AccountFolderRefused extends Schema.TaggedError<AccountFolderRefused>()(
  "AccountFolderRefused",
  { message: Schema.String },
) {}

export function accountFolderChanges(input: {
  readonly generated: AccountFolders
  readonly edited: AccountFolders
}) {
  const folders: Array<AccountFolderChange> = []
  const refused: Array<AccountFileRefusal> = []
  const seen = new Set<string>()
  const refuse = (message: string) =>
    refused.push({
      path: ACCOUNT_FOLDERS_PATH,
      message,
      versionId: null,
    })
  for (const line of input.edited.folders) {
    const key = line.folderId ?? `new:${line.mentionHandle}`
    if (seen.has(key)) {
      refuse(`The Folder ${key} occurs more than once.`)
      continue
    }
    seen.add(key)
    if (line.folderId === undefined) {
      if (
        line.revision !== undefined ||
        line.owned !== undefined ||
        line.access !== undefined ||
        line.spaceId !== undefined
      )
        refuse(
          `The new Folder ${line.displayName} carries only its definition; identity, ownership and access are generated.`,
        )
      else {
        const { attachTo, ...definition } = line
        folders.push(
          attachTo === undefined
            ? { kind: "create", definition }
            : { kind: "create", definition, attachTo },
        )
      }
      continue
    }
    const current = input.generated.folders.find(
      (value) => value.folderId === line.folderId,
    )
    if (current === undefined) {
      refuse(
        `Folder ${line.folderId} is no longer accessible; read folders.json again.`,
      )
      continue
    }
    if (current.preparation !== undefined) {
      if (canonicalJson(current) === canonicalJson(line)) continue
      if (
        line.preparation?.state === "cancelled" &&
        canonicalJson({ ...line, preparation: current.preparation }) ===
          canonicalJson(current)
      )
        folders.push({ kind: "cancel", folderId: line.folderId })
      else
        refuse(
          `Folder ${line.folderId} is not registered yet. Set its preparation state to cancelled to stop it or dismiss its failure, and change nothing else.`,
        )
      continue
    }
    if (canonicalJson(current) === canonicalJson(line)) continue
    if (!current.owned) {
      refuse(
        `Folder ${line.folderId} belongs to someone else and is read-only in this file.`,
      )
      continue
    }
    const unchanged = {
      ...line,
      displayName: current.displayName,
      mentionHandle: current.mentionHandle,
    }
    if (canonicalJson(unchanged) !== canonicalJson(current)) {
      refuse(
        `Folder ${line.folderId} changed since this file was read, or its registration was edited. Keep the generated fields and revision; changing its source requires a new Folder.`,
      )
      continue
    }
    folders.push({
      kind: "rename",
      before: current,
      displayName: line.displayName,
      mentionHandle: line.mentionHandle,
    })
  }
  return { folders, refused }
}

const PREPARATION_ANSWER_WINDOW = Duration.seconds(5)
const PREPARATION_RETRY_SPACING = Duration.seconds(10)
const PREPARATION_RETRIES = 30

const decodeOwner = Schema.decodeUnknownEffect(
  Schema.fromJsonString(ContextIdentityRefSchema),
)
const PreparedDefinitionSchema = Schema.Struct({
  ...AccountFolderCreationSchema.fields,
  attachTo: AccountFolderLineSchema.fields.attachTo,
})
type PreparedDefinition = Schema.Schema.Type<typeof PreparedDefinitionSchema>
const decodeDefinition = Schema.decodeUnknownEffect(
  Schema.fromJsonString(PreparedDefinitionSchema),
)

function accountFolderIdOf(input: {
  readonly owner: ContextIdentityRef
  readonly definition: PreparedDefinition
  readonly attempt?: number | undefined
}) {
  const { attachTo: _, ...identity } = input.definition
  const parts = [canonicalJson({ owner: input.owner, definition: identity })]
  if (input.attempt !== undefined && input.attempt > 0)
    parts.push(String(input.attempt))
  return durableIdentityDigest("account-folder-create.v1", parts).pipe(
    Effect.flatMap((digest) =>
      Schema.decodeUnknownEffect(SpaceFolderIdSchema)(
        `folder:account:${digest}`,
      ),
    ),
  )
}

function refusalMessage(cause: unknown) {
  return Predicate.isError(cause) && cause.message.trim()
    ? cause.message.trim()
    : "The Folder could not be registered."
}

export const makeAccountFolders = Effect.gen(function* () {
  const repository = yield* SpaceFolderRepository
  const runtime = yield* SpaceFolderRuntimeService
  const spaces = yield* OuterSpacesRepository
  const crypto = yield* Crypto.Crypto
  const database = yield* SqliteGatewayDatabase
  const fileSystem = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const db = database.db
  const preparationChanged = (owner: ContextIdentityRef) =>
    announceShownChange({
      scope: "person",
      id: owner.contextIdentityId,
      subject: RECORDS_CHANGED_ACCOUNT_FOLDERS_SUBJECT,
    }).pipe(Effect.provideService(SqliteGatewayDatabase, database))
  const preparing = new Map<string, Fiber.Fiber<void, AccountFolderRefused>>()
  const lifetime = yield* Effect.scope
  const digest = (domain: string, value: string) =>
    durableIdentityDigest(domain, [value]).pipe(
      Effect.provideService(Crypto.Crypto, crypto),
    )
  const now = Clock.currentTimeMillis.pipe(
    Effect.map((at) => new Date(at).toISOString()),
  )
  const storeRefused = (cause: unknown) =>
    new AccountFolderRefused({
      message: `The Folder's preparation could not be recorded: ${refusalMessage(cause)}`,
    })

  const preparations = db
    .select()
    .from(outerAccountFolderPreparations)
    .all()
    .pipe(Effect.mapError(storeRefused))

  const recordPreparing = (input: {
    readonly folderId: string
    readonly owner: ContextIdentityRef
    readonly definition: PreparedDefinition
  }) =>
    Effect.gen(function* () {
      const at = yield* now
      const definitionJson = canonicalJson(input.definition)
      yield* db
        .insert(outerAccountFolderPreparations)
        .values({
          folderId: input.folderId,
          ownerJson: canonicalJson(input.owner),
          definitionJson,
          state: "preparing",
          message: null,
          startedAt: at,
          updatedAt: at,
        })
        .onConflictDoUpdate({
          target: outerAccountFolderPreparations.folderId,
          set: {
            definitionJson,
            state: "preparing",
            message: null,
            startedAt: at,
            updatedAt: at,
          },
        })
        .pipe(Effect.mapError(storeRefused))
    })

  const recordFailed = (folderId: string, message: string) =>
    Effect.gen(function* () {
      const at = yield* now
      yield* db
        .update(outerAccountFolderPreparations)
        .set({ state: "failed", message, updatedAt: at })
        .where(eq(outerAccountFolderPreparations.folderId, folderId))
        .pipe(Effect.mapError(storeRefused))
    })

  const forget = (folderId: string) =>
    db
      .delete(outerAccountFolderPreparations)
      .where(eq(outerAccountFolderPreparations.folderId, folderId))
      .pipe(Effect.mapError(storeRefused))

  const registeredLines = (owner: ContextIdentityRef) =>
    Effect.gen(function* () {
      const folders: Array<AccountFolderLine> = []
      for (const folder of yield* repository.accessible(owner)) {
        const sharing = yield* repository.sharing(owner, folder.folderId)
        if (!ownerPrincipalRefsEqual(sharing.owner, owner)) continue
        const definition = yield* Schema.decodeUnknownEffect(
          SpaceFolderRegistrationInputSchema,
        )(folder)
        const source = yield* repository.source(owner, folder.folderId)
        const line: AccountFolderLine =
          source === undefined
            ? {
                ...definition,
                folderId: folder.folderId,
                owned: true,
                access: "can_edit",
              }
            : {
                ...definition,
                source,
                folderId: folder.folderId,
                owned: true,
                access: "can_edit",
              }
        folders.push({
          ...line,
          revision: yield* digest(
            "account-folder-revision.v1",
            canonicalJson({
              ...line,
              generation: folder.generation,
            }),
          ),
        })
      }
      return folders
    })

  const preparationLines = (owner: ContextIdentityRef) =>
    Effect.gen(function* () {
      const lines: Array<AccountFolderLine> = []
      for (const row of yield* preparations) {
        if (row.ownerJson !== canonicalJson(owner)) continue
        const { upload: _, ...definition } = yield* decodeDefinition(
          row.definitionJson,
        ).pipe(Effect.mapError(storeRefused))
        const state = row.state === "failed" ? "failed" : "preparing"
        lines.push({
          ...definition,
          folderId: yield* Schema.decodeUnknownEffect(SpaceFolderIdSchema)(
            row.folderId,
          ).pipe(Effect.mapError(storeRefused)),
          owned: true,
          access: "can_edit",
          preparation:
            row.message === null
              ? { state, startedAt: row.startedAt }
              : { state, startedAt: row.startedAt, message: row.message },
        })
      }
      return lines
    })

  const files = (owner: ContextIdentityRef) =>
    Effect.gen(function* () {
      yield* resumeOnce
      const registered = yield* registeredLines(owner)
      const pending = yield* preparationLines(owner)
      const preparing = new Map(
        pending.map((line) => [line.folderId, line.preparation] as const),
      )
      const held = new Set(registered.map((line) => line.folderId))
      return {
        folders: [
          ...registered.map((line) => {
            const preparation = preparing.get(line.folderId)
            return preparation === undefined ? line : { ...line, preparation }
          }),
          ...pending.filter((line) => !held.has(line.folderId)),
        ],
      } satisfies AccountFolders
    })

  const accountSpaceOf = (owner: ContextIdentityRef) =>
    Effect.gen(function* () {
      const account = yield* spaces.getUserSpace(owner, ACCOUNT_SPACE_SLUG)
      if (account === null)
        return yield* new AccountFolderRefused({
          message:
            "The person's account Space is not available on this computer.",
        })
      return yield* Schema.decodeUnknownEffect(SpaceFolderSpaceIdSchema)(
        account.id,
      )
    })

  const removeUploaded = (folderPath: string) =>
    fileSystem
      .remove(folderPath, { recursive: true, force: true })
      .pipe(
        Effect.catch((cause) =>
          Effect.logWarning(
            "The unpacked files of an uploaded Folder could not be removed.",
            { folder: folderPath, cause },
          ),
        ),
      )

  const registerAndAttach = (input: {
    readonly owner: ContextIdentityRef
    readonly folderId: SpaceFolderId
    readonly definition: PreparedDefinition
  }) =>
    Effect.gen(function* () {
      const accountSpaceId = yield* accountSpaceOf(input.owner)
      const { attachTo, upload, ...definition } = input.definition
      const { source } = definition
      const uploaded =
        upload === undefined
          ? undefined
          : folderUploadFolder(path, upload.uploadId)
      if (
        uploaded !== undefined &&
        !(yield* fileSystem
          .exists(uploaded)
          .pipe(Effect.orElseSucceed(() => false)))
      )
        return yield* new AccountFolderRefused({
          message: `The files sent for ${definition.displayName} are no longer on this computer. Send them again.`,
        })
      const descriptor =
        definition.descriptor ??
        (source === undefined
          ? yield* new AccountFolderRefused({
              message: `The new Folder ${definition.displayName} needs a descriptor, or a source folder its kind reads one from.`,
            })
          : yield* runtime.inspectFolder({
              kindId: definition.kindId,
              spaceId: accountSpaceId,
              source,
            }))
      const registration = yield* Schema.decodeUnknownEffect(
        SpaceFolderRegistrationInputSchema,
      )({ ...definition, descriptor, spaceId: accountSpaceId })
      const registerOptions: Types.Mutable<
        NonNullable<Parameters<typeof runtime.register>[2]>
      > = { folderId: input.folderId }
      if (source !== undefined) registerOptions.source = source
      if (uploaded !== undefined) registerOptions.folder = uploaded
      if (definition.authority !== undefined)
        registerOptions.authority = definition.authority
      yield* runtime.register(input.owner, registration, registerOptions)
      yield* Effect.forEach(
        attachTo ?? [],
        (spaceId) =>
          repository.attach(input.owner, {
            folderId: input.folderId,
            spaceId,
          }),
        { discard: true },
      )
      if (uploaded !== undefined) yield* removeUploaded(uploaded)
      return yield* Effect.void
    }).pipe(
      Effect.retry({
        schedule: Schedule.spaced(PREPARATION_RETRY_SPACING),
        times: PREPARATION_RETRIES,
        while: (cause) =>
          cause instanceof SpaceFolderError && providerCouldNotRun(cause),
      }),
      Effect.mapError((cause) =>
        cause instanceof AccountFolderRefused
          ? cause
          : new AccountFolderRefused({ message: refusalMessage(cause) }),
      ),
    )

  const prepare = (input: {
    readonly owner: ContextIdentityRef
    readonly folderId: SpaceFolderId
    readonly definition: PreparedDefinition
  }) =>
    Effect.gen(function* () {
      const running = preparing.get(input.folderId)
      if (running !== undefined) return running
      yield* recordPreparing(input)
      yield* preparationChanged(input.owner)
      const fiber = yield* registerAndAttach(input).pipe(
        Effect.tapError((refused) =>
          recordFailed(input.folderId, refused.message).pipe(Effect.ignore),
        ),
        Effect.tap(() => forget(input.folderId).pipe(Effect.ignore)),
        Effect.ensuring(preparationChanged(input.owner)),
        Effect.ensuring(Effect.sync(() => preparing.delete(input.folderId))),
        Effect.forkIn(lifetime),
      )
      preparing.set(input.folderId, fiber)
      return fiber
    })

  const sameOrigin = (
    line: AccountFolderLine,
    definition: PreparedDefinition,
  ) =>
    line.kindId === definition.kindId &&
    canonicalJson(line.source ?? null) ===
      canonicalJson(definition.source ?? null) &&
    (definition.source !== undefined ||
      canonicalJson(line.descriptor ?? null) ===
        canonicalJson(definition.descriptor ?? null))

  const attachedAgain = (input: {
    readonly owner: ContextIdentityRef
    readonly line: AccountFolderLine
    readonly attachTo: ReadonlyArray<string>
  }) =>
    Effect.gen(function* () {
      const { folderId } = input.line
      if (folderId === undefined || input.line.preparation !== undefined)
        return yield* Effect.void
      yield* Effect.forEach(
        input.attachTo,
        (spaceId) =>
          Schema.decodeUnknownEffect(SpaceFolderSpaceIdSchema)(spaceId).pipe(
            Effect.flatMap((id) =>
              repository.attach(input.owner, { folderId, spaceId: id }),
            ),
          ),
        { discard: true },
      )
      return yield* Effect.void
    }).pipe(
      Effect.mapError(
        (cause) => new AccountFolderRefused({ message: refusalMessage(cause) }),
      ),
    )

  const nameInUse = (input: {
    readonly owner: ContextIdentityRef
    readonly displayName: string
    readonly except?: string | undefined
  }) =>
    files(input.owner).pipe(
      Effect.map((current) =>
        current.folders.filter(
          (line) =>
            line.owned === true &&
            line.folderId !== input.except &&
            line.preparation?.state !== "failed" &&
            folderNameKey(line.displayName) ===
              folderNameKey(input.displayName),
        ),
      ),
    )

  const nextAccountFolderId = (input: {
    readonly owner: ContextIdentityRef
    readonly definition: PreparedDefinition
  }) =>
    Effect.gen(function* () {
      for (let attempt = 0; ; attempt += 1) {
        const folderId = yield* accountFolderIdOf({
          ...input,
          attempt,
        }).pipe(Effect.provideService(Crypto.Crypto, crypto))
        const existing = yield* db
          .select({ folderId: outerSpaceFolders.folderId })
          .from(outerSpaceFolders)
          .where(eq(outerSpaceFolders.folderId, folderId))
          .get()
          .pipe(Effect.mapError(storeRefused))
        if (existing === undefined) return folderId
      }
    })

  const create = (input: {
    readonly owner: ContextIdentityRef
    readonly definition: PreparedDefinition
  }) =>
    Effect.gen(function* () {
      if (input.definition.spaceId !== undefined)
        return yield* new AccountFolderRefused({
          message: "New account Folders are registered in the account Space.",
        })
      const named = yield* nameInUse({
        owner: input.owner,
        displayName: input.definition.displayName,
      })
      const same = named.find((line) => sameOrigin(line, input.definition))
      if (same !== undefined && input.definition.upload === undefined)
        return yield* attachedAgain({
          owner: input.owner,
          line: same,
          attachTo: input.definition.attachTo ?? [],
        })
      const [taken] = named
      if (taken !== undefined)
        return yield* new AccountFolderRefused({
          message: `You already have a folder named ${taken.displayName}. Choose another name.`,
        })
      const folderId = yield* nextAccountFolderId(input)
      const fiber = yield* prepare({
        owner: input.owner,
        folderId,
        definition: input.definition,
      })
      const answered = yield* Fiber.await(fiber).pipe(
        Effect.timeoutOption(PREPARATION_ANSWER_WINDOW),
      )
      if (Option.isNone(answered) || Exit.isSuccess(answered.value))
        return yield* Effect.void
      yield* forget(folderId)
      yield* preparationChanged(input.owner)
      return yield* Effect.failCause(answered.value.cause)
    })

  const cancel = (folderId: string) =>
    Effect.gen(function* () {
      const running = preparing.get(folderId)
      if (running !== undefined) yield* Fiber.interrupt(running)
      for (const row of yield* preparations) {
        if (row.folderId !== folderId) continue
        const definition = yield* decodeDefinition(row.definitionJson).pipe(
          Effect.option,
        )
        if (Option.isSome(definition) && definition.value.upload !== undefined)
          yield* removeUploaded(
            folderUploadFolder(path, definition.value.upload.uploadId),
          )
      }
      yield* forget(folderId)
    })

  const resume = Effect.gen(function* () {
    for (const row of yield* preparations) {
      if (row.state !== "preparing") continue
      const owner = yield* decodeOwner(row.ownerJson)
      const definition = yield* decodeDefinition(row.definitionJson)
      const folderId = yield* Schema.decodeUnknownEffect(SpaceFolderIdSchema)(
        row.folderId,
      )
      yield* prepare({ owner, folderId, definition })
    }
  })
  const resumed = yield* Ref.make(false)
  const resumeOnce = Ref.getAndSet(resumed, true).pipe(
    Effect.flatMap((started) =>
      started
        ? Effect.void
        : resume.pipe(Effect.ignore, Effect.forkIn(lifetime), Effect.asVoid),
    ),
  )

  const perform = (input: {
    readonly owner: ContextIdentityRef
    readonly folders: ReadonlyArray<AccountFolderChange>
  }) =>
    Effect.gen(function* () {
      yield* resumeOnce
      if (input.folders.length === 0) return yield* Effect.void
      const current = yield* files(input.owner)
      for (const change of input.folders) {
        if (change.kind !== "rename") continue
        const held = current.folders.find(
          (folder) => folder.folderId === change.before.folderId,
        )
        if (held === undefined || !held.owned)
          return yield* new AccountFolderRefused({
            message: "The Folder is no longer owned by this person.",
          })
        const [taken] = yield* nameInUse({
          owner: input.owner,
          displayName: change.displayName,
          except: held.folderId,
        })
        if (taken !== undefined)
          return yield* new AccountFolderRefused({
            message: `You already have a folder named ${taken.displayName}. Choose another name.`,
          })
        const same =
          held.displayName === change.displayName &&
          held.mentionHandle === change.mentionHandle
        if (!same && held.revision !== change.before.revision)
          return yield* new AccountFolderRefused({
            message:
              "The Folder changed after this request; read folders.json again.",
          })
      }
      yield* accountSpaceOf(input.owner)
      for (const change of input.folders) {
        if (change.kind === "create") {
          yield* create({
            owner: input.owner,
            definition:
              change.attachTo === undefined
                ? change.definition
                : { ...change.definition, attachTo: change.attachTo },
          })
        } else if (change.kind === "cancel") {
          yield* cancel(change.folderId)
        } else {
          if (change.before.folderId === undefined)
            return yield* new AccountFolderRefused({
              message: "A Folder rename requires its registered identity.",
            })
          yield* repository.rename(input.owner, {
            folderId: change.before.folderId,
            displayName: change.displayName,
            mentionHandle: change.mentionHandle,
            expectedNames: change.before,
          })
        }
      }
      return yield* Effect.void
    })
  return { files, perform }
})
