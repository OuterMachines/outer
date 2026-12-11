import { dismissFind, offerFindRegion, openFind } from "#internal/find-in-page"
import {
  FOUND_CURRENT_HIGHLIGHT,
  FOUND_HIGHLIGHT,
  findPatternOf,
  type FindEngine,
  type FoundCount,
} from "#internal/found-text"
import { Option, Schema } from "effect"

export interface FrameFindChord {
  readonly code: string
  readonly alt: boolean
  readonly control: boolean
  readonly meta: boolean
  readonly shift: boolean
}

type FrameFindRequest =
  | {
      readonly kind: "setup"
      readonly chords: ReadonlyArray<string>
      readonly css: string
    }
  | {
      readonly kind: "search"
      readonly source: string | undefined
      readonly flags: string | undefined
    }
  | { readonly kind: "step"; readonly direction: "up" | "down" }
  | { readonly kind: "end" }

const FRAME_PANE_MARK = "data-outer-find-frame"
const FRAME_INSET_TOP = 12
const FRAME_FOUND_MOST = 1_000_000
const HEAD_OPEN = "<head>"
const SAFE_COLOR = /^[#\w\s(),.%/-]{1,200}$/u
const SYSTEM_FOUND_CSS = `::highlight(${FOUND_HIGHLIGHT}){background-color:Mark;color:MarkText}::highlight(${FOUND_CURRENT_HIGHLIGHT}){background-color:Highlight;color:HighlightText}`

const FoundCountSchema = Schema.Int.check(
  Schema.isGreaterThanOrEqualTo(0),
  Schema.isLessThanOrEqualTo(FRAME_FOUND_MOST),
)

const decodeFrameSaid = Schema.decodeUnknownOption(
  Schema.Union([
    Schema.Struct({
      outerFind: Schema.String,
      kind: Schema.Literal("found"),
      count: FoundCountSchema,
      position: FoundCountSchema,
    }),
    Schema.Struct({
      outerFind: Schema.String,
      kind: Schema.Literals(["open", "close"]),
    }),
  ]),
)

const frameFindAgent = (token: string) => `(() => {
  "use strict";
  const token = ${token};
  const skipped = 'script, style, noscript, template, [aria-hidden="true"]';
  const blockBreak = String.fromCharCode(1);
  const say = (message) =>
    parent.postMessage(Object.assign({ outerFind: token }, message), "*");
  let chords = [];
  let finding = false;
  let pattern;
  let index;
  let spans = [];
  let current = -1;
  let frame;
  let sheet;
  const marks = () => {
    if (typeof Highlight === "undefined" || typeof CSS === "undefined" || !CSS.highlights) return undefined;
    for (const name of ["${FOUND_HIGHLIGHT}", "${FOUND_CURRENT_HIGHLIGHT}"])
      if (!CSS.highlights.has(name)) CSS.highlights.set(name, new Highlight());
    return [CSS.highlights.get("${FOUND_HIGHLIGHT}"), CSS.highlights.get("${FOUND_CURRENT_HIGHLIGHT}")];
  };
  const read = () => {
    const nodes = [];
    const starts = [];
    const blocks = new Map();
    const shown = new Map();
    const blockOf = (element) => {
      if (blocks.has(element)) return blocks.get(element);
      const display = getComputedStyle(element).display;
      const block =
        (display === "inline" || display === "contents") && element.parentElement
          ? blockOf(element.parentElement)
          : element;
      blocks.set(element, block);
      return block;
    };
    const isShown = (element) => {
      if (!shown.has(element)) shown.set(element, element.checkVisibility({ visibilityProperty: true }));
      return shown.get(element);
    };
    const walker = document.createTreeWalker(
      document.body,
      NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT,
      (node) =>
        node.nodeType === 1
          ? node.matches(skipped) || !node.checkVisibility()
            ? NodeFilter.FILTER_REJECT
            : NodeFilter.FILTER_SKIP
          : NodeFilter.FILTER_ACCEPT,
    );
    let text = "";
    let block;
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const within = node.parentElement;
      if (!within || node.data === "" || !isShown(within)) continue;
      const held = blockOf(within);
      if (block && held !== block) text += blockBreak;
      block = held;
      starts.push(text.length);
      nodes.push(node);
      text += node.data;
    }
    return { text, nodes, starts };
  };
  const nodeAt = (offset) => {
    let low = 0;
    let high = index.starts.length - 1;
    while (low < high) {
      const middle = (low + high + 1) >> 1;
      if (index.starts[middle] <= offset) low = middle;
      else high = middle - 1;
    }
    return low;
  };
  const rangeOf = (span) => {
    if (!span || !index || index.nodes.length === 0) return undefined;
    const first = nodeAt(span.from);
    const last = nodeAt(span.to - 1);
    const start = index.nodes[first];
    const end = index.nodes[last];
    if (
      !start.isConnected ||
      !end.isConnected ||
      span.from - index.starts[first] > start.data.length ||
      span.to - index.starts[last] > end.data.length
    )
      return undefined;
    const range = document.createRange();
    range.setStart(start, span.from - index.starts[first]);
    range.setEnd(end, span.to - index.starts[last]);
    return range;
  };
  const paint = () => {
    const held = marks();
    if (!held) return;
    held[0].clear();
    held[1].clear();
    const from = Math.max(0, current - 1000);
    const until = Math.min(spans.length, from + 2000);
    for (let at = from; at < until; at += 1) {
      const range = rangeOf(spans[at]);
      if (range) held[at === current ? 1 : 0].add(range);
    }
  };
  const below = (at) => {
    const range = rangeOf(spans[at]);
    return range !== undefined && range.getBoundingClientRect().bottom >= 0;
  };
  const firstInView = () => {
    let low = 0;
    let high = spans.length - 1;
    while (low < high) {
      const middle = (low + high) >> 1;
      if (below(middle)) high = middle;
      else low = middle + 1;
    }
    return below(low) ? low : 0;
  };
  const bring = () => {
    const range = rangeOf(spans[current]);
    if (!range) return;
    for (let element = range.startContainer.parentElement; element; element = element.parentElement) {
      const tall = element.scrollHeight > element.clientHeight + 1;
      const wide = element.scrollWidth > element.clientWidth + 1;
      if (!tall && !wide) continue;
      const style = getComputedStyle(element);
      const box = range.getBoundingClientRect();
      const bounds = element.getBoundingClientRect();
      if (tall && /auto|scroll/.test(style.overflowY) && (box.top < bounds.top + 72 || box.bottom > bounds.bottom - 24))
        element.scrollTop += box.top + box.height / 2 - (bounds.top + bounds.height / 2);
      if (wide && /auto|scroll/.test(style.overflowX) && (box.left < bounds.left + 24 || box.right > bounds.right - 24))
        element.scrollLeft += box.left + box.width / 2 - (bounds.left + bounds.width / 2);
    }
    const box = range.getBoundingClientRect();
    if (box.top < 72 || box.bottom > innerHeight - 24)
      scrollBy({ top: box.top + box.height / 2 - innerHeight / 2, behavior: "instant" });
    if (box.left < 24 || box.right > innerWidth - 24)
      scrollBy({ left: box.left + box.width / 2 - innerWidth / 2, behavior: "instant" });
  };
  const report = () => say({ kind: "found", count: spans.length, position: current + 1 });
  const refresh = (fromView) => {
    if (!pattern || !document.body) {
      spans = [];
      current = -1;
      paint();
      return;
    }
    index = index || read();
    spans = [];
    for (const match of index.text.matchAll(pattern))
      if (match[0].length > 0) spans.push({ from: match.index, to: match.index + match[0].length });
    current =
      spans.length === 0
        ? -1
        : fromView
          ? firstInView()
          : Math.min(Math.max(current, 0), spans.length - 1);
    report();
    paint();
    if (fromView) bring();
  };
  const changed = new MutationObserver(() => {
    index = undefined;
    if (frame !== undefined || !pattern) return;
    frame = requestAnimationFrame(() => {
      frame = undefined;
      refresh(false);
    });
  });
  addEventListener("message", (event) => {
    const data = event.data;
    if (event.source !== parent || !data || data.outerFind !== token) return;
    if (data.kind === "setup") {
      chords = Array.isArray(data.chords) ? data.chords.filter((chord) => typeof chord === "string") : [];
      if (typeof data.css === "string") {
        sheet = sheet || document.documentElement.appendChild(document.createElement("style"));
        sheet.textContent = data.css;
      }
    } else if (data.kind === "search") {
      finding = true;
      pattern =
        typeof data.source === "string"
          ? new RegExp(data.source, typeof data.flags === "string" ? data.flags : "giu")
          : undefined;
      index = undefined;
      if (document.body) changed.observe(document.body, { childList: true, subtree: true, characterData: true });
      if (!pattern) say({ kind: "found", count: 0, position: 0 });
      refresh(true);
    } else if (data.kind === "step") {
      if (!index) refresh(false);
      if (spans.length === 0) return;
      current = (current + (data.direction === "up" ? -1 : 1) + spans.length) % spans.length;
      report();
      paint();
      bring();
    } else if (data.kind === "end") {
      finding = false;
      changed.disconnect();
      if (frame !== undefined) cancelAnimationFrame(frame);
      frame = undefined;
      pattern = undefined;
      index = undefined;
      refresh(false);
    }
  });
  addEventListener(
    "keydown",
    (event) => {
      if (finding && event.key === "Escape") {
        event.preventDefault();
        say({ kind: "close" });
        return;
      }
      const chord = [event.code, Number(event.altKey), Number(event.ctrlKey), Number(event.metaKey), Number(event.shiftKey)].join(":");
      if (!chords.includes(chord)) return;
      event.preventDefault();
      say({ kind: "open" });
    },
    true,
  );
})();`

const chordIdentity = (chord: FrameFindChord) =>
  [
    chord.code,
    Number(chord.alt),
    Number(chord.control),
    Number(chord.meta),
    Number(chord.shift),
  ].join(":")

export const frameFindChords = (
  chords: ReadonlyArray<FrameFindChord> | undefined,
) => (chords ?? []).map(chordIdentity).join(" ")

export const withFrameFind = (page: string, token: string) => {
  const script = `<script>${frameFindAgent(JSON.stringify(token).replaceAll("<", "\\u003c"))}</script>`
  const head = page.indexOf(HEAD_OPEN)
  return head === -1
    ? `${page}${script}`
    : `${page.slice(0, head + HEAD_OPEN.length)}${script}${page.slice(head + HEAD_OPEN.length)}`
}

const foundCssFor = (frame: HTMLIFrameElement) => {
  const probe = frame.ownerDocument.createElement("span")
  probe.hidden = true
  probe.style.backgroundColor = "var(--outer-attention-solid)"
  probe.style.color = "var(--outer-attention-foreground)"
  frame.after(probe)
  const style = getComputedStyle(probe)
  const solid = style.backgroundColor
  const text = style.color
  probe.remove()
  return SAFE_COLOR.test(solid) && SAFE_COLOR.test(text)
    ? `::highlight(${FOUND_HIGHLIGHT}){background-color:color-mix(in srgb,${solid} 42%,transparent)}::highlight(${FOUND_CURRENT_HIGHLIGHT}){background-color:${solid};color:${text}}`
    : SYSTEM_FOUND_CSS
}

const ignoreMove = () => undefined

export const holdFrameFind = (
  frame: HTMLIFrameElement,
  input: {
    readonly token: string
    readonly label: string
    readonly chords: string
  },
) => {
  const anchor = frame.parentElement
  if (anchor === null) return undefined
  const region = frame.closest<HTMLElement>(`[${FRAME_PANE_MARK}]`) ?? anchor
  let listener: ((found: FoundCount) => void) | undefined
  let searching: FrameFindRequest | undefined
  const say = (request: FrameFindRequest) =>
    frame.contentWindow?.postMessage(
      { ...request, outerFind: input.token },
      "*",
    )
  const setUp = () => {
    say({
      kind: "setup",
      chords: input.chords.split(" ").filter((chord) => chord !== ""),
      css: foundCssFor(frame),
    })
    if (searching !== undefined) say(searching)
  }
  const heard = (event: MessageEvent) => {
    if (event.source !== frame.contentWindow) return
    const said = decodeFrameSaid(event.data)
    if (Option.isNone(said) || said.value.outerFind !== input.token) return
    if (said.value.kind === "found") {
      listener?.({
        count: said.value.count,
        position: Math.min(said.value.position, said.value.count),
      })
      return
    }
    if (said.value.kind === "open") {
      openFind(frame)
      return
    }
    dismissFind(region)
  }
  const engine: FindEngine = {
    search: (query, next) => {
      const pattern = findPatternOf(query, "page")
      listener = next
      if (pattern === undefined) next({ count: 0, position: 0 })
      searching = {
        kind: "search",
        source: pattern?.source,
        flags: pattern?.flags,
      }
      say(searching)
    },
    step: (direction) => say({ kind: "step", direction }),
    end: () => {
      listener = undefined
      searching = undefined
      say({ kind: "end" })
    },
  }
  window.addEventListener("message", heard)
  frame.addEventListener("load", setUp)
  setUp()
  const withdraw = offerFindRegion(region, {
    anchor,
    kind: "page",
    label: input.label,
    insetTop: FRAME_INSET_TOP,
    more: false,
    engine,
    available: () => frame.isConnected,
    onMove: ignoreMove,
  })
  return () => {
    withdraw()
    window.removeEventListener("message", heard)
    frame.removeEventListener("load", setUp)
  }
}
