import type { InternalFieldState, ResolvedNode, ResolvedRichTextLayout, RgbaByte } from './element-layout'
import type { Rect, TextLayout } from './text-layout'
import type {
  BitmapUiDebugColor,
  BitmapUiDebugFieldState,
  BitmapUiDebugFont,
  BitmapUiDebugNode,
  BitmapUiDebugRect,
  BitmapUiDebugTextLayout,
  BitmapUiFontAtlas,
} from './types'

const cloneRect = (rect: Rect): BitmapUiDebugRect => {
  return { x: rect.x, y: rect.y, width: rect.width, height: rect.height }
}

export const cloneColor = (color: RgbaByte | null): BitmapUiDebugColor | null => {
  if (!color) return null
  return { r: color.r, g: color.g, b: color.b, a: color.a }
}

const cloneTextLayout = (layout: TextLayout): BitmapUiDebugTextLayout => {
  return {
    lines: layout.lines.map((line) => ({
      text: line.text,
      start: line.start,
      end: line.end,
      width: line.width,
    })),
    contentWidth: layout.contentWidth,
    contentHeight: layout.contentHeight,
    lineAdvance: layout.lineAdvance,
    cellHeight: layout.cellHeight,
    advanceWidth: layout.advanceWidth,
  }
}

export const cloneFieldState = (field: InternalFieldState): BitmapUiDebugFieldState => {
  return {
    type: field.type,
    value: field.value,
    placeholder: field.placeholder,
    maxLength: field.maxLength,
    caret: field.caret,
    preferredColumn: field.preferredColumn,
  }
}

export const cloneFont = (font: BitmapUiFontAtlas): BitmapUiDebugFont => {
  return {
    id: font.id,
    label: font.label,
    cellWidth: font.cellWidth,
    cellHeight: font.cellHeight,
    advanceWidth: font.advanceWidth,
    lineAdvance: font.lineAdvance,
    ascent: font.ascent,
    descent: font.descent,
    internalLeading: font.internalLeading,
    externalLeading: font.externalLeading,
    firstCode: font.firstCode,
    glyphCount: font.glyphCount,
    defaultCode: font.defaultCode,
    atlasColumns: font.atlasColumns,
    atlasRows: font.atlasRows,
    atlasWidth: font.atlasWidth,
    atlasHeight: font.atlasHeight,
  }
}

const cloneRichTextLayout = (layout: ResolvedRichTextLayout) => {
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
        font: cloneFont(fragment.font),
        pixelScale: fragment.pixelScale,
        ascent: fragment.ascent,
        descent: fragment.descent,
        textColor: cloneColor(fragment.textColor)!,
        backgroundColor: cloneColor(fragment.backgroundColor),
      })),
    })),
    contentWidth: layout.contentWidth,
    contentHeight: layout.contentHeight,
  }
}

export const cloneResolvedNode = (node: ResolvedNode): BitmapUiDebugNode => {
  const base = {
    kind: node.kind,
    nodeId: node.nodeId,
    zIndex: node.zIndex,
    box: cloneRect(node.box),
    contentBox: cloneRect(node.contentBox),
    backgroundColor: cloneColor(node.backgroundColor),
    borderColor: cloneColor(node.borderColor),
    borderWidth: node.borderWidth,
    clip: node.clip,
    interactionId: node.interactionId,
    interactionRole: node.interactionRole,
  }

  if (node.kind === 'view') {
    return {
      ...base,
      kind: 'view',
      children: node.children.map((child) => cloneResolvedNode(child)),
    }
  }

  if (node.kind === 'text') {
    return {
      ...base,
      kind: 'text',
      text: node.text,
      font: cloneFont(node.font),
      pixelScale: node.pixelScale,
      lineGap: node.lineGap,
      textLayout: cloneTextLayout(node.textLayout),
      textAlign: node.textAlign,
      textColor: cloneColor(node.textColor)!,
      overflow: node.overflow,
      scrollOffset: node.scrollOffset,
    }
  }

  if (node.kind === 'richText') {
    return {
      ...base,
      kind: 'richText',
      text: node.text,
      lineGap: node.lineGap,
      textAlign: node.textAlign,
      richTextLayout: cloneRichTextLayout(node.richTextLayout),
      overflow: node.overflow,
      scrollOffset: node.scrollOffset,
    }
  }

  if (node.kind === 'frequencyAnalyzer') {
    return {
      ...base,
      kind: 'frequencyAnalyzer',
      binWidth: node.binWidth,
      gap: node.gap,
      colorMode: node.colorMode,
      gradientStopCount: node.gradientColors.length,
      dither: node.dither,
      minBarHeight: node.minBarHeight,
      minMagnitude: node.minMagnitude,
      spectrumLength: node.spectrum?.length ?? 0,
      hasSpectrumSource: node.getSpectrum !== null,
    }
  }

  if (node.kind === 'input' || node.kind === 'textarea') {
    return {
      ...base,
      kind: node.kind,
      fieldId: node.fieldId,
      fieldType: node.fieldType,
      font: cloneFont(node.font),
      pixelScale: node.pixelScale,
      lineGap: node.lineGap,
      textAlign: node.textAlign,
      textColor: cloneColor(node.textColor)!,
      placeholderColor: cloneColor(node.placeholderColor)!,
      caretColor: cloneColor(node.caretColor)!,
      valueLayout: cloneTextLayout(node.valueLayout),
      renderLayout: cloneTextLayout(node.renderLayout),
      showPlaceholder: node.showPlaceholder,
    }
  }

  if (node.kind === 'rule') {
    return {
      ...base,
      kind: 'rule',
      orientation: node.orientation,
      thickness: node.thickness,
      ruleColor: cloneColor(node.ruleColor),
    }
  }

  if (node.kind === 'table') {
    return {
      ...base,
      kind: 'table',
      columns: node.columns.map((column) => ({
        id: column.id,
        width: column.width,
        textAlign: column.textAlign,
      })),
      rowCount: node.rowCount,
      headerRowId: node.headerRowId,
      children: node.children.map((child) => cloneResolvedNode(child)),
    }
  }

  return {
    ...base,
    kind: 'spacer',
  }
}
