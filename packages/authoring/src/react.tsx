import { Schema } from "effect"
import React, { type ReactNode, useState } from "react"

// Keep a concrete React binding available for plugin UI bundles that are
// compiled with the classic JSX runtime.
void React

const ToolRendererRecordSchema = Schema.Record(Schema.String, Schema.Unknown)
type ToolRendererRecord = Schema.Schema.Type<typeof ToolRendererRecordSchema>

export interface ToolRendererProps {
  tool: string
  title?: string
  input: ToolRendererRecord
  metadata: ToolRendererRecord
  partMetadata: ToolRendererRecord
  output?: string
  error?: string
  status?: string
  time?: {
    start?: number
    end?: number
  }
  hideDetails?: boolean
  defaultOpen?: boolean
  forceOpen?: boolean
  locked?: boolean
}

export interface ToolUiDefinition {
  renderers: Record<string, (props: ToolRendererProps) => ReactNode>
}

export function defineToolUi<T extends ToolUiDefinition>(input: T): T {
  return input
}

export type BasicToolTriggerTitle = {
  title: string
  titleClass?: string
  subtitle?: string
  subtitleClass?: string
  args?: string[]
  argsClass?: string
  action?: ReactNode
}

export interface BasicToolProps {
  icon?: ReactNode
  trigger: BasicToolTriggerTitle | ReactNode
  children?: ReactNode
  hideDetails?: boolean
  defaultOpen?: boolean
  forceOpen?: boolean
  locked?: boolean
  onSubtitleClick?: () => void
  triggerClassName?: string
}

function cn(...values: Array<string | false | null | undefined>) {
  return values.filter(Boolean).join(" ")
}

function isTriggerTitle(
  value: BasicToolProps["trigger"],
): value is BasicToolTriggerTitle {
  return Boolean(
    value &&
    typeof value === "object" &&
    "title" in value &&
    (typeof Node === "undefined" || !(value instanceof Node)),
  )
}

function TriggerChevron({ open }: { open: boolean }) {
  return (
    <svg
      aria-hidden
      className="size-3 shrink-0 text-text-weak"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      {open ? <path d="m6 9 6 6 6-6" /> : <path d="m9 18 6-6-6-6" />}
    </svg>
  )
}

export function BasicTool(props: BasicToolProps) {
  const [uncontrolledOpen, setUncontrolledOpen] = useState(
    props.defaultOpen ?? false,
  )
  const open = props.forceOpen ? true : uncontrolledOpen
  const canOpen = Boolean(props.children) && !props.hideDetails && !props.locked
  const trigger = props.trigger

  return (
    <div data-component="plugin-basic-tool" className="w-full">
      <button
        type="button"
        data-component="plugin-basic-tool-trigger"
        aria-expanded={canOpen ? open : undefined}
        className={cn(
          "[content-visibility:auto] flex w-full min-h-5 items-center justify-start gap-1.5 bg-transparent p-0 text-left text-muted-foreground",
          canOpen && "cursor-pointer",
          props.triggerClassName,
        )}
        onClick={() => {
          if (!canOpen) return
          setUncontrolledOpen((value: boolean) => !value)
        }}
      >
        <div className="flex min-w-0 flex-1 items-center gap-1.5 self-stretch">
          {props.icon != null ? (
            <span className="shrink-0">{props.icon}</span>
          ) : null}
          <div className="min-w-0 flex-1">
            {isTriggerTitle(trigger) ? (
              <div className="flex w-full min-w-0 items-center justify-between gap-2">
                <div className="flex min-w-0 items-center gap-2 overflow-hidden">
                  <span
                    className={cn(
                      "shrink-0 font-medium text-text-strong/50 [font-family:var(--font-family-sans)] [font-size:var(--font-size-small)] leading-(--line-height-large) tracking-(--letter-spacing-normal)",
                      trigger.titleClass,
                    )}
                  >
                    {trigger.title}
                  </span>
                  {trigger.subtitle ? (
                    <span
                      className={cn(
                        "min-w-0 shrink truncate font-normal text-text-weak [font-family:var(--font-family-sans)] [font-size:var(--font-size-small)] leading-(--line-height-large) tracking-(--letter-spacing-normal)",
                        trigger.subtitleClass,
                        props.onSubtitleClick &&
                          "cursor-pointer underline transition-colors duration-150 hover:text-text-base",
                      )}
                      onClick={(event) => {
                        if (!props.onSubtitleClick) return
                        event.stopPropagation()
                        props.onSubtitleClick()
                      }}
                    >
                      {trigger.subtitle}
                    </span>
                  ) : null}
                  {trigger.args?.map((arg) => (
                    <span
                      key={arg}
                      className={cn(
                        "min-w-0 shrink truncate text-text-weak [font-family:var(--font-family-sans)] [font-size:var(--font-size-small)] font-normal leading-(--line-height-large) tracking-(--letter-spacing-normal)",
                        trigger.argsClass,
                      )}
                    >
                      {arg}
                    </span>
                  ))}
                </div>
                {trigger.action}
              </div>
            ) : (
              trigger
            )}
          </div>
        </div>
        {canOpen ? <TriggerChevron open={open} /> : null}
      </button>
      {props.children && !props.hideDetails && open ? (
        <div data-component="plugin-basic-tool-content">{props.children}</div>
      ) : null}
    </div>
  )
}
