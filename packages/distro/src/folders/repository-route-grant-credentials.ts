import { outerUserSpaces } from "#outer/database/space-ownership-schema"
import { withSqliteTransaction } from "#outer/database/sqlite-transaction"
import {
  OwnerPrincipalRefSchema,
  ownerPrincipalRefsEqual,
  type OwnerPrincipalRef,
} from "@outer/gate/contracts/owner-principal"
import {
  FolderCredentialTargetSchema,
  type ConfigureFolderCredentialBindingInput,
} from "@outer/gate/contracts/folder-credential-binding"
import {
  SqliteGatewayDatabase,
  type SqliteGatewayDatabaseService,
} from "@outer/gate-adapters/sqlite"
import { and, eq } from "drizzle-orm"
import { Context, Effect, Layer, Option, Schema } from "effect"
import { FleetSpaceCredentialAuthority } from "#outer/fleet/space-credential-authority"
import { canonicalJson } from "#outer/space-lanes/canonical-json"
import { ProviderCredentialCatalog } from "#outer/credentials/provider-credential-catalog"
import {
  outerSpaceFolderCredentialBindings,
  outerSpaceFolders,
} from "#outer/database/space-folder-schema"
import type { RepositoryRouteGrant } from "#outer/egress/repository-route-grant"
import { SpaceFolderRepository } from "#outer/folders/repository"
import {
  FolderCredentialRefResolver,
  FolderCredentialRefResolverError,
  type FolderCredentialRefResolverApi,
} from "#outer/folders/repository-route-grant-launch"

const StoredTargetSchema = Schema.Struct({
  personId: Schema.String,
  ownerPrincipal: OwnerPrincipalRefSchema,
  target: FolderCredentialTargetSchema,
})
const storedTargetJson = Schema.fromJsonString(StoredTargetSchema)
const unavailable = () =>
  new FolderCredentialRefResolverError({
    code: "binding_unavailable",
    message:
      "The exact active Folder credential binding is unavailable or stale.",
  })

export class RepositoryRouteCredentialAuthority extends Context.Service<
  RepositoryRouteCredentialAuthority,
  {
    readonly configure: (
      actor: OwnerPrincipalRef,
      personId: string,
      input: ConfigureFolderCredentialBindingInput,
    ) => Effect.Effect<
      { readonly configured: true },
      FolderCredentialRefResolverError
    >
    readonly resolve: FolderCredentialRefResolverApi["resolve"]
    readonly validateGrant: (
      grant: RepositoryRouteGrant,
    ) => Effect.Effect<void, FolderCredentialRefResolverError>
  }
>()("@outer/distro/RepositoryRouteCredentialAuthority") {}

function makeRepositoryRouteCredentialAuthority(input: {
  readonly database: SqliteGatewayDatabaseService
  readonly folders: Pick<
    Context.Service.Shape<typeof SpaceFolderRepository>,
    "get"
  >
  readonly catalog: Context.Service.Shape<typeof ProviderCredentialCatalog>
  readonly custody?: Pick<
    Context.Service.Shape<typeof FleetSpaceCredentialAuthority>,
    "current"
  >
}) {
  const { database, folders, catalog } = input
  const db = database.db
  const validateTarget = (
    personId: string,
    target: Schema.Schema.Type<typeof FolderCredentialTargetSchema>,
    owner: OwnerPrincipalRef,
    spaceId: string,
    remote?: string,
  ) =>
    Effect.gen(function* () {
      const ref = target.ref
      if (ref.kind === "space_credential_ref") {
        if (
          !input.custody ||
          ref.spaceId !== spaceId ||
          !ownerPrincipalRefsEqual(ref.owner, owner)
        )
          return yield* Effect.fail(unavailable())
        const current = yield* input.custody.current(ref)
        if (
          current.factId !== ref.grantFactId ||
          current.record.credentialVersion !== ref.credentialVersion ||
          current.record.revocationGeneration !== ref.revocationGeneration ||
          current.record.subject.kind === "password" ||
          current.record.subject.kind === "secret" ||
          (remote !== undefined &&
            !current.record.subject.repositories.includes(remote))
        )
          return yield* Effect.fail(unavailable())
        return yield* Effect.void
      }
      const profile = yield* catalog.get({
        personId,
        providerId: ref.providerId,
      })
      const current = profile.credentialRef
      if (
        !current ||
        current.credentialRefId !== ref.credentialRefId ||
        current.credentialVersionId !== ref.credentialVersionId ||
        current.versionFingerprint !== ref.versionFingerprint
      )
        return yield* Effect.fail(unavailable())
      return yield* Effect.void
    }).pipe(Effect.mapError(() => unavailable()))
  const read = (folderId: string, spaceId: string, bindingId: string) =>
    db
      .select({
        binding: outerSpaceFolderCredentialBindings,
        folder: outerSpaceFolders,
        space: outerUserSpaces,
      })
      .from(outerSpaceFolderCredentialBindings)
      .innerJoin(
        outerSpaceFolders,
        eq(
          outerSpaceFolders.folderId,
          outerSpaceFolderCredentialBindings.folderId,
        ),
      )
      .innerJoin(
        outerUserSpaces,
        eq(outerUserSpaces.id, outerSpaceFolders.spaceId),
      )
      .where(
        and(
          eq(outerSpaceFolderCredentialBindings.bindingId, bindingId),
          eq(outerSpaceFolderCredentialBindings.folderId, folderId),
          eq(outerSpaceFolderCredentialBindings.spaceId, spaceId),
          eq(outerSpaceFolders.spaceId, spaceId),
          eq(outerSpaceFolderCredentialBindings.status, "active"),
          eq(outerSpaceFolders.status, "active"),
          eq(
            outerSpaceFolderCredentialBindings.generation,
            outerSpaceFolders.generation,
          ),
          eq(outerSpaceFolderCredentialBindings.bindingKind, "secret_binding"),
        ),
      )
      .get()
      .pipe(
        Effect.mapError(() => unavailable()),
        Effect.flatMap((row) =>
          row ? Effect.succeed(row) : Effect.fail(unavailable()),
        ),
      )
  const resolve: FolderCredentialRefResolverApi["resolve"] = (input) =>
    Effect.gen(function* () {
      if (input.credentialBinding.kind !== "secret_binding")
        return yield* Effect.fail(unavailable())
      const row = yield* read(
        input.folderId,
        input.spaceId,
        input.credentialBinding.bindingId,
      )
      if (!row.binding.hostCredentialTargetJson)
        return yield* Effect.fail(unavailable())
      const stored = yield* Schema.decodeUnknownEffect(storedTargetJson)(
        row.binding.hostCredentialTargetJson,
      ).pipe(Effect.mapError(() => unavailable()))
      const ownerId =
        stored.ownerPrincipal.kind === "context_identity"
          ? stored.ownerPrincipal.contextIdentityId
          : stored.ownerPrincipal.collectiveContextId
      if (
        (stored.target.ref.kind === "credential_ref" &&
          stored.personId !== input.personId) ||
        row.space.ownerPrincipalKind !== stored.ownerPrincipal.kind ||
        row.space.ownerPrincipalId !== ownerId
      )
        return yield* Effect.fail(unavailable())
      yield* validateTarget(
        input.personId,
        stored.target,
        stored.ownerPrincipal,
        input.spaceId,
        input.remote || undefined,
      )
      return { ...stored.target, providerNarrowing: "unsupported" as const }
    })
  return RepositoryRouteCredentialAuthority.of({
    resolve,
    configure: (actor, personId, input) =>
      withSqliteTransaction(
        Effect.gen(function* () {
          const folder = yield* folders
            .get(actor, input.folderId)
            .pipe(Effect.mapError(() => unavailable()))
          if (
            folder.generation !== input.expectedGeneration ||
            folder.credentialBinding?.kind !== "secret_binding" ||
            folder.credentialBinding.bindingId !== input.bindingId
          )
            return yield* Effect.fail(unavailable())
          yield* validateTarget(personId, input.target, actor, folder.spaceId)
          const row = yield* read(
            input.folderId,
            folder.spaceId,
            input.bindingId,
          )
          const targetJson = yield* Schema.encodeEffect(storedTargetJson)({
            personId,
            ownerPrincipal: actor,
            target: {
              ...input.target,
              schemes: [...new Set(input.target.schemes)],
            },
          }).pipe(Effect.mapError(() => unavailable()))
          const changed = yield* db
            .update(outerSpaceFolderCredentialBindings)
            .set({
              hostCredentialTargetJson: targetJson,
              updatedAt: new Date().toISOString(),
            })
            .where(
              and(
                eq(
                  outerSpaceFolderCredentialBindings.bindingId,
                  input.bindingId,
                ),
                eq(
                  outerSpaceFolderCredentialBindings.folderId,
                  folder.folderId,
                ),
                eq(outerSpaceFolderCredentialBindings.spaceId, folder.spaceId),
                eq(
                  outerSpaceFolderCredentialBindings.generation,
                  row.folder.generation,
                ),
                eq(outerSpaceFolderCredentialBindings.status, "active"),
              ),
            )
            .returning({
              bindingId: outerSpaceFolderCredentialBindings.bindingId,
            })
            .all()
            .pipe(Effect.mapError(() => unavailable()))
          if (changed.length !== 1) return yield* Effect.fail(unavailable())
          return { configured: true as const }
        }),
        database,
      ),
    validateGrant: (grant) =>
      Effect.gen(function* () {
        const source = grant.sourceBinding
        if (!source) return yield* Effect.fail(unavailable())
        const row = yield* read(
          source.folderId,
          grant.spaceId,
          source.bindingId,
        )
        if (row.folder.generation !== source.folderGeneration)
          return yield* Effect.fail(unavailable())
        const credential = yield* resolve({
          personId: grant.personId,
          spaceId: grant.spaceId,
          folderId: source.folderId,
          remote: "",
          credentialBinding: {
            kind: "secret_binding",
            bindingId: source.bindingId,
          },
        })
        if (
          !credential ||
          canonicalJson(credential.ref) !==
            canonicalJson(grant.credential.ref) ||
          credential.username !== grant.credential.username ||
          credential.schemes.join("\0") !== grant.credential.schemes.join("\0")
        )
          return yield* Effect.fail(unavailable())
        return yield* Effect.void
      }),
  })
}

export const repositoryRouteCredentialAuthorityLayer = Layer.effect(
  RepositoryRouteCredentialAuthority,
  Effect.gen(function* () {
    return makeRepositoryRouteCredentialAuthority({
      database: yield* SqliteGatewayDatabase,
      folders: yield* SpaceFolderRepository,
      catalog: yield* ProviderCredentialCatalog,
      custody: Option.getOrUndefined(
        yield* Effect.serviceOption(FleetSpaceCredentialAuthority),
      ),
    })
  }),
)

export const folderCredentialRefResolverLayer = Layer.effect(
  FolderCredentialRefResolver,
  RepositoryRouteCredentialAuthority.use((authority) =>
    Effect.succeed(
      FolderCredentialRefResolver.of({ resolve: authority.resolve }),
    ),
  ),
)
