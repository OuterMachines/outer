import { Schema } from "effect"

const NonEmptyStringSchema = Schema.Trim.check(Schema.isMinLength(1))

export const PluginCredentialOperationSchema = Schema.Literals([
  "oauth.login",
  "oauth.refresh",
  "account.check",
  "account.remove",
]).annotate({
  description:
    "A credential operation the plugin's code runs on the host: a sign-in, a refresh, the check of a pasted secret that names its account, or the undoing at the provider of what that check set up, when the person removes the account.",
})
export type PluginCredentialOperation =
  typeof PluginCredentialOperationSchema.Type

export const PluginCredentialOperationAdapterSchema = Schema.Struct({
  httpRoutes: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        subjectProviderId: NonEmptyStringSchema,
        operation: PluginCredentialOperationSchema,
        method: Schema.Literals(["GET", "POST"]),
        url: NonEmptyStringSchema.annotate({
          description:
            "The exact HTTPS URL the operation may call, with no query. A path segment that is only `*` matches any one non-empty segment, such as the id in https://api.github.com/app/installations/*/access_tokens.",
        }),
        sessionAuthorization: Schema.optionalKey(Schema.Literal("bearer")),
      }),
    ),
  ),
  adapterId: NonEmptyStringSchema,
  targetKind: Schema.Literals(["providerAuth", "credentialProviderRegistry"]),
  targetProviderId: NonEmptyStringSchema,
  subjectProviderIds: Schema.Array(NonEmptyStringSchema).check(
    Schema.isMinLength(1),
  ),
  operations: Schema.Array(PluginCredentialOperationSchema).check(
    Schema.isMinLength(1),
  ),
  timeoutMs: Schema.Int.check(
    Schema.isGreaterThanOrEqualTo(1_000),
    Schema.isLessThanOrEqualTo(960_000),
  ),
}).check(
  Schema.makeFilter((adapter) => {
    for (const route of adapter.httpRoutes ?? []) {
      if (
        !adapter.subjectProviderIds.includes(route.subjectProviderId) ||
        !adapter.operations.includes(route.operation) ||
        !URL.canParse(route.url)
      )
        return "OAuth HTTP routes must belong to an enrolled provider and operation."
      const url = new URL(route.url)
      if (
        url.protocol !== "https:" ||
        url.username ||
        url.password ||
        url.search ||
        url.hash ||
        url.href !== route.url
      )
        return "OAuth HTTP routes require a canonical HTTPS URL without credentials, query, or fragment."
      if (
        url.pathname
          .split("/")
          .some((segment) => segment.includes("*") && segment !== "*")
      )
        return "An OAuth HTTP route's `*` stands for a whole path segment."
    }
    if (
      new Set(adapter.subjectProviderIds).size !==
      adapter.subjectProviderIds.length
    ) {
      return "Credential operation adapter subject providers must be unique."
    }
    return new Set(adapter.operations).size === adapter.operations.length
      ? undefined
      : "Credential operation adapter operations must be unique."
  }),
)

export const PluginCredentialHttpRouteSchema = Schema.Struct({
  scheme: Schema.Literals(["http", "https"]),
  hostname: NonEmptyStringSchema.check(Schema.isLowercased()),
  port: Schema.Int.check(
    Schema.isGreaterThanOrEqualTo(1),
    Schema.isLessThanOrEqualTo(65_535),
  ),
  methods: Schema.Array(
    NonEmptyStringSchema.check(Schema.isUppercased()),
  ).check(Schema.isMinLength(1)),
  pathPrefix: NonEmptyStringSchema.check(Schema.isPattern(/^\//u)),
  credentialLocations: Schema.Array(
    Schema.Literals([
      "authorization_header",
      "named_header",
      "query_parameter",
      "request_body_field",
    ]),
  ).check(Schema.isMinLength(1)),
}).check(
  Schema.makeFilter((route) => {
    if (new Set(route.methods).size !== route.methods.length) {
      return "Credential HTTP route methods must be unique."
    }
    return new Set(route.credentialLocations).size ===
      route.credentialLocations.length
      ? undefined
      : "Credential HTTP route locations must be unique."
  }),
)

export const PluginCredentialHttpAdapterSchema = Schema.Struct({
  adapterId: NonEmptyStringSchema,
  credentialProviderIds: Schema.optional(Schema.Array(NonEmptyStringSchema)),
  routes: Schema.Array(PluginCredentialHttpRouteSchema).check(
    Schema.isMinLength(1),
  ),
})
export const PluginHostDeclarationsSchema = Schema.Struct({
  credentialOperationAdapters: Schema.optional(
    Schema.Array(PluginCredentialOperationAdapterSchema),
  ),
  credentialHttpAdapters: Schema.optional(
    Schema.Array(PluginCredentialHttpAdapterSchema),
  ),
})

export type PluginHostDeclarations = typeof PluginHostDeclarationsSchema.Type
