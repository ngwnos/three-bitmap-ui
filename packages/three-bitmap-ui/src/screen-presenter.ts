import { Mesh, OrthographicCamera, PlaneGeometry, Scene, type Texture } from 'three'
import { texture } from 'three/tsl'
import { MeshBasicNodeMaterial, type WebGPURenderer } from 'three/webgpu'

export const createBitmapUiScreenPresenter = (source: Texture) => {
  const material = new MeshBasicNodeMaterial()
  material.colorNode = texture(source)
  material.depthTest = false
  material.depthWrite = false

  const geometry = new PlaneGeometry(2, 2)
  const uv = geometry.getAttribute('uv')
  for (let index = 0; index < uv.count; index += 1) {
    uv.setY(index, 1 - uv.getY(index))
  }
  const scene = new Scene()
  scene.add(new Mesh(geometry, material))
  const camera = new OrthographicCamera(-1, 1, 1, -1, 0, 1)

  return {
    render(renderer: WebGPURenderer) {
      renderer.setRenderTarget(null)
      renderer.render(scene, camera)
    },
    dispose() {
      geometry.dispose()
      material.dispose()
    },
  }
}
