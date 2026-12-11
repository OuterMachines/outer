/**
 * Builds valid, self-contained OOXML fixtures (.pptx, .docx, .xlsx) as base64
 * data URLs for the client UI fixture. Keeping the XML readable in TypeScript
 * avoids opaque binary blobs while exercising the real @betteroffice workers.
 */

type ZipEntry = {
  readonly name: string
  readonly content: string
}

const utf8 = new TextEncoder()

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256)
  for (let index = 0; index < 256; index += 1) {
    let value = index
    for (let bit = 0; bit < 8; bit += 1) {
      value = (value & 1) !== 0 ? 0xedb88320 ^ (value >>> 1) : value >>> 1
    }
    table[index] = value >>> 0
  }
  return table
})()

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff
  for (const byte of bytes) {
    crc = (CRC32_TABLE[(crc ^ byte) & 0xff] ?? 0) ^ (crc >>> 8)
  }
  return (crc ^ 0xffffffff) >>> 0
}

function encodeBase64(bytes: Uint8Array): string {
  const chunks: Array<string> = []
  const chunkSize = 8192
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    const slice = bytes.subarray(offset, offset + chunkSize)
    chunks.push(String.fromCharCode(...slice))
  }
  return btoa(chunks.join(""))
}

function buildStoredZip(entries: ReadonlyArray<ZipEntry>): Uint8Array {
  const encoded = entries.map((entry) => {
    const nameBytes = utf8.encode(entry.name)
    const dataBytes = utf8.encode(entry.content)
    return {
      nameBytes,
      dataBytes,
      crc: crc32(dataBytes),
      offset: 0,
    }
  })

  let localTotal = 0
  let centralTotal = 0
  for (const item of encoded) {
    item.offset = localTotal
    localTotal += 30 + item.nameBytes.length + item.dataBytes.length
    centralTotal += 46 + item.nameBytes.length
  }

  const archive = new Uint8Array(localTotal + centralTotal + 22)
  const view = new DataView(archive.buffer)
  const dosDate = 0x5d4a // 2026-10-10
  const dosTime = 0x5000 // 10:00:00

  let cursor = 0
  for (const item of encoded) {
    view.setUint32(cursor, 0x04034b50, true)
    view.setUint16(cursor + 4, 20, true)
    view.setUint16(cursor + 6, 0x0800, true)
    view.setUint16(cursor + 8, 0, true)
    view.setUint16(cursor + 10, dosTime, true)
    view.setUint16(cursor + 12, dosDate, true)
    view.setUint32(cursor + 14, item.crc, true)
    view.setUint32(cursor + 18, item.dataBytes.length, true)
    view.setUint32(cursor + 22, item.dataBytes.length, true)
    view.setUint16(cursor + 26, item.nameBytes.length, true)
    view.setUint16(cursor + 28, 0, true)
    cursor += 30
    archive.set(item.nameBytes, cursor)
    cursor += item.nameBytes.length
    archive.set(item.dataBytes, cursor)
    cursor += item.dataBytes.length
  }

  const centralOffset = cursor
  for (const item of encoded) {
    view.setUint32(cursor, 0x02014b50, true)
    view.setUint16(cursor + 4, 20, true)
    view.setUint16(cursor + 6, 20, true)
    view.setUint16(cursor + 8, 0x0800, true)
    view.setUint16(cursor + 10, 0, true)
    view.setUint16(cursor + 12, dosTime, true)
    view.setUint16(cursor + 14, dosDate, true)
    view.setUint32(cursor + 16, item.crc, true)
    view.setUint32(cursor + 20, item.dataBytes.length, true)
    view.setUint32(cursor + 24, item.dataBytes.length, true)
    view.setUint16(cursor + 28, item.nameBytes.length, true)
    view.setUint16(cursor + 30, 0, true)
    view.setUint16(cursor + 32, 0, true)
    view.setUint16(cursor + 34, 0, true)
    view.setUint16(cursor + 36, 0, true)
    view.setUint32(cursor + 38, 0, true)
    view.setUint32(cursor + 42, item.offset, true)
    cursor += 46
    archive.set(item.nameBytes, cursor)
    cursor += item.nameBytes.length
  }

  view.setUint32(cursor, 0x06054b50, true)
  view.setUint16(cursor + 4, 0, true)
  view.setUint16(cursor + 6, 0, true)
  view.setUint16(cursor + 8, encoded.length, true)
  view.setUint16(cursor + 10, encoded.length, true)
  view.setUint32(cursor + 12, centralTotal, true)
  view.setUint32(cursor + 16, centralOffset, true)
  view.setUint16(cursor + 20, 0, true)

  return archive
}

function toDataUrl(mediaType: string, bytes: Uint8Array): string {
  return `data:${mediaType};base64,${encodeBase64(bytes)}`
}

function escapeXml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;")
}

function formatByteSize(bytes: number): string {
  if (bytes < 1024) return `${String(bytes)} B`
  const kb = Math.round(bytes / 1024)
  return `${String(kb)} KB`
}

// ---------------------------------------------------------------------------
// PowerPoint (.pptx) fixture
// ---------------------------------------------------------------------------

const EMU_PER_PX = 9525
const emu = (px: number): number => Math.round(px * EMU_PER_PX)

type SlideTextBoxOptions = {
  readonly id: number
  readonly name: string
  readonly x: number
  readonly y: number
  readonly w: number
  readonly h: number
  readonly fill?: string
  readonly stroke?: string
  readonly radius?: boolean
  readonly paragraphs: ReadonlyArray<{
    readonly text: string
    readonly sizePt: number
    readonly color: string
    readonly bold?: boolean
    readonly align?: "l" | "ctr" | "r"
    readonly spaceAfterPt?: number
    readonly bullet?: boolean
  }>
}

function pptxTextBox(options: SlideTextBoxOptions): string {
  const fillXml = options.fill
    ? `<a:solidFill><a:srgbClr val="${options.fill}"/></a:solidFill>`
    : "<a:noFill/>"
  const strokeXml = options.stroke
    ? `<a:ln w="12700"><a:solidFill><a:srgbClr val="${options.stroke}"/></a:solidFill></a:ln>`
    : "<a:ln><a:noFill/></a:ln>"
  const geom = options.radius ? "roundRect" : "rect"
  const avLst = options.radius
    ? '<a:avLst><a:gd name="adj" fmla="val 6500"/></a:avLst>'
    : "<a:avLst/>"

  const paragraphsXml = options.paragraphs
    .map((paragraph) => {
      const algn = paragraph.align ? ` algn="${paragraph.align}"` : ""
      const marL = paragraph.bullet ? ' marL="285750" indent="-171450"' : ""
      const spcAft =
        paragraph.spaceAfterPt !== undefined
          ? `<a:spcAft><a:spcPts val="${String(Math.round(paragraph.spaceAfterPt * 100))}"/></a:spcAft>`
          : ""
      const bulletXml = paragraph.bullet
        ? '<a:buFont typeface="Arial"/><a:buChar char="•"/>'
        : "<a:buNone/>"
      const bold = paragraph.bold ? ' b="1"' : ""
      return `<a:p><a:pPr${algn}${marL}>${spcAft}${bulletXml}</a:pPr><a:r><a:rPr lang="en-US" sz="${String(Math.round(paragraph.sizePt * 100))}"${bold} dirty="0"><a:solidFill><a:srgbClr val="${paragraph.color}"/></a:solidFill><a:latin typeface="Calibri"/></a:rPr><a:t>${escapeXml(paragraph.text)}</a:t></a:r></a:p>`
    })
    .join("")

  return `<p:sp>
  <p:nvSpPr>
    <p:cNvPr id="${String(options.id)}" name="${escapeXml(options.name)}"/>
    <p:cNvSpPr/>
    <p:nvPr/>
  </p:nvSpPr>
  <p:spPr>
    <a:xfrm>
      <a:off x="${String(emu(options.x))}" y="${String(emu(options.y))}"/>
      <a:ext cx="${String(emu(options.w))}" cy="${String(emu(options.h))}"/>
    </a:xfrm>
    <a:prstGeom prst="${geom}">${avLst}</a:prstGeom>
    ${fillXml}
    ${strokeXml}
  </p:spPr>
  <p:txBody>
    <a:bodyPr wrap="square" lIns="137160" tIns="91440" rIns="137160" bIns="91440" anchor="t"/>
    <a:lstStyle/>
    ${paragraphsXml}
  </p:txBody>
</p:sp>`
}

function pptxRect(options: {
  readonly id: number
  readonly name: string
  readonly x: number
  readonly y: number
  readonly w: number
  readonly h: number
  readonly fill: string
  readonly radius?: boolean
}): string {
  const geom = options.radius ? "roundRect" : "rect"
  const avLst = options.radius
    ? '<a:avLst><a:gd name="adj" fmla="val 12000"/></a:avLst>'
    : "<a:avLst/>"
  return `<p:sp>
  <p:nvSpPr>
    <p:cNvPr id="${String(options.id)}" name="${escapeXml(options.name)}"/>
    <p:cNvSpPr/>
    <p:nvPr/>
  </p:nvSpPr>
  <p:spPr>
    <a:xfrm>
      <a:off x="${String(emu(options.x))}" y="${String(emu(options.y))}"/>
      <a:ext cx="${String(emu(options.w))}" cy="${String(emu(options.h))}"/>
    </a:xfrm>
    <a:prstGeom prst="${geom}">${avLst}</a:prstGeom>
    <a:solidFill><a:srgbClr val="${options.fill}"/></a:solidFill>
    <a:ln><a:noFill/></a:ln>
  </p:spPr>
  <p:txBody><a:bodyPr/><a:lstStyle/><a:p/></p:txBody>
</p:sp>`
}

function pptxTable(options: {
  readonly id: number
  readonly name: string
  readonly x: number
  readonly y: number
  readonly w: number
  readonly h: number
  readonly colWidths: ReadonlyArray<number>
  readonly rows: ReadonlyArray<ReadonlyArray<string>>
}): string {
  const gridCols = options.colWidths
    .map((width) => `<a:gridCol w="${String(emu(width))}"/>`)
    .join("")
  const rowHeight = Math.round(options.h / options.rows.length)

  const rowsXml = options.rows
    .map((cells, rowIndex) => {
      const isHeader = rowIndex === 0
      const bg = isHeader ? "1E2433" : rowIndex % 2 === 1 ? "FFFFFF" : "F5F6FA"
      const fg = isHeader ? "FFFFFF" : "1E2433"
      const bold = isHeader ? ' b="1"' : ""
      const cellsXml = cells
        .map(
          (cell) => `<a:tc>
        <a:txBody>
          <a:bodyPr anchor="ctr" lIns="114300" rIns="114300" tIns="68580" bIns="68580"/>
          <a:lstStyle/>
          <a:p><a:r><a:rPr lang="en-US" sz="${isHeader ? "1400" : "1300"}"${bold}><a:solidFill><a:srgbClr val="${fg}"/></a:solidFill><a:latin typeface="Calibri"/></a:rPr><a:t>${escapeXml(cell)}</a:t></a:r></a:p>
        </a:txBody>
        <a:tcPr>
          <a:lnL w="6350"><a:solidFill><a:srgbClr val="DCE0EA"/></a:solidFill></a:lnL>
          <a:lnR w="6350"><a:solidFill><a:srgbClr val="DCE0EA"/></a:solidFill></a:lnR>
          <a:lnT w="6350"><a:solidFill><a:srgbClr val="DCE0EA"/></a:solidFill></a:lnT>
          <a:lnB w="6350"><a:solidFill><a:srgbClr val="DCE0EA"/></a:solidFill></a:lnB>
          <a:solidFill><a:srgbClr val="${bg}"/></a:solidFill>
        </a:tcPr>
      </a:tc>`,
        )
        .join("")
      return `<a:tr h="${String(emu(rowHeight))}">${cellsXml}</a:tr>`
    })
    .join("")

  return `<p:graphicFrame>
  <p:nvGraphicFramePr>
    <p:cNvPr id="${String(options.id)}" name="${escapeXml(options.name)}"/>
    <p:cNvGraphicFramePr><a:graphicFrameLocks noGrp="1"/></p:cNvGraphicFramePr>
    <p:nvPr/>
  </p:nvGraphicFramePr>
  <p:xfrm>
    <a:off x="${String(emu(options.x))}" y="${String(emu(options.y))}"/>
    <a:ext cx="${String(emu(options.w))}" cy="${String(emu(options.h))}"/>
  </p:xfrm>
  <a:graphic>
    <a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/table">
      <a:tbl>
        <a:tblPr firstRow="1" bandRow="1"/>
        <a:tblGrid>${gridCols}</a:tblGrid>
        ${rowsXml}
      </a:tbl>
    </a:graphicData>
  </a:graphic>
</p:graphicFrame>`
}

function pptxSlideXml(options: {
  readonly background: string
  readonly elements: ReadonlyArray<string>
  readonly hidden?: boolean
}): string {
  const showAttr = options.hidden ? ' show="0"' : ""
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"${showAttr}>
  <p:cSld>
    <p:bg>
      <p:bgPr>
        <a:solidFill><a:srgbClr val="${options.background}"/></a:solidFill>
        <a:effectLst/>
      </p:bgPr>
    </p:bg>
    <p:spTree>
      <p:nvGrpSpPr>
        <p:cNvPr id="1" name=""/>
        <p:cNvGrpSpPr/>
        <p:nvPr/>
      </p:nvGrpSpPr>
      <p:grpSpPr>
        <a:xfrm>
          <a:off x="0" y="0"/>
          <a:ext cx="0" cy="0"/>
          <a:chOff x="0" y="0"/>
          <a:chExt cx="0" cy="0"/>
        </a:xfrm>
      </p:grpSpPr>
      ${options.elements.join("\n")}
    </p:spTree>
  </p:cSld>
  <p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr>
</p:sld>`
}

function pptxNotesXml(text: string): string {
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:notes xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">
  <p:cSld>
    <p:spTree>
      <p:nvGrpSpPr>
        <p:cNvPr id="1" name=""/>
        <p:cNvGrpSpPr/>
        <p:nvPr/>
      </p:nvGrpSpPr>
      <p:grpSpPr/>
      <p:sp>
        <p:nvSpPr>
          <p:cNvPr id="2" name="Notes Placeholder"/>
          <p:cNvSpPr><a:spLocks noGrp="1"/></p:cNvSpPr>
          <p:nvPr><p:ph type="body" idx="1"/></p:nvPr>
        </p:nvSpPr>
        <p:spPr/>
        <p:txBody>
          <a:bodyPr/>
          <a:lstStyle/>
          <a:p><a:r><a:rPr lang="en-US" sz="1200"/><a:t>${escapeXml(text)}</a:t></a:r></a:p>
        </p:txBody>
      </p:sp>
    </p:spTree>
  </p:cSld>
</p:notes>`
}

function buildPresentationFixture(): Uint8Array {
  const slides: ReadonlyArray<{
    readonly xml: string
    readonly notes?: string
  }> = [
    {
      notes:
        "Welcome everyone. Today we are reviewing the autumn client polish pass, focusing on document preview modals across PowerPoint, Word, and Excel attachments.",
      xml: pptxSlideXml({
        background: "131722",
        elements: [
          pptxRect({
            id: 2,
            name: "Accent Pill",
            x: 88,
            y: 120,
            w: 112,
            h: 10,
            fill: "8B7CF6",
            radius: true,
          }),
          pptxTextBox({
            id: 3,
            name: "Eyebrow",
            x: 84,
            y: 152,
            w: 640,
            h: 40,
            paragraphs: [
              {
                text: "OUTER 0.10 · CLIENT UI REVIEW",
                sizePt: 13,
                color: "A79BFF",
                bold: true,
              },
            ],
          }),
          pptxTextBox({
            id: 4,
            name: "Title",
            x: 84,
            y: 204,
            w: 980,
            h: 156,
            paragraphs: [
              {
                text: "Autumn Product Review",
                sizePt: 48,
                color: "F8FAFC",
                bold: true,
                spaceAfterPt: 14,
              },
              {
                text: "Document previews, Office modals, and calmer visual chrome",
                sizePt: 22,
                color: "CBD5E1",
              },
            ],
          }),
          pptxTextBox({
            id: 5,
            name: "Footer",
            x: 84,
            y: 590,
            w: 760,
            h: 48,
            paragraphs: [
              {
                text: "Design & Client Engineering  ·  October 2026",
                sizePt: 14,
                color: "94A3B8",
              },
            ],
          }),
        ],
      }),
    },
    {
      notes:
        "Key metrics from this week's pass: first-paint latency for slides and docs stays under 180 ms on desktop, with zero main-thread layout jank.",
      xml: pptxSlideXml({
        background: "F8F9FC",
        elements: [
          pptxTextBox({
            id: 2,
            name: "Header",
            x: 72,
            y: 52,
            w: 1120,
            h: 84,
            paragraphs: [
              {
                text: "Q4 Preview Performance",
                sizePt: 30,
                color: "131722",
                bold: true,
                spaceAfterPt: 4,
              },
              {
                text: "Off-main-thread WASM rendering keeps the workspace responsive while inspecting attachments",
                sizePt: 14,
                color: "525D73",
              },
            ],
          }),
          pptxTextBox({
            id: 3,
            name: "KPI 1",
            x: 72,
            y: 164,
            w: 356,
            h: 164,
            fill: "FFFFFF",
            stroke: "E2E6F0",
            radius: true,
            paragraphs: [
              {
                text: "FIRST SLIDE PAINT",
                sizePt: 11,
                color: "64748B",
                bold: true,
                spaceAfterPt: 10,
              },
              {
                text: "142 ms",
                sizePt: 36,
                color: "5B4CE6",
                bold: true,
                spaceAfterPt: 6,
              },
              {
                text: "Median cold worker decode",
                sizePt: 13,
                color: "525D73",
              },
            ],
          }),
          pptxTextBox({
            id: 4,
            name: "KPI 2",
            x: 462,
            y: 164,
            w: 356,
            h: 164,
            fill: "FFFFFF",
            stroke: "E2E6F0",
            radius: true,
            paragraphs: [
              {
                text: "SUPPORTED FORMATS",
                sizePt: 11,
                color: "64748B",
                bold: true,
                spaceAfterPt: 10,
              },
              {
                text: "6 types",
                sizePt: 36,
                color: "0F766E",
                bold: true,
                spaceAfterPt: 6,
              },
              {
                text: "PPTX, DOCX, XLSX, PDF, Diff, Code",
                sizePt: 13,
                color: "525D73",
              },
            ],
          }),
          pptxTextBox({
            id: 5,
            name: "KPI 3",
            x: 852,
            y: 164,
            w: 356,
            h: 164,
            fill: "FFFFFF",
            stroke: "E2E6F0",
            radius: true,
            paragraphs: [
              {
                text: "ZOOM RANGE",
                sizePt: 11,
                color: "64748B",
                bold: true,
                spaceAfterPt: 10,
              },
              {
                text: "50% – 300%",
                sizePt: 36,
                color: "B45309",
                bold: true,
                spaceAfterPt: 6,
              },
              {
                text: "Crisp HiDPI bitmap transfer",
                sizePt: 13,
                color: "525D73",
              },
            ],
          }),
          pptxTextBox({
            id: 6,
            name: "Key Takeaways",
            x: 72,
            y: 368,
            w: 1136,
            h: 270,
            fill: "FFFFFF",
            stroke: "E2E6F0",
            radius: true,
            paragraphs: [
              {
                text: "What to tighten in the modal chrome",
                sizePt: 18,
                color: "131722",
                bold: true,
                spaceAfterPt: 12,
              },
              {
                text: "Unify header height, spacing, and subtle dividers across PPTX, DOCX, XLSX, and PDF modals.",
                sizePt: 15,
                color: "334155",
                bullet: true,
                spaceAfterPt: 10,
              },
              {
                text: "Reduce stacked toolbars when slide navigation and zoom controls both appear.",
                sizePt: 15,
                color: "334155",
                bullet: true,
                spaceAfterPt: 10,
              },
              {
                text: "Make speaker notes scannable without competing with the slide frame itself.",
                sizePt: 15,
                color: "334155",
                bullet: true,
              },
            ],
          }),
        ],
      }),
    },
    {
      notes:
        "Use this matrix to compare modal proportions, toolbars, and keyboard shortcuts across every preview surface.",
      xml: pptxSlideXml({
        background: "FFFFFF",
        elements: [
          pptxTextBox({
            id: 2,
            name: "Header",
            x: 72,
            y: 52,
            w: 1120,
            h: 72,
            paragraphs: [
              {
                text: "Preview Modal Surface Matrix",
                sizePt: 30,
                color: "131722",
                bold: true,
              },
            ],
          }),
          pptxTable({
            id: 3,
            name: "Surface Table",
            x: 72,
            y: 154,
            w: 1136,
            h: 410,
            colWidths: [200, 290, 320, 326],
            rows: [
              [
                "Format",
                "Canvas & Framing",
                "Secondary Controls",
                "Open Polish Items",
              ],
              [
                "PowerPoint (.pptx)",
                "16:9 slide cards on scrollable stage",
                "Prev/Next subheader, slide count, notes",
                "Collapse duplicate bar, refine slide shadow",
              ],
              [
                "Word (.docx)",
                "Continuous paper pages + text layer",
                "Zoom controls, bookmark anchor jump",
                "Tighten top margin and page-gap rhythm",
              ],
              [
                "Excel (.xlsx)",
                "Virtualized grid + frozen header panes",
                "Sheet tabs, formula bar, cell copy",
                "Harmonize tab strip and corner borders",
              ],
              [
                "PDF (.pdf)",
                "Framed document viewport",
                "Native controls + download action",
                "Match header density with Office modal",
              ],
            ],
          }),
        ],
      }),
    },
    {
      xml: pptxSlideXml({
        background: "F8F9FC",
        elements: [
          pptxTextBox({
            id: 2,
            name: "Header",
            x: 72,
            y: 56,
            w: 1120,
            h: 80,
            paragraphs: [
              {
                text: "Next Steps Before Release",
                sizePt: 30,
                color: "131722",
                bold: true,
              },
            ],
          }),
          pptxTextBox({
            id: 3,
            name: "Left Column",
            x: 72,
            y: 168,
            w: 544,
            h: 430,
            fill: "FFFFFF",
            stroke: "E2E6F0",
            radius: true,
            paragraphs: [
              {
                text: "Visual Hierarchy",
                sizePt: 20,
                color: "5B4CE6",
                bold: true,
                spaceAfterPt: 14,
              },
              {
                text: "Check modal backdrop opacity in both light and dark themes.",
                sizePt: 15,
                color: "334155",
                bullet: true,
                spaceAfterPt: 12,
              },
              {
                text: "Align close, download, and zoom controls on one consistent baseline.",
                sizePt: 15,
                color: "334155",
                bullet: true,
                spaceAfterPt: 12,
              },
              {
                text: "Keep slide numbers legible without floating over bright artwork.",
                sizePt: 15,
                color: "334155",
                bullet: true,
              },
            ],
          }),
          pptxTextBox({
            id: 4,
            name: "Right Column",
            x: 664,
            y: 168,
            w: 544,
            h: 430,
            fill: "131722",
            radius: true,
            paragraphs: [
              {
                text: "Interaction Details",
                sizePt: 20,
                color: "A79BFF",
                bold: true,
                spaceAfterPt: 14,
              },
              {
                text: "Left / Right arrow keys move smoothly between slides.",
                sizePt: 15,
                color: "E2E8F0",
                bullet: true,
                spaceAfterPt: 12,
              },
              {
                text: "Escape dismisses cleanly with spring origin return.",
                sizePt: 15,
                color: "E2E8F0",
                bullet: true,
                spaceAfterPt: 12,
              },
              {
                text: "Narrow viewports stay usable with zero horizontal clipping.",
                sizePt: 15,
                color: "E2E8F0",
                bullet: true,
              },
            ],
          }),
        ],
      }),
    },
    {
      notes:
        "This slide is intentionally hidden in the deck metadata so we can verify the hidden-slide dimming overlay and footer label.",
      xml: pptxSlideXml({
        background: "FFFBEB",
        hidden: true,
        elements: [
          pptxTextBox({
            id: 2,
            name: "Appendix Title",
            x: 84,
            y: 220,
            w: 1080,
            h: 180,
            paragraphs: [
              {
                text: "Appendix: Hidden Slide Check",
                sizePt: 34,
                color: "78350F",
                bold: true,
                spaceAfterPt: 12,
              },
              {
                text: 'Marked show="0" in slide5.xml to test the hidden-slide mask and note footer in the presentation preview modal.',
                sizePt: 18,
                color: "92400E",
              },
            ],
          }),
        ],
      }),
    },
  ]

  const slideContentTypes = slides
    .map(
      (_, index) =>
        `  <Override PartName="/ppt/slides/slide${String(index + 1)}.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/>`,
    )
    .join("\n")

  const notesContentTypes = slides
    .flatMap((slide, index) =>
      slide.notes
        ? [
            `  <Override PartName="/ppt/notesSlides/notesSlide${String(index + 1)}.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.notesSlide+xml"/>`,
          ]
        : [],
    )
    .join("\n")

  const slideIdList = slides
    .map(
      (_, index) =>
        `    <p:sldId id="${String(256 + index)}" r:id="rId${String(index + 3)}"/>`,
    )
    .join("\n")

  const presentationRels = slides
    .map(
      (_, index) =>
        `  <Relationship Id="rId${String(index + 3)}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide${String(index + 1)}.xml"/>`,
    )
    .join("\n")

  const entries: Array<ZipEntry> = [
    {
      name: "[Content_Types].xml",
      content: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/>
  <Override PartName="/ppt/slideMasters/slideMaster1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slideMaster+xml"/>
  <Override PartName="/ppt/slideLayouts/slideLayout1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slideLayout+xml"/>
  <Override PartName="/ppt/theme/theme1.xml" ContentType="application/vnd.openxmlformats-officedocument.theme+xml"/>
${slideContentTypes}
${notesContentTypes}
</Types>`,
    },
    {
      name: "_rels/.rels",
      content: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="ppt/presentation.xml"/>
</Relationships>`,
    },
    {
      name: "ppt/presentation.xml",
      content: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:presentation xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">
  <p:sldMasterIdLst>
    <p:sldMasterId id="2147483648" r:id="rId1"/>
  </p:sldMasterIdLst>
  <p:sldIdLst>
${slideIdList}
  </p:sldIdLst>
  <p:sldSz cx="${String(emu(1280))}" cy="${String(emu(720))}" type="screen16x9"/>
  <p:notesSz cx="6858000" cy="9144000"/>
</p:presentation>`,
    },
    {
      name: "ppt/_rels/presentation.xml.rels",
      content: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideMaster" Target="slideMasters/slideMaster1.xml"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/theme" Target="theme/theme1.xml"/>
${presentationRels}
</Relationships>`,
    },
    {
      name: "ppt/theme/theme1.xml",
      content: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" name="Outer Fixture Theme">
  <a:themeElements>
    <a:clrScheme name="Outer">
      <a:dk1><a:srgbClr val="131722"/></a:dk1>
      <a:lt1><a:srgbClr val="FFFFFF"/></a:lt1>
      <a:dk2><a:srgbClr val="334155"/></a:dk2>
      <a:lt2><a:srgbClr val="F8F9FC"/></a:lt2>
      <a:accent1><a:srgbClr val="8B7CF6"/></a:accent1>
      <a:accent2><a:srgbClr val="0F766E"/></a:accent2>
      <a:accent3><a:srgbClr val="B45309"/></a:accent3>
      <a:accent4><a:srgbClr val="2563EB"/></a:accent4>
      <a:accent5><a:srgbClr val="DB2777"/></a:accent5>
      <a:accent6><a:srgbClr val="475569"/></a:accent6>
      <a:hlink><a:srgbClr val="5B4CE6"/></a:hlink>
      <a:folHlink><a:srgbClr val="7C3AED"/></a:folHlink>
    </a:clrScheme>
    <a:fontScheme name="Outer">
      <a:majorFont><a:latin typeface="Calibri"/><a:ea typeface=""/><a:cs typeface=""/></a:majorFont>
      <a:minorFont><a:latin typeface="Calibri"/><a:ea typeface=""/><a:cs typeface=""/></a:minorFont>
    </a:fontScheme>
    <a:fmtScheme name="Outer">
      <a:fillStyleLst><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:fillStyleLst>
      <a:lnStyleLst><a:ln w="9525"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln></a:lnStyleLst>
      <a:effectStyleLst><a:effectStyle><a:effectLst/></a:effectStyle></a:effectStyleLst>
      <a:bgFillStyleLst><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:bgFillStyleLst>
    </a:fmtScheme>
  </a:themeElements>
</a:theme>`,
    },
    {
      name: "ppt/slideMasters/slideMaster1.xml",
      content: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sldMaster xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">
  <p:cSld>
    <p:bg><p:bgPr><a:solidFill><a:srgbClr val="FFFFFF"/></a:solidFill><a:effectLst/></p:bgPr></p:bg>
    <p:spTree>
      <p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>
      <p:grpSpPr/>
    </p:spTree>
  </p:cSld>
  <p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"/>
  <p:sldLayoutIdLst><p:sldLayoutId id="2147483649" r:id="rId1"/></p:sldLayoutIdLst>
</p:sldMaster>`,
    },
    {
      name: "ppt/slideMasters/_rels/slideMaster1.xml.rels",
      content: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideLayout" Target="../slideLayouts/slideLayout1.xml"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/theme" Target="../theme/theme1.xml"/>
</Relationships>`,
    },
    {
      name: "ppt/slideLayouts/slideLayout1.xml",
      content: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sldLayout xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" type="blank">
  <p:cSld name="Blank">
    <p:spTree>
      <p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>
      <p:grpSpPr/>
    </p:spTree>
  </p:cSld>
  <p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr>
</p:sldLayout>`,
    },
    {
      name: "ppt/slideLayouts/_rels/slideLayout1.xml.rels",
      content: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideMaster" Target="../slideMasters/slideMaster1.xml"/>
</Relationships>`,
    },
  ]

  slides.forEach((slide, index) => {
    const number = index + 1
    entries.push({
      name: `ppt/slides/slide${String(number)}.xml`,
      content: slide.xml,
    })
    const noteRel = slide.notes
      ? `\n  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/notesSlide" Target="../notesSlides/notesSlide${String(number)}.xml"/>`
      : ""
    entries.push({
      name: `ppt/slides/_rels/slide${String(number)}.xml.rels`,
      content: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideLayout" Target="../slideLayouts/slideLayout1.xml"/>${noteRel}
</Relationships>`,
    })
    if (slide.notes) {
      entries.push({
        name: `ppt/notesSlides/notesSlide${String(number)}.xml`,
        content: pptxNotesXml(slide.notes),
      })
      entries.push({
        name: `ppt/notesSlides/_rels/notesSlide${String(number)}.xml.rels`,
        content: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="../slides/slide${String(number)}.xml"/>
</Relationships>`,
      })
    }
  })

  return buildStoredZip(entries)
}

// ---------------------------------------------------------------------------
// Word (.docx) fixture
// ---------------------------------------------------------------------------

function docxRun(
  text: string,
  options?: {
    readonly bold?: boolean
    readonly italic?: boolean
    readonly color?: string
    readonly sizeHalfPt?: number
  },
): string {
  const rPr = [
    options?.bold ? "<w:b/>" : "",
    options?.italic ? "<w:i/>" : "",
    options?.color ? `<w:color w:val="${options.color}"/>` : "",
    options?.sizeHalfPt !== undefined
      ? `<w:sz w:val="${String(options.sizeHalfPt)}"/>`
      : "",
  ]
    .filter(Boolean)
    .join("")
  return `<w:r>${rPr ? `<w:rPr>${rPr}</w:rPr>` : ""}<w:t xml:space="preserve">${escapeXml(text)}</w:t></w:r>`
}

function docxParagraph(
  content: string,
  options?: {
    readonly style?: string
    readonly numId?: number
    readonly spaceAfter?: number
    readonly spaceBefore?: number
    readonly shading?: string
    readonly leftBorder?: string
  },
): string {
  const pPr = [
    options?.style ? `<w:pStyle w:val="${options.style}"/>` : "",
    options?.numId !== undefined
      ? `<w:numPr><w:ilvl w:val="0"/><w:numId w:val="${String(options.numId)}"/></w:numPr>`
      : "",
    options?.spaceBefore !== undefined || options?.spaceAfter !== undefined
      ? `<w:spacing${options.spaceBefore !== undefined ? ` w:before="${String(options.spaceBefore)}"` : ""}${options.spaceAfter !== undefined ? ` w:after="${String(options.spaceAfter)}"` : ""}/>`
      : "",
    options?.shading
      ? `<w:shd w:val="clear" w:color="auto" w:fill="${options.shading}"/>`
      : "",
    options?.leftBorder
      ? `<w:pBdr><w:left w:val="single" w:sz="18" w:space="8" w:color="${options.leftBorder}"/></w:pBdr><w:ind w:left="240"/>`
      : "",
  ]
    .filter(Boolean)
    .join("")
  return `<w:p>${pPr ? `<w:pPr>${pPr}</w:pPr>` : ""}${content}</w:p>`
}

function docxTable(rows: ReadonlyArray<ReadonlyArray<string>>): string {
  const rowsXml = rows
    .map((cells, rowIndex) => {
      const isHeader = rowIndex === 0
      const fill = isHeader
        ? "1E2433"
        : rowIndex % 2 === 1
          ? "FFFFFF"
          : "F6F7FB"
      const color = isHeader ? "FFFFFF" : "1E2433"
      const cellsXml = cells
        .map(
          (cell) => `<w:tc>
          <w:tcPr>
            <w:tcW w:w="3120" w:type="dxa"/>
            <w:shd w:val="clear" w:color="auto" w:fill="${fill}"/>
            <w:tcMar>
              <w:top w:w="100" w:type="dxa"/>
              <w:bottom w:w="100" w:type="dxa"/>
              <w:left w:w="140" w:type="dxa"/>
              <w:right w:w="140" w:type="dxa"/>
            </w:tcMar>
          </w:tcPr>
          ${docxParagraph(docxRun(cell, { bold: isHeader, color, sizeHalfPt: 20 }), { spaceAfter: 0 })}
        </w:tc>`,
        )
        .join("")
      return `<w:tr>${cellsXml}</w:tr>`
    })
    .join("")

  return `<w:tbl>
    <w:tblPr>
      <w:tblW w:w="9360" w:type="dxa"/>
      <w:tblBorders>
        <w:top w:val="single" w:sz="4" w:space="0" w:color="D8DCE8"/>
        <w:bottom w:val="single" w:sz="4" w:space="0" w:color="D8DCE8"/>
        <w:left w:val="single" w:sz="4" w:space="0" w:color="D8DCE8"/>
        <w:right w:val="single" w:sz="4" w:space="0" w:color="D8DCE8"/>
        <w:insideH w:val="single" w:sz="4" w:space="0" w:color="E5E8F0"/>
        <w:insideV w:val="single" w:sz="4" w:space="0" w:color="E5E8F0"/>
      </w:tblBorders>
    </w:tblPr>
    ${rowsXml}
  </w:tbl>`
}

function buildWordFixture(): Uint8Array {
  const body = [
    docxParagraph(docxRun("Document Preview Modal Specification"), {
      style: "Title",
    }),
    docxParagraph(
      docxRun(
        "Outer Client UI · Design Notes & Acceptance Criteria · October 2026",
        { color: "64748B", sizeHalfPt: 21 },
      ),
      { spaceAfter: 240 },
    ),
    docxParagraph(
      docxRun("Summary: ", { bold: true, color: "5B4CE6" }) +
        docxRun(
          "Every attachment preview modal should feel like one cohesive family—quiet framing, crisp document typography, and controls that stay out of the way until needed.",
        ),
      { shading: "F4F2FE", leftBorder: "7C6BF2", spaceAfter: 240 },
    ),
    docxParagraph(docxRun("1. Goals for the Modal Cleanup"), {
      style: "Heading1",
    }),
    docxParagraph(
      docxRun(
        "Attachments span code files, unified diffs, PDFs, slide decks, Word documents, and spreadsheets. Today each preview introduces slightly different header density, toolbar borders, and surface contrast. This pass aligns all Office previews around a single calm layout language.",
      ),
    ),
    docxParagraph(
      docxRun(
        "Keep the header compact with filename, concise format metadata, and primary actions.",
      ),
      { numId: 1 },
    ),
    docxParagraph(
      docxRun(
        "Avoid double-stacked control bars when a document already exposes zoom or slide navigation.",
      ),
      { numId: 1 },
    ),
    docxParagraph(
      docxRun(
        "Preserve keyboard navigation, selectable text, and crisp HiDPI rendering at every zoom level.",
      ),
      { numId: 1, spaceAfter: 200 },
    ),
    docxParagraph(docxRun("2. Format Layout Guidelines"), {
      style: "Heading1",
    }),
    docxTable([
      ["Surface", "Stage Framing", "Primary Controls"],
      [
        "PowerPoint (.pptx)",
        "Centered 16:9 cards on neutral canvas",
        "Slide stepper, zoom, speaker notes",
      ],
      [
        "Word (.docx)",
        "Paper pages with soft elevation",
        "Zoom fit/scale, text selection",
      ],
      [
        "Excel (.xlsx)",
        "Edge-to-edge virtualized grid",
        "Sheet tabs, frozen headers, copy",
      ],
    ]),
    docxParagraph('<w:r><w:br w:type="page"/></w:r>', { spaceAfter: 0 }),
    docxParagraph(docxRun("3. Review Checklist"), {
      style: "Heading1",
    }),
    docxParagraph(
      docxRun(
        "Before shipping the updated modals, verify each item in both light and dark modes across desktop and narrow web viewports:",
      ),
    ),
    docxParagraph(
      docxRun(
        "Verify long filenames truncate gracefully without pushing the close button off-screen.",
      ),
      { numId: 2 },
    ),
    docxParagraph(
      docxRun(
        "Confirm Escape, ArrowLeft, and ArrowRight work immediately after opening the modal.",
      ),
      { numId: 2 },
    ),
    docxParagraph(
      docxRun(
        "Inspect slide speaker notes and hidden-slide overlays against both dark and light slides.",
      ),
      { numId: 2 },
    ),
    docxParagraph(
      docxRun(
        "Test copying multi-cell ranges and switching sheets in workbooks.",
      ),
      { numId: 2, spaceAfter: 240 },
    ),
    docxParagraph(docxRun("4. Open Questions"), {
      style: "Heading2",
    }),
    docxParagraph(
      docxRun(
        "Should speaker notes start collapsed on slides with long annotations, or remain visible beneath each slide card? ",
      ),
    ),
    docxParagraph(
      docxRun(
        "Should presentations support a dedicated single-slide stage mode in addition to continuous vertical scrolling?",
        { italic: true, color: "475569" },
      ),
    ),
  ].join("\n")

  return buildStoredZip([
    {
      name: "[Content_Types].xml",
      content: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
  <Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>
  <Override PartName="/word/numbering.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.numbering+xml"/>
</Types>`,
    },
    {
      name: "_rels/.rels",
      content: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>`,
    },
    {
      name: "word/_rels/document.xml.rels",
      content: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/numbering" Target="numbering.xml"/>
</Relationships>`,
    },
    {
      name: "word/styles.xml",
      content: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:docDefaults>
    <w:rPrDefault>
      <w:rPr>
        <w:rFonts w:ascii="Calibri" w:hAnsi="Calibri" w:cs="Calibri"/>
        <w:color w:val="1E293B"/>
        <w:sz w:val="22"/>
      </w:rPr>
    </w:rPrDefault>
    <w:pPrDefault>
      <w:pPr><w:spacing w:after="140" w:line="288" w:lineRule="auto"/></w:pPr>
    </w:pPrDefault>
  </w:docDefaults>
  <w:style w:type="paragraph" w:default="1" w:styleId="Normal">
    <w:name w:val="Normal"/>
  </w:style>
  <w:style w:type="paragraph" w:styleId="Title">
    <w:name w:val="Title"/>
    <w:basedOn w:val="Normal"/>
    <w:pPr><w:spacing w:before="0" w:after="100"/></w:pPr>
    <w:rPr><w:b/><w:color w:val="0F172A"/><w:sz w:val="48"/></w:rPr>
  </w:style>
  <w:style w:type="paragraph" w:styleId="Heading1">
    <w:name w:val="heading 1"/>
    <w:basedOn w:val="Normal"/>
    <w:pPr><w:spacing w:before="260" w:after="120"/></w:pPr>
    <w:rPr><w:b/><w:color w:val="1E2433"/><w:sz w:val="30"/></w:rPr>
  </w:style>
  <w:style w:type="paragraph" w:styleId="Heading2">
    <w:name w:val="heading 2"/>
    <w:basedOn w:val="Normal"/>
    <w:pPr><w:spacing w:before="220" w:after="100"/></w:pPr>
    <w:rPr><w:b/><w:color w:val="334155"/><w:sz w:val="25"/></w:rPr>
  </w:style>
</w:styles>`,
    },
    {
      name: "word/numbering.xml",
      content: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:numbering xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:abstractNum w:abstractNumId="0">
    <w:lvl w:ilvl="0">
      <w:start w:val="1"/>
      <w:numFmt w:val="bullet"/>
      <w:lvlText w:val="•"/>
      <w:lvlJc w:val="left"/>
      <w:pPr><w:ind w:left="540" w:hanging="260"/></w:pPr>
    </w:lvl>
  </w:abstractNum>
  <w:abstractNum w:abstractNumId="1">
    <w:lvl w:ilvl="0">
      <w:start w:val="1"/>
      <w:numFmt w:val="decimal"/>
      <w:lvlText w:val="%1."/>
      <w:lvlJc w:val="left"/>
      <w:pPr><w:ind w:left="540" w:hanging="260"/></w:pPr>
    </w:lvl>
  </w:abstractNum>
  <w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num>
  <w:num w:numId="2"><w:abstractNumId w:val="1"/></w:num>
</w:numbering>`,
    },
    {
      name: "word/document.xml",
      content: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body>
    ${body}
    <w:sectPr>
      <w:pgSz w:w="12240" w:h="15840"/>
      <w:pgMar w:top="1260" w:right="1440" w:bottom="1260" w:left="1440" w:header="720" w:footer="720" w:gutter="0"/>
    </w:sectPr>
  </w:body>
</w:document>`,
    },
  ])
}

// ---------------------------------------------------------------------------
// Excel (.xlsx) fixture
// ---------------------------------------------------------------------------

type SheetCell =
  | { readonly kind: "string"; readonly value: string; readonly style: number }
  | {
      readonly kind: "number"
      readonly value: number
      readonly style: number
      readonly formula?: string
    }

function columnLetter(index: number): string {
  return String.fromCharCode(65 + index)
}

function buildWorkbookFixture(): Uint8Array {
  const sharedStrings: Array<string> = []
  const stringIndex = new Map<string, number>()

  const intern = (value: string): number => {
    const existing = stringIndex.get(value)
    if (existing !== undefined) return existing
    const next = sharedStrings.length
    sharedStrings.push(value)
    stringIndex.set(value, next)
    return next
  }

  const str = (value: string, style = 0): SheetCell => ({
    kind: "string",
    value,
    style,
  })
  const num = (value: number, style: number, formula?: string): SheetCell => ({
    kind: "number",
    value,
    style,
    formula,
  })

  const buildSheetXml = (options: {
    readonly widths: ReadonlyArray<number>
    readonly rows: ReadonlyArray<ReadonlyArray<SheetCell>>
    readonly frozenRows?: number
    readonly active?: boolean
  }): string => {
    const colsXml = options.widths
      .map(
        (width, index) =>
          `<col min="${String(index + 1)}" max="${String(index + 1)}" width="${String(width)}" customWidth="1"/>`,
      )
      .join("")

    const rowsXml = options.rows
      .map((cells, rowIndex) => {
        const rowNumber = rowIndex + 1
        const height =
          rowIndex === 0
            ? ' ht="26" customHeight="1"'
            : ' ht="22" customHeight="1"'
        const cellsXml = cells
          .map((cell, colIndex) => {
            const ref = `${columnLetter(colIndex)}${String(rowNumber)}`
            if (cell.kind === "string") {
              const idx = intern(cell.value)
              return `<c r="${ref}" t="s" s="${String(cell.style)}"><v>${String(idx)}</v></c>`
            }
            const formulaXml = cell.formula
              ? `<f>${escapeXml(cell.formula)}</f>`
              : ""
            return `<c r="${ref}" s="${String(cell.style)}">${formulaXml}<v>${String(cell.value)}</v></c>`
          })
          .join("")
        return `<row r="${String(rowNumber)}"${height}>${cellsXml}</row>`
      })
      .join("")

    const paneXml = options.frozenRows
      ? `<pane ySplit="${String(options.frozenRows)}" topLeftCell="A${String(options.frozenRows + 1)}" activePane="bottomLeft" state="frozen"/>`
      : ""
    const tabSelected = options.active ? ' tabSelected="1"' : ""

    return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <sheetViews>
    <sheetView${tabSelected} workbookViewId="0">${paneXml}</sheetView>
  </sheetViews>
  <sheetFormatPr defaultRowHeight="20"/>
  <cols>${colsXml}</cols>
  <sheetData>${rowsXml}</sheetData>
</worksheet>`
  }

  // Style indices:
  // 0: normal text
  // 1: header (bold white on #1E2433)
  // 2: currency ($#,##0)
  // 3: signed variance (+$#,##0;-$#,##0;$0)
  // 4: percent (0.0%)
  // 5: total label (bold on #F3F4F8, top/bottom border)
  // 6: total currency
  // 7: total percent
  // 8: highlighted status cell (lavender fill)
  const summarySheetXml = buildSheetXml({
    active: true,
    frozenRows: 1,
    widths: [26, 15, 15, 15, 13, 34],
    rows: [
      [
        str("Category", 1),
        str("Q3 Actual", 1),
        str("Q4 Forecast", 1),
        str("Variance", 1),
        str("% Change", 1),
        str("Notes", 1),
      ],
      [
        str("Client UI & Design Systems", 0),
        num(48200, 2),
        num(52000, 2),
        num(3800, 3, "C2-B2"),
        num(3800 / 48200, 4, "D2/B2"),
        str("Modal polish & Office preview pass", 0),
      ],
      [
        str("Gateway & Runtime Packs", 0),
        num(64500, 2),
        num(61000, 2),
        num(-3500, 3, "C3-B3"),
        num(-3500 / 64500, 4, "D3/B3"),
        str("Cached VM pack reuse cuts CI spend", 0),
      ],
      [
        str("Cloud Sandboxes & Compute", 0),
        num(31400, 2),
        num(36800, 2),
        num(5400, 3, "C4-B4"),
        num(5400 / 31400, 4, "D4/B4"),
        str("Higher beta concurrency", 0),
      ],
      [
        str("Model Inference & Eval", 0),
        num(27900, 2),
        num(29500, 2),
        num(1600, 3, "C5-B5"),
        num(1600 / 27900, 4, "D5/B5"),
        str("Includes end-to-end verification suite", 0),
      ],
      [
        str("Observability & Tooling", 0),
        num(11800, 2),
        num(11400, 2),
        num(-400, 3, "C6-B6"),
        num(-400 / 11800, 4, "D6/B6"),
        str("Consolidated trace retention", 0),
      ],
      [
        str("Release Signing & Infra", 0),
        num(6200, 2),
        num(6800, 2),
        num(600, 3, "C7-B7"),
        num(600 / 6200, 4, "D7/B7"),
        str("Notarization & mirror bandwidth", 0),
      ],
      [
        str("Total", 5),
        num(190000, 6, "SUM(B2:B7)"),
        num(197500, 6, "SUM(C2:C7)"),
        num(7500, 6, "SUM(D2:D7)"),
        num(7500 / 190000, 7, "D8/B8"),
        str("Within Q4 operating envelope", 5),
      ],
    ],
  })

  const milestonesSheetXml = buildSheetXml({
    frozenRows: 1,
    widths: [30, 14, 15, 16, 14],
    rows: [
      [
        str("Milestone", 1),
        str("Owner", 1),
        str("Target", 1),
        str("Status", 1),
        str("Progress", 1),
      ],
      [
        str("Unify Office preview headers", 0),
        str("Design", 0),
        str("Oct 18", 0),
        str("In review", 8),
        num(0.85, 4),
      ],
      [
        str("PowerPoint speaker notes layout", 0),
        str("Client", 0),
        str("Oct 21", 0),
        str("In progress", 8),
        num(0.6, 4),
      ],
      [
        str("Spreadsheet tab strip contrast", 0),
        str("Client", 0),
        str("Oct 23", 0),
        str("Planned", 0),
        num(0.25, 4),
      ],
      [
        str("Word bookmark jump polish", 0),
        str("Client", 0),
        str("Oct 25", 0),
        str("Done", 0),
        num(1, 4),
      ],
      [
        str("Beta 0.10.0 release cut", 0),
        str("Release", 0),
        str("Oct 30", 0),
        str("On track", 8),
        num(0.7, 4),
      ],
    ],
  })

  const sharedStringsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="${String(sharedStrings.length)}" uniqueCount="${String(sharedStrings.length)}">
  ${sharedStrings.map((value) => `<si><t>${escapeXml(value)}</t></si>`).join("")}
</sst>`

  return buildStoredZip([
    {
      name: "[Content_Types].xml",
      content: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
  <Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>
  <Override PartName="/xl/sharedStrings.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sharedStrings+xml"/>
  <Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
  <Override PartName="/xl/worksheets/sheet2.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
</Types>`,
    },
    {
      name: "_rels/.rels",
      content: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>
</Relationships>`,
    },
    {
      name: "xl/workbook.xml",
      content: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <sheets>
    <sheet name="Summary" sheetId="1" r:id="rId1"/>
    <sheet name="Milestones" sheetId="2" r:id="rId2"/>
  </sheets>
</workbook>`,
    },
    {
      name: "xl/_rels/workbook.xml.rels",
      content: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet2.xml"/>
  <Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
  <Relationship Id="rId4" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/sharedStrings" Target="sharedStrings.xml"/>
</Relationships>`,
    },
    {
      name: "xl/styles.xml",
      content: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <numFmts count="3">
    <numFmt numFmtId="164" formatCode="$#,##0"/>
    <numFmt numFmtId="165" formatCode="+$#,##0;-$#,##0;$0"/>
    <numFmt numFmtId="166" formatCode="0.0%"/>
  </numFmts>
  <fonts count="3">
    <font><sz val="11"/><color rgb="FF1E293B"/><name val="Calibri"/></font>
    <font><b/><sz val="11"/><color rgb="FFFFFFFF"/><name val="Calibri"/></font>
    <font><b/><sz val="11"/><color rgb="FF0F172A"/><name val="Calibri"/></font>
  </fonts>
  <fills count="5">
    <fill><patternFill patternType="none"/></fill>
    <fill><patternFill patternType="gray125"/></fill>
    <fill><patternFill patternType="solid"><fgColor rgb="FF1E2433"/><bgColor indexed="64"/></patternFill></fill>
    <fill><patternFill patternType="solid"><fgColor rgb="FFF3F4F8"/><bgColor indexed="64"/></patternFill></fill>
    <fill><patternFill patternType="solid"><fgColor rgb="FFEFEBFD"/><bgColor indexed="64"/></patternFill></fill>
  </fills>
  <borders count="2">
    <border><left/><right/><top/><bottom/><diagonal/></border>
    <border>
      <left/><right/>
      <top style="thin"><color rgb="FFCBD5E1"/></top>
      <bottom style="double"><color rgb="FF94A3B8"/></bottom>
      <diagonal/>
    </border>
  </borders>
  <cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
  <cellXfs count="9">
    <xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"><alignment vertical="center"/></xf>
    <xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1" applyAlignment="1"><alignment vertical="center"/></xf>
    <xf numFmtId="164" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1" applyAlignment="1"><alignment horizontal="right" vertical="center"/></xf>
    <xf numFmtId="165" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1" applyAlignment="1"><alignment horizontal="right" vertical="center"/></xf>
    <xf numFmtId="166" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1" applyAlignment="1"><alignment horizontal="right" vertical="center"/></xf>
    <xf numFmtId="0" fontId="2" fillId="3" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment vertical="center"/></xf>
    <xf numFmtId="164" fontId="2" fillId="3" borderId="1" xfId="0" applyNumberFormat="1" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="right" vertical="center"/></xf>
    <xf numFmtId="166" fontId="2" fillId="3" borderId="1" xfId="0" applyNumberFormat="1" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="right" vertical="center"/></xf>
    <xf numFmtId="0" fontId="0" fillId="4" borderId="0" xfId="0" applyFill="1" applyAlignment="1"><alignment vertical="center"/></xf>
  </cellXfs>
</styleSheet>`,
    },
    {
      name: "xl/sharedStrings.xml",
      content: sharedStringsXml,
    },
    {
      name: "xl/worksheets/sheet1.xml",
      content: summarySheetXml,
    },
    {
      name: "xl/worksheets/sheet2.xml",
      content: milestonesSheetXml,
    },
  ])
}

export type OfficeFixtureDocument = {
  readonly id: string
  readonly name: string
  readonly description: string
  readonly document: {
    readonly mediaType: string
    readonly src: string
  }
}

export const OFFICE_FIXTURE_ATTACHMENTS: ReadonlyArray<OfficeFixtureDocument> =
  (() => {
    const pptxBytes = buildPresentationFixture()
    const docxBytes = buildWordFixture()
    const xlsxBytes = buildWorkbookFixture()

    return [
      {
        id: "office-pptx-review",
        name: "Autumn product review.pptx",
        description: `5 slides · ${formatByteSize(pptxBytes.byteLength)}`,
        document: {
          mediaType:
            "application/vnd.openxmlformats-officedocument.presentationml.presentation",
          src: toDataUrl(
            "application/vnd.openxmlformats-officedocument.presentationml.presentation",
            pptxBytes,
          ),
        },
      },
      {
        id: "office-docx-spec",
        name: "Design specification.docx",
        description: `2 pages · ${formatByteSize(docxBytes.byteLength)}`,
        document: {
          mediaType:
            "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
          src: toDataUrl(
            "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
            docxBytes,
          ),
        },
      },
      {
        id: "office-xlsx-budget",
        name: "Q4 budget & metrics.xlsx",
        description: `2 sheets · ${formatByteSize(xlsxBytes.byteLength)}`,
        document: {
          mediaType:
            "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
          src: toDataUrl(
            "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
            xlsxBytes,
          ),
        },
      },
    ]
  })()
