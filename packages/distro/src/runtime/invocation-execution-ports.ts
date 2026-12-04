import { Context, type Layer } from "effect"
import type { AuthorizedModelEgressService } from "#outer/model-egress/service"

type AttemptExecutionPortsApi = {
  readonly authorizedModelEgressLayer?: Layer.Layer<AuthorizedModelEgressService>
}

export class AttemptExecutionPorts extends Context.Service<
  AttemptExecutionPorts,
  AttemptExecutionPortsApi
>()("@outer/distro/AttemptExecutionPorts") {}
