import { SecretNameSchema } from "@outer/gate/contracts/account-settings"
import { Schema, type Types } from "effect"

const DNS_LABEL = "[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?"
const IPV4_PATTERN = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/u
const IPV6_PATTERN = /^[0-9a-f:.]+$/u

const ipv4Octets = (host: string) => {
  const match = IPV4_PATTERN.exec(host)
  if (match === null) return undefined
  const parts = match.slice(1)
  return parts.every(
    (part) => String(Number(part)) === part && Number(part) <= 255,
  )
    ? parts.map(Number)
    : undefined
}

const canonicalIpv6 = (host: string) =>
  host.includes(":") &&
  IPV6_PATTERN.test(host) &&
  URL.canParse(`http://[${host}]/`)
    ? new URL(`http://[${host}]/`).hostname.slice(1, -1)
    : undefined

const MAPPED_IPV4_PATTERN = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/u

const mappedIpv4 = (host: string) => {
  const canonical = canonicalIpv6(host)
  const match =
    canonical === undefined ? null : MAPPED_IPV4_PATTERN.exec(canonical)
  if (match === null) return undefined
  const [high = 0, low = 0] = match
    .slice(1)
    .map((group) => Number.parseInt(group, 16))
  return [high >> 8, high & 0xff, low >> 8, low & 0xff].join(".")
}

const asIpv4 = (host: string) => mappedIpv4(host) ?? host

const unbracketed = (host: string) =>
  host.startsWith("[") && host.endsWith("]") ? host.slice(1, -1) : host

const privateIpv4 = (host: string) => {
  const octets = ipv4Octets(asIpv4(host))
  if (octets === undefined) return false
  const [first = -1, second = -1] = octets
  return (
    first === 10 ||
    (first === 172 && second >= 16 && second <= 31) ||
    (first === 192 && second === 168) ||
    (first === 169 && second === 254)
  )
}

const privateIpv6 = (host: string) => {
  const canonical = canonicalIpv6(host)
  if (canonical === undefined || mappedIpv4(host) !== undefined) return false
  const first = Number.parseInt(canonical.split(":")[0] || "0", 16)
  return (first & 0xfe00) === 0xfc00 || (first & 0xffc0) === 0xfe80
}

const LOCAL_SUFFIXES = ["local", "lan"] as const

export const passwordSiteIsLoopback = (site: string) =>
  ipv4Octets(asIpv4(site))?.[0] === 127 ||
  canonicalIpv6(site) === "::1" ||
  site === "localhost" ||
  site.endsWith(".localhost")

export const passwordSiteIsLocalSuffix = (site: string) =>
  LOCAL_SUFFIXES.some((suffix) => site === suffix)

export const passwordSiteIsLocal = (site: string) =>
  !passwordSiteIsLoopback(site) &&
  !passwordSiteIsLocalSuffix(site) &&
  (privateIpv4(site) ||
    privateIpv6(site) ||
    LOCAL_SUFFIXES.some((suffix) => site.endsWith(`.${suffix}`)) ||
    (!site.includes(".") && !site.includes(":")))

const SITE_PATTERN = new RegExp(
  `^(?:${DNS_LABEL}(?:\\.${DNS_LABEL})*|[0-9a-f.]*:[0-9a-f:.]*)$`,
  "u",
)

export const PasswordSiteSchema = Schema.String.check(
  Schema.isMaxLength(253),
  Schema.isPattern(SITE_PATTERN),
).annotate({
  description:
    "The site a password belongs to: its lowercase host name, such as github.com, or a private network address or local name, such as 192.168.1.10 or router.local.",
})
export type PasswordSite = Schema.Schema.Type<typeof PasswordSiteSchema>

export const passwordSiteMatches = (host: string, site: string) => {
  const bare = unbracketed(host)
  if (bare === site) return true
  const address = canonicalIpv6(site)
  if (address !== undefined) return canonicalIpv6(bare) === address
  if (ipv4Octets(site) !== undefined) return false
  return bare.endsWith(`.${site}`)
}

const UNSAFE_PATH_PREFIX = /[?#%\\\s\u0000-\u001f\u007f]/u
const DOT_SEGMENT = /(?:^|\/)\.{1,2}(?:\/|$)/u
const ENCODED_SEGMENT_CHARACTER = /%(?:2f|5c|2e)/iu

export const PasswordPathPrefixSchema = Schema.String.check(
  Schema.isMinLength(1),
  Schema.isMaxLength(1024),
  Schema.isPattern(/^\//u),
  Schema.makeFilter((prefix: string) =>
    UNSAFE_PATH_PREFIX.test(prefix) || DOT_SEGMENT.test(prefix)
      ? "A path prefix is a plain path such as /v1/repos, with no query, fragment, percent-encoding, backslash or dot segment."
      : undefined,
  ),
).annotate({
  description:
    "A path the password may be sent under. It matches whole segments: /v1 matches /v1 and /v1/x but not /v10. The query string is not considered.",
})

export const PasswordMethodSchema = Schema.String.check(
  Schema.isPattern(/^[A-Z]{1,32}$/u),
).annotate({
  description: "An upper-case HTTP method name, such as GET or POST.",
})

export const PasswordScopeFields = {
  paths: Schema.optionalKey(
    Schema.Array(PasswordPathPrefixSchema).check(
      Schema.isMinLength(1),
      Schema.isMaxLength(32),
    ),
  ).annotate({
    description:
      "The paths on its site the password may be sent under. Left out, any path.",
  }),
  methods: Schema.optionalKey(
    Schema.Array(PasswordMethodSchema).check(
      Schema.isMinLength(1),
      Schema.isMaxLength(16),
    ),
  ).annotate({
    description:
      "The HTTP methods the password may be sent with. Left out, any method.",
  }),
}

export const PasswordScopeSchema = Schema.Struct(PasswordScopeFields)
export type PasswordScope = Schema.Schema.Type<typeof PasswordScopeSchema>

export const passwordScopeOf = (value: {
  readonly paths?: ReadonlyArray<string> | undefined
  readonly methods?: ReadonlyArray<string> | undefined
}): PasswordScope => {
  const scope: Types.Mutable<PasswordScope> = {}
  if (value.paths !== undefined) scope.paths = value.paths
  if (value.methods !== undefined) scope.methods = value.methods
  return scope
}

const hasUnsafePathSegment = (path: string) =>
  path.includes("\\") ||
  path.split("/").some((segment) => segment === "." || segment === "..")

export const passwordPathMatches = (
  path: string,
  paths: ReadonlyArray<string> | undefined,
) =>
  paths === undefined ||
  (!ENCODED_SEGMENT_CHARACTER.test(path) &&
    !hasUnsafePathSegment(path) &&
    paths.some((prefix) => {
      const base = prefix.replace(/\/+$/u, "")
      return path === base || path.startsWith(`${base}/`)
    }))

export const passwordMethodMatches = (
  method: string,
  methods: ReadonlyArray<string> | undefined,
) => methods === undefined || methods.includes(method)

export const PasswordUsernameSchema = Schema.String.check(
  Schema.isMinLength(1),
  Schema.isMaxLength(512),
  Schema.isPattern(/^[^\u0000-\u001f\u007f]+$/u),
)
export type PasswordUsername = Schema.Schema.Type<typeof PasswordUsernameSchema>

export const PasswordSecretSchema = Schema.String.check(
  Schema.isMinLength(1),
  Schema.isMaxLength(8192),
)

export const PASSWORD_ONE_TIME_CODE_FIELD = "one_time_code" as const

export const PasswordFieldNameSchema = Schema.String.check(
  Schema.isPattern(/^[a-z][a-z0-9_]{0,31}$/u),
  Schema.makeFilter((name: string) =>
    name === "username" || name === "password"
      ? "Every login has its username and password; name another field."
      : undefined,
  ),
).annotate({
  description:
    "A secret field a login keeps beside its username and password, such as pin or security_answer, or one_time_code for the setup secret its one-time codes are made from.",
})
export type PasswordFieldName = Schema.Schema.Type<
  typeof PasswordFieldNameSchema
>

export const PasswordFieldNamesSchema = Schema.Array(
  PasswordFieldNameSchema,
).check(
  Schema.isMinLength(1),
  Schema.isMaxLength(16),
  Schema.makeFilter((names) =>
    new Set(names).size === names.length
      ? undefined
      : "Each field is named once.",
  ),
)

export const PasswordFieldsFields = {
  fields: Schema.optionalKey(PasswordFieldNamesSchema).annotate({
    description:
      "The secret fields the login keeps beside its username and password, by name. Left out, none.",
  }),
}

export const passwordFieldsOf = (value: {
  readonly fields?: ReadonlyArray<string> | undefined
}): { readonly fields?: ReadonlyArray<string> } =>
  value.fields === undefined ? {} : { fields: value.fields }

export const PasswordNameFields = {
  name: Schema.optionalKey(SecretNameSchema).annotate({
    description:
      "The name settings refer to this token by, such as an MCP server's auth secret or a plugin setting's secret. Only a token takes one, and its username is its name.",
  }),
}

export const passwordNameOf = (value: {
  readonly name?: string | undefined
}): { readonly name?: string } =>
  value.name === undefined ? {} : { name: value.name }

export const PasswordFieldValuesSchema = Schema.Record(
  PasswordFieldNameSchema,
  PasswordSecretSchema,
)

export const PasswordSourceIdSchema = Schema.String.check(
  Schema.isMinLength(1),
  Schema.isMaxLength(160),
  Schema.isPattern(/^[a-z0-9][a-z0-9._:-]*$/u),
).annotate({
  description:
    "An external password source identifier (<pluginId>:<providerId>).",
})
export type PasswordSourceId = Schema.Schema.Type<typeof PasswordSourceIdSchema>

export const PasswordSourceStatusSchema = Schema.Literals([
  "ready",
  "locked",
  "unavailable",
])
export type PasswordSourceStatus = Schema.Schema.Type<
  typeof PasswordSourceStatusSchema
>

export const PasswordExternalSourceSummarySchema = Schema.Struct({
  sourceId: PasswordSourceIdSchema,
  displayName: Schema.NonEmptyString,
  vault: Schema.optionalKey(Schema.NonEmptyString),
})
export type PasswordExternalSourceSummary = Schema.Schema.Type<
  typeof PasswordExternalSourceSummarySchema
>

export const PasswordApprovalFields = {
  requireApproval: Schema.optionalKey(Schema.Literal(true)).annotate({
    description:
      "When true, the person must approve each agent use or fill of this password before it is opened.",
  }),
}

export const passwordApprovalOf = (value: {
  readonly requireApproval?: true | undefined
}): { readonly requireApproval?: true } =>
  value.requireApproval === true ? { requireApproval: true } : {}

export const PasswordSourceRefFields = {
  sourceId: Schema.optionalKey(PasswordSourceIdSchema).annotate({
    description:
      "The external password source that holds this password when holder is external.",
  }),
  sourceDisplayName: Schema.optionalKey(Schema.NonEmptyString).annotate({
    description: "Display name of the external password source.",
  }),
  sourceVault: Schema.optionalKey(Schema.NonEmptyString).annotate({
    description: "External vault or collection name holding this password.",
  }),
}

export const PasswordSourceRefSchema = Schema.Struct(PasswordSourceRefFields)
export type PasswordSourceRef = Schema.Schema.Type<
  typeof PasswordSourceRefSchema
>

export const passwordSourceRefOf = (value: {
  readonly sourceId?: string | undefined
  readonly sourceDisplayName?: string | undefined
  readonly sourceVault?: string | undefined
}): PasswordSourceRef => {
  const ref: Types.Mutable<PasswordSourceRef> = {}
  if (value.sourceId !== undefined) ref.sourceId = value.sourceId
  if (value.sourceDisplayName !== undefined)
    ref.sourceDisplayName = value.sourceDisplayName
  if (value.sourceVault !== undefined) ref.sourceVault = value.sourceVault
  return ref
}

export const PasswordCustodyHolderSchema = Schema.Literals([
  "space",
  "keychain",
])
export type PasswordCustodyHolder = Schema.Schema.Type<
  typeof PasswordCustodyHolderSchema
>

export const PasswordHolderSchema = Schema.Literals([
  "space",
  "keychain",
  "external",
])
export type PasswordHolder = Schema.Schema.Type<typeof PasswordHolderSchema>

export const PasswordKindSchema = Schema.Literals([
  "login",
  "token",
  "aws_sigv4",
])
export type PasswordKind = Schema.Schema.Type<typeof PasswordKindSchema>

export const PasswordEntrySchema = Schema.Struct({
  site: PasswordSiteSchema,
  username: PasswordUsernameSchema,
  kind: PasswordKindSchema,
  holder: PasswordHolderSchema,
  ...PasswordScopeFields,
  ...PasswordFieldsFields,
  ...PasswordNameFields,
  ...PasswordApprovalFields,
  ...PasswordSourceRefFields,
})
export type PasswordEntry = Schema.Schema.Type<typeof PasswordEntrySchema>

export const PasswordCustodyKindSchema = Schema.Literals(["login", "token"])

export const PasswordCustodySubjectSchema = Schema.Struct({
  kind: Schema.Literal("password"),
  holder: PasswordCustodyHolderSchema,
  site: PasswordSiteSchema,
  username: PasswordUsernameSchema,
  passwordKind: PasswordCustodyKindSchema,
  ...PasswordScopeFields,
  ...PasswordFieldsFields,
  ...PasswordNameFields,
})
export type PasswordCustodySubject = Schema.Schema.Type<
  typeof PasswordCustodySubjectSchema
>

const uniqueHolders = (holders: ReadonlyArray<PasswordHolder>) =>
  new Set(holders).size === holders.length
    ? undefined
    : "A password request offers each holder once."

export const PASSWORD_REQUEST_ANSWER_TYPE = "password" as const

export const PASSWORD_REQUEST_PAYLOAD_KEY = "vaultRequest" as const

export const PasswordRequestSchema = Schema.Struct({
  answerType: Schema.Literal(PASSWORD_REQUEST_ANSWER_TYPE),
  site: PasswordSiteSchema,
  username: Schema.NullOr(PasswordUsernameSchema),
  kind: PasswordKindSchema,
  holders: Schema.Array(PasswordHolderSchema).check(
    Schema.isMinLength(1),
    Schema.isMaxLength(3),
    Schema.makeFilter(uniqueHolders),
  ),
  externalSources: Schema.optionalKey(
    Schema.Array(PasswordExternalSourceSummarySchema),
  ),
  ...PasswordScopeFields,
  ...PasswordFieldsFields,
  ...PasswordNameFields,
  ...PasswordApprovalFields,
  sourceId: Schema.optionalKey(PasswordSourceIdSchema),
  keepsPassword: Schema.optionalKey(Schema.Literal(true)).annotate({
    description:
      "True when the login's password is already saved and the person is asked only for its fields.",
  }),
})
export type PasswordRequest = Schema.Schema.Type<typeof PasswordRequestSchema>

export const PasswordRequestAnswerSchema = Schema.Struct({
  saved: Schema.Literal(true),
  holder: PasswordHolderSchema,
  username: PasswordUsernameSchema,
})
export type PasswordRequestAnswer = Schema.Schema.Type<
  typeof PasswordRequestAnswerSchema
>

export const PasswordAnswerCommandSchema = Schema.Struct({
  requestId: Schema.Trim.check(Schema.isMinLength(1)),
  password: Schema.optional(PasswordSecretSchema).annotate({
    description:
      "The password. Left out only when the request keeps the login's saved password.",
  }),
  username: Schema.optional(PasswordUsernameSchema),
  holder: Schema.optional(PasswordHolderSchema),
  sourceId: Schema.optional(PasswordSourceIdSchema),
  ...PasswordScopeFields,
  ...PasswordApprovalFields,
  fields: Schema.optional(PasswordFieldValuesSchema).annotate({
    description:
      "The value of each field the request names, and of any other field the person adds. one_time_code takes the setup secret a site shows for an authenticator app: its base32 key or its otpauth://totp/ address.",
  }),
})
export type PasswordAnswerCommand = Schema.Schema.Type<
  typeof PasswordAnswerCommandSchema
>

export const PasswordAnswerResultSchema = Schema.Struct({
  requestId: Schema.String,
  saved: Schema.Literal(true),
  site: PasswordSiteSchema,
  username: PasswordUsernameSchema,
  holder: PasswordHolderSchema,
})
export type PasswordAnswerResult = Schema.Schema.Type<
  typeof PasswordAnswerResultSchema
>

export const PasswordRefusalCodeSchema = Schema.Literals([
  "password_not_found",
  "keychain_not_reachable",
  "custody_unavailable",
  "site_mismatch",
  "not_password_field",
  "needs_this_computer",
  "computer_use_unavailable",
  "invalid_request",
  "not_addressee",
  "not_built_in",
  "approval_refused",
  "source_locked",
  "source_unavailable",
  "unavailable",
])
export type PasswordRefusalCode = Schema.Schema.Type<
  typeof PasswordRefusalCodeSchema
>

export const PasswordRefusalSchema = Schema.Struct({
  code: PasswordRefusalCodeSchema,
  message: Schema.String,
})
export type PasswordRefusal = Schema.Schema.Type<typeof PasswordRefusalSchema>

export const VaultPlaceKindSchema = Schema.Literals([
  "account",
  "keychain",
  "space",
  "external",
])
export type VaultPlaceKind = Schema.Schema.Type<typeof VaultPlaceKindSchema>

export const VaultPlaceSchema = Schema.Struct({
  spaceId: Schema.String.check(Schema.isMinLength(1)),
  kind: VaultPlaceKindSchema,
  owned: Schema.Boolean,
  shared: Schema.Boolean,
  available: Schema.Boolean,
  passwords: Schema.Array(PasswordEntrySchema),
  sourceId: Schema.optionalKey(PasswordSourceIdSchema),
  sourceDisplayName: Schema.optionalKey(Schema.NonEmptyString),
  sourceVault: Schema.optionalKey(Schema.NonEmptyString),
  sourceStatus: Schema.optionalKey(PasswordSourceStatusSchema),
  sourceReason: Schema.optionalKey(Schema.String),
  writable: Schema.optionalKey(Schema.Boolean),
}).annotate({
  identifier: "VaultPlace",
  description:
    "One place that holds saved secrets: the person's account Space, their keychain (held in their Main Space and reachable from their personal Spaces), or a Space they belong to. It names its logins and tokens, a named token by its name too, never their values. available is false when this computer cannot reach the place's custody.",
})
export type VaultPlace = Schema.Schema.Type<typeof VaultPlaceSchema>

export const VaultViewSchema = Schema.Struct({
  places: Schema.Array(VaultPlaceSchema),
}).annotate({
  identifier: "VaultView",
  description:
    "Every place the signed-in person can reach that holds saved secrets, account first, then keychain, then each Space.",
})
export type VaultView = Schema.Schema.Type<typeof VaultViewSchema>

export const PasswordSaveCommandSchema = Schema.Struct({
  spaceId: Schema.Trim.check(Schema.isMinLength(1)),
  holder: PasswordHolderSchema,
  site: PasswordSiteSchema,
  username: PasswordUsernameSchema,
  kind: PasswordKindSchema,
  password: PasswordSecretSchema,
  ...PasswordScopeFields,
  ...PasswordFieldsFields,
  ...PasswordNameFields,
  ...PasswordApprovalFields,
  sourceId: Schema.optionalKey(PasswordSourceIdSchema),
  fieldValues: Schema.optionalKey(PasswordFieldValuesSchema).annotate({
    description:
      "Optional extra secret fields saved with the password, such as session_token for AWS SigV4 or one_time_code for TOTP.",
  }),
}).annotate({
  identifier: "PasswordSaveCommand",
  description:
    "A login or token the person saves themself: into a Space they belong to, or into their keychain when spaceId is their Main Space and holder is keychain. A token saved with a name is the one settings refer to by that name: its username is its name, and the Space's or the keychain's other tokens keep other names. Saving the same site and username again replaces it.",
})
export type PasswordSaveCommand = Schema.Schema.Type<
  typeof PasswordSaveCommandSchema
>

export const PasswordTokenSaveCommandSchema = Schema.Struct({
  site: PasswordSiteSchema,
  name: SecretNameSchema,
  password: PasswordSecretSchema,
}).annotate({
  identifier: "PasswordTokenSaveCommand",
  description:
    "A token a paired device saves into its person's keychain under a name, for one site, such as the answer to a question's secret field. Saving the same site and name again replaces it.",
})
export type PasswordTokenSaveCommand = Schema.Schema.Type<
  typeof PasswordTokenSaveCommandSchema
>

export const PasswordRemoveCommandSchema = Schema.Struct({
  spaceId: Schema.Trim.check(Schema.isMinLength(1)),
  holder: PasswordHolderSchema,
  site: PasswordSiteSchema,
  username: PasswordUsernameSchema,
}).annotate({
  identifier: "PasswordRemoveCommand",
  description:
    "A saved login or token to remove from a Space's or the person's keychain custody.",
})
export type PasswordRemoveCommand = Schema.Schema.Type<
  typeof PasswordRemoveCommandSchema
>

export const PasswordRemoveResultSchema = Schema.Struct({
  removed: Schema.Boolean,
}).annotate({ identifier: "PasswordRemoveResult" })
export type PasswordRemoveResult = Schema.Schema.Type<
  typeof PasswordRemoveResultSchema
>

export const LOGIN_STAND_IN_PATTERN = /\{\{([a-z][a-z0-9_]{0,31})\}\}/gu

export const loginStandIn = (field: string) => `{{${field}}}`

export const loginStandInsOf = (text: string) =>
  Array.from(text.matchAll(LOGIN_STAND_IN_PATTERN), (match) => match[1] ?? "")

export const TypingPageElementSchema = Schema.Struct({
  ref: Schema.String,
  node: Schema.String,
  label: Schema.optional(Schema.NullOr(Schema.String)),
  frame: Schema.String,
})
export type TypingPageElement = Schema.Schema.Type<
  typeof TypingPageElementSchema
>

export const TypingPageSchema = Schema.Struct({
  url: Schema.String,
  refs: Schema.optional(Schema.Array(TypingPageElementSchema)),
}).annotate({
  identifier: "TypingPage",
  description:
    "What a typing tool's page tool answers in its structuredContent: the address of the page the typing call would type into and, when it can tell, each element by ref with its node name, a label carrying its type attribute as type=<type>, and its frame, main for the top document.",
})
export type TypingPage = Schema.Schema.Type<typeof TypingPageSchema>

export const TypingDeclarationSchema = Schema.Struct({
  tool: Schema.NonEmptyString.annotate({
    description: "A tool of this server that types text into a page or window.",
  }),
  element: Schema.optional(
    Schema.NonEmptyString.annotate({
      description:
        "The argument of the typing call that names the element it types into, matched against the page's refs.",
    }),
  ),
  page: Schema.optional(
    Schema.Struct({
      tool: Schema.NonEmptyString.annotate({
        description:
          "The tool of the same server that reports the page the typing call acts on, answering a TypingPage in its structuredContent.",
      }),
      from: Schema.optional(Schema.Array(Schema.NonEmptyString)),
      arguments: Schema.optional(Schema.Record(Schema.String, Schema.Json)),
    }),
  ),
}).annotate({
  identifier: "TypingDeclaration",
  description:
    "How Outer checks where one of a server's typing tools types before a saved login's value goes into it: the page tool it calls with the arguments named in from copied from the typing call and arguments added, and the argument that names the element. A typing tool with no page is typed into only after the person agrees.",
})
export type TypingDeclaration = Schema.Schema.Type<
  typeof TypingDeclarationSchema
>
