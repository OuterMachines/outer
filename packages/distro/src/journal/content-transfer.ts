import {
  FleetFactJsonValueSchema,
  FleetFactScopeSchema,
  type FleetFactScope,
} from "@outer/gate/contracts/fleet-fact"
import type { JournalContentObject } from "@outer/gate/contracts/journal"
import { sha256 } from "@noble/hashes/sha2.js"
import { bytesToHex } from "@noble/hashes/utils.js"
import type { SqliteGatewayDatabaseService } from "@outer/gate-adapters/sqlite"
import { canonicalJson } from "@outer/utils/canonical-json"
import { eq, inArray } from "drizzle-orm"
import { Effect, Option, Schema } from "effect"
import { exportJournalContent } from "#outer/journal/content"
import { journalSpaceScope } from "#outer/journal/entry"
import { CONTENT_NAMESPACE } from "#outer/journal/texts"
import { outerJournalContent } from "#outer/lead/records-schema"

const ENTRY_VALUE_NAMESPACE = "outer.journal.entry-value.v1"

export type JournalValueBinding = {
  readonly scope: FleetFactScope
  readonly subject: string
}

const NonceSchema = Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/u))

const TransferredSchema = Schema.Union([
  Schema.Struct({
    namespace: Schema.Literal(CONTENT_NAMESPACE),
    value: Schema.Struct({
      nonce: NonceSchema,
      value: FleetFactJsonValueSchema,
    }),
  }),
  Schema.Struct({
    namespace: Schema.Literal(ENTRY_VALUE_NAMESPACE),
    value: Schema.Struct({
      scope: FleetFactScopeSchema,
      subject: Schema.String,
      nonce: NonceSchema,
      value: FleetFactJsonValueSchema,
    }),
  }),
])

const decodeTransferred = Schema.decodeUnknownOption(
  Schema.fromJsonString(TransferredSchema),
)

const journalContentBytes = (
  object: JournalContentObject,
  binding: JournalValueBinding | undefined,
) =>
  new TextEncoder().encode(
    canonicalJson(
      binding === undefined
        ? {
            namespace: CONTENT_NAMESPACE,
            value: { nonce: object.nonce, value: object.value },
          }
        : {
            namespace: ENTRY_VALUE_NAMESPACE,
            value: {
              scope: binding.scope,
              subject: binding.subject,
              nonce: object.nonce,
              value: object.value,
            },
          },
    ),
  )

export const journalContentFromBytes = (
  digest: string,
  bytes: Uint8Array,
): Option.Option<{
  readonly object: JournalContentObject
  readonly binding: JournalValueBinding | undefined
}> =>
  decodeTransferred(new TextDecoder().decode(bytes)).pipe(
    Option.map((transferred) => ({
      object: {
        digest,
        nonce: transferred.value.nonce,
        value: transferred.value.value,
      },
      binding:
        transferred.namespace === ENTRY_VALUE_NAMESPACE
          ? {
              scope: transferred.value.scope,
              subject: transferred.value.subject,
            }
          : undefined,
    })),
  )

const scopeOfStoredContent = (
  scopeKind: string,
  scopeIdentityId: string,
): FleetFactScope =>
  scopeKind === "space"
    ? journalSpaceScope(scopeIdentityId)
    : scopeKind === "collective"
      ? {
          kind: "collective",
          collective: {
            kind: "collective",
            collectiveContextId: scopeIdentityId,
          },
        }
      : {
          kind: "context",
          context: {
            kind: "context_identity",
            contextIdentityId: scopeIdentityId,
          },
        }

const STORED_CONTENT_READ_AT_ONCE = 500

const verifiedContentBytes = (
  object: JournalContentObject,
  row: {
    readonly scopeKind: string
    readonly scopeIdentityId: string
    readonly subject: string
  },
) => {
  for (const binding of [
    undefined,
    {
      scope: scopeOfStoredContent(row.scopeKind, row.scopeIdentityId),
      subject: row.subject,
    },
  ]) {
    const bytes = journalContentBytes(object, binding)
    if (`sha256:${bytesToHex(sha256(bytes))}` === object.digest) return bytes
  }
  return undefined
}

export const storedJournalContentBytes = (
  database: SqliteGatewayDatabaseService,
  address: string,
) =>
  Effect.gen(function* () {
    const row = yield* database.db
      .select({
        scopeKind: outerJournalContent.scopeKind,
        scopeIdentityId: outerJournalContent.scopeIdentityId,
        subject: outerJournalContent.subject,
      })
      .from(outerJournalContent)
      .where(eq(outerJournalContent.digest, address))
      .get()
    if (row === undefined) return undefined
    const [object] = yield* exportJournalContent({
      database,
      digests: [address],
    })
    if (object === undefined) return undefined
    return verifiedContentBytes(object, row)
  })

export const storedJournalContentBytesMany = (
  database: SqliteGatewayDatabaseService,
  addresses: ReadonlyArray<string>,
) =>
  Effect.gen(function* () {
    const found = new Map<string, Uint8Array>()
    const unique = [...new Set(addresses)]
    for (let at = 0; at < unique.length; at += STORED_CONTENT_READ_AT_ONCE) {
      const asked = unique.slice(at, at + STORED_CONTENT_READ_AT_ONCE)
      const rows = new Map(
        (yield* database.db
          .select({
            digest: outerJournalContent.digest,
            scopeKind: outerJournalContent.scopeKind,
            scopeIdentityId: outerJournalContent.scopeIdentityId,
            subject: outerJournalContent.subject,
          })
          .from(outerJournalContent)
          .where(inArray(outerJournalContent.digest, asked))
          .all()).map((row) => [row.digest, row]),
      )
      if (rows.size === 0) continue
      for (const object of yield* exportJournalContent({
        database,
        digests: [...rows.keys()],
      })) {
        const row = rows.get(object.digest)
        if (row === undefined) continue
        const bytes = verifiedContentBytes(object, row)
        if (bytes !== undefined) found.set(object.digest, bytes)
      }
    }
    return found
  })
