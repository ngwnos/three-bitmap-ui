import * as THREE from 'three'
import type { WebGPURenderer } from 'three/webgpu'
import { unionRect } from './element-geometry'
import type { Rect } from './text-layout'

const MIN_PIXELS_FOR_PARTIAL_UPLOAD = 256 * 256

// Bitmap row 0 is the top row. See COORDINATES.md.
export const createBitmapDataTexture = (data: Uint8Array, width: number, height: number, name: string): THREE.DataTexture => {
  const texture = new THREE.DataTexture(data, width, height)
  texture.name = name
  texture.magFilter = THREE.NearestFilter
  texture.minFilter = THREE.NearestFilter
  texture.wrapS = THREE.ClampToEdgeWrapping
  texture.wrapT = THREE.ClampToEdgeWrapping
  texture.generateMipmaps = false
  texture.unpackAlignment = 1
  texture.flipY = false
  texture.colorSpace = THREE.NoColorSpace
  texture.needsUpdate = true
  return texture
}

export class BitmapUiTextureUpload {
  private readonly texture: THREE.DataTexture
  private damage: Rect | null = null
  private fullUpload = true
  private version: number
  private renderer: WebGPURenderer | null = null
  private patch: { texture: THREE.DataTexture; data: Uint8Array; width: number; height: number } | null = null
  private readonly origin = new THREE.Vector2()

  constructor(texture: THREE.DataTexture) {
    this.texture = texture
    this.version = texture.version
    texture.addEventListener('dispose', this.reset)
  }

  invalidate(region?: Rect): void {
    if (!region || this.version !== this.texture.version) this.fullUpload = true
    if (!this.fullUpload && region) this.damage = unionRect(this.damage, region)
    this.texture.needsUpdate = true
    this.version = this.texture.version
  }

  sync(renderer: WebGPURenderer): void {
    // The default texture upload covers WebGL, uninitialized renderers, and
    // callers using the public DataTexture without the atlas or surface.
    if (!renderer.initialized || !renderer.backend || !('isWebGPUBackend' in renderer.backend)) return
    const texture = this.texture
    const externalUpdate = this.version !== texture.version
    if (this.renderer === renderer && !this.fullUpload && !this.damage && !externalUpdate) return
    const region = this.damage
    const { width, height, data } = texture.image
    const pixels = width * height
    if (
      region && this.renderer === renderer && !this.fullUpload && !externalUpdate
      && pixels >= MIN_PIXELS_FOR_PARTIAL_UPLOAD && region.width * region.height * 4 <= pixels
      && texture.source.dataReady && !texture.onUpdate && !texture.generateMipmaps
      && !texture.flipY && !texture.premultiplyAlpha && texture.colorSpace === THREE.NoColorSpace
      && texture.format === THREE.RGBAFormat && texture.type === THREE.UnsignedByteType && data instanceof Uint8Array
    ) {
      const patch = this.getPatch(region.width, region.height)
      const rowBytes = region.width * 4
      for (let y = 0; y < region.height; y += 1) {
        const start = ((region.y + y) * width + region.x) * 4
        patch.data.set(data.subarray(start, start + rowBytes), y * rowBytes)
      }
      patch.texture.needsUpdate = true
      this.origin.set(region.x, region.y)
      // Three updates both texture versions before the GPU copy. Suppress the
      // destination's full CPU upload during this call, then restore its source.
      texture.source.dataReady = false
      try {
        renderer.copyTextureToTexture(patch.texture, texture, null, this.origin)
      } catch (error) {
        this.fullUpload = true
        texture.needsUpdate = true
        throw error
      } finally {
        texture.source.dataReady = true
      }
    } else {
      renderer.initTexture(texture)
    }
    this.renderer = renderer
    this.version = texture.version
    this.damage = null
    this.fullUpload = false
  }

  private getPatch(width: number, height: number) {
    if (!this.patch || this.patch.width !== width || this.patch.height !== height) {
      this.patch?.texture.dispose()
      const data = new Uint8Array(width * height * 4)
      this.patch = { data, width, height, texture: createBitmapDataTexture(data, width, height, this.texture.name + ':patch') }
    }
    return this.patch
  }

  private reset = (): void => {
    this.renderer = null
    this.fullUpload = true
    this.damage = null
  }

  dispose(): void {
    this.texture.removeEventListener('dispose', this.reset)
    this.patch?.texture.dispose()
    this.patch = null
    this.reset()
  }
}
