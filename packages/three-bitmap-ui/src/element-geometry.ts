import type { Rect } from './text-layout'

export const clamp = (value: number, min: number, max: number): number => Math.max(min, Math.min(max, value))

export const rectContains = (rect: Rect, x: number, y: number): boolean => {
  return x >= rect.x && y >= rect.y && x < rect.x + rect.width && y < rect.y + rect.height
}

export const intersectRect = (a: Rect, b: Rect): Rect | null => {
  const x = Math.max(a.x, b.x)
  const y = Math.max(a.y, b.y)
  const right = Math.min(a.x + a.width, b.x + b.width)
  const bottom = Math.min(a.y + a.height, b.y + b.height)
  const width = right - x
  const height = bottom - y
  if (width <= 0 || height <= 0) return null
  return { x, y, width, height }
}

export const unionRect = (a: Rect | null, b: Rect): Rect => {
  if (!a) return b
  const x = Math.min(a.x, b.x)
  const y = Math.min(a.y, b.y)
  return {
    x,
    y,
    width: Math.max(a.x + a.width, b.x + b.width) - x,
    height: Math.max(a.y + a.height, b.y + b.height) - y,
  }
}

export const insetRect = (rect: Rect, amount: number): Rect => {
  const nextAmount = Math.max(0, amount)
  const width = Math.max(0, rect.width - nextAmount * 2)
  const height = Math.max(0, rect.height - nextAmount * 2)
  return {
    x: rect.x + nextAmount,
    y: rect.y + nextAmount,
    width,
    height,
  }
}
