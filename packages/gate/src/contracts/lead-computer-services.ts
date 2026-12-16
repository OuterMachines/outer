import { Schema } from "effect"

export const LEAD_COMPUTER_SERVICES_SCHEMA = "computer-services.v1" as const

export const leadComputerServicesKey = (computerId: string) =>
  `computer/${computerId}/services`

export const PAGED_VOLUME_SERVICE = "volume-pages-v2" as const
export const VOLUME_CONTROL_SERVICE = "volume-control-v1" as const
export const GATEWAY_HANDLE_SERVICE = "gateway-handles-v1" as const
export const TOOL_JOB_SERVICE = "declared-tool-jobs-v1" as const
export const COMPUTER_SERVICE_NAMES = [
  "setup",
  "network-options",
  "device-pairing",
  "transcription",
  "place-administrator",
  "vm-rebuild",
  "storage-measure",
  PAGED_VOLUME_SERVICE,
  VOLUME_CONTROL_SERVICE,
  "folder-bundle",
  "folder-commits",
  "agent-children-v1",
  "agent-child-ask-v1",
  "agent-child-gateway-v1",
  "declared-jobs-v1",
  "declared-job-handoff-v1",
  "declared-job-result-v1",
  "task-job-cancel-v1",
  "declared-job-capacity-v1",
  TOOL_JOB_SERVICE,
  GATEWAY_HANDLE_SERVICE,
  "folder-mirrors",
  "served-port",
  "call-media",
  "password-check",
  "commands",
  "update",
  "resync",
  "resource-bindings-v1",
  "resource-files-v1",
  "resource-file-pieces-v1",
] as const

export type ComputerServiceName = (typeof COMPUTER_SERVICE_NAMES)[number]

export const LeadComputerServicesValueSchema = Schema.Struct({
  schema: Schema.Literal(LEAD_COMPUTER_SERVICES_SCHEMA),
  services: Schema.Array(Schema.String),
  at: Schema.String,
}).annotate({
  description:
    "The services a computer answers for another computer of the same person, written by that computer only, as one part of its status: setup (a plugin's setup again, or a setup password), network-options, device-pairing (a code for a phone, or a pairing read), transcription, place-administrator (a place's administrator password), vm-rebuild (a Space VM built again), storage-measure (its storage measured now), folder-bundle (a version exported by a Folder provider), folder-commits (the current commit identity and remote hosts of a folder it holds), served-port (the address of a Task’s open port), call-media (a call's media on the Task this computer holds), password-check (a password typed on another computer checked here), commands (warming a Space, setting up a place or working on a held copy), update (its Outer updated, or checked now for a newer one) resync (retrying stalled Task sync from its lead) and resource-bindings-v1 (checking current Folder grants on the lead). Each is reached through a channel the lead joins on the services offer. A name this computer does not know is kept and ignored, so an older computer reads a newer one's part. A computer whose part does not name a service runs an Outer that cannot do it yet.",
})
export type LeadComputerServicesValue = Schema.Schema.Type<
  typeof LeadComputerServicesValueSchema
>
