import type {
  ThemeProfileId,
  ThemeProfileName,
  UserThemeProfileId,
} from "@outer/design-contract"
import { Button } from "@astryxdesign/core/Button"
import { ButtonGroup } from "@astryxdesign/core/ButtonGroup"
import { Text } from "@astryxdesign/core/Text"
import { useId } from "react"

import {
  decodeThemeProfileTransferIntent,
  type ThemeProfileTransferIntent,
} from "#contracts/theme-profile-transfer"

export type { ThemeProfileTransferIntent } from "#contracts/theme-profile-transfer"

export interface ThemeProfileTransferAction {
  readonly label: string
  readonly isDisabled?: boolean
  readonly disabledMessage?: string
}

export interface ThemeProfileTransferControlsProps {
  readonly copy: ThemeProfileTransferAction & {
    readonly sourceProfileId: ThemeProfileId
    readonly newProfileId: UserThemeProfileId
    readonly name: ThemeProfileName
  }
  readonly import: ThemeProfileTransferAction & {
    readonly newProfileId: UserThemeProfileId
  }
  readonly export: ThemeProfileTransferAction & {
    readonly profileId: ThemeProfileId
  }
  readonly onIntent: (intent: ThemeProfileTransferIntent) => void
}

export function ThemeProfileTransferControls({
  copy,
  import: importProfile,
  export: exportProfile,
  onIntent,
}: ThemeProfileTransferControlsProps) {
  const copyDisabledMessageId = useId()
  const importDisabledMessageId = useId()
  const exportDisabledMessageId = useId()

  return (
    <div>
      <ButtonGroup label="Theme profile transfer actions">
        <Button
          type="button"
          label={copy.label}
          isDisabled={copy.isDisabled}
          aria-describedby={
            copy.isDisabled === true && copy.disabledMessage !== undefined
              ? copyDisabledMessageId
              : undefined
          }
          onClick={() =>
            onIntent(
              decodeThemeProfileTransferIntent({
                _tag: "copy-profile-requested",
                sourceProfileId: copy.sourceProfileId,
                newProfileId: copy.newProfileId,
                name: copy.name,
              }),
            )
          }
        />
        <Button
          type="button"
          label={importProfile.label}
          isDisabled={importProfile.isDisabled}
          aria-describedby={
            importProfile.isDisabled === true &&
            importProfile.disabledMessage !== undefined
              ? importDisabledMessageId
              : undefined
          }
          onClick={() =>
            onIntent(
              decodeThemeProfileTransferIntent({
                _tag: "import-profile-requested",
                newProfileId: importProfile.newProfileId,
              }),
            )
          }
        />
        <Button
          type="button"
          label={exportProfile.label}
          isDisabled={exportProfile.isDisabled}
          aria-describedby={
            exportProfile.isDisabled === true &&
            exportProfile.disabledMessage !== undefined
              ? exportDisabledMessageId
              : undefined
          }
          onClick={() =>
            onIntent(
              decodeThemeProfileTransferIntent({
                _tag: "export-profile-requested",
                profileId: exportProfile.profileId,
              }),
            )
          }
        />
      </ButtonGroup>
      {copy.isDisabled === true && copy.disabledMessage !== undefined ? (
        <div id={copyDisabledMessageId}>
          <Text type="supporting">{copy.disabledMessage}</Text>
        </div>
      ) : null}
      {importProfile.isDisabled === true &&
      importProfile.disabledMessage !== undefined ? (
        <div id={importDisabledMessageId}>
          <Text type="supporting">{importProfile.disabledMessage}</Text>
        </div>
      ) : null}
      {exportProfile.isDisabled === true &&
      exportProfile.disabledMessage !== undefined ? (
        <div id={exportDisabledMessageId}>
          <Text type="supporting">{exportProfile.disabledMessage}</Text>
        </div>
      ) : null}
    </div>
  )
}
