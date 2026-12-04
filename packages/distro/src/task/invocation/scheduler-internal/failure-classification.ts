/**
 *  lifted the failure classifier and the retry policy into
 * `@outer/settlement` so `packages/app`, which cannot import Distro, reads the
 * same rule the scheduler writes with. Both names are re-exported here so every
 * scheduler call site keeps its existing import path.
 */
export { classifySchedulerFailure } from "@outer/settlement"

/**
 * Stays in Distro: it reads a Distro error shape (`SchedulerBudgetError`) and is
 * a boundary adapter onto the shared classifier, not part of settlement law.
 */
