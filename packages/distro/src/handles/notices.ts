import type { HandleNotifyAsk } from "@outer/gate/contracts/handles"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { and, desc, eq, inArray, isNull, ne, or } from "drizzle-orm"
import { Clock, Effect, Schedule, Semaphore } from "effect"
import {
  outerHandleAttachments as attached,
  outerHandleNotices as notices,
  outerHandles as handles,
} from "#outer/database/handle-schema"
import { withSqliteTransaction } from "#outer/database/sqlite-transaction"
import type { HandleTurnDelivery } from "#outer/handles/service"
import { resourceRevision } from "#outer/spaces/resource-seat"

type Notice = typeof notices.$inferSelect
type Target = {
  readonly taskId?: string
  readonly serverId?: string
  readonly handleId?: string
  readonly key?: string
}

export const makeHandleNotices = (
  deliver: HandleTurnDelivery,
  verify: (taskId: string, revision: string | null) => Effect.Effect<boolean>,
) =>
  Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const { db } = database
    const sending = Semaphore.makeUnsafe(1)
    const scope = (target: Target) =>
      and(
        target.taskId === undefined
          ? undefined
          : eq(notices.taskId, target.taskId),
        target.serverId === undefined
          ? undefined
          : eq(notices.serverId, target.serverId),
        target.handleId === undefined
          ? undefined
          : eq(notices.handleId, target.handleId),
        target.key === undefined
          ? undefined
          : eq(notices.noticeKey, target.key),
      )
    const live = () =>
      db
        .select({ notice: notices })
        .from(notices)
        .innerJoin(
          attached,
          and(
            eq(attached.serverId, notices.serverId),
            eq(attached.handleId, notices.handleId),
            eq(attached.taskId, notices.taskId),
            eq(attached.attachedAtMillis, notices.attachedAtMillis),
            isNull(attached.detachedReason),
          ),
        )
        .innerJoin(
          handles,
          and(
            eq(handles.serverId, notices.serverId),
            eq(handles.handleId, notices.handleId),
            isNull(handles.goneAtMillis),
            isNull(handles.endedReason),
          ),
        )
    const clear = (target: Target) =>
      db
        .update(notices)
        .set({ claimedBy: "discarded", text: "" })
        .where(and(scope(target), isNull(notices.claimedBy)))
        .returning({ id: notices.id })
        .all()
        .pipe(
          Effect.map((rows) => rows.length),
          Effect.orElseSucceed(() => 0),
        )
    const claim = (rows: ReadonlyArray<Notice>, claimedBy: string) =>
      rows.length === 0
        ? Effect.void
        : db
            .update(notices)
            .set({ claimedBy })
            .where(
              and(
                isNull(notices.claimedBy),
                inArray(
                  notices.id,
                  rows.map((row) => row.id),
                ),
              ),
            )
            .run()
            .pipe(Effect.asVoid)
    const enqueue = (
      serverId: string,
      attachedAtMillis: number,
      ask: HandleNotifyAsk,
      grantRevision: string | null,
    ) =>
      withSqliteTransaction(
        Effect.gen(function* () {
          const { handleId, taskId, mode, text } = ask
          if (mode === "interrupt") return false
          const slot = { serverId, handleId, taskId, attachedAtMillis }
          const createdAtMillis = yield* Clock.currentTimeMillis
          const noticeKey = ask.key ?? "default"
          const id = resourceRevision({
            ...slot,
            noticeKey,
            mode,
            eventId:
              ask.eventId ??
              (mode === "trailer"
                ? [text, createdAtMillis]
                : (ask.key ?? crypto.randomUUID())),
          })
          const written = yield* db
            .insert(notices)
            .values({
              ...slot,
              id,
              noticeKey,
              text,
              mode,
              createdAtMillis,
              grantRevision,
              fallback: ask.fallback ?? "drop",
            })
            .onConflictDoNothing()
            .returning({ id: notices.id })
            .get()
          if (!written || mode !== "trailer") return true
          yield* db
            .update(notices)
            .set({ claimedBy: "superseded", text: "" })
            .where(
              and(
                scope({ ...slot, key: noticeKey }),
                eq(notices.mode, "trailer"),
                ne(notices.id, id),
                isNull(notices.claimedBy),
              ),
            )
            .run()
          const stale = yield* db
            .select({ id: notices.id })
            .from(notices)
            .where(
              and(
                eq(notices.taskId, taskId),
                eq(notices.mode, "trailer"),
                isNull(notices.claimedBy),
              ),
            )
            .orderBy(desc(notices.createdAtMillis), desc(notices.id))
            .all()
          if (stale.length > 16)
            yield* db
              .update(notices)
              .set({ claimedBy: "superseded", text: "" })
              .where(
                inArray(
                  notices.id,
                  stale.slice(16).map((row) => row.id),
                ),
              )
              .run()
          return true
        }),
        database,
      ).pipe(Effect.orElseSucceed(() => false))
    const drain = (taskId: string, operationId: string) =>
      Effect.gen(function* () {
        const reader = "tool:" + operationId
        const rows = yield* withSqliteTransaction(
          Effect.gen(function* () {
            const rows = yield* live()
              .where(
                and(
                  eq(notices.taskId, taskId),
                  eq(notices.mode, "trailer"),
                  or(isNull(notices.claimedBy), eq(notices.claimedBy, reader)),
                ),
              )
              .orderBy(notices.createdAtMillis, notices.id)
              .all()
            const prior = rows.filter((row) => row.notice.claimedBy === reader)
            if (prior.length) return prior
            yield* claim(
              rows.map((row) => row.notice),
              reader,
            )
            return rows
          }),
          database,
        )
        const texts: string[] = []
        for (const { notice } of rows)
          if (yield* verify(taskId, notice.grantRevision))
            texts.push(notice.text)
        return texts
      }).pipe(Effect.orElseSucceed(() => []))
    const send = sending.withPermits(1)(
      Effect.gen(function* () {
        const ready = yield* live()
          .where(and(ne(notices.mode, "trailer"), isNull(notices.claimedBy)))
          .orderBy(notices.createdAtMillis)
          .limit(64)
          .all()
        for (const { notice } of ready) {
          if (notice.mode === "trailer") continue
          const { taskId, serverId, handleId, text } = notice
          if (!(yield* verify(taskId, notice.grantRevision))) {
            yield* claim([notice], "discarded")
            continue
          }
          const current = yield* live()
            .where(and(eq(notices.id, notice.id), isNull(notices.claimedBy)))
            .get()
          if (!current) continue
          if (
            yield* deliver({
              taskId,
              serverId,
              handleId,
              mode: notice.mode,
              key: notice.id,
              text,
            })
          )
            yield* claim([notice], "delivered")
        }
      }).pipe(Effect.ignore),
    )
    const flush = (taskId: string) =>
      Effect.gen(function* () {
        yield* withSqliteTransaction(
          Effect.gen(function* () {
            const pending = and(
              eq(notices.taskId, taskId),
              eq(notices.mode, "trailer"),
              isNull(notices.claimedBy),
            )
            yield* db
              .update(notices)
              .set({ mode: "followUp" })
              .where(and(pending, eq(notices.fallback, "followUp")))
              .run()
            yield* db
              .update(notices)
              .set({ claimedBy: "expired", text: "" })
              .where(pending)
              .run()
          }),
          database,
        )
        yield* send
      }).pipe(Effect.ignore)
    yield* send.pipe(
      Effect.repeat(Schedule.spaced("3 seconds")),
      Effect.forkScoped,
    )
    return { clear, enqueue, send, drain, flush }
  })
