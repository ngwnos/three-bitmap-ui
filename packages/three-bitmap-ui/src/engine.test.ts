import { describe, expect, it } from 'bun:test'
import { Mesh, MeshBasicMaterial, PlaneGeometry } from 'three'

import { Button, FrequencyAnalyzer, SegmentedControl, Stepper } from './component'
import { createBitmapUiAtlas } from './atlas'
import { createBitmapUiElement } from './element'
import { BitmapUiTextureUpload, createBitmapDataTexture } from './element-texture'
import { createBitmapUiSurface } from './surface'
import { createRichTextLayout, type ResolvedTextStyle } from './text-layout'
import type {
  BitmapUiDebugRichTextNode,
  BitmapUiDocument,
  BitmapUiFontAtlas,
  BitmapUiNode,
  BitmapUiPalette,
  BitmapUiTableNode,
  BitmapUiViewNode,
} from './types'

const createTestFont = (options: {
  id: string
  label: string
  cellWidth: number
  cellHeight: number
  advanceWidth: number
  lineAdvance: number
  ascent: number
  descent: number
}): BitmapUiFontAtlas => {
  const glyphCount = 128
  const atlasColumns = 16
  const atlasRows = Math.ceil(glyphCount / atlasColumns)
  const atlasWidth = atlasColumns * options.cellWidth
  const atlasHeight = atlasRows * options.cellHeight
  const atlasData = new Uint8Array(atlasWidth * atlasHeight * 4)
  for (let index = 0; index < atlasData.length; index += 4) {
    atlasData[index] = 255
    atlasData[index + 1] = 255
    atlasData[index + 2] = 255
    atlasData[index + 3] = 255
  }

  return {
    id: options.id,
    label: options.label,
    cellWidth: options.cellWidth,
    cellHeight: options.cellHeight,
    advanceWidth: options.advanceWidth,
    lineAdvance: options.lineAdvance,
    ascent: options.ascent,
    descent: options.descent,
    internalLeading: 0,
    externalLeading: 0,
    firstCode: 0,
    glyphCount,
    defaultCode: 32,
    atlasColumns,
    atlasRows,
    atlasWidth,
    atlasHeight,
    atlasData,
    lookupGlyphCode: (glyph) => glyph.charCodeAt(0) || 32,
  }
}

const TALL_FONT = createTestFont({
  id: 'test-tall',
  label: 'Test Tall',
  cellWidth: 8,
  cellHeight: 16,
  advanceWidth: 8,
  lineAdvance: 16,
  ascent: 12,
  descent: 4,
})

const SHORT_FONT = createTestFont({
  id: 'test-short',
  label: 'Test Short',
  cellWidth: 6,
  cellHeight: 8,
  advanceWidth: 6,
  lineAdvance: 8,
  ascent: 6,
  descent: 2,
})

const TEST_PALETTE: BitmapUiPalette = {
  background: { r: 0, g: 0, b: 0 },
  panelFill: { r: 0.1, g: 0.1, b: 0.1 },
  panelBorder: { r: 0.4, g: 0.4, b: 0.4 },
  chromeFill: { r: 0.1, g: 0.1, b: 0.1 },
  chromeBorder: { r: 0.6, g: 0.6, b: 0.6 },
  inputFill: { r: 0.05, g: 0.05, b: 0.05 },
  inputBorder: { r: 0.5, g: 0.5, b: 0.5 },
  selectionFill: { r: 0.2, g: 0.2, b: 0.8, a: 0.5 },
  caret: { r: 1, g: 1, b: 1 },
  normalText: { r: 1, g: 1, b: 1 },
  accentText: { r: 1, g: 0.9, b: 0.2 },
  dimOpacity: 0.5,
}

const DEFAULT_TEXT_STYLE: ResolvedTextStyle = {
  font: TALL_FONT,
  pixelScale: 1,
  lineGap: 0,
  textAlign: 'start',
  tone: 'normal',
  color: null,
}

const createSurface = (document: BitmapUiDocument, logicalWidth: number, logicalHeight: number) => {
  return createBitmapUiSurface({
    font: TALL_FONT,
    palette: TEST_PALETTE,
    document,
    logicalWidth,
    logicalHeight,
  })
}

const getPixel = (snapshot: { readonly width: number; readonly rgba: Uint8Array }, x: number, y: number) => {
  const offset = (y * snapshot.width + x) * 4
  return {
    r: snapshot.rgba[offset] ?? 0,
    g: snapshot.rgba[offset + 1] ?? 0,
    b: snapshot.rgba[offset + 2] ?? 0,
    a: snapshot.rgba[offset + 3] ?? 0,
  }
}

describe('bitmap ui engine', () => {
  it('stops running blur passes after removing the final backdrop element', () => {
    const atlas = createBitmapUiAtlas()
    const draws: unknown[] = []
    let depthClears = 0
    const renderer = {
      autoClear: true,
      getRenderTarget: () => null,
      setRenderTarget() {},
      clearDepth() { depthClears += 1 },
      render(scene: unknown) { draws.push(scene) },
    } as never
    const drawCount = () => {
      const before = draws.length
      atlas.render(renderer)
      return draws.length - before
    }
    const add = (id: string) => atlas.addElement({
      position: { x: 0, y: 0 }, depth: 0, backdropBlur: 2,
      settings: {
        id, logicalWidth: 8, logicalHeight: 8, font: TALL_FONT, palette: TEST_PALETTE,
        document: { root: { kind: 'view', id: 'root', direction: 'column', children: [] } },
      },
    })
    try {
      atlas.setCrtSize(32, 24)
      expect(drawCount()).toBe(2)
      add('first')
      add('second')
      expect(drawCount()).toBe(4)
      atlas.removeElement('first')
      expect(drawCount()).toBe(4)
      atlas.removeElement('second')
      expect(drawCount()).toBe(2)
      add('third')
      expect(drawCount()).toBe(4)
      expect(depthClears).toBe(0)

      const custom = new Mesh(new PlaneGeometry(), new MeshBasicMaterial())
      atlas.gpuScene.add(custom)
      try {
        expect(drawCount()).toBe(4)
        expect(depthClears).toBe(1)
      } finally {
        atlas.gpuScene.remove(custom)
        custom.geometry.dispose()
        custom.material.dispose()
      }
    } finally {
      atlas.dispose()
    }
  })

  it('applies size, font, and document changes in one texture update', () => {
    const document: BitmapUiDocument = { root: { kind: 'text', id: 'root', text: 'old' } }
    const element = createBitmapUiElement({
      id: 'batch', font: TALL_FONT, palette: TEST_PALETTE, document, logicalWidth: 32, logicalHeight: 24,
    })
    try {
      const version = element.texture.version
      element.updateSettings({ logicalWidth: 32, logicalHeight: 24, pixelScale: 1, defaultLineGap: 0 })
      element.setCaretVisible(false)
      expect(element.texture.version).toBe(version)
      element.updateSettings({
        logicalWidth: 64, font: SHORT_FONT, document: { root: { kind: 'text', id: 'root', text: 'new' } },
      })
      expect(element.texture.version).toBe(version + 1)
      expect(element.exportDebugSnapshot()).toMatchObject({ width: 64, height: 24, font: { id: SHORT_FONT.id } })
    } finally {
      element.dispose()
    }
  })

  it('repaints caret changes identically to a full paint across clipped siblings', () => {
    const document: BitmapUiDocument = {
      fields: { first: { type: 'input', value: 'first' }, second: { type: 'input', value: 'other' } },
      root: {
        kind: 'view', id: 'root', direction: 'column',
        children: [
          { kind: 'input', id: 'first', fieldId: 'first', width: 60, height: 20 },
          { kind: 'input', id: 'second', fieldId: 'second', width: 60, height: 20 },
        ],
      },
    }
    const element = createBitmapUiElement({
      id: 'caret', font: TALL_FONT, palette: TEST_PALETTE, document, logicalWidth: 64, logicalHeight: 44,
    })
    try {
      const assertMatchesFullPaint = () => {
        const incremental = element.exportSnapshot().rgba
        element.setDocument(document)
        expect(element.exportSnapshot().rgba).toEqual(incremental)
      }
      const initial = element.exportSnapshot().rgba
      element.setFocusedFieldId('first')
      expect(element.exportSnapshot().rgba).not.toEqual(initial)
      assertMatchesFullPaint()
      element.handleKeyDown({ key: 'ArrowLeft' })
      assertMatchesFullPaint()
      element.setFocusedFieldId('second')
      assertMatchesFullPaint()
      element.setCaretVisible(false)
      expect(element.exportSnapshot().rgba).toEqual(initial)
      assertMatchesFullPaint()
    } finally {
      element.dispose()
    }
  })

  it('hits the last painted interaction and ignores content outside ancestor clips', () => {
    const button = (id: string, x: number, y: number, color: BitmapUiPalette['normalText']): BitmapUiNode => ({
      id, kind: 'view', direction: 'column', position: 'absolute', x, y, width: 20, height: 12,
      backgroundColor: color, interaction: { id }, children: [],
    })
    const red = { r: 1, g: 0, b: 0 }
    const green = { r: 0, g: 1, b: 0 }
    const element = createBitmapUiElement({
      id: 'hits', font: TALL_FONT, palette: TEST_PALETTE, logicalWidth: 64, logicalHeight: 64,
      document: {
        root: {
          kind: 'view', id: 'root', direction: 'column', children: [
            button('z-front', 0, 0, green),
            button('a-back', 0, 0, red),
            {
              kind: 'view', id: 'scroller', direction: 'column', position: 'absolute', x: 0, y: 20,
              width: 32, height: 10, clip: true, children: [button('clipped', 4, 5, red)],
            },
          ],
        },
      },
    })
    try {
      expect(getPixel(element.exportSnapshot(), 6, 5)).toMatchObject({ r: 0, g: 255 })
      expect(element.handlePointerDown({ x: 6, y: 5 }).pressedInteractionId).toBe('z-front')
      expect(element.handlePointerDown({ x: 6, y: 28 }).pressedInteractionId).toBe('clipped')
      expect(element.handlePointerUp({ x: 6, y: 32 }).clickedInteractionId).toBeNull()
      expect(element.handlePointerDown({ x: 6, y: 32 }).consumed).toBe(false)
    } finally {
      element.dispose()
    }
  })

  it('aligns mixed rich text runs on a shared baseline', () => {
    const layout = createRichTextLayout(
      [
        { text: 'AB', font: TALL_FONT },
        { text: 'xy', font: SHORT_FONT },
      ],
      false,
      Number.POSITIVE_INFINITY,
      DEFAULT_TEXT_STYLE,
    )

    expect(layout.lines).toHaveLength(1)
    expect(layout.contentWidth).toBe(28)
    expect(layout.contentHeight).toBe(16)
    expect(layout.lines[0]).toMatchObject({
      width: 28,
      ascent: 12,
      descent: 4,
      baseline: 12,
    })
    expect(layout.lines[0]?.fragments.map((fragment) => fragment.font.id)).toEqual([
      'test-tall',
      'test-short',
    ])
    expect(layout.lines[0]?.fragments.map((fragment) => fragment.x)).toEqual([0, 16])
    expect(layout.lines[0]?.fragments.map((fragment) => fragment.ascent)).toEqual([12, 6])
  })

  it('wraps rich text on whitespace without carrying the break into the next line', () => {
    const layout = createRichTextLayout(
      [{ text: 'AA BB', font: TALL_FONT }],
      true,
      16,
      DEFAULT_TEXT_STYLE,
    )

    expect(layout.lines.map((line) => line.fragments.map((fragment) => fragment.text).join(''))).toEqual([
      'AA',
      'BB',
    ])
    expect(layout.contentHeight).toBe(32)
  })

  it('distributes flex remainder without exceeding the available width', () => {
    const root: BitmapUiViewNode = {
      kind: 'view',
      id: 'root',
      direction: 'row',
      gap: 0,
      children: [
        { kind: 'spacer', id: 'a', flex: 1 },
        { kind: 'spacer', id: 'b', flex: 1 },
        { kind: 'spacer', id: 'c', flex: 1 },
      ],
    }
    const surface = createSurface({ root, fields: {} }, 2, 1)

    try {
      const snapshot = surface.exportDebugSnapshot()
      if (snapshot.root.kind !== 'view') {
        throw new Error(`Expected a view root, received ${snapshot.root.kind}.`)
      }

      const widths = snapshot.root.children.map((child) => child.box.width)
      expect(widths).toEqual([1, 1, 0])
      expect(widths.reduce((sum, value) => sum + value, 0)).toBe(2)
    } finally {
      surface.dispose()
    }
  })

  it('renders higher z-index layers on top of lower ones', () => {
    const root: BitmapUiViewNode = {
      kind: 'view',
      id: 'root',
      direction: 'column',
      children: [
        {
          kind: 'view',
          id: 'backdrop',
          position: 'absolute',
          x: 1,
          y: 1,
          width: 4,
          height: 4,
          direction: 'column',
          backgroundColor: { r: 1, g: 0, b: 0 },
          children: [],
          zIndex: 0,
        },
        {
          kind: 'view',
          id: 'highlight',
          position: 'absolute',
          x: 2,
          y: 2,
          width: 2,
          height: 2,
          direction: 'column',
          backgroundColor: { r: 0, g: 0, b: 1 },
          children: [],
          zIndex: 10,
        },
      ],
    }
    const surface = createSurface({ root, fields: {} }, 6, 6)

    try {
      const snapshot = surface.exportSnapshot()
      expect(getPixel(snapshot, 1, 1)).toMatchObject({ r: 255, g: 0, b: 0, a: 255 })
      expect(getPixel(snapshot, 2, 2)).toMatchObject({ r: 0, g: 0, b: 255, a: 255 })
    } finally {
      surface.dispose()
    }
  })

  it('styles button state from runtime hover and pressed ids', () => {
    const button = Button({
      id: 'demo-button',
      label: 'PRESS',
      interactionId: 'demo:button',
      runtime: {
        nowMs: 0,
        blinkVisible: true,
        hoveredInteractionId: 'demo:button',
        pressedInteractionId: 'demo:button',
        focusedFieldId: null,
      },
      textStyle: { font: TALL_FONT, color: null },
    })

    expect(button).toMatchObject({
      kind: 'view',
      id: 'demo-button',
      backgroundColor: '#8af3b6',
      borderColor: '#effff9',
      interaction: { id: 'demo:button', role: 'button' },
    })
    expect(button.children[0]).toMatchObject({
      kind: 'text',
      id: 'demo-button-label',
      text: 'PRESS',
      textStyle: { color: '#081015' },
    })
  })

  it('builds steppers with decrement and increment buttons around the value', () => {
    const stepper = Stepper({
      id: 'volume',
      valueLabel: '04',
      decrementInteractionId: 'volume:dec',
      incrementInteractionId: 'volume:inc',
      valueTextStyle: { font: TALL_FONT, color: null },
      buttonProps: { textStyle: { font: TALL_FONT, color: null } },
    })

    expect(stepper).toMatchObject({
      kind: 'view',
      id: 'volume',
      direction: 'row',
    })
    expect(stepper.children).toHaveLength(3)
    expect(stepper.children[0]).toMatchObject({
      id: 'volume-dec',
      interaction: { id: 'volume:dec', role: 'button' },
    })
    expect(stepper.children[1]).toMatchObject({
      kind: 'text',
      id: 'volume-value',
      text: '04',
    })
    expect(stepper.children[2]).toMatchObject({
      id: 'volume-inc',
      interaction: { id: 'volume:inc', role: 'button' },
    })
  })

  it('marks the selected segmented control option as active', () => {
    const control = SegmentedControl({
      id: 'mode',
      selectedValue: 'frequency',
      options: [
        { value: 'height', label: 'HGT' },
        { value: 'frequency', label: 'FRQ' },
        { value: 'magnitude', label: 'MAG' },
      ] as const,
      buttonProps: { textStyle: { font: TALL_FONT, color: null } },
    })

    expect(control).toMatchObject({
      kind: 'view',
      id: 'mode',
      direction: 'row',
    })
    expect(control.children).toHaveLength(3)
    expect(control.children[0]).toMatchObject({
      id: 'mode-height',
      backgroundColor: '#091219',
    })
    expect(control.children[1]).toMatchObject({
      id: 'mode-frequency',
      backgroundColor: '#17303b',
      borderColor: '#66d8c6',
      interaction: { id: 'mode:frequency', role: 'button' },
    })
  })

  it('tracks interactive hover and click targets with child priority', () => {
    const root: BitmapUiViewNode = {
      kind: 'view',
      id: 'root',
      direction: 'column',
      children: [
        {
          kind: 'view',
          id: 'panel',
          position: 'absolute',
          x: 1,
          y: 1,
          width: 10,
          height: 6,
          direction: 'column',
          interaction: { id: 'panel' },
          backgroundColor: { r: 0.1, g: 0.1, b: 0.1 },
          children: [
            {
              kind: 'view',
              id: 'button',
              position: 'absolute',
              x: 2,
              y: 2,
              width: 4,
              height: 2,
              direction: 'column',
              interaction: { id: 'button' },
              backgroundColor: { r: 0.2, g: 0.2, b: 0.8 },
              children: [],
            },
          ],
        },
      ],
    }
    const surface = createSurface({ root, fields: {} }, 16, 10)

    try {
      expect(surface.handlePointerMove({ x: 4, y: 4 })).toMatchObject({
        hoveredInteractionId: 'button',
        pressedInteractionId: null,
        clickedInteractionId: null,
        consumed: true,
      })
      expect(surface.handlePointerDown({ x: 4, y: 4 })).toMatchObject({
        hoveredInteractionId: 'button',
        pressedInteractionId: 'button',
        clickedInteractionId: null,
        consumed: true,
      })
      expect(surface.handlePointerUp({ x: 4, y: 4 })).toMatchObject({
        hoveredInteractionId: 'button',
        pressedInteractionId: null,
        clickedInteractionId: 'button',
        consumed: true,
      })
      expect(surface.exportDebugSnapshot()).toMatchObject({
        hoveredInteractionId: 'button',
        pressedInteractionId: null,
      })
    } finally {
      surface.dispose()
    }
  })

  it('supports field submission, programmatic field values, and caret visibility', () => {
    const root: BitmapUiViewNode = {
      kind: 'view',
      id: 'root',
      direction: 'column',
      children: [
        {
          kind: 'input',
          id: 'prompt',
          fieldId: 'prompt',
          width: 24,
        },
      ],
    }
    const surface = createSurface({
      root,
      fields: {
        prompt: {
          type: 'input',
          value: '',
          placeholder: 'command',
        },
      },
    }, 32, 8)

    try {
      expect(surface.setFocusedFieldId('prompt')).toBe(true)
      expect(surface.setFieldValue('prompt', 'trace west', { caret: 'end' })).toBe(true)
      expect(surface.getFieldState('prompt')).toMatchObject({
        value: 'trace west',
        caret: 10,
      })
      expect(surface.handleKeyDown({ key: 'Enter' })).toMatchObject({
        consumed: true,
        submittedFieldId: 'prompt',
        changedFieldId: null,
        focusedFieldId: 'prompt',
      })
      surface.setCaretVisible(false)
      expect(surface.exportDebugSnapshot()).toMatchObject({
        focusedFieldId: 'prompt',
        caretVisible: false,
      })
    } finally {
      surface.dispose()
    }
  })

  it('preserves focused field when clicking non-field interaction targets', () => {
    const root: BitmapUiViewNode = {
      kind: 'view',
      id: 'root',
      direction: 'column',
      children: [
        {
          kind: 'input',
          id: 'prompt',
          fieldId: 'prompt',
          width: 24,
        },
        {
          kind: 'view',
          id: 'button',
          position: 'absolute',
          x: 16,
          y: 20,
          width: 12,
          height: 6,
          direction: 'column',
          interaction: { id: 'button' },
          backgroundColor: { r: 0.2, g: 0.2, b: 0.8 },
          children: [],
        },
      ],
    }
    const surface = createSurface({
      root,
      fields: {
        prompt: {
          type: 'input',
          value: 'trace west',
          placeholder: 'command',
        },
      },
    }, 32, 24)

    try {
      expect(surface.setFocusedFieldId('prompt')).toBe(true)
      expect(surface.getFocusedFieldId()).toBe('prompt')
      expect(surface.handlePointerDown({ x: 18, y: 22 })).toMatchObject({
        hoveredInteractionId: 'button',
        pressedInteractionId: 'button',
        consumed: true,
      })
      expect(surface.getFocusedFieldId()).toBe('prompt')
    } finally {
      surface.dispose()
    }
  })

  it('measures table columns and preserves rich text fragments in the debug snapshot', () => {
    const root: BitmapUiTableNode = {
      kind: 'table',
      id: 'schedule',
      columns: [
        { id: 'time', width: 4, textAlign: 'end' },
        { id: 'item', width: 'fill' },
      ],
      headerRow: {
        id: 'hdr',
        cells: {
          time: { text: 'TIME', tone: 'accent' },
          item: { text: 'ITEM', tone: 'accent' },
        },
      },
      rows: [
        {
          id: 'r1',
          cells: {
            time: { text: '0815' },
            item: {
              runs: [
                { text: 'NOVA ', font: TALL_FONT },
                { text: 'LAB', font: SHORT_FONT, color: { r: 0, g: 1, b: 0 } },
              ],
            },
          },
        },
        {
          id: 'r2',
          cells: {
            time: { text: '0900' },
            item: { text: 'WEATHER', wrap: true },
          },
        },
      ],
      columnGap: 1,
      rowGap: 1,
    }
    const surface = createSurface({ root, fields: {} }, 18, 64)

    try {
      const snapshot = surface.exportDebugSnapshot()
      if (snapshot.root.kind !== 'table') {
        throw new Error(`Expected a table root, received ${snapshot.root.kind}.`)
      }

      expect(snapshot.root.columns).toEqual([
        { id: 'time', width: 4, textAlign: 'end' },
        { id: 'item', width: 13, textAlign: 'start' },
      ])
      expect(snapshot.root.rowCount).toBe(3)
      expect(snapshot.root.headerRowId).toBe('hdr')
      expect(snapshot.root.children).toHaveLength(6)

      const richCell = snapshot.root.children.find((node): node is BitmapUiDebugRichTextNode => node.kind === 'richText')
      expect(richCell?.nodeId).toBe('schedule:r1:item')
      expect(richCell?.richTextLayout.lines[0]?.fragments.map((fragment) => fragment.font.id)).toEqual([
        'test-tall',
        'test-short',
      ])
    } finally {
      surface.dispose()
    }
  })

  it('dynamic overlay produces same output as full rebuild', () => {
    const makeDoc = (barHeight: number): BitmapUiDocument => ({
      backgroundColor: { r: 0, g: 0, b: 0 },
      root: {
        kind: 'view',
        id: 'root',
        direction: 'column',
        gap: 2,
        children: [
          {
            kind: 'text',
            id: 'static-label',
            text: 'STATIC LABEL',
          },
          {
            kind: 'view',
            id: 'graph-canvas',
            direction: 'row',
            gap: 0,
            width: 40,
            height: 20,
            backgroundColor: { r: 0.05, g: 0.05, b: 0.1 },
            dynamic: true,
            children: [
              {
                kind: 'view',
                id: 'bar-a',
                direction: 'column',
                width: 8,
                height: barHeight,
                backgroundColor: { r: 0, g: 1, b: 0.5 },
                position: 'absolute',
                x: 0,
                y: 20 - barHeight,
                children: [],
              },
              {
                kind: 'view',
                id: 'bar-b',
                direction: 'column',
                width: 8,
                height: barHeight + 3,
                backgroundColor: { r: 0, g: 1, b: 0.5 },
                position: 'absolute',
                x: 10,
                y: 20 - (barHeight + 3),
                children: [],
              },
            ],
          },
        ],
      },
    })

    // Full rebuild reference
    const fullSurface = createSurface(makeDoc(10), 80, 60)
    try {
      const fullSnapshot = fullSurface.exportSnapshot()

      // Dynamic overlay path: create with initial doc, then update dynamicOnly
      const dynamicSurface = createSurface(makeDoc(5), 80, 60)
      try {
        // Now update with the same bar heights as the full surface, using dynamicOnly
        dynamicSurface.setDocument(makeDoc(10), { dynamicOnly: true })
        const dynamicSnapshot = dynamicSurface.exportSnapshot()

        // Compare every pixel
        let mismatches = 0
        for (let i = 0; i < fullSnapshot.rgba.length; i++) {
          if (fullSnapshot.rgba[i] !== dynamicSnapshot.rgba[i]) {
            mismatches++
          }
        }
        expect(mismatches).toBe(0)
      } finally {
        dynamicSurface.dispose()
      }
    } finally {
      fullSurface.dispose()
    }
  })

  it('repaints frequency analyzers through rebuildDynamic without a full document rebuild', () => {
    const spectrum = new Float32Array([0.25, 0.75, 0.4])
    const document: BitmapUiDocument = {
      backgroundColor: { r: 0, g: 0, b: 0 },
      root: {
        kind: 'view',
        id: 'root',
        direction: 'column',
        padding: 0,
        gap: 0,
        children: [
          FrequencyAnalyzer({
            id: 'analyzer',
            width: 11,
            height: 8,
            padding: 0,
            borderWidth: 0,
            backgroundColor: { r: 0, g: 0, b: 0 },
            spectrum,
            binWidth: 2,
            gap: 1,
            colorMode: 'magnitude',
            gradientColors: [[255, 64, 32], [255, 255, 128]],
            dither: 'smooth',
          }),
        ],
      },
    }
    const element = createBitmapUiElement({
      id: 'analyzer', font: TALL_FONT, palette: TEST_PALETTE, document, logicalWidth: 11, logicalHeight: 8,
    })

    try {
      const before = element.exportSnapshot()
      expect(getPixel(before, 0, 7).a).toBe(255)
      expect(getPixel(before, 3, 1)).toMatchObject({ r: 0, g: 0, b: 0, a: 255 })

      const version = element.texture.version
      element.rebuildDynamic()
      expect(element.texture.version).toBe(version)
      spectrum[0] = 1
      spectrum[1] = 0
      element.rebuildDynamic()
      expect(element.texture.version).toBe(version + 1)

      const after = element.exportSnapshot()
      expect(getPixel(after, 0, 1).a).toBe(255)
      expect(getPixel(after, 0, 1).r).toBeGreaterThan(0)
      expect(getPixel(after, 3, 7)).toMatchObject({ r: 0, g: 0, b: 0, a: 255 })
    } finally {
      element.dispose()
    }
  })

  it('keeps higher layers above a changing analyzer and skips idle blue-noise uploads', () => {
    const spectrum = new Float32Array([0.1, 0.1, 0.1])
    const document: BitmapUiDocument = {
      root: {
        kind: 'view', id: 'root', direction: 'column', children: [
          FrequencyAnalyzer({ id: 'analyzer', width: 18, height: 16, spectrum, binWidth: 4, gap: 1, dither: 'bluenoise' }),
          {
            kind: 'view', id: 'overlay', direction: 'column', zIndex: 1, position: 'absolute', x: 3, y: 4,
            width: 6, height: 5, backgroundColor: { r: 1, g: 0, b: 0 }, children: [],
          },
        ],
      },
    }
    const element = createBitmapUiElement({
      id: 'layered-analyzer', font: TALL_FONT, palette: TEST_PALETTE, document, logicalWidth: 24, logicalHeight: 20,
    })
    try {
      const before = element.exportSnapshot().rgba
      const version = element.texture.version
      element.rebuildDynamic()
      expect(element.texture.version).toBe(version)
      spectrum.fill(1)
      element.rebuildDynamic()
      const changed = element.exportSnapshot()
      expect(changed.rgba).not.toEqual(before)
      expect(getPixel(changed, 6, 5)).toEqual({ r: 255, g: 0, b: 0, a: 255 })
      element.setDocument(document)
      expect(element.exportSnapshot().rgba).toEqual(changed.rgba)
    } finally {
      element.dispose()
    }
  })

  it('uploads combined paint damage and falls back after texture reallocation', () => {
    const texture = createBitmapDataTexture(new Uint8Array(320 * 240 * 4).fill(174), 320, 240, 'damage-test')
    const upload = new BitmapUiTextureUpload(texture)
    const fullUploads: string[] = []
    const patches: object[] = []
    const renderer = {
      initialized: true,
      backend: { isWebGPUBackend: true },
      initTexture: (value: typeof texture) => fullUploads.push(value.name),
      copyTextureToTexture: (source: typeof texture, destination: typeof texture, _region: unknown, origin: { x: number; y: number }) => {
        const { width, height, data } = source.image
        patches.push({ x: origin.x, y: origin.y, width, height, firstByte: (data as Uint8Array)[0], dataReady: destination.source.dataReady })
      },
    } as never

    try {
      upload.sync(renderer)
      upload.invalidate({ x: 10, y: 15, width: 5, height: 10 })
      upload.invalidate({ x: 16, y: 20, width: 5, height: 7 })
      upload.sync(renderer)
      upload.sync(renderer)

      expect(fullUploads).toEqual(['damage-test'])
      expect(patches).toEqual([{ x: 10, y: 15, width: 11, height: 12, firstByte: 174, dataReady: false }])
      expect(texture.source.dataReady).toBe(true)

      texture.dispose()
      upload.invalidate({ x: 10, y: 15, width: 5, height: 10 })
      upload.sync(renderer)
      expect(fullUploads).toEqual(['damage-test', 'damage-test'])
      expect(patches).toHaveLength(1)
    } finally {
      upload.dispose()
      texture.dispose()
    }
  })
})
