import {
  sameDeclarationRef,
  taskDeclarationRef,
} from "@outer/gate/contracts/space-declaration"
import { Effect, Option } from "effect"
import { declaredRootOf } from "#outer/spaces/default-root"
import {
  convergeDeclarations,
  SpaceRulesService,
} from "#outer/spaces/services/space-rules-service"
import { SpaceRulesStore } from "#outer/spaces/space-rules"

type DeclaredRootSwitchAuthor =
  | { readonly kind: "person"; readonly personId: string }
  | { readonly kind: "attempt"; readonly attemptId: string }

export function afterDeclaredRootEnded(input: {
  readonly rootId: string
  readonly author: DeclaredRootSwitchAuthor
}) {
  return Effect.gen(function* () {
    const root = yield* declaredRootOf(input.rootId)
    if (Option.isNone(root)) return Option.none<string>()
    const spaceId = root.value.spaceId
    if (root.value.declaration.member !== undefined) {
      yield* convergeDeclarations(spaceId)
      return Option.some(spaceId)
    }
    const view = yield* (yield* SpaceRulesStore).current(spaceId)
    const ref = taskDeclarationRef(root.value.declaration)
    if (view.file.off.some((off) => sameDeclarationRef(off, ref)))
      return Option.some(spaceId)
    const personId =
      input.author.kind === "person"
        ? input.author.personId
        : view.owner.kind === "context_identity"
          ? view.owner.contextIdentityId
          : root.value.identity.personId
    yield* (yield* SpaceRulesService).commit({
      personId,
      spaceId,
      rules: { ...view.file, off: [...view.file.off, ref] },
      author:
        input.author.kind === "person" ? { kind: "person" } : input.author,
      base: { digest: view.revision.digest },
    })
    return Option.some(spaceId)
  })
}
