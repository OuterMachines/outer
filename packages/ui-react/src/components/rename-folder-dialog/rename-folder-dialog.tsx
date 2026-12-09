import { styles as s } from "#components/form-dialog/form-dialog.stylex"
import * as stylex from "@stylexjs/stylex"
import { useId, useState } from "react"
import {
  FormDialog,
  FormDialogField,
} from "#components/form-dialog/form-dialog"

export function RenameFolderDialog({
  name,
  pending,
  error,
  nameIssue,
  onRename,
  onClose,
}: {
  readonly name: string
  readonly pending: boolean
  readonly error?: string | undefined
  readonly nameIssue?: ((name: string) => string | undefined) | undefined
  readonly onRename: (name: string) => void
  readonly onClose: () => void
}) {
  const id = useId()
  const [draft, setDraft] = useState(name)
  const chosen = draft.trim()
  const issue = chosen === name ? undefined : nameIssue?.(chosen)
  return (
    <FormDialog
      title={`Rename ${name}`}
      description="It stays in every Space it's in, under its new name."
      busy={pending}
      pending={pending}
      ready={chosen !== "" && chosen !== name && issue === undefined}
      submitLabel="Rename"
      pendingLabel="Renaming"
      error={error}
      onClose={onClose}
      onSubmit={() => onRename(chosen)}
    >
      <FormDialogField label="Name" htmlFor={`${id}-name`} description={issue}>
        <input
          id={`${id}-name`}
          {...stylex.props(s.input)}
          value={draft}
          disabled={pending}
          required
          autoComplete="off"
          spellCheck={false}
          data-autofocus
          onChange={(event) => setDraft(event.currentTarget.value)}
        />
      </FormDialogField>
    </FormDialog>
  )
}
