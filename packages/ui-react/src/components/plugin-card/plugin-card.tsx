import { styles as s0 } from "#components/plugin-card/plugin-card.stylex"
import * as stylex from "@stylexjs/stylex"
import { PluginMark } from "#components/plugin-mark/plugin-mark"
import { Text } from "#components/text/text"
import { Button } from "#components/button/button"
import { useState } from "react"

import {
  HarnessDownload,
  type HarnessDownloadOption,
} from "#components/onboarding-model-step/onboarding-model-step"

export function PluginCard({
  name,
  description,
  monogram,
  image,
  color,
  action,
  onOpen,
  progress,
}: {
  readonly name: string
  readonly description: string
  readonly monogram: string
  readonly image?: string
  readonly color?: string
  readonly onOpen?: () => void
  readonly progress?: HarnessDownloadOption
  readonly action: {
    readonly label: string
    readonly onPress: () => void
    readonly disabled?: boolean
    readonly selected?: boolean
    readonly revealed?: {
      readonly label: string
      readonly onPress: () => void
      readonly tone?: "critical"
    }
  }
}) {
  const [hovered, setHovered] = useState(false)
  const [focused, setFocused] = useState(false)
  const shown =
    action.revealed !== undefined && (hovered || focused)
      ? action.revealed
      : undefined
  return (
    <div
      {...stylex.props(s0.card, progress !== undefined && s0.withProgress)}
      role="group"
      aria-label={name}
      onPointerEnter={(event) =>
        setHovered(
          event.pointerType === "mouse" && action.revealed !== undefined,
        )
      }
      onPointerLeave={() => setHovered(false)}
      onFocus={() => setFocused(action.revealed !== undefined)}
      onBlur={(event) =>
        setFocused(
          event.relatedTarget instanceof Node &&
            event.currentTarget.contains(event.relatedTarget),
        )
      }
    >
      <PluginMark monogram={monogram} image={image} color={color} size={42} />
      <span {...stylex.props(s0.copy)}>
        {onOpen ? (
          <button
            type="button"
            {...stylex.props(s0.name)}
            onClick={onOpen}
            aria-label={`Details for ${name}`}
          >
            {name}
          </button>
        ) : (
          <Text size="caption" truncate>
            {name}
          </Text>
        )}
        <Text size="micro" tone="subtle" truncate>
          {description}
        </Text>
      </span>
      {progress ? (
        <div {...stylex.props(s0.progress)}>
          <HarnessDownload download={progress} />
        </div>
      ) : null}
      <span {...stylex.props(s0.action)}>
        <Button
          variant="native"
          size="settings"
          tone={shown?.tone}
          label={`${shown?.label ?? action.label} ${name}`}
          disabled={shown === undefined && action.disabled}
          selected={shown === undefined ? action.selected : undefined}
          onPress={shown?.onPress ?? action.onPress}
        >
          {shown?.label ?? action.label}
        </Button>
      </span>
    </div>
  )
}
