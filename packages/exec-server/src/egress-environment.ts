import {
  placeErrorFromVisor,
  type PlaceError,
  type PlaceExecEgress,
} from "@outer/services/place"
import {
  EXEC_EGRESS_MAX_ROUTE_GRANTS,
  execEgressEnvironmentIssue as execEgressEnvironmentBoundIssue,
  execEgressEnvironmentNameAllowed as execEgressEnvironmentNameIn,
  type ExecEgressEnvironmentNames,
  type ExecEgressRequest,
  type ExecEgressWireValue,
} from "@outermachines/visor/agent/egress"
import { makeExecEgressStarter } from "@outermachines/visor/agent/egress-starter"
import type { ExecFenceMetadata } from "@outermachines/visor/agent/protocol"
import type { Effect, Scope } from "effect"

const EXEC_EGRESS_GIT_CONFIG_ENTRY_NAME = /^GIT_CONFIG_(?:KEY|VALUE)_\d{1,3}$/u

export const EXEC_EGRESS_ENVIRONMENT: ExecEgressEnvironmentNames = {
  names: [
    "https_proxy",
    "HTTPS_PROXY",
    "http_proxy",
    "HTTP_PROXY",
    "no_proxy",
    "NO_PROXY",
    "NODE_USE_ENV_PROXY",
    "GIT_TERMINAL_PROMPT",
    "GH_TOKEN",
    "GH_ENTERPRISE_TOKEN",
    "GH_HOST",
    "GIT_CONFIG_COUNT",
  ],
  patterns: [EXEC_EGRESS_GIT_CONFIG_ENTRY_NAME],
}

export const execEgressEnvironmentNameAllowed = (name: string) =>
  execEgressEnvironmentNameIn(EXEC_EGRESS_ENVIRONMENT, name)

export const execEgressEnvironmentIssue = (
  entries: ReadonlyArray<{ readonly name: string; readonly value: string }>,
) => {
  const gitConfigEntries = entries.filter((entry) =>
    EXEC_EGRESS_GIT_CONFIG_ENTRY_NAME.test(entry.name),
  ).length
  if (gitConfigEntries > 6 * EXEC_EGRESS_MAX_ROUTE_GRANTS)
    return `Exec server egress environment carries Git credential configuration for more than ${EXEC_EGRESS_MAX_ROUTE_GRANTS} repository route grants.`
  return execEgressEnvironmentBoundIssue(entries)
}

export const makePlaceEgressStarter = (input: {
  readonly egress: PlaceExecEgress
  readonly launchId: string
  readonly fence: Pick<ExecFenceMetadata, "leaseId" | "epoch">
  readonly exchange: (
    request: ExecEgressRequest,
  ) => Effect.Effect<ExecEgressWireValue, Error>
  readonly scope: Scope.Scope
  readonly concurrent?: boolean
  readonly keepsListener?: true
}) => {
  const fault = input.egress.fault
  return makeExecEgressStarter<PlaceError>({
    ...input,
    environmentNames: EXEC_EGRESS_ENVIRONMENT,
    fault:
      fault === undefined
        ? undefined
        : (error) => fault(placeErrorFromVisor(error)),
  })
}
