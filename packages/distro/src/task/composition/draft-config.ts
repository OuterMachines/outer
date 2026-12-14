import {
  DraftConfigInputSchema,
  type MessageSendInput,
} from "@outer/gate/contracts/message-send"
import {
  CONFIG_DRAFT_NETWORK_ON,
  CONFIG_DRAFT_SETTING_FIELD_PREFIX,
  type ConfigDraft,
  type ConfigDraftForm,
  type ConfigDraftGroup,
  type ConfigDraftImages,
  type ConfigDraftSource,
  type ConfigDraftValue,
  type ConfigDraftValues,
  configDraftForm,
  configDraftImagePaths,
  configDraftIssue,
  configDraftOptionNamed,
  configDraftPlaceNamed,
  configDraftPlaceValue,
} from "@outer/gate/contracts/config-draft"
import { personRef } from "@outer/gate/contracts/context-identity"
import { managedPlaceDenialOf } from "@outer/gate/contracts/managed-policy"
import {
  type NetworkOptionSettingView,
  networkOptionSettingFromText,
} from "@outer/gate/contracts/network-option"
import { ownerPrincipalRefsEqual } from "@outer/gate/contracts/owner-principal"
import { placeKey } from "@outer/gate/contracts/place"
import type { QuestionConfigField } from "@outer/gate/contracts/question"
import {
  type PlaceAt,
  placeCannot,
  placeNameOf,
  productAllowsPlace,
  runsAsItsOwner,
} from "@outer/gate/contracts/space-places"
import {
  explainedDraftConfigRefusal,
  OuterTaskToolNames,
} from "@outer/gate/contracts/task-tools"
import { TaskVerbRejection } from "#outer/task/errors"
import {
  formatSchemaIssues,
  strictDecode,
  taskVerbRefusal,
} from "#outer/task/composition/schema-refusal"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { and, eq, inArray, or } from "drizzle-orm"
import { Effect, Option, Predicate, Result, Schema, type Types } from "effect"
import type { TaskPlaceAuthorityApi } from "#outer/execution-host/task-place"
import {
  type OfferedApp,
  type OfferedAppSetUp,
  offeredApps,
} from "#outer/plugins/offered-apps"
import { outerCollectiveMemberships } from "#outer/database/collective-context-schema"
import { outerUserSpaces } from "#outer/database/space-ownership-schema"
import { mediaTypeOfFileName } from "#outer/conversation/turn-attachments"
import {
  sourceAttemptOf,
  toolCallOf,
} from "#outer/task/composition/task-questions"
import type { TaskPublishedToolInvocationInput } from "#outer/runtime/services/task-callable-invocation"
import { TaskFileUnsent } from "#outer/conversation/task-message-files-copy"
import {
  sendDecodedMessage,
  type MessageSendDependencies,
  type StagedSentFile,
} from "#outer/task/composition/message-send"

const CONFIG_DRAFT_FIELD_ID = "config" as const

function draftedImages(
  deps: MessageSendDependencies,
  invocation: TaskPublishedToolInvocationInput,
  named: ReadonlyArray<{ readonly fieldId: string; readonly path: string }>,
) {
  return Effect.gen(function* () {
    const images: Record<string, ConfigDraftImages[string]> = {}
    const staged: Array<StagedSentFile> = []
    const paths: Array<string> = []
    if (Option.isNone(deps.sentFiles))
      return { images, paths, keep: Effect.void }
    for (const { fieldId, path } of named) {
      const name = path.split("/").at(-1) ?? path
      const stored = yield* deps.sentFiles.value
        .stage({
          taskId: invocation.task.taskId,
          attemptId: sourceAttemptOf(invocation),
          path,
          mediaType: mediaTypeOfFileName(name),
        })
        .pipe(
          Effect.catchIf(
            (cause) => cause instanceof TaskFileUnsent,
            () => Effect.succeed(undefined),
          ),
        )
      if (stored === undefined || "unfound" in stored) continue
      staged.push(stored)
      paths.push(path)
      images[fieldId] = {
        taskId: invocation.task.taskId,
        name,
        mediaType: stored.mediaType,
        sizeBytes: stored.sizeBytes,
        sha256: stored.sha256,
      }
    }
    return {
      images,
      paths,
      keep: Effect.forEach(staged, (file) => file.publish, { discard: true }),
    }
  })
}

type ConfigDraftCheck = {
  readonly database: MessageSendDependencies["database"]
  readonly networkOptions: MessageSendDependencies["networkOptions"]
  readonly spacePlaces?: MessageSendDependencies["spacePlaces"]
  readonly personId: string
  readonly spaceId: string
}

type DraftSpacePlace = {
  readonly placeId: string
  readonly name: string
  readonly displayName: string
  readonly computer: { readonly computerId: string; readonly name: string }
  readonly attached: boolean
  readonly attachable: boolean
}

export function draftSpacePlaces(
  authority: Pick<
    TaskPlaceAuthorityApi,
    "product" | "space" | "declarations" | "computers" | "managedPolicyOf"
  >,
  input: { readonly spaceId: string; readonly personId: string },
): Effect.Effect<ReadonlyArray<DraftSpacePlace>, Error> {
  return Effect.gen(function* () {
    const space = yield* authority.space(input.spaceId)
    const declarations = yield* authority.declarations
    const computers = yield* authority.computers
    const managedDenial = managedPlaceDenialOf(
      yield* authority.managedPolicyOf(input.spaceId),
    )
    const viewer = personRef(input.personId)
    const attached = new Map(
      (space.places?.attached ?? []).map((attachment) => [
        placeKey(attachment.placeId, attachment.computer.computerId),
        attachment,
      ]),
    )
    const offered = new Map(
      [...declarations.values()]
        .filter(
          (declaration) =>
            !declaration.unbound &&
            (declaration.joined === undefined ||
              attached.has(
                placeKey(declaration.placeId, declaration.host.computerId),
              )),
        )
        .map((declaration) => [
          placeKey(declaration.placeId, declaration.host.computerId),
          declaration,
        ]),
    )
    const attachedAt: ReadonlyArray<PlaceAt> = [...attached.values()].map(
      (attachment) => ({
        placeId: attachment.placeId,
        computerId: attachment.computer.computerId,
      }),
    )
    const keys = [...new Set([...offered.keys(), ...attached.keys()])].sort()
    const listedAt: ReadonlyArray<PlaceAt> = keys.map((key) => {
      const place = offered.get(key) ?? attached.get(key)!
      return {
        placeId: place.placeId,
        computerId:
          "host" in place ? place.host.computerId : place.computer.computerId,
      }
    })
    return keys.map((key): DraftSpacePlace => {
      const declaration = offered.get(key)
      const attachment = attached.get(key)
      const placeId = declaration?.placeId ?? attachment!.placeId
      const computerId =
        declaration?.host.computerId ?? attachment!.computer.computerId
      const isAttached =
        attachment !== undefined && declaration?.joined === undefined
      return {
        placeId,
        name: placeNameOf({
          place: { placeId, computerId },
          places: isAttached ? attachedAt : listedAt,
          computers,
        }),
        displayName: declaration?.displayName ?? placeId,
        computer: {
          computerId,
          name:
            declaration?.hostName ??
            computers.find((candidate) => candidate.computerId === computerId)
              ?.name ??
            computerId,
        },
        attached: isAttached,
        attachable:
          managedDenial?.(placeId) === undefined &&
          declaration !== undefined &&
          productAllowsPlace(authority.product, placeId) &&
          (!runsAsItsOwner(declaration) ||
            (declaration.owner !== null &&
              ownerPrincipalRefsEqual(declaration.owner, viewer) &&
              placeCannot(declaration, ["harness"]) === undefined)),
      }
    })
  }).pipe(
    Effect.mapError((cause) =>
      cause instanceof Error ? cause : new Error(String(cause)),
    ),
  )
}

function resolveSpaceTarget(
  check: ConfigDraftCheck,
  target: string,
): Effect.Effect<{ readonly id: string } | string, Error> {
  return Effect.gen(function* () {
    const { db } = yield* SqliteGatewayDatabase
    const memberships = yield* db
      .select({
        collectiveContextId: outerCollectiveMemberships.collectiveContextId,
      })
      .from(outerCollectiveMemberships)
      .where(
        and(
          eq(
            outerCollectiveMemberships.memberContextIdentityId,
            check.personId,
          ),
          eq(outerCollectiveMemberships.status, "joined"),
        ),
      )
      .all()
    const collectiveIds = memberships.map((row) => row.collectiveContextId)
    const ownershipFilter =
      collectiveIds.length > 0
        ? or(
            eq(outerUserSpaces.id, check.spaceId),
            and(
              eq(outerUserSpaces.ownerPrincipalKind, "context_identity"),
              eq(outerUserSpaces.ownerPrincipalId, check.personId),
            ),
            and(
              eq(outerUserSpaces.ownerPrincipalKind, "collective"),
              inArray(outerUserSpaces.ownerPrincipalId, collectiveIds),
            ),
          )
        : or(
            eq(outerUserSpaces.id, check.spaceId),
            and(
              eq(outerUserSpaces.ownerPrincipalKind, "context_identity"),
              eq(outerUserSpaces.ownerPrincipalId, check.personId),
            ),
          )
    const named = yield* db
      .select({ id: outerUserSpaces.id })
      .from(outerUserSpaces)
      .where(
        and(
          or(eq(outerUserSpaces.id, target), eq(outerUserSpaces.slug, target)),
          ownershipFilter,
        ),
      )
      .get()
    return named === undefined
      ? `space_not_found: no Space has the id or slug ${JSON.stringify(target)}; this Space's id is ${check.spaceId}.`
      : { id: named.id }
  }).pipe(Effect.provideService(SqliteGatewayDatabase, check.database))
}

const APP_SOURCES: ReadonlySet<ConfigDraftSource> = new Set([
  "apps",
  "installed_apps",
  "connectable_apps",
  "linkable_apps",
  "account_apps",
])

const appList = (plugins: ReadonlyArray<OfferedApp>) =>
  plugins
    .map((plugin) => `${plugin.displayName} (${plugin.pluginId})`)
    .join(", ")

function appNamed(
  plugins: ReadonlyArray<OfferedApp>,
  wanted: string,
): OfferedApp | string {
  const found = configDraftOptionNamed(
    plugins.map((plugin) => ({
      value: plugin.pluginId,
      label: plugin.displayName,
      plugin,
    })),
    wanted,
  )
  if (found !== undefined) return found.plugin
  const name = wanted.trim().toLocaleLowerCase()
  const several = plugins.filter((plugin) =>
    plugin.displayName.toLocaleLowerCase().includes(name),
  )
  return several.length > 1
    ? `app_ambiguous: ${JSON.stringify(wanted)} names more than one plugin: ${appList(several)}. Name one by its id.`
    : `app_not_found: no plugin is named ${JSON.stringify(wanted)}. The plugins: ${appList(plugins)}.`
}

function notInstalled(plugins: ReadonlyArray<OfferedApp>, draft: ConfigDraft) {
  if (draft.subject === "plugin_account")
    return `app_not_installed: ${appList(plugins)} is not installed, so it has no account to add. Draft app create for it first, with spaces, then this card once the person has added it.`
  return `app_not_installed: ${plugins.map((plugin) => `${plugin.displayName} (${plugin.pluginId})`).join(" and ")} ${plugins.length === 1 ? "is" : "are"} not installed, so this form cannot offer ${plugins.length === 1 ? "it" : "them"}. Draft action create for each, with its id as target and spaces, the Spaces to turn it on in: the person installs it and turns it on there in one form.`
}

const SET_UP_FORMS = {
  connectable_apps: {
    takes: (setUp: OfferedAppSetUp) => setUp.connects,
    refusal: (plugin: string) =>
      `app_not_connectable: ${plugin} has nothing to connect in a Space.`,
  },
  linkable_apps: {
    takes: (setUp: OfferedAppSetUp) => setUp.links,
    refusal: (plugin: string) =>
      `app_not_linkable: ${plugin} links no account by a pairing code.`,
  },
}

function notSetUpThisWay(
  plugin: OfferedApp,
  source: ConfigDraftSource | undefined,
  plugins: ReadonlyArray<OfferedApp>,
) {
  if (source !== "connectable_apps" && source !== "linkable_apps")
    return undefined
  const form = SET_UP_FORMS[source]
  if (plugin.setUpBy === undefined || form.takes(plugin.setUpBy))
    return undefined
  const others = plugins.filter(
    (candidate) =>
      candidate.installed &&
      candidate.setUpBy !== undefined &&
      form.takes(candidate.setUpBy),
  )
  return [
    form.refusal(appList([plugin])),
    plugin.setUpBy.account !== undefined
      ? `An account is all it needs: draft plugin_account create with ${plugin.pluginId} as target, and nothing after it.`
      : plugin.accountKinds.length > 0
        ? `Its accounts are added with plugin_account create.`
        : undefined,
    others.length > 0
      ? `The installed plugins this form is for: ${appList(others)}.`
      : undefined,
  ]
    .filter(Predicate.isNotUndefined)
    .join(" ")
}

function accountKindNamed(
  plugin: OfferedApp,
  wanted: ConfigDraftValue | undefined,
): OfferedApp["accountKinds"][number] | string | undefined {
  const kinds = plugin.accountKinds
  if (kinds.length === 0)
    return `app_takes_no_account: ${plugin.displayName} (${plugin.pluginId}) has no accounts to add.`
  if (wanted === undefined) return undefined
  const found =
    typeof wanted === "string"
      ? configDraftOptionNamed(
          kinds.map((kind) => ({ value: kind.id, label: kind.label, kind })),
          wanted,
        )
      : undefined
  return (
    found?.kind ??
    `account_kind_not_found: ${plugin.displayName} takes ${kinds.map((kind) => `${kind.label} (${kind.id})`).join(", ")}. Name one by its id, or leave kind out for the plugin's own.`
  )
}

function namedApps(
  check: ConfigDraftCheck,
  draft: ConfigDraft,
  form: ConfigDraftForm,
): Effect.Effect<ConfigDraft | string, Error> {
  return Effect.gen(function* () {
    const targetSource = form.target?.source
    const target =
      targetSource !== undefined && APP_SOURCES.has(targetSource)
        ? draft.target
        : undefined
    const appsField = form.fields.some(
      (field) =>
        field.id === "apps" &&
        field.source !== undefined &&
        APP_SOURCES.has(field.source),
    )
    const drafted = draft.values?.apps
    const apps =
      !appsField || drafted === undefined
        ? []
        : typeof drafted === "string"
          ? [drafted]
          : drafted
    if (target === undefined && apps.length === 0) return draft
    const offered = yield* offeredApps().pipe(
      Effect.provideService(SqliteGatewayDatabase, check.database),
    )
    if (Option.isNone(offered)) return draft
    const plugins = yield* offered.value(check.personId)
    const resolve = (wanted: string) => appNamed(plugins, wanted)
    const targetPlugin = target === undefined ? undefined : resolve(target)
    if (typeof targetPlugin === "string") return targetPlugin
    const appPlugins: Array<OfferedApp> = []
    for (const wanted of apps) {
      const plugin = resolve(wanted)
      if (typeof plugin === "string") return plugin
      appPlugins.push(plugin)
    }
    const missing = [
      ...(targetPlugin !== undefined && targetSource !== "apps"
        ? [targetPlugin]
        : []),
      ...appPlugins,
    ].filter((plugin) => !plugin.installed)
    if (missing.length > 0) return notInstalled(missing, draft)
    if (
      draft.subject === "app" &&
      (draft.action === "attach" || draft.action === "detach") &&
      appPlugins.length > 0
    ) {
      const rawSpace = draft.values?.space
      const targetSpace =
        typeof rawSpace === "string" && rawSpace.trim() !== ""
          ? yield* resolveSpaceTarget(check, rawSpace.trim())
          : { id: check.spaceId }
      if (typeof targetSpace === "string") return targetSpace
      const inSpace = yield* offered
        .value(check.personId, targetSpace.id)
        .pipe(Effect.option)
      if (Option.isSome(inSpace)) {
        const byId = new Map(
          inSpace.value.map((plugin) => [plugin.pluginId, plugin]),
        )
        if (draft.action === "attach") {
          const alreadyOn = appPlugins.filter(
            (plugin) => byId.get(plugin.pluginId)?.enabled === true,
          )
          if (alreadyOn.length > 0)
            return `app_already_attached: ${appList(alreadyOn)} ${alreadyOn.length === 1 ? "is" : "are"} already on in this Space.`
        } else {
          const alreadyOff = appPlugins.filter(
            (plugin) => byId.get(plugin.pluginId)?.enabled === false,
          )
          if (alreadyOff.length > 0)
            return `app_not_attached: ${appList(alreadyOff)} ${alreadyOff.length === 1 ? "is" : "are"} not on in this Space.`
        }
      }
    }
    const unsuited =
      targetPlugin === undefined
        ? undefined
        : notSetUpThisWay(targetPlugin, targetSource, plugins)
    if (unsuited !== undefined) return unsuited
    const named: Types.Mutable<ConfigDraft> = { ...draft }
    if (targetPlugin !== undefined) named.target = targetPlugin.pluginId
    if (targetSource === "account_apps" && targetPlugin !== undefined) {
      const kind = accountKindNamed(targetPlugin, draft.values?.kind)
      if (typeof kind === "string") return kind
      if (kind !== undefined) named.values = { ...draft.values, kind: kind.id }
    }
    if (apps.length > 0)
      named.values = {
        ...draft.values,
        apps: appPlugins.map((plugin) => plugin.pluginId),
      }
    return named
  }).pipe(
    Effect.mapError((cause) =>
      cause instanceof Error ? cause : new Error(String(cause)),
    ),
  )
}

const settingTakes = (setting: NetworkOptionSettingView) =>
  setting.type === "switch"
    ? "true or false"
    : setting.type === "number"
      ? "a number"
      : setting.type === "select"
        ? `one of ${(setting.options ?? []).map((option) => option.value).join(", ")}`
        : "text"

function namedNetworkOption(
  check: ConfigDraftCheck,
  draft: ConfigDraft,
): Effect.Effect<ConfigDraft | string, Error> {
  return Effect.gen(function* () {
    const reader = check.networkOptions ?? Option.none()
    if (draft.subject !== "network" || Option.isNone(reader)) return draft
    const personId = check.personId
    const computers = yield* reader.value.computers(personId)
    const wantedComputer = draft.values?.computer
    const computer =
      typeof wantedComputer === "string"
        ? configDraftOptionNamed(
            computers.map((candidate) => ({
              value: candidate.computerId,
              label: candidate.name,
              computer: candidate,
            })),
            wantedComputer,
          )?.computer
        : computers[0]
    const computerList = computers
      .map((candidate) => `${candidate.name} (${candidate.computerId})`)
      .join(", ")
    if (computer === undefined)
      return `computer_not_found: no computer of the person's is named ${JSON.stringify(wantedComputer)}; their computers: ${computerList}.`
    const read = yield* Effect.result(
      reader.value.view({ personId, computerId: computer.computerId }),
    )
    if (Result.isFailure(read))
      return `network_options_unavailable: ${computer.name}'s network options could not be read: ${read.failure.message}`
    const { options } = read.success
    const optionList =
      options
        .map((option) => `${option.label} (${option.optionId})`)
        .join(", ") || "none"
    const option =
      draft.target === undefined
        ? undefined
        : configDraftOptionNamed(
            options.map((candidate) => ({
              value: candidate.optionId,
              label: candidate.label,
              option: candidate,
            })),
            draft.target,
          )?.option
    if (draft.target !== undefined && option === undefined)
      return `network_option_not_found: ${computer.name} has no network option named ${JSON.stringify(draft.target)}; its options: ${optionList}.`
    const proposed = Object.entries(draft.values ?? {}).filter(([id]) =>
      id.startsWith(CONFIG_DRAFT_SETTING_FIELD_PREFIX),
    )
    if (option === undefined)
      return proposed.length === 0
        ? {
            ...draft,
            values: { ...draft.values, computer: computer.computerId },
          }
        : `config_draft_invalid: name the network option as target to propose its settings; ${computer.name}'s options: ${optionList}.`
    if (draft.values?.on === CONFIG_DRAFT_NETWORK_ON && option.locked !== null)
      return `network_option_locked: ${option.label} stays off on ${computer.name}: ${option.locked}`
    const settings: Record<string, string> = {}
    for (const [id, value] of proposed) {
      const key = id.slice(CONFIG_DRAFT_SETTING_FIELD_PREFIX.length)
      const setting = option.settings.find((candidate) => candidate.key === key)
      if (setting === undefined)
        return `network_option_setting_not_found: ${option.label} has no setting ${key}; its settings: ${option.settings.map((candidate) => `${candidate.key} (${candidate.label})`).join(", ") || "none"}.`
      const typed =
        typeof value === "string"
          ? networkOptionSettingFromText(setting, value)
          : undefined
      if (typed === undefined)
        return `network_option_setting_invalid: ${option.label}'s ${setting.label} takes ${settingTakes(setting)}.`
      settings[id] = String(typed)
    }
    const values: ConfigDraftValues = {
      ...draft.values,
      computer: computer.computerId,
      ...settings,
    }
    return { ...draft, target: option.optionId, values }
  })
}

const placeList = (places: ReadonlyArray<DraftSpacePlace>) =>
  places
    .map(
      (place) =>
        `${place.name} (${place.displayName} on ${place.computer.name})`,
    )
    .join(", ")

function matchSpacePlaces(
  places: ReadonlyArray<DraftSpacePlace>,
  wanted: string,
):
  | { readonly kind: "one"; readonly place: DraftSpacePlace }
  | {
      readonly kind: "ambiguous"
      readonly places: ReadonlyArray<DraftSpacePlace>
    }
  | { readonly kind: "none" } {
  const exact = configDraftPlaceNamed(places, wanted)
  if (exact !== undefined) return { kind: "one", place: exact }
  const lowered = wanted.trim().toLocaleLowerCase()
  const matched = places.filter(
    (place) =>
      place.placeId.toLocaleLowerCase() === lowered ||
      place.displayName.toLocaleLowerCase() === lowered,
  )
  if (matched.length === 1) return { kind: "one", place: matched[0]! }
  if (matched.length > 1) return { kind: "ambiguous", places: matched }
  return { kind: "none" }
}

function namedSpacePlace(
  check: ConfigDraftCheck,
  draft: ConfigDraft,
  targetSpaceId: string,
): Effect.Effect<ConfigDraft | string, Error> {
  return Effect.gen(function* () {
    if (
      draft.subject !== "place" ||
      (draft.action !== "attach" && draft.action !== "detach")
    )
      return draft
    const raw = draft.values?.place
    if (typeof raw !== "string") return draft
    const wanted = raw.trim()
    if (wanted === "") return draft
    if (check.spacePlaces === undefined || Option.isNone(check.spacePlaces))
      return draft
    const places = yield* check.spacePlaces.value({
      spaceId: targetSpaceId,
      personId: check.personId,
    })
    const attachable = places.filter(
      (place) => place.attachable && !place.attached,
    )
    const attached = places.filter((place) => place.attached)
    if (draft.action === "attach") {
      const matched = matchSpacePlaces(attachable, wanted)
      if (matched.kind === "one")
        return {
          ...draft,
          values: {
            ...draft.values,
            place: configDraftPlaceValue(matched.place),
          },
        }
      if (matched.kind === "ambiguous")
        return `place_ambiguous: ${JSON.stringify(wanted)} matches more than one attachable place: ${placeList(matched.places)}. Name one with its computer.`
      const already = matchSpacePlaces(attached, wanted)
      if (already.kind === "one")
        return `place_already_attached: ${already.place.displayName} on ${already.place.computer.name} (${already.place.name}) is already attached to this Space.`
      if (already.kind === "ambiguous")
        return `place_already_attached: ${placeList(already.places)} are already attached to this Space.`
      return draft
    }
    const matched = matchSpacePlaces(attached, wanted)
    if (matched.kind === "one")
      return {
        ...draft,
        values: {
          ...draft.values,
          place: configDraftPlaceValue(matched.place),
        },
      }
    if (matched.kind === "ambiguous")
      return `place_ambiguous: ${JSON.stringify(wanted)} matches more than one attached place: ${placeList(matched.places)}. Name one with its computer.`
    return `place_not_attached: no attached place on this Space matches ${JSON.stringify(wanted)}; its attached places: ${placeList(attached) || "none"}.`
  })
}

export function checkedConfigDraft<E>(
  check: ConfigDraftCheck,
  asked: ConfigDraft,
  refused: (reason: string) => E,
) {
  return Effect.gen(function* () {
    const issue = configDraftIssue(asked)
    const form = configDraftForm(asked)
    if (issue !== undefined || form === undefined)
      return yield* Effect.fail(refused(issue ?? "config_draft_invalid"))
    const app = yield* namedApps(check, asked, form)
    if (typeof app === "string") return yield* Effect.fail(refused(app))
    const networkDraft = yield* namedNetworkOption(check, app)
    if (typeof networkDraft === "string")
      return yield* Effect.fail(refused(networkDraft))
    const targetSpace =
      form.target?.source === "spaces" && networkDraft.target !== undefined
        ? yield* resolveSpaceTarget(check, networkDraft.target)
        : { id: check.spaceId }
    if (typeof targetSpace === "string")
      return yield* Effect.fail(refused(targetSpace))
    const draft = yield* namedSpacePlace(check, networkDraft, targetSpace.id)
    if (typeof draft === "string") return yield* Effect.fail(refused(draft))
    return { draft, form }
  })
}

const groupedInvocation = (
  invocation: TaskPublishedToolInvocationInput,
  index: number,
): TaskPublishedToolInvocationInput =>
  index === 0
    ? invocation
    : {
        ...invocation,
        caller: {
          ...invocation.caller,
          toolCallId: `${toolCallOf(invocation)}#${index + 1}`,
        },
      }

function sendDraft(
  deps: MessageSendDependencies,
  invocation: TaskPublishedToolInvocationInput,
  checked: { readonly draft: ConfigDraft; readonly form: ConfigDraftForm },
  channel: MessageSendInput["to"],
  group: ConfigDraftGroup | undefined,
) {
  return Effect.gen(function* () {
    const { draft, form } = checked
    const prompt = draft.note ?? form.title
    const {
      images,
      paths: drafted,
      keep,
    } = yield* draftedImages(deps, invocation, configDraftImagePaths(draft))
    const field: Types.Mutable<QuestionConfigField> = {
      kind: "config",
      id: CONFIG_DRAFT_FIELD_ID,
      label: form.title,
      draft,
    }
    if (Object.keys(images).length > 0) field.images = images
    if (group !== undefined) field.group = group
    const message: Types.Mutable<MessageSendInput> = {
      text: prompt,
      question: { prompt, title: form.title, fields: [field] },
    }
    if (channel !== undefined) message.to = channel
    const paths = [...new Set(drafted)]
    if (paths.length > 0) message.files = paths.map((path) => ({ path }))
    return yield* sendDecodedMessage(deps, invocation, message, keep)
  })
}

const CONFIG_DRAFT_INVALID = "config_draft_invalid"

const DraftSubjectOnlySchema = Schema.Struct({ subject: Schema.String })

export function draftConfig(
  deps: MessageSendDependencies,
  invocation: TaskPublishedToolInvocationInput,
) {
  return Effect.gen(function* () {
    const askedSubject = Option.getOrUndefined(
      Schema.decodeUnknownOption(DraftSubjectOnlySchema)(invocation.arguments),
    )?.subject
    const { channel, more, ...first } = yield* strictDecode(
      DraftConfigInputSchema,
    )(invocation.arguments).pipe(
      Effect.mapError((cause) => {
        const issues = formatSchemaIssues(cause.issue, {
          tool: OuterTaskToolNames.draftConfig,
          rawInput: invocation.arguments,
        })
        const hint = explainedDraftConfigRefusal(cause.message, askedSubject)
        const explanation =
          hint !== cause.message ? `${issues}. ${hint}` : issues
        return new TaskVerbRejection({
          reason: "invalid_arguments",
          message: explanation,
          explanation,
        })
      }),
    )
    const asked = [first, ...(more ?? [])]
    const check: ConfigDraftCheck = {
      database: deps.database,
      networkOptions: deps.networkOptions,
      spacePlaces: deps.spacePlaces,
      personId: invocation.task.identity.personId,
      spaceId: invocation.task.identity.spaceId,
    }
    const checked = yield* Effect.forEach(asked, (draft, index) =>
      checkedConfigDraft(check, draft, (reason) => {
        const said =
          index === 0
            ? `${reason} Nothing was sent.`
            : `more[${index - 1}]: ${reason} Nothing was sent.`
        const explanation = reason.startsWith(CONFIG_DRAFT_INVALID)
          ? explainedDraftConfigRefusal(said, draft.subject)
          : said
        return new TaskVerbRejection({
          reason: reason.startsWith(CONFIG_DRAFT_INVALID)
            ? "invalid_arguments"
            : "refused",
          message: explanation,
          explanation,
        })
      }),
    )
    const id = `${invocation.task.taskId}/${toolCallOf(invocation)}`
    const sent = yield* Effect.forEach(checked, (draft, index) =>
      sendDraft(
        deps,
        groupedInvocation(invocation, index),
        draft,
        channel,
        checked.length === 1 ? undefined : { id, index, count: checked.length },
      ),
    )
    const [head] = sent
    if (head === undefined)
      return yield* taskVerbRefusal("config_draft_invalid", "invalid_arguments")
    return sent.length === 1
      ? head
      : {
          ...head,
          ...("asked" in head.output && head.output.asked !== undefined
            ? {
                output: {
                  ...head.output,
                  asked: {
                    ...head.output.asked,
                    nextStep:
                      'Sent multiple drafts. End your turn without calling tools.tasks.update({action:"settle"}): each answer comes back to you as a turn and wakes this Task.',
                  },
                },
              }
            : {}),
          summary: `Sent ${sent.length} drafts as one card and asked each. End your turn without settling: each answer comes back to you as a turn.`,
        }
  }).pipe(Effect.scoped)
}
