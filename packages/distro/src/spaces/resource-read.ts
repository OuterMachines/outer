import type { ContextIdentityRef } from "@outer/gate/contracts/context-identity"
import type {
  BoundFolderReadSchema,
  BoundFolderContentSchema,
} from "@outer/gate/contracts/space-resources"
import { Effect } from "effect"
import * as Base64 from "effect/encoding/Base64"
import { readAuthorizedFolderFile } from "#outer/folders/committed-files"
import { resourceAccess } from "#outer/spaces/resource-access"

export function readBoundFile(
  actor: ContextIdentityRef,
  request: typeof BoundFolderReadSchema.Type,
) {
  return Effect.gen(function* () {
    const { binding, alias } = request
    const authorize = () =>
      resourceAccess.authorize({
        actor,
        binding,
        alias,
        action: "read",
        admission: { kind: "person_read" },
      })
    const { file, bytes, page } = yield* readAuthorizedFolderFile(
      { actor, binding, alias, authorize },
      request,
    )
    yield* authorize()
    const content = { file, contentBase64: Base64.encode(bytes) }
    return (
      page ? { ...content, page } : content
    ) satisfies typeof BoundFolderContentSchema.Type
  })
}
