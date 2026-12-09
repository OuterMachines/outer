import { Context } from "effect"
import type { TaskPlacesApi } from "#outer/execution-host/task-places"

export class TaskPlaces extends Context.Service<TaskPlaces, TaskPlacesApi>()(
  "@outer/distro/TaskPlaces",
) {}
