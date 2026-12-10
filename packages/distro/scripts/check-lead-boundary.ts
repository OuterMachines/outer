import { BunRuntime } from "@effect/platform-bun"
import * as LeadContract from "@outer/gate/contracts/lead"
import * as LeadChannelContract from "@outer/gate/contracts/lead-channel"
import * as LeadClear from "@outer/gate/contracts/lead-clear"
import { LeadComputerStatusValueSchema } from "@outer/gate/contracts/lead-computer-status"
import * as LeadConnectionContract from "@outer/gate/contracts/lead-connection"
import * as LeadVerbsContract from "@outer/gate/contracts/lead-verbs"
import {
  TaskCarryPiecesSchema,
  TaskCarrySchema,
} from "@outer/gate/contracts/task-carry"
import * as BunServices from "@outer/utils/bun-services"
import { Data, Effect, Schema, type SchemaAST } from "effect"
import { FileSystem } from "effect/FileSystem"
import { Path } from "effect/Path"
import {
  ComputerAddedSchema,
  ComputerRemovedSchema,
  MemberRecordedSchema,
  computerAddedKind,
  computerRemovedKind,
  memberRecordedKind,
} from "#outer/computers/computer-journal"
import {
  TaskAdmittedSchema,
  TaskSettledSchema,
} from "#outer/task/persistence/task-stream"
import { journalRecordKind } from "#outer/journal/entry"

const DISTRO = "packages/distro/"
const GATE = "packages/gate/"
const GATE_PACKAGE = "@outer/gate"

const LEAD_ENTRIES = [
  `${DISTRO}src/lead/lead-service.ts`,
  `${DISTRO}src/lead/lead-connection-server.ts`,
]
const LEAD_FOLDER = `${DISTRO}src/lead/`

const GATEWAY_MODULES_REACHED = new Map([
  [
    `${DISTRO}src/database/sqlite-transaction.ts`,
    "every write of the lead's tables runs in the store's transaction",
  ],
  [
    `${DISTRO}src/database/write-clock.ts`,
    "the store's transaction orders its writes",
  ],
  [
    `${DISTRO}src/fleet/keyed-permits.ts`,
    "the store's transaction takes its permit by key",
  ],
  [
    `${DISTRO}src/journal/records-admitted.ts`,
    "the store's hub that wakes a connection's watch when entries are committed",
  ],
])

type GateModuleRead = {
  readonly why: string
  readonly through: ReadonlyArray<string>
}

const GATE_MODULES_READ: ReadonlyMap<string, GateModuleRead> = new Map<
  string,
  GateModuleRead
>([
  [
    `${GATE}src/contracts/lead.ts`,
    {
      why: "the lead's records, writes and feed",
      through: [
        "lead-channel",
        "lead-clear",
        "lead-connection",
        "lead-connection-wire",
        "lead-verbs",
        "src/lead",
      ],
    },
  ],
  [
    `${GATE}src/contracts/lead-verbs.ts`,
    {
      why: "the verbs the lead answers",
      through: ["lead-clear", "lead-connection", "src/lead"],
    },
  ],
  [
    `${GATE}src/contracts/lead-connection.ts`,
    {
      why: "the frames of a computer's connection to the lead",
      through: ["lead-clear", "src/lead"],
    },
  ],
  [
    `${GATE}src/contracts/lead-connection-wire.ts`,
    {
      why: "the connection's shape at older lead protocols",
      through: ["src/lead"],
    },
  ],
  [
    `${GATE}src/contracts/contract-translator.ts`,
    {
      why: "translates a connection frame between lead protocols by its rules",
      through: ["lead-connection-wire"],
    },
  ],
  [
    `${GATE}src/contracts/contract-rule.ts`,
    {
      why: "the rules the translator applies, and the signed-body mark the member record shapes carry",
      through: [
        "collective-context",
        "context-identity",
        "contract-translator",
        "fleet-fact",
      ],
    },
  ],
  [
    `${GATE}src/contracts/lead-channel.ts`,
    {
      why: "the channels the lead opens between computers",
      through: ["lead-clear", "lead-connection", "lead-verbs", "src/lead"],
    },
  ],
  [
    `${GATE}src/contracts/lead-clear.ts`,
    { why: "what the lead reads in the clear", through: ["src/lead"] },
  ],
  [
    `${GATE}src/contracts/context-identity.ts`,
    {
      why: "a member record's shape, read whole to check its signature",
      through: [
        "collective-context",
        "context-members",
        "fleet-fact",
        "lead",
        "lead-clear",
      ],
    },
  ],
  [
    `${GATE}src/contracts/context-members.ts`,
    {
      why: "the view of a person's member records that checks their signatures",
      through: ["src/lead"],
    },
  ],
  [
    `${GATE}src/contracts/fleet-fact.ts`,
    {
      why: "the signature verifier the member view checks records with",
      through: ["context-members", "src/lead"],
    },
  ],
  [
    `${GATE}src/contracts/common.ts`,
    {
      why: "the non-empty text schema a timestamp and a connection frame are built on",
      through: ["folder-space", "lead-connection"],
    },
  ],
  [
    `${GATE}src/contracts/schema-version.ts`,
    {
      why: "the version-guarded decoders the member record shapes are read with",
      through: ["collective-context", "context-identity", "fleet-fact"],
    },
  ],
  [
    `${GATE}src/contracts/collective-context.ts`,
    {
      why: "a collective owner's id, which a lead owner names",
      through: ["fleet-fact", "lead"],
    },
  ],
  [
    `${GATE}src/contracts/owner-principal.ts`,
    { why: "the owner principal a fleet fact names", through: ["fleet-fact"] },
  ],
  [
    `${GATE}src/contracts/computer-identity.ts`,
    {
      why: "a computer's identity in a member record",
      through: [
        "context-identity",
        "fleet-fact",
        "lead",
        "lead-channel",
        "lead-connection",
        "lead-verbs",
      ],
    },
  ],
  [
    `${GATE}src/contracts/addresses.ts`,
    {
      why: "the home address a context identity names",
      through: ["context-identity"],
    },
  ],
  [
    `${GATE}src/contracts/gateway-identity-registry.ts`,
    {
      why: "the detached signature a fleet fact carries",
      through: ["fleet-fact"],
    },
  ],
  [
    `${GATE}src/contracts/folder-space.ts`,
    {
      why: "the timestamp schema the member record shapes name",
      through: ["collective-context", "context-identity", "fleet-fact"],
    },
  ],
  [
    `${GATE}src/contracts/target-share-space-ref.ts`,
    {
      why: "the shared Space reference a fleet fact names",
      through: ["fleet-fact"],
    },
  ],
  [
    `${GATE}src/contracts/recipient-envelope.ts`,
    {
      why: "the recipient key of the computer a not_lead refusal says this computer follows",
      through: ["lead-connection"],
    },
  ],
])

const LEAD_GATE_IMPORTS: ReadonlyMap<string, ReadonlyArray<string>> = new Map<
  string,
  ReadonlyArray<string>
>([
  [`${GATE}src/contracts/context-members.ts`, ["contextMemberView"]],
  [`${GATE}src/contracts/fleet-fact.ts`, ["FleetEd25519Verifier"]],
  [
    `${GATE}src/contracts/lead-channel.ts`,
    [
      "LEAD_CHANNELS_PER_COMPUTER",
      "LEAD_CHANNEL_CLOSE",
      "LEAD_CHANNEL_HELLO",
      "LEAD_CHANNEL_JOIN_WITHIN_MILLIS",
      "LEAD_CHANNEL_MESSAGE_BYTES",
      "LEAD_CHANNEL_REJECT",
      "LEAD_CHANNEL_REJECTS",
      "LEAD_CHANNEL_RESUME",
      "LEAD_CHANNEL_RESUME_WITHIN_MILLIS",
      "LEAD_CHANNEL_STREAM_VERSION",
      "LEAD_CHANNEL_TICKET_BYTES",
      "LEAD_CHANNEL_TOKEN_BYTES",
      "LEAD_CHANNEL_WELCOME",
      "LEAD_CHANNEL_WINDOW_BYTES",
      "LEAD_PORT_CHANNELS_PER_COMPUTER",
    ],
  ],
  [
    `${GATE}src/contracts/lead-clear.ts`,
    [
      "LEAD_ADMISSION_KIND",
      "LEAD_BIRTH_KINDS",
      "LEAD_MEMBER_KINDS",
      "LEAD_SETTLED_KIND",
      "LeadAnyJsonSchema",
      "LeadAppendShellSchema",
      "LeadCarryClearSchema",
      "LeadCarryPiecesClearSchema",
      "LeadConnectionPartSchema",
      "LeadFolderHeadClearSchema",
      "LeadHolderClearSchema",
      "LeadTaskAdmissionClearSchema",
      "LeadTaskSettlementClearSchema",
      "LeadMembersCarriedClearSchema",
      "LeadRecordIdClearSchema",
      "LeadSpaceRulesClearSchema",
      "LeadStatementClearSchema",
      "LeadStatusOffersClearSchema",
      "leadTaskOfCarryKey",
    ],
  ],
  [
    `${GATE}src/contracts/lead-connection-wire.ts`,
    [
      "LEAD_PROTOCOLS_SPOKEN",
      "leadConnectionForOlder",
      "leadConnectionFromOlder",
    ],
  ],
  [
    `${GATE}src/contracts/lead-connection.ts`,
    [
      "LEAD_CONNECTION_CLOSE",
      "LEAD_CONNECTION_HELLO_WITHIN_MILLIS",
      "LEAD_CONNECTION_MAX_MESSAGE_BYTES",
      "LEAD_CONNECTION_PART_CHARACTERS",
      "LEAD_CONNECTION_PING_EVERY_MILLIS",
      "LEAD_CONNECTION_REQUESTS_AT_ONCE",
      "LEAD_CONNECTION_REQUESTS_WAITING",
      "LEAD_CONNECTION_SILENT_AFTER_MILLIS",
      "LEAD_CONNECTION_WINDOW_BYTES",
      "LeadConnectionClientFrameSchema",
      "LeadConnectionFrameTypeSchema",
      "LeadConnectionPutSchema",
      "LeadConnectionTailSchema",
    ],
  ],
  [
    `${GATE}src/contracts/lead-verbs.ts`,
    [
      "LEAD_MAX_APPEND",
      "LEAD_MAX_CHUNK_BYTES",
      "LEAD_MAX_WATCH_ENTRIES",
      "LEAD_MAX_WATCH_FRAME_BYTES",
      "LEAD_WATCH_DEFAULT_RECENT_TASKS",
      "LEAD_WATCH_INLINE_CONTENT_BYTES",
      "LEAD_WATCH_INLINE_TOTAL_BYTES",
      "LeadAppendSchema",
      "LeadBackfillSchema",
      "LeadGetSchema",
      "LeadHelloSchema",
      "LeadOpenSchema",
      "LeadPutSchema",
      "LeadReadSchema",
      "LeadWatchSchema",
      "LeadWriteRequestSchema",
    ],
  ],
  [
    `${GATE}src/contracts/lead.ts`,
    [
      "LEAD_HANDOFF_KEY",
      "LeadHandoffSchema",
      "leadComputerOfStatusKey",
      "leadComputerStatusKey",
      "LEAD_CONNECTION_KEY_PREFIX",
      "LEAD_HOLDER_GRACE_MS",
      "LEAD_MAX_JSON_DEPTH",
      "LEAD_MAX_RECORD_BYTES",
      "LEAD_MAX_WRITE_BYTES",
      "LEAD_RECORD_SIGNATURE_DOMAIN",
      "LEAD_WRITE_SIGNATURE_DOMAIN",
      "LeadFeedEntrySchema",
      "LeadJsonSchema",
      "LeadOwnerSchema",
      "LeadRecordSchema",
      "leadCanonical",
      "leadChainAt",
      "leadConnectionKey",
      "leadDigest",
      "leadFolderOfHeadKey",
      "leadJsonDepthWithin",
      "leadOwnerId",
      "leadSignedText",
      "leadSpaceOfRulesKey",
      "leadSpaceRulesKey",
      "leadTaskHolderKey",
      "leadTaskOfHolderKey",
      "sameLeadOwner",
    ],
  ],
])

const PACKAGES_READ = new Set([
  "node:crypto",
  "@outer/gate-adapters/sqlite",
  "@outer/utils/canonical-json",
  "@outer/utils/schema-version",
  "effect",
  "effect/Schema",
  "effect/sql/SqlError",
  "effect/encoding/Base64",
  "effect/encoding/Base64Url",
  "@effect/platform-bun",
  "drizzle-orm",
  "drizzle-orm/sqlite-core",
  "@noble/hashes/sha2.js",
  "@noble/hashes/utils.js",
])

const SCHEMA_MEMBERS_ALLOWED = new Set([
  "decodeUnknownOption",
  "decodeUnknownEffect",
  "fromJsonString",
  "SchemaError",
])

const CONTRACT_MODULES: ReadonlyArray<object> = [
  LeadContract,
  LeadChannelContract,
  LeadClear,
  LeadConnectionContract,
  LeadVerbsContract,
]

const asRecordBody = <S extends Schema.Top>(value: S) =>
  Schema.Struct({ value })

type Writer = readonly [name: string, schema: Schema.Top]

type WrittenBy =
  | { readonly writers: ReadonlyArray<Writer> }
  | {
      readonly writtenIn: string
      readonly writes: string
      readonly why: string
    }

const WRITERS: ReadonlyMap<Schema.Top, WrittenBy> = new Map<
  Schema.Top,
  WrittenBy
>([
  [
    LeadClear.LeadTaskAdmissionClearSchema,
    { writers: [["TaskAdmittedSchema", asRecordBody(TaskAdmittedSchema)]] },
  ],
  [
    LeadClear.LeadTaskSettlementClearSchema,
    { writers: [["TaskSettledSchema", asRecordBody(TaskSettledSchema)]] },
  ],
  [
    LeadClear.LeadHolderClearSchema,
    { writers: [["LeadTaskHolderSchema", LeadContract.LeadTaskHolderSchema]] },
  ],
  [
    LeadClear.LeadCarryClearSchema,
    { writers: [["TaskCarrySchema", TaskCarrySchema]] },
  ],
  [
    LeadClear.LeadCarryPiecesClearSchema,
    { writers: [["TaskCarryPiecesSchema", TaskCarryPiecesSchema]] },
  ],
  [
    LeadClear.LeadFolderHeadClearSchema,
    {
      writers: [
        ["LeadFolderHeadValueSchema", LeadContract.LeadFolderHeadValueSchema],
      ],
    },
  ],
  [
    LeadClear.LeadSpaceRulesClearSchema,
    {
      writers: [
        ["LeadSpaceRulesValueSchema", LeadContract.LeadSpaceRulesValueSchema],
      ],
    },
  ],
  [
    LeadClear.LeadStatusOffersClearSchema,
    {
      writers: [
        ["LeadComputerStatusValueSchema", LeadComputerStatusValueSchema],
      ],
    },
  ],
  [
    LeadClear.LeadHandoffSchema,
    { writers: [["LeadHandoffSchema", LeadContract.LeadHandoffSchema]] },
  ],
  [
    LeadClear.LeadStatementClearSchema,
    {
      writers: [
        [
          "LeadConnectionStatementSchema",
          LeadContract.LeadConnectionStatementSchema,
        ],
      ],
    },
  ],
  [
    LeadClear.LeadBirthClaimSchema,
    { writers: [["LeadFeedEntrySchema", LeadContract.LeadFeedEntrySchema]] },
  ],
  [
    LeadClear.LeadMembersCarriedClearSchema,
    {
      writers: [
        ["ComputerAddedSchema", asRecordBody(ComputerAddedSchema)],
        ["ComputerRemovedSchema", asRecordBody(ComputerRemovedSchema)],
        ["MemberRecordedSchema", asRecordBody(MemberRecordedSchema)],
      ],
    },
  ],
])

type PlainRead = {
  readonly file: string
  readonly form: string
  readonly text: string
  readonly why: string
}

const PLAIN_READS: ReadonlyArray<readonly [form: string, pattern: RegExp]> = [
  [
    "typeof",
    /[!=]==?\s*typeof\b|\btypeof\s*\(?\s*[\w$.?[\]]+\s*\)?\s*[!=]==?|\bswitch\s*\(\s*typeof\b|\breturn\s+typeof\b|\b(?:const|let|var)\s+[\w$]+\s*=\s*typeof\b/gu,
  ],
  [
    "in",
    /(?<![\w$.[\]])(?:"[^"\n]*"|'[^'\n]*'|[\w$][\w$.]*)\s+in\s+(?!keyof\b)[\w$.([{]+/gu,
  ],
  ["Array.isArray", /\bArray\.isArray\b/gu],
  ["as", /\bas\s+(?!const\b)(?:[\w$.]+|[{[(])/gu],
  ["Struct.get", /\b(?:Struct|Record|Reflect)\.get\b/gu],
  [
    "Object keys",
    /\bObject\.(?:hasOwn|keys|values|entries|getOwnPropertyNames|getOwnPropertyDescriptors?)\b|\bhasOwnProperty\b|\bReflect\.(?:has|ownKeys)\b/gu,
  ],
]

const PLAIN_READS_ALLOWED: ReadonlyArray<PlainRead> = [
  {
    file: `${DISTRO}src/lead/lead-service.ts`,
    form: "in",
    text: `"keys" in ask`,
    why: "tells a read by keys from a read by prefix, the two members of LeadReadSchema, after the lead decoded it",
  },
]

const OWN_COMPUTER_READS = [
  {
    file: `${DISTRO}src/lead/lead-content.ts`,
    defines: "const holdVersion = (",
    why: "holdVersion walks a Folder version's tree objects through LeadContentHere to hold its content for the owner; only this computer's own Folder heads call it, and no verb reaches it",
  },
] as const

const DOOR = {
  file: `${DISTRO}src/gateway/http/routes/lead-connection.ts`,
  calls: "serveLeadConnection(",
  outside: [
    "#outer/computers/computer-key",
    "#outer/computers/pairing-repository",
    "#outer/database/sqlite-transaction",
    "#outer/gateway/http/responses",
    "#outer/gateway/http/socket-auth",
    "@outer/gate",
    "@outer/gate/contracts/users-auth",
    "@outer/gate/http",
    "@outer/utils/socket",
    "effect/http",
    "effect/socket",
  ],
  why: "the door upgrades the socket, checks the caller's proof and refuses a removed computer before serveLeadConnection; what it reads outside the walk is listed, and a hosted lead replaces it with the login service's door",
} as const

const IMPORT_STATEMENT =
  /^\s*(import|export)\s+(type\s+)?([\w$*\s{},]*?)\s*from\s+["']([^"']+)["']/gmu
const BARE_IMPORT = /^\s*import\s+["']([^"']+)["']/gmu
const DYNAMIC_IMPORT = /\bimport\(\s*["']([^"']+)["']\s*\)/gu
const SCHEMA_MEMBER = /\bSchema\.([A-Za-z]+)/gu
const SCHEMA_DECODE =
  /\bSchema\.decodeUnknown(?:Option|Effect)\(\s*(Schema\.fromJsonString\(\s*)?([A-Za-z_$][\w$]*)\s*,?\s*\)/gu
const FROM_JSON_IN_DECODE =
  /\bSchema\.decodeUnknown(?:Option|Effect)\(\s*Schema\.fromJsonString\(/gu
const LEAD_CONTRACT_IMPORT =
  /import\s*\{([^}]*)\}\s*from\s*["'](@outer\/gate\/contracts\/lead[^"']*)["']/gu
const PREDICATE_NARROWING =
  /\bPredicate\.(has[A-Za-z]*|isRecord|isObject\w*|\w+(?=\(\s*[\w$]+\s*(?:\.|\?\.|\[)))/gu
const JSON_EXTRACT = /\bjson_extract\s*\(\s*([^,]*?)\s*,\s*([^)]*)\)/gu
const JSON_ARROW = /->>?\s*('[^']*'|\$\{[^}]*\}|[\w$.]+)/gu
const JSON_EXTRACT_COLUMN =
  /^\$\{(?:[\w$]+\.[\w$]+|sql\.identifier\([\w$]+\.[\w$]+\.name\))\}$/u
const JSON_EXTRACT_PATH = /^'\$\.([\w.[\]*]+)'$/u
const IMPORTED_NAME = /^(?:type\s+)?([\w$]+)(?:\s+as\s+[\w$]+)?$/u

const GatePackageSchema = Schema.Struct({
  exports: Schema.Record(
    Schema.String,
    Schema.Struct({ development: Schema.String }),
  ),
  imports: Schema.Record(
    Schema.String,
    Schema.Struct({ development: Schema.String }),
  ),
})
const decodeGatePackage = Schema.decodeUnknownEffect(
  Schema.fromJsonString(GatePackageSchema),
)

class LeadBoundaryCrossed extends Data.TaggedError("LeadBoundaryCrossed")<{
  readonly findings: ReadonlyArray<string>
}> {}

const countOf = (text: string, pattern: RegExp) =>
  [...text.matchAll(pattern)].length

const clearNames = (findings: Array<string>) => {
  const names = new Set<string>()
  for (const [name, envelope] of Object.entries(
    LeadClear.LEAD_CLEAR_ENVELOPES,
  )) {
    const exported = CONTRACT_MODULES.some(
      (contract) =>
        Object.getOwnPropertyDescriptor(contract, name)?.value ===
        envelope.schema,
    )
    if (!exported)
      findings.push(
        `LEAD_CLEAR_ENVELOPES names ${name}, which no lead contract exports as that schema.`,
      )
    else names.add(name)
  }
  for (const value of LeadClear.LEAD_CLEAR_VALUES) {
    const exported = Object.entries(LeadClear).filter(
      ([, schema]) => schema === value.schema,
    )
    if (exported.length === 0)
      findings.push(
        `The clear value schema for ${value.where} is not exported from lead-clear.`,
      )
    for (const [name] of exported) names.add(name)
  }
  return names
}

const valuePaths = (
  ast: SchemaAST.AST,
  at: string,
  whole: ReadonlySet<SchemaAST.AST>,
  out: Set<string>,
): void => {
  const here = at === "" ? "." : at
  if (whole.has(ast)) {
    out.add(here)
    return
  }
  switch (ast._tag) {
    case "Objects":
      if (
        ast.propertySignatures.length === 0 &&
        ast.indexSignatures.length === 0
      )
        out.add(here)
      for (const property of ast.propertySignatures)
        valuePaths(
          property.type,
          at === "" ? String(property.name) : `${at}.${String(property.name)}`,
          whole,
          out,
        )
      for (const index of ast.indexSignatures)
        valuePaths(index.type, `${at}.*`, whole, out)
      return
    case "Arrays":
      ast.elements.forEach((element, position) =>
        valuePaths(element, `${at}[${position}]`, whole, out),
      )
      for (const rest of ast.rest) valuePaths(rest, `${at}[*]`, whole, out)
      return
    case "Union":
      for (const member of ast.types)
        if (member._tag !== "Null" && member._tag !== "Undefined")
          valuePaths(member, at, whole, out)
      return
    case "Suspend":
      valuePaths(ast.thunk(), at, whole, out)
      return
    default:
      out.add(here)
  }
}

const PATH_STEP = /([^.[\]]+)|\[(\*|\d+)\]/gu

const nodesAt = (
  ast: SchemaAST.AST,
  steps: ReadonlyArray<string>,
): ReadonlyArray<SchemaAST.AST> => {
  if (ast._tag === "Union")
    return ast.types.flatMap((member) =>
      member._tag === "Null" || member._tag === "Undefined"
        ? []
        : nodesAt(member, steps),
    )
  if (ast._tag === "Suspend") return nodesAt(ast.thunk(), steps)
  const [step, ...rest] = steps
  if (step === undefined) return [ast]
  if (ast._tag === "Objects") {
    const property = ast.propertySignatures.find(
      (signature) => String(signature.name) === step,
    )
    return property === undefined ? [] : nodesAt(property.type, rest)
  }
  if (ast._tag === "Arrays") {
    if (step === "*")
      return [...ast.rest, ...ast.elements].flatMap((element) =>
        nodesAt(element, rest),
      )
    const element = ast.elements[Number(step)]
    return element === undefined ? [] : nodesAt(element, rest)
  }
  return []
}

const typeText = (ast: SchemaAST.AST, depth: number): string => {
  if (depth > 6) return ast._tag
  switch (ast._tag) {
    case "Objects":
      return `{${ast.propertySignatures
        .map(
          (property) =>
            `${String(property.name)}${property.type.context?.isOptional === true ? "?" : ""}:${typeText(property.type, depth + 1)}`,
        )
        .sort()
        .join(",")}}`
    case "Arrays":
      return `[${[...ast.elements, ...ast.rest]
        .map((element) => typeText(element, depth + 1))
        .join(",")}]`
    case "Union":
      return ast.types
        .map((member) => typeText(member, depth + 1))
        .sort()
        .join("|")
    case "Literal":
      return JSON.stringify(ast.literal)
    default:
      return ast._tag
  }
}

const pathSteps = (listed: string) =>
  [...listed.matchAll(PATH_STEP)].map((step) => step[1] ?? step[2] ?? "")

const checkWriters = (findings: Array<string>) => {
  const read = new Set<Schema.Top>(
    LeadClear.LEAD_CLEAR_VALUES.map((value) => value.schema),
  )
  for (const schema of WRITERS.keys())
    if (!read.has(schema))
      findings.push(
        "WRITERS names a clear schema that LEAD_CLEAR_VALUES no longer lists; remove it.",
      )
  const writtenIn: Array<
    readonly [where: string, file: string, writes: string]
  > = []
  for (const value of LeadClear.LEAD_CLEAR_VALUES) {
    const writtenBy = WRITERS.get(value.schema)
    if (writtenBy === undefined) {
      findings.push(
        `${value.where}: the lead reads this value in the clear, but WRITERS names no writer for it.`,
      )
      continue
    }
    if (!("writers" in writtenBy)) {
      writtenIn.push([value.where, writtenBy.writtenIn, writtenBy.writes])
      continue
    }
    const writers = writtenBy.writers
    for (const listed of value.paths) {
      const steps = pathSteps(listed)
      const read = new Set(
        nodesAt(value.schema.ast, steps).map((node) => typeText(node, 0)),
      )
      for (const [writerName, writer] of writers) {
        const written = new Set(
          nodesAt(writer.ast, steps).map((node) => typeText(node, 0)),
        )
        if (written.size === 0)
          findings.push(
            `${value.where}: the lead reads ${listed}, which its writer ${writerName} does not hold at that path.`,
          )
        else if ([...read].some((seen) => !written.has(seen)))
          findings.push(
            `${value.where}: the lead reads ${listed} as ${[...read].join(" or ")}, but its writer ${writerName} writes ${[...written].join(" or ")} there.`,
          )
      }
    }
  }
  const kinds = [
    [LeadClear.LEAD_COMPUTER_ADDED_KIND, computerAddedKind],
    [LeadClear.LEAD_COMPUTER_REMOVED_KIND, computerRemovedKind],
    [LeadClear.LEAD_MEMBER_RECORDED_KIND, memberRecordedKind],
  ] as const
  const named = new Set<string>(kinds.map(([copied]) => copied))
  for (const member of LeadClear.LEAD_MEMBER_KINDS)
    if (!named.has(member))
      findings.push(
        `lead-clear's LEAD_MEMBER_KINDS holds ${member}, but this check pairs no Journal kind with it.`,
      )
  for (const copied of named)
    if (!LeadClear.LEAD_MEMBER_KINDS.has(copied))
      findings.push(
        `This check pairs ${copied} with a Journal kind, but lead-clear's LEAD_MEMBER_KINDS does not hold it.`,
      )
  for (const [copied, kind] of kinds) {
    const recorded = journalRecordKind(kind.group, kind.recordSchemaVersion)
    if (copied !== recorded)
      findings.push(
        `lead-clear names the member kind ${copied}, but the Journal records it as ${recorded}.`,
      )
  }
  return writtenIn
}

const blankRange = (out: Array<string>, from: number, to: number) => {
  for (let index = from; index < to && index < out.length; index++)
    if (out[index] !== "\n") out[index] = " "
}

const REGEX_FOLLOWS = new Set("(,=:[!&|?{};+-*%<>~^".split(""))

const codeText = (text: string) => {
  const out = text.split("")
  const templates: Array<number> = []
  let previous = ""
  let at = 0
  const templateText = (from: number) => {
    let index = from
    while (index < text.length) {
      const char = text[index]
      if (char === "\\") {
        blankRange(out, index, index + 2)
        index += 2
      } else if (char === "`") return { end: index + 1, opened: false }
      else if (char === "$" && text[index + 1] === "{")
        return { end: index + 2, opened: true }
      else {
        blankRange(out, index, index + 1)
        index += 1
      }
    }
    return { end: index, opened: false }
  }
  const enterTemplate = (from: number) => {
    const part = templateText(from)
    if (part.opened) templates.push(0)
    at = part.end
    previous = "`"
  }
  while (at < text.length) {
    const char = text[at] ?? ""
    const next = text[at + 1] ?? ""
    if (char === "/" && next === "/") {
      const end = text.indexOf("\n", at)
      const stop = end < 0 ? text.length : end
      blankRange(out, at, stop)
      at = stop
    } else if (char === "/" && next === "*") {
      const end = text.indexOf("*/", at + 2)
      const stop = end < 0 ? text.length : end + 2
      blankRange(out, at, stop)
      at = stop
    } else if (char === '"' || char === "'") {
      let index = at + 1
      while (
        index < text.length &&
        text[index] !== char &&
        text[index] !== "\n"
      )
        index += text[index] === "\\" ? 2 : 1
      blankRange(out, at + 1, index)
      at = index + 1
      previous = char
    } else if (char === "`") enterTemplate(at + 1)
    else if (
      char === "/" &&
      (previous === "" ||
        REGEX_FOLLOWS.has(previous) ||
        /\breturn\s*$/u.test(text.slice(Math.max(0, at - 8), at)))
    ) {
      let index = at + 1
      let inClass = false
      while (index < text.length && text[index] !== "\n") {
        const inner = text[index]
        if (inner === "\\") index += 1
        else if (inner === "[") inClass = true
        else if (inner === "]") inClass = false
        else if (inner === "/" && !inClass) break
        index += 1
      }
      blankRange(out, at + 1, index)
      at = index + 1
      previous = "/"
    } else if (char === "}" && templates.length > 0 && templates.at(-1) === 0) {
      templates.pop()
      enterTemplate(at + 1)
    } else {
      if (templates.length > 0) {
        const depth = templates.length - 1
        if (char === "{") templates[depth] = (templates[depth] ?? 0) + 1
        if (char === "}") templates[depth] = (templates[depth] ?? 0) - 1
      }
      if (!/\s/u.test(char)) previous = char
      at += 1
    }
  }
  return out.join("")
}

const withoutImports = (text: string, code: string) => {
  const out = code.split("")
  for (const pattern of [IMPORT_STATEMENT, BARE_IMPORT])
    for (const statement of text.matchAll(pattern))
      blankRange(out, statement.index, statement.index + statement[0].length)
  return out.join("")
}

const importedNames = (clause: string) =>
  clause
    .replace(/[{}]/gu, "")
    .split(",")
    .map((name) => name.trim())
    .filter((name) => name !== "" && !name.startsWith("type "))
    .map((name) => IMPORTED_NAME.exec(name)?.[1] ?? name)

const checkListedPaths = (findings: Array<string>) => {
  const whole = new Set(
    LeadClear.LEAD_CLEAR_WHOLE.map((entry) => entry.schema.ast),
  )
  const compare = (
    where: string,
    schema: Schema.Top,
    paths: ReadonlyArray<string>,
  ) => {
    const found = new Set<string>()
    valuePaths(schema.ast, "", whole, found)
    const listed = [...paths].sort()
    const read = [...found].sort()
    if (listed.join("\n") !== read.join("\n"))
      findings.push(
        `${where}: lead-clear lists ${JSON.stringify(listed)}, but its schema reads ${JSON.stringify(read)}.`,
      )
  }
  for (const [name, envelope] of Object.entries(LeadClear.LEAD_CLEAR_ENVELOPES))
    compare(name, envelope.schema, envelope.paths)
  for (const value of LeadClear.LEAD_CLEAR_VALUES)
    compare(value.where, value.schema, value.paths)
}

const listedEnvelopePaths = () =>
  new Set<string>(
    Object.values(LeadClear.LEAD_CLEAR_ENVELOPES).flatMap(
      (envelope) => envelope.paths,
    ),
  )

const program = Effect.gen(function* () {
  const fs = yield* FileSystem
  const path = yield* Path
  const repoRoot = path.resolve(import.meta.dirname, "..", "..", "..")
  const gatePackage = yield* fs
    .readFileString(path.join(repoRoot, GATE, "package.json"))
    .pipe(Effect.flatMap(decodeGatePackage))
  const exists = (file: string) =>
    fs.exists(path.join(repoRoot, file)).pipe(Effect.orElseSucceed(() => false))
  const firstSource = (base: string) =>
    Effect.gen(function* () {
      for (const candidate of [
        base,
        `${base}.ts`,
        `${base}.tsx`,
        path.join(base, "index.ts"),
      ])
        if (candidate.endsWith(".ts") || candidate.endsWith(".tsx"))
          if (yield* exists(candidate)) return candidate
      return undefined
    })
  const gateTarget = (
    table: Readonly<Record<string, { readonly development: string }>>,
    key: string,
  ) => {
    const exact = table[key]?.development
    if (exact !== undefined) return path.join(GATE, exact)
    for (const [pattern, target] of Object.entries(table)) {
      const star = pattern.indexOf("*")
      if (star < 0) continue
      const before = pattern.slice(0, star)
      const after = pattern.slice(star + 1)
      if (
        key.startsWith(before) &&
        key.endsWith(after) &&
        key.length >= before.length + after.length
      )
        return path.join(
          GATE,
          target.development.replace(
            "*",
            key.slice(before.length, key.length - after.length),
          ),
        )
    }
    return undefined
  }
  const workspaceSource = (specifier: string, from: string) =>
    Effect.gen(function* () {
      if (specifier.startsWith("#outer/") && from.startsWith(DISTRO))
        return yield* firstSource(
          path.join(DISTRO, "src", specifier.slice("#outer/".length)),
        )
      if (specifier.startsWith("#") && from.startsWith(GATE))
        return gateTarget(gatePackage.imports, specifier)
      if (specifier.startsWith("."))
        return yield* firstSource(
          path.join(path.dirname(from), specifier.replace(/\.js$/u, "")),
        )
      if (specifier === GATE_PACKAGE)
        return gateTarget(gatePackage.exports, ".")
      if (specifier.startsWith(`${GATE_PACKAGE}/`))
        return gateTarget(
          gatePackage.exports,
          `.${specifier.slice(GATE_PACKAGE.length)}`,
        )
      return null
    })
  const findings: Array<string> = []
  const names = clearNames(findings)
  checkListedPaths(findings)
  const writtenIn = checkWriters(findings)
  for (const [where, file, writes] of writtenIn) {
    const text = yield* fs.readFileString(path.join(repoRoot, file))
    if (!text.includes(writes))
      findings.push(
        `${where}: WRITERS says ${file} writes ${writes}, which it no longer does; compare what it writes with what the lead reads.`,
      )
  }
  const leadServiceText = yield* fs.readFileString(
    path.join(repoRoot, `${DISTRO}src/lead/lead-service.ts`),
  )
  const leadServiceDecoded = new Set(
    [...leadServiceText.matchAll(SCHEMA_DECODE)].map((match) => match[2] ?? ""),
  )
  for (const entry of LeadClear.LEAD_CLEAR_VALUES) {
    if (entry.on !== "write") continue
    const schemaName = Object.entries(LeadClear).find(
      ([, value]) => value === entry.schema,
    )?.[0]
    if (schemaName === undefined || !leadServiceDecoded.has(schemaName))
      findings.push(
        `${entry.where}: write-key clear schema ${schemaName ?? "(unnamed)"} is not decoded in ${DISTRO}src/lead/lead-service.ts; every clear write key must be schema-validated by the lead.`,
      )
  }
  const extractable = listedEnvelopePaths()
  const reached = new Map<string, string | undefined>()
  const importers = new Map<string, Set<string>>()
  const packagesUsed = new Set<string>()
  const gateImports = new Map<string, Set<string>>()
  const importerLabel = (file: string) =>
    file.startsWith(LEAD_FOLDER)
      ? "src/lead"
      : file.startsWith(`${GATE}src/contracts/`)
        ? path.basename(file, ".ts")
        : file
  const waiting: Array<readonly [string, string | undefined]> =
    LEAD_ENTRIES.map((entry) => [entry, undefined] as const)
  while (waiting.length > 0) {
    const [file, from] = waiting.pop() ?? ["", undefined]
    if (reached.has(file)) continue
    reached.set(file, from)
    if (file.startsWith(GATE) && !GATE_MODULES_READ.has(file)) {
      findings.push(
        `${from ?? "an entry"} brings ${file} into the lead, which is not among the gate modules the lead reads.`,
      )
      continue
    }
    if (
      !file.startsWith(GATE) &&
      !file.startsWith(LEAD_FOLDER) &&
      !GATEWAY_MODULES_REACHED.has(file)
    ) {
      findings.push(
        `${from ?? "an entry"} brings ${file} into the lead, which is outside it.`,
      )
      continue
    }
    const text = yield* fs.readFileString(path.join(repoRoot, file))
    const statements = [...text.matchAll(IMPORT_STATEMENT)].filter(
      (statement) => statement[2] === undefined,
    )
    const specifiers = [
      ...statements.map((statement) => statement[4] ?? ""),
      ...[...text.matchAll(BARE_IMPORT)].map((bare) => bare[1] ?? ""),
      ...[...text.matchAll(DYNAMIC_IMPORT)].map((call) => call[1] ?? ""),
    ]
    for (const specifier of specifiers) {
      if (specifier.endsWith(".json")) continue
      const target = yield* workspaceSource(specifier, file)
      if (target === undefined)
        findings.push(`${file}: ${specifier} does not resolve.`)
      else if (target !== null) {
        waiting.push([target, file])
        const seen = importers.get(target) ?? new Set<string>()
        seen.add(importerLabel(file))
        importers.set(target, seen)
      } else if (PACKAGES_READ.has(specifier)) packagesUsed.add(specifier)
      else
        findings.push(
          `${file} imports ${specifier}, a package the lead does not read.`,
        )
    }
    if (!file.startsWith(LEAD_FOLDER)) continue
    for (const statement of statements) {
      const clause = statement[3] ?? ""
      const specifier = statement[4] ?? ""
      const target = yield* workspaceSource(specifier, file)
      if (target !== undefined && target !== null && target.startsWith(GATE)) {
        const names = gateImports.get(target) ?? new Set<string>()
        for (const name of importedNames(clause)) names.add(name)
        gateImports.set(target, names)
      }
      if (specifier.startsWith("effect/Schema"))
        findings.push(
          `${file} imports ${specifier}; lead code reads Schema only as Schema from effect.`,
        )
      if (
        specifier === "effect" &&
        (/\*\s*as\b/u.test(clause) ||
          /\bSchema\s+as\b/u.test(clause) ||
          /\bSchema[A-Z]\w*/u.test(clause))
      )
        findings.push(
          `${file} imports Schema from effect under another name or with its parts; lead code reads Schema only as Schema.`,
        )
    }
  }
  for (const [listed, kind] of [
    [GATEWAY_MODULES_REACHED, "module"],
    [GATE_MODULES_READ, "gate module"],
  ] as const)
    for (const file of listed.keys())
      if (!reached.has(file))
        findings.push(
          `${file} is listed as a ${kind} the lead reaches, but it no longer does; remove it from the list.`,
        )
  for (const [file, read] of GATE_MODULES_READ) {
    const through = [...(importers.get(file) ?? [])].sort()
    if (through.join("\n") !== [...read.through].sort().join("\n"))
      findings.push(
        `${file} is listed as reached through ${JSON.stringify(read.through)}, but the lead reaches it through ${JSON.stringify(through)}; correct its reason too.`,
      )
  }
  for (const specifier of PACKAGES_READ)
    if (!packagesUsed.has(specifier))
      findings.push(
        `${specifier} is listed as a package the lead reads, but no module the lead reaches imports it; remove it from the list.`,
      )
  for (const [file, names] of gateImports) {
    const imported = [...names].sort()
    const pinned = [...(LEAD_GATE_IMPORTS.get(file) ?? [])].sort()
    if (imported.join("\n") !== pinned.join("\n"))
      findings.push(
        `Lead files import ${JSON.stringify(imported)} from ${file}, but LEAD_GATE_IMPORTS pins ${JSON.stringify(pinned)}; a new value from a gate module is read only once its reason is checked.`,
      )
  }
  for (const file of LEAD_GATE_IMPORTS.keys())
    if (!gateImports.has(file))
      findings.push(
        `LEAD_GATE_IMPORTS pins ${file}, which no lead file imports any longer; remove it.`,
      )
  const allowedLeft = new Map<PlainRead, number>(
    PLAIN_READS_ALLOWED.map((allowed) => [allowed, 0]),
  )
  for (const file of reached.keys()) {
    if (!file.startsWith(LEAD_FOLDER)) continue
    const text = yield* fs.readFileString(path.join(repoRoot, file))
    const code = withoutImports(text, codeText(text))
    for (const [form, pattern] of PLAIN_READS)
      for (const read of code.matchAll(pattern)) {
        const original = text
          .slice(read.index, read.index + read[0].length)
          .trim()
        const allowed = PLAIN_READS_ALLOWED.find(
          (entry) =>
            entry.file === file &&
            entry.form === form &&
            entry.text === original,
        )
        if (allowed === undefined)
          findings.push(
            `${file}:${text.slice(0, read.index).split("\n").length} reads ${original} with ${form}; the lead reads a field only through a schema lead-clear lists.`,
          )
        else allowedLeft.set(allowed, (allowedLeft.get(allowed) ?? 0) + 1)
      }
    if (/\bJSON\.parse\b/u.test(text))
      findings.push(
        `${file} parses JSON itself; the lead reads JSON only through a decoder of a schema in lead-clear.`,
      )
    for (const narrowing of text.matchAll(PREDICATE_NARROWING))
      findings.push(
        `${file} narrows a value by hand with Predicate.${narrowing[1]}; the lead reads a field only through a schema lead-clear lists.`,
      )
    for (const extract of text.matchAll(JSON_EXTRACT)) {
      const column = (extract[1] ?? "").trim()
      const at = (extract[2] ?? "").trim()
      const listed = JSON_EXTRACT_PATH.exec(at)?.[1]
      if (!JSON_EXTRACT_COLUMN.test(column))
        findings.push(
          `${file} reads ${column} with json_extract, which is not a column named through its table.`,
        )
      if (listed === undefined || !extractable.has(listed))
        findings.push(
          `${file} reads ${at} with json_extract, which is not a path lead-clear lists for an envelope.`,
        )
    }
    for (const arrow of text.matchAll(JSON_ARROW)) {
      const at = (arrow[1] ?? "").trim()
      const listed = JSON_EXTRACT_PATH.exec(at)?.[1]
      if (listed === undefined || !extractable.has(listed))
        findings.push(
          `${file} reads ${at} with ->>, which is not a path lead-clear lists for an envelope.`,
        )
    }
    for (const member of text.matchAll(SCHEMA_MEMBER))
      if (!SCHEMA_MEMBERS_ALLOWED.has(member[1] ?? ""))
        findings.push(
          `${file} uses Schema.${member[1]}; lead code builds no schema of its own and decodes only schemas lead-clear lists.`,
        )
    const imported = new Set<string>()
    for (const statement of text.matchAll(LEAD_CONTRACT_IMPORT))
      for (const name of (statement[1] ?? "").split(","))
        imported.add(name.trim().replace(/^type\s+/u, ""))
    const decodes = [...text.matchAll(SCHEMA_DECODE)]
    const decodeCalls = countOf(
      text,
      /\bSchema\.decodeUnknown(?:Option|Effect)\(/gu,
    )
    if (decodes.length !== decodeCalls)
      findings.push(
        `${file} decodes something other than a schema named in lead-clear.`,
      )
    if (
      countOf(text, /\bSchema\.fromJsonString\(/gu) !==
      countOf(text, FROM_JSON_IN_DECODE)
    )
      findings.push(
        `${file} reads JSON with Schema.fromJsonString outside a decode of a schema lead-clear lists.`,
      )
    for (const decode of decodes) {
      const name = decode[2] ?? ""
      if (!names.has(name))
        findings.push(
          `${file} decodes ${name}, which is not in LEAD_CLEAR_ENVELOPES or LEAD_CLEAR_VALUES.`,
        )
      else if (!imported.has(name))
        findings.push(
          `${file} decodes ${name} without importing it from a lead contract.`,
        )
    }
  }
  for (const [allowed, count] of allowedLeft)
    if (count !== 1)
      findings.push(
        `PLAIN_READS_ALLOWED allows ${allowed.text} in ${allowed.file} once, but the lead reads it ${count} times there; ${count === 0 ? "remove the entry" : "each use is allowed on its own"}.`,
      )
  for (const own of OWN_COMPUTER_READS) {
    const text = yield* fs.readFileString(path.join(repoRoot, own.file))
    if (!reached.has(own.file) || !text.includes(own.defines))
      findings.push(
        `${own.file} no longer defines ${own.defines.trim()} where the lead reaches it; remove it from OWN_COMPUTER_READS.`,
      )
  }
  const door = yield* fs.readFileString(path.join(repoRoot, DOOR.file))
  if (!door.includes(DOOR.calls))
    findings.push(
      `${DOOR.file} no longer calls ${DOOR.calls}; the door that opens a connection to the lead moved.`,
    )
  const doorOutside = new Set<string>()
  for (const statement of door.matchAll(IMPORT_STATEMENT)) {
    if (statement[2] !== undefined) continue
    const specifier = statement[4] ?? ""
    const target = yield* workspaceSource(specifier, DOOR.file)
    const inside =
      target !== undefined &&
      target !== null &&
      (target.startsWith(LEAD_FOLDER) || GATE_MODULES_READ.has(target))
    if (!inside && specifier !== "effect") doorOutside.add(specifier)
  }
  const doorListed = [...DOOR.outside].sort()
  const doorRead = [...doorOutside].sort()
  if (doorListed.join("\n") !== doorRead.join("\n"))
    findings.push(
      `${DOOR.file} reads ${JSON.stringify(doorRead)} outside the lead, but DOOR lists ${JSON.stringify(doorListed)}.`,
    )
  if (findings.length > 0) return yield* new LeadBoundaryCrossed({ findings })
  const distro = [...reached.keys()].filter((file) => file.startsWith(DISTRO))
  const gate = [...reached.keys()].filter((file) => file.startsWith(GATE))
  const workspacePackages = [...PACKAGES_READ].filter((specifier) =>
    specifier.startsWith("@outer/"),
  )
  return yield* Effect.log(
    `The lead reaches ${distro.length} distro modules, ${GATEWAY_MODULES_REACHED.size} of them outside src/lead for the reasons listed, and ${gate.length} gate modules, each listed with its reason and the modules it is reached through; lead files import only the ${[...LEAD_GATE_IMPORTS.values()].flat().length} gate values pinned. It decodes only the ${names.size} schemas lead-clear lists, every field it reads in the clear is listed, and it reads no field by hand beyond the ${PLAIN_READS_ALLOWED.length} use allowed. ${writtenIn.length} clear values are written as typed objects in files named, not through a schema. The workspace packages ${workspacePackages.join(", ")} are read by name and not walked. ${OWN_COMPUTER_READS.map((own) => own.defines.replace(/^const\s+|\s*=\s*\($/gu, "")).join(", ")} reads only this computer's own Folders. The door in ${DOOR.file} reads ${DOOR.outside.length} modules outside the lead: ${DOOR.outside.join(", ")}.`,
  )
})

BunRuntime.runMain(
  program.pipe(
    Effect.provide(BunServices.layer),
    Effect.catchTag("LeadBoundaryCrossed", (crossed) =>
      Effect.sync(() => {
        process.stderr.write(
          `The lead answers its verbs without the rest of the Gateway, and reads in the clear only what lead-clear lists:\n${crossed.findings
            .map((finding) => `- ${finding}`)
            .join("\n")}\n`,
        )
        process.exitCode = 1
      }),
    ),
  ),
)
