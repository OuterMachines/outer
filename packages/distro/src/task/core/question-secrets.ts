import { personRef } from "@outer/gate/contracts/context-identity"
import {
  type Question,
  QuestionSecretValueSchema,
  questionSecretNames,
} from "@outer/gate/contracts/question"
import { ACCOUNT_SPACE_SLUG } from "@outer/gate/contracts/space-rules"
import { Effect, Option, Schema } from "effect"
import { openNamedSecret } from "#outer/passwords/vault-service"
import type { OuterSpacesRepositoryApi } from "#outer/spaces/repository"

type Spaces = Pick<OuterSpacesRepositoryApi, "getUserSpace">

export function accountSpaceIdOf(input: {
  readonly spaces: Spaces
  readonly personId: string
}): Effect.Effect<string | undefined> {
  return input.spaces
    .getUserSpace(personRef(input.personId), ACCOUNT_SPACE_SLUG)
    .pipe(
      Effect.map((space) => space?.id),
      Effect.orElseSucceed(() => undefined),
    )
}

export function secretAskRefusal(input: {
  readonly question: Question
  readonly accountHeld: boolean
}): string | undefined {
  const names = questionSecretNames(input.question)
  return names.length === 0 || input.accountHeld
    ? undefined
    : `secret_account_elsewhere: a secret field is answered into the person's own Passwords vault, and this computer does not hold their account. Nothing was sent or asked; ask without the secret field${names.length === 1 ? "" : "s"}, or from a Task on one of their own computers.`
}

const SecretAnswersSchema = Schema.Record(Schema.String, Schema.Unknown)

export function secretAnswerIssue(input: {
  readonly question: Question
  readonly values: unknown
  readonly personId: string
  readonly spaces: Spaces
}): Effect.Effect<string | undefined> {
  return Effect.gen(function* () {
    const values = Option.getOrElse(
      Schema.decodeUnknownOption(SecretAnswersSchema)(input.values),
      () => Schema.decodeUnknownSync(SecretAnswersSchema)({}),
    )
    const answered = input.question.fields.flatMap((field) => {
      if (field.kind !== "secret") return []
      const saved = Schema.decodeUnknownOption(QuestionSecretValueSchema)(
        values[field.id],
      )
      return Option.isSome(saved)
        ? [{ name: saved.value.savedAs, site: field.site }]
        : []
    })
    if (answered.length === 0) return undefined
    const spaceId = yield* accountSpaceIdOf(input)
    if (spaceId === undefined)
      return "secret_account_elsewhere: this computer does not hold the answering person's account, so a secret field cannot be answered here."
    for (const secret of answered) {
      const savedFor = yield* openNamedSecret({
        spaceId,
        name: secret.name,
        use: (entry) => Effect.succeed(entry.site),
      }).pipe(Effect.option)
      if (Option.isNone(savedFor))
        return `secret_not_saved: no token named ${secret.name} is saved in the person's Passwords vault. Save it first, then answer with its name.`
      if (savedFor.value !== secret.site)
        return `secret_not_saved: the token named ${secret.name} is saved for ${savedFor.value}, not ${secret.site}. Save it for ${secret.site}, then answer with its name.`
    }
    return undefined
  })
}
