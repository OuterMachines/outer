import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { and, eq } from "drizzle-orm"
import { Effect, Context as EffectContext, Layer, Schema } from "effect"
import {
  outerRuntimeChannelOutboundAcks,
  outerRuntimeChannels,
} from "#outer/database/runtime-service-local-schema"

export const RuntimeChannelRecordSchema = Schema.Struct({
  personId: Schema.String,
  id: Schema.String,
  connectionId: Schema.String,
  appId: Schema.NullOr(Schema.String),
  displayName: Schema.NullOr(Schema.String),
  jidPrefixes: Schema.Array(Schema.String),
  capabilities: Schema.Array(Schema.String),
  createdAt: Schema.String,
  updatedAt: Schema.String,
})

export type RuntimeChannelRecord = Schema.Schema.Type<
  typeof RuntimeChannelRecordSchema
>

export const RuntimeChannelOutboundAckRecordSchema = Schema.Struct({
  personId: Schema.String,
  connectionId: Schema.String,
  outboundId: Schema.String,
  ackedAt: Schema.String,
})

export type RuntimeChannelOutboundAckRecord = Schema.Schema.Type<
  typeof RuntimeChannelOutboundAckRecordSchema
>

export type OuterChannelRepositoryApi = {
  readonly upsertChannel: (
    channel: RuntimeChannelRecord,
  ) => Effect.Effect<RuntimeChannelRecord>
  readonly getChannel: (input: {
    readonly personId: string
    readonly channelId: string
  }) => Effect.Effect<RuntimeChannelRecord | null>
  readonly listChannels: (input: {
    readonly personId: string
  }) => Effect.Effect<ReadonlyArray<RuntimeChannelRecord>>
  readonly listChannelsWithId: (input: {
    readonly channelId: string
  }) => Effect.Effect<ReadonlyArray<RuntimeChannelRecord>>
  readonly deleteChannel: (input: {
    readonly personId: string
    readonly channelId: string
  }) => Effect.Effect<boolean>
  readonly ackChannelOutbound: (
    ack: RuntimeChannelOutboundAckRecord,
  ) => Effect.Effect<RuntimeChannelOutboundAckRecord>
  readonly listChannelOutboundAcks: (input: {
    readonly personId: string
    readonly connectionId: string
  }) => Effect.Effect<ReadonlyArray<RuntimeChannelOutboundAckRecord>>
  readonly hasChannelOutboundAck: (input: {
    readonly personId: string
    readonly connectionId: string
    readonly outboundId: string
  }) => Effect.Effect<boolean>
}

export class OuterChannelRepository extends EffectContext.Service<
  OuterChannelRepository,
  OuterChannelRepositoryApi
>()("@outer/distro/OuterChannelRepository") {}

const decodeChannel = Schema.decodeUnknownSync(RuntimeChannelRecordSchema)
const decodeChannelOutboundAck = Schema.decodeUnknownSync(
  RuntimeChannelOutboundAckRecordSchema,
)
const decodeStringArrayJson = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.Array(Schema.String)),
)

function parseJsonArray(value: string): ReadonlyArray<string> {
  return decodeStringArrayJson(value)
}

function toChannelRecord(
  row: typeof outerRuntimeChannels.$inferSelect,
): RuntimeChannelRecord {
  return decodeChannel({
    personId: row.personId,
    id: row.id,
    connectionId: row.connectionId,
    appId: row.appId,
    displayName: row.displayName,
    jidPrefixes: parseJsonArray(row.jidPrefixesJson),
    capabilities: parseJsonArray(row.capabilitiesJson),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  })
}

function channelKey(input: {
  readonly personId: string
  readonly channelId: string
}): string {
  return `${input.personId}\u0000${input.channelId}`
}

function outboundAckKey(input: {
  readonly personId: string
  readonly connectionId: string
  readonly outboundId: string
}): string {
  return `${input.personId}\u0000${input.connectionId}\u0000${input.outboundId}`
}

function toChannelOutboundAckRecord(
  row: typeof outerRuntimeChannelOutboundAcks.$inferSelect,
): RuntimeChannelOutboundAckRecord {
  return decodeChannelOutboundAck({
    personId: row.personId,
    connectionId: row.connectionId,
    outboundId: row.outboundId,
    ackedAt: row.ackedAt,
  })
}

export const outerChannelRepositoryLayer = Layer.effect(
  OuterChannelRepository,
  Effect.gen(function* () {
    const sqlite = yield* SqliteGatewayDatabase
    const db = sqlite.db
    return OuterChannelRepository.of({
      upsertChannel: (channel) =>
        Effect.gen(function* () {
          const decoded = decodeChannel({
            ...channel,
            personId: channel.personId,
          })
          yield* db
            .insert(outerRuntimeChannels)
            .values({
              key: channelKey({
                personId: decoded.personId,
                channelId: decoded.id,
              }),
              personId: decoded.personId,
              id: decoded.id,
              connectionId: decoded.connectionId,
              appId: decoded.appId,
              displayName: decoded.displayName,
              jidPrefixesJson: JSON.stringify(decoded.jidPrefixes),
              capabilitiesJson: JSON.stringify(decoded.capabilities),
              createdAt: decoded.createdAt,
              updatedAt: decoded.updatedAt,
            })
            .onConflictDoUpdate({
              target: outerRuntimeChannels.key,
              set: {
                personId: decoded.personId,
                id: decoded.id,
                connectionId: decoded.connectionId,
                appId: decoded.appId,
                displayName: decoded.displayName,
                jidPrefixesJson: JSON.stringify(decoded.jidPrefixes),
                capabilitiesJson: JSON.stringify(decoded.capabilities),
                updatedAt: decoded.updatedAt,
              },
            })
            .run()
          return decoded
        }).pipe(Effect.orDie),
      getChannel: (input) =>
        Effect.gen(function* () {
          const row = yield* db
            .select()
            .from(outerRuntimeChannels)
            .where(eq(outerRuntimeChannels.key, channelKey(input)))
            .limit(1)
            .get()
          return row ? toChannelRecord(row) : null
        }).pipe(Effect.orDie),
      listChannels: (input) =>
        Effect.gen(function* () {
          const rows = yield* db
            .select()
            .from(outerRuntimeChannels)
            .where(eq(outerRuntimeChannels.personId, input.personId))
            .all()
          return rows.map(toChannelRecord)
        }).pipe(Effect.orDie),
      listChannelsWithId: (input) =>
        db
          .select()
          .from(outerRuntimeChannels)
          .where(eq(outerRuntimeChannels.id, input.channelId))
          .all()
          .pipe(
            Effect.map((rows) => rows.map(toChannelRecord)),
            Effect.orDie,
          ),
      deleteChannel: (input) =>
        Effect.gen(function* () {
          const deleted = yield* db
            .delete(outerRuntimeChannels)
            .where(eq(outerRuntimeChannels.key, channelKey(input)))
            .returning({ key: outerRuntimeChannels.key })
          return deleted.length > 0
        }).pipe(Effect.orDie),
      ackChannelOutbound: (ack) =>
        Effect.gen(function* () {
          const decoded = decodeChannelOutboundAck({
            ...ack,
            personId: ack.personId,
          })
          yield* db
            .insert(outerRuntimeChannelOutboundAcks)
            .values({
              key: outboundAckKey(decoded),
              personId: decoded.personId,
              connectionId: decoded.connectionId,
              outboundId: decoded.outboundId,
              ackedAt: decoded.ackedAt,
            })
            .onConflictDoUpdate({
              target: outerRuntimeChannelOutboundAcks.key,
              set: {
                personId: decoded.personId,
                connectionId: decoded.connectionId,
                outboundId: decoded.outboundId,
                ackedAt: decoded.ackedAt,
              },
            })
            .run()
          return decoded
        }).pipe(Effect.orDie),
      listChannelOutboundAcks: (input) =>
        Effect.gen(function* () {
          const rows = yield* db
            .select()
            .from(outerRuntimeChannelOutboundAcks)
            .where(
              and(
                eq(outerRuntimeChannelOutboundAcks.personId, input.personId),
                eq(
                  outerRuntimeChannelOutboundAcks.connectionId,
                  input.connectionId,
                ),
              ),
            )
            .all()
          return rows.map(toChannelOutboundAckRecord)
        }).pipe(Effect.orDie),
      hasChannelOutboundAck: (input) =>
        Effect.gen(function* () {
          const row = yield* db
            .select({ key: outerRuntimeChannelOutboundAcks.key })
            .from(outerRuntimeChannelOutboundAcks)
            .where(
              eq(outerRuntimeChannelOutboundAcks.key, outboundAckKey(input)),
            )
            .limit(1)
            .get()
          return Boolean(row)
        }).pipe(Effect.orDie),
    })
  }),
)
