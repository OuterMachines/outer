import {
  PREWARM_PLUGIN_ID,
  type SpaceDeclaration,
  sameDeclarationRef,
  taskDeclarationRef,
} from "@outer/gate/contracts/space-declaration"
import { prewarmDeclarationOfRoot } from "#outer/folders/prewarm-tasks"
import {
  accountSpaceIdOf,
  type SpaceRules,
} from "@outer/gate/contracts/space-rules"
import { personRef } from "@outer/gate/contracts/context-identity"
import type { SqliteGatewayDatabaseService } from "@outer/gate-adapters/sqlite"
import { Effect, Option } from "effect"
import type { DeclaredRootRecord } from "#outer/spaces/declared-root-follow"
import type {
  PluginDeclareError,
  PluginDeclareHostApi,
} from "#outer/spaces/space-declarations"
import type { SpaceRulesApi } from "#outer/spaces/space-rules"
import { readRulesSpace } from "#outer/spaces/space-rules-read"
import { spaceStanders } from "#outer/spaces/space-standing"

function spaceShared(database: SqliteGatewayDatabaseService, spaceId: string) {
  return Effect.gen(function* () {
    const space = yield* readRulesSpace(database, spaceId)
    const standers = yield* spaceStanders(database, spaceId)
    return space.owner.kind === "collective" || standers.length > 1
  })
}

export function memberName(input: {
  readonly rulesStore: SpaceRulesApi
  readonly member: string | undefined
}) {
  return input.member === undefined
    ? Effect.succeed(undefined)
    : input.rulesStore.current(accountSpaceIdOf(personRef(input.member))).pipe(
        Effect.map((view) => view.file.person?.name),
        Effect.orElseSucceed(() => undefined),
      )
}

export function declarationForMember(input: {
  readonly declaration: SpaceDeclaration
  readonly personName: string | undefined
}): SpaceDeclaration {
  if (input.personName === undefined) return input.declaration
  return {
    ...input.declaration,
    instructions: [
      input.declaration.instructions,
      `The person you are talking with is called ${JSON.stringify(input.personName)}.`,
    ]
      .filter((part) => part !== undefined && part.length > 0)
      .join("\n\n"),
  }
}

type RootOfDeclaration = Pick<
  DeclaredRootRecord,
  "declaration" | "identity" | "title" | "executor" | "tools" | "triggers"
>

function declarationOfRoot(input: {
  readonly root: RootOfDeclaration
  readonly spaceId: string
  readonly rules: SpaceRules
  readonly shared: boolean
  readonly host: Option.Option<PluginDeclareHostApi>
}): Effect.Effect<Option.Option<SpaceDeclaration>, PluginDeclareError> {
  const ref = taskDeclarationRef(input.root.declaration)
  const switchedOff = input.rules.off.some((off) =>
    sameDeclarationRef(off, ref),
  )
  if (switchedOff) return Effect.succeed(Option.none())
  const plugin = ref.plugin
  if (plugin === PREWARM_PLUGIN_ID)
    return Effect.succeed(prewarmDeclarationOfRoot(input.root))
  if (plugin === undefined)
    return Effect.succeed(
      Option.fromUndefinedOr(
        input.rules.declarations.find(
          (declaration) => declaration.key === ref.key,
        ),
      ),
    )
  if (Option.isNone(input.host)) return Effect.succeed(Option.none())
  return input.host.value
    .declare({
      personId: input.root.identity.personId,
      pluginId: plugin,
      context: {
        spaceId: input.spaceId,
        spaceName: input.rules.name,
        shared: input.shared,
        settings: input.rules.settings,
      },
    })
    .pipe(
      Effect.map((declared) =>
        Option.flatMap(declared, (declarations) =>
          Option.fromUndefinedOr(
            declarations.find((declaration) => declaration.key === ref.key),
          ),
        ),
      ),
    )
}

export function declarationInTaskRules(input: {
  readonly root: RootOfDeclaration &
    Pick<DeclaredRootRecord, "rules" | "standing">
  readonly spaceId: string
  readonly rulesStore: SpaceRulesApi
  readonly database: SqliteGatewayDatabaseService
  readonly host: Option.Option<PluginDeclareHostApi>
}) {
  return Effect.gen(function* () {
    const spaceId = input.spaceId
    const view = yield* input.rulesStore.forTask({
      spaceId,
      pin: input.root.rules,
      standing: input.root.standing === true,
    })
    const declaration = yield* declarationOfRoot({
      root: input.root,
      spaceId,
      rules: view.rules,
      shared: yield* spaceShared(input.database, spaceId),
      host: input.host,
    })
    const personName = yield* memberName({
      rulesStore: input.rulesStore,
      member: input.root.declaration.member,
    })
    return Option.map(declaration, (found) => ({
      declaration: declarationForMember({ declaration: found, personName }),
      rules: view.rules,
    }))
  })
}
