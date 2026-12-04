import { Schema } from "effect"

import { ProtocolIdSchema } from "./ids.js"

/**
 * The declared-authority vocabulary (T601).
 *
 * Each protocol module states what its operations imply; the entitlement
 * vocabulary therefore *derives from the registry* rather than being a
 * free-floating taxonomy. This is the small, closed set the trust chain
 * computes over: fs scopes with path parameters, network with host patterns,
 * model spend, child-run spawning, inter-space invocation, secret scopes,
 * provider rights (T604), and isolation-class demands (T607).
 *
 * Staging honesty (§8): these declarations are the *declared* rung of the
 * ladder (declared → displayed → structural → isolated). T602 grants bound
 * them; T603's resolver ceiling enforces them structurally.
 */

const NonEmptyTrimmedString = Schema.Trim.check(Schema.isMinLength(1))

/**
 * A network host pattern: a hostname, optionally wildcarded at the left
 * label (`*.linear.app`), or the bare `*` for provider-determined egress.
 */
export const AuthorityHostPatternSchema = Schema.String.check(
  Schema.isPattern(/^(\*|(\*\.)?[a-z0-9]+(?:[.-][a-z0-9]+)*(?::\d{1,5})?)$/i),
)
export type AuthorityHostPattern = Schema.Schema.Type<
  typeof AuthorityHostPatternSchema
>

/**
 * An fs scope's path: either a concrete path pattern or a named parameter
 * filled from declaration data (e.g. workspace mounts) at instantiation.
 */
export const AuthorityFsPathSchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("pattern"),
    pattern: NonEmptyTrimmedString,
  }),
  Schema.Struct({
    kind: Schema.Literal("parameter"),
    parameter: NonEmptyTrimmedString,
  }),
])
export type AuthorityFsPath = Schema.Schema.Type<typeof AuthorityFsPathSchema>

export const AuthorityFsAccessSchema = Schema.Literals(["read", "read_write"])
export type AuthorityFsAccess = Schema.Schema.Type<
  typeof AuthorityFsAccessSchema
>

/**
 * Place isolation classes, weakest to strongest (T607's vocabulary:
 * place providers declare theirs; requirements demand a minimum).
 */
export const AuthorityIsolationClassSchema = Schema.Literals([
  "process",
  "container",
  "vm",
])
export type AuthorityIsolationClass = Schema.Schema.Type<
  typeof AuthorityIsolationClassSchema
>

/** Filesystem scope, path-parameterizable. */
export const FsAuthoritySchema = Schema.Struct({
  kind: Schema.Literal("fs"),
  access: AuthorityFsAccessSchema,
  path: AuthorityFsPathSchema,
})

/** Network egress to the named host patterns. */
export const NetworkAuthoritySchema = Schema.Struct({
  kind: Schema.Literal("network"),
  hosts: Schema.Array(AuthorityHostPatternSchema).check(Schema.isMinLength(1)),
})

/** Spends model budget (tokens / provider capacity). */
export const ModelSpendAuthoritySchema = Schema.Struct({
  kind: Schema.Literal("model_spend"),
})

/** Spawns runs (child runs, triggered runs). */
export const ChildRunSpawnAuthoritySchema = Schema.Struct({
  kind: Schema.Literal("child_run_spawn"),
})

/** Invokes callables/intents on other spaces (T606 checks this). */
export const InterSpaceAttemptAuthoritySchema = Schema.Struct({
  kind: Schema.Literal("inter_space_attempt"),
})

/** Reads secrets within the named scope (pattern; T903/T904 alignment). */
export const SecretAuthoritySchema = Schema.Struct({
  kind: Schema.Literal("secret"),
  scope: NonEmptyTrimmedString,
})

/**
 * The right to *provide* the named kernel-adjacent protocol (T604) — the
 * rejected "system extension tier" living in grants. Face-sensitive by
 * definition: profile computation includes these entries only for protocols
 * a bundle *provides*, never for protocols it merely requires.
 */
export const ProviderRightAuthoritySchema = Schema.Struct({
  kind: Schema.Literal("provider_right"),
  protocol: ProtocolIdSchema,
})

/** Demands a minimum place isolation class (T607 enforces). */
export const IsolationClassAuthoritySchema = Schema.Struct({
  kind: Schema.Literal("isolation_class"),
  minimum: AuthorityIsolationClassSchema,
})

/**
 * One declared-authority entry. A closed, first-party vocabulary (the
 * branch test: no third-party extension pressure — new kinds are amendments
 * here, not registry plugins).
 */
export const AuthorityDeclarationSchema = Schema.Union([
  FsAuthoritySchema,
  NetworkAuthoritySchema,
  ModelSpendAuthoritySchema,
  ChildRunSpawnAuthoritySchema,
  InterSpaceAttemptAuthoritySchema,
  SecretAuthoritySchema,
  ProviderRightAuthoritySchema,
  IsolationClassAuthoritySchema,
])
export type AuthorityDeclaration = Schema.Schema.Type<
  typeof AuthorityDeclarationSchema
>
export type AuthorityKind = AuthorityDeclaration["kind"]

/**
 * The plain (encoded, brand-free) authoring shape (§2.2: author-facing
 * surfaces take plain objects; `Protocol.make` decodes them).
 */
export type AuthorityDeclarationInput = Schema.Codec.Encoded<
  typeof AuthorityDeclarationSchema
>

export const decodeAuthorityDeclarations = Schema.decodeUnknownSync(
  Schema.Array(AuthorityDeclarationSchema),
)
