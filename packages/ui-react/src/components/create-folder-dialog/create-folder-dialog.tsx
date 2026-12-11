import { styles as s } from "#components/form-dialog/form-dialog.stylex"
import * as stylex from "@stylexjs/stylex"
import { useId, useState } from "react"
import { Button } from "#components/button/button"
import {
  FormDialog,
  FormDialogField,
  FormDialogSelect,
  FormDialogSwitch,
} from "#components/form-dialog/form-dialog"
import { ToggleList } from "#components/toggle-list/toggle-list"
import {
  UploadSource,
  type UploadSourceState,
} from "#components/upload-source/upload-source"

export interface CreateFolderField {
  readonly field: string
  readonly label: string
  readonly description: string | null
  readonly control: "text" | "url" | "boolean" | "select"
  readonly required: boolean
  readonly defaultValue: string | boolean | null
  readonly options: ReadonlyArray<{
    readonly value: string
    readonly label: string
  }>
}

export interface CreateFolderKind {
  readonly id: string
  readonly label: string
  readonly description: string
  readonly supportsFolder: boolean
  readonly fields: ReadonlyArray<CreateFolderField>
}

interface CreateFolderUpload {
  readonly kindId: string
  readonly state: UploadSourceState
  readonly folders: boolean
  readonly suggestedName?: string | undefined
  readonly defaultComputer?: string | undefined
  readonly onFiles: (files: ReadonlyArray<File>) => void
  readonly onDrop: (transfer: DataTransfer) => void
  readonly onStop: () => void
  readonly onSubmit: (draft: {
    readonly computer: string
    readonly displayName: string
    readonly spaceIds: ReadonlyArray<string>
  }) => void
}

export type CreateFolderAuthority =
  | { readonly kind: "lead" }
  | { readonly kind: "computer"; readonly computerId: string }
  | { readonly kind: "remote" }

export interface CreateFolderDraft {
  readonly kind: "folder"
  readonly spaceIds: ReadonlyArray<string>
  readonly kindId: string
  readonly displayName: string
  readonly fields: Readonly<Record<string, string | boolean>>
  readonly source?: { readonly computerId: string; readonly path: string }
  readonly authority?: CreateFolderAuthority
}

export function CreateFolderDialog({
  spaces,
  folderKinds,
  computers,
  folderPicker,
  pickedFolder,
  pickingFolder,
  appHere = folderPicker,
  upload,
  initialSource,
  nameIssue,
  pending,
  loading,
  error,
  initialSpaceIds = [],
  onRetry,
  onChooseFolder,
  onClose,
  onSubmit,
}: {
  readonly spaces: ReadonlyArray<{
    readonly id: string
    readonly label: string
    readonly avatar?: string
  }>
  readonly folderKinds: ReadonlyArray<CreateFolderKind>
  readonly computers: ReadonlyArray<{
    readonly computerId: string
    readonly name: string
    readonly thisComputer: boolean
  }>
  readonly folderPicker: boolean
  readonly pickedFolder?: string
  readonly pickingFolder: boolean
  readonly appHere?: boolean
  readonly upload?: CreateFolderUpload | undefined
  readonly initialSource?: "folder" | "upload" | "details" | undefined
  readonly nameIssue?: ((name: string) => string | undefined) | undefined
  readonly pending: boolean
  readonly loading: boolean
  readonly error?: string
  readonly initialSpaceIds?: ReadonlyArray<string>
  readonly onRetry?: () => void
  readonly onChooseFolder: () => void
  readonly onClose: () => void
  readonly onSubmit: (draft: CreateFolderDraft) => void
}) {
  const id = useId()
  const [name, setName] = useState("")
  const [chosenSpaceIds, setSpaceIds] = useState<ReadonlyArray<string>>()
  const spaceIds = chosenSpaceIds ?? initialSpaceIds
  const [kindId, setKindId] = useState<string>()
  const [drafts, setDrafts] = useState<
    Readonly<Record<string, Readonly<Record<string, string | boolean>>>>
  >({})
  const [chosenSource, setSource] = useState(initialSource)
  const [syncMode, setSyncMode] = useState<"synced" | "direct">("synced")
  const [computerId, setComputerId] = useState<string>()
  const [folderDraft, setFolderDraft] = useState<{
    readonly picked?: string
    readonly path: string
  }>()
  const folderPath =
    folderDraft?.picked === pickedFolder
      ? (folderDraft?.path ?? pickedFolder ?? "")
      : (pickedFolder ?? "")
  const kind =
    folderKinds.find((item) => item.id === kindId) ??
    (initialSource === "upload"
      ? folderKinds.find((item) => item.id === upload?.kindId)
      : undefined) ??
    folderKinds[0]
  const uploadable = upload !== undefined && kind?.id === upload.kindId
  const sources = [
    ...(kind?.supportsFolder === true
      ? [{ value: "folder", label: "A folder on a computer" }]
      : []),
    ...(uploadable
      ? [{ value: "upload", label: "Upload from this device" }]
      : []),
    {
      value: "details",
      label: kind?.fields[0]?.label ?? "Start empty",
    },
  ]
  const preferred = chosenSource ?? (appHere ? "folder" : "upload")
  const source = sources.some((item) => item.value === preferred)
    ? preferred
    : (sources[0]?.value ?? "details")
  const fromFolder = source === "folder"
  const fromUpload = source === "upload" && upload !== undefined
  const computer =
    computers.find((item) => item.computerId === computerId) ??
    (fromUpload
      ? computers.find((item) => item.computerId === upload.defaultComputer)
      : undefined) ??
    computers.find((item) => item.thisComputer) ??
    computers[0]
  const sending = fromUpload && upload.state.kind === "sending"
  const shownName =
    name === "" && fromUpload ? (upload.suggestedName ?? "") : name
  const fields = Object.fromEntries(
    (kind?.fields ?? []).map((field) => [
      field.field,
      drafts[kind?.id ?? ""]?.[field.field] ??
        field.defaultValue ??
        (field.control === "boolean" ? false : ""),
    ]),
  )
  const updateField = (field: string, value: string | boolean) => {
    if (kind)
      setDrafts({
        ...drafts,
        [kind.id]: { ...drafts[kind.id], [field]: value },
      })
  }
  const takenName = nameIssue?.(shownName)
  const ready =
    takenName === undefined &&
    shownName.trim() !== "" &&
    kind !== undefined &&
    !loading &&
    !sending &&
    (!fromFolder || (folderPath.trim() !== "" && computer !== undefined)) &&
    (!fromUpload ||
      (upload.state.kind === "chosen" && computer !== undefined)) &&
    kind.fields.every(
      (field) =>
        fromFolder ||
        fromUpload ||
        !field.required ||
        field.control === "boolean" ||
        String(fields[field.field]).trim() !== "",
    )
  const busy = pending || pickingFolder
  const computerChoices = computers.map((item) => ({
    value: item.computerId,
    label:
      item.thisComputer && appHere
        ? "This computer"
        : item.name || item.computerId,
  }))
  const computerHint =
    computer?.thisComputer === true && !appHere
      ? "Serves this page."
      : undefined
  const computerLabel =
    computer?.thisComputer && appHere
      ? "this computer"
      : computer?.name || computer?.computerId || "this computer"
  const syncModeChoices = [
    { value: "synced", label: "Synced across your computers" },
    { value: "direct", label: `Direct on ${computerLabel} only` },
  ]
  const syncModeDescription =
    syncMode === "synced"
      ? "Keeps a canonical copy in Outer so Tasks work and merge even while this computer is offline, and syncs changes back to this folder and any other computers you connect."
      : "Only this computer holds the folder. Tasks on other computers cannot merge while this computer is offline."
  return (
    <FormDialog
      title="New folder"
      description="Keep a folder in your account and share it across Spaces."
      busy={busy}
      pending={pending}
      ready={ready}
      submitLabel="Add folder"
      pendingLabel="Adding"
      error={error}
      secondaryAction={
        onRetry ? (
          <Button
            variant="ghost"
            size="card"
            onPress={onRetry}
            disabled={busy || loading}
          >
            Reload folder options
          </Button>
        ) : undefined
      }
      onClose={() => {
        if (sending) upload.onStop()
        onClose()
      }}
      onSubmit={() => {
        if (!kind) return
        if (fromUpload) {
          if (computer === undefined) return
          upload.onSubmit({
            computer: computer.computerId,
            displayName: shownName.trim(),
            spaceIds,
          })
          return
        }
        onSubmit({
          kind: "folder",
          spaceIds,
          kindId: kind.id,
          displayName: name.trim(),
          fields,
          ...(fromFolder && computer
            ? {
                source: {
                  computerId: computer.computerId,
                  path: folderPath.trim(),
                },
                authority:
                  syncMode === "direct"
                    ? ({
                        kind: "computer",
                        computerId: computer.computerId,
                      } as const)
                    : ({ kind: "lead" } as const),
              }
            : {}),
        })
      }}
    >
      <FormDialogField label="Type" description={kind?.description}>
        <FormDialogSelect
          label="Type"
          value={kind?.id ?? ""}
          onValueChange={setKindId}
          disabled={busy || sending || loading || !kind}
          choices={folderKinds.map((item) => ({
            value: item.id,
            label: item.label,
          }))}
        />
      </FormDialogField>
      <FormDialogField
        label="Name"
        htmlFor={`${id}-name`}
        description={takenName}
      >
        <input
          id={`${id}-name`}
          {...stylex.props(s.input)}
          value={shownName}
          disabled={sending}
          required
          autoComplete="off"
          spellCheck={false}
          placeholder="Project files"
          data-autofocus
          onChange={(event) => setName(event.currentTarget.value)}
        />
      </FormDialogField>
      {sources.length > 1 ? (
        <FormDialogField
          label="Source"
          description={
            kind?.supportsFolder === true && !uploadable
              ? `${kind.label} comes from its details or a folder on one of your computers. Files sent from this device make a managed folder.`
              : undefined
          }
        >
          <FormDialogSelect
            label="Source"
            value={source}
            onValueChange={(value) =>
              setSource(
                value === "folder" || value === "upload" ? value : "details",
              )
            }
            disabled={busy || sending}
            choices={sources}
          />
        </FormDialogField>
      ) : null}
      {fromFolder || fromUpload ? (
        <FormDialogField label="Computer" description={computerHint}>
          <FormDialogSelect
            label="Computer"
            value={computer?.computerId ?? ""}
            onValueChange={setComputerId}
            disabled={busy || sending || computers.length === 0}
            choices={computerChoices}
          />
        </FormDialogField>
      ) : null}
      {fromUpload ? (
        <FormDialogField label="Files">
          <UploadSource
            label="Files"
            state={upload.state}
            folders={upload.folders}
            disabled={busy}
            onFiles={upload.onFiles}
            onDrop={upload.onDrop}
            onStop={upload.onStop}
          />
        </FormDialogField>
      ) : null}
      {fromFolder ? (
        <FormDialogField
          label="Folder"
          description={
            syncMode === "synced"
              ? "Outer stays in sync with this folder automatically. You can sync additional computers later."
              : "Changes to this folder stay pinned directly to this computer."
          }
        >
          <div {...stylex.props(s.input, s.inputGroup)}>
            <input
              {...stylex.props(s.bareInput)}
              aria-label="Folder"
              value={folderPath}
              required
              autoComplete="off"
              spellCheck={false}
              placeholder="/Users/you/Projects"
              onChange={(event) =>
                setFolderDraft({
                  picked: pickedFolder,
                  path: event.currentTarget.value,
                })
              }
            />
            {folderPicker && computer?.thisComputer ? (
              <Button
                variant="native"
                size="settings"
                onPress={onChooseFolder}
                disabled={busy}
              >
                Choose…
              </Button>
            ) : null}
          </div>
        </FormDialogField>
      ) : null}
      {fromFolder ? (
        <FormDialogField label="Sync mode" description={syncModeDescription}>
          <FormDialogSelect
            label="Sync mode"
            value={syncMode}
            onValueChange={(value) =>
              setSyncMode(value === "direct" ? "direct" : "synced")
            }
            disabled={busy || sending}
            choices={syncModeChoices}
          />
        </FormDialogField>
      ) : null}
      {kind && !fromFolder && !fromUpload
        ? kind.fields.map((field) =>
            field.control === "boolean" ? (
              <FormDialogSwitch
                key={field.field}
                label={field.label}
                description={field.description ?? undefined}
                checked={fields[field.field] === true}
                onChange={(value) => updateField(field.field, value)}
              />
            ) : field.control === "select" ? (
              <FormDialogField
                key={field.field}
                label={field.label}
                optional={!field.required}
                description={field.description ?? undefined}
              >
                <FormDialogSelect
                  label={field.label}
                  value={String(fields[field.field])}
                  onValueChange={(value) => updateField(field.field, value)}
                  choices={field.options}
                  disabled={busy}
                />
              </FormDialogField>
            ) : (
              <FormDialogField
                key={field.field}
                label={field.label}
                optional={!field.required}
                description={field.description ?? undefined}
                htmlFor={`${id}-${field.field}`}
              >
                <input
                  id={`${id}-${field.field}`}
                  {...stylex.props(s.input)}
                  type={field.control === "url" ? "url" : "text"}
                  value={String(fields[field.field])}
                  required={field.required}
                  autoComplete="off"
                  spellCheck={false}
                  onChange={(event) =>
                    updateField(field.field, event.currentTarget.value)
                  }
                />
              </FormDialogField>
            ),
          )
        : null}
      <FormDialogField label="Spaces" optional>
        <ToggleList
          label="Spaces"
          noun={{ one: "Space", many: "Spaces" }}
          emptyIcon="spaces"
          items={spaces.map((space) => ({
            id: space.id,
            title: space.label,
            icon: "spaces",
            avatar: { src: space.avatar },
            enabled: spaceIds.includes(space.id),
          }))}
          pending={busy || sending}
          compact
          onToggle={(ids, on) =>
            setSpaceIds(
              on
                ? [
                    ...spaceIds,
                    ...ids.filter((value) => !spaceIds.includes(value)),
                  ]
                : spaceIds.filter((value) => !ids.includes(value)),
            )
          }
        />
      </FormDialogField>
    </FormDialog>
  )
}
