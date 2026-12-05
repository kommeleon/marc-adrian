import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import {
  ArrowDownToLine, Check, ChevronDown, CircleHelp, Copy, Download, Eraser,
  FlipHorizontal2, FlipVertical2, Hand, ImagePlus, Layers3, MousePointer2, Move,
  PaintBucket, Pencil, Redo2, RotateCcw, Share2, Sparkles, Square, Undo2, X,
} from 'lucide-react'
import * as THREE from 'three'
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js'
import { BRUSH_PATTERN_ELEMENT, BrushTool, Dotting, type DottingRef } from 'dotting/build/index'
import type { ChangeEvent } from 'react'

type Preset = 'Reeded' | 'Concave fluted' | 'Cross-reeded' | 'Pyramidal' | 'Hammered'
type Tool = 'pencil' | 'eraser' | 'bucket' | 'line' | 'rectangle' | 'eyedropper'
type GlassSettings = { preset: Preset; rotation: number; gap: number; pitch: number; depth: number }
type Artwork = { width: number; height: number; pixels: string[]; glass: GlassSettings; frameDepth: number }

const palette = ['#f5f2e9', '#111113', '#ed342d', '#3154d5', '#f4c938', '#27845a', '#ef7a36', '#a28ac2']
const presetOptions: { name: Preset; note: string; index: string }[] = [
  { name: 'Reeded', note: 'Cylindrical flutes', index: '01' },
  { name: 'Concave fluted', note: 'Inverted grooves', index: '02' },
  { name: 'Cross-reeded', note: 'Intersecting flutes', index: '03' },
  { name: 'Pyramidal', note: 'Edilit embossed', index: '04' },
  { name: 'Hammered', note: 'Organic ripple', index: '05' },
]
const sizes = [16, 32, 64, 128]
const maxCanvasSide = 512
const seedGlass: GlassSettings = { preset: 'Reeded', rotation: 0, gap: 30, pitch: 16, depth: 0.9 }

function initialArtwork(): Artwork {
  try {
    const raw = new URLSearchParams(location.hash.slice(1)).get('data')
    if (raw) {
      const payload = JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(raw.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0))))
      const pixels: string[] = []
      for (const [color, count] of payload.runs as [string, number][]) pixels.push(...Array(count).fill(color))
      const width = payload.width ?? payload.size
      const height = payload.height ?? payload.size
      if (Number.isInteger(width) && Number.isInteger(height) && width > 0 && height > 0 && width <= maxCanvasSide && height <= maxCanvasSide && pixels.length === width * height && presetOptions.some(p => p.name === payload.glass.preset)) {
        return { width, height, pixels, glass: { ...seedGlass, ...payload.glass }, frameDepth: payload.frameDepth ?? 24 }
      }
    }
  } catch {
    // An invalid share hash should not prevent the studio from opening.
  }
  const width = 32, height = 32
  const pixels = Array(width * height).fill('#f5f2e9')
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const band = Math.floor((x + y * 0.48) / 4) % 2
      const radius = Math.max(Math.abs(x - 15.5), Math.abs(y - 15.5))
      if (radius < 14 && band === 0) pixels[y * width + x] = '#111113'
      if (radius < 10 && band === 1) pixels[y * width + x] = '#ed342d'
      if (radius < 6 && band === 0) pixels[y * width + x] = '#f4c938'
      if (radius < 3) pixels[y * width + x] = '#3154d5'
    }
  }
  return { width, height, pixels, glass: seedGlass, frameDepth: 24 }
}

function rgb(hex: string): [number, number, number] {
  const value = hex.replace('#', '')
  return [parseInt(value.slice(0, 2), 16), parseInt(value.slice(2, 4), 16), parseInt(value.slice(4, 6), 16)]
}

function nearestColor(color: [number, number, number]): string {
  return palette.reduce((best, candidate) => {
    const c = rgb(candidate)
    const score = (c[0] - color[0]) ** 2 + (c[1] - color[1]) ** 2 + (c[2] - color[2]) ** 2
    return score < best.score ? { color: candidate, score } : best
  }, { color: palette[0], score: Infinity }).color
}

function layerForPixels(width: number, height: number, pixels: string[]) {
  const side = Math.max(width, height)
  return {
    id: 'artwork',
    data: Array.from({ length: side }, (_, rowIndex) =>
      Array.from({ length: side }, (_, columnIndex) => ({
        rowIndex,
        columnIndex,
        color: rowIndex < height && columnIndex < width ? pixels[rowIndex * width + columnIndex] ?? palette[0] : palette[0],
      })),
    ),
  }
}

function download(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = name
  link.click()
  URL.revokeObjectURL(url)
}

const vertexShader = `
  varying vec2 vUv;
  varying vec3 vWorldPos;
  void main() {
    vUv = uv;
    vec4 worldPos = modelMatrix * vec4(position, 1.0);
    vWorldPos = worldPos.xyz;
    gl_Position = projectionMatrix * viewMatrix * worldPos;
  }
`

const fragmentShader = `
  precision highp float;
  uniform sampler2D uArtwork;
  uniform vec3 uCameraPos;
  uniform float uRotation;
  uniform float uGap;
  uniform float uPitch;
  uniform float uDepth;
  uniform float uPreset;
  uniform float uTime;
  uniform vec2 uArtworkSize;
  varying vec2 vUv;
  varying vec3 vWorldPos;
  const float PI = 3.14159265359;

  vec3 surfaceNormal(vec2 uv) {
    float angle = uRotation * PI / 180.0;
    mat2 turn = mat2(cos(angle), -sin(angle), sin(angle), cos(angle));
    mat2 untwist = mat2(cos(angle), sin(angle), -sin(angle), cos(angle));
    vec2 p = turn * (uv - 0.5) * 2.0;
    float cycles = 200.0 / max(uPitch, 1.0);
    float k = cycles * PI;
    float dx = 0.0, dy = 0.0;
    float strength = uDepth * 0.52;
    if (uPreset < 0.5 || (uPreset > 0.5 && uPreset < 1.5)) {
      float signCurve = uPreset < 0.5 ? 1.0 : -1.0;
      dx = signCurve * strength * cos(p.x * k);
    } else if (uPreset < 2.5) {
      dx = strength * cos(p.x * k);
      dy = strength * cos(p.y * k);
    } else if (uPreset < 3.5) {
      vec2 cell = fract((p + 0.5) * cycles) - 0.5;
      dx = -sign(cell.x) * strength * 0.72;
      dy = -sign(cell.y) * strength * 0.72;
    } else {
      dx = strength * (0.50 * cos(p.x * k * 0.57 + sin(p.y * k * 0.31)) + 0.32 * cos(p.x * k * 1.71 + p.y * k * 0.83));
      dy = strength * (0.50 * cos(p.y * k * 0.63 + sin(p.x * k * 0.37)) + 0.32 * sin(p.x * k * 0.79 - p.y * k * 1.63));
    }
    vec2 rotatedGradient = untwist * vec2(dx, dy);
    return normalize(vec3(-rotatedGradient, 1.0));
  }

  void main() {
    vec3 viewDir = normalize(vWorldPos - uCameraPos);
    vec3 N = surfaceNormal(vUv);
    if (!gl_FrontFacing) N = -N;
    vec3 refracted = refract(viewDir, N, 1.0 / 1.52);
    vec2 hit = vWorldPos.xy + refracted.xy * (uGap / max(-refracted.z, 0.04));
    vec2 hitUV = hit / uArtworkSize + 0.5;
    vec4 art = texture2D(uArtwork, vec2(clamp(hitUV.x, 0.001, 0.999), 1.0 - clamp(hitUV.y, 0.001, 0.999)));
    float fresnel = 0.035 + 0.965 * pow(1.0 - max(dot(-viewDir, N), 0.0), 5.0);
    vec3 halfVector = normalize(normalize(vec3(-0.35, 0.7, 0.8)) - viewDir);
    float specular = pow(max(dot(N, halfVector), 0.0), 72.0) * 0.22;
    float streak = smoothstep(0.82, 0.99, sin((vUv.x * 0.7 + vUv.y * 0.2 + uTime * 0.012) * 24.0)) * 0.035;
    vec3 glassTint = vec3(0.79, 0.89, 0.88);
    vec3 result = mix(art.rgb, glassTint, fresnel * 0.13) + vec3(1.0) * (specular + streak + fresnel * 0.025);
    gl_FragColor = vec4(result, 1.0);
  }
`

function App() {
  const initial = useMemo(initialArtwork, [])
  const [width, setWidth] = useState(initial.width)
  const [height, setHeight] = useState(initial.height)
  const [customWidth, setCustomWidth] = useState(String(initial.width))
  const [customHeight, setCustomHeight] = useState(String(initial.height))
  const [editorBounds, setEditorBounds] = useState({ width: 0, height: 0 })
  const [pixels, setPixels] = useState(initial.pixels)
  const [glass, setGlass] = useState<GlassSettings>(initial.glass)
  const [tool, setTool] = useState<Tool>('pencil')
  const [brushSize, setBrushSize] = useState(1)
  const [color, setColor] = useState(palette[2])
  const [customColor, setCustomColor] = useState('#f4c938')
  const [symmetryX, setSymmetryX] = useState(false)
  const [symmetryY, setSymmetryY] = useState(false)
  const [autoWalk, setAutoWalk] = useState(false)
  const [exportOpen, setExportOpen] = useState(false)
  const [toast, setToast] = useState('')
  const [, setHistoryVersion] = useState(0)
  const [activeTab, setActiveTab] = useState<'compose' | 'glass'>('compose')
  const [editorEpoch, setEditorEpoch] = useState(0)
  const [gyroOn, setGyroOn] = useState(false)
  const [frameDepth, setFrameDepth] = useState(initial.frameDepth)
  const editorRef = useRef<DottingRef>(null)
  const editorHostRef = useRef<HTMLDivElement>(null)
  const importRef = useRef<HTMLInputElement>(null)
  const cameraRef = useRef<THREE.PerspectiveCamera | null>(null)
  const orbitRef = useRef<OrbitControls | null>(null)
  const materialRef = useRef<THREE.ShaderMaterial | null>(null)
  const artTextureRef = useRef<THREE.DataTexture | null>(null)
  const assemblyRef = useRef<THREE.Group | null>(null)
  const historyRef = useRef<string[][]>([initial.pixels])
  const historyIndexRef = useRef(0)
  const pixelsRef = useRef(initial.pixels)
  const toolRef = useRef<Tool>('pencil')
  const hoveredPixelRef = useRef<{ rowIndex: number; columnIndex: number } | null>(null)
  const mirroringRef = useRef(false)
  const autoWalkRef = useRef(false)
  const gapRef = useRef(initial.glass.gap)
  const frameDepthRef = useRef(frameDepth)
  const widthRef = useRef(width)
  const heightRef = useRef(height)
  const symmetryXRef = useRef(symmetryX)
  const symmetryYRef = useRef(symmetryY)
  const registeredEditorsRef = useRef(new WeakSet<DottingRef>())
  widthRef.current = width
  heightRef.current = height
  frameDepthRef.current = frameDepth
  symmetryXRef.current = symmetryX
  symmetryYRef.current = symmetryY
  const initialLayers = useMemo(() => [layerForPixels(width, height, pixels)], [width, height, editorEpoch])
  const canvasSide = Math.max(1, Math.min(310, editorBounds.width * 0.73, editorBounds.height * 0.88))
  const maxDimension = Math.max(width, height)
  const displayWidth = canvasSide * width / maxDimension
  const displayHeight = canvasSide * height / maxDimension

  useLayoutEffect(() => {
    const host = editorHostRef.current
    if (!host) return
    const measure = () => {
      const { width, height } = host.getBoundingClientRect()
      setEditorBounds({ width, height })
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(host)
    return () => observer.disconnect()
  }, [])

  const notify = useCallback((message: string) => {
    setToast(message)
    window.setTimeout(() => setToast(''), 2600)
  }, [])

  const recordHistory = useCallback((next: string[]) => {
    const history = historyRef.current.slice(0, historyIndexRef.current + 1)
    const previous = history[history.length - 1]
    if (previous?.length === next.length && previous.every((pixel, index) => pixel === next[index])) return
    history.push([...next])
    if (history.length > 80) history.shift()
    historyRef.current = history
    historyIndexRef.current = history.length - 1
    setHistoryVersion(version => version + 1)
  }, [])
  const remember = useCallback((next: string[]) => {
    pixelsRef.current = next
    recordHistory(next)
    setPixels(next)
    setEditorEpoch(epoch => epoch + 1)
  }, [recordHistory])

  useEffect(() => {
    const host = document.getElementById('glass-renderer')
    if (!host) return
    const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, powerPreference: 'high-performance' })
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2))
    renderer.outputColorSpace = THREE.SRGBColorSpace
    renderer.domElement.className = 'shader-canvas'
    host.appendChild(renderer.domElement)
    const texture = new THREE.DataTexture(new Uint8Array(width * height * 4), width, height, THREE.RGBAFormat)
    texture.magFilter = THREE.NearestFilter
    texture.minFilter = THREE.NearestFilter
    texture.generateMipmaps = false
    texture.colorSpace = THREE.SRGBColorSpace
    texture.needsUpdate = true
    const camera = new THREE.PerspectiveCamera(36, 1, 0.01, 30)
    camera.position.set(0, 0, 4.4)
    const controls = new OrbitControls(camera, renderer.domElement)
    controls.target.set(0, 0, 0)
    controls.enableDamping = true
    controls.dampingFactor = 0.08
    controls.enablePan = false
    controls.enableZoom = false
    controls.minAzimuthAngle = -Math.PI / 2
    controls.maxAzimuthAngle = Math.PI / 2
    controls.minPolarAngle = 0.001
    controls.maxPolarAngle = Math.PI - 0.001
    controls.autoRotateSpeed = 0.45
    const material = new THREE.ShaderMaterial({
      side: THREE.DoubleSide,
      vertexShader,
      fragmentShader,
      uniforms: {
        uArtwork: { value: texture }, uCameraPos: { value: camera.position },
        uRotation: { value: 0 }, uGap: { value: 0.3 }, uPitch: { value: 16 },
        uDepth: { value: 0.9 }, uPreset: { value: 0 }, uTime: { value: 0 },
        uArtworkSize: { value: new THREE.Vector2(2, 2) },
      },
    })
    const scene = new THREE.Scene()
    const assembly = new THREE.Group()
    scene.add(assembly)
    const glass = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), material)
    glass.name = 'Patterned refractive glass'
    assembly.add(glass)
    const backingMaterial = new THREE.MeshBasicMaterial({ color: 0x171614 })
    const backing = new THREE.Mesh(new THREE.PlaneGeometry(2.22, 2.22), backingMaterial)
    backing.name = 'Shadow-box backing'
    assembly.add(backing)
    const art = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), new THREE.MeshBasicMaterial({ map: texture }))
    art.name = 'Pixel-art print'
    assembly.add(art)
    const frameMaterial = new THREE.MeshStandardMaterial({ color: 0x36332d, roughness: 0.32, metalness: 0.24 })
    const depthRails: THREE.Mesh[] = []
    const frameBars: THREE.Mesh[] = []
    const addFrameBar = (width: number, height: number, x: number, y: number, z: number, depth: number) => {
      const bar = new THREE.Mesh(new THREE.BoxGeometry(width, height, depth), frameMaterial)
      bar.position.set(x, y, z)
      frameBars.push(bar)
      assembly.add(bar)
    }
    const addDepthRail = (width: number, height: number, x: number, y: number) => {
      const bar = new THREE.Mesh(new THREE.BoxGeometry(width, height, 1), frameMaterial)
      depthRails.push(bar)
      bar.position.set(x, y, 0)
      assembly.add(bar)
    }
    const addFrame = () => {
      addDepthRail(2.2, 0.12, 0, 1.06)
      addDepthRail(2.2, 0.12, 0, -1.06)
      addDepthRail(0.12, 2, 1.06, 0)
      addDepthRail(0.12, 2, -1.06, 0)
      addFrameBar(2.3, 0.14, 0, 1.07, 0.04, 1)
      addFrameBar(2.3, 0.14, 0, -1.07, 0.04, 1)
      addFrameBar(0.14, 2, 1.07, 0, 0.04, 1)
      addFrameBar(0.14, 2, -1.07, 0, 0.04, 1)
    }
    addFrame()
    scene.add(new THREE.AmbientLight(0xffffff, 1.5))
    const keyLight = new THREE.DirectionalLight(0xffe6c6, 2.4)
    keyLight.position.set(-2.5, 3.5, 5)
    scene.add(keyLight)
    const resize = () => {
      const { width, height } = host.getBoundingClientRect()
      if (width < 1 || height < 1) return
      renderer.setSize(width, height, false)
      camera.aspect = width / height
      camera.updateProjectionMatrix()
    }
    resize()
    const observer = new ResizeObserver(resize)
    observer.observe(host)
    const start = performance.now()
    let frame = 0
    const animate = (now: number) => {
      frame = requestAnimationFrame(animate)
      controls.autoRotate = autoWalkRef.current
      controls.update()
      material.uniforms.uTime.value = (now - start) / 1000
      material.uniforms.uCameraPos.value.copy(camera.position)
      const gapWorld = gapRef.current / 100
      const frameWorld = frameDepthRef.current / 100
      material.uniforms.uGap.value = gapWorld
      backing.position.z = -gapWorld - 0.012
      art.position.z = -gapWorld
      depthRails.forEach(rail => {
        rail.position.z = (frameWorld - gapWorld) / 2
        rail.scale.z = Math.max(0.16, gapWorld + frameWorld)
      })
      frameBars.forEach(bar => {
        bar.position.z = frameWorld / 2
        bar.scale.z = frameWorld
      })
      renderer.render(scene, camera)
    }
    frame = requestAnimationFrame(animate)
    cameraRef.current = camera
    orbitRef.current = controls
    materialRef.current = material
    artTextureRef.current = texture
    assemblyRef.current = assembly
    return () => {
      cancelAnimationFrame(frame)
      observer.disconnect()
      controls.dispose()
      glass.geometry.dispose()
      backing.geometry.dispose()
      art.geometry.dispose()
      backingMaterial.dispose()
      frameMaterial.dispose()
      texture.dispose()
      material.dispose()
      renderer.dispose()
      renderer.domElement.remove()
      cameraRef.current = null
      orbitRef.current = null
      materialRef.current = null
      artTextureRef.current = null
      assemblyRef.current = null
    }
  }, [])

  useEffect(() => {
    const texture = artTextureRef.current
    if (texture) {
      const data = new Uint8Array(width * height * 4)
      pixels.forEach((hex, i) => {
        const [r, g, b] = rgb(hex)
        data.set([r, g, b, 255], i * 4)
      })
      texture.image = { data, width, height }
      texture.needsUpdate = true
    }
    const aspectX = width >= height ? 1 : width / height
    const aspectY = height >= width ? 1 : height / width
    assemblyRef.current?.scale.set(aspectX, aspectY, 1)
    const material = materialRef.current
    if (material) material.uniforms.uArtworkSize.value.set(2 * aspectX, 2 * aspectY)
  }, [pixels, width, height])

  useEffect(() => {
    const material = materialRef.current
    if (!material) return
    const indices: Record<Preset, number> = { Reeded: 0, 'Concave fluted': 1, 'Cross-reeded': 2, Pyramidal: 3, Hammered: 4 }
    material.uniforms.uRotation.value = glass.rotation
    material.uniforms.uGap.value = glass.gap / 100
    material.uniforms.uPitch.value = glass.pitch
    material.uniforms.uDepth.value = glass.depth
    material.uniforms.uPreset.value = indices[glass.preset]
    autoWalkRef.current = autoWalk
    gapRef.current = glass.gap
    const host = document.getElementById('glass-renderer')
    const camera = cameraRef.current
    if (host && camera) {
      const { width, height } = host.getBoundingClientRect()
      camera.aspect = width / Math.max(height, 1)
      camera.updateProjectionMatrix()
    }
  }, [glass, autoWalk])

  useEffect(() => {
    const ref = editorRef.current
    if (!ref || registeredEditorsRef.current.has(ref)) return
    registeredEditorsRef.current.add(ref)
    const readArtwork = () => {
      const layer = editorRef.current?.getLayersAsArray().find(item => item.id === 'artwork')
      if (!layer) return pixelsRef.current
      const currentWidth = widthRef.current, currentHeight = heightRef.current
      const next = Array(currentWidth * currentHeight).fill(palette[0]) as string[]
      for (const row of layer.data) for (const pixel of row) {
        if (pixel.rowIndex < currentHeight && pixel.columnIndex < currentWidth) next[pixel.rowIndex * currentWidth + pixel.columnIndex] = pixel.color || palette[0]
      }
      return next
    }
    const onDataChange: Parameters<DottingRef['addDataChangeListener']>[0] = event => {
      const next = readArtwork()
      pixelsRef.current = next
      setPixels(next)
      const currentWidth = widthRef.current, currentHeight = heightRef.current
      const mirrorX = symmetryXRef.current, mirrorY = symmetryYRef.current
      if (!event.isLocalChange || !event.delta || mirroringRef.current || (!mirrorX && !mirrorY)) return
      const mirrored = new Map<number, string>()
      for (const pixel of event.delta.modifiedPixels) {
        const x = pixel.columnIndex, y = pixel.rowIndex
        if (x >= currentWidth || y >= currentHeight) continue
        if (mirrorX) mirrored.set(y * currentWidth + currentWidth - 1 - x, pixel.color)
        if (mirrorY) mirrored.set((currentHeight - 1 - y) * currentWidth + x, pixel.color)
        if (mirrorX && mirrorY) mirrored.set((currentHeight - 1 - y) * currentWidth + currentWidth - 1 - x, pixel.color)
      }
      const changes = [...mirrored].filter(([index, nextColor]) => next[index] !== nextColor)
        .map(([index, color]) => ({ rowIndex: Math.floor(index / currentWidth), columnIndex: index % currentWidth, color }))
      if (changes.length) {
        mirroringRef.current = true
        editorRef.current?.colorPixels(changes)
        window.setTimeout(() => { mirroringRef.current = false }, 0)
      }
    }
    const onStrokeEnd = () => {
      const next = readArtwork()
      pixelsRef.current = next
      setPixels(next)
      recordHistory(next)
    }
    const onHoverPixel = ({ indices }: { indices: { rowIndex: number; columnIndex: number } | null }) => {
      hoveredPixelRef.current = indices
    }
    const onCanvasMouseDown = () => {
      if (toolRef.current !== 'eyedropper') return
      const pixel = hoveredPixelRef.current
      if (!pixel) return
      const currentWidth = widthRef.current
      setColor(pixelsRef.current[pixel.rowIndex * currentWidth + pixel.columnIndex] ?? palette[0])
      setTool('pencil')
    }
    const onCanvasStrokeEnd = () => {
      const next = readArtwork()
      pixelsRef.current = next
      setPixels(next)
      recordHistory(next)
    }
    ref.addDataChangeListener(onDataChange)
    ref.addStrokeEndListener(onStrokeEnd)
    ref.addHoverPixelChangeListener(onHoverPixel)
    ref.addCanvasElementEventListener('mousedown', onCanvasMouseDown)
    ref.addCanvasElementEventListener('mouseup', onCanvasStrokeEnd)
    ref.addCanvasElementEventListener('touchend', onCanvasStrokeEnd)
  }, [recordHistory, width, height])

  useEffect(() => {
    toolRef.current = tool
    const brush: Record<Tool, BrushTool> = {
      pencil: BrushTool.DOT,
      eraser: BrushTool.ERASER,
      bucket: BrushTool.PAINT_BUCKET,
      line: BrushTool.LINE,
      rectangle: BrushTool.RECTANGLE,
      eyedropper: BrushTool.NONE,
    }
    editorRef.current?.changeBrushTool(brush[tool])
  }, [tool])

  useEffect(() => {
    const pattern = Array.from({ length: brushSize }, () =>
      Array(brushSize).fill(BRUSH_PATTERN_ELEMENT.FILL))
    editorRef.current?.changeBrushPattern(pattern)
  }, [brushSize, editorEpoch])

  const undo = useCallback(() => {
    if (historyIndexRef.current <= 0) return
    historyIndexRef.current--
    const next = [...historyRef.current[historyIndexRef.current]]
    pixelsRef.current = next
    setPixels(next)
    setEditorEpoch(epoch => epoch + 1)
  }, [])
  const redo = useCallback(() => {
    if (historyIndexRef.current >= historyRef.current.length - 1) return
    historyIndexRef.current++
    const next = [...historyRef.current[historyIndexRef.current]]
    pixelsRef.current = next
    setPixels(next)
    setEditorEpoch(epoch => epoch + 1)
  }, [])

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'z') {
        event.preventDefault()
        if (event.shiftKey) redo()
        else undo()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [redo, undo])

  const updateGlass = (key: keyof GlassSettings, value: number | Preset) => setGlass(prev => ({ ...prev, [key]: value }))

  const generate = (kind: 'stripes' | 'checker' | 'concentric' | 'blocks') => {
    const tile = Math.max(1, Math.floor(Math.min(width, height) / 8))
    const next = Array(width * height).fill(palette[0])
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
      if (kind === 'stripes') next[y * width + x] = Math.floor(x / Math.max(1, Math.floor(width / 8))) % 2 ? palette[1] : palette[0]
      if (kind === 'checker') next[y * width + x] = (Math.floor(x / tile) + Math.floor(y / tile)) % 2 ? palette[1] : palette[0]
      if (kind === 'concentric') next[y * width + x] = Math.floor(Math.max(Math.abs((x - (width - 1) / 2) / width), Math.abs((y - (height - 1) / 2) / height)) * 8) % 2 ? palette[1] : palette[2]
      if (kind === 'blocks') {
        const block = (Math.floor(x / tile) + Math.floor(y / tile * 0.5)) % palette.length
        next[y * width + x] = palette[block]
      }
    }
    remember(next)
  }

  const replaceCanvas = (nextWidth: number, nextHeight: number, next: string[]) => {
    historyRef.current = [next]
    historyIndexRef.current = 0
    pixelsRef.current = next
    setPixels(next)
    setWidth(nextWidth)
    setHeight(nextHeight)
    setCustomWidth(String(nextWidth))
    setCustomHeight(String(nextHeight))
    setEditorEpoch(epoch => epoch + 1)
  }

  const changeSize = (nextWidth: number, nextHeight: number) => {
    const currentPixels = pixelsRef.current
    const next = Array(nextWidth * nextHeight).fill(palette[0])
    for (let y = 0; y < nextHeight; y++) for (let x = 0; x < nextWidth; x++) {
      next[y * nextWidth + x] = currentPixels[Math.floor(y * height / nextHeight) * width + Math.floor(x * width / nextWidth)] ?? palette[0]
    }
    replaceCanvas(nextWidth, nextHeight, next)
  }

  const applyCustomSize = () => {
    const nextWidth = Number(customWidth), nextHeight = Number(customHeight)
    if (!Number.isInteger(nextWidth) || !Number.isInteger(nextHeight) || nextWidth < 1 || nextHeight < 1 || nextWidth > maxCanvasSide || nextHeight > maxCanvasSide) {
      notify(`Canvas dimensions must be between 1 and ${maxCanvasSide} pixels.`)
      return
    }
    changeSize(nextWidth, nextHeight)
  }

  const importImage = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0]
    if (!file) return
    const image = new Image()
    image.onload = () => {
      const scale = Math.min(1, maxCanvasSide / Math.max(image.width, image.height))
      const imageWidth = Math.max(1, Math.round(image.width * scale))
      const imageHeight = Math.max(1, Math.round(image.height * scale))
      const temp = document.createElement('canvas')
      temp.width = imageWidth; temp.height = imageHeight
      const ctx = temp.getContext('2d', { willReadFrequently: true })
      if (!ctx) { notify('Could not read that image.'); return }
      ctx.imageSmoothingEnabled = true
      ctx.imageSmoothingQuality = 'high'
      ctx.drawImage(image, 0, 0, imageWidth, imageHeight)
      const data = ctx.getImageData(0, 0, imageWidth, imageHeight).data
      const next = Array.from({ length: imageWidth * imageHeight }, (_, i) => {
        const alpha = data[i * 4 + 3] / 255
        return nearestColor([
          data[i * 4] * alpha + 245 * (1 - alpha),
          data[i * 4 + 1] * alpha + 242 * (1 - alpha),
          data[i * 4 + 2] * alpha + 233 * (1 - alpha),
        ])
      })
      replaceCanvas(imageWidth, imageHeight, next)
      URL.revokeObjectURL(image.src)
      notify('Image sampled onto the pixel grid.')
    }
    image.onerror = () => notify('Could not open that image.')
    image.src = URL.createObjectURL(file)
    event.target.value = ''
  }
  const onDrop = (event: React.DragEvent) => {
    event.preventDefault()
    const file = event.dataTransfer.files[0]
    if (!file) return
    const transfer = new DataTransfer()
    transfer.items.add(file)
    if (importRef.current) { importRef.current.files = transfer.files; importImage({ target: importRef.current } as ChangeEvent<HTMLInputElement>) }
  }

  const encodeShare = () => {
    const runs: [string, number][] = []
    for (const pixel of pixels) {
      const last = runs[runs.length - 1]
      if (last && last[0] === pixel) last[1]++
      else runs.push([pixel, 1])
    }
    const json = JSON.stringify({ width, height, runs, glass, frameDepth })
    const encoded = btoa(String.fromCharCode(...new TextEncoder().encode(json))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
    return `${location.href.split('#')[0]}#data=${encoded}`
  }

  const exportPng = () => {
    const canvas = document.createElement('canvas')
    const outputScale = 1024 / Math.max(width, height)
    canvas.width = Math.max(1, Math.round(width * outputScale))
    canvas.height = Math.max(1, Math.round(height * outputScale))
    const ctx = canvas.getContext('2d')
    if (!ctx) { notify('Could not create the PNG.'); return }
    ctx.imageSmoothingEnabled = false
    const source = ctx.createImageData(width, height)
    pixels.forEach((hex, i) => {
      const [r, g, b] = rgb(hex)
      source.data.set([r, g, b, 255], i * 4)
    })
    const pixelCanvas = document.createElement('canvas')
    pixelCanvas.width = width
    pixelCanvas.height = height
    pixelCanvas.getContext('2d')?.putImageData(source, 0, 0)
    ctx.imageSmoothingEnabled = false
    ctx.drawImage(pixelCanvas, 0, 0, canvas.width, canvas.height)
    canvas.toBlob(blob => { if (blob) download(blob, `hinterglas-${width}x${height}px.png`); else notify('PNG export failed.') }, 'image/png')
    setExportOpen(false)
  }

  const exportBlueprint = () => {
    const lines = [
      'HINTERGLAS — PHYSICAL BUILD SPECIFICATION',
      'Marc Adrian optical glass study',
      '',
      `Glass profile: ${glass.preset}`,
      `Pattern rotation: ${glass.rotation.toFixed(1)}°`,
      `Pattern pitch: ${glass.pitch.toFixed(1)} mm`,
      `Spacer depth: ${glass.gap.toFixed(1)} mm`,
      `Ridge depth factor: ${glass.depth.toFixed(2)}`,
      `Frame depth: ${frameDepth.toFixed(1)} mm`,
      `Artwork grid: ${width} × ${height} pixels`,
      `Suggested print size: ${Math.round(width * 200 / Math.max(width, height))} × ${Math.round(height * 200 / Math.max(width, height))} mm`,
      `Glass sheet: ${Math.round(width * 200 / Math.max(width, height) + 20)} × ${Math.round(height * 200 / Math.max(width, height) + 20)} mm (10 mm perimeter allowance)`,
      'Optical model IOR: 1.52',
      '',
      'Assembly: place the printed artwork face-up on a flat backing board.',
      `Install ${glass.preset.toLowerCase()} glass ${glass.gap.toFixed(1)} mm above the print using perimeter spacers.`,
      `Align the glass pattern at ${glass.rotation.toFixed(1)}° to the frame datum.`,
    ]
    download(new Blob([lines.join('\n')], { type: 'text/plain' }), 'hinterglas-build-spec.txt')
    setExportOpen(false)
  }

  const exportGlb = async () => {
    try {
      const { GLTFExporter } = await import('three/examples/jsm/exporters/GLTFExporter.js')
      const scene = new THREE.Scene()
      const aspectX = width >= height ? 1 : width / height
      const aspectY = height >= width ? 1 : height / width
      const assembly = new THREE.Group()
      assembly.scale.set(aspectX, aspectY, 1)
      scene.add(assembly)
      const artCanvas = document.createElement('canvas')
      artCanvas.width = width
      artCanvas.height = height
      const ctx = artCanvas.getContext('2d')
      if (!ctx) throw new Error('Could not prepare artwork texture.')
      const image = ctx.createImageData(width, height)
      pixels.forEach((hex, i) => { const [r, g, b] = rgb(hex); image.data.set([r, g, b, 255], i * 4) })
      ctx.putImageData(image, 0, 0)
      const artTexture = new THREE.CanvasTexture(artCanvas)
      artTexture.magFilter = THREE.NearestFilter
      artTexture.minFilter = THREE.NearestFilter
      artTexture.colorSpace = THREE.SRGBColorSpace
      const art = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), new THREE.MeshBasicMaterial({ map: artTexture, side: THREE.DoubleSide }))
      art.name = 'Pixel artwork backing'
      art.position.z = 0
      assembly.add(art)
      const segments = 100
      const positions: number[] = [], indices: number[] = [], uvs: number[] = []
      const turns = glass.rotation * Math.PI / 180
      const presetIndex = presetOptions.findIndex(p => p.name === glass.preset)
      const cycles = 240 / glass.pitch
      const surface = (u: number, v: number) => {
        const x = (u - 0.5) * 2, y = (v - 0.5) * 2
        const rx = x * Math.cos(turns) - y * Math.sin(turns)
        const ry = x * Math.sin(turns) + y * Math.cos(turns)
        const k = cycles * Math.PI
        const amplitude = glass.depth * 0.035
        let z = 0
        if (presetIndex === 0) z = amplitude * Math.sin(rx * k)
        if (presetIndex === 1) z = -amplitude * Math.sin(rx * k)
        if (presetIndex === 2) z = amplitude * (Math.sin(rx * k) + Math.sin(ry * k)) * 0.5
        if (presetIndex === 3) {
          const cx = ((rx * cycles + 0.5) % 1 + 1) % 1 - 0.5
          const cy = ((ry * cycles + 0.5) % 1 + 1) % 1 - 0.5
          z = amplitude * (1 - 2 * Math.max(Math.abs(cx), Math.abs(cy)))
        }
        if (presetIndex === 4) z = amplitude * (Math.sin(rx * k * 0.59 + Math.sin(ry * k * 0.35)) * 0.65 + Math.sin(ry * k * 0.73) * 0.35)
        return [x, y, glass.gap / 100 + z] as const
      }
      for (let y = 0; y <= segments; y++) for (let x = 0; x <= segments; x++) {
        const u = x / segments, v = y / segments
        positions.push(...surface(u, v)); uvs.push(u, v)
      }
      for (let y = 0; y < segments; y++) for (let x = 0; x < segments; x++) {
        const a = y * (segments + 1) + x, b = a + segments + 1
        indices.push(a, b, a + 1, b, b + 1, a + 1)
      }
      const glassGeometry = new THREE.BufferGeometry()
      glassGeometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3))
      glassGeometry.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2))
      glassGeometry.setIndex(indices)
      glassGeometry.computeVertexNormals()
      const glassMaterial = new THREE.MeshPhysicalMaterial({
        color: 0xd7e9e7, transmission: 1, ior: 1.52, roughness: 0.05, thickness: 0.004,
        side: THREE.DoubleSide, metalness: 0, transparent: true, opacity: 0.38,
      })
      const glassMesh = new THREE.Mesh(glassGeometry, glassMaterial)
      glassMesh.name = `${glass.preset} architectural glass`
      assembly.add(glassMesh)
      const frameMaterial = new THREE.MeshStandardMaterial({ color: 0x242321, roughness: 0.34, metalness: 0.28 })
      const frameWorld = frameDepth / 100
      const addFrame = (w: number, h: number, x: number, y: number) => {
        const bar = new THREE.Mesh(new THREE.BoxGeometry(w, h, frameWorld), frameMaterial)
        bar.position.set(x, y, glass.gap / 100 + frameWorld / 2)
        assembly.add(bar)
      }
      addFrame(2.3, 0.14, 0, 1.07); addFrame(2.3, 0.14, 0, -1.07)
      addFrame(0.14, 2, 1.07, 0); addFrame(0.14, 2, -1.07, 0)
      const addRail = (w: number, h: number, x: number, y: number) => {
        const rail = new THREE.Mesh(new THREE.BoxGeometry(w, h, 1), frameMaterial)
        rail.position.set(x, y, (glass.gap / 100 - frameWorld) / 2)
        rail.scale.z = glass.gap / 100 + frameWorld
        assembly.add(rail)
      }
      addRail(2.2, 0.12, 0, 1.06); addRail(2.2, 0.12, 0, -1.06)
      addRail(0.12, 2, 1.06, 0); addRail(0.12, 2, -1.06, 0)
      scene.updateMatrixWorld(true)
      const exporter = new GLTFExporter()
      exporter.parse(scene, result => {
        download(new Blob([result as ArrayBuffer], { type: 'model/gltf-binary' }), 'hinterglas-shadow-box.glb')
        setExportOpen(false)
        notify('3D shadow-box exported.')
      }, error => { console.error(error); notify('GLB export failed.') }, { binary: true })
    } catch (error) {
      console.error(error)
      notify(error instanceof Error ? error.message : 'GLB export failed.')
    }
  }

  const share = async () => {
    const link = encodeShare()
    try {
      await navigator.clipboard.writeText(link)
      window.history.replaceState(null, '', `#${link.split('#')[1]}`)
      setExportOpen(false)
      notify('Share link copied.')
    } catch {
      window.prompt('Copy your share link:', link)
    }
  }

  const enableGyro = async () => {
    try {
      const orientation = DeviceOrientationEvent as typeof DeviceOrientationEvent & { requestPermission?: () => Promise<string> }
      if (orientation.requestPermission && await orientation.requestPermission() !== 'granted') throw new Error('Motion permission was not granted.')
      setGyroOn(true)
      notify('Device tilt is active.')
    } catch (error) {
      notify(error instanceof Error ? error.message : 'Device tilt is unavailable.')
    }
  }
  useEffect(() => {
    if (!gyroOn) return
    const onTilt = (event: DeviceOrientationEvent) => {
      const camera = cameraRef.current
      const controls = orbitRef.current
      if (!camera || !controls) return
      const yaw = THREE.MathUtils.degToRad(THREE.MathUtils.clamp(event.gamma ?? 0, -90, 90))
      const pitch = THREE.MathUtils.degToRad(THREE.MathUtils.clamp(event.beta ?? 0, -90, 90))
      const spherical = new THREE.Spherical(4.4, Math.PI / 2 - pitch, yaw)
      camera.position.setFromSpherical(spherical)
      controls.update()
    }
    window.addEventListener('deviceorientation', onTilt)
    return () => window.removeEventListener('deviceorientation', onTilt)
  }, [gyroOn])

  const toolOptions: { id: Tool; label: string; icon: typeof Pencil; key: string }[] = [
    { id: 'pencil', label: 'Pencil', icon: Pencil, key: 'B' },
    { id: 'eraser', label: 'Eraser', icon: Eraser, key: 'E' },
    { id: 'bucket', label: 'Fill', icon: PaintBucket, key: 'G' },
    { id: 'line', label: 'Line', icon: Move, key: 'L' },
    { id: 'rectangle', label: 'Rectangle', icon: Square, key: 'U' },
    { id: 'eyedropper', label: 'Pick color', icon: MousePointer2, key: 'I' },
  ]

  return (
    <main className="studio-shell">
      <header className="topbar">
        <a className="brand" href="#" aria-label="Hinterglas studio home">
          <span className="brand-mark"><span /><span /><span /><span /></span>
          <span>HINTERGLAS<small>OPTICAL STUDY / 01</small></span>
        </a>
        <div className="top-center"><span className="live-dot" /> LIVE OPTICAL ENGINE <span className="top-divider" /> MARC ADRIAN STUDY</div>
        <div className="top-actions">
          <button className="icon-button help-button" title="About this study" onClick={() => notify('A pixel-art study viewed through modeled architectural glass.') }><CircleHelp size={16} /></button>
          <button className="export-button" onClick={() => setExportOpen(true)}><ArrowDownToLine size={15} /> <span>Export</span></button>
        </div>
      </header>

      <div className="mobile-tabs">
        <button className={activeTab === 'compose' ? 'selected' : ''} onClick={() => setActiveTab('compose')}>01 / Compose</button>
        <button className={activeTab === 'glass' ? 'selected' : ''} onClick={() => setActiveTab('glass')}>02 / View glass</button>
      </div>

      <div className={`workspace ${activeTab}`}>
        <aside className="editor-panel">
          <div className="panel-heading">
            <div><span className="eyebrow">01 — COMPOSITION</span><h1>Pixel studio</h1></div>
            <button className="icon-button subdued" title="Import image" onClick={() => importRef.current?.click()}><ImagePlus size={16} /></button>
          </div>
          <div className="canvas-toolbar">
            <div className="tool-grid">
              {toolOptions.map(({ id, label, icon: Icon, key }) => (
                <button key={id} className={`tool-button ${tool === id ? 'active' : ''}`} title={`${label} · ${key}`} onClick={() => setTool(id)}><Icon size={15} /><span>{label}</span></button>
              ))}
            </div>
            <div className="history-buttons">
              <button className="icon-button" title="Undo (⌘Z)" onClick={undo}><Undo2 size={15} /></button>
              <button className="icon-button" title="Redo (⌘⇧Z)" onClick={redo}><Redo2 size={15} /></button>
              <span className="history-label">{historyIndexRef.current + 1} / {historyRef.current.length}</span>
            </div>
          </div>
          <div className="brush-size-control">
            <div className="section-title"><span>Pixel thickness</span><span className="section-note">{brushSize} × {brushSize} PX</span></div>
            <input aria-label="Pixel thickness" type="range" min="1" max="8" step="1" value={brushSize} onChange={event => setBrushSize(Number(event.target.value))} />
          </div>
          <div ref={editorHostRef} className="editor-canvas-wrap" onDrop={onDrop} onDragOver={e => e.preventDefault()}>
            <div className="canvas-checker" style={{ width: displayWidth, height: displayHeight }}>
              <div className="canvas-square" style={{ width: canvasSide, height: canvasSide }}>
                {editorBounds.width > 0 && <Dotting
                key={`${width}x${height}-${editorEpoch}`}
                ref={editorRef}
                width="100%"
                height="100%"
                gridSquareLength={Math.max(1, Math.floor(256 / maxDimension))}
                initLayers={initialLayers}
                brushColor={color}
                brushTool={tool === 'eyedropper' ? BrushTool.NONE : undefined}
                defaultPixelColor={palette[0]}
                isGridVisible
                gridStrokeColor="#494742"
                gridStrokeWidth={0.75}
                isGridFixed
                isPanZoomable={false}
                initAutoScale
                style={{ width: '100%', height: '100%', border: 0 }}
                />}
              </div>
            </div>
            <div className="canvas-corner corner-tl" /><div className="canvas-corner corner-br" />
          </div>
          <div className="canvas-meta"><span>{width} × {height} PX</span><span>NEAREST / {pixels.length.toLocaleString()} CELLS</span></div>

          <section className="editor-section palette-section">
            <div className="section-title"><span>Ink palette</span><span className="section-note">OP-ART / 06</span></div>
            <div className="palette-row">
              {palette.slice(0, 6).map((swatch, i) => <button key={swatch} className={`swatch ${color === swatch ? 'chosen' : ''}`} style={{ backgroundColor: swatch }} title={['Chalk', 'Carbon', 'Cadmium red', 'Cobalt blue', 'Cadmium yellow', 'Emerald'][i]} onClick={() => setColor(swatch)} />)}
              <label className="custom-swatch" title="Custom color"><input type="color" value={customColor} onChange={e => { setCustomColor(e.target.value); setColor(e.target.value) }} /><span>+</span></label>
              <span className="selected-color" style={{ backgroundColor: color }} />
            </div>
          </section>

          <section className="editor-section">
            <div className="section-title"><span>Canvas</span><span className="section-note">CUSTOM / MAX {maxCanvasSide} PX PER SIDE</span></div>
            <div className="size-control">{sizes.map(n => <button key={n} className={width === n && height === n ? 'selected' : ''} onClick={() => changeSize(n, n)}>{n}</button>)}</div>
            <div className="custom-dimensions">
              <label>W <input aria-label="Custom canvas width" type="number" min="1" max={maxCanvasSide} value={customWidth} onChange={event => setCustomWidth(event.target.value)} onKeyDown={event => { if (event.key === 'Enter') applyCustomSize() }} /></label>
              <span>×</span>
              <label>H <input aria-label="Custom canvas height" type="number" min="1" max={maxCanvasSide} value={customHeight} onChange={event => setCustomHeight(event.target.value)} onKeyDown={event => { if (event.key === 'Enter') applyCustomSize() }} /></label>
              <button onClick={applyCustomSize}>Apply</button>
            </div>
          </section>

          <section className="editor-section">
            <div className="section-title"><span>Symmetry</span><span className="section-note">MIRROR AXES</span></div>
            <div className="symmetry-row">
              <button className={symmetryX ? 'active' : ''} onClick={() => setSymmetryX(!symmetryX)}><FlipHorizontal2 size={14} /> Horizontal</button>
              <button className={symmetryY ? 'active' : ''} onClick={() => setSymmetryY(!symmetryY)}><FlipVertical2 size={14} /> Vertical</button>
            </div>
          </section>

          <section className="editor-section pattern-section">
            <div className="section-title"><span>Optical motifs</span><span className="section-note">GENERATE</span></div>
            <div className="pattern-grid">
              <button onClick={() => generate('stripes')}><span className="pattern-icon stripes" />Stripes</button>
              <button onClick={() => generate('checker')}><span className="pattern-icon checker" />Checker</button>
              <button onClick={() => generate('concentric')}><span className="pattern-icon rings" />Concentric</button>
              <button onClick={() => generate('blocks')}><span className="pattern-icon blocks" />Blocks</button>
            </div>
          </section>
          <button className="import-drop" onClick={() => importRef.current?.click()}><ImagePlus size={14} /><span>Drop image or <b>import PNG / JPG</b></span><ChevronDown size={13} className="drop-mark" /></button>
          <input ref={importRef} className="visually-hidden" type="file" accept="image/png,image/jpeg,image/webp" onChange={importImage} />
        </aside>

        <section className="viewer-panel">
          <div className="viewer-top">
            <div><span className="eyebrow">02 — MATERIAL / LIVE</span><h2>Through the glass</h2></div>
            <div className="viewer-controls">
              <button className={`walk-button ${autoWalk ? 'on' : ''}`} onClick={() => setAutoWalk(!autoWalk)}><span className="walk-indicator" />{autoWalk ? 'WALKING' : 'AUTO-WALK'}</button>
              <button className={`icon-button ${gyroOn ? 'active' : ''}`} title={gyroOn ? 'Disable device tilt' : 'Enable device tilt'} aria-label={gyroOn ? 'Disable device tilt' : 'Enable device tilt'} aria-pressed={gyroOn} onClick={() => gyroOn ? setGyroOn(false) : void enableGyro()}><Move size={15} /></button>
              <button className="icon-button" title="Reset viewer angle" onClick={() => {
                cameraRef.current?.position.set(0, 0, 4.4)
                orbitRef.current?.target.set(0, 0, 0)
                orbitRef.current?.update()
              }}><RotateCcw size={14} /></button>
            </div>
          </div>
          <div className="viewer-stage">
            <div className="ambient-label ambient-left"><span>CAMERA /</span><b>VIRTUAL EYE</b></div>
            <div className="ambient-label ambient-right"><span>IOR /</span><b>1.520</b></div>
            <div className="shadow-box" id="glass-renderer" style={{ aspectRatio: `${width} / ${height}` }} role="img" aria-label="Three-dimensional shadow-box viewed through patterned glass" />
            <div className="viewer-hint"><Hand size={13} /> DRAG TO ORBIT ±90° <span>·</span> 3D PERSPECTIVE / REAL-TIME REFRACTION</div>
          </div>
          <div className="glass-panel">
            <div className="glass-panel-top"><div><span className="eyebrow">GLASS PROFILE</span><span className="glass-readout">{glass.preset.toUpperCase()}</span></div></div>
            <div className="preset-list">
              {presetOptions.map(({ name, note, index }) => <button key={name} className={`preset-option ${glass.preset === name ? 'chosen' : ''}`} onClick={() => updateGlass('preset', name)}><span className="preset-index">{index}</span><span className={`preset-glyph glyph-${index}`}></span><span className="preset-copy"><b>{name}</b><small>{note}</small></span>{glass.preset === name && <span className="preset-check"><Check size={12} /></span>}</button>)}
            </div>
            <div className="glass-sliders">
              <div className="slider-control rotation-control">
                <div className="slider-label"><span>Glass rotation</span><EditableValue label="Glass rotation" value={glass.rotation} decimals={0} suffix="°" onCommit={value => updateGlass('rotation', value)} /></div>
                <input aria-label="Glass rotation" type="range" min="0" max="360" step="1" value={Math.round(THREE.MathUtils.clamp(glass.rotation, 0, 360))} onChange={e => updateGlass('rotation', Number(e.target.value))} />
                <div className="snap-row">{[0, 45, 90].map(deg => <button key={deg} className={glass.rotation === deg ? 'selected' : ''} onClick={() => updateGlass('rotation', deg)}>{deg}°</button>)}</div>
              </div>
              <RangeControl label="Air gap / spacer" value={glass.gap} min={0} max={80} step={1} suffix="mm" onChange={v => updateGlass('gap', v)} />
              <RangeControl label="Pattern pitch" value={glass.pitch} min={4} max={40} step={1} suffix="mm" onChange={v => updateGlass('pitch', v)} />
              <RangeControl label="Ridge depth" value={glass.depth} min={0.1} max={2} step={0.01} suffix="" decimals={2} onChange={v => updateGlass('depth', v)} />
              <RangeControl label="Frame depth" value={frameDepth} min={8} max={80} step={1} suffix="mm" onChange={setFrameDepth} />
            </div>
          </div>
          <footer className="viewer-footer"><span><span className="status-dot" /> OPTICAL SIMULATION ACTIVE</span><span>Snell's law / AIR 1.00 → GLASS 1.52</span><span>FRAME / {frameDepth.toFixed(0)} MM DEPTH</span></footer>
        </section>
      </div>

      {exportOpen && <div className="modal-backdrop" onMouseDown={e => { if (e.target === e.currentTarget) setExportOpen(false) }}>
        <section className="export-modal" role="dialog" aria-modal="true" aria-labelledby="export-heading">
          <div className="modal-heading"><div><span className="eyebrow">OUTPUT / EDITION 01</span><h2 id="export-heading">Take it out of the studio.</h2></div><button className="icon-button" onClick={() => setExportOpen(false)} aria-label="Close"><X size={17} /></button></div>
          <p className="modal-intro">Export your optical study for the screen, the workbench, or the next pair of eyes.</p>
          <div className="export-options">
            <button onClick={exportGlb}><span className="export-icon"><Layers3 size={18} /></span><span><b>3D shadow-box</b><small>GLB · displaced glass + artwork + frame</small></span><Download size={15} /></button>
            <button onClick={share}><span className="export-icon"><Share2 size={18} /></span><span><b>Share study</b><small>Copy a restorable link with your settings</small></span><Copy size={15} /></button>
            <button onClick={exportPng}><span className="export-icon"><ImagePlus size={18} /></span><span><b>Pixel artwork</b><small>PNG · crisp 1024 × 1024 print backing</small></span><Download size={15} /></button>
            <button onClick={exportBlueprint}><span className="export-icon"><Sparkles size={18} /></span><span><b>Build blueprint</b><small>TXT · glass and spacer specification</small></span><Download size={15} /></button>
          </div>
          <div className="modal-foot"><span>HINTERGLAS / OPTICAL STUDY</span><span>IOR 1.52</span></div>
        </section>
      </div>}
      {toast && <div className="toast"><Check size={14} />{toast}</div>}
      <div className="mobile-share"><button onClick={() => setExportOpen(true)}><ArrowDownToLine size={15} /> Export study</button></div>
    </main>
  )
}

function RangeControl({ label, value, min, max, step, suffix, decimals = 0, onChange }: {
  label: string; value: number; min: number; max: number; step: number; suffix: string; decimals?: number; onChange: (value: number) => void
}) {
  const sliderValue = min + Math.round((THREE.MathUtils.clamp(value, min, max) - min) / step) * step
  return <div className="slider-control">
    <div className="slider-label"><span>{label}</span><EditableValue label={label} value={value} decimals={decimals} suffix={suffix} onCommit={onChange} /></div>
    <input aria-label={label} type="range" min={min} max={max} step={step} value={sliderValue} onChange={e => onChange(Number(e.target.value))} />
  </div>
}

function EditableValue({ label, value, decimals, suffix, onCommit }: {
  label: string; value: number; decimals: number; suffix: string; onCommit: (value: number) => void
}) {
  const [draft, setDraft] = useState(value.toFixed(decimals))
  useEffect(() => setDraft(value.toFixed(decimals)), [value, decimals])
  const commit = () => {
    const parsed = Number(draft)
    if (draft.trim() && Number.isFinite(parsed)) onCommit(parsed)
    else setDraft(value.toFixed(decimals))
  }
  return <label className="editable-value">
    <input
      type="text"
      inputMode="decimal"
      aria-label={`${label} value`}
      value={draft}
      onChange={event => setDraft(event.target.value)}
      onBlur={commit}
      onKeyDown={event => {
        if (event.key === 'Enter') event.currentTarget.blur()
        if (event.key === 'Escape') { setDraft(value.toFixed(decimals)); event.currentTarget.blur() }
      }}
    />
    {suffix && <small>{suffix}</small>}
  </label>
}

export default App
