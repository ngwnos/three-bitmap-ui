import { fillGradientRect, sampleGradientColor } from './gradient'
import { clamp, intersectRect, rectContains } from './element-geometry'
import type {
  InternalFieldState,
  ResolvedFieldNode,
  ResolvedFrequencyAnalyzerNode,
  ResolvedNode,
  ResolvedRichTextLayout,
  RgbaByte,
} from './element-layout'
import { alignTextOriginX, findLineForCaret, type Rect, type TextLayout } from './text-layout'
import type { BitmapUiFontAtlas, BitmapUiTextAlign } from './types'

export type FrequencyAnalyzerPaintState = {
  readonly node: ResolvedFrequencyAnalyzerNode
  readonly clipRect: Rect | null
  readonly baseRect: Rect | null
  readonly basePixels: Uint8Array
  readonly magnitudes: Float64Array
}

const computeFrequencyAnalyzerBinCount = (width: number, binWidth: number, gap: number): number => {
  const clampedBinWidth = Math.max(1, Math.round(binWidth))
  const clampedGap = Math.max(0, Math.round(gap))
  const stride = clampedBinWidth + clampedGap
  return stride > 0 ? Math.max(0, Math.floor((Math.max(0, width) + clampedGap) / stride)) : 0
}

export const updateAnalyzerMagnitudes = (node: ResolvedFrequencyAnalyzerNode, magnitudes: Float64Array): boolean => {
  if (!magnitudes.length) return false
  const spectrum = node.getSpectrum ? node.getSpectrum(magnitudes.length) : (node.spectrum ?? [])
  let changed = false
  for (let bin = 0; bin < magnitudes.length; bin += 1) {
    const raw = Number(spectrum[bin] ?? 0)
    const magnitude = Number.isNaN(raw) ? 0 : clamp(Math.max(node.minMagnitude, raw), 0, 1)
    if (magnitude === magnitudes[bin]) continue
    magnitudes[bin] = magnitude
    changed = true
  }
  return changed
}

const captureBufferRect = (
  buffer: Uint8Array,
  bufferWidth: number,
  rect: Rect | null,
): Uint8Array => {
  if (!rect || rect.width <= 0 || rect.height <= 0) return new Uint8Array(0)
  const snapshot = new Uint8Array(rect.width * rect.height * 4)
  for (let row = 0; row < rect.height; row += 1) {
    const srcStart = ((rect.y + row) * bufferWidth + rect.x) * 4
    const srcEnd = srcStart + rect.width * 4
    snapshot.set(buffer.subarray(srcStart, srcEnd), row * rect.width * 4)
  }
  return snapshot
}

export const restoreBufferRect = (
  buffer: Uint8Array,
  bufferWidth: number,
  rect: Rect | null,
  snapshot: Uint8Array,
): void => {
  if (!rect || rect.width <= 0 || rect.height <= 0 || snapshot.length === 0) return
  for (let row = 0; row < rect.height; row += 1) {
    const destStart = ((rect.y + row) * bufferWidth + rect.x) * 4
    buffer.set(snapshot.subarray(row * rect.width * 4, (row + 1) * rect.width * 4), destStart)
  }
}

export const renderFrequencyAnalyzer = (
  buffer: Uint8Array,
  width: number,
  node: ResolvedFrequencyAnalyzerNode,
  clipRect: Rect | null,
  magnitudes: Float64Array,
): void => {
  const targetRect = intersectRect(node.contentBox, clipRect ?? node.contentBox)
  if (!targetRect || targetRect.width <= 0 || targetRect.height <= 0) return

  const binWidth = Math.max(1, node.binWidth)
  const gap = Math.max(0, node.gap)
  const stride = binWidth + gap
  const binCount = magnitudes.length
  if (binCount <= 0) return

  const colorStopCount = node.gradientColors.length

  for (let bin = 0; bin < binCount; bin += 1) {
    const visibleMagnitude = magnitudes[bin] ?? 0
    if (visibleMagnitude <= 0) continue

    const barHeight = Math.min(
      node.contentBox.height,
      Math.max(node.minBarHeight, Math.round(visibleMagnitude * node.contentBox.height)),
    )
    if (barHeight <= 0) continue

    const barX = node.contentBox.x + bin * stride
    const barRect = intersectRect(
      { x: barX, y: node.contentBox.y + node.contentBox.height - barHeight, width: binWidth, height: barHeight },
      targetRect,
    )
    if (!barRect) continue

    for (let py = barRect.y; py < barRect.y + barRect.height; py += 1) {
      const heightT = node.contentBox.height > 1
        ? 1 - (py - node.contentBox.y) / (node.contentBox.height - 1)
        : 1
      for (let px = barRect.x; px < barRect.x + barRect.width; px += 1) {
        let t: number
        if (node.colorMode === 'height') {
          t = heightT
        } else if (node.colorMode === 'frequency') {
          t = binCount > 1 ? bin / (binCount - 1) : 0
        } else {
          t = visibleMagnitude
        }

        const color = colorStopCount > 0
          ? sampleGradientColor(t, node.gradientColors, px, py, node.dither)
          : [255, 255, 255] as const
        const offset = (py * width + px) * 4
        buffer[offset] = color[0]
        buffer[offset + 1] = color[1]
        buffer[offset + 2] = color[2]
        buffer[offset + 3] = 255
      }
    }
  }
}

const blendPixel = (
  buffer: Uint8Array,
  width: number,
  height: number,
  x: number,
  y: number,
  color: RgbaByte,
  clipRect: Rect | null,
  alphaScale = 1,
): void => {
  if (x < 0 || y < 0 || x >= width || y >= height) return
  if (clipRect && !rectContains(clipRect, x, y)) return
  const scaledAlpha = clamp(Math.round(color.a * alphaScale), 0, 255)
  if (scaledAlpha <= 0) return
  const offset = (y * width + x) * 4
  if (scaledAlpha === 255) {
    buffer[offset] = Math.round(color.r)
    buffer[offset + 1] = Math.round(color.g)
    buffer[offset + 2] = Math.round(color.b)
    buffer[offset + 3] = 255
    return
  }
  const destinationAlpha = buffer[offset + 3] ?? 0
  const srcAlpha = scaledAlpha / 255
  const dstAlpha = destinationAlpha / 255
  const outAlpha = srcAlpha + dstAlpha * (1 - srcAlpha)
  const blendChannel = (src: number, dst: number): number => {
    if (outAlpha <= 1e-6) return 0
    return Math.round((src * srcAlpha + dst * dstAlpha * (1 - srcAlpha)) / outAlpha)
  }
  buffer[offset] = blendChannel(color.r, buffer[offset] ?? 0)
  buffer[offset + 1] = blendChannel(color.g, buffer[offset + 1] ?? 0)
  buffer[offset + 2] = blendChannel(color.b, buffer[offset + 2] ?? 0)
  buffer[offset + 3] = Math.round(outAlpha * 255)
}

export const fillRect = (
  buffer: Uint8Array,
  width: number,
  height: number,
  rect: Rect,
  color: RgbaByte | null,
  clipRect: Rect | null,
): void => {
  if (!color || color.a <= 0) return
  const target = clipRect ? intersectRect(rect, clipRect) : rect
  if (!target) return
  for (let y = target.y; y < target.y + target.height; y += 1) {
    for (let x = target.x; x < target.x + target.width; x += 1) {
      blendPixel(buffer, width, height, x, y, color, null)
    }
  }
}

const strokeRect = (
  buffer: Uint8Array,
  width: number,
  height: number,
  rect: Rect,
  borderWidth: number,
  color: RgbaByte | null,
  clipRect: Rect | null,
): void => {
  if (!color || borderWidth <= 0) return
  fillRect(buffer, width, height, { x: rect.x, y: rect.y, width: rect.width, height: borderWidth }, color, clipRect)
  fillRect(
    buffer,
    width,
    height,
    { x: rect.x, y: rect.y + Math.max(0, rect.height - borderWidth), width: rect.width, height: borderWidth },
    color,
    clipRect,
  )
  fillRect(buffer, width, height, { x: rect.x, y: rect.y, width: borderWidth, height: rect.height }, color, clipRect)
  fillRect(
    buffer,
    width,
    height,
    { x: rect.x + Math.max(0, rect.width - borderWidth), y: rect.y, width: borderWidth, height: rect.height },
    color,
    clipRect,
  )
}

const drawGlyph = (
  buffer: Uint8Array,
  width: number,
  height: number,
  font: BitmapUiFontAtlas,
  pixelScale: number,
  glyphCode: number,
  x: number,
  y: number,
  color: RgbaByte,
  clipRect: Rect | null,
): void => {
  const glyphIndex = clamp(glyphCode - font.firstCode, 0, Math.max(0, font.glyphCount - 1))
  const atlasColumn = glyphIndex % font.atlasColumns
  const atlasRow = Math.floor(glyphIndex / font.atlasColumns)
  const atlasOriginX = atlasColumn * font.cellWidth
  const atlasOriginY = atlasRow * font.cellHeight

  for (let sourceY = 0; sourceY < font.cellHeight; sourceY += 1) {
    for (let sourceX = 0; sourceX < font.cellWidth; sourceX += 1) {
      const atlasOffset = ((atlasOriginY + sourceY) * font.atlasWidth + (atlasOriginX + sourceX)) * 4
      const coverage = font.atlasData[atlasOffset] ?? 0
      if (coverage <= 0) continue
      const destinationX = x + sourceX * pixelScale
      const destinationY = y + sourceY * pixelScale
      for (let scaleY = 0; scaleY < pixelScale; scaleY += 1) {
        for (let scaleX = 0; scaleX < pixelScale; scaleX += 1) {
          blendPixel(buffer, width, height, destinationX + scaleX, destinationY + scaleY, color, clipRect, coverage / 255)
        }
      }
    }
  }
}

const drawTextLayout = (
  buffer: Uint8Array,
  width: number,
  height: number,
  font: BitmapUiFontAtlas,
  pixelScale: number,
  layout: TextLayout,
  origin: Rect,
  textAlign: BitmapUiTextAlign,
  color: RgbaByte,
  clipRect: Rect | null,
  scrollOffset = 0,
): void => {
  layout.lines.forEach((line, lineIndex) => {
    const lineWidth = line.width * layout.advanceWidth
    const lineX = alignTextOriginX(origin, lineWidth, textAlign) - scrollOffset
    const lineY = origin.y + lineIndex * layout.lineAdvance
    for (let characterIndex = 0; characterIndex < line.text.length; characterIndex += 1) {
      const glyph = line.text[characterIndex] ?? ' '
      if (glyph === ' ') continue
      drawGlyph(
        buffer,
        width,
        height,
        font,
        pixelScale,
        font.lookupGlyphCode(glyph),
        lineX + characterIndex * layout.advanceWidth,
        lineY,
        color,
        clipRect,
      )
    }
  })
}

const drawRichTextLayout = (
  buffer: Uint8Array,
  width: number,
  height: number,
  layout: ResolvedRichTextLayout,
  origin: Rect,
  textAlign: BitmapUiTextAlign,
  clipRect: Rect | null,
  scrollOffset = 0,
): void => {
  for (const line of layout.lines) {
    const lineX = alignTextOriginX(origin, line.width, textAlign) - scrollOffset
    const lineTop = origin.y + line.baseline - line.ascent
    for (const fragment of line.fragments) {
      if (fragment.backgroundColor && fragment.width > 0) {
        fillRect(
          buffer,
          width,
          height,
          {
            x: lineX + fragment.x,
            y: lineTop + line.ascent - fragment.ascent,
            width: fragment.width,
            height: fragment.ascent + fragment.descent,
          },
          fragment.backgroundColor,
          clipRect,
        )
      }
      let cursorX = lineX + fragment.x
      const glyphTop = lineTop + line.ascent - fragment.ascent
      for (const glyph of fragment.text) {
        if (glyph !== ' ') {
          drawGlyph(
            buffer,
            width,
            height,
            fragment.font,
            fragment.pixelScale,
            fragment.font.lookupGlyphCode(glyph),
            cursorX,
            glyphTop,
            fragment.textColor,
            clipRect,
          )
        }
        cursorX += fragment.font.advanceWidth * fragment.pixelScale
      }
    }
  }
}

const renderCaret = (
  buffer: Uint8Array,
  width: number,
  height: number,
  field: ResolvedFieldNode,
  fieldState: InternalFieldState,
  clipRect: Rect | null,
): void => {
  const layout = field.valueLayout
  const { lineIndex, line } = findLineForCaret(layout, fieldState.caret)
  const column = clamp(fieldState.caret - line.start, 0, line.width)
  const lineWidth = line.width * layout.advanceWidth
  const contentOriginY = field.kind === 'input'
    ? field.contentBox.y + Math.round((field.contentBox.height - layout.cellHeight) * 0.5)
    : field.contentBox.y
  const lineX = alignTextOriginX(field.contentBox, lineWidth, field.textAlign)
  const caretX = lineX + column * layout.advanceWidth
  const caretY = contentOriginY + lineIndex * layout.lineAdvance
  const blockCode = field.font.lookupGlyphCode('\u2588')
  drawGlyph(buffer, width, height, field.font, field.pixelScale, blockCode, caretX, caretY, field.caretColor, clipRect)
}

export const renderNode = (
  buffer: Uint8Array,
  width: number,
  height: number,
  node: ResolvedNode,
  fields: Map<string, InternalFieldState>,
  focusedFieldId: string | null,
  caretVisible: boolean,
  parentClip: Rect | null,
  frequencyAnalyzerStates: Map<string, FrequencyAnalyzerPaintState> | null,
): void => {
  const clipRect = node.clip ? intersectRect(parentClip ?? node.box, node.contentBox) : parentClip
  fillRect(buffer, width, height, node.box, node.backgroundColor, parentClip)
  strokeRect(buffer, width, height, node.box, node.borderWidth, node.borderColor, parentClip)
  if (node.clip && !clipRect) return

  if (node.kind === 'view') {
    if (node.gradient) {
      fillGradientRect(buffer, width, height, node.contentBox, node.gradient, parentClip)
    }
    [...node.children]
      .sort((left, right) => {
        if (left.zIndex !== right.zIndex) return left.zIndex - right.zIndex
        return left.nodeId.localeCompare(right.nodeId)
      })
      .forEach((child) => renderNode(buffer, width, height, child, fields, focusedFieldId, caretVisible, clipRect, frequencyAnalyzerStates))
    return
  }

  if (node.kind === 'table') {
    [...node.children]
      .sort((left, right) => {
        if (left.zIndex !== right.zIndex) return left.zIndex - right.zIndex
        return left.nodeId.localeCompare(right.nodeId)
      })
      .forEach((child) => renderNode(buffer, width, height, child, fields, focusedFieldId, caretVisible, clipRect, frequencyAnalyzerStates))
    return
  }

  if (node.kind === 'frequencyAnalyzer') {
    const analyzerClipRect = intersectRect(node.contentBox, clipRect ?? node.contentBox)
    const magnitudes = new Float64Array(computeFrequencyAnalyzerBinCount(node.contentBox.width, node.binWidth, node.gap))
    updateAnalyzerMagnitudes(node, magnitudes)
    const baseRect = analyzerClipRect
      ? { x: analyzerClipRect.x, y: analyzerClipRect.y, width: analyzerClipRect.width, height: analyzerClipRect.height }
      : null
    if (frequencyAnalyzerStates) {
      frequencyAnalyzerStates.set(node.nodeId, {
        node,
        clipRect: analyzerClipRect,
        baseRect,
        basePixels: captureBufferRect(buffer, width, baseRect),
        magnitudes,
      })
    }
    renderFrequencyAnalyzer(buffer, width, node, analyzerClipRect, magnitudes)
    return
  }

  if (node.kind === 'text') {
    const textClip = node.overflow !== 'visible'
      ? intersectRect(clipRect ?? node.contentBox, node.contentBox)
      : clipRect
    if (node.overflow !== 'visible' && !textClip) return
    const textScrollOffset = node.overflow === 'scroll' ? node.scrollOffset : 0
    drawTextLayout(buffer, width, height, node.font, node.pixelScale, node.textLayout, node.contentBox, node.textAlign, node.textColor, textClip, textScrollOffset)
    return
  }

  if (node.kind === 'richText') {
    const richTextClip = node.overflow !== 'visible'
      ? intersectRect(clipRect ?? node.contentBox, node.contentBox)
      : clipRect
    if (node.overflow !== 'visible' && !richTextClip) return
    const richTextScrollOffset = node.overflow === 'scroll' ? node.scrollOffset : 0
    drawRichTextLayout(buffer, width, height, node.richTextLayout, node.contentBox, node.textAlign, richTextClip, richTextScrollOffset)
    return
  }

  if (node.kind === 'rule') {
    const ruleRect = node.orientation === 'vertical'
      ? { x: node.contentBox.x, y: node.contentBox.y, width: node.thickness, height: node.contentBox.height }
      : { x: node.contentBox.x, y: node.contentBox.y, width: node.contentBox.width, height: node.thickness }
    fillRect(buffer, width, height, ruleRect, node.ruleColor, clipRect)
    return
  }

  if (node.kind === 'input' || node.kind === 'textarea') {
    drawTextLayout(
      buffer,
      width,
      height,
      node.font,
      node.pixelScale,
      node.renderLayout,
      {
        x: node.contentBox.x,
        y: node.kind === 'input'
          ? node.contentBox.y + Math.round((node.contentBox.height - node.renderLayout.cellHeight) * 0.5)
          : node.contentBox.y,
        width: node.contentBox.width,
        height: node.contentBox.height,
      },
      node.textAlign,
      node.showPlaceholder ? node.placeholderColor : node.textColor,
      clipRect,
    )
    if (caretVisible && focusedFieldId === node.fieldId) {
      const fieldState = fields.get(node.fieldId)
      if (fieldState) {
        renderCaret(
          buffer,
          width,
          height,
          node,
          fieldState,
          clipRect,
        )
      }
    }
    return
  }
}
