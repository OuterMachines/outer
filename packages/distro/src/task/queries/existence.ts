import { type Effect, Context as EffectContext } from "effect"
import type { TaskRepositoryFailure } from "../persistence/repository.js"

export class TaskExistenceQueryService extends EffectContext.Service<
  TaskExistenceQueryService,
  {
    readonly exists: (
      taskId: string,
    ) => Effect.Effect<boolean, TaskRepositoryFailure>
  }
>()("@outer/distro/TaskExistenceQueryService") {}
