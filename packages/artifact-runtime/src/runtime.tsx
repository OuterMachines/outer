import * as React from "react"
import { Component, type ComponentType, type ReactNode } from "react"
import { createRoot } from "react-dom/client"
import * as kit from "#artifact-runtime/kit"
import { ARTIFACT_STYLES } from "#artifact-runtime/styles"

const reasonOf = (cause: unknown) =>
  cause instanceof Error ? cause.message : String(cause)

function ErrorPanel(props: { readonly reason: string }) {
  return (
    <div className="oa-error" role="alert">
      <h1>This artifact could not be shown</h1>
      <p>
        Its page stopped with an error. Ask the agent that made it to fix it.
      </p>
      <pre>{props.reason}</pre>
    </div>
  )
}

class Boundary extends Component<
  { readonly children?: ReactNode },
  { readonly reason: string | undefined }
> {
  override state = { reason: undefined }
  static getDerivedStateFromError(cause: unknown) {
    return { reason: reasonOf(cause) }
  }
  override render() {
    return this.state.reason === undefined ? (
      this.props.children
    ) : (
      <ErrorPanel reason={this.state.reason} />
    )
  }
}

const installStyles = () => {
  const style = document.createElement("style")
  style.textContent = ARTIFACT_STYLES
  document.head.append(style)
}

const holdNavigation = () => {
  document.addEventListener(
    "click",
    (event) => {
      if (
        event.target instanceof Element &&
        event.target.closest("a[href]") !== null
      )
        event.preventDefault()
    },
    true,
  )
  document.addEventListener("submit", (event) => event.preventDefault(), true)
}

const mount = (Page: ComponentType) => {
  const element = document.getElementById("root")
  if (element === null) return
  createRoot(element).render(
    <Boundary>
      <Page />
    </Boundary>,
  )
}

Object.assign(globalThis, {
  React,
  OuterArtifact: kit,
  __outerArtifactMount: mount,
})
installStyles()
holdNavigation()
window.addEventListener("error", (event) => {
  const element = document.getElementById("root")
  if (element === null || element.childElementCount > 0) return
  createRoot(element).render(<ErrorPanel reason={reasonOf(event.error)} />)
})
