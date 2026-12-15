import { ManagedPolicySummarySchema } from "@outer/gate/contracts/managed-policy"
import { JoinedPlaceFactsSchema } from "@outer/gate/contracts/space-places"
import {
  EffectiveWebAccessSchema,
  WhoMayRunSchema,
  SpaceCommandRuleSchema,
  SpacePermissionChoiceSchema,
} from "@outer/gate/contracts/space-place-permission"
import { Effect, Schema, SchemaGetter, SchemaIssue } from "effect"
import type { Mutable } from "effect/Types"
import { SecretNameSchema } from "@outer/gate/contracts/account-settings"
import { outerServiceNamesProblem } from "@outer/gate/contracts/private-network"
import { SpaceExecutionDefaultsSchema } from "@outer/gate/contracts/execution-selection"
import { EffortModelRouteRefSchema } from "@outer/gate/contracts/effort"
import { ModelVoicesSchema } from "@outer/gate/contracts/model"
import { SpaceNetworkPostureSchema } from "@outer/gate/contracts/execution-egress"
import {
  ComputerCandidateSchema,
  PlaceIdSchema,
  PlaceLimitSchema,
  PlaceFolderModeSchema,
} from "@outer/gate/contracts/place"
import {
  SpaceVmPlaceSetupSchema,
  SpaceVmSetupPluginSectionSchema,
  SpaceVmSetupScriptSchema,
} from "@outer/gate/contracts/vm-setup"
import {
  SpaceToolServersOffSchema,
  SpaceVmCountSchema,
  SpaceVmPlaceSchema,
  SpaceVmDiskBytesSchema,
  PlaceGpuIdSchema,
  PlaceGpusSchema,
  SpaceVmSizeSchema,
} from "@outer/gate/contracts/place-requirements"
import { FolderInstructionsMaxBytesSchema } from "@outer/gate/contracts/folder-instructions"
import { GatewayProviderAuthStepSchema } from "@outer/gate/contracts/users-auth"
import { ContextIdentityOwnerPrincipalRefSchema } from "@outer/gate/contracts/owner-principal"
import { ComputerReadinessSchema } from "@outer/gate/contracts/computer-pairing"

export const PLACE_ADMINISTRATOR_SCHEMA_VERSION =
  "place-administrator.v1" as const

const NonEmptyString = Schema.Trim.check(Schema.isMinLength(1))

export const SpaceMessageContentSchema = Schema.Struct({
  messageId: NonEmptyString,
  body: NonEmptyString,
  tone: Schema.Literals(["neutral", "error"]),
})
export type SpaceMessageContent = typeof SpaceMessageContentSchema.Type

export const SpaceMessageProjectionSchema = Schema.Struct({
  ...SpaceMessageContentSchema.fields,
  taskId: NonEmptyString,
  evidenceId: NonEmptyString,
  recordedAt: NonEmptyString,
})
export type SpaceMessageProjection = typeof SpaceMessageProjectionSchema.Type

export const SpaceMessageActionOperationSchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("configure_place_permissions"),
    placeId: PlaceIdSchema,
    computer: Schema.optional(NonEmptyString),
    choice: SpacePermissionChoiceSchema,
    commandRules: Schema.Array(SpaceCommandRuleSchema),
  }),
  Schema.Struct({
    kind: Schema.Literal("configure_web_access"),
    placeId: PlaceIdSchema,
    computer: Schema.optional(NonEmptyString),
    enabled: Schema.Boolean,
    commandNetwork: Schema.optional(Schema.Boolean),
  }).annotate({
    description:
      "Sets the web access of one place attached to the Space, named by placeId and, where more than one computer offers it, computer.",
  }),
  Schema.Struct({
    kind: Schema.Literal("configure_who_may_run"),
    placeId: PlaceIdSchema,
    computer: Schema.optional(NonEmptyString),
    whoMayRun: WhoMayRunSchema,
  }).annotate({
    description:
      "Sets who may run work in one place attached to the Space, named by placeId and, where more than one computer offers it, computer: owner, the person it belongs to, or space, everyone in the Space. Only the place's owner may set space.",
  }),
  Schema.Struct({
    kind: Schema.Literal("configure_computer_ports"),
    computer: NonEmptyString,
    ports: Schema.Array(
      Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 65535 })),
    ),
    names: Schema.optional(
      Schema.Record(
        Schema.String,
        Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 65535 })),
      ),
    ),
  })
    .check(
      Schema.makeFilter((operation) =>
        outerServiceNamesProblem(operation.names),
      ),
    )
    .annotate({
      description:
        "Sets the localhost ports of one of the person's own computers, named by its id, that the Space's places may reach at <computer>.outer:<port>, or host.outer.internal:<port> from a place on that computer, and names for them, such as {\"db\": 5432}, reached at <name>.outer:<port> from any of the person's computers. Without names the computer keeps the names of the ports it still lists. Empty ports removes the computer. Only the computer's owner may add ports; a name that is a computer's name or a reserved name is refused.",
    }),
  Schema.Struct({
    kind: Schema.Literal("connect_api_key"),
    providerId: NonEmptyString,
    apiKey: Schema.optional(NonEmptyString),
    apiKeySecret: Schema.optional(SecretNameSchema).annotate({
      description:
        "In place of apiKey: the name the key is saved under as a token in the Passwords vault of the caller's account Space or keychain. The gateway reads the key from the vault and the caller never holds its value. An Attempt under an API grant gives only this form.",
    }),
  }).check(
    Schema.makeFilter((input) =>
      (input.apiKey === undefined) === (input.apiKeySecret === undefined)
        ? "Give apiKey or apiKeySecret, exactly one."
        : undefined,
    ),
  ),
  Schema.Struct({
    kind: Schema.Literal("authorize"),
    providerId: NonEmptyString,
  }),
  Schema.Struct({
    kind: Schema.Literal("authorization_reply"),
    providerId: NonEmptyString,
    loginId: NonEmptyString,
    value: Schema.optional(Schema.String),
  }),
  Schema.Struct({
    kind: Schema.Literal("select_execution"),
    choiceId: NonEmptyString,
  }),
  Schema.Struct({
    kind: Schema.Literal("set_defaults"),
    defaults: SpaceExecutionDefaultsSchema,
  }),
  Schema.Struct({ kind: Schema.Literal("clear_defaults") }),
  Schema.Struct({
    kind: Schema.Literal("set_agent"),
    agentId: Schema.NullOr(NonEmptyString),
  }),
  Schema.Struct({
    kind: Schema.Literal("attach_place"),
    placeId: PlaceIdSchema,
    computer: Schema.optional(NonEmptyString),
  }),
  Schema.Struct({
    kind: Schema.Literal("detach_place"),
    placeId: PlaceIdSchema,
    computer: Schema.optional(NonEmptyString),
  }),
  Schema.Struct({
    kind: Schema.Literal("set_default_place"),
    placeId: PlaceIdSchema,
    computer: Schema.optional(NonEmptyString),
  }),
  Schema.Struct({
    kind: Schema.Literal("set_place_order"),
    places: Schema.Array(
      Schema.Struct({
        placeId: PlaceIdSchema,
        computer: Schema.optional(NonEmptyString),
      }),
    ).check(Schema.isMinLength(1)),
  }).annotate({
    description:
      "Sets the order a Task with no place of its own is placed in: the first place that can take it runs it, so the first is the Space's default. Attached places left out follow in their current order.",
  }),
  Schema.Struct({
    kind: Schema.Literal("configure_place"),
    placeId: PlaceIdSchema,
    computer: Schema.optional(NonEmptyString),
    network: Schema.optional(SpaceNetworkPostureSchema),
    jobGpu: Schema.optional(
      Schema.NullOr(PlaceGpuIdSchema).annotate({
        description:
          "Allow independent commands that request a GPU to use this Place's selected device in this Space. Use a device from jobGpus. Absent keeps the setting and null switches it off. Access is off by default.",
      }),
    ),
    vmSize: Schema.optional(Schema.NullOr(SpaceVmSizeSchema)),
    vmDiskBytes: Schema.optional(
      Schema.NullOr(SpaceVmDiskBytesSchema).annotate({
        description:
          "For a Linux VM place: how large each new VM's disk is, a whole number of GiB from 64 to 256. The disk takes room on the computer only as the VM writes to it. A VM keeps the size it started with. null goes back to the default, 64 GiB.",
      }),
    ),
    vmCount: Schema.optional(
      Schema.NullOr(SpaceVmCountSchema).annotate({
        description:
          "For a place that keeps its VMs running for the Space: how many run for this Space, 1 or 2. null goes back to 1.",
      }),
    ),
    setupScript: Schema.optional(SpaceVmSetupScriptSchema),
    folders: Schema.optional(
      Schema.NullOr(PlaceFolderModeSchema).annotate({
        description:
          "How this place reaches the Space's Folders, one of the modes it declares: on_disk or copied_in. null goes back to the place's starting mode.",
      }),
    ),
    toolServersOff: Schema.optional(
      Schema.Array(NonEmptyString).annotate({
        description:
          "Every tool server of this Space's plugins to switch off in this place only, by id, replacing the list; [] switches them all back on.",
      }),
    ),
  }),
  Schema.Struct({
    kind: Schema.Literal("configure_folder_prewarm"),
    folderId: NonEmptyString,
    prewarm: Schema.NullOr(Schema.Boolean),
    placeId: Schema.optional(PlaceIdSchema),
    computer: Schema.optional(NonEmptyString),
  }).annotate({
    description:
      "Sets whether one Folder attached to the Space is prewarmed ahead of its Tasks: true or false, or null to go back to its default. When placeId (and optionally computer, defaulting to this computer) is given, sets prewarm for that attached place only; confined places default on (for attached Folders and Space Folders with .outer/prewarm.sh) and unconfined places such as local-computer default off.",
  }),
  Schema.Struct({
    kind: Schema.Literal("configure_folder_instructions"),
    maxBytes: Schema.NullOr(FolderInstructionsMaxBytesSchema),
  }).annotate({
    description:
      "Sets how many bytes of a Folder's AGENTS.md files a Task of this Space is given at a time, from 0 to 262144. null goes back to 32768, and 0 gives it none. It holds from a Task's next harness session, wherever the Task runs.",
  }),
  Schema.Struct({
    kind: Schema.Literal("configure_idle_compaction"),
    enabled: Schema.NullOr(Schema.Boolean),
  }).annotate({
    description:
      "Sets whether the Space's standing conversation is compacted by its own harness in the background, shortly before its prompt cache runs out, so a person writing in it never waits for a compaction: true, or false to leave it to its harness, or null to go back to on. No other Task of the Space reads it.",
  }),
  Schema.Struct({
    kind: Schema.Literal("retry_vm_setup"),
    placeId: PlaceIdSchema,
    computer: Schema.optional(NonEmptyString),
  }).annotate({
    description:
      "Builds the Space's setup again in a VM place: the place on the computer named, or on this computer when none is named.",
  }),
  Schema.Struct({
    kind: Schema.Literal("reset_place"),
    placeId: PlaceIdSchema,
    computer: Schema.optional(NonEmptyString),
  }).annotate({
    description:
      "For a place that keeps its VMs running for the Space: shuts down the Space's VMs, deletes their disks, makes them fresh from the place's image and runs the Space's setup in them again. What Tasks left in them is lost. Only the computer that runs the VMs resets them.",
  }),
  Schema.Struct({
    kind: Schema.Literal("release_vm_hold"),
    placeId: PlaceIdSchema,
    computer: Schema.optional(NonEmptyString),
    vm: NonEmptyString,
    taskId: NonEmptyString,
  }).annotate({
    description:
      "Lets go of one Task's hold on one VM of a place that makes VMs, as places release does for that Task: the VM by its own name, such as vm-3k9, and the Task holding it. A VM nobody holds any more is thrown away once nothing runs in it.",
  }),
  Schema.Struct({
    kind: Schema.Literal("provision_place"),
    placeId: PlaceIdSchema,
    computer: Schema.optional(NonEmptyString),
  }).annotate({
    description:
      "Starts the attached place's provisioning again on the computer that hosts it: after a failure, or once what it needed is in place.",
  }),
])

export const PlaceProvisioningSchema = Schema.Struct({
  state: Schema.Literals(["provisioning", "needs_setup", "failed", "ready"]),
  stage: Schema.optional(
    Schema.Literals(["download", "administrator", "start"]),
  ),
  download: Schema.optional(
    Schema.Struct({
      receivedBytes: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
      expectedBytes: Schema.NullOr(
        Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
      ),
    }),
  ),
  message: Schema.optional(NonEmptyString),
  administrator: Schema.optional(
    Schema.Struct({
      computerName: NonEmptyString,
      canEnterPassword: Schema.Boolean,
      passwordRefused: Schema.Boolean,
      command: NonEmptyString,
    }).annotate({
      description:
        "Present while the place waits for its computer's administrator. canEnterPassword is true only for the person whose computer it is, when that computer's account may use sudo; command is what to run as root on that computer instead.",
    }),
  ),
}).annotate({
  identifier: "PlaceProvisioning",
  description:
    "Where an attached place's provisioning on its computer stands. Tasks use it only once state is ready.",
})
export type PlaceProvisioning = typeof PlaceProvisioningSchema.Type

export const PlaceAdministratorPasswordSchema = Schema.Struct({
  placeId: PlaceIdSchema,
  computer: Schema.optional(NonEmptyString),
  password: Schema.String.check(Schema.isMinLength(1)),
}).annotate({
  identifier: "PlaceAdministratorPassword",
  description:
    "The administrator password of the computer that hosts the place, used once for its provisioning's root step and never kept.",
})

export const PlaceAdministratorPeerRequestSchema = Schema.Struct({
  schemaVersion: Schema.Literal(PLACE_ADMINISTRATOR_SCHEMA_VERSION),
  person: ContextIdentityOwnerPrincipalRefSchema,
  placeId: PlaceIdSchema,
  password: Schema.String.check(Schema.isMinLength(1)),
}).annotate({
  identifier: "PlaceAdministratorPeerRequest",
  description:
    "A person's administrator password for a place their other computer is setting up, sent once from the computer they entered it on straight to that computer and never kept or relayed.",
})

export const PlaceAdministratorPeerReplySchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("accepted") }),
  Schema.Struct({
    kind: Schema.Literal("refused"),
    message: NonEmptyString,
  }),
]).annotate({ identifier: "PlaceAdministratorPeerReply" })

export const SpaceExecutionSettingsWarningSchema = Schema.Struct({
  code: Schema.Literal("network_posture_strands_suspended_task"),
  previousPosture: SpaceNetworkPostureSchema,
  posture: SpaceNetworkPostureSchema,
  placeCount: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)),
  taskIds: Schema.Array(NonEmptyString).check(Schema.isMinLength(1)),
})
export type SpaceExecutionSettingsWarning =
  typeof SpaceExecutionSettingsWarningSchema.Type

export const SpacePlaceViewSchema = Schema.Struct({
  offeredDevices: Schema.optionalKey(Schema.Array(NonEmptyString)),
  permissions: Schema.optional(
    Schema.Struct({
      choice: SpacePermissionChoiceSchema,
      commandRules: Schema.Array(SpaceCommandRuleSchema),
      webAccess: EffectiveWebAccessSchema,
      whoMayRun: WhoMayRunSchema,
    }),
  ),
  placeId: PlaceIdSchema,
  name: NonEmptyString.annotate({
    description:
      "The name this Space's Tasks and their tools call the place by: its id when one computer has it among the Space's attached places, and its id with its computer after @ when more than one does, such as local-computer@omarchy. For a place the Space has not attached, its id with its computer after @ whenever another computer offers or has attached the same id.",
  }),
  displayName: NonEmptyString,
  image: Schema.optional(NonEmptyString),
  pluginId: Schema.optional(NonEmptyString).annotate({
    description:
      "The plugin that offers this place, when the computer knows it. A VM setup section whose runsIn is own-vms runs only in the places of its own plugin.",
  }),
  computer: ComputerCandidateSchema,
  attached: Schema.Boolean,
  isDefault: Schema.Boolean,
  cannot: Schema.optional(Schema.Array(PlaceLimitSchema)),
  attachable: Schema.Boolean,
  managedDenial: Schema.optional(NonEmptyString).annotate({
    description:
      "Why a managed policy does not allow this place here. The Space cannot attach it, and a Task cannot run in it.",
  }),
  network: Schema.optional(SpaceNetworkPostureSchema),
  directNetworkUnavailable: Schema.optional(NonEmptyString).annotate({
    description:
      "Why this place cannot take the Direct network on its computer; configure_place refuses Direct for it with this sentence.",
  }),
  jobGpus: Schema.optional(PlaceGpusSchema),
  jobGpu: Schema.optional(Schema.NullOr(PlaceGpuIdSchema)),
  vmSize: Schema.optional(Schema.NullOr(SpaceVmSizeSchema)),
  vmDiskBytes: Schema.optional(Schema.NullOr(SpaceVmDiskBytesSchema)),
  standing: Schema.optional(
    Schema.Struct({
      count: SpaceVmCountSchema,
      maximum: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)),
      vms: Schema.Array(
        Schema.Struct({
          state: Schema.Literals(["starting", "running", "stopped", "failed"]),
          tasks: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
          statement: Schema.optional(NonEmptyString),
        }),
      ),
    }).annotate({
      description:
        "Present for a place on this computer that keeps its VMs running while the Space attaches it: how many run for this Space (count, up to maximum), and each VM's state, how many Tasks run in it now, and why it is not running when it is not.",
    }),
  ),
  setupScript: Schema.optional(SpaceVmSetupScriptSchema),
  folders: Schema.optional(
    Schema.Struct({
      supports: Schema.Array(PlaceFolderModeSchema),
      setting: PlaceFolderModeSchema,
      notInEffect: Schema.optional(PlaceFolderModeSchema),
    }).annotate({
      description:
        "Present when the place declares more than one Folder mode, or when this Space keeps a mode the place no longer declares: the modes it declares, the one this Space's Tasks use, and in notInEffect the kept mode, which is ignored until the place declares it again or the Space sets another.",
    }),
  ),
  toolServersOff: Schema.optional(SpaceToolServersOffSchema),
  toolServers: Schema.optional(
    Schema.Array(
      Schema.Struct({
        serverId: NonEmptyString,
        name: NonEmptyString,
        tools: Schema.NullOr(
          Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
        ),
        off: Schema.Boolean,
        cannot: Schema.optional(NonEmptyString),
      }),
    ).annotate({
      description:
        "The tool servers of this Space's plugins that run in a place, as this attached place takes them: each server it can run with its tool count, whether this Space switched it off here, and for one it cannot run, why. A plugin's tool server that runs on the Gateway is not listed.",
    }),
  ),
  vm: Schema.optional(SpaceVmPlaceSchema),
  provisioning: Schema.optional(PlaceProvisioningSchema),
  setup: Schema.optional(SpaceVmPlaceSetupSchema),
  computerReadiness: Schema.optional(ComputerReadinessSchema).annotate({
    description:
      "Why the computer this attached place runs on takes no work right now, when it is another computer that is starting, updating or can't be reached; absent while it answers ready.",
  }),
  unplaced: Schema.optional(NonEmptyString).annotate({
    description:
      "Why this Space's Tasks are not placed in this attached place, when they are not; absent while placement uses it.",
  }),
  joined: Schema.optional(JoinedPlaceFactsSchema),
})
export type SpacePlaceView = typeof SpacePlaceViewSchema.Type

export const SpacePendingPlaceSchema = Schema.Struct({
  pluginId: NonEmptyString,
  displayName: NonEmptyString,
  image: Schema.optional(NonEmptyString),
  computer: ComputerCandidateSchema,
  reason: Schema.optional(NonEmptyString).annotate({
    description:
      "What the plugin said when it was last asked for its places; absent while it has not answered yet.",
  }),
}).annotate({
  identifier: "SpacePendingPlace",
  description:
    "A place plugin that is on for a computer but offers no place yet, such as one still setting up or one missing a part it needs. Its place can be attached once it is offered.",
})
export type SpacePendingPlace = typeof SpacePendingPlaceSchema.Type

export const SpacePlaceOrderSchema = Schema.Struct({
  chosen: Schema.Boolean,
  places: Schema.Array(
    Schema.Struct({
      placeId: PlaceIdSchema,
      computer: Schema.optional(NonEmptyString),
      chosen: Schema.Boolean,
    }),
  ),
}).annotate({
  identifier: "SpacePlaceOrder",
  description:
    "The places a Task with no list of its own is placed in, in order: the ones a person chose for this Space, then every other place attached to it, which a start moves to when the ones ahead cannot take it. chosen on the order is true when a person chose any; chosen on an entry is true for the ones chosen and false for one that is there only because it is attached, or, for programs, because it is the product's own local program place. A detached place never appears.",
})

export const SpaceExecutionChoiceSchema = Schema.Struct({
  choiceId: NonEmptyString,
  processorId: NonEmptyString,
  providerId: Schema.NullOr(NonEmptyString),
  credentialProviderId: Schema.optional(NonEmptyString),
  label: NonEmptyString,
  available: Schema.Boolean,
  modelId: Schema.optional(NonEmptyString),
  modelRouteRef: Schema.optional(EffortModelRouteRefSchema),
  variants: Schema.optional(Schema.Array(NonEmptyString)),
  speedTiers: Schema.optional(Schema.Array(NonEmptyString)),
  liveCall: Schema.optional(Schema.Literal(true)).annotate({
    description:
      "True for a live-call harness's model: only it can be a Space's thread model, and it never answers turns or decides permissions.",
  }),
  agentId: Schema.optional(NonEmptyString),
})
export type SpaceExecutionChoice = typeof SpaceExecutionChoiceSchema.Type

export const spaceExecutionChoiceId = (
  processorId: string,
  route: {
    readonly accessProviderId: string
    readonly routeId: string
  },
) => JSON.stringify([processorId, route.accessProviderId, route.routeId])

export const SpaceExecutionModelSchema = Schema.Struct({
  modelKey: NonEmptyString,
  label: NonEmptyString,
  available: Schema.Boolean,
  credentialProviderId: Schema.optional(NonEmptyString),
  modelRouteRef: EffortModelRouteRefSchema,
  variants: Schema.Array(NonEmptyString),
  speedTiers: Schema.Array(NonEmptyString),
  liveCall: Schema.optional(Schema.Literal(true)),
  permissionOnly: Schema.optional(Schema.Literal(true)),
  voices: Schema.optional(ModelVoicesSchema),
}).annotate({ identifier: "SpaceExecutionModel" })
export type SpaceExecutionModel = typeof SpaceExecutionModelSchema.Type

export const SpaceExecutionModelScopeSchema = Schema.Literals([
  "connected",
  "all",
]).annotate({
  identifier: "SpaceExecutionModelScope",
  description:
    "Which models each harness lists. connected: the models that are available now and any model this Space names in its roles, its model selection or its agent. all: every model each harness offers here, connected or not, which a page that offers to connect a model asks for with models=all.",
})
export type SpaceExecutionModelScope =
  typeof SpaceExecutionModelScopeSchema.Type

export const SpaceExecutionProviderSchema = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  connected: Schema.Boolean,
  image: Schema.optional(NonEmptyString),
}).annotate({
  identifier: "SpaceExecutionProvider",
  description:
    "One of your model providers as the Space's settings name it: its id, its name, whether it is connected and its plugin's image. Its accounts and how to sign in are read with users.me.auth.providers.list.",
})
export type SpaceExecutionProvider = typeof SpaceExecutionProviderSchema.Type

const spaceExecutionProcessorFields = {
  processorId: NonEmptyString,
  label: NonEmptyString,
  signIn: Schema.Literals(["signed_in", "not_signed_in"]).annotate({
    description:
      "Whether this harness is signed in here: signed_in when one of the models it offers in this Space is available. It names no account.",
  }),
  providerSelection: Schema.Literals(["native", "selectable"]),
  providerIds: Schema.Array(NonEmptyString),
  unavailableRoutes: Schema.optional(
    Schema.Array(
      Schema.Struct({
        routeId: NonEmptyString,
        credentialProviderId: NonEmptyString,
        reason: Schema.Literals([
          "not_connected",
          "sign_in_expired",
          "discovery_unavailable",
        ]),
      }),
    ).annotate({
      description:
        "The harness's model routes whose discovery did not answer: not_connected when the account refused to list its models (HTTP 401 or 403), sign_in_expired when it refused them because the account's sign-in expired and could not be refreshed, so the person has to sign in to it again, discovery_unavailable when the list could not be read just now. Their models are not among the choices.",
    }),
  ),
}

const SpaceExecutionProcessorSchema = Schema.Struct({
  ...spaceExecutionProcessorFields,
  image: Schema.optional(NonEmptyString),
  models: Schema.optional(Schema.Array(SpaceExecutionModelSchema)).annotate({
    description:
      "The models this harness offers in this Space, each once by its accessProviderId/routeId key, whether its agent offers it or not: every one when modelScope is all, otherwise the available ones and those the Space names.",
  }),
})

const WireIndexSchema = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))

const SpaceExecutionModelWireSchema = Schema.Struct({
  routeId: NonEmptyString,
  accessProviderId: Schema.optional(NonEmptyString).annotate({
    description: "Present when it is not its harness's accessProviderId.",
  }),
  modelKey: Schema.optional(NonEmptyString).annotate({
    description: "Present when it is not accessProviderId/routeId.",
  }),
  label: Schema.optional(NonEmptyString).annotate({
    description: "Present when it is not the model's modelId.",
  }),
  available: Schema.optional(Schema.Boolean).annotate({
    description:
      "Whether the model is available, when it is not its harness's modelsAvailable.",
  }),
  variants: Schema.optional(WireIndexSchema).annotate({
    description:
      "The model's reasoning variants, by their place in variantLists; none when absent.",
  }),
  speedTiers: Schema.optional(Schema.Array(NonEmptyString)),
  liveCall: Schema.optional(Schema.Literal(true)),
  permissionOnly: Schema.optional(Schema.Literal(true)),
  voices: Schema.optional(ModelVoicesSchema),
  providerId: Schema.optional(Schema.NullOr(NonEmptyString)).annotate({
    description:
      "How the model's choice reaches it, when that is not the routeId before its first colon, or null when the route has no colon.",
  }),
  credentialProviderId: Schema.optional(NonEmptyString),
  modelId: Schema.optional(Schema.NullOr(NonEmptyString)).annotate({
    description:
      "The model's id at its provider when it is not the routeId after its first colon, or else after its first slash, or else the whole routeId; null when the choice names none.",
  }),
}).annotate({ identifier: "SpaceExecutionModelWire" })

const SpaceExecutionProcessorWireSchema = Schema.Struct({
  ...spaceExecutionProcessorFields,
  image: Schema.optional(WireIndexSchema).annotate({
    description: "The harness's image, by its place in images.",
  }),
  accessProviderId: Schema.optional(NonEmptyString).annotate({
    description: "The accessProviderId of its models that name none.",
  }),
  modelsAvailable: Schema.optional(Schema.Literal(true)).annotate({
    description:
      "Its models are available unless they say otherwise; without it they are unavailable unless they say otherwise.",
  }),
  routePrefixes: Schema.optional(
    Schema.Array(Schema.Tuple([Schema.String, WireIndexSchema])),
  ).annotate({
    description:
      "Runs of its models in order, each a prefix and how many models carry it: a model's routeId is its run's prefix followed by its own routeId. Without it each routeId is whole.",
  }),
  models: Schema.optional(Schema.Array(SpaceExecutionModelWireSchema)),
}).annotate({ identifier: "SpaceExecutionProcessorWire" })

const SpaceExecutionProviderWireSchema = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  connected: Schema.optional(Schema.Literal(true)),
  image: Schema.optional(WireIndexSchema).annotate({
    description: "The provider's image, by its place in images.",
  }),
}).annotate({ identifier: "SpaceExecutionProviderWire" })

const spaceExecutionSetupFields = {
  selectedChoiceId: Schema.NullOr(NonEmptyString),
  agentId: Schema.optional(NonEmptyString).annotate({
    description: "The agent this Space uses.",
  }),
  agents: Schema.optional(
    Schema.Array(
      Schema.Struct({
        agentId: NonEmptyString,
        name: NonEmptyString,
        color: Schema.optional(NonEmptyString),
        processorIds: Schema.Array(NonEmptyString),
      }),
    ),
  ).annotate({
    description:
      "The agents this Space can use: for its owner, every agent the owner made, absent when they have made none; for a member, only the agent the Space uses, or none.",
  }),
  owner: NonEmptyString.annotate({
    description: "The Space owner's name.",
  }),
  mayChange: Schema.Struct({
    agent: Schema.Boolean.annotate({
      description:
        "Whether you may change the Space's agent, its models and its defaults: only the Space's owner may. A member reads them as the owner does.",
    }),
  }),
  defaults: Schema.optional(SpaceExecutionDefaultsSchema),
  managed: Schema.optional(ManagedPolicySummarySchema).annotate({
    description:
      "The managed policy that binds this Space on this computer: who set it, what it locks and its limits. It holds no values, endpoints or tokens.",
  }),
  places: Schema.optional(Schema.Array(SpacePlaceViewSchema)),
  namedServices: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        name: NonEmptyString,
        computerId: NonEmptyString,
      }),
    ),
  ),
  pendingPlaces: Schema.optional(Schema.Array(SpacePendingPlaceSchema)),
  placeOrder: Schema.optional(
    Schema.Struct({
      agents: SpacePlaceOrderSchema,
      programs: SpacePlaceOrderSchema,
    }),
  ),
  folderInstructionsMaxBytes: Schema.optional(
    Schema.NullOr(FolderInstructionsMaxBytesSchema),
  ).annotate({
    description:
      "How many bytes of a Folder's AGENTS.md files a Task of this Space is given at a time; null when the Space sets none, so 32768 holds.",
  }),
  idleCompaction: Schema.optional(Schema.NullOr(Schema.Boolean)).annotate({
    description:
      "Whether the Space's standing conversation is compacted in the background before its prompt cache runs out; null when the Space sets none, so it is on. Other Tasks of the Space do not read it.",
  }),
  vmSetupSections: Schema.optional(
    Schema.Array(SpaceVmSetupPluginSectionSchema),
  ),
  warnings: Schema.optional(Schema.Array(SpaceExecutionSettingsWarningSchema)),
  modelScope: SpaceExecutionModelScopeSchema,
  configured: Schema.Boolean,
  authorization: Schema.optional(
    Schema.Struct({
      providerId: NonEmptyString,
      step: GatewayProviderAuthStepSchema,
    }),
  ),
}

const providersDescription =
  "Your own model providers; empty for a member of the Space, whose read names no one's sign-ins."

const SpaceExecutionSetupWireSchema = Schema.Struct({
  ...spaceExecutionSetupFields,
  images: Schema.optional(Schema.Array(NonEmptyString)).annotate({
    description:
      "Each image a harness or provider shows, once; processors and providers name theirs by place.",
  }),
  variantLists: Schema.optional(
    Schema.Array(Schema.Array(NonEmptyString)),
  ).annotate({
    description:
      "Each list of reasoning variants a model offers, once; models name theirs by place.",
  }),
  processors: Schema.Array(SpaceExecutionProcessorWireSchema),
  providers: Schema.Array(SpaceExecutionProviderWireSchema).annotate({
    description: providersDescription,
  }),
  choices: Schema.Array(
    Schema.Union([
      WireIndexSchema,
      Schema.Tuple([WireIndexSchema, WireIndexSchema]),
    ]),
  ).annotate({
    description:
      "Each model the Space can choose, once, by its place among every harness's models in order, a pair [first, count] standing for count places in a row from first: for its turns unless its place in choices is in turnlessChoices, and for its permission decisions unless it is in permissionlessChoices.",
  }),
  turnlessChoices: Schema.optional(Schema.Array(WireIndexSchema)),
  permissionlessChoices: Schema.optional(Schema.Array(WireIndexSchema)),
  choiceAgentId: Schema.optional(NonEmptyString).annotate({
    description: "The agent every choice runs through.",
  }),
}).annotate({ identifier: "SpaceExecutionSetupWire" })
type SpaceExecutionSetupWire = typeof SpaceExecutionSetupWireSchema.Type
type SpaceExecutionModelWire = typeof SpaceExecutionModelWireSchema.Type

export const SpaceExecutionSetupSchema = Schema.Struct({
  ...spaceExecutionSetupFields,
  processors: Schema.Array(SpaceExecutionProcessorSchema),
  providers: Schema.Array(SpaceExecutionProviderSchema).annotate({
    description: providersDescription,
  }),
  choices: Schema.Array(SpaceExecutionChoiceSchema),
  permissionChoices: Schema.optional(Schema.Array(SpaceExecutionChoiceSchema)),
})
export type SpaceExecutionSetup = typeof SpaceExecutionSetupSchema.Type

const routeProviderId = (routeId: string) => {
  const colon = routeId.indexOf(":")
  return colon < 0 ? null : routeId.slice(0, colon)
}

const routeModelId = (routeId: string) => {
  const colon = routeId.indexOf(":")
  if (colon >= 0) return routeId.slice(colon + 1)
  const slash = routeId.indexOf("/")
  return slash >= 0 ? routeId.slice(slash + 1) : routeId
}

const wireModelId = (model: SpaceExecutionModelWire) =>
  model.modelId === undefined ? routeModelId(model.routeId) : model.modelId

const invalidWire = (message: string) =>
  new SchemaIssue.InvalidValue({ message })

type ListedModel = {
  readonly processorId: string
  readonly model: SpaceExecutionModel
  readonly wire: SpaceExecutionModelWire
}

const expandedSetup = (wire: SpaceExecutionSetupWire) =>
  Effect.gen(function* () {
    const {
      images = [],
      variantLists = [],
      processors: wireProcessors,
      providers: wireProviders,
      choices: places,
      turnlessChoices = [],
      permissionlessChoices = [],
      choiceAgentId,
      ...rest
    } = wire
    const imageAt = (place: number | undefined) =>
      place === undefined
        ? Effect.succeed(undefined)
        : place < images.length
          ? Effect.succeed(images[place])
          : Effect.fail(invalidWire(`No image is at place ${place}.`))
    const listed: Array<ListedModel> = []
    const processors: Array<SpaceExecutionSetup["processors"][number]> = []
    for (const wireProcessor of wireProcessors) {
      const {
        image,
        accessProviderId,
        models: wireModels,
        modelsAvailable,
        routePrefixes,
        ...processorRest
      } = wireProcessor
      const processor: Mutable<SpaceExecutionSetup["processors"][number]> = {
        ...processorRest,
      }
      const shownImage = yield* imageAt(image)
      if (shownImage !== undefined) processor.image = shownImage
      if (wireModels !== undefined) {
        const prefixes = (routePrefixes ?? []).flatMap(([prefix, count]) =>
          Array.from({ length: count }, () => prefix),
        )
        if (
          routePrefixes !== undefined &&
          prefixes.length !== wireModels.length
        )
          return yield* Effect.fail(
            invalidWire(
              `The route prefixes of ${processor.processorId} cover ${prefixes.length} models, not its ${wireModels.length}.`,
            ),
          )
        const models: Array<SpaceExecutionModel> = []
        for (const [position, carried] of wireModels.entries()) {
          const model: SpaceExecutionModelWire = {
            ...carried,
            routeId: `${prefixes[position] ?? ""}${carried.routeId}`,
          }
          const access = model.accessProviderId ?? accessProviderId
          if (access === undefined)
            return yield* Effect.fail(
              invalidWire(
                `The model ${model.routeId} of ${processor.processorId} names no accessProviderId.`,
              ),
            )
          const variants =
            model.variants === undefined ? [] : variantLists[model.variants]
          if (variants === undefined)
            return yield* Effect.fail(
              invalidWire(`No variants are at place ${model.variants}.`),
            )
          const modelId = wireModelId(model)
          const label = model.label ?? modelId
          if (label === null || label === undefined)
            return yield* Effect.fail(
              invalidWire(`The model ${model.routeId} has no label.`),
            )
          const expanded: Mutable<SpaceExecutionModel> = {
            modelKey: model.modelKey ?? `${access}/${model.routeId}`,
            label,
            available: model.available ?? modelsAvailable === true,
            modelRouteRef: {
              kind: "model_route",
              accessProviderId: access,
              routeId: model.routeId,
            },
            variants,
            speedTiers: model.speedTiers ?? [],
          }
          if (model.credentialProviderId !== undefined)
            expanded.credentialProviderId = model.credentialProviderId
          if (model.liveCall === true) expanded.liveCall = true
          if (model.permissionOnly === true) expanded.permissionOnly = true
          if (model.voices !== undefined) expanded.voices = model.voices
          models.push(expanded)
          listed.push({
            processorId: processor.processorId,
            model: expanded,
            wire: model,
          })
        }
        processor.models = models
      }
      processors.push(processor)
    }
    const providers: Array<SpaceExecutionProvider> = []
    for (const wireProvider of wireProviders) {
      const provider: Mutable<SpaceExecutionProvider> = {
        id: wireProvider.id,
        name: wireProvider.name,
        connected: wireProvider.connected === true,
      }
      const shownImage = yield* imageAt(wireProvider.image)
      if (shownImage !== undefined) provider.image = shownImage
      providers.push(provider)
    }
    const choiceAt = (place: number) => {
      const named = listed[place]
      if (named === undefined)
        return Effect.fail(
          invalidWire(`No model is at place ${place} for a choice.`),
        )
      const { processorId, model, wire: wireModel } = named
      const modelId = wireModelId(wireModel)
      const choice: Mutable<SpaceExecutionChoice> = {
        choiceId: spaceExecutionChoiceId(processorId, model.modelRouteRef),
        processorId,
        providerId:
          wireModel.providerId === undefined
            ? routeProviderId(wireModel.routeId)
            : wireModel.providerId,
        label: model.label,
        available: model.available,
        modelRouteRef: model.modelRouteRef,
        variants: model.variants,
        speedTiers: model.speedTiers,
      }
      if (wireModel.credentialProviderId !== undefined)
        choice.credentialProviderId = wireModel.credentialProviderId
      if (modelId !== null) choice.modelId = modelId
      if (model.liveCall === true) choice.liveCall = true
      if (choiceAgentId !== undefined) choice.agentId = choiceAgentId
      return Effect.succeed(choice)
    }
    const turnless = new Set(turnlessChoices)
    const permissionless = new Set(permissionlessChoices)
    const choices: Array<SpaceExecutionChoice> = []
    const permissionChoices: Array<SpaceExecutionChoice> = []
    const listedPlaces = places.flatMap((place) =>
      typeof place === "number"
        ? [place]
        : Array.from({ length: place[1] }, (_, offset) => place[0] + offset),
    )
    for (const [position, place] of listedPlaces.entries()) {
      const choice = yield* choiceAt(place)
      if (!turnless.has(position)) choices.push(choice)
      if (!permissionless.has(position)) permissionChoices.push(choice)
    }
    const view: Mutable<SpaceExecutionSetup> = {
      ...rest,
      processors,
      providers,
      choices,
    }
    if (turnless.size > 0 || permissionless.size > 0)
      view.permissionChoices = permissionChoices
    return view
  })

type MergedChoice = {
  readonly choice: SpaceExecutionChoice
  readonly answersTurns: boolean
  readonly decidesPermissions: boolean
}

const mergedChoices = (
  turns: ReadonlyArray<SpaceExecutionChoice>,
  permissions: ReadonlyArray<SpaceExecutionChoice> | undefined,
): ReadonlyArray<MergedChoice> => {
  if (permissions === undefined)
    return turns.map((choice) => ({
      choice,
      answersTurns: true,
      decidesPermissions: true,
    }))
  const answering = new Set(turns.map((choice) => choice.choiceId))
  const deciding = new Map(
    permissions.map((choice, index) => [choice.choiceId, index] as const),
  )
  const permissionOnly = (from: number, to: number) =>
    permissions
      .slice(from, to)
      .filter((choice) => !answering.has(choice.choiceId))
      .map((choice) => ({
        choice,
        answersTurns: false,
        decidesPermissions: true,
      }))
  const merged: Array<MergedChoice> = []
  let next = 0
  for (const choice of turns) {
    const index = deciding.get(choice.choiceId)
    if (index !== undefined && index >= next) {
      merged.push(...permissionOnly(next, index))
      next = index + 1
    }
    merged.push({
      choice,
      answersTurns: true,
      decidesPermissions: index !== undefined,
    })
  }
  merged.push(...permissionOnly(next, permissions.length))
  return merged
}

const placeOf = <A>(
  table: Array<A>,
  places: Map<string, number>,
  key: string,
  value: A,
) => {
  const known = places.get(key)
  if (known !== undefined) return known
  table.push(value)
  places.set(key, table.length - 1)
  return table.length - 1
}

const mostCommon = (values: ReadonlyArray<string>) => {
  const counts = new Map<string, number>()
  for (const value of values) counts.set(value, (counts.get(value) ?? 0) + 1)
  let best: string | undefined
  for (const [value, count] of counts)
    if (best === undefined || count > (counts.get(best) ?? 0)) best = value
  return best
}

const routePrefixOf = (routeId: string) => {
  const colon = routeId.indexOf(":")
  return colon >= 0 && colon < routeId.length - 1
    ? routeId.slice(0, colon + 1)
    : ""
}

const routePrefixRuns = (routeIds: ReadonlyArray<string>) => {
  const runs: Array<[string, number]> = []
  for (const routeId of routeIds) {
    const prefix = routePrefixOf(routeId)
    const last = runs.at(-1)
    if (last !== undefined && last[0] === prefix) last[1] += 1
    else runs.push([prefix, 1])
  }
  const saved = routeIds.reduce(
    (total, routeId) => total + routePrefixOf(routeId).length,
    0,
  )
  return saved > JSON.stringify(runs).length ? runs : undefined
}

const PLACES_IN_A_ROW = 3

const placeRuns = (
  places: ReadonlyArray<number>,
): Array<number | readonly [number, number]> => {
  const runs: Array<[number, number]> = []
  for (const place of places) {
    const last = runs.at(-1)
    if (last !== undefined && last[0] + last[1] === place) last[1] += 1
    else runs.push([place, 1])
  }
  return runs.flatMap(
    ([start, count]): Array<number | readonly [number, number]> =>
      count >= PLACES_IN_A_ROW
        ? [[start, count]]
        : Array.from({ length: count }, (_, offset) => start + offset),
  )
}

const referencedSetup = (view: SpaceExecutionSetup) =>
  Effect.gen(function* () {
    const {
      choices,
      permissionChoices,
      processors: shownProcessors,
      providers: shownProviders,
      ...rest
    } = view
    const merged = mergedChoices(choices, permissionChoices)
    const chosen = new Map(
      merged.map(({ choice }) => [choice.choiceId, choice] as const),
    )
    const images: Array<string> = []
    const imagePlaces = new Map<string, number>()
    const imagePlace = (image: string) =>
      placeOf(images, imagePlaces, image, image)
    const variantLists: Array<ReadonlyArray<string>> = []
    const variantPlaces = new Map<string, number>()
    const modelPlaces = new Map<string, number>()
    let listedCount = 0
    const processors: Array<SpaceExecutionSetupWire["processors"][number]> = []
    for (const shown of shownProcessors) {
      const { image, models: shownModels, ...processorRest } = shown
      const processor: Mutable<SpaceExecutionSetupWire["processors"][number]> =
        { ...processorRest }
      if (image !== undefined) processor.image = imagePlace(image)
      if (shownModels !== undefined) {
        const access = mostCommon(
          shownModels.map((model) => model.modelRouteRef.accessProviderId),
        )
        if (access !== undefined) processor.accessProviderId = access
        const available = shownModels.filter((model) => model.available).length
        const mostlyAvailable = available > shownModels.length - available + 1
        if (mostlyAvailable) processor.modelsAvailable = true
        const models: Array<Mutable<SpaceExecutionModelWire>> = []
        for (const model of shownModels) {
          const { accessProviderId, routeId } = model.modelRouteRef
          const choiceId = spaceExecutionChoiceId(
            shown.processorId,
            model.modelRouteRef,
          )
          const choice = chosen.get(choiceId)
          const wire: Mutable<SpaceExecutionModelWire> = { routeId }
          if (accessProviderId !== access)
            wire.accessProviderId = accessProviderId
          if (model.modelKey !== `${accessProviderId}/${routeId}`)
            wire.modelKey = model.modelKey
          if (model.available !== mostlyAvailable)
            wire.available = model.available
          if (model.variants.length > 0)
            wire.variants = placeOf(
              variantLists,
              variantPlaces,
              JSON.stringify(model.variants),
              model.variants,
            )
          if (model.speedTiers.length > 0) wire.speedTiers = model.speedTiers
          if (model.credentialProviderId !== undefined)
            wire.credentialProviderId = model.credentialProviderId
          if (model.liveCall === true) wire.liveCall = true
          if (model.permissionOnly === true) wire.permissionOnly = true
          if (model.voices !== undefined) wire.voices = model.voices
          if (choice !== undefined) {
            if (
              choice.processorId !== shown.processorId ||
              choice.available !== model.available ||
              choice.label !== model.label
            )
              return yield* Effect.fail(
                invalidWire(
                  `The choice ${choiceId} does not match its model's harness, availability or name.`,
                ),
              )
            if (choice.providerId !== routeProviderId(routeId))
              wire.providerId = choice.providerId
            if (choice.credentialProviderId !== undefined)
              wire.credentialProviderId = choice.credentialProviderId
            if (choice.modelId === undefined) wire.modelId = null
            else if (choice.modelId !== routeModelId(routeId))
              wire.modelId = choice.modelId
          }
          if (model.label !== wireModelId(wire)) wire.label = model.label
          models.push(wire)
          modelPlaces.set(choiceId, listedCount)
          listedCount += 1
        }
        const runs = routePrefixRuns(models.map((model) => model.routeId))
        if (runs !== undefined) {
          processor.routePrefixes = runs
          for (const model of models)
            model.routeId = model.routeId.slice(
              routePrefixOf(model.routeId).length,
            )
        }
        processor.models = models
      }
      processors.push(processor)
    }
    const providers = shownProviders.map((provider) => {
      const wire: Mutable<SpaceExecutionSetupWire["providers"][number]> = {
        id: provider.id,
        name: provider.name,
      }
      if (provider.connected) wire.connected = true
      if (provider.image !== undefined) wire.image = imagePlace(provider.image)
      return wire
    })
    const agentIds = new Set(merged.map(({ choice }) => choice.agentId))
    if (agentIds.size > 1)
      return yield* Effect.fail(
        invalidWire("The choices name more than one agent."),
      )
    const [choiceAgentId] = agentIds
    const places: Array<number> = []
    const turnlessChoices: Array<number> = []
    const permissionlessChoices: Array<number> = []
    for (const [
      position,
      { choice, answersTurns, decidesPermissions },
    ] of merged.entries()) {
      const place = modelPlaces.get(choice.choiceId)
      if (place === undefined)
        return yield* Effect.fail(
          invalidWire(
            `The choice ${choice.choiceId} names no model of its harness.`,
          ),
        )
      places.push(place)
      if (!answersTurns) turnlessChoices.push(position)
      if (!decidesPermissions) permissionlessChoices.push(position)
    }
    const wire: Mutable<SpaceExecutionSetupWire> = {
      ...rest,
      processors,
      providers,
      choices: placeRuns(places),
    }
    if (images.length > 0) wire.images = images
    if (variantLists.length > 0) wire.variantLists = variantLists
    if (turnlessChoices.length > 0) wire.turnlessChoices = turnlessChoices
    if (permissionlessChoices.length > 0)
      wire.permissionlessChoices = permissionlessChoices
    if (choiceAgentId !== undefined) wire.choiceAgentId = choiceAgentId
    return wire
  })

export const SpaceExecutionSetupResponseSchema =
  SpaceExecutionSetupWireSchema.pipe(
    Schema.decodeTo(Schema.toType(SpaceExecutionSetupSchema), {
      decode: SchemaGetter.transformEffect(expandedSetup),
      encode: SchemaGetter.transformEffect(referencedSetup),
    }),
  ).annotate({
    description:
      "A Space's execution settings as the Gateway sends them: every model is listed once under its harness, with what it shares with its route, its harness or other models left out; images and reasoning variant lists are listed once and named by place; each choice is a model's place. Decoding gives back every model's key, route, name, variants and speed tiers, choices and permissionChoices with their models' names, and each provider's image.",
  })
