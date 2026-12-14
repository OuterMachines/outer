import { Effect, Schema } from "effect"
import {
  digest,
  digestSchema,
  invalid,
  mismatch,
  type VolumeError,
} from "#volume/error"
import type { ProofStore } from "#volume/manifest"

const row = Schema.Tuple([Schema.String, Schema.String])
const reference = Schema.Tuple([
  Schema.String,
  Schema.Int.check(Schema.isGreaterThan(0)),
  digestSchema,
])
const page = Schema.Union([
  Schema.Tuple([Schema.Literal(0), Schema.Array(row)]),
  Schema.Tuple([Schema.Literal(1), Schema.Array(reference)]),
])
const parse = Schema.decodeUnknownEffect(Schema.fromJsonString(page))
type Row = typeof row.Type
type Reference = typeof reference.Type
type Page = typeof page.Type
type Change = readonly [string, string | null]
const maxRows = 48
export const MAX_PAGE_BYTES = 96_000
const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0)
const measure = (body: string) => new TextEncoder().encode(body).length
function summary(value: Page, id: string): Reference {
  const count =
    value[0] === 0 ? value[1].length : value[1].reduce((n, x) => n + x[1], 0)
  return [value[1][value[1].length - 1]![0], count, id]
}

export function openTree(store: ProofStore) {
  const read = (id: string, expected?: Reference) =>
    Effect.gen(function* () {
      const body = yield* store.read(id)
      if (
        body.length > MAX_PAGE_BYTES ||
        measure(body) > MAX_PAGE_BYTES ||
        digest(body) !== id
      )
        return yield* Effect.fail(mismatch())
      const value = yield* parse(body).pipe(Effect.mapError(() => mismatch()))
      if (
        !value[1].length ||
        value[1].length > maxRows ||
        JSON.stringify(value) !== body
      )
        return yield* Effect.fail(mismatch())
      let previous: string | undefined
      for (const [key] of value[1]) {
        if (previous !== undefined && previous >= key)
          return yield* Effect.fail(mismatch())
        previous = key
      }
      const [last, count] = summary(value, id)
      if (
        !Number.isSafeInteger(count) ||
        (expected && (expected[0] !== last || expected[1] !== count))
      )
        return yield* Effect.fail(mismatch())
      return value
    })
  function save(value: Page): Effect.Effect<Reference[], VolumeError> {
    return Effect.gen(function* () {
      if (!value[1].length) return []
      const body = JSON.stringify(value)
      if (value[1].length <= maxRows && measure(body) <= MAX_PAGE_BYTES) {
        const id = digest(body)
        yield* store.put(id, body)
        return [summary(value, id)]
      }
      const mid = Math.floor(value[1].length / 2)
      if (!mid || (mid === 1 && value[1].length === 2 && value[0] === 1))
        return yield* Effect.fail(
          invalid("An index record exceeds its page size."),
        )
      const split = (start: number, end?: number): Page =>
        value[0] === 0
          ? [0, value[1].slice(start, end)]
          : [1, value[1].slice(start, end)]
      const left = yield* save(split(0, mid))
      const right = yield* save(split(mid))
      return [...left, ...right]
    })
  }
  function update(
    value: Page,
    edits: readonly Change[],
  ): Effect.Effect<Reference[], VolumeError> {
    return Effect.gen(function* () {
      if (value[0] === 0) {
        const merge = new Map(value[1])
        for (const [key, data] of edits) {
          if (data === null) merge.delete(key)
          else merge.set(key, data)
        }
        return yield* save([0, [...merge].sort(([a], [b]) => compare(a, b))])
      }
      let offset = 0
      const children: Reference[] = []
      for (const [i, ref] of value[1].entries()) {
        const begin = offset
        while (
          offset < edits.length &&
          (edits[offset]![0] <= ref[0] || i === value[1].length - 1)
        )
          offset++
        if (offset === begin) children.push(ref)
        else {
          const child = yield* read(ref[2], ref)
          children.push(...(yield* update(child, edits.slice(begin, offset))))
        }
      }
      return yield* save([1, children])
    })
  }
  const write = (
    root: string | null,
    changes: ReadonlyMap<string, string | null>,
  ) =>
    Effect.gen(function* () {
      if (!changes.size) return root
      const edits = [...changes].sort(([a], [b]) => compare(a, b))
      const page: Page = root === null ? [0, []] : yield* read(root)
      let level = yield* update(page, edits)
      while (level.length > 1) {
        const parents = yield* save([1, level])
        if (parents.length >= level.length) return yield* Effect.fail(invalid())
        level = parents
      }
      return level[0]?.[2] ?? null
    })
  const lookup = (
    root: string | null,
    key: string,
  ): Effect.Effect<{ rank: number; data: string | undefined }, VolumeError> =>
    Effect.gen(function* () {
      let rank = 0
      let id = root,
        ref: Reference | undefined
      while (id) {
        const node: Page = yield* read(id, ref)
        if (node[0] === 0) {
          for (const [name, data] of node[1]) {
            if (name === key) return { rank, data }
            if (name > key) break
            rank++
          }
          break
        }
        ref = undefined
        for (const child of node[1]) {
          if (child[0] >= key) {
            ref = child
            break
          }
          rank += child[1]
        }
        if (!ref) break
        id = ref[2]
      }
      return { rank, data: undefined }
    })
  const get = (root: string | null, key: string) =>
    lookup(root, key).pipe(Effect.map((value) => value.data))
  function pageOf(
    root: string | null,
    prefix: string,
    start: number,
    limit: number,
  ) {
    return Effect.gen(function* () {
      if (
        !prefix.endsWith("\0") ||
        !Number.isSafeInteger(start) ||
        start < 0 ||
        !Number.isSafeInteger(limit) ||
        limit < 1 ||
        limit > 1000
      )
        return yield* Effect.fail(invalid())
      const first = (yield* lookup(root, prefix)).rank
      const end = (yield* lookup(root, prefix.slice(0, -1) + "\x01")).rank
      if (first > end || start > end - first)
        return yield* Effect.fail(invalid())
      const rows: Row[] = []
      const amount = Math.min(limit, end - first - start)
      function take(
        id: string,
        skip: number,
        expected?: Reference,
      ): Effect.Effect<void, VolumeError> {
        return Effect.gen(function* () {
          const node = yield* read(id, expected)
          if (node[0] === 0) {
            rows.push(...node[1].slice(skip, skip + amount - rows.length))
            return
          }
          for (const child of node[1]) {
            if (rows.length >= amount) break
            if (skip >= child[1]) skip -= child[1]
            else {
              yield* take(child[2], skip, child)
              skip = 0
            }
          }
        })
      }
      if (root && amount) yield* take(root, first + start)
      if (
        rows.length !== amount ||
        rows.some(([key]) => !key.startsWith(prefix))
      )
        return yield* Effect.fail(mismatch())
      return { rows, total: end - first }
    })
  }
  return { get, write, pageOf }
}
