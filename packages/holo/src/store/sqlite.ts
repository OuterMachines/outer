import { Database } from "bun:sqlite"
import { createHash } from "node:crypto"
import schemaSql from "#holo-store-sql" with { type: "text" }
import type { Places } from "#holo/places"
import {
  arrivals,
  branches,
  heads,
  held,
  merges,
  operations,
  prewarmBases,
  reads,
  repositories,
  saved,
  versions,
} from "#holo/store/schema"
import { type HoloStoreApi, StoreError } from "#holo/store/store"
import { and, asc, eq, max, sql } from "drizzle-orm"
import { drizzle } from "drizzle-orm/bun-sqlite"
import { Effect, FileSystem, Path } from "effect"
import * as Semaphore from "effect/Semaphore"

const failed = (message: string) => (cause: unknown) =>
  new StoreError({
    message: `${message}: ${cause instanceof Error ? cause.message : String(cause)}`,
    cause,
  })

const now = () => new Date().toISOString()

const statementsOf = (text: string) =>
  text
    .split(/;\s*\n/u)
    .map((statement) => statement.trim().replace(/;$/u, ""))
    .filter((statement) => statement !== "")

export const openSqliteStore = (places: Places) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const client = yield* Effect.try({
      try: () => new Database(places.database, { create: true }),
      catch: failed(`The store ${places.database} could not be opened`),
    })
    yield* Effect.addFinalizer(() => Effect.sync(() => client.close()))
    const db = drizzle({ client })
    const io = <A>(message: string, run: () => A) =>
      Effect.try({ try: run, catch: failed(message) })
    yield* io("The store could not be set up", () => {
      client.run("PRAGMA journal_mode = WAL")
      client.run("PRAGMA busy_timeout = 5000")
      const known = db.get<{ readonly count: number }>(
        sql`select count(*) as count from sqlite_master where type = 'table' and name = 'holo_heads'`,
      )
      if (known.count === 0)
        db.transaction((tx) => {
          for (const statement of statementsOf(schemaSql))
            tx.run(sql.raw(statement))
        })
    })
    const writing = yield* Semaphore.make(1)
    const contentPath = (address: string) =>
      path.join(places.objects, address.slice(0, 2), address.slice(2))

    const api: HoloStoreApi = {
      transaction: (effect) =>
        writing.withPermits(1)(
          Effect.acquireUseRelease(
            io("A store transaction could not begin", () =>
              client.run("BEGIN IMMEDIATE"),
            ),
            () => effect,
            (_, exit) =>
              io("A store transaction could not end", () =>
                client.run(exit._tag === "Success" ? "COMMIT" : "ROLLBACK"),
              ).pipe(Effect.orDie),
          ),
        ),
      putRepository: (row) =>
        io("A repository could not be recorded", () =>
          db
            .insert(repositories)
            .values(row)
            .onConflictDoUpdate({
              target: repositories.id,
              set: { line: row.line, prewarmScript: row.prewarmScript },
            })
            .run(),
        ).pipe(Effect.asVoid),
      repository: (id) =>
        io("A repository could not be read", () =>
          db.select().from(repositories).where(eq(repositories.id, id)).get(),
        ),
      repositoryAt: (at) =>
        io("A repository could not be read", () =>
          db.select().from(repositories).where(eq(repositories.path, at)).get(),
        ),
      repositoryList: () =>
        io("The repositories could not be read", () =>
          db.select().from(repositories).orderBy(asc(repositories.path)).all(),
        ),
      putVersion: (row) =>
        io("A version could not be recorded", () =>
          db.insert(versions).values(row).onConflictDoNothing().run(),
        ).pipe(Effect.asVoid),
      version: (id) =>
        io("A version could not be read", () =>
          db.select().from(versions).where(eq(versions.id, id)).get(),
        ),
      head: (repository) =>
        io("A head could not be read", () =>
          db.select().from(heads).where(eq(heads.repository, repository)).get(),
        ),
      startHead: (repository, version) =>
        io("A head could not be started", () =>
          db
            .insert(heads)
            .values({ repository, version, generation: 1 })
            .onConflictDoNothing()
            .run(),
        ).pipe(Effect.asVoid),
      moveHead: (input) =>
        io("A head could not be moved", () =>
          db
            .update(heads)
            .set({
              version: input.next,
              generation: sql`${heads.generation} + 1`,
            })
            .where(
              and(
                eq(heads.repository, input.repository),
                eq(heads.version, input.expected),
              ),
            )
            .returning({ version: heads.version })
            .all(),
        ).pipe(Effect.map((moved) => moved.length === 1)),
      putBranch: (row) =>
        io("A branch could not be recorded", () =>
          db.insert(branches).values(row).run(),
        ).pipe(Effect.asVoid),
      branch: (id) =>
        io("A branch could not be read", () =>
          db.select().from(branches).where(eq(branches.id, id)).get(),
        ),
      branchNamed: (repository, name) =>
        io("A branch could not be read", () =>
          db
            .select()
            .from(branches)
            .where(
              and(
                eq(branches.repository, repository),
                eq(branches.name, name),
                eq(branches.state, "open"),
              ),
            )
            .get(),
        ),
      branchList: (repository) =>
        io("The branches could not be read", () =>
          db
            .select()
            .from(branches)
            .where(
              and(
                eq(branches.repository, repository),
                eq(branches.state, "open"),
              ),
            )
            .orderBy(asc(branches.createdAt))
            .all(),
        ),
      setBranchBase: (id, base) =>
        io("A branch's base could not be moved", () =>
          db.update(branches).set({ base }).where(eq(branches.id, id)).run(),
        ).pipe(Effect.asVoid),
      setBranchCheckout: (id, checkout) =>
        io("A branch's checkout could not be recorded", () =>
          db
            .update(branches)
            .set({ checkout })
            .where(eq(branches.id, id))
            .run(),
        ).pipe(Effect.asVoid),
      dropBranch: (id) =>
        io("A branch could not be dropped", () =>
          db.transaction((tx) => {
            tx.update(branches)
              .set({ state: "dropped", checkout: null })
              .where(eq(branches.id, id))
              .run()
            tx.delete(held).where(eq(held.branch, id)).run()
            tx.delete(reads).where(eq(reads.branch, id)).run()
            tx.delete(saved).where(eq(saved.branch, id)).run()
          }),
        ),
      heldOf: (branch) =>
        io("A branch's held changes could not be read", () =>
          db
            .select()
            .from(held)
            .where(eq(held.branch, branch))
            .orderBy(asc(held.path))
            .all(),
        ),
      putHeld: (row) =>
        io("A held change could not be recorded", () =>
          db
            .insert(held)
            .values(row)
            .onConflictDoUpdate({
              target: [held.branch, held.path],
              set: {
                kind: row.kind,
                address: row.address,
                mode: row.mode,
                basis: row.basis,
              },
            })
            .run(),
        ).pipe(Effect.asVoid),
      removeHeld: (branch, at) =>
        io("A held change could not be removed", () =>
          db
            .delete(held)
            .where(and(eq(held.branch, branch), eq(held.path, at)))
            .run(),
        ).pipe(Effect.asVoid),
      clearHeld: (branch) =>
        io("A branch's held changes could not be removed", () =>
          db.delete(held).where(eq(held.branch, branch)).run(),
        ).pipe(Effect.asVoid),
      noteRead: (input) =>
        io("A read could not be noted", () =>
          db
            .insert(reads)
            .values(input)
            .onConflictDoUpdate({
              target: [reads.branch, reads.path],
              set: { version: input.version },
            })
            .run(),
        ).pipe(Effect.asVoid),
      readAt: (branch, at) =>
        io("A read could not be looked up", () =>
          db
            .select({ version: reads.version })
            .from(reads)
            .where(and(eq(reads.branch, branch), eq(reads.path, at)))
            .get(),
        ).pipe(Effect.map((row) => row?.version)),
      nextSavedNumber: (group) =>
        io("A version number could not be found", () =>
          db
            .select({ last: max(saved.number) })
            .from(saved)
            .where(eq(saved.groupId, group))
            .get(),
        ).pipe(Effect.map((row) => (row?.last ?? 0) + 1)),
      putSaved: (row) =>
        io("A version could not be saved", () =>
          db.insert(saved).values(row).run(),
        ).pipe(Effect.asVoid),
      savedOf: (group) =>
        io("The versions could not be read", () =>
          db
            .select()
            .from(saved)
            .where(eq(saved.groupId, group))
            .orderBy(asc(saved.number))
            .all(),
        ),
      putMerge: (row) =>
        io("A merge could not be recorded", () =>
          db
            .insert(merges)
            .values(row)
            .onConflictDoUpdate({
              target: merges.id,
              set: {
                state: row.state,
                newVersion: row.newVersion,
                answer: row.answer,
              },
            })
            .run(),
        ).pipe(Effect.asVoid),
      mergesOf: (branch) =>
        io("The merges could not be read", () =>
          db
            .select()
            .from(merges)
            .where(eq(merges.branch, branch))
            .orderBy(asc(merges.createdAt))
            .all(),
        ),
      putArrival: (row) =>
        io("An arrival could not be recorded", () =>
          db.insert(arrivals).values(row).run(),
        ).pipe(Effect.asVoid),
      arrivalsOnto: (branch) =>
        io("The arrivals could not be read", () =>
          db
            .select()
            .from(arrivals)
            .where(eq(arrivals.ontoBranch, branch))
            .orderBy(asc(arrivals.createdAt))
            .all(),
        ),
      log: (input) =>
        io("An operation could not be logged", () =>
          db
            .insert(operations)
            .values({ ...input, at: now() })
            .run(),
        ).pipe(Effect.asVoid),
      putPrewarmBase: (row) =>
        io("A prewarm base could not be recorded", () =>
          db
            .insert(prewarmBases)
            .values(row)
            .onConflictDoUpdate({
              target: [prewarmBases.repository, prewarmBases.commit],
              set: { dir: row.dir, outputs: row.outputs, builtAt: row.builtAt },
            })
            .run(),
        ).pipe(Effect.asVoid),
      prewarmBasesOf: (repository) =>
        io("The prewarm bases could not be read", () =>
          db
            .select()
            .from(prewarmBases)
            .where(eq(prewarmBases.repository, repository))
            .orderBy(asc(prewarmBases.builtAt))
            .all(),
        ),
      putContent: (bytes) =>
        Effect.gen(function* () {
          const address = createHash("sha256").update(bytes).digest("hex")
          const target = contentPath(address)
          if (yield* fileSystem.exists(target)) return address
          yield* fileSystem.makeDirectory(path.dirname(target), {
            recursive: true,
          })
          const staged = `${target}.${String(process.pid)}.part`
          yield* fileSystem.writeFile(staged, bytes)
          yield* fileSystem.rename(staged, target)
          return address
        }).pipe(Effect.mapError(failed("A file could not be kept"))),
      content: (address) =>
        fileSystem
          .readFile(contentPath(address))
          .pipe(Effect.mapError(failed(`The kept file ${address} is gone`))),
    }
    return api
  })
