import { GatewayJsonValueSchema } from "@outer/gate/contracts/common"
import { Schema } from "effect"
import { Id, Path, Positive, Size } from "#space-resources/common.js"

export const SpaceProgramRunInputSchema = Schema.Struct({
  file: Schema.optionalKey(
    Path.check(
      Schema.makeFilter((path) =>
        /^[a-z0-9][a-z0-9_-]{0,63}\/[^\u0000-\u001f]+\.ts$/u.test(path)
          ? undefined
          : "Use a Task-relative TypeScript file.",
      ),
    ),
  ),
  source: Schema.optionalKey(
    Schema.String.check(
      Schema.makeFilter((value) =>
        value.trim() ? undefined : "Empty program.",
      ),
    ),
  ),
  input: Schema.optionalKey(GatewayJsonValueSchema),
  yield_time_ms: Schema.optionalKey(Size),
}).check(
  Schema.makeFilter((input) =>
    (input.file === undefined) !== (input.source === undefined)
      ? undefined
      : "Supply exactly one of file and source.",
  ),
)
export type SpaceProgramRunInput = Schema.Schema.Type<
  typeof SpaceProgramRunInputSchema
>

const operationName = Schema.String.check(
  Schema.isMinLength(1),
  Schema.isMaxLength(2048),
  Schema.makeFilter((value) =>
    value.trim() === value && !value.includes("\0")
      ? undefined
      : "Expected a program operation name.",
  ),
)

export const SpaceToolSearchInputSchema = Schema.Struct({
  query: Schema.optionalKey(Id),
  namespace: Schema.optionalKey(operationName),
  paths: Schema.optionalKey(
    Schema.NonEmptyArray(operationName).check(
      Schema.isMaxLength(16),
      Schema.makeFilter((paths) =>
        new Set(paths).size === paths.length
          ? undefined
          : "Duplicate tool path.",
      ),
    ),
  ),
  limit: Schema.optionalKey(Positive.check(Schema.isLessThanOrEqualTo(200))),
  cursor: Schema.optionalKey(
    Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(4096)),
  ),
}).check(
  Schema.makeFilter(({ query, namespace, paths, limit, cursor }) => {
    if (paths !== undefined)
      return query === undefined &&
        namespace === undefined &&
        limit === undefined &&
        cursor === undefined
        ? undefined
        : "Exact tool paths cannot be combined with search or pagination."
    return undefined
  }),
)
export type SpaceToolSearchInput = Schema.Schema.Type<
  typeof SpaceToolSearchInputSchema
>
