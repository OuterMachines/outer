import { BunFileSystem, BunPath } from "@effect/platform-bun"
import { Layer } from "effect"
import { contentObjectsLayer } from "#outer/content-objects/content-objects"
import { taskServiceLayer } from "#outer/roots/service"
import { taskTenancyOwnerRepositoryLayer } from "#outer/roots/tenancy-owner-repository"
import { taskCommandServiceLayer } from "#outer/task/commands/service"
import { outerTaskRepositoryLayer } from "#outer/task/persistence/repository"
import {
  taskExistenceQueryServiceLayer,
  taskQueryServiceLayer,
  taskStructuralQueryServiceLayer,
} from "#outer/task/queries/service"

/**
 * Database-to-runtime bridge for the Task aggregate.
 *
 * The repository is acquired exactly once, with a structural existence query
 * built over it, and the bridge exposes both to the Task runtime layer. No
 * product consumer may install this bridge itself.
 */
export const taskPersistenceRuntimeBridgeLayer =
  taskExistenceQueryServiceLayer.pipe(
    Layer.provideMerge(outerTaskRepositoryLayer),
    Layer.provideMerge(contentObjectsLayer),
    Layer.provideMerge(BunFileSystem.layer),
    Layer.provideMerge(BunPath.layer),
  )

/**
 * Dependency-open runtime half of the production Task aggregate. The Gateway
 * database module supplies the one repository and query bridge above;
 * this layer adds command authority and root Task projection without acquiring
 * another Task repository.
 */
export const taskAggregateRuntimeLayer = (() => {
  const tenancyLayer = taskTenancyOwnerRepositoryLayer
  const queryLayer = Layer.merge(
    taskQueryServiceLayer,
    taskStructuralQueryServiceLayer,
  ).pipe(Layer.provide(tenancyLayer))
  const taskDependenciesLayer = Layer.mergeAll(queryLayer)
  const taskLayer = taskServiceLayer.pipe(
    Layer.provide(taskDependenciesLayer),
    Layer.provide(queryLayer),
    Layer.provide(tenancyLayer),
  )

  return Layer.mergeAll(
    tenancyLayer,
    queryLayer,
    taskDependenciesLayer,
    taskLayer,
    taskCommandServiceLayer,
  )
})()
