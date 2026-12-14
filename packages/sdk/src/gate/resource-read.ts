import {
  BoundFolderReadSchema,
  BoundFolderReadOptionsSchema,
  boundFolderBytes,
  type BoundFolderContentSchema,
  type FolderByteCount,
  type SpaceResourceView,
} from "@outer/gate/contracts/space-resources"
import { Data, Effect, Option, Schema, Stream } from "effect"

type Read = typeof BoundFolderReadSchema.Type
type Options = typeof BoundFolderReadOptionsSchema.Type
type Content = typeof BoundFolderContentSchema.Type
type Binding = SpaceResourceView["bindings"][number]
type Cursor = { readonly read: Read; readonly bytes?: FolderByteCount }

class InvalidFolderRead extends Data.TaggedError("InvalidFolderRead")<{
  readonly message: string
}> {}

const invalid = () =>
  new InvalidFolderRead({
    message:
      "The returned bytes do not match the requested Folder, revision or range.",
  })

const exact = { onExcessProperty: "error" } as const
const length = 256 * 1024

export function resourceReads<E>(
  view: () => Effect.Effect<SpaceResourceView, E>,
  request: (body: Read) => Effect.Effect<Content, E>,
) {
  const prepare = (binding: Binding, path: string, options: Options) =>
    Effect.gen(function* () {
      const selection = yield* Schema.decodeUnknownEffect(
        BoundFolderReadOptionsSchema,
        exact,
      )(options)
      const read = yield* Schema.decodeUnknownEffect(
        BoundFolderReadSchema,
        exact,
      )({
        schemaVersion: "outer.bound-folder-read.v1",
        binding: binding.stamp,
        alias: binding.alias,
        path,
        ...selection,
      })
      if ((yield* view()).spaceId !== read.binding.spaceId)
        return yield* Effect.fail(
          new InvalidFolderRead({
            message: "This binding belongs to a different Space.",
          }),
        )
      return read
    })

  const fetch = (read: Read) =>
    Effect.gen(function* () {
      const content = yield* request(read)
      const bytes = boundFolderBytes(read, content)
      if (!bytes) return yield* Effect.fail(invalid())
      return { content, bytes }
    })
  const pages = (first: Read) =>
    Stream.paginate<Cursor, Uint8Array, E | InvalidFolderRead>(
      { read: first },
      (cursor) =>
        Effect.gen(function* () {
          const { content, bytes } = yield* fetch(cursor.read)
          const page = content.page
          if (
            !page ||
            (cursor.bytes !== undefined && cursor.bytes !== page.bytes)
          )
            return yield* Effect.fail(invalid())
          const position = BigInt(page.offset) + BigInt(bytes.byteLength)
          if (position === BigInt(page.bytes))
            return [bytes.length ? [bytes] : [], Option.none()] as const
          const offset =
            position > BigInt(Number.MAX_SAFE_INTEGER)
              ? position.toString()
              : Number(position)
          const next = {
            read: {
              ...cursor.read,
              revision: content.file.revision,
              range: { offset, length },
            },
            bytes: page.bytes,
          }
          return [[bytes], Option.some(next)] as const
        }),
    )

  return {
    readResource(
      binding: Binding,
      path: string,
      options: Options = {},
    ): Promise<Content> {
      return Effect.runPromise(
        prepare(binding, path, options).pipe(
          Effect.flatMap(fetch),
          Effect.map(({ content }) => content),
        ),
      )
    },
    readResourceChunks(
      binding: Binding,
      path: string,
    ): AsyncIterable<Uint8Array> {
      return prepare(binding, path, { range: { offset: 0, length } }).pipe(
        Effect.map(pages),
        Stream.unwrap,
        Stream.toAsyncIterable,
      )
    },
  }
}
