import { type SpaceOperationContext, SpaceRetentionService } from "@outer/gate"
import { AccountFoldersSchema } from "@outer/gate/contracts/account-folders"
import { ACCOUNT_FOLDERS_PATH } from "@outer/gate/contracts/account-settings"
import { ComputerPairingService } from "@outer/gate/contracts/computer-pairing"
import {
  CONFIG_DRAFT_IMAGE_TYPES,
  CONFIG_DRAFT_NO_AGENT,
  type ConfigDraft,
  type ConfigDraftOutcome,
  type ConfigDraftValues,
  configDraftAppliedByGateway,
  configDraftForm,
  configDraftOptionNamed,
  configDraftPlaceNamed,
  SPACE_ACCENT_COLORS,
} from "@outer/gate/contracts/config-draft"
import { personRef } from "@outer/gate/contracts/context-identity"
import type { SpacePluginGrants } from "@outer/gate/contracts/plugin-folders"
import type { QuestionConfigField } from "@outer/gate/contracts/question"
import {
  SpaceFolderIdSchema,
  SpaceFolderService,
  SpaceFolderSpaceIdSchema,
} from "@outer/gate/contracts/space-folders"
import {
  SpaceCommandService,
  type SpaceCreateInput,
  type SpaceUpdateInput,
} from "@outer/gate/contracts/spaces"
import { GatewayRequestAuth } from "@outer/gate/contracts/users-auth"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import {
  Clock,
  Context,
  Deferred,
  Effect,
  Layer,
  Option,
  Predicate,
  Schema,
  type Types,
} from "effect"
import * as Base64 from "effect/encoding/Base64"
import { MessageFileStore } from "#outer/conversation/message-file-store"
import { capturedServices } from "#outer/effect/captured-services"
import { makePluginEditableCopy } from "#outer/plugins/plugin-folders"
import { installedPluginsOf, pluginSetupFor } from "#outer/plugins/plugin-setup"
import {
  applyProductPluginMutation,
  type ProductPluginMutation,
} from "#outer/plugins/product-plugin-mutation"
import {
  type ProductPluginLifecycleActor,
  ProductPluginLifecycleService,
} from "#outer/plugins/product-plugins"
import { afterGatewayStarted } from "#outer/runtime/gateway-started"
import { forgetDetachedFolderPrewarm } from "#outer/spaces/detached-folder-prewarm"
import { personMainMount } from "#outer/spaces/main-mount"
import {
  executeSpaceExecutionSettings,
  readSpaceExecutionSettings,
} from "#outer/spaces/message-actions"
import { spaceOperationContextForPerson } from "#outer/spaces/operation-context"
import { OuterSpacesRepository } from "#outer/spaces/repository"
import {
  type ConfigDraftApplied,
  ConfigDraftNotSubmitted,
  type ConfigDraftPersonForm,
  ConfigDraftSubmit,
  type ConfigDraftSubmission,
} from "#outer/task/composition/config-draft-submit"
import { checkedConfigDraft } from "#outer/task/composition/draft-config"
import { accountSettingsForPerson } from "#outer/users/account-settings"
import { accountSettingsView } from "#outer/users/account-settings-view"
import { personIsActiveAdmin } from "#outer/users/repository"
import { listActiveDistributionProviderAuthDefinitionsForUser } from "#outer/users/services/provider-auth-catalog"
import { deleteProviderAuth } from "#outer/users/services/users-auth-service"

type Applying = {
  readonly personId: string
  readonly spaceId: string
  readonly field: QuestionConfigField
  readonly draft: ConfigDraft
  readonly values: ConfigDraftValues
  readonly context: SpaceOperationContext
  readonly form?: ConfigDraftPersonForm | undefined
  readonly confirmed?: string | undefined
}

type Applied = {
  readonly summary: string
  readonly target?: string | undefined
  readonly spaceId?: string | undefined
  readonly unusedImages?: ReadonlyArray<UnusedImage>
  readonly pickedImages?: ReadonlyArray<string>
  readonly needsSetup?: ReadonlyArray<string>
  readonly deletedSpaceId?: string | undefined
}

type UnusedImage = {
  readonly fieldId: string
  readonly label: string
  readonly why: "unread" | "unshown"
}

const forThePerson = (message: string) =>
  new ConfigDraftNotSubmitted({ code: "config_for_the_person", message })

const invalid = (message: string) =>
  new ConfigDraftNotSubmitted({
    code: "config_invalid",
    message: nothingChanged(message),
  })

const failed = (message: string) =>
  new ConfigDraftNotSubmitted({ code: "config_failed", message })

const sentence = (text: string) => {
  const trimmed = text.trim()
  return /[.!?]$/u.test(trimmed) ? trimmed : `${trimmed}.`
}

const nothingChanged = (text: string) => {
  const said = sentence(text)
  return /Nothing (was )?changed\.$/u.test(said)
    ? said
    : `${said} Nothing was changed.`
}

const messageOf = (cause: unknown, fallback: string) =>
  Predicate.hasProperty(cause, "message") &&
  Predicate.isString(cause.message) &&
  cause.message.trim() !== ""
    ? cause.message
    : fallback

const unchangedFailure = (fallback: string) => (cause: unknown) =>
  failed(nothingChanged(messageOf(cause, fallback)))

const textOf = (values: ConfigDraftValues, id: string) => {
  const value = values[id]
  return typeof value === "string" ? value.trim() : ""
}

const listOf = (values: ConfigDraftValues, id: string) => {
  const value = values[id]
  return Array.isArray(value) ? value : typeof value === "string" ? [value] : []
}

const namesOf = (names: ReadonlyArray<string>) =>
  new Intl.ListFormat("en").format(names)

function personOnlyReason(draft: ConfigDraft) {
  switch (draft.subject) {
    case "device":
      return "connecting a device takes a one-time code made on the new device"
    case "phone":
      return "this card is retired"
    case "agent":
      return "an agent holds who approves for the person"
    case "plugin_account":
      return "adding an account takes a key or a sign-in the person enters"
    case "network":
      return "changing a network option follows its setup and any sign-in it needs in the app"
    case "folder":
      return draft.action === "create"
        ? "creating a folder takes the files or the folder the person picks on their device"
        : undefined
    case "app":
      return draft.action === "connect"
        ? "connecting a plugin takes what its setup page gives the person"
        : draft.action === "link"
          ? "linking an account takes the pairing code the plugin sent the person"
          : draft.action === "grant"
            ? "granting macOS permissions takes the person pressing Grant on their Mac"
            : undefined
    default:
      return undefined
  }
}

function personOnlyRefusal(draft: ConfigDraft) {
  const form = configDraftForm(draft)
  const reason =
    personOnlyReason(draft) ??
    `${(form?.title ?? `${draft.subject} ${draft.action}`).toLocaleLowerCase()} is not one you can submit for them`
  return forThePerson(
    `Only the person can submit this card: ${reason}. It waits for them in the Outer app. Nothing was changed.`,
  )
}

function personSpaces(personId: string) {
  return Effect.gen(function* () {
    const spaces = yield* OuterSpacesRepository
    const person = personRef(personId)
    const owned = yield* spaces
      .listUserSpaces(person)
      .pipe(Effect.orElseSucceed(() => []))
    const joined = yield* spaces.listJoinedSpaces(person)
    return [
      ...owned,
      ...joined.filter((space) => !owned.some((own) => own.id === space.id)),
    ]
  })
}

type PersonSpace = Effect.Success<ReturnType<typeof personSpaces>>[number]

const spaceLabel = (space: PersonSpace) => space.displayName || space.slug

function spaceNamed(
  spaces: ReadonlyArray<PersonSpace>,
  wanted: string,
): PersonSpace | undefined {
  return configDraftOptionNamed(
    spaces.map((space) => ({
      value: space.slug,
      label: spaceLabel(space),
      ids: [space.id],
      space,
    })),
    wanted,
  )?.space
}

const spaceList = (spaces: ReadonlyArray<PersonSpace>) =>
  spaces.map(spaceLabel).join(", ")

function requiredSpace(
  spaces: ReadonlyArray<PersonSpace>,
  wanted: string,
  missing: string,
) {
  if (wanted === "") return Effect.fail(invalid(missing))
  const space = spaceNamed(spaces, wanted)
  return space === undefined
    ? Effect.fail(
        invalid(
          `The person has no Space named ${JSON.stringify(wanted)}; their Spaces: ${spaceList(spaces)}.`,
        ),
      )
    : Effect.succeed(space)
}

function targetSpace(applying: Applying, orCardSpace: boolean) {
  return Effect.gen(function* () {
    const spaces = yield* personSpaces(applying.personId)
    return yield* requiredSpace(
      spaces,
      applying.draft.target ?? (orCardSpace ? applying.spaceId : ""),
      "Choose the Space first: name it as the target.",
    )
  })
}

type DraftedImage =
  | { readonly kind: "none" }
  | ({ readonly kind: "unused" } & UnusedImage)
  | { readonly kind: "image"; readonly dataUrl: string }
  | { readonly kind: "picked"; readonly dataUrl: string }

const PICKED_IMAGE = new RegExp(
  `^data:(${CONFIG_DRAFT_IMAGE_TYPES.join("|")});base64,[A-Za-z0-9+/=]+$`,
  "u",
)

function draftedImage(
  applying: Applying,
  fieldId: string,
): Effect.Effect<DraftedImage, ConfigDraftNotSubmitted> {
  return Effect.gen(function* () {
    const label =
      configDraftForm(applying.draft)?.fields.find(
        (field) => field.id === fieldId,
      )?.label ?? fieldId
    const picked = applying.form?.images[fieldId]
    if (picked !== undefined)
      return PICKED_IMAGE.test(picked)
        ? { kind: "picked", dataUrl: picked }
        : yield* Effect.fail(
            invalid(
              `The ${label.toLowerCase()} is not a PNG, JPEG, WebP or GIF image.`,
            ),
          )
    if (applying.form?.unshownImages.includes(fieldId) === true)
      return { kind: "unused", fieldId, label, why: "unshown" }
    const path = applying.values[fieldId]
    if (typeof path !== "string") return { kind: "none" }
    const unused = { kind: "unused", fieldId, label, why: "unread" } as const
    const image = applying.field.images?.[fieldId]
    if (
      image === undefined ||
      applying.field.draft.values?.[fieldId] !== path ||
      !CONFIG_DRAFT_IMAGE_TYPES.some((type) => type === image.mediaType)
    )
      return unused
    const store = yield* Effect.serviceOption(MessageFileStore)
    if (Option.isNone(store)) return unused
    const bytes = yield* store.value
      .held({ sha256: image.sha256, mediaType: image.mediaType })
      .pipe(Effect.map(Option.getOrUndefined))
    return bytes === undefined
      ? unused
      : {
          kind: "image",
          dataUrl: `data:${image.mediaType};base64,${Base64.encode(bytes)}`,
        }
  })
}

function agentIdNamed(personId: string, wanted: string) {
  return Effect.gen(function* () {
    const agents = Object.entries(
      (yield* accountSettingsForPerson(personId).pipe(
        Effect.orElseSucceed(() => null),
      ))?.agents ?? {},
    )
    const found = configDraftOptionNamed(
      agents.map(([agentId, agent]) => ({ value: agentId, label: agent.name })),
      wanted,
    )
    if (found !== undefined) return found.value
    return yield* Effect.fail(
      invalid(
        `The person has no agent named ${JSON.stringify(wanted)}; their agents: ${agents.map(([, agent]) => agent.name).join(", ") || "none"}.`,
      ),
    )
  })
}

function createSpace(applying: Applying) {
  return Effect.gen(function* () {
    const { values, context } = applying
    const name = textOf(values, "name")
    if (name === "")
      return yield* Effect.fail(invalid("Name the Space first: give name."))
    const agent = textOf(values, "agent")
    const agentId =
      agent === "" || agent === CONFIG_DRAFT_NO_AGENT
        ? undefined
        : yield* agentIdNamed(applying.personId, agent)
    const color = textOf(values, "color")
    const description = textOf(values, "description")
    const avatar = yield* draftedImage(applying, "avatar")
    const creating: Types.Mutable<SpaceCreateInput> = {
      displayName: name,
      description: description === "" ? null : description,
    }
    if (avatar.kind === "image" || avatar.kind === "picked")
      creating.spaceAvatar = avatar.dataUrl
    if (color !== "") creating.spaceColor = color
    if (agentId !== undefined) creating.agentId = agentId
    const created = yield* (yield* SpaceCommandService)
      .create(context, creating)
      .pipe(Effect.mapError(unchangedFailure("The Space was not created.")))
    if (created.space === null)
      return yield* Effect.fail(
        failed("The Space was not created. Nothing was changed."),
      )
    const current = yield* (yield* OuterSpacesRepository)
      .getUserSpaceById(context.actingPrincipal, created.space.id)
      .pipe(Effect.orElseSucceed(() => null))
    return {
      summary: `Created the Space ${created.space.displayName || name}`,
      target: current?.slug ?? created.space.slug,
      spaceId: created.space.id,
      unusedImages: avatar.kind === "unused" ? [avatar] : [],
      pickedImages: avatar.kind === "picked" ? ["avatar"] : [],
    } satisfies Applied
  })
}

function updateSpace(applying: Applying) {
  return Effect.gen(function* () {
    const { values, context } = applying
    const space = yield* targetSpace(applying, false)
    const name = textOf(values, "name") || spaceLabel(space)
    const color = textOf(values, "color")
    const avatar = yield* draftedImage(applying, "avatar")
    const patch: Types.Mutable<SpaceUpdateInput> = { displayName: name }
    const avatarSaved = avatar.kind === "image" || avatar.kind === "picked"
    if (avatarSaved) patch.spaceAvatar = avatar.dataUrl
    if (color !== "") patch.spaceColor = color
    const result = yield* (yield* SpaceCommandService)
      .update(context, space.slug, patch)
      .pipe(
        Effect.mapError(unchangedFailure("The Space could not be changed.")),
      )
    if (result.space === null)
      return yield* Effect.fail(
        failed("That Space could not be found. Nothing was changed."),
      )
    return {
      summary: avatarSaved
        ? `Updated the Space ${name} and its avatar`
        : `Updated the Space ${name}`,
      target: space.slug,
      spaceId: space.id,
      unusedImages: avatar.kind === "unused" ? [avatar] : [],
      pickedImages: avatar.kind === "picked" ? ["avatar"] : [],
    } satisfies Applied
  })
}

function deleteSpace(applying: Applying) {
  return Effect.gen(function* () {
    const { personId, context } = applying
    const space = yield* targetSpace(applying, false)
    const name = spaceLabel(space)
    if (applying.form !== undefined && applying.confirmed?.trim() !== name)
      return yield* Effect.fail(invalid(`Type ${name} to delete it.`))
    const { db } = yield* SqliteGatewayDatabase
    const main = yield* personMainMount(db, personId).pipe(
      Effect.mapError(unchangedFailure("Main could not be checked.")),
    )
    if (main?.spaceId === space.id)
      return yield* Effect.fail(
        failed("Main can't be deleted. Nothing was changed."),
      )
    const retention = yield* SpaceRetentionService
    const folders = yield* SpaceFolderService
    const actor = personRef(personId)
    const detached: Array<string> = []
    const afterDetaching = (cause: unknown, fallback: string) =>
      failed(
        detached.length === 0
          ? nothingChanged(messageOf(cause, fallback))
          : `${sentence(messageOf(cause, fallback))} The folders attached to it from elsewhere were detached from it first: ${namesOf(detached)}.`,
      )
    const spaceId = yield* Schema.decodeUnknownEffect(SpaceFolderSpaceIdSchema)(
      space.id,
    ).pipe(Effect.mapError(unchangedFailure("That Space could not be found.")))
    const attached = yield* folders
      .list(actor, { spaceId })
      .pipe(
        Effect.mapError(
          unchangedFailure("The Space's folders could not be read."),
        ),
      )
    for (const folder of attached.folders) {
      if (folder.spaceId === spaceId) continue
      yield* folders
        .detach(actor, { folderId: folder.folderId, spaceId })
        .pipe(
          Effect.mapError((cause) =>
            afterDetaching(
              cause,
              `${folder.displayName} could not be detached from ${name}, so the Space was not deleted.`,
            ),
          ),
        )
      detached.push(folder.displayName)
      yield* forgetDetachedFolderPrewarm({
        actor,
        spaceId,
        folderId: folder.folderId,
      }).pipe(Effect.ignore)
    }
    const notDeleted = (cause: unknown) =>
      afterDetaching(cause, "The Space could not be deleted.")
    const status = yield* retention
      .status(context, space.slug)
      .pipe(Effect.mapError(notDeleted))
    const preview = yield* retention
      .previewDeletion(context, space.slug, {
        expectedDeclarationHash: status.declarationHash,
      })
      .pipe(Effect.mapError(notDeleted))
    const job = yield* retention
      .deleteSpace(context, space.slug, {
        previewToken: preview.previewToken,
        confirmation: space.slug,
      })
      .pipe(Effect.mapError(notDeleted))
    if (job.status === "failed_terminal")
      return yield* Effect.fail(
        afterDetaching(
          {
            message:
              job.blockers.map((blocker) => blocker.message).join(" ") ||
              "The Space could not be deleted.",
          },
          "The Space could not be deleted.",
        ),
      )
    if (job.status !== "completed")
      return yield* Effect.fail(
        failed(
          `Outer started deleting the Space ${name} but has not finished; it keeps trying.`,
        ),
      )
    return {
      summary: `Deleted the Space ${name}`,
      target: space.slug,
      deletedSpaceId: space.id,
    } satisfies Applied
  })
}

function applySpace(applying: Applying) {
  if (applying.draft.action === "create") return createSpace(applying)
  if (applying.draft.action === "delete") return deleteSpace(applying)
  return updateSpace(applying)
}

function applySpaceAgents(applying: Applying) {
  return Effect.gen(function* () {
    const { context, values } = applying
    const space = yield* targetSpace(applying, true)
    const label = spaceLabel(space)
    const setup = yield* readSpaceExecutionSettings(context, space.slug).pipe(
      Effect.mapError(unchangedFailure("The Space's agent could not be read.")),
    )
    if (!setup.mayChange.agent)
      return yield* Effect.fail(
        failed(
          `Only ${setup.owner}, who owns ${label}, sets its agent. Nothing was changed.`,
        ),
      )
    const wanted = textOf(values, "agent")
    if (wanted === "")
      return yield* Effect.fail(invalid("Choose an agent first: give agent."))
    const agents = setup.agents ?? []
    const agent = configDraftOptionNamed(
      agents.map((candidate) => ({
        value: candidate.agentId,
        label: candidate.name,
        agent: candidate,
      })),
      wanted,
    )?.agent
    if (agent === undefined)
      return yield* Effect.fail(
        invalid(
          `The person has no agent named ${JSON.stringify(wanted)}; their agents: ${agents.map((candidate) => candidate.name).join(", ") || "none"}.`,
        ),
      )
    yield* executeSpaceExecutionSettings(
      context,
      space.slug,
      { kind: "set_agent", agentId: agent.agentId },
      { underAttemptGrant: false },
    ).pipe(
      Effect.mapError(
        unchangedFailure("The Space's agent could not be saved."),
      ),
    )
    return {
      summary: `${label} now uses ${agent.name}`,
      target: space.slug,
      spaceId: space.id,
    } satisfies Applied
  })
}

function applyPlace(applying: Applying) {
  return Effect.gen(function* () {
    const { context, values } = applying
    const space = yield* targetSpace(applying, true)
    const label = spaceLabel(space)
    const read = readSpaceExecutionSettings(context, space.slug)
    const setup = yield* read.pipe(
      Effect.mapError(
        unchangedFailure("The Space's places could not be read."),
      ),
    )
    const wanted = textOf(values, "place")
    const places = setup.places ?? []
    const eligible =
      applying.draft.action === "detach"
        ? places.filter((candidate) => candidate.attached)
        : places.filter(
            (candidate) => candidate.attachable && !candidate.attached,
          )
    const place =
      configDraftPlaceNamed(eligible, wanted) ??
      configDraftPlaceNamed(places, wanted)
    if (place === undefined)
      return yield* Effect.fail(
        invalid(
          wanted === ""
            ? "Choose a place first: give place."
            : `${label} offers no place named ${JSON.stringify(wanted)}; its places: ${places.map((candidate) => `${candidate.name} (${candidate.displayName} on ${candidate.computer.name})`).join(", ") || "none"}.`,
        ),
      )
    const reference = {
      placeId: place.placeId,
      computer: place.computer.computerId,
    }
    const name = `${place.displayName} on ${place.computer.name}`
    type Setup = typeof setup
    const listed = (now: Setup) =>
      now.places?.find(
        (candidate) =>
          candidate.placeId === place.placeId &&
          candidate.computer.computerId === place.computer.computerId,
      )
    const refusal = (now: Setup, changes: string, otherwise: string) =>
      now.mayChange.agent
        ? otherwise
        : `Only ${now.owner}, who owns ${label}, ${changes}.`
    const change = (settled: {
      readonly kind: "attach_place" | "detach_place" | "set_default_place"
      readonly landed: (now: ReturnType<typeof listed>) => boolean
      readonly unconfirmed: string
      readonly refused: (now: Setup) => string
    }) =>
      executeSpaceExecutionSettings(
        context,
        space.slug,
        { kind: settled.kind, ...reference },
        { underAttemptGrant: false },
      ).pipe(
        Effect.andThen(read),
        Effect.catch(() =>
          read.pipe(
            Effect.mapError(() => failed(settled.unconfirmed)),
            Effect.flatMap((now) =>
              settled.landed(listed(now))
                ? Effect.succeed(now)
                : Effect.fail(failed(settled.refused(now))),
            ),
          ),
        ),
      )
    if (applying.draft.action === "detach") {
      if (place.attached)
        yield* change({
          kind: "detach_place",
          landed: (now) => now?.attached !== true,
          unconfirmed: `Outer did not answer, so it is not known whether ${name} was removed from ${label}. Look in the Space's settings.`,
          refused: (now) =>
            nothingChanged(
              refusal(
                now,
                "removes its places",
                `${name} was not removed from ${label}`,
              ),
            ),
        })
      return {
        summary: `Removed ${name} from ${label}`,
        target: space.slug,
        spaceId: space.id,
      } satisfies Applied
    }
    if (!place.attached && !place.attachable)
      return yield* Effect.fail(
        failed(`${name} can't be added to ${label}. Nothing was changed.`),
      )
    const added = place.attached
      ? setup
      : yield* change({
          kind: "attach_place",
          landed: (now) => now?.attached === true,
          unconfirmed: `Outer did not answer, so it is not known whether ${name} was added to ${label}. Look in the Space's settings.`,
          refused: (now) =>
            nothingChanged(
              refusal(
                now,
                "adds its places",
                `${name} was not added to ${label}`,
              ),
            ),
        })
    const makeDefault = textOf(values, "default") === "yes" && !place.isDefault
    const after = makeDefault
      ? yield* change({
          kind: "set_default_place",
          landed: (now) => now?.isDefault === true,
          unconfirmed: `${name} was added to ${label}, but Outer did not answer, so it is not known whether it became the default. Look in the Space's settings.`,
          refused: () =>
            `${name} was added to ${label}, but it could not be made the default.`,
        })
      : added
    const now = listed(after)
    const states = [now?.setup?.state, now?.provisioning?.state].filter(
      (state) => state !== undefined,
    )
    const readiness = states.includes("failed")
      ? "; its setup failed, so the Space's Tasks run elsewhere until it is fixed"
      : states.some((state) => state !== "ready")
        ? "; it is still setting up, so the Space's Tasks run elsewhere until it is ready"
        : ""
    return {
      summary: `Added ${name} to ${label}${makeDefault ? " as its default" : ""}${readiness}`,
      target: space.slug,
      spaceId: space.id,
    } satisfies Applied
  })
}

function accountFolders(personId: string) {
  return Effect.gen(function* () {
    const view = yield* accountSettingsView({ personId })
    return yield* Schema.decodeUnknownEffect(
      Schema.fromJsonString(AccountFoldersSchema),
    )(
      view.files.find((file) => file.path === ACCOUNT_FOLDERS_PATH)?.content ??
        '{"folders":[]}',
    )
  })
}

function applyFolder(applying: Applying) {
  return Effect.gen(function* () {
    const { personId, values, draft } = applying
    const actor = personRef(personId)
    const folders = yield* SpaceFolderService
    const inventory = yield* accountFolders(personId).pipe(
      Effect.mapError(
        unchangedFailure("The person's folders could not be read."),
      ),
    )
    const lines = inventory.folders.flatMap((line) =>
      line.folderId === undefined
        ? []
        : [{ value: line.folderId, label: line.displayName, line }],
    )
    const wanted = draft.target ?? ""
    const named = configDraftOptionNamed(lines, wanted)
    if (named === undefined)
      return yield* Effect.fail(
        invalid(
          wanted === ""
            ? "Choose the folder first: name it as the target."
            : `The person has no folder named ${JSON.stringify(wanted)}; their folders: ${lines.map((line) => line.label).join(", ") || "none"}.`,
        ),
      )
    const folderId = yield* Schema.decodeUnknownEffect(SpaceFolderIdSchema)(
      named.value,
    ).pipe(Effect.mapError(unchangedFailure("That folder could not be found.")))
    const folder = yield* folders
      .get(actor, folderId)
      .pipe(
        Effect.mapError(unchangedFailure("That folder could not be found.")),
      )
    if (folder.status !== "active")
      return yield* Effect.fail(
        failed("That folder could not be found. Nothing was changed."),
      )
    const folderName = named.label
    if (draft.action === "delete") {
      yield* folders
        .revoke(actor, {
          folderId,
          expectedGeneration: folder.generation,
          reason: "Removed from the account's folders.",
        })
        .pipe(
          Effect.mapError(unchangedFailure("The folder could not be removed.")),
        )
      return {
        summary: `Removed the folder ${folderName}`,
        target: folderId,
      } satisfies Applied
    }
    const space = yield* requiredSpace(
      yield* personSpaces(personId),
      textOf(values, "space"),
      "Choose the Space first: give space.",
    )
    const spaceId = yield* Schema.decodeUnknownEffect(SpaceFolderSpaceIdSchema)(
      space.id,
    ).pipe(Effect.mapError(unchangedFailure("That Space could not be found.")))
    const attaching = draft.action === "attach"
    yield* (
      attaching
        ? folders.attach(actor, { folderId, spaceId })
        : folders.detach(actor, { folderId, spaceId })
    ).pipe(
      Effect.mapError(unchangedFailure("The attachments could not be saved.")),
    )
    if (!attaching)
      yield* forgetDetachedFolderPrewarm({ actor, spaceId, folderId }).pipe(
        Effect.ignore,
      )
    return {
      summary: `${attaching ? "Attached" : "Detached"} ${folderName} ${attaching ? "to" : "from"} ${spaceLabel(space)}`,
      target: folderId,
    } satisfies Applied
  })
}

function applyProvider(applying: Applying) {
  return Effect.gen(function* () {
    const providers =
      yield* listActiveDistributionProviderAuthDefinitionsForUser({
        personId: applying.personId,
      }).pipe(
        Effect.mapError(unchangedFailure("The providers could not be read.")),
      )
    const wanted = applying.draft.target ?? ""
    const provider = configDraftOptionNamed(
      providers.map((candidate) => ({
        value: candidate.id,
        label: candidate.name ?? candidate.id,
      })),
      wanted,
    )
    if (provider === undefined)
      return yield* Effect.fail(
        invalid(
          wanted === ""
            ? "Choose the provider first: name it as the target."
            : `No provider is named ${JSON.stringify(wanted)}; the providers: ${providers.map((candidate) => candidate.name ?? candidate.id).join(", ") || "none"}.`,
        ),
      )
    yield* deleteProviderAuth(provider.value).pipe(
      Effect.mapError(
        unchangedFailure("The provider could not be disconnected."),
      ),
    )
    return {
      summary: `Disconnected ${provider.label}`,
      target: provider.value,
    } satisfies Applied
  })
}

function applyComputer(applying: Applying) {
  return Effect.gen(function* () {
    const pairing = yield* ComputerPairingService
    const overview = yield* pairing
      .overview({ requestOrigin: null })
      .pipe(
        Effect.mapError(
          unchangedFailure("The person's computers could not be read."),
        ),
      )
    const computers = overview.computers
      .filter((paired) => paired.status === "active")
      .map((paired) => ({
        value: paired.computer.identity.computerId,
        label: paired.computer.identity.displayName,
      }))
    const wanted = applying.draft.target ?? ""
    const computer = configDraftOptionNamed(computers, wanted)
    if (computer === undefined)
      return yield* Effect.fail(
        invalid(
          wanted === ""
            ? "Choose the computer first: name it as the target."
            : `The person has no computer named ${JSON.stringify(wanted)}; their computers: ${computers.map((candidate) => candidate.label).join(", ") || "none"}.`,
        ),
      )
    yield* pairing
      .remove({ computerId: computer.value })
      .pipe(Effect.mapError(unchangedFailure("That did not work. Try again.")))
    return {
      summary: `Removed the computer ${computer.label}`,
      target: computer.value,
    } satisfies Applied
  })
}

function pluginCommands(personId: string) {
  return Effect.gen(function* () {
    const role: ProductPluginLifecycleActor["role"] =
      (yield* personIsActiveAdmin(personId)) ? "admin" : "member"
    const snapshot = yield* (yield* ProductPluginLifecycleService)
      .snapshot({ personId })
      .pipe(Effect.mapError(unchangedFailure("The plugins could not be read.")))
    const appName = (pluginId: string) =>
      snapshot.plugins.find((plugin) => plugin.pluginId === pluginId)
        ?.displayName || pluginId
    const mutate = (
      action: ProductPluginMutation,
      pluginId: string,
      reason: string,
      space?: string,
      grants?: SpacePluginGrants,
    ) =>
      Effect.gen(function* () {
        const occurredAt = new Date(
          yield* Clock.currentTimeMillis,
        ).toISOString()
        return yield* applyProductPluginMutation({
          action,
          command: {
            pluginId,
            actor: { personId, role },
            reason,
            occurredAt,
            space,
            grants,
          },
        })
      })
    return { snapshot, appName, mutate }
  })
}

function setupLeft(personId: string, pluginId: string) {
  return Effect.gen(function* () {
    const plugin = (yield* installedPluginsOf(personId)).find(
      (candidate) => candidate.pluginId === pluginId,
    )
    if (plugin === undefined) return { needed: false, auto: false }
    const setup = yield* pluginSetupFor(personId, plugin)
    return {
      needed: setup?.state === "needed",
      auto: setup?.state === "needed" && setup.auto,
    }
  }).pipe(Effect.orElseSucceed(() => ({ needed: false, auto: false })))
}

function switchApps(applying: Applying) {
  return Effect.gen(function* () {
    const { personId, values, draft } = applying
    const apps = listOf(values, "apps")
    if (apps.length === 0)
      return yield* Effect.fail(invalid("Choose the plugins first: give apps."))
    const space = yield* requiredSpace(
      yield* personSpaces(personId),
      textOf(values, "space"),
      "Choose the Space first: give space.",
    )
    const { appName, mutate } = yield* pluginCommands(personId)
    const enabled = draft.action === "attach"
    const turned = enabled ? "on" : "off"
    const where = spaceLabel(space)
    const switched = yield* Effect.forEach(apps, (pluginId) =>
      mutate(
        enabled ? "enable" : "disable",
        pluginId,
        enabled ? "Turned on in a Space" : "Turned off in a Space",
        space.slug,
      ).pipe(Effect.match({ onFailure: () => false, onSuccess: () => true })),
    )
    const missed = apps.filter((_, index) => switched[index] !== true)
    const done = apps.filter((_, index) => switched[index] === true)
    if (missed.length > 0)
      return yield* Effect.fail(
        failed(
          done.length === 0
            ? `${namesOf(missed.map(appName))} could not be turned ${turned} in ${where}. Nothing was changed.`
            : `${namesOf(missed.map(appName))} could not be turned ${turned} in ${where}; ${namesOf(done.map(appName))} ${done.length === 1 ? "is" : "are"} ${turned}.`,
        ),
      )
    return {
      summary: `Turned ${turned} ${namesOf(apps.map(appName))} in ${where}`,
      spaceId: space.id,
    } satisfies Applied
  })
}

function addApp(applying: Applying, pluginId: string) {
  return Effect.gen(function* () {
    const { personId, values } = applying
    const known = yield* personSpaces(personId)
    const spaces: Array<PersonSpace> = []
    for (const wanted of listOf(values, "spaces"))
      spaces.push(
        yield* requiredSpace(known, wanted, "Name each Space in spaces."),
      )
    const { snapshot, appName, mutate } = yield* pluginCommands(personId)
    const app = appName(pluginId)
    const installed =
      snapshot.plugins.find((plugin) => plugin.pluginId === pluginId)
        ?.installed === true
    if (!installed)
      yield* mutate(
        "install",
        pluginId,
        "Installed from Settings Plugins",
        undefined,
        applying.form?.allowPasswords === true
          ? { passwords: true }
          : undefined,
      ).pipe(
        Effect.mapError(
          unchangedFailure(`The plugin ${app} could not be added.`),
        ),
      )
    const where = namesOf(spaces.map(spaceLabel))
    yield* Effect.forEach(
      spaces,
      (space) => mutate("enable", pluginId, "Turned on in a Space", space.slug),
      { discard: true },
    ).pipe(
      Effect.mapError(() =>
        failed(
          installed
            ? `The plugin ${app} could not be turned on in ${where}.`
            : `The plugin ${app} was added, but it could not be turned on in ${where}.`,
        ),
      ),
    )
    const added =
      spaces.length === 0
        ? `Added the plugin ${app}`
        : `Added the plugin ${app} and turned it on in ${where}`
    const setup = yield* setupLeft(personId, pluginId)
    return {
      summary:
        setup.needed && applying.form === undefined
          ? `${added}; it still needs setting up, which the person finishes in the Outer app`
          : added,
      target: pluginId,
      needsSetup: setup.auto ? [pluginId] : [],
    } satisfies Applied
  })
}

function applyApp(applying: Applying) {
  return Effect.gen(function* () {
    const { draft, personId, values } = applying
    if (draft.action === "attach" || draft.action === "detach")
      return yield* switchApps(applying)
    const pluginId = draft.target
    if (pluginId === undefined)
      return yield* Effect.fail(
        invalid("Choose the plugin first: name it as the target."),
      )
    if (draft.action === "create") return yield* addApp(applying, pluginId)
    const { appName, mutate } = yield* pluginCommands(personId)
    const app = appName(pluginId)
    if (draft.action === "edit_copy") {
      const space = yield* requiredSpace(
        yield* personSpaces(personId),
        textOf(values, "space"),
        "Choose the Space first: give space.",
      )
      yield* makePluginEditableCopy({
        personId,
        space: space.slug,
        pluginId,
      }).pipe(
        Effect.mapError(
          unchangedFailure(`A copy of the plugin ${app} could not be made.`),
        ),
      )
      return {
        summary: `Made a copy of the plugin ${app} that Tasks in ${spaceLabel(space)} can edit`,
        target: pluginId,
        spaceId: space.id,
      } satisfies Applied
    }
    yield* mutate("uninstall", pluginId, "Uninstalled from Plugins").pipe(
      Effect.mapError(unchangedFailure("The plugin could not be removed.")),
    )
    return {
      summary: `Removed the plugin ${app}`,
      target: pluginId,
    } satisfies Applied
  })
}

function applierOf(draft: ConfigDraft) {
  if (!configDraftAppliedByGateway(draft)) return undefined
  switch (draft.subject) {
    case "space":
      return applySpace
    case "space_agents":
      return applySpaceAgents
    case "place":
      return applyPlace
    case "folder":
      return applyFolder
    case "provider":
      return applyProvider
    case "computer":
      return applyComputer
    case "app":
      return applyApp
    default:
      return undefined
  }
}

const unusedReason = (unused: ReadonlyArray<UnusedImage>) =>
  unused.every((image) => image.why === "unshown")
    ? "it could not be shown in the form, so it was not saved"
    : "its image could not be read here, so it was not saved"

function outcomeOf(applying: Applying, applied: Applied): ConfigDraftOutcome {
  const unused = applied.unusedImages ?? []
  const picked = applied.pickedImages ?? []
  const values = Object.fromEntries([
    ...Object.entries(applying.values).filter(
      ([id]) =>
        id !== "confirm" &&
        id !== "code" &&
        !picked.includes(id) &&
        !unused.some((image) => image.fieldId === id),
    ),
    ...picked.map((id) => [id, "a new image the person picked"] as const),
  ])
  const outcome: Types.Mutable<ConfigDraftOutcome> = {
    outcome: "applied",
    summary:
      unused.length === 0
        ? applied.summary
        : `${applied.summary}, without the ${namesOf(unused.map((image) => image.label)).toLowerCase()} you suggested: ${unusedReason(unused)}`,
    values,
  }
  const target = applied.target ?? applying.draft.target
  if (target !== undefined) outcome.target = target
  if (applied.spaceId !== undefined) outcome.spaceId = applied.spaceId
  return outcome
}

const isAccentColor = (color: ConfigDraftValues[string]) =>
  typeof color === "string" &&
  SPACE_ACCENT_COLORS.some(
    (accent) =>
      accent.value === color ||
      accent.label.toLowerCase() === color.trim().toLowerCase(),
  )

function submittedDraft(input: ConfigDraftSubmission) {
  const drafted = input.field.draft
  if (input.form === undefined)
    return {
      draft: { ...drafted, values: { ...drafted.values, ...input.changes } },
      confirmed: undefined,
    }
  const { confirm, ...submitted } = input.changes
  const { color, ...withoutColor } = submitted
  const values =
    drafted.subject === "space" &&
    drafted.action === "update" &&
    color !== undefined &&
    !isAccentColor(color)
      ? withoutColor
      : submitted
  const { target: _drafted, ...rest } = drafted
  const target = input.form.target ?? drafted.target
  return {
    draft: {
      ...rest,
      ...(target === undefined ? {} : { target }),
      values,
    } satisfies ConfigDraft,
    confirmed: typeof confirm === "string" ? confirm : undefined,
  }
}

export function submitConfigDraft(input: ConfigDraftSubmission) {
  return Effect.gen(function* () {
    const drafted = input.field.draft
    const apply = applierOf(drafted)
    if (apply === undefined)
      return yield* Effect.fail(personOnlyRefusal(drafted))
    const { draft: merged, confirmed } = submittedDraft(input)
    const database = yield* SqliteGatewayDatabase
    const { draft } = yield* checkedConfigDraft(
      {
        database,
        networkOptions: undefined,
        personId: input.personId,
        spaceId: input.spaceId,
      },
      merged,
      (reason) => invalid(reason),
    ).pipe(
      Effect.mapError((cause) =>
        cause instanceof ConfigDraftNotSubmitted
          ? cause
          : invalid(messageOf(cause, "config_draft_invalid")),
      ),
    )
    const applying: Applying = {
      personId: input.personId,
      spaceId: input.spaceId,
      field: input.field,
      draft,
      values: draft.values ?? {},
      context: spaceOperationContextForPerson(input.personId),
      form: input.form,
      confirmed,
    }
    const applied: Applied = yield* apply(applying)
    return {
      outcome: outcomeOf(applying, applied),
      needsSetup: applied.needsSetup ?? [],
      deletedSpaceId: applied.deletedSpaceId,
    } satisfies ConfigDraftApplied
  }).pipe(
    Effect.provideService(GatewayRequestAuth, {
      auth: {
        personId: input.personId,
        tokenId: null,
        authPrincipal: "runtime",
        tokenPrefix: "rt",
      },
    }),
  )
}

type ConfigDraftSubmitNeeds = Exclude<
  Effect.Services<ReturnType<typeof submitConfigDraft>>,
  GatewayRequestAuth
>

class ConfigDraftSubmitServices extends Context.Service<
  ConfigDraftSubmitServices,
  Deferred.Deferred<Context.Context<ConfigDraftSubmitNeeds>>
>()("@outer/distro/ConfigDraftSubmitServices") {}

const configDraftSubmitServicesLayer = Layer.effect(
  ConfigDraftSubmitServices,
  Deferred.make<Context.Context<ConfigDraftSubmitNeeds>>(),
)

export class ConfigDraftSubmitHandedOver extends Context.Service<
  ConfigDraftSubmitHandedOver,
  true
>()("@outer/distro/ConfigDraftSubmitHandedOver") {}

export const configDraftSubmitFromGatewayLayer = Layer.effect(
  ConfigDraftSubmitHandedOver,
  Effect.gen(function* () {
    yield* Deferred.succeed(
      yield* ConfigDraftSubmitServices,
      yield* capturedServices<ConfigDraftSubmitNeeds>(),
    )
    return true as const
  }),
).pipe(Layer.provide(configDraftSubmitServicesLayer))

const notStarted = failed(
  "This computer has not finished starting, so the change could not be made. Nothing was changed.",
)

export const configDraftSubmitLayer = Layer.effect(
  ConfigDraftSubmit,
  Effect.gen(function* () {
    const services = yield* ConfigDraftSubmitServices
    const handedOver = Effect.raceFirst(
      Deferred.await(services),
      afterGatewayStarted(
        Effect.gen(function* () {
          if (yield* Deferred.isDone(services))
            return yield* Deferred.await(services)
          return yield* Effect.fail(notStarted)
        }),
      ),
    )
    return ConfigDraftSubmit.of({
      submit: (input) =>
        handedOver.pipe(
          Effect.flatMap((context) =>
            submitConfigDraft(input).pipe(Effect.provide(context)),
          ),
        ),
    })
  }),
).pipe(Layer.provide(configDraftSubmitServicesLayer))
