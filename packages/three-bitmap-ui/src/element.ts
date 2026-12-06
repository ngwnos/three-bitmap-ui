import * as THREE from 'three'
import { cloneColor, cloneFieldState, cloneFont, cloneResolvedNode } from './element-debug'
import { clamp, intersectRect, rectContains } from './element-geometry'
import {
  layoutBitmapUiDocument,
  resolveDocumentBackgroundColor,
  type FieldHit,
  type InteractionHit,
  type InternalFieldState,
  type ResolvedNode,
} from './element-layout'
import {
  fillRect,
  renderFrequencyAnalyzer,
  renderNode,
  restoreBufferRect,
  updateAnalyzerMagnitudes,
  type FrequencyAnalyzerPaintState,
} from './element-paint'
import { alignTextOriginX, findLineForCaret, type Rect } from './text-layout'
import type {
  BitmapUiDebugSnapshot,
  BitmapUiDocument,
  BitmapUiFieldState,
  BitmapUiFontAtlas,
  BitmapUiKeyInput,
  BitmapUiKeyResult,
  BitmapUiPalette,
  BitmapUiPointerResult,
  BitmapUiSetFieldValueOptions,
  DynamicRegionPainter,
  DynamicRegionRect,
} from './types'

const BITMAP_UI_MAX_TEXTURE_COLUMNS = 4096
const BITMAP_UI_MAX_TEXTURE_ROWS = 4096

export type BitmapUiElementSettings = {
  readonly id: string
  readonly font: BitmapUiFontAtlas
  readonly palette: BitmapUiPalette
  readonly document: BitmapUiDocument
  readonly logicalWidth: number
  readonly logicalHeight: number
  readonly pixelScale?: number
  readonly defaultLineGap?: number
}

export type BitmapUiElementUpdate = Partial<Omit<BitmapUiElementSettings, 'id'>>

export type BitmapUiElement = {
  readonly id: string
  readonly texture: THREE.DataTexture
  exportSnapshot: () => { readonly width: number; readonly height: number; readonly rgba: Uint8Array }
  exportDebugSnapshot: () => BitmapUiDebugSnapshot
  updateSettings: (settings: BitmapUiElementUpdate) => void
  setLogicalSize: (size: { readonly logicalWidth: number; readonly logicalHeight: number }) => void
  setDocument: (document: BitmapUiDocument) => void
  setFont: (font: BitmapUiFontAtlas) => void
  setPalette: (palette: BitmapUiPalette) => void
  setPixelScale: (pixelScale: number) => void
  setDefaultLineGap: (lineGap: number) => void
  getTextureWidth: () => number
  getTextureHeight: () => number
  containsPoint: (localX: number, localY: number) => boolean
  getInteractionRole: (interactionId: string) => string | null
  handlePointerDown: (position: { readonly x: number; readonly y: number }) => BitmapUiPointerResult
  handlePointerMove: (position: { readonly x: number; readonly y: number }) => BitmapUiPointerResult
  handlePointerUp: (position: { readonly x: number; readonly y: number }) => BitmapUiPointerResult
  handlePointerLeave: () => BitmapUiPointerResult
  handleKeyDown: (input: BitmapUiKeyInput) => BitmapUiKeyResult
  getFocusedFieldId: () => string | null
  getHoveredInteractionId: () => string | null
  getPressedInteractionId: () => string | null
  getFieldState: (fieldId: string) => BitmapUiFieldState | null
  setFieldValue: (fieldId: string, value: string, options?: BitmapUiSetFieldValueOptions) => boolean
  setFocusedFieldId: (fieldId: string | null) => boolean
  setCaretVisible: (visible: boolean) => void
  registerDynamicRegion: (nodeId: string, painter: DynamicRegionPainter) => void
  unregisterDynamicRegion: (nodeId: string) => void
  rebuildDynamic: () => void
  getNodeRect: (nodeId: string) => { x: number; y: number; width: number; height: number } | null
  dispose: () => void
}

const MAX_LOGICAL_TEXTURE_WIDTH = Math.max(1, Math.floor(BITMAP_UI_MAX_TEXTURE_COLUMNS / 3))
const MAX_LOGICAL_TEXTURE_HEIGHT = Math.max(1, BITMAP_UI_MAX_TEXTURE_ROWS)

const selectTopHit = <THit extends { readonly box: Rect; readonly zIndex: number; readonly order: number }>(
  hits: readonly THit[],
  position: { readonly x: number; readonly y: number },
): THit | null => {
  let match: THit | null = null
  for (const hit of hits) {
    if (!rectContains(hit.box, position.x, position.y)) continue
    if (!match) {
      match = hit
      continue
    }
    if (hit.zIndex !== match.zIndex ? hit.zIndex > match.zIndex : hit.order > match.order) {
      match = hit
    }
  }
  return match
}

// Bitmap pixel buffer: row 0 = top of image, Y-down. See COORDINATES.md.
const createDataTexture = (data: Uint8Array, width: number, height: number, name: string): THREE.DataTexture => {
  const textureRef = new THREE.DataTexture(data, width, height, THREE.RGBAFormat, THREE.UnsignedByteType)
  textureRef.name = name
  textureRef.magFilter = THREE.NearestFilter
  textureRef.minFilter = THREE.NearestFilter
  textureRef.wrapS = THREE.ClampToEdgeWrapping
  textureRef.wrapT = THREE.ClampToEdgeWrapping
  textureRef.generateMipmaps = false
  textureRef.needsUpdate = true
  textureRef.unpackAlignment = 1
  textureRef.flipY = false
  textureRef.colorSpace = THREE.NoColorSpace
  return textureRef
}

class BitmapUiElementImpl implements BitmapUiElement {
  readonly id: string
  readonly texture: THREE.DataTexture

  private textureWidth: number
  private textureHeight: number
  private pixelBuffer: Uint8Array

  private font: BitmapUiFontAtlas
  private palette: BitmapUiPalette
  private document: BitmapUiDocument
  private pixelScale: number
  private defaultLineGap: number
  private logicalWidth: number
  private logicalHeight: number
  private readonly fields = new Map<string, InternalFieldState>()
  private fieldHits: readonly FieldHit[] = []
  private interactionHits: readonly InteractionHit[] = []
  private fieldOrder: readonly string[] = []
  private lastResolvedRoot: ResolvedNode | null = null
  private focusedFieldId: string | null = null
  private hoveredInteractionId: string | null = null
  private pressedInteractionId: string | null = null
  private caretVisible = true
  private disposed = false
  private readonly dynamicRegions = new Map<string, DynamicRegionPainter>()
  private resolvedDynamicRects = new Map<string, DynamicRegionRect>()
  private readonly frequencyAnalyzerStates = new Map<string, FrequencyAnalyzerPaintState>()
  private hasAnimatedGradient = false

  constructor(settings: BitmapUiElementSettings) {
    this.id = settings.id
    this.font = settings.font
    this.palette = settings.palette
    this.document = settings.document
    this.pixelScale = clamp(Math.round(settings.pixelScale ?? 1), 1, 8)
    this.defaultLineGap = Math.max(0, Math.round(settings.defaultLineGap ?? 0))
    this.logicalWidth = clamp(Math.round(settings.logicalWidth), 1, MAX_LOGICAL_TEXTURE_WIDTH)
    this.logicalHeight = clamp(Math.round(settings.logicalHeight), 1, MAX_LOGICAL_TEXTURE_HEIGHT)
    this.textureWidth = this.logicalWidth
    this.textureHeight = this.logicalHeight
    this.pixelBuffer = new Uint8Array(this.textureWidth * this.textureHeight * 4)
    this.texture = createDataTexture(this.pixelBuffer, this.textureWidth, this.textureHeight, `BitmapUiElement:${this.id}`)

    this.syncFieldsFromDocument()
    this.rebuild()
  }

  private resizeTexture(nextWidth: number, nextHeight: number): void {
    if (nextWidth === this.textureWidth && nextHeight === this.textureHeight) return
    this.textureWidth = nextWidth
    this.textureHeight = nextHeight
    this.pixelBuffer = new Uint8Array(this.textureWidth * this.textureHeight * 4)
    // WebGPU treats DataTexture size changes as a new allocation. Dispose the old
    // GPU backing texture before mutating the CPU image dimensions so the next
    // upload recreates it at the new size instead of writing past the old bounds.
    this.texture.dispose()
    this.texture.image.data = this.pixelBuffer
    this.texture.image.width = this.textureWidth
    this.texture.image.height = this.textureHeight
  }

  private syncFieldsFromDocument(): void {
    const definitions = this.document.fields ?? {}
    const nextFieldIds = new Set(Object.keys(definitions))

    for (const [fieldId, definition] of Object.entries(definitions)) {
      const existing = this.fields.get(fieldId)
      if (existing && existing.type === definition.type) {
        existing.placeholder = definition.placeholder ?? existing.placeholder
        existing.maxLength = definition.maxLength ?? existing.maxLength
        if (existing.value.length === 0 && definition.value !== undefined) {
          existing.value = definition.value
          existing.caret = clamp(existing.caret, 0, existing.value.length)
        }
        continue
      }
      const value = definition.value ?? ''
      this.fields.set(fieldId, {
        type: definition.type,
        value,
        placeholder: definition.placeholder ?? '',
        maxLength: definition.maxLength ?? null,
        caret: value.length,
        preferredColumn: null,
      })
    }

    for (const fieldId of [...this.fields.keys()]) {
      if (!nextFieldIds.has(fieldId)) {
        this.fields.delete(fieldId)
        if (this.focusedFieldId === fieldId) {
          this.focusedFieldId = null
        }
      }
    }
  }

  private rebuild(): void {
    if (this.disposed) return
    const layout = layoutBitmapUiDocument(
      this.document,
      { x: 0, y: 0, width: this.textureWidth, height: this.textureHeight },
      {
        font: this.font,
        pixelScale: this.pixelScale,
        lineGap: this.defaultLineGap,
        textAlign: 'start',
        tone: 'normal',
        color: null,
      },
      this.palette,
      this.fields,
    )
    this.fieldHits = layout.fieldHits
    this.interactionHits = layout.interactionHits
    this.fieldOrder = layout.fieldOrder
    if (this.hoveredInteractionId && !this.interactionHits.some((hit) => hit.interactionId === this.hoveredInteractionId)) {
      this.hoveredInteractionId = null
    }
    if (this.pressedInteractionId && !this.interactionHits.some((hit) => hit.interactionId === this.pressedInteractionId)) {
      this.pressedInteractionId = null
    }
    this.lastResolvedRoot = layout.root
    this.resolveDynamicRects(layout.root)
    this.paint()
  }

  private paint(damage?: Rect): void {
    const root = this.lastResolvedRoot
    if (this.disposed || !root) return
    const surface = { x: 0, y: 0, width: this.textureWidth, height: this.textureHeight }
    const region = damage ? intersectRect(surface, damage) : surface
    if (!region) return

    if (damage) {
      for (let y = region.y; y < region.y + region.height; y += 1) {
        const start = (y * this.textureWidth + region.x) * 4
        this.pixelBuffer.fill(0, start, start + region.width * 4)
      }
    } else {
      this.pixelBuffer.fill(0)
      this.frequencyAnalyzerStates.clear()
    }
    fillRect(
      this.pixelBuffer,
      this.textureWidth,
      this.textureHeight,
      region,
      resolveDocumentBackgroundColor(this.document, this.palette),
      null,
    )
    renderNode(
      this.pixelBuffer,
      this.textureWidth,
      this.textureHeight,
      root,
      this.fields,
      this.focusedFieldId,
      this.caretVisible,
      region,
      damage ? null : this.frequencyAnalyzerStates,
    )
    if (!damage) this.paintDynamicRegions()
    this.texture.needsUpdate = true
  }

  private repaintFields(...fieldIds: readonly (string | null)[]): void {
    let damage: Rect | undefined
    for (const hit of this.fieldHits) {
      if (!fieldIds.includes(hit.fieldId)) continue
      const box = hit.contentBox
      if (!damage) {
        damage = box
        continue
      }
      const x = Math.min(damage.x, box.x)
      const y = Math.min(damage.y, box.y)
      damage = {
        x,
        y,
        width: Math.max(damage.x + damage.width, box.x + box.width) - x,
        height: Math.max(damage.y + damage.height, box.y + box.height) - y,
      }
    }
    if (!damage) return
    // Dynamic painters need their full backing pixels when the caret changes.
    const needsFullPaint = this.hasAnimatedGradient || this.dynamicRegions.size > 0 || this.frequencyAnalyzerStates.size > 0
    this.paint(needsFullPaint ? undefined : damage)
  }

  exportSnapshot(): { readonly width: number; readonly height: number; readonly rgba: Uint8Array } {
    return {
      width: this.textureWidth,
      height: this.textureHeight,
      rgba: new Uint8Array(this.pixelBuffer),
    }
  }

  exportDebugSnapshot(): BitmapUiDebugSnapshot {
    if (!this.lastResolvedRoot) {
      this.rebuild()
    }
    const rootNode = this.lastResolvedRoot
    if (!rootNode) {
      throw new Error('Bitmap UI layout snapshot is unavailable.')
    }

    return {
      width: this.textureWidth,
      height: this.textureHeight,
      pixelScale: this.pixelScale,
      defaultLineGap: this.defaultLineGap,
      offsetX: 0,
      offsetY: 0,
      backgroundColor: cloneColor(resolveDocumentBackgroundColor(this.document, this.palette))!,
      focusedFieldId: this.focusedFieldId,
      hoveredInteractionId: this.hoveredInteractionId,
      pressedInteractionId: this.pressedInteractionId,
      caretVisible: this.caretVisible,
      font: cloneFont(this.font),
      fieldOrder: [...this.fieldOrder],
      fields: Object.fromEntries(
        [...this.fields.entries()].map(([fieldId, field]) => [fieldId, cloneFieldState(field)]),
      ),
      root: cloneResolvedNode(rootNode),
    }
  }

  updateSettings(settings: BitmapUiElementUpdate): void {
    if (this.disposed) return
    const width = clamp(Math.round(settings.logicalWidth ?? this.logicalWidth), 1, MAX_LOGICAL_TEXTURE_WIDTH)
    const height = clamp(Math.round(settings.logicalHeight ?? this.logicalHeight), 1, MAX_LOGICAL_TEXTURE_HEIGHT)
    const pixelScale = clamp(Math.round(settings.pixelScale ?? this.pixelScale), 1, 8)
    const lineGap = Math.max(0, Math.round(settings.defaultLineGap ?? this.defaultLineGap))
    if (
      width === this.logicalWidth && height === this.logicalHeight
      && pixelScale === this.pixelScale && lineGap === this.defaultLineGap
      && settings.font === undefined && settings.palette === undefined && settings.document === undefined
    ) return

    this.logicalWidth = width
    this.logicalHeight = height
    this.pixelScale = pixelScale
    this.defaultLineGap = lineGap
    this.font = settings.font ?? this.font
    this.palette = settings.palette ?? this.palette
    if (settings.document) {
      this.document = settings.document
      this.syncFieldsFromDocument()
    }
    this.resizeTexture(width, height)
    this.rebuild()
  }

  setLogicalSize(size: { readonly logicalWidth: number; readonly logicalHeight: number }): void {
    this.updateSettings(size)
  }

  setDocument(document: BitmapUiDocument): void {
    this.updateSettings({ document })
  }

  setFont(font: BitmapUiFontAtlas): void {
    this.updateSettings({ font })
  }

  setPalette(palette: BitmapUiPalette): void {
    this.updateSettings({ palette })
  }

  setPixelScale(pixelScale: number): void {
    this.updateSettings({ pixelScale })
  }

  setDefaultLineGap(lineGap: number): void {
    this.updateSettings({ defaultLineGap: lineGap })
  }

  getTextureWidth(): number {
    return this.textureWidth
  }

  getTextureHeight(): number {
    return this.textureHeight
  }

  containsPoint(localX: number, localY: number): boolean {
    return localX >= 0 && localY >= 0 && localX < this.textureWidth && localY < this.textureHeight
  }

  getInteractionRole(interactionId: string): string | null {
    const hit = this.interactionHits.find((h) => h.interactionId === interactionId)
    return hit?.interactionRole ?? null
  }

  private buildPointerResult(consumed: boolean, localPosition: { readonly x: number; readonly y: number }, clickedInteractionId: string | null = null): BitmapUiPointerResult {
    return {
      focusedFieldId: this.focusedFieldId,
      hoveredInteractionId: this.hoveredInteractionId,
      pressedInteractionId: this.pressedInteractionId,
      clickedInteractionId,
      localX: localPosition.x,
      localY: localPosition.y,
      consumed,
    }
  }

  private updateHoveredInteraction(localPosition: { readonly x: number; readonly y: number } | null): boolean {
    const nextHoveredInteractionId = localPosition
      ? selectTopHit(this.interactionHits, localPosition)?.interactionId ?? null
      : null
    if (nextHoveredInteractionId === this.hoveredInteractionId) return false
    this.hoveredInteractionId = nextHoveredInteractionId
    return true
  }

  private focusField(fieldId: string | null): boolean {
    const normalizedFieldId = fieldId && this.fields.has(fieldId) ? fieldId : null
    if (normalizedFieldId === this.focusedFieldId) return false
    this.focusedFieldId = normalizedFieldId
    return true
  }

  private setCaretPositionFromPointer(fieldHit: FieldHit, localPosition: { readonly x: number; readonly y: number }): boolean {
    const fieldState = this.fields.get(fieldHit.fieldId)
    if (!fieldState) return false
    const previousCaret = fieldState.caret
    const previousPreferredColumn = fieldState.preferredColumn
    if (fieldState.type === 'input') {
      const line = fieldHit.valueLayout.lines[0] ?? { start: 0, end: 0, width: 0, text: '' }
      const lineWidth = line.width * fieldHit.valueLayout.advanceWidth
      const lineX = alignTextOriginX(fieldHit.contentBox, lineWidth, fieldHit.textAlign)
      const column = clamp(
        Math.round((localPosition.x - lineX) / Math.max(1, fieldHit.valueLayout.advanceWidth)),
        0,
        line.width,
      )
      fieldState.caret = line.start + column
      fieldState.preferredColumn = column
    } else {
      const relativeY = localPosition.y - fieldHit.contentBox.y
      const lineIndex = clamp(
        Math.floor(relativeY / Math.max(1, fieldHit.valueLayout.lineAdvance)),
        0,
        Math.max(0, fieldHit.valueLayout.lines.length - 1),
      )
      const line = fieldHit.valueLayout.lines[lineIndex] ?? fieldHit.valueLayout.lines[0] ?? { start: 0, end: 0, width: 0, text: '' }
      const lineWidth = line.width * fieldHit.valueLayout.advanceWidth
      const lineX = alignTextOriginX(fieldHit.contentBox, lineWidth, fieldHit.textAlign)
      const column = clamp(
        Math.round((localPosition.x - lineX) / Math.max(1, fieldHit.valueLayout.advanceWidth)),
        0,
        line.width,
      )
      fieldState.caret = line.start + column
      fieldState.preferredColumn = column
    }
    return fieldState.caret !== previousCaret || fieldState.preferredColumn !== previousPreferredColumn
  }

  // All pointer methods receive element-local coordinates (0,0 = top-left of
  // this element's bitmap). The atlas or surface handles the coordinate transform.
  handlePointerDown(position: { readonly x: number; readonly y: number }): BitmapUiPointerResult {
    const fieldHit = selectTopHit(this.fieldHits, position)
    this.updateHoveredInteraction(position)

    if (fieldHit) {
      const previousFocus = this.focusedFieldId
      const focusChanged = this.focusField(fieldHit.fieldId)
      const caretChanged = this.setCaretPositionFromPointer(fieldHit, position)
      this.pressedInteractionId = null
      if (this.caretVisible && (focusChanged || caretChanged)) {
        this.repaintFields(previousFocus, fieldHit.fieldId)
      }
      return this.buildPointerResult(true, position)
    }

    const interactionHit = selectTopHit(this.interactionHits, position)
    this.pressedInteractionId = interactionHit?.interactionId ?? null
    return this.buildPointerResult(Boolean(interactionHit), position)
  }

  handlePointerMove(position: { readonly x: number; readonly y: number }): BitmapUiPointerResult {
    this.updateHoveredInteraction(position)
    return this.buildPointerResult(Boolean(this.hoveredInteractionId || this.pressedInteractionId), position)
  }

  handlePointerUp(position: { readonly x: number; readonly y: number }): BitmapUiPointerResult {
    this.updateHoveredInteraction(position)
    const releasedInteractionId = this.pressedInteractionId
    const clickedInteractionId =
      releasedInteractionId && releasedInteractionId === this.hoveredInteractionId
        ? releasedInteractionId
        : null
    this.pressedInteractionId = null
    return this.buildPointerResult(Boolean(clickedInteractionId || this.hoveredInteractionId), position, clickedInteractionId)
  }

  handlePointerLeave(): BitmapUiPointerResult {
    this.hoveredInteractionId = null
    return this.buildPointerResult(Boolean(this.pressedInteractionId), { x: -1, y: -1 })
  }

  private cycleFocus(backward: boolean): boolean {
    if (this.fieldOrder.length === 0) return false
    const currentIndex = this.focusedFieldId ? this.fieldOrder.indexOf(this.focusedFieldId) : -1
    const nextIndex = currentIndex < 0
      ? (backward ? this.fieldOrder.length - 1 : 0)
      : (currentIndex + (backward ? -1 : 1) + this.fieldOrder.length) % this.fieldOrder.length
    this.setFocusedFieldId(this.fieldOrder[nextIndex] ?? null)
    return this.focusedFieldId !== null
  }

  private insertText(text: string): string | null {
    if (!this.focusedFieldId) return null
    const field = this.fields.get(this.focusedFieldId)
    if (!field) return null
    const sanitized = field.type === 'input' ? text.replace(/\r?\n/g, '') : text
    if (sanitized.length === 0) return null
    const nextValue = field.value.slice(0, field.caret) + sanitized + field.value.slice(field.caret)
    field.value = field.maxLength !== null ? nextValue.slice(0, field.maxLength) : nextValue
    field.caret = clamp(field.caret + sanitized.length, 0, field.value.length)
    field.preferredColumn = null
    this.rebuild()
    return this.focusedFieldId
  }

  private deleteBackward(): string | null {
    if (!this.focusedFieldId) return null
    const field = this.fields.get(this.focusedFieldId)
    if (!field || field.caret <= 0) return null
    field.value = field.value.slice(0, field.caret - 1) + field.value.slice(field.caret)
    field.caret -= 1
    field.preferredColumn = null
    this.rebuild()
    return this.focusedFieldId
  }

  private deleteForward(): string | null {
    if (!this.focusedFieldId) return null
    const field = this.fields.get(this.focusedFieldId)
    if (!field || field.caret >= field.value.length) return null
    field.value = field.value.slice(0, field.caret) + field.value.slice(field.caret + 1)
    field.preferredColumn = null
    this.rebuild()
    return this.focusedFieldId
  }

  private moveCaretHorizontal(delta: -1 | 1): boolean {
    if (!this.focusedFieldId) return false
    const field = this.fields.get(this.focusedFieldId)
    if (!field) return false
    const nextCaret = clamp(field.caret + delta, 0, field.value.length)
    if (nextCaret === field.caret) return false
    field.caret = nextCaret
    field.preferredColumn = null
    if (this.caretVisible) this.repaintFields(this.focusedFieldId)
    return true
  }

  private moveCaretLineBoundary(toEnd: boolean): boolean {
    if (!this.focusedFieldId) return false
    const field = this.fields.get(this.focusedFieldId)
    if (!field) return false
    const hit = this.fieldHits.find((entry) => entry.fieldId === this.focusedFieldId)
    if (!hit) return false
    const { line } = findLineForCaret(hit.valueLayout, field.caret)
    const nextCaret = toEnd ? line.end : line.start
    if (nextCaret === field.caret) return false
    field.caret = nextCaret
    field.preferredColumn = null
    if (this.caretVisible) this.repaintFields(this.focusedFieldId)
    return true
  }

  private moveCaretVertical(delta: -1 | 1): boolean {
    if (!this.focusedFieldId) return false
    const field = this.fields.get(this.focusedFieldId)
    if (!field || field.type !== 'textarea') return false
    const hit = this.fieldHits.find((entry) => entry.fieldId === this.focusedFieldId)
    if (!hit) return false
    const current = findLineForCaret(hit.valueLayout, field.caret)
    const nextLineIndex = clamp(current.lineIndex + delta, 0, Math.max(0, hit.valueLayout.lines.length - 1))
    const nextLine = hit.valueLayout.lines[nextLineIndex]
    if (!nextLine) return false
    const preferredColumn = field.preferredColumn ?? clamp(field.caret - current.line.start, 0, current.line.width)
    const nextCaret = clamp(nextLine.start + preferredColumn, nextLine.start, nextLine.end)
    if (nextCaret === field.caret) return false
    field.caret = nextCaret
    field.preferredColumn = preferredColumn
    if (this.caretVisible) this.repaintFields(this.focusedFieldId)
    return true
  }

  handleKeyDown(input: BitmapUiKeyInput): BitmapUiKeyResult {
    if (input.metaKey || input.ctrlKey || input.altKey) {
      return {
        consumed: false,
        focusedFieldId: this.focusedFieldId,
        changedFieldId: null,
        submittedFieldId: null,
      }
    }
    switch (input.key) {
      case 'Tab':
        return {
          consumed: this.cycleFocus(Boolean(input.shiftKey)),
          focusedFieldId: this.focusedFieldId,
          changedFieldId: null,
          submittedFieldId: null,
        }
      case 'Backspace':
        {
          const changedFieldId = this.deleteBackward()
          return {
            consumed: changedFieldId !== null,
            focusedFieldId: this.focusedFieldId,
            changedFieldId,
            submittedFieldId: null,
          }
        }
      case 'Delete':
        {
          const changedFieldId = this.deleteForward()
          return {
            consumed: changedFieldId !== null,
            focusedFieldId: this.focusedFieldId,
            changedFieldId,
            submittedFieldId: null,
          }
        }
      case 'ArrowLeft':
        return {
          consumed: this.moveCaretHorizontal(-1),
          focusedFieldId: this.focusedFieldId,
          changedFieldId: null,
          submittedFieldId: null,
        }
      case 'ArrowRight':
        return {
          consumed: this.moveCaretHorizontal(1),
          focusedFieldId: this.focusedFieldId,
          changedFieldId: null,
          submittedFieldId: null,
        }
      case 'ArrowUp':
        return {
          consumed: this.moveCaretVertical(-1),
          focusedFieldId: this.focusedFieldId,
          changedFieldId: null,
          submittedFieldId: null,
        }
      case 'ArrowDown':
        return {
          consumed: this.moveCaretVertical(1),
          focusedFieldId: this.focusedFieldId,
          changedFieldId: null,
          submittedFieldId: null,
        }
      case 'Home':
        return {
          consumed: this.moveCaretLineBoundary(false),
          focusedFieldId: this.focusedFieldId,
          changedFieldId: null,
          submittedFieldId: null,
        }
      case 'End':
        return {
          consumed: this.moveCaretLineBoundary(true),
          focusedFieldId: this.focusedFieldId,
          changedFieldId: null,
          submittedFieldId: null,
        }
      case 'Escape': {
        const consumed = this.setFocusedFieldId(null)
        return {
          consumed,
          focusedFieldId: this.focusedFieldId,
          changedFieldId: null,
          submittedFieldId: null,
        }
      }
      case 'Enter': {
        if (!this.focusedFieldId) {
          return {
            consumed: false,
            focusedFieldId: this.focusedFieldId,
            changedFieldId: null,
            submittedFieldId: null,
          }
        }
        const field = this.fields.get(this.focusedFieldId)
        if (!field) {
          return {
            consumed: false,
            focusedFieldId: this.focusedFieldId,
            changedFieldId: null,
            submittedFieldId: null,
          }
        }
        if (field.type === 'textarea') {
          const changedFieldId = this.insertText('\n')
          return {
            consumed: changedFieldId !== null,
            focusedFieldId: this.focusedFieldId,
            changedFieldId,
            submittedFieldId: null,
          }
        }
        return {
          consumed: true,
          focusedFieldId: this.focusedFieldId,
          changedFieldId: null,
          submittedFieldId: this.focusedFieldId,
        }
      }
      default:
        if (input.key.length === 1) {
          const changedFieldId = this.insertText(input.key)
          return {
            consumed: changedFieldId !== null,
            focusedFieldId: this.focusedFieldId,
            changedFieldId,
            submittedFieldId: null,
          }
        }
        return {
          consumed: false,
          focusedFieldId: this.focusedFieldId,
          changedFieldId: null,
          submittedFieldId: null,
        }
    }
  }

  getFocusedFieldId(): string | null {
    return this.focusedFieldId
  }

  getHoveredInteractionId(): string | null {
    return this.hoveredInteractionId
  }

  getPressedInteractionId(): string | null {
    return this.pressedInteractionId
  }

  getFieldState(fieldId: string): BitmapUiFieldState | null {
    const field = this.fields.get(fieldId)
    return field ? cloneFieldState(field) : null
  }

  setFieldValue(fieldId: string, value: string, options: BitmapUiSetFieldValueOptions = {}): boolean {
    const field = this.fields.get(fieldId)
    if (!field) return false
    const sanitizedValue = field.type === 'input' ? value.replace(/\r?\n/g, '') : value
    const previousValue = field.value
    const nextValue = field.maxLength !== null ? sanitizedValue.slice(0, field.maxLength) : sanitizedValue
    const caretOption = options.caret ?? 'end'
    const nextCaret =
      caretOption === 'preserve'
        ? clamp(field.caret, 0, nextValue.length)
        : caretOption === 'start'
          ? 0
          : caretOption === 'end'
            ? nextValue.length
            : clamp(Math.round(caretOption), 0, nextValue.length)
    const valueChanged = previousValue !== nextValue
    const caretChanged = field.caret !== nextCaret
    field.value = nextValue
    field.caret = nextCaret
    field.preferredColumn = null
    if (valueChanged) this.rebuild()
    else if (caretChanged && this.caretVisible && this.focusedFieldId === fieldId) this.repaintFields(fieldId)
    return valueChanged || caretChanged
  }

  setFocusedFieldId(fieldId: string | null): boolean {
    const previousFocus = this.focusedFieldId
    const didChange = this.focusField(fieldId)
    if (didChange && this.caretVisible) this.repaintFields(previousFocus, this.focusedFieldId)
    return didChange
  }

  setCaretVisible(visible: boolean): void {
    if (this.caretVisible === visible) return
    this.caretVisible = visible
    if (this.focusedFieldId) this.repaintFields(this.focusedFieldId)
  }

  registerDynamicRegion(nodeId: string, painter: DynamicRegionPainter): void {
    this.dynamicRegions.set(nodeId, painter)
  }

  unregisterDynamicRegion(nodeId: string): void {
    this.dynamicRegions.delete(nodeId)
    this.resolvedDynamicRects.delete(nodeId)
  }

  rebuildDynamic(): void {
    if (this.disposed || (this.dynamicRegions.size === 0 && this.frequencyAnalyzerStates.size === 0)) return
    let changed = this.resolvedDynamicRects.size > 0
    for (const state of this.frequencyAnalyzerStates.values()) {
      const spectrumChanged = updateAnalyzerMagnitudes(state.node, state.magnitudes)
      // The shared blue-noise image can finish loading between frames.
      changed ||= spectrumChanged || state.node.dither === 'bluenoise'
    }
    if (!changed) return
    for (const state of this.frequencyAnalyzerStates.values()) {
      restoreBufferRect(this.pixelBuffer, this.textureWidth, state.baseRect, state.basePixels)
      renderFrequencyAnalyzer(this.pixelBuffer, this.textureWidth, state.node, state.clipRect, state.magnitudes)
    }
    this.paintDynamicRegions()
    this.texture.needsUpdate = true
  }

  private resolveDynamicRects(root: ResolvedNode): void {
    this.resolvedDynamicRects.clear()
    this.hasAnimatedGradient = false
    const walk = (node: ResolvedNode): void => {
      if (this.dynamicRegions.has(node.nodeId)) {
        const cb = node.contentBox
        this.resolvedDynamicRects.set(node.nodeId, { x: cb.x, y: cb.y, width: cb.width, height: cb.height })
      }
      if (node.kind === 'view' && node.gradient?.animatedDither) this.hasAnimatedGradient = true
      if (node.kind === 'view' || node.kind === 'table') {
        for (const child of node.children) walk(child)
      }
    }
    walk(root)
  }

  private paintDynamicRegions(): void {
    for (const [nodeId, painter] of this.dynamicRegions) {
      const rect = this.resolvedDynamicRects.get(nodeId)
      if (!rect) continue
      painter(this.pixelBuffer, this.textureWidth, this.textureHeight, rect)
    }
  }

  getNodeRect(nodeId: string): { x: number; y: number; width: number; height: number } | null {
    if (!this.lastResolvedRoot) return null
    const walk = (node: ResolvedNode): { x: number; y: number; width: number; height: number } | null => {
      if (node.nodeId === nodeId) {
        const cb = node.contentBox
        return { x: cb.x, y: cb.y, width: cb.width, height: cb.height }
      }
      if (node.kind === 'view' || node.kind === 'table') {
        for (const child of node.children) {
          const found = walk(child)
          if (found) return found
        }
      }
      return null
    }
    return walk(this.lastResolvedRoot)
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    this.texture.dispose()
  }
}

export const createBitmapUiElement = (settings: BitmapUiElementSettings): BitmapUiElement => {
  return new BitmapUiElementImpl(settings)
}
