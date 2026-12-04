import { flushSync } from "react-dom"
import { makeReactDomActionBinding as makeReactActionBinding } from "#internal/react-action-binding"
export * from "#internal/react-action-binding"

export const makeReactDomActionBinding = (
  options: Omit<Parameters<typeof makeReactActionBinding>[0], "flush">,
) => makeReactActionBinding({ ...options, flush: flushSync })
