import { Action, Resource } from "@outer/constellation"
import { SecretNameSchema } from "@outer/gate/contracts/account-settings"
import {
  PasswordApprovalFields,
  PasswordEntrySchema,
  PasswordFieldValuesSchema,
  PasswordHolderSchema,
  PasswordKindSchema,
  PasswordRemoveResultSchema,
  type PasswordSaveCommand,
  PasswordSecretSchema,
  PasswordSiteSchema,
  PasswordSourceIdSchema,
  PasswordUsernameSchema,
  VaultPlaceSchema,
  VaultViewSchema,
} from "@outer/gate/contracts/passwords"
import { SpaceListResultSchema } from "@outer/gate/contracts/spaces"
import {
  Context,
  Effect,
  Layer,
  Option,
  Schema,
  Scope,
  type Types,
} from "effect"
import type {
  ClientGatewayFetch,
  ClientGatewayRequest,
} from "#internal/gateway-request"

const SpaceIdSchema = Schema.NonEmptyString

export const VaultCommandSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("list") }),
  Schema.Struct({
    kind: Schema.Literal("save_password"),
    spaceId: SpaceIdSchema,
    holder: PasswordHolderSchema,
    site: PasswordSiteSchema,
    username: PasswordUsernameSchema,
    passwordKind: PasswordKindSchema,
    password: PasswordSecretSchema,
    name: Schema.optional(SecretNameSchema),
    ...PasswordApprovalFields,
    sourceId: Schema.optionalKey(PasswordSourceIdSchema),
    fieldValues: Schema.optionalKey(PasswordFieldValuesSchema),
  }),
  Schema.Struct({
    kind: Schema.Literal("remove_password"),
    spaceId: SpaceIdSchema,
    holder: PasswordHolderSchema,
    site: PasswordSiteSchema,
    username: PasswordUsernameSchema,
  }),
])
export type VaultCommand = typeof VaultCommandSchema.Type

export const VaultSnapshotPlaceSchema = Schema.Struct({
  ...VaultPlaceSchema.fields,
  name: Schema.String,
  avatar: Schema.optional(Schema.String),
})
export type VaultSnapshotPlace = typeof VaultSnapshotPlaceSchema.Type

export const VaultSnapshotSchema = Schema.Struct({
  places: Schema.Array(VaultSnapshotPlaceSchema),
})
export type VaultSnapshot = typeof VaultSnapshotSchema.Type

export const VaultUnavailableSchema = Schema.TaggedStruct("VaultUnavailable", {
  reason: Schema.Literals(["unavailable", "refused"]),
  message: Schema.optional(Schema.String),
  redacted: Schema.Literal(true),
})
export type VaultUnavailable = typeof VaultUnavailableSchema.Type
export const vaultUnavailable = (
  reason: VaultUnavailable["reason"],
  message?: string,
): VaultUnavailable => ({
  _tag: "VaultUnavailable",
  reason,
  ...(message === undefined ? {} : { message }),
  redacted: true,
})

export const VaultResultSchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("success"),
    snapshot: VaultSnapshotSchema,
  }),
  Schema.Struct({
    kind: Schema.Literal("failed"),
    failure: VaultUnavailableSchema,
  }),
])
export type VaultResult = typeof VaultResultSchema.Type

export class OuterClientVault extends Context.Service<
  OuterClientVault,
  {
    readonly command: (
      command: VaultCommand,
    ) => Effect.Effect<VaultSnapshot, VaultUnavailable>
  }
>()("@outer/client/OuterClientVault") {}

export const makeVaultLayer = (
  invoke: (command: VaultCommand) => Promise<VaultResult>,
) =>
  Layer.succeed(OuterClientVault, {
    command: (command) =>
      Effect.tryPromise(() => invoke(command)).pipe(
        Effect.mapError(() => vaultUnavailable("unavailable")),
        Effect.flatMap((value) =>
          Schema.decodeUnknownEffect(VaultResultSchema)(value).pipe(
            Effect.mapError(() => vaultUnavailable("refused")),
          ),
        ),
        Effect.flatMap((result) =>
          result.kind === "success"
            ? Effect.succeed(result.snapshot)
            : Effect.fail(result.failure),
        ),
      ),
  })

const passwordsPath = "/gateway/v1/internal/users/me/passwords"
const spacesPath = "/gateway/v1/internal/spaces"

const RefusalBodySchema = Schema.Struct({
  data: Schema.Struct({ message: Schema.String }),
})

const PLACE_NAME = { account: "Account", keychain: "Keychain" } as const

export const makeVaultGatewayCommand = (input: {
  readonly request: ClientGatewayFetch
}) => {
  const call = <A>(
    path: string,
    schema: Schema.Decoder<A>,
    method: ClientGatewayRequest["method"] = "GET",
    body?: unknown,
  ) =>
    Effect.tryPromise((signal) =>
      input.request({
        method,
        path,
        signal,
        ...(body === undefined ? {} : { body }),
      }),
    ).pipe(
      Effect.timeout("30 seconds"),
      Effect.mapError(() => vaultUnavailable("unavailable")),
      Effect.flatMap((response) =>
        response.status >= 200 && response.status < 300
          ? Effect.succeed(response.body)
          : Effect.fail(
              response.status >= 500
                ? vaultUnavailable("unavailable")
                : vaultUnavailable(
                    "refused",
                    Option.getOrUndefined(
                      Option.map(
                        Schema.decodeUnknownOption(RefusalBodySchema)(
                          response.body,
                        ),
                        (refusal) => refusal.data.message,
                      ),
                    ),
                  ),
            ),
      ),
      Effect.flatMap((value) =>
        Schema.decodeUnknownEffect(
          Schema.Struct({ ok: Schema.Literal(true), data: schema }),
        )(value).pipe(Effect.mapError(() => vaultUnavailable("refused"))),
      ),
      Effect.map((envelope) => envelope.data),
    )
  const run = (command: VaultCommand) => {
    if (command.kind === "list") return Effect.void
    if (command.kind === "save_password") {
      const payload: Types.Mutable<PasswordSaveCommand> = {
        spaceId: command.spaceId,
        holder: command.holder,
        site: command.site,
        username: command.username,
        kind: command.passwordKind,
        password: command.password,
      }
      if (command.name !== undefined) payload.name = command.name
      if (command.requireApproval === true) payload.requireApproval = true
      if (command.sourceId !== undefined) payload.sourceId = command.sourceId
      if (command.fieldValues !== undefined)
        payload.fieldValues = command.fieldValues
      return call(passwordsPath, PasswordEntrySchema, "POST", payload)
    }
    return call(`${passwordsPath}/remove`, PasswordRemoveResultSchema, "POST", {
      spaceId: command.spaceId,
      holder: command.holder,
      site: command.site,
      username: command.username,
    })
  }
  return (value: VaultCommand): Effect.Effect<VaultResult> =>
    Effect.gen(function* () {
      const command = yield* Schema.decodeUnknownEffect(VaultCommandSchema, {
        onExcessProperty: "error",
      })(value).pipe(Effect.mapError(() => vaultUnavailable("refused")))
      yield* Effect.asVoid(run(command))
      const { view, spaces } = yield* Effect.all(
        {
          view: call(passwordsPath, VaultViewSchema),
          spaces: call(spacesPath, SpaceListResultSchema),
        },
        { concurrency: "unbounded" },
      )
      const listed = new Map(spaces.spaces.map((space) => [space.id, space]))
      return {
        kind: "success" as const,
        snapshot: {
          places: view.places.map((place) => {
            const space =
              place.kind === "space" || place.kind === "external"
                ? listed.get(place.spaceId)
                : undefined
            const spaceName =
              space === undefined
                ? "A Space"
                : space.displayName.trim() || space.slug
            const name =
              place.kind === "external"
                ? [
                    place.sourceDisplayName ??
                      place.sourceId ??
                      "External vault",
                    ...(place.sourceVault === undefined
                      ? []
                      : [place.sourceVault]),
                    spaceName,
                  ].join(" · ")
                : place.kind !== "space"
                  ? PLACE_NAME[place.kind]
                  : spaceName
            return {
              ...place,
              name,
              ...(place.kind === "space" && space?.spaceAvatar
                ? { avatar: space.spaceAvatar }
                : {}),
            }
          }),
        },
      }
    }).pipe(
      Effect.catch((failure) =>
        Effect.succeed({ kind: "failed" as const, failure }),
      ),
    )
}

export const VaultResource = Resource.define({
  id: "settings.vault",
  input: Schema.Struct({ version: Schema.Literal(1) }),
  value: VaultSnapshotSchema,
  failure: VaultUnavailableSchema,
  requires: [OuterClientVault] as const,
  key: { codec: Schema.String, select: () => "user" },
  mode: "request",
  refreshOn: "none",
  acquire: () =>
    Effect.gen(function* () {
      yield* Scope.Scope
      return yield* (yield* OuterClientVault).command({ kind: "list" })
    }),
})

export const VaultAction = Action.define({
  id: "settings.vault.update",
  input: VaultCommandSchema,
  success: VaultSnapshotSchema,
  failure: VaultUnavailableSchema,
  requires: [OuterClientVault],
  concurrency: { policy: "serialize" },
  diagnostics: {
    codec: Schema.Struct({ redacted: Schema.Literal(true) }),
    map: () => ({ redacted: true }),
  },
  failurePresentation: {
    codec: Schema.Struct({ label: Schema.String }),
    map: (failure) => ({
      label:
        failure.message ?? "The vault could not be updated. Please try again.",
    }),
  },
  run: ({ input }) =>
    Effect.flatMap(OuterClientVault, (service) => service.command(input)),
})
