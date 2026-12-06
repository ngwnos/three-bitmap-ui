import * as THREE from 'three'
import type { GradientDef } from './gradient'
import { clamp, insetRect, intersectRect } from './element-geometry'
import {
  collectRichTextPlainText,
  createRichTextLayout,
  createTextLayout,
  resolveInheritedTextStyle,
  resolveRenderableTextStyle,
  type Rect,
  type ResolvedTextStyle,
  type RichTextLayout,
  type TextLayout,
} from './text-layout'
import type {
  BitmapUiColorLike,
  BitmapUiDebugColor,
  BitmapUiDitherMode,
  BitmapUiDocument,
  BitmapUiFieldType,
  BitmapUiFontAtlas,
  BitmapUiFrequencyAnalyzerColorMode,
  BitmapUiLength,
  BitmapUiNode,
  BitmapUiOverflow,
  BitmapUiPalette,
  BitmapUiTableCell,
  BitmapUiTableColumn,
  BitmapUiTableNode,
  BitmapUiTextAlign,
  BitmapUiTone,
} from './types'

export type RgbaByte = BitmapUiDebugColor

export type InternalFieldState = {
  readonly type: BitmapUiFieldType
  value: string
  placeholder: string
  maxLength: number | null
  caret: number
  preferredColumn: number | null
}

type ResolvedBaseNode = {
  readonly kind: BitmapUiNode['kind']
  readonly nodeId: string
  readonly zIndex: number
  readonly box: Rect
  readonly contentBox: Rect
  readonly backgroundColor: RgbaByte | null
  readonly borderColor: RgbaByte | null
  readonly borderWidth: number
  readonly clip: boolean
  readonly interactionId: string | null
  readonly interactionRole: string | null
  readonly interactionBox?: Rect
}

type ResolvedViewNode = ResolvedBaseNode & {
  readonly kind: 'view'
  readonly gradient: GradientDef | null
  readonly children: readonly ResolvedNode[]
}

type ResolvedTextNode = ResolvedBaseNode & {
  readonly kind: 'text'
  readonly text: string
  readonly font: BitmapUiFontAtlas
  readonly pixelScale: number
  readonly lineGap: number
  readonly textLayout: TextLayout
  readonly textAlign: BitmapUiTextAlign
  readonly textColor: RgbaByte
  readonly overflow: BitmapUiOverflow
  readonly scrollOffset: number
}

type ResolvedRichTextNode = ResolvedBaseNode & {
  readonly kind: 'richText'
  readonly text: string
  readonly lineGap: number
  readonly textAlign: BitmapUiTextAlign
  readonly richTextLayout: ResolvedRichTextLayout
  readonly overflow: BitmapUiOverflow
  readonly scrollOffset: number
}

type ResolvedRichTextFragment = {
  readonly text: string
  readonly x: number
  readonly width: number
  readonly font: BitmapUiFontAtlas
  readonly pixelScale: number
  readonly ascent: number
  readonly descent: number
  readonly textColor: RgbaByte
  readonly backgroundColor: RgbaByte | null
}

type ResolvedRichTextLine = {
  readonly width: number
  readonly ascent: number
  readonly descent: number
  readonly baseline: number
  readonly fragments: readonly ResolvedRichTextFragment[]
}

export type ResolvedRichTextLayout = {
  readonly lines: readonly ResolvedRichTextLine[]
  readonly contentWidth: number
  readonly contentHeight: number
}

export type ResolvedFieldNode = ResolvedBaseNode & {
  readonly kind: 'input' | 'textarea'
  readonly fieldId: string
  readonly fieldType: BitmapUiFieldType
  readonly font: BitmapUiFontAtlas
  readonly pixelScale: number
  readonly lineGap: number
  readonly textAlign: BitmapUiTextAlign
  readonly textColor: RgbaByte
  readonly placeholderColor: RgbaByte
  readonly caretColor: RgbaByte
  readonly valueLayout: TextLayout
  readonly renderLayout: TextLayout
  readonly showPlaceholder: boolean
}

type ResolvedSpacerNode = ResolvedBaseNode & {
  readonly kind: 'spacer'
}

type ResolvedRuleNode = ResolvedBaseNode & {
  readonly kind: 'rule'
  readonly orientation: 'horizontal' | 'vertical'
  readonly thickness: number
  readonly ruleColor: RgbaByte | null
}

type ResolvedTableNode = ResolvedBaseNode & {
  readonly kind: 'table'
  readonly columns: readonly {
    readonly id: string
    readonly width: number
    readonly textAlign: BitmapUiTextAlign
  }[]
  readonly rowCount: number
  readonly headerRowId: string | null
  readonly children: readonly ResolvedNode[]
}

export type ResolvedFrequencyAnalyzerNode = ResolvedBaseNode & {
  readonly kind: 'frequencyAnalyzer'
  readonly spectrum: ArrayLike<number> | null
  readonly getSpectrum: ((binCount: number) => ArrayLike<number>) | null
  readonly binWidth: number
  readonly gap: number
  readonly colorMode: BitmapUiFrequencyAnalyzerColorMode
  readonly gradientColors: readonly (readonly [number, number, number])[]
  readonly dither: BitmapUiDitherMode
  readonly minBarHeight: number
  readonly minMagnitude: number
}

export type ResolvedNode =
  | ResolvedViewNode
  | ResolvedTextNode
  | ResolvedRichTextNode
  | ResolvedFieldNode
  | ResolvedSpacerNode
  | ResolvedRuleNode
  | ResolvedTableNode
  | ResolvedFrequencyAnalyzerNode

type Measurement = { readonly width: number; readonly height: number }

type CachedMeasurement = {
  readonly availableWidth: number
  readonly availableHeight: number
  readonly style: ResolvedTextStyle
  readonly size: Measurement
}

type LayoutContext = {
  readonly fields: Map<string, InternalFieldState>
  readonly palette: BitmapUiPalette
  readonly fieldNodes: ResolvedFieldNode[]
  readonly interactionRoles: Map<string, string | null>
  readonly measurements: WeakMap<BitmapUiNode, CachedMeasurement[]>
  readonly textLayouts: WeakMap<BitmapUiFontAtlas, Map<string, TextLayout>>
}

const getTextLayout = (
  context: LayoutContext,
  text: string,
  wrap: boolean,
  availableWidth: number,
  font: BitmapUiFontAtlas,
  pixelScale: number,
  lineGap: number,
): TextLayout => {
  let layouts = context.textLayouts.get(font)
  if (!layouts) {
    layouts = new Map()
    context.textLayouts.set(font, layouts)
  }

  const key = pixelScale + ':' + lineGap + ':' + (wrap ? availableWidth : 'nowrap') + ':' + text
  const cached = layouts.get(key)
  if (cached) return cached
  const layout = createTextLayout(text, wrap, availableWidth, font, pixelScale, lineGap)
  layouts.set(key, layout)
  return layout
}

const resolveLength = (
  length: BitmapUiLength | undefined,
  contentSize: number,
  availableSize: number,
  minSize: number | undefined,
  maxSize: number | undefined,
): number => {
  const fallback = length === 'fill' ? availableSize : contentSize
  const explicit = typeof length === 'number' ? length : fallback
  const clampedMin = minSize ?? 0
  const clampedMax = maxSize ?? Number.POSITIVE_INFINITY
  return clamp(Math.round(explicit), Math.round(clampedMin), Math.round(clampedMax))
}

const colorLikeToLinearRgba = (value: BitmapUiColorLike, fallbackAlpha = 1): RgbaByte => {
  if (typeof value === 'object' && 'r' in value && 'g' in value && 'b' in value) {
    const alpha = clamp(('a' in value ? value.a : undefined) ?? fallbackAlpha, 0, 1)
    return {
      r: Math.round(clamp(value.r, 0, 1) * 255),
      g: Math.round(clamp(value.g, 0, 1) * 255),
      b: Math.round(clamp(value.b, 0, 1) * 255),
      a: Math.round(alpha * 255),
    }
  }

  const color = new THREE.Color(value as THREE.ColorRepresentation)
  color.convertSRGBToLinear()
  return {
    r: Math.round(clamp(color.r, 0, 1) * 255),
    g: Math.round(clamp(color.g, 0, 1) * 255),
    b: Math.round(clamp(color.b, 0, 1) * 255),
    a: Math.round(clamp(fallbackAlpha, 0, 1) * 255),
  }
}

const withAlpha = (color: RgbaByte, alpha: number): RgbaByte => {
  return {
    r: color.r,
    g: color.g,
    b: color.b,
    a: Math.round(clamp(alpha, 0, 1) * 255),
  }
}

const resolveToneColor = (
  tone: BitmapUiTone | undefined,
  explicitColor: BitmapUiColorLike | null | undefined,
  palette: BitmapUiPalette,
): RgbaByte => {
  if (explicitColor) return colorLikeToLinearRgba(explicitColor)
  if (tone === 'accent') return colorLikeToLinearRgba(palette.accentText)
  const normal = colorLikeToLinearRgba(palette.normalText)
  if (tone === 'dim') return withAlpha(normal, palette.dimOpacity)
  return normal
}

export const resolveDocumentBackgroundColor = (
  document: BitmapUiDocument,
  palette: BitmapUiPalette,
): RgbaByte => {
  if (document.backgroundColor !== undefined && document.backgroundColor !== null) {
    return colorLikeToLinearRgba(document.backgroundColor)
  }
  return colorLikeToLinearRgba(palette.background)
}

const getNodePadding = (node: BitmapUiNode): number => Math.max(0, Math.round(node.padding ?? 0))
const getNodeBorderWidth = (node: BitmapUiNode): number => Math.max(0, Math.round(node.borderWidth ?? 0))

const resolveRichTextLayoutColors = (
  layout: RichTextLayout,
  palette: BitmapUiPalette,
): ResolvedRichTextLayout => {
  return {
    lines: layout.lines.map((line) => ({
      width: line.width,
      ascent: line.ascent,
      descent: line.descent,
      baseline: line.baseline,
      fragments: line.fragments.map((fragment) => ({
        text: fragment.text,
        x: fragment.x,
        width: fragment.width,
        font: fragment.font,
        pixelScale: fragment.pixelScale,
        ascent: fragment.ascent,
        descent: fragment.descent,
        textColor: resolveToneColor(fragment.tone, fragment.color, palette),
        backgroundColor: fragment.backgroundColor ? colorLikeToLinearRgba(fragment.backgroundColor) : null,
      })),
    })),
    contentWidth: layout.contentWidth,
    contentHeight: layout.contentHeight,
  }
}

const resolveTableColumnTextStyle = (
  inheritedTextStyle: ResolvedTextStyle,
  column: BitmapUiTableColumn,
): ResolvedTextStyle => {
  const style = resolveInheritedTextStyle(inheritedTextStyle, column.textStyle)
  return column.textAlign ? { ...style, textAlign: column.textAlign } : style
}

const resolveTableCellTextStyle = (
  inheritedTextStyle: ResolvedTextStyle,
  column: BitmapUiTableColumn,
  cell: BitmapUiTableCell | undefined,
): ResolvedTextStyle => {
  let style = resolveTableColumnTextStyle(inheritedTextStyle, column)
  if (!cell) return style
  style = resolveInheritedTextStyle(style, cell.textStyle)
  if (cell.textAlign !== undefined) style = { ...style, textAlign: cell.textAlign }
  if (cell.tone !== undefined) style = { ...style, tone: cell.tone }
  if (cell.color !== undefined) style = { ...style, color: cell.color }
  return style
}

type TableCellMeasurement = {
  readonly columnId: string
  readonly textAlign: BitmapUiTextAlign
  readonly textColor: RgbaByte
  readonly font: BitmapUiFontAtlas
  readonly pixelScale: number
  readonly lineGap: number
  readonly contentKind: 'text' | 'richText' | 'empty'
  readonly text: string
  readonly textLayout: TextLayout | null
  readonly richTextLayout: ResolvedRichTextLayout | null
  readonly backgroundColor: RgbaByte | null
  readonly borderColor: RgbaByte | null
  readonly width: number
  readonly height: number
}

type TableRowMeasurement = {
  readonly id: string
  readonly cells: readonly TableCellMeasurement[]
  readonly height: number
  readonly backgroundColor: RgbaByte | null
  readonly borderColor: RgbaByte | null
}

type TableMeasurement = {
  readonly columns: readonly {
    readonly id: string
    readonly width: number
    readonly textAlign: BitmapUiTextAlign
  }[]
  readonly headerRowId: string | null
  readonly rows: readonly TableRowMeasurement[]
  readonly contentWidth: number
  readonly contentHeight: number
}

const measureTableContent = (
  node: BitmapUiTableNode,
  availableWidth: number,
  _availableHeight: number,
  inheritedTextStyle: ResolvedTextStyle,
  context: LayoutContext,
): TableMeasurement => {
  const { palette } = context
  const columnGap = Math.max(0, Math.round(node.columnGap ?? 1))
  const rowGap = Math.max(0, Math.round(node.rowGap ?? 1))
  const rows = node.headerRow ? [node.headerRow, ...node.rows] : [...node.rows]
  const intrinsicWidths = new Map<string, number>()

  const measureIntrinsicCellWidth = (column: BitmapUiTableColumn, cell: BitmapUiTableCell | undefined): number => {
    const style = resolveTableCellTextStyle(inheritedTextStyle, column, cell)
    if (cell?.runs && cell.runs.length > 0) {
      return createRichTextLayout(cell.runs, false, Number.POSITIVE_INFINITY, style).contentWidth
    }
    const text = cell?.text ?? ''
    return getTextLayout(context, text, false, Number.POSITIVE_INFINITY, style.font, style.pixelScale, style.lineGap).contentWidth
  }

  for (const column of node.columns) {
    let intrinsicWidth = 0
    for (const row of rows) {
      intrinsicWidth = Math.max(intrinsicWidth, measureIntrinsicCellWidth(column, row.cells[column.id]))
    }
    intrinsicWidths.set(column.id, intrinsicWidth)
  }

  const gapWidth = Math.max(0, node.columns.length - 1) * columnGap
  const fixedWidth = node.columns.reduce((sum, column) => {
    if (typeof column.width === 'number') return sum + Math.round(column.width)
    if (column.width === 'fill') return sum
    const intrinsic = intrinsicWidths.get(column.id) ?? 0
    return sum + resolveLength('content', intrinsic, intrinsic, column.minWidth, column.maxWidth)
  }, 0)
  const fillColumns = node.columns.filter((column) => column.width === 'fill')
  const finiteWidth = Number.isFinite(availableWidth)
  const remainingWidth = finiteWidth
    ? Math.max(0, availableWidth - fixedWidth - gapWidth)
    : 0
  const fillWidth = fillColumns.length > 0
    ? Math.floor(remainingWidth / fillColumns.length)
    : 0
  const fillRemainder = fillColumns.length > 0
    ? remainingWidth - fillWidth * fillColumns.length
    : 0

  const resolvedColumns = node.columns.map((column, index) => {
    let width = 0
    if (typeof column.width === 'number') {
      width = Math.round(column.width)
    } else if (column.width === 'fill') {
      const fillIndex = fillColumns.findIndex((candidate) => candidate.id === column.id)
      width = fillWidth + (fillIndex >= 0 && fillIndex < fillRemainder ? 1 : 0)
      if (!finiteWidth) {
        width = intrinsicWidths.get(column.id) ?? 0
      }
    } else {
      width = intrinsicWidths.get(column.id) ?? 0
    }
    width = resolveLength(width, width, width, column.minWidth, column.maxWidth)
    return {
      id: column.id,
      width,
      textAlign: column.textAlign ?? 'start',
      index,
    }
  })

  const measuredRows = rows.map((row) => {
    const cells = resolvedColumns.map((column) => {
      const cell = row.cells[column.id]
      const textStyle = resolveTableCellTextStyle(inheritedTextStyle, node.columns[column.index]!, cell)
      const textAlign = cell?.textAlign ?? column.textAlign
      const backgroundColor = cell?.backgroundColor ? colorLikeToLinearRgba(cell.backgroundColor) : null
      const borderColor = cell?.borderColor ? colorLikeToLinearRgba(cell.borderColor) : null
      if (cell?.runs && cell.runs.length > 0) {
        const richTextLayout = resolveRichTextLayoutColors(
          createRichTextLayout(cell.runs, Boolean(cell.wrap), column.width, textStyle),
          palette,
        )
        return {
          columnId: column.id,
          textAlign,
          textColor: resolveToneColor(textStyle.tone, textStyle.color, palette),
          font: textStyle.font,
          pixelScale: textStyle.pixelScale,
          lineGap: textStyle.lineGap,
          contentKind: 'richText',
          text: collectRichTextPlainText(cell.runs),
          textLayout: null,
          richTextLayout,
          backgroundColor,
          borderColor,
          width: column.width,
          height: richTextLayout.contentHeight,
        } satisfies TableCellMeasurement
      }
      const text = cell?.text ?? ''
      const textLayout = getTextLayout(
        context,
        text,
        Boolean(cell?.wrap),
        cell?.wrap ? column.width : Number.POSITIVE_INFINITY,
        textStyle.font,
        textStyle.pixelScale,
        textStyle.lineGap,
      )
      return {
        columnId: column.id,
        textAlign,
        textColor: resolveToneColor(textStyle.tone, textStyle.color, palette),
        font: textStyle.font,
        pixelScale: textStyle.pixelScale,
        lineGap: textStyle.lineGap,
        contentKind: text.length > 0 ? 'text' : 'empty',
        text,
        textLayout,
        richTextLayout: null,
        backgroundColor,
        borderColor,
        width: column.width,
        height: textLayout.contentHeight,
      } satisfies TableCellMeasurement
    })

    const intrinsicHeight = cells.reduce((maxValue, cell) => Math.max(maxValue, cell.height), 0)
    const resolvedHeight = resolveLength(
      row.height,
      intrinsicHeight,
      intrinsicHeight,
      undefined,
      undefined,
    )
    return {
      id: row.id,
      cells,
      height: resolvedHeight,
      backgroundColor: row.backgroundColor ? colorLikeToLinearRgba(row.backgroundColor) : null,
      borderColor: row.borderColor ? colorLikeToLinearRgba(row.borderColor) : null,
    } satisfies TableRowMeasurement
  })

  const contentWidth = resolvedColumns.reduce((sum, column) => sum + column.width, 0) + gapWidth
  const contentHeight = measuredRows.reduce((sum, row) => sum + row.height, 0) + Math.max(0, measuredRows.length - 1) * rowGap

  return {
    columns: resolvedColumns.map(({ id, width, textAlign }) => ({ id, width, textAlign })),
    headerRowId: node.headerRow?.id ?? null,
    rows: measuredRows,
    contentWidth,
    contentHeight,
  }
}

const allocateFlexLengths = (remainingMain: number, flexValues: readonly number[]): readonly number[] => {
  const totalFlex = flexValues.reduce((sum, value) => sum + value, 0)
  if (totalFlex <= 0) return flexValues.map(() => 0)
  const base = flexValues.map((flex) => Math.floor((remainingMain * flex) / totalFlex))
  let remainder = remainingMain - base.reduce((sum, value) => sum + value, 0)
  const order = flexValues
    .map((flex, index) => ({
      index,
      fraction: (remainingMain * flex) / totalFlex - base[index]!,
    }))
    .sort((left, right) => {
      if (right.fraction !== left.fraction) return right.fraction - left.fraction
      return left.index - right.index
    })
  for (const entry of order) {
    if (remainder <= 0) break
    base[entry.index] = (base[entry.index] ?? 0) + 1
    remainder -= 1
  }
  return base
}

const measureNode = (
  node: BitmapUiNode,
  availableWidth: number,
  availableHeight: number,
  context: LayoutContext,
  style: ResolvedTextStyle,
): Measurement => {
  const measurements = context.measurements.get(node)
  const cached = measurements?.find((entry) =>
    entry.availableWidth === availableWidth && entry.availableHeight === availableHeight
    && entry.style.font === style.font && entry.style.pixelScale === style.pixelScale
    && entry.style.lineGap === style.lineGap && entry.style.textAlign === style.textAlign
    && entry.style.tone === style.tone && entry.style.color === style.color,
  )
  if (cached) return cached.size

  const size = measureNodeContents(node, availableWidth, availableHeight, context, style)
  const entry = { availableWidth, availableHeight, style, size }
  if (measurements) measurements.push(entry)
  else context.measurements.set(node, [entry])
  return size
}

const measureNodeContents = (
  node: BitmapUiNode,
  availableWidth: number,
  availableHeight: number,
  context: LayoutContext,
  inheritedTextStyle: ResolvedTextStyle,
): Measurement => {
  const borderWidth = getNodeBorderWidth(node)
  const padding = getNodePadding(node)
  const inset = borderWidth + padding
  const innerAvailableWidth = Math.max(0, availableWidth - inset * 2)
  const innerAvailableHeight = Math.max(0, availableHeight - inset * 2)
  const nextInheritedTextStyle = resolveInheritedTextStyle(inheritedTextStyle, node.textStyle)

  switch (node.kind) {
    case 'text': {
      const textStyle = resolveRenderableTextStyle(node, nextInheritedTextStyle)
      const textLayout = getTextLayout(
        context,
        node.text,
        Boolean(node.wrap),
        node.wrap ? innerAvailableWidth : Number.POSITIVE_INFINITY,
        textStyle.font,
        textStyle.pixelScale,
        textStyle.lineGap,
      )
      return {
        width: resolveLength(node.width, textLayout.contentWidth + inset * 2, availableWidth, node.minWidth, node.maxWidth),
        height: resolveLength(node.height, textLayout.contentHeight + inset * 2, availableHeight, node.minHeight, node.maxHeight),
      }
    }
    case 'richText': {
      const textStyle = resolveRenderableTextStyle(node, nextInheritedTextStyle)
      const richTextLayout = createRichTextLayout(
        node.runs,
        Boolean(node.wrap),
        node.wrap ? innerAvailableWidth : Number.POSITIVE_INFINITY,
        textStyle,
      )
      return {
        width: resolveLength(node.width, richTextLayout.contentWidth + inset * 2, availableWidth, node.minWidth, node.maxWidth),
        height: resolveLength(node.height, richTextLayout.contentHeight + inset * 2, availableHeight, node.minHeight, node.maxHeight),
      }
    }
    case 'input':
    case 'textarea': {
      const textStyle = resolveRenderableTextStyle(node, nextInheritedTextStyle)
      const field = context.fields.get(node.fieldId)
      const placeholder = field?.placeholder ?? ''
      const renderText = field && field.value.length > 0 ? field.value : placeholder
      const textLayout = getTextLayout(
        context,
        renderText,
        node.kind === 'textarea',
        node.kind === 'textarea' ? innerAvailableWidth : Number.POSITIVE_INFINITY,
        textStyle.font,
        textStyle.pixelScale,
        textStyle.lineGap,
      )
      const minimumWidth = node.kind === 'textarea'
        ? textStyle.font.advanceWidth * textStyle.pixelScale * 18
        : textStyle.font.advanceWidth * textStyle.pixelScale * 12
      const minimumHeight = node.kind === 'textarea'
        ? textStyle.font.cellHeight * textStyle.pixelScale * 4
        : textStyle.font.cellHeight * textStyle.pixelScale
      return {
        width: resolveLength(
          node.width,
          Math.max(textLayout.contentWidth, minimumWidth) + inset * 2,
          availableWidth,
          node.minWidth,
          node.maxWidth,
        ),
        height: resolveLength(
          node.height,
          Math.max(textLayout.contentHeight, minimumHeight) + inset * 2,
          availableHeight,
          node.minHeight,
          node.maxHeight,
        ),
      }
    }
    case 'spacer':
      return {
        width: resolveLength(node.width, 0, availableWidth, node.minWidth, node.maxWidth),
        height: resolveLength(node.height, 0, availableHeight, node.minHeight, node.maxHeight),
      }
    case 'rule': {
      const thickness = Math.max(1, Math.round(node.thickness ?? 1))
      const contentWidth = node.orientation === 'vertical' ? thickness : Number.isFinite(innerAvailableWidth) ? innerAvailableWidth : thickness
      const contentHeight = node.orientation === 'vertical' ? (Number.isFinite(innerAvailableHeight) ? innerAvailableHeight : thickness) : thickness
      return {
        width: resolveLength(node.width, contentWidth + inset * 2, availableWidth, node.minWidth, node.maxWidth),
        height: resolveLength(node.height, contentHeight + inset * 2, availableHeight, node.minHeight, node.maxHeight),
      }
    }
    case 'frequencyAnalyzer':
      return {
        width: resolveLength(node.width, inset * 2, availableWidth, node.minWidth, node.maxWidth),
        height: resolveLength(node.height, inset * 2, availableHeight, node.minHeight, node.maxHeight),
      }
    case 'table': {
      const table = measureTableContent(node, innerAvailableWidth, innerAvailableHeight, nextInheritedTextStyle, context)
      return {
        width: resolveLength(node.width, table.contentWidth + inset * 2, availableWidth, node.minWidth, node.maxWidth),
        height: resolveLength(node.height, table.contentHeight + inset * 2, availableHeight, node.minHeight, node.maxHeight),
      }
    }
    case 'view': {
      const gap = Math.max(0, Math.round(node.gap ?? 0))
      const flowChildren = node.children.filter((child) => child.position !== 'absolute')
      const flowMeasurements = flowChildren.map((child) =>
        measureNode(
          child,
          node.direction === 'column' ? innerAvailableWidth : Number.POSITIVE_INFINITY,
          node.direction === 'row' ? innerAvailableHeight : Number.POSITIVE_INFINITY,
          context,
          nextInheritedTextStyle,
        ),
      )
      const flowWidth =
        node.direction === 'column'
          ? flowMeasurements.reduce((maxValue, child) => Math.max(maxValue, child.width), 0)
          : flowMeasurements.reduce((sum, child) => sum + child.width, 0) + Math.max(0, flowMeasurements.length - 1) * gap
      const flowHeight =
        node.direction === 'column'
          ? flowMeasurements.reduce((sum, child) => sum + child.height, 0) + Math.max(0, flowMeasurements.length - 1) * gap
          : flowMeasurements.reduce((maxValue, child) => Math.max(maxValue, child.height), 0)
      let absoluteWidth = 0
      let absoluteHeight = 0
      for (const child of node.children) {
        if (child.position !== 'absolute') continue
        const childX = Math.max(0, Math.round(child.x ?? 0))
        const childY = Math.max(0, Math.round(child.y ?? 0))
        const measurement = measureNode(
          child,
          Math.max(0, innerAvailableWidth - childX),
          Math.max(0, innerAvailableHeight - childY),
          context,
          nextInheritedTextStyle,
        )
        absoluteWidth = Math.max(absoluteWidth, childX + measurement.width)
        absoluteHeight = Math.max(absoluteHeight, childY + measurement.height)
      }
      const contentWidth = Math.max(flowWidth, absoluteWidth)
      const contentHeight = Math.max(flowHeight, absoluteHeight)
      return {
        width: resolveLength(node.width, contentWidth + inset * 2, availableWidth, node.minWidth, node.maxWidth),
        height: resolveLength(node.height, contentHeight + inset * 2, availableHeight, node.minHeight, node.maxHeight),
      }
    }
  }
}

const resolveFieldBackground = (node: BitmapUiNode, palette: BitmapUiPalette): RgbaByte | null => {
  if ('backgroundColor' in node && node.backgroundColor !== undefined && node.backgroundColor !== null) {
    return colorLikeToLinearRgba(node.backgroundColor)
  }
  if (node.kind === 'input' || node.kind === 'textarea') {
    return colorLikeToLinearRgba(palette.inputFill)
  }
  return null
}

const createResolvedTableChildren = (
  node: BitmapUiTableNode,
  contentBox: Rect,
  measurement: TableMeasurement,
): readonly ResolvedNode[] => {
  const columnGap = Math.max(0, Math.round(node.columnGap ?? 1))
  const rowGap = Math.max(0, Math.round(node.rowGap ?? 1))
  const children: ResolvedNode[] = []
  let rowY = contentBox.y

  for (const row of measurement.rows) {
    let columnX = contentBox.x
    for (const cell of row.cells) {
      const cellBox = { x: columnX, y: rowY, width: cell.width, height: row.height }
      const cellBorderWidth = cell.borderColor || row.borderColor ? 1 : 0
      const cellContentBox = insetRect(cellBox, cellBorderWidth)
      const cellBackgroundColor = cell.backgroundColor ?? row.backgroundColor
      const cellBorderColor = cell.borderColor ?? row.borderColor
      const nodeId = `${node.id}:${row.id}:${cell.columnId}`

      if (cell.contentKind === 'richText' && cell.richTextLayout) {
        children.push({
          kind: 'richText',
          nodeId,
          zIndex: 0,
          box: cellBox,
          contentBox: cellContentBox,
          backgroundColor: cellBackgroundColor,
          borderColor: cellBorderColor,
          borderWidth: cellBorderWidth,
          clip: true,
          interactionId: null,
          interactionRole: null,
          text: cell.text,
          lineGap: cell.lineGap,
          textAlign: cell.textAlign,
          richTextLayout: cell.richTextLayout,
          overflow: 'visible',
          scrollOffset: 0,
        })
      } else if (cell.contentKind === 'text' && cell.textLayout) {
        children.push({
          kind: 'text',
          nodeId,
          zIndex: 0,
          box: cellBox,
          contentBox: cellContentBox,
          backgroundColor: cellBackgroundColor,
          borderColor: cellBorderColor,
          borderWidth: cellBorderWidth,
          clip: true,
          interactionId: null,
          interactionRole: null,
          text: cell.text,
          font: cell.font,
          pixelScale: cell.pixelScale,
          lineGap: cell.lineGap,
          textLayout: cell.textLayout,
          textAlign: cell.textAlign,
          textColor: cell.textColor,
          overflow: 'visible',
          scrollOffset: 0,
        })
      } else {
        children.push({
          kind: 'view',
          nodeId,
          zIndex: 0,
          box: cellBox,
          contentBox: cellContentBox,
          backgroundColor: cellBackgroundColor,
          borderColor: cellBorderColor,
          borderWidth: cellBorderWidth,
          clip: true,
          interactionId: null,
          interactionRole: null,
          gradient: null,
          children: [],
        })
      }
      columnX += cell.width + columnGap
    }
    rowY += row.height + rowGap
  }

  return children
}

const resolveFieldBorder = (node: BitmapUiNode, palette: BitmapUiPalette): RgbaByte | null => {
  if ('borderColor' in node && node.borderColor !== undefined && node.borderColor !== null) {
    return colorLikeToLinearRgba(node.borderColor)
  }
  if (node.kind === 'input' || node.kind === 'textarea') {
    return colorLikeToLinearRgba(palette.inputBorder)
  }
  return null
}

const layoutNode = (
  node: BitmapUiNode,
  box: Rect,
  context: LayoutContext,
  inheritedTextStyle: ResolvedTextStyle,
): ResolvedNode => {
  const { palette } = context
  const borderWidth = getNodeBorderWidth(node)
  const padding = getNodePadding(node)
  const contentBox = insetRect(box, borderWidth + padding)
  const backgroundColor = resolveFieldBackground(node, palette)
  const borderColor = resolveFieldBorder(node, palette)
  const hasScroll = node.kind === 'view' && (typeof node.scrollX === 'number' || typeof node.scrollY === 'number')
  const clip = Boolean(node.clip || hasScroll || node.kind === 'input' || node.kind === 'textarea')
  const nextInheritedTextStyle = resolveInheritedTextStyle(inheritedTextStyle, node.textStyle)
  const interactionId = node.interaction?.id?.trim() || null
  const interactionRole = node.interaction?.role?.trim() || null
  if (interactionId && !context.interactionRoles.has(interactionId)) {
    context.interactionRoles.set(interactionId, interactionRole)
  }
  const base = {
    nodeId: node.id,
    zIndex: Math.round(node.zIndex ?? 0),
    box,
    contentBox,
    backgroundColor,
    borderColor,
    borderWidth,
    clip,
    interactionId,
    interactionRole,
    interactionBox: interactionId ? (node.interaction?.bounds === 'content' ? contentBox : box) : undefined,
  }

  if (node.kind === 'view') {
    const scrollX = Math.round(node.scrollX ?? 0)
    const scrollY = Math.round(node.scrollY ?? 0)
    const scrolledContentBox = {
      x: contentBox.x - scrollX,
      y: contentBox.y - scrollY,
      width: contentBox.width,
      height: contentBox.height,
    }
    const gap = Math.max(0, Math.round(node.gap ?? 0))
    const align = node.align ?? 'start'
    const justify = node.justify ?? 'start'
    const flowChildren = node.children.filter((child) => child.position !== 'absolute')
    const flowMeasurements = flowChildren.map((child) =>
      measureNode(
        child,
        node.direction === 'column' ? scrolledContentBox.width : Number.POSITIVE_INFINITY,
        node.direction === 'row' ? scrolledContentBox.height : Number.POSITIVE_INFINITY,
        context,
        nextInheritedTextStyle,
      ),
    )
    const flowMeasurementById = new Map(flowChildren.map((child, index) => [child.id, flowMeasurements[index]!]))
    const flowIndexById = new Map(flowChildren.map((child, index) => [child.id, index]))
    const flexValues = flowChildren.map((child) => {
      if (child.kind === 'spacer') return Math.max(0, child.flex ?? 1)
      const mainLength = node.direction === 'column' ? child.height : child.width
      return mainLength === 'fill' ? 1 : 0
    })
    const totalFlex = flexValues.reduce((sum, value) => sum + value, 0)
    const fixedMain = flowMeasurements.reduce((sum, measurement, index) => {
      const child = flowChildren[index]
      if (!child) return sum
      if ((flexValues[index] ?? 0) > 0) return sum
      return sum + (node.direction === 'column' ? measurement.height : measurement.width)
    }, 0)
    const availableMain = node.direction === 'column' ? scrolledContentBox.height : scrolledContentBox.width
    const availableCross = node.direction === 'column' ? scrolledContentBox.width : scrolledContentBox.height
    const remainingMain = Math.max(0, availableMain - fixedMain - Math.max(0, flowChildren.length - 1) * gap)
    const flexAllocations = allocateFlexLengths(remainingMain, flexValues)
    const intrinsicMain = fixedMain + Math.max(0, flowChildren.length - 1) * gap
    let cursor = node.direction === 'column' ? scrolledContentBox.y : scrolledContentBox.x
    if (totalFlex <= 0 && justify === 'center') {
      cursor += Math.round((availableMain - intrinsicMain) * 0.5)
    } else if (totalFlex <= 0 && justify === 'end') {
      cursor += Math.max(0, availableMain - intrinsicMain)
    }

    const children = node.children.map((child) => {
      if (child.position === 'absolute') {
        const childLocalX = Math.max(0, Math.round(child.x ?? 0))
        const childLocalY = Math.max(0, Math.round(child.y ?? 0))
        const measurement = measureNode(
          child,
          Math.max(0, scrolledContentBox.width - childLocalX),
          Math.max(0, scrolledContentBox.height - childLocalY),
          context,
          nextInheritedTextStyle,
        )
        return layoutNode(
          child,
          {
            x: scrolledContentBox.x + childLocalX,
            y: scrolledContentBox.y + childLocalY,
            width: measurement.width,
            height: measurement.height,
          },
          context,
          nextInheritedTextStyle,
        )
      }

      const flowIndex = flowIndexById.get(child.id) ?? -1
      const measurement = flowMeasurementById.get(child.id)!
      const flex = flexValues[flowIndex] ?? 0
      const allocatedMain = totalFlex > 0 && flex > 0
        ? (flexAllocations[flowIndex] ?? 0)
        : node.direction === 'column'
          ? measurement.height
          : measurement.width
      const desiredCross =
        node.direction === 'column'
          ? (child.width === 'fill' || align === 'stretch' ? availableCross : measurement.width)
          : (child.height === 'fill' || align === 'stretch' ? availableCross : measurement.height)
      const childWidth = node.direction === 'column' ? desiredCross : allocatedMain
      const childHeight = node.direction === 'column' ? allocatedMain : desiredCross
      let childX = scrolledContentBox.x
      let childY = scrolledContentBox.y
      if (node.direction === 'column') {
        childY = cursor
        if (align === 'center') childX = scrolledContentBox.x + Math.round((availableCross - childWidth) * 0.5)
        else if (align === 'end') childX = scrolledContentBox.x + Math.max(0, availableCross - childWidth)
      } else {
        childX = cursor
        if (align === 'center') childY = scrolledContentBox.y + Math.round((availableCross - childHeight) * 0.5)
        else if (align === 'end') childY = scrolledContentBox.y + Math.max(0, availableCross - childHeight)
      }
      const childNode = layoutNode(
        child,
        { x: childX, y: childY, width: childWidth, height: childHeight },
        context,
        nextInheritedTextStyle,
      )
      cursor += allocatedMain + gap
      return childNode
    })

    return {
      kind: 'view',
      ...base,
      gradient: node.gradient ?? null,
      children,
    }
  }

  if (node.kind === 'text') {
    const textStyle = resolveRenderableTextStyle(node, nextInheritedTextStyle)
    const textLayout = getTextLayout(
      context,
      node.text,
      Boolean(node.wrap),
      node.wrap ? contentBox.width : Number.POSITIVE_INFINITY,
      textStyle.font,
      textStyle.pixelScale,
      textStyle.lineGap,
    )
    return {
      kind: 'text',
      ...base,
      text: node.text,
      font: textStyle.font,
      pixelScale: textStyle.pixelScale,
      lineGap: textStyle.lineGap,
      textLayout,
      textAlign: textStyle.textAlign,
      textColor: resolveToneColor(textStyle.tone, textStyle.color, palette),
      overflow: node.overflow ?? 'visible',
      scrollOffset: node.scrollOffset ?? 0,
    }
  }

  if (node.kind === 'richText') {
    const textStyle = resolveRenderableTextStyle(node, nextInheritedTextStyle)
    const richTextLayout = resolveRichTextLayoutColors(
      createRichTextLayout(
        node.runs,
        Boolean(node.wrap),
        node.wrap ? contentBox.width : Number.POSITIVE_INFINITY,
        textStyle,
      ),
      palette,
    )
    return {
      kind: 'richText',
      ...base,
      text: collectRichTextPlainText(node.runs),
      lineGap: textStyle.lineGap,
      textAlign: textStyle.textAlign,
      richTextLayout,
      overflow: node.overflow ?? 'visible',
      scrollOffset: node.scrollOffset ?? 0,
    }
  }

  if (node.kind === 'rule') {
    const orientation = node.orientation ?? 'horizontal'
    return {
      kind: 'rule',
      ...base,
      orientation,
      thickness: Math.max(1, Math.round(node.thickness ?? 1)),
      ruleColor: node.color !== undefined && node.color !== null
        ? colorLikeToLinearRgba(node.color)
        : borderColor ?? colorLikeToLinearRgba(palette.chromeBorder),
    }
  }

  if (node.kind === 'frequencyAnalyzer') {
    const fallbackColor = colorLikeToLinearRgba(palette.accentText)
    return {
      kind: 'frequencyAnalyzer',
      ...base,
      clip: true,
      spectrum: node.spectrum ?? null,
      getSpectrum: node.getSpectrum ?? null,
      binWidth: Math.max(1, Math.round(node.binWidth ?? 3)),
      gap: Math.max(0, Math.round(node.gap ?? 1)),
      colorMode: node.colorMode ?? 'magnitude',
      gradientColors: node.gradientColors?.length
        ? node.gradientColors
        : [[fallbackColor.r, fallbackColor.g, fallbackColor.b] as const],
      dither: node.dither ?? 'smooth',
      minBarHeight: Math.max(0, Math.round(node.minBarHeight ?? 0)),
      minMagnitude: clamp(node.minMagnitude ?? 0, 0, 1),
    }
  }

  if (node.kind === 'table') {
    const tableMeasurement = measureTableContent(node, contentBox.width, contentBox.height, nextInheritedTextStyle, context)
    return {
      kind: 'table',
      ...base,
      columns: tableMeasurement.columns,
      rowCount: tableMeasurement.rows.length,
      headerRowId: tableMeasurement.headerRowId,
      children: createResolvedTableChildren(node, contentBox, tableMeasurement),
    }
  }

  if (node.kind === 'input' || node.kind === 'textarea') {
    const textStyle = resolveRenderableTextStyle(node, nextInheritedTextStyle)
    const field = context.fields.get(node.fieldId)
    const value = field?.value ?? ''
    const placeholder = field?.placeholder ?? ''
    const lineGap = textStyle.lineGap
    const valueLayout = getTextLayout(
      context,
      value,
      node.kind === 'textarea',
      node.kind === 'textarea' ? contentBox.width : Number.POSITIVE_INFINITY,
      textStyle.font,
      textStyle.pixelScale,
      lineGap,
    )
    const showPlaceholder = value.length === 0 && placeholder.length > 0
    const renderLayout = showPlaceholder
      ? getTextLayout(
        context,
        placeholder,
        node.kind === 'textarea',
        node.kind === 'textarea' ? contentBox.width : Number.POSITIVE_INFINITY,
        textStyle.font,
        textStyle.pixelScale,
        lineGap,
      )
      : valueLayout
    const textAlign = textStyle.textAlign
    const textColor = resolveToneColor(textStyle.tone, textStyle.color, palette)
    const placeholderColor = 'placeholderColor' in node && node.placeholderColor !== undefined && node.placeholderColor !== null
      ? colorLikeToLinearRgba(node.placeholderColor)
      : withAlpha(textColor, palette.dimOpacity)
    const caretColor = 'caretColor' in node && node.caretColor !== undefined && node.caretColor !== null
      ? colorLikeToLinearRgba(node.caretColor)
      : colorLikeToLinearRgba(palette.caret)
    const resolved: ResolvedFieldNode = {
      kind: node.kind,
      ...base,
      fieldId: node.fieldId,
      fieldType: node.kind,
      font: textStyle.font,
      pixelScale: textStyle.pixelScale,
      lineGap,
      textAlign,
      textColor,
      placeholderColor,
      caretColor,
      valueLayout,
      renderLayout,
      showPlaceholder,
    }
    context.fieldNodes.push(resolved)
    return resolved
  }

  return {
    kind: 'spacer',
    ...base,
  }
}

export type BitmapUiPaintEntry = {
  readonly node: ResolvedNode
  readonly parentClip: Rect
  readonly contentClip: Rect | null
}

export type BitmapUiHitRegion = {
  readonly field: ResolvedFieldNode | null
  readonly fieldBox: Rect | null
  readonly interactionId: string | null
  readonly interactionBox: Rect | null
}

export type BitmapUiDocumentLayout = {
  readonly root: ResolvedNode
  readonly fieldNodes: readonly ResolvedFieldNode[]
  readonly interactionRoles: ReadonlyMap<string, string | null>
  readonly paintEntries: readonly BitmapUiPaintEntry[]
  readonly hitRegions: readonly BitmapUiHitRegion[]
}

export const layoutBitmapUiDocument = (
  document: BitmapUiDocument,
  bounds: Rect,
  defaultTextStyle: ResolvedTextStyle,
  palette: BitmapUiPalette,
  fields: Map<string, InternalFieldState>,
): BitmapUiDocumentLayout => {
  const context: LayoutContext = {
    fields,
    palette,
    fieldNodes: [],
    interactionRoles: new Map(),
    measurements: new WeakMap(),
    textLayouts: new WeakMap(),
  }
  const root = layoutNode(document.root, bounds, context, defaultTextStyle)
  const paintEntries: BitmapUiPaintEntry[] = []
  // Both lists use the same back-to-front order, with hits tested in reverse.
  const hitRegions: BitmapUiHitRegion[] = []
  const visit = (node: ResolvedNode, parentClip: Rect): void => {
    const contentClip = node.clip ? intersectRect(parentClip, node.contentBox) : parentClip
    paintEntries.push({ node, parentClip, contentClip })

    const field = node.kind === 'input' || node.kind === 'textarea' ? node : null
    const fieldBox = field && intersectRect(parentClip, field.box)
    const interactionBox = node.interactionBox ? intersectRect(parentClip, node.interactionBox) : null
    if (fieldBox || interactionBox) {
      hitRegions.push({ field, fieldBox, interactionId: node.interactionId, interactionBox })
    }

    if (!contentClip || (node.kind !== 'view' && node.kind !== 'table')) return
    const children = node.children.length > 1
      ? [...node.children].sort((a, b) => a.zIndex - b.zIndex || a.nodeId.localeCompare(b.nodeId))
      : node.children
    for (const child of children) visit(child, contentClip)
  }
  visit(root, bounds)
  return { root, fieldNodes: context.fieldNodes, interactionRoles: context.interactionRoles, paintEntries, hitRegions }
}
