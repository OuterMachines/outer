import type { ClipboardEvent as ReactClipboardEvent } from "react"

const EDITABLE =
  "input, textarea, select, [contenteditable]:not([contenteditable='false'])"

const DROPPED =
  "button, svg, script, style, template, iframe, input, textarea, select, [aria-hidden='true'], [hidden]"

const SEMANTIC = new Set([
  "a",
  "b",
  "blockquote",
  "code",
  "del",
  "em",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "i",
  "kbd",
  "li",
  "mark",
  "ol",
  "p",
  "pre",
  "s",
  "strong",
  "sub",
  "sup",
  "table",
  "tbody",
  "td",
  "tfoot",
  "th",
  "thead",
  "tr",
  "u",
  "ul",
])

const KEPT_ATTRIBUTES = new Map([
  ["a", ["href"]],
  ["img", ["src", "alt"]],
  ["ol", ["start"]],
  ["td", ["colspan", "rowspan"]],
  ["th", ["colspan", "rowspan"]],
])

const SHAREABLE_URL = /^(https?|mailto):/i

const URL_ATTRIBUTES = ["href", "src"]

const elementOf = (node: Node): Element | null =>
  node instanceof Element ? node : node.parentElement

const semanticAncestors = (node: Node): ReadonlyArray<Element> => {
  const found: Array<Element> = []
  for (
    let ancestor = elementOf(node);
    ancestor !== null;
    ancestor = ancestor.parentElement
  )
    if (SEMANTIC.has(ancestor.localName)) found.push(ancestor)
  return found
}

const rangeWithContext = (range: Range): Node =>
  semanticAncestors(range.commonAncestorContainer).reduce<Node>(
    (inner, ancestor) => {
      const shell = ancestor.cloneNode(false)
      shell.appendChild(inner)
      return shell
    },
    range.cloneContents(),
  )

const stripPresentation = (element: Element) => {
  const kept = KEPT_ATTRIBUTES.get(element.localName) ?? []
  for (const name of element.getAttributeNames())
    if (!kept.includes(name)) element.removeAttribute(name)
  for (const name of URL_ATTRIBUTES) {
    const url = element.getAttribute(name)
    if (url !== null && !SHAREABLE_URL.test(url)) element.removeAttribute(name)
  }
}

const selectionMarkup = (selection: Selection): string => {
  const container = document.createElement("div")
  for (let index = 0; index < selection.rangeCount; index += 1)
    container.appendChild(rangeWithContext(selection.getRangeAt(index)))
  for (const dropped of container.querySelectorAll(DROPPED)) dropped.remove()
  for (const element of container.querySelectorAll("*"))
    stripPresentation(element)
  return container.innerHTML
}

export const copySelectionWithoutTheme = (
  event: ReactClipboardEvent<HTMLElement>,
) => {
  if (event.target instanceof Element && event.target.closest(EDITABLE)) return
  const selection = event.currentTarget.ownerDocument.getSelection()
  if (selection === null || selection.isCollapsed || selection.rangeCount === 0)
    return
  const text = selection.toString()
  if (text.length === 0) return
  event.clipboardData.setData("text/plain", text)
  event.clipboardData.setData("text/html", selectionMarkup(selection))
  event.preventDefault()
}
