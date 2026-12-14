import type { OuterName } from "@outer/gate/contracts/addresses"
import {
  type PlaceProvisioning,
  type SpacePlaceView,
  SpaceExecutionSetupSchema,
  type SpaceExecutionSetup,
  type SpaceMessageActionOperationSchema,
} from "@outer/gate/contracts/space-messages"
import {
  VmSetupStatusSchema,
  type VmSetupStatus,
} from "@outer/gate/contracts/vm-setup"
import { Duration, Effect, Redacted, Schema } from "effect"
import type {
  SpaceThreadFolder,
  SpaceThreadRoot,
} from "#internal/space-thread-contract"
import {
  type OuterClientSpaceThreadService,
  type OuterClientSpaceThreadUnavailable,
  spaceThreadUnavailable,
} from "#internal/space-thread"

const GiB = 1_073_741_824
const digest = (character: string) => `sha256:${character.repeat(64)}`

const fixtureReviews = [
  {
    id: "task:fixture-review-push",
    shortId: "rp6",
    title: "Review: push the release branch",
    request:
      "Review this request before it reaches the person: git push origin release.",
    verdict: "Approved: Jack asked for the release branch to be pushed.",
    minutesAgo: 12,
  },
  {
    id: "task:fixture-review-email",
    shortId: "re7",
    title: "Review: email the venue",
    request:
      "Review this request before it reaches the person: send the venue the revised headcount.",
    verdict: "Approved: Jack asked for the headcount to go to the venue today.",
    minutesAgo: 95,
  },
]

const fixtureRoutineThreads = new Map<string, (at: Date) => SpaceThreadRoot>([
  [
    "task:fixture-morning-digest",
    (at) => {
      const ago = (minutes: number) =>
        new Date(at.getTime() - minutes * 60_000).toISOString()
      return {
        id: "task:fixture-morning-digest",
        shortId: "md1",
        title: "Morning digest",
        detail: "Sent this morning's digest",
        summary:
          "Three things need you today: the release checklist, a reply to Sam about the venue, and the renewal that lapses on Friday.",
        elapsed: "1m 12s",
        status: "finished",
        startedAt: ago(61),
        updatedAt: ago(60),
        turns: [
          {
            id: "task:fixture-morning-digest:turn-0",
            body: "Every weekday morning, read the inbox, calendar and open tasks and send Jack a short digest of what needs him today.",
            sentAt: ago(1_500),
            fromPerson: false,
          },
          {
            id: "task:fixture-morning-digest:turn-1",
            body: "weekday-morning: Monday 07:00",
            sentAt: ago(61),
            fromPerson: false,
          },
        ],
        activity: [
          {
            id: "task:fixture-morning-digest:read",
            title: "Read the inbox and calendar",
            detail: "Twelve new messages and four meetings today.",
            recordedAt: ago(60.5),
          },
          {
            id: "task:fixture-morning-digest:sent",
            title: "Sent the digest",
            detail: "Three items need Jack today.",
            recordedAt: ago(60),
          },
        ],
      }
    },
  ],
  [
    "task:fixture-inbox-watch",
    (at) => {
      const ago = (minutes: number) =>
        new Date(at.getTime() - minutes * 60_000).toISOString()
      return {
        id: "task:fixture-inbox-watch",
        shortId: "iw2",
        title: "Watch the support inbox",
        statusLine: "Reading a new support message",
        detail: "Triaging a new message",
        elapsed: "24s",
        status: "running",
        startedAt: ago(0.4),
        updatedAt: at.toISOString(),
        turns: [
          {
            id: "task:fixture-inbox-watch:turn-0",
            body: "When a message reaches the support inbox, label it, draft a reply and ask Jack before sending anything.",
            sentAt: ago(4_000),
            fromPerson: false,
          },
          {
            id: "task:fixture-inbox-watch:turn-1",
            body: "inbox-message: Refund for order 4417",
            sentAt: ago(0.4),
            fromPerson: false,
          },
        ],
      }
    },
  ],
  [
    "task:fixture-reviewer",
    (at) => ({
      id: "task:fixture-reviewer",
      shortId: "rv5",
      title: "Reviewer",
      detail: "Waiting",
      elapsed: "0s",
      status: "waiting",
      turns: [],
      tasks: fixtureReviews.map((review) => ({
        id: review.id,
        shortId: review.shortId,
        title: review.title,
        detail: "Finished",
        elapsed: "4s",
        status: "finished" as const,
        updatedAt: new Date(
          at.getTime() - review.minutesAgo * 60_000,
        ).toISOString(),
      })),
    }),
  ],
  ...fixtureReviews.map(
    (review) =>
      [
        review.id,
        (at: Date): SpaceThreadRoot => ({
          id: review.id,
          shortId: review.shortId,
          title: review.title,
          detail: "Approved",
          summary: review.verdict,
          elapsed: "4s",
          status: "finished",
          updatedAt: new Date(
            at.getTime() - review.minutesAgo * 60_000,
          ).toISOString(),
          turns: [
            {
              id: `${review.id}:turn-0`,
              body: review.request,
              sentAt: new Date(
                at.getTime() - (review.minutesAgo + 0.1) * 60_000,
              ).toISOString(),
              fromPerson: false,
            },
          ],
        }),
      ] as const,
  ),
  [
    "task:fixture-weekly-review",
    (at) => ({
      id: "task:fixture-weekly-review",
      shortId: "wr3",
      title: "Weekly review",
      detail: "Waiting for Friday afternoon",
      elapsed: "0s",
      status: "waiting",
      turns: [
        {
          id: "task:fixture-weekly-review:turn-0",
          body: "Every Friday afternoon, look back over the week's finished tasks and send Jack a short review of what moved and what is stuck.",
          sentAt: new Date(at.getTime() - 2_000 * 60_000).toISOString(),
          fromPerson: false,
        },
      ],
    }),
  ],
])

const SPACE_VM_FIXTURE_BUILD_DELAY = "5 seconds" as const

const dockerSetup = [
  "apt-get update",
  "apt-get install -y --no-install-recommends docker.io docker-buildx docker-compose-v2",
  "install -d -m 0755 /etc/docker",
  'printf \'{"storage-driver":"overlay2","log-driver":"local"}\\n\' > /etc/docker/daemon.json',
  "systemctl disable docker.service docker.socket",
].join("\n")

const dockerBoot = [
  "modprobe overlay br_netfilter",
  "dockerd --config-file /etc/docker/daemon.json >/var/log/outer-docker/dockerd.log 2>&1 &",
  "timeout 60 sh -c 'until docker info >/dev/null 2>&1; do sleep 1; done'",
].join("\n")

const SPACE_VM_FIXTURE_SECTIONS: NonNullable<
  SpaceExecutionSetup["vmSetupSections"]
> = [
  {
    phase: "setup",
    pluginId: "docker",
    pluginName: "Docker",
    sectionId: "docker",
    script: dockerSetup,
  },
  {
    phase: "boot",
    pluginId: "docker",
    pluginName: "Docker",
    sectionId: "docker",
    script: dockerBoot,
  },
]

const failedLog = [
  "+ apt-get update",
  "Hit:1 http://ports.ubuntu.com/ubuntu-ports noble InRelease",
  "Reading package lists...",
  "+ apt-get install -y --no-install-recommends docker.io docker-buildx docker-compose-v2",
  "E: Unable to locate package docker-buildx",
  "setup section docker/docker exited with code 100",
].join("\n")

const initialScripts = new Map([
  ["outer", "apt-get install -y ripgrep jq\n"],
  ["design", "npm install -g pnpm\n"],
])

const thisMac = { computerId: "computer_fixture_mac", name: "This Mac" }

type FixtureProvisioning =
  | { readonly state: "ready" }
  | {
      readonly state: "provisioning"
      readonly stage: "download" | "administrator"
      readonly startedAt: number
      readonly millis: number
    }
  | { readonly state: "needs_setup"; readonly passwordRefused: boolean }
  | { readonly state: "failed"; readonly message: string }

type FixturePlace = {
  readonly placeId: string
  readonly displayName: string
  readonly computer: { readonly computerId: string; readonly name: string }
  readonly directNetwork: boolean
  readonly vm: boolean
  attached: boolean
  network: NonNullable<SpacePlaceView["network"]>
  vmSize: SpacePlaceView["vmSize"]
  setupScript: string
  provisioning: FixtureProvisioning
}

const FIXTURE_PROVISIONING_BYTES = 612_000_000
const FIXTURE_PROVISIONING_DOWNLOAD_MILLIS = 20_000
const FIXTURE_PROVISIONING_RETRY_MILLIS = 8_000
const FIXTURE_PROVISIONING_ADMINISTRATOR_MILLIS = 3_000
const FIXTURE_PROVISIONING_TICK = Duration.seconds(1)
const FIXTURE_REFUSED_PASSWORD = "wrong"

const fixtureAdministratorCommand =
  "sudo /opt/Outer/resources/gateway/bin/outer provision firecracker install --release-server http://127.0.0.1:47100/ --gateway-root '/Users/fixture/Library/Application Support/Outer'"

const settleProvisioning = (place: FixturePlace, at: number) => {
  const provisioning = place.provisioning
  if (
    provisioning.state === "provisioning" &&
    at - provisioning.startedAt >= provisioning.millis
  )
    place.provisioning = { state: "ready" }
  return place.provisioning
}

const provisioningView = (
  place: FixturePlace,
  at: number,
): PlaceProvisioning => {
  const provisioning = settleProvisioning(place, at)
  switch (provisioning.state) {
    case "ready":
      return { state: "ready" }
    case "failed":
      return { state: "failed", message: provisioning.message }
    case "needs_setup":
      return {
        state: "needs_setup",
        stage: "administrator",
        message: `${place.displayName} needs ${thisMac.name}'s administrator password to install what it runs on.`,
        administrator: {
          computerName: thisMac.name,
          canEnterPassword: true,
          passwordRefused: provisioning.passwordRefused,
          command: fixtureAdministratorCommand,
        },
      }
    case "provisioning":
      return provisioning.stage === "administrator"
        ? {
            state: "provisioning",
            stage: "administrator",
            message: `Installing what ${place.displayName} runs on, on ${thisMac.name}`,
          }
        : {
            state: "provisioning",
            stage: "download",
            download: {
              receivedBytes: Math.round(
                (FIXTURE_PROVISIONING_BYTES *
                  Math.min(at - provisioning.startedAt, provisioning.millis)) /
                  provisioning.millis,
              ),
              expectedBytes: FIXTURE_PROVISIONING_BYTES,
            },
          }
  }
  return provisioning satisfies never
}

const initialProvisioning = (
  space: string,
  placeId: string,
  at: number,
): FixtureProvisioning =>
  space === "research" && placeId === "apple-virtualization-linux"
    ? {
        state: "provisioning",
        stage: "download",
        startedAt: at,
        millis: FIXTURE_PROVISIONING_DOWNLOAD_MILLIS,
      }
    : (space === "design" || space === "research") && placeId === "firecracker"
      ? { state: "needs_setup", passwordRefused: false }
      : space === "outer" && placeId === "apple-virtualization-linux"
        ? {
            state: "failed",
            message:
              "The Linux VM could not start: its runtime pack failed its checksum.",
          }
        : { state: "ready" }

type FixtureSpace = {
  places: Array<FixturePlace>
  defaultPlaceId: string
  defaults: SpaceExecutionSetup["defaults"]
  status: VmSetupStatus
  buildingSince: number | undefined
}

const FIXTURE_VM_PLACE_ID = "apple-virtualization-linux"

const statusFor = (input: {
  readonly space: string
  readonly placeId?: string
  readonly state: VmSetupStatus["state"]
  readonly at: Date
}): VmSetupStatus =>
  Schema.decodeUnknownSync(VmSetupStatusSchema)({
    spaceId: `space:${input.space}`,
    placeId: input.placeId ?? FIXTURE_VM_PLACE_ID,
    state: input.state,
    builtAt: input.state === "ready" ? input.at.toISOString() : null,
    expiresAt:
      input.state === "ready"
        ? new Date(input.at.getTime() + 86_400_000).toISOString()
        : null,
    assembledDigest: input.state === "none" ? null : digest("a"),
    bootDigest: input.state === "none" ? null : digest("b"),
    sections:
      input.state === "none"
        ? []
        : [
            {
              phase: "setup",
              source: { kind: "plugin", pluginId: "docker" },
              sectionId: "docker",
              digest: digest("c"),
            },
            {
              phase: "setup",
              source: { kind: "space" },
              sectionId: "space",
              digest: digest("d"),
            },
          ],
    failedSection:
      input.state === "failed"
        ? {
            phase: "setup",
            source: { kind: "plugin", pluginId: "docker" },
            sectionId: "docker",
            digest: digest("c"),
            exitCode: 100,
            timedOut: false,
          }
        : null,
    log:
      input.state === "failed"
        ? failedLog
        : input.state === "ready"
          ? "+ apt-get install -y ripgrep jq\nSetting up ripgrep (14.1.0-1) ...\nSetting up jq (1.7.1-3) ..."
          : "",
    logTruncated: false,
    egressReceipts: [],
    updatedAt: input.at.toISOString(),
  })

const initialState = (space: string): VmSetupStatus["state"] =>
  space === "outer"
    ? "ready"
    : space === "design"
      ? "failed"
      : space === "research"
        ? "building"
        : "none"

const fixtureFolders = (space: OuterName): ReadonlyArray<SpaceThreadFolder> =>
  space === "outer"
    ? [
        {
          id: "space_folder:outer-folder",
          name: "Space folder",
          handle: "folder",
          kind: "Managed folder",
          family: "materializable_file_tree",
          ownFolder: true,
        },
        {
          id: "space_folder:outer-repository",
          name: "outer",
          handle: "outer",
          kind: "Git repository",
          family: "materializable_file_tree",
        },
        {
          id: "folder:product-assets",
          name: "Q4 Launch Assets",
          handle: "q4-launch-assets",
          kind: "Managed folder",
          family: "materializable_file_tree",
        },
        {
          id: "volume:studio-renders-fixture",
          name: "Studio renders",
          handle: "renders",
          kind: "Volume",
          family: "materializable_file_tree",
          mode: "volume",
        },
      ]
    : []

export const makeSpaceVmFixture = (options?: {
  readonly now?: () => Date
  readonly buildDelay?: Duration.Input
}): Pick<
  OuterClientSpaceThreadService,
  | "readExecutionSettings"
  | "executionSettings"
  | "refreshExecutionSettings"
  | "submitPlaceAdministratorPassword"
  | "observeExecutionSettings"
  | "vmSetupStatus"
  | "folders"
  | "detachFolder"
  | "routines"
  | "routineThread"
> => {
  const now = options?.now ?? (() => new Date())
  const buildMillis = Duration.toMillis(
    Duration.fromInputUnsafe(
      options?.buildDelay ?? SPACE_VM_FIXTURE_BUILD_DELAY,
    ),
  )
  const spaces = new Map<string, FixtureSpace>()
  const detached = new Set<string>()
  const stateOf = (space: OuterName): FixtureSpace => {
    const existing = spaces.get(space)
    if (existing !== undefined) return existing
    const at = now()
    const state = initialState(space)
    const created: FixtureSpace = {
      places: [
        {
          placeId: "apple-virtualization-linux",
          displayName: "Linux VM",
          computer: thisMac,
          directNetwork: true,
          vm: true,
          attached: true,
          network: space === "research" ? "locked" : "open",
          vmSize: null,
          setupScript: initialScripts.get(space) ?? "",
          provisioning: initialProvisioning(
            space,
            "apple-virtualization-linux",
            at.getTime(),
          ),
        },
        {
          placeId: "firecracker",
          displayName: "Firecracker VM",
          computer: {
            computerId: "computer_fixture_host",
            name: "Hosted host",
          },
          directNetwork: false,
          vm: true,
          attached: space === "design" || space === "research",
          network: "open",
          vmSize: null,
          setupScript: "",
          provisioning: initialProvisioning(space, "firecracker", at.getTime()),
        },
        {
          placeId: "local-computer",
          displayName: "Local Computer",
          computer: thisMac,
          directNetwork: true,
          vm: false,
          attached: space === "outer",
          network: "open",
          vmSize: null,
          setupScript: "",
          provisioning: { state: "ready" },
        },
      ],
      defaultPlaceId:
        space === "outer" ? "local-computer" : "apple-virtualization-linux",
      defaults: undefined,
      status: statusFor({ space, state, at }),
      buildingSince: state === "building" ? at.getTime() : undefined,
    }
    spaces.set(space, created)
    return created
  }
  const settle = (space: OuterName, state: FixtureSpace) => {
    const at = now()
    if (
      state.buildingSince !== undefined &&
      at.getTime() - state.buildingSince >= buildMillis
    ) {
      state.buildingSince = undefined
      state.status = statusFor({ space, state: "ready", at })
    }
    return state.status
  }
  const build = (space: OuterName, state: FixtureSpace) =>
    Effect.sync(() => {
      const at = now()
      state.buildingSince = at.getTime()
      state.status = statusFor({ space, state: "building", at })
    })
  const setupOf = (state: FixtureSpace): SpaceExecutionSetup => {
    const at = now().getTime()
    return Schema.decodeUnknownSync(SpaceExecutionSetupSchema)({
      modelScope: "all",
      selectedChoiceId: "kernel-default",
      owner: "Fixture",
      mayChange: { agent: true },
      ...(state.defaults === undefined ? {} : { defaults: state.defaults }),
      places: state.places.map((place) => ({
        placeId: place.placeId,
        name: place.placeId,
        displayName: place.displayName,
        computer: place.computer,
        attached: place.attached,
        isDefault: place.placeId === state.defaultPlaceId,
        attachable: true,
        ...(place.vm && place.attached
          ? {
              provisioning: provisioningView(place, at),
              network: place.network,
              vmSize: place.vmSize,
              setupScript: place.setupScript,
              vm: {
                available: true,
                directNetwork: place.directNetwork,
                sizes: {
                  memoryBytes: { minimum: GiB, maximum: 24 * GiB },
                  cpuCount: { minimum: 1, maximum: 10 },
                },
                defaultSize: { memoryBytes: 4 * GiB, cpuCount: 2 },
              },
            }
          : {}),
      })),
      vmSetupSections: SPACE_VM_FIXTURE_SECTIONS,
      processors: [
        {
          processorId: "kernel",
          label: "Kernel loop",
          signIn: "signed_in",
          providerSelection: "native",
          providerIds: [],
        },
      ],
      providers: [],
      choices: [
        {
          choiceId: "kernel-default",
          processorId: "kernel",
          providerId: null,
          label: "Default model",
          available: true,
        },
      ],
      configured: true,
    })
  }
  const provisioningInProgress = (state: FixtureSpace) =>
    state.places.some(
      (place) => place.attached && place.provisioning.state === "provisioning",
    )
  const publish = (space: OuterName, setup: SpaceExecutionSetup) =>
    Effect.forEach([...(observers.get(space) ?? [])], (show) => show(setup), {
      discard: true,
    })
  const apply = (
    space: OuterName,
    state: FixtureSpace,
    operation: typeof SpaceMessageActionOperationSchema.Type,
  ): Effect.Effect<void, OuterClientSpaceThreadUnavailable> =>
    Effect.gen(function* () {
      switch (operation.kind) {
        case "attach_place":
        case "detach_place": {
          const place = state.places.find(
            (candidate) => candidate.placeId === operation.placeId,
          )
          if (place === undefined) return
          const attached = operation.kind === "attach_place"
          if (
            !attached &&
            state.places.filter((candidate) => candidate.attached).length === 1
          )
            return
          place.attached = attached
          if (!attached && state.defaultPlaceId === place.placeId)
            state.defaultPlaceId =
              state.places.find((candidate) => candidate.attached)?.placeId ??
              state.defaultPlaceId
          return
        }
        case "set_place_order": {
          const placed = operation.places.flatMap((entry) =>
            state.places.filter(
              (candidate) => candidate.placeId === entry.placeId,
            ),
          )
          state.places = [
            ...placed,
            ...state.places.filter((candidate) => !placed.includes(candidate)),
          ]
          const first = placed.find((candidate) => candidate.attached)
          if (first !== undefined) state.defaultPlaceId = first.placeId
          return
        }
        case "set_default_place":
          if (
            state.places.some(
              (candidate) =>
                candidate.attached && candidate.placeId === operation.placeId,
            )
          )
            state.defaultPlaceId = operation.placeId
          return
        case "configure_place": {
          const place = state.places.find(
            (candidate) => candidate.placeId === operation.placeId,
          )
          if (place === undefined) return
          if (operation.network !== undefined) place.network = operation.network
          if (operation.vmSize !== undefined) place.vmSize = operation.vmSize
          if (operation.setupScript !== undefined) {
            place.setupScript = operation.setupScript
            yield* build(space, state)
          }
          return
        }
        case "retry_vm_setup":
          yield* build(space, state)
          return
        case "provision_place": {
          const place = state.places.find(
            (candidate) =>
              candidate.placeId === operation.placeId && candidate.attached,
          )
          if (place === undefined) return
          if (place.provisioning.state === "failed")
            place.provisioning = {
              state: "provisioning",
              stage: "download",
              startedAt: now().getTime(),
              millis: FIXTURE_PROVISIONING_RETRY_MILLIS,
            }
          return
        }
        case "set_defaults":
          state.defaults = operation.defaults
          return
        case "clear_defaults":
          state.defaults = undefined
          return
        case "select_execution":
          return
        case "connect_api_key":
        case "authorize":
        case "authorization_reply":
          yield* Effect.fail(spaceThreadUnavailable("thread-unavailable"))
      }
    })
  const observers = new Map<
    string,
    Set<(setup: typeof SpaceExecutionSetupSchema.Type) => Effect.Effect<void>>
  >()
  const encodeSetup = Schema.encodeSync(SpaceExecutionSetupSchema)
  return {
    readExecutionSettings: ({ space }) =>
      Effect.sync(() => setupOf(stateOf(space))),
    executionSettings: ({ space, operation }) =>
      Effect.gen(function* () {
        const state = stateOf(space)
        yield* apply(space, state, operation)
        const setup = setupOf(state)
        yield* publish(space, setup)
        return setup
      }),
    submitPlaceAdministratorPassword: ({ space, placeId, password }) =>
      Effect.gen(function* () {
        const state = stateOf(space)
        const place = state.places.find(
          (candidate) => candidate.placeId === placeId && candidate.attached,
        )
        if (place?.provisioning.state !== "needs_setup")
          return yield* Effect.fail(
            spaceThreadUnavailable("thread-unavailable"),
          )
        place.provisioning =
          Redacted.value(password) === FIXTURE_REFUSED_PASSWORD
            ? { state: "needs_setup", passwordRefused: true }
            : {
                state: "provisioning",
                stage: "administrator",
                startedAt: now().getTime(),
                millis: FIXTURE_PROVISIONING_ADMINISTRATOR_MILLIS,
              }
        const setup = setupOf(state)
        yield* publish(space, setup)
        return setup
      }),
    refreshExecutionSettings: ({ space }) =>
      Effect.gen(function* () {
        const setup = setupOf(stateOf(space))
        yield* publish(space, setup)
        return setup
      }),
    observeExecutionSettings: ({ space, publish }) =>
      Effect.gen(function* () {
        yield* publish.initial(encodeSetup(setupOf(stateOf(space))))
        yield* publish.drain
        const show = (setup: typeof SpaceExecutionSetupSchema.Type) =>
          publish.live(encodeSetup(setup))
        yield* Effect.acquireRelease(
          Effect.sync(() => {
            const registered = observers.get(space) ?? new Set()
            registered.add(show)
            observers.set(space, registered)
          }),
          () =>
            Effect.sync(() => {
              observers.get(space)?.delete(show)
            }),
        )
        return yield* Effect.forever(
          Effect.gen(function* () {
            yield* Effect.sleep(FIXTURE_PROVISIONING_TICK)
            const state = stateOf(space)
            if (provisioningInProgress(state)) yield* show(setupOf(state))
          }),
        )
      }),
    folders: ({ space }) =>
      Effect.sync(() =>
        fixtureFolders(space).filter((folder) => !detached.has(folder.id)),
      ),
    routines: ({ space }) =>
      Effect.sync(() =>
        space === "outer"
          ? [
              {
                id: "task:fixture-morning-digest",
                shortId: "md1",
                title: "Morning digest",
                detail: "Every weekday at 7:00 AM",
                status: "up_to_date" as const,
                updatedAt: new Date(now().getTime() - 3_600_000).toISOString(),
                ran: true,
              },
              {
                id: "task:fixture-inbox-watch",
                shortId: "iw2",
                title: "Watch the support inbox",
                detail: "On a new support email",
                status: "running" as const,
                updatedAt: now().toISOString(),
                ran: true,
              },
              {
                id: "task:fixture-weekly-review",
                shortId: "wr3",
                title: "Weekly review",
                detail: "Every Friday at 4:00 PM",
                status: "waiting" as const,
                ran: false,
                attempted: false,
                triggers: [
                  {
                    key: "friday-afternoon",
                    label: "Every Friday at 4:00 PM",
                    nextAt: new Date(
                      now().getTime() + 2 * 86_400_000,
                    ).toISOString(),
                  },
                ],
                runner: "agent" as const,
              },
              {
                id: "task:fixture-reviewer",
                shortId: "rv5",
                title: "Reviewer",
                detail: "Waiting",
                status: "waiting" as const,
                updatedAt: new Date(
                  now().getTime() - 12 * 60_000,
                ).toISOString(),
                ran: true,
                attempted: false,
                triggers: [],
                runner: "agent" as const,
                app: "auto-approve",
              },
              {
                id: "task:fixture-nightly-backup",
                shortId: "nb4",
                title: "Check the nightly backup",
                detail: "Every day at 2:00 AM",
                status: "canceled" as const,
                updatedAt: new Date(now().getTime() - 86_400_000).toISOString(),
                ran: true,
              },
            ]
          : [],
      ),
    routineThread: ({ space, taskId }) => {
      const thread =
        space === "outer" ? fixtureRoutineThreads.get(taskId) : undefined
      return thread === undefined
        ? Effect.fail(spaceThreadUnavailable("thread-unavailable"))
        : Effect.succeed(thread(now()))
    },
    detachFolder: ({ space, folderId }) =>
      Effect.sync(() => {
        detached.add(folderId)
        return fixtureFolders(space).filter(
          (folder) => !detached.has(folder.id),
        )
      }),
    vmSetupStatus: ({ space, placeId }) =>
      Effect.sync(() =>
        placeId === FIXTURE_VM_PLACE_ID
          ? settle(space, stateOf(space))
          : statusFor({ space, placeId, state: "none", at: now() }),
      ),
  }
}
