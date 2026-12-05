import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  ArrowDownToLine, Check, ChevronDown, CircleHelp, Copy, Download, Eraser, Eye,
  FlipHorizontal2, FlipVertical2, Hand, ImagePlus, Layers3, MousePointer2, Move,
  PaintBucket, Pencil, Redo2, Share2, Sparkles, Square, Undo2, X,
} from 'lucide-react'
import * as THREE from 'three'
import type { ChangeEvent, PointerEvent as ReactPointerEvent } from 'react'

type Preset = 'Reeded' | 'Concave fluted' | 'Cross-reeded' | 'Pyramidal' | 'Hammered'
type Tool = 'pencil' | 'eraser' | 'bucket' | 'line' | 'rectangle' | 'eyedropper'
type GlassSettings = { preset: Preset; rotation: number; gap: number; pitch: number; depth: number }
type Artwork = { size: number; pixels: string[]; glass: GlassSettings }

const palette = ['#f5f2e9', '#111113', '#ed342d', '#3154d5', '#f4c938', '#27845a', '#ef7a36', '#a28ac2']
const presetOptions: { name: Preset; note: string; index: string }[] = [
  { name: 'Reeded', note: 'Cylindrical flutes', index: '01' },
  { name: 'Concave fluted', note: 'Inverted grooves', index: '02' },
  { name: 'Cross-reeded', note: 'Intersecting flutes', index: '03' },
  { name: 'Pyramidal', note: 'Edilit embossed', index: '04' },
  { name: 'Hammered', note: 'Organic ripple', index: '05' },
]
const sizes = [16, 32, 64, 128]
const seedGlass: GlassSettings = { preset: 'Reeded', rotation: 0, gap: 30, pitch: 16, depth: 0.9 }

function initialArtwork(): Artwork {
  try {
    const raw = new URLSearchParams(location.hash.slice(1)).get('data')
    if (raw) {
      const payload = JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(raw.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0))))
      const pixels: string[] = []
      for (const [color, count] of payload.runs as [string, number][]) pixels.push(...Array(count).fill(color))
      if (sizes.includes(payload.size) && pixels.length === payload.size * payload.size && presetOptions.some(p => p.name === payload.glass.preset)) {
        return { size: payload.size, pixels, glass: { ...seedGlass, ...payload.glass } }
      }
    }
  } catch {
    // An invalid share hash should not prevent the studio from opening.
  }
  const size = 32
  const pixels = Array(size * size).fill('#f5f2e9')
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const band = Math.floor((x + y * 0.48) / 4) % 2
      const radius = Math.max(Math.abs(x - 15.5), Math.abs(y - 15.5))
      if (radius < 14 && band === 0) pixels[y * size + x] = '#111113'
      if (radius < 10 && band === 1) pixels[y * size + x] = '#ed342d'
      if (radius < 6 && band === 0) pixels[y * size + x] = '#f4c938'
      if (radius < 3) pixels[y * size + x] = '#3154d5'
    }
  }
  return { size, pixels, glass: seedGlass }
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

function pointLine(x0: number, y0: number, x1: number, y1: number, paint: (x: number, y: number) => void) {
  let dx = Math.abs(x1 - x0), sx = x0 < x1 ? 1 : -1
  let dy = -Math.abs(y1 - y0), sy = y0 < y1 ? 1 : -1
  let error = dx + dy
  while (true) {
    paint(x0, y0)
    if (x0 === x1 && y0 === y1) break
    const twice = 2 * error
    if (twice >= dy) { error += dy; x0 += sx }
    if (twice <= dx) { error += dx; y0 += sy }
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
  void main() {
    vUv = uv;
    gl_Position = vec4(position, 1.0);
  }
`

const fragmentShader = `
  precision highp float;
  uniform sampler2D uArtwork;
  uniform vec2 uResolution;
  uniform float uAspect;
  uniform float uRotation;
  uniform float uGap;
  uniform float uPitch;
  uniform float uDepth;
  uniform float uPreset;
  uniform float uTime;
  uniform float uAutoWalk;
  uniform float uStereo;
  uniform vec2 uPan;
  varying vec2 vUv;
  const float PI = 3.14159265359;

  vec3 surfaceNormal(vec2 uv, float aspect) {
    float angle = uRotation * PI / 180.0;
    mat2 turn = mat2(cos(angle), -sin(angle), sin(angle), cos(angle));
    mat2 untwist = mat2(cos(angle), sin(angle), -sin(angle), cos(angle));
    vec2 p = turn * (uv - 0.5) * vec2(aspect, 1.0);
    float cycles = 240.0 / max(uPitch, 1.0);
    float k = cycles * 2.0 * PI;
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
    vec2 eyeUV = vUv;
    float eyeAspect = uAspect;
    if (uStereo > 0.5) {
      eyeUV.x = fract(vUv.x * 2.0);
      eyeAspect = uAspect * 0.5;
    }
    vec2 screen = (eyeUV - 0.5) * vec2(eyeAspect, 1.0);
    float walk = uAutoWalk * sin(uTime * 0.34) * 0.38;
    float eyeOffset = uStereo > 0.5 ? (gl_FragCoord.x < uResolution.x * 0.5 ? -0.035 : 0.035) : 0.0;
    vec3 eye = vec3(uPan.x + walk + eyeOffset, uPan.y, 1.7);
    vec3 viewDir = normalize(vec3(screen - eye.xy, -eye.z));
    vec3 N = surfaceNormal(eyeUV, eyeAspect);
    vec3 refracted = refract(viewDir, N, 1.0 / 1.52);
    vec2 hitUV = eyeUV + refracted.xy * vec2(1.0 / eyeAspect, 1.0) * (uGap / 240.0) / max(abs(refracted.z), 0.04);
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
  const [size, setSize] = useState(initial.size)
  const [pixels, setPixels] = useState(initial.pixels)
  const [glass, setGlass] = useState<GlassSettings>(initial.glass)
  const [tool, setTool] = useState<Tool>('pencil')
  const [color, setColor] = useState(palette[2])
  const [customColor, setCustomColor] = useState('#f4c938')
  const [symmetryX, setSymmetryX] = useState(false)
  const [symmetryY, setSymmetryY] = useState(false)
  const [autoWalk, setAutoWalk] = useState(false)
  const [stereo, setStereo] = useState(false)
  const [exportOpen, setExportOpen] = useState(false)
  const [toast, setToast] = useState('')
  const [activeTab, setActiveTab] = useState<'compose' | 'glass'>('compose')
  const [pan, setPan] = useState({ x: 0, y: 0 })
  const [gyroOn, setGyroOn] = useState(false)
  const editorRef = useRef<HTMLCanvasElement>(null)
  const editorWrapRef = useRef<HTMLDivElement>(null)
  const importRef = useRef<HTMLInputElement>(null)
  const rendererRef = useRef<THREE.WebGLRenderer | null>(null)
  const materialRef = useRef<THREE.ShaderMaterial | null>(null)
  const artTextureRef = useRef<THREE.DataTexture | null>(null)
  const dragRef = useRef<{ start: [number, number]; last: [number, number]; pixels: string[] } | null>(null)
  const historyRef = useRef<string[][]>([initial.pixels])
  const historyIndexRef = useRef(0)
  const gestureRef = useRef(false)
  const panDragRef = useRef<{ x: number; y: number; panX: number; panY: number } | null>(null)

  const notify = useCallback((message: string) => {
    setToast(message)
    window.setTimeout(() => setToast(''), 2600)
  }, [])

  const remember = useCallback((next: string[]) => {
    const history = historyRef.current.slice(0, historyIndexRef.current + 1)
    history.push([...next])
    if (history.length > 80) history.shift()
    historyRef.current = history
    historyIndexRef.current = history.length - 1
    setPixels(next)
  }, [])

  useEffect(() => {
    const canvas = editorRef.current
    if (!canvas) return
    canvas.width = size
    canvas.height = size
    const context = canvas.getContext('2d')
    if (!context) return
    const image = context.createImageData(size, size)
    pixels.forEach((hex, i) => {
      const [r, g, b] = rgb(hex)
      image.data.set([r, g, b, 255], i * 4)
    })
    context.putImageData(image, 0, 0)
  }, [pixels, size])

  useEffect(() => {
    const host = document.getElementById('glass-renderer')
    if (!host) return
    const renderer = new THREE.WebGLRenderer({ antialias: false, alpha: false, powerPreference: 'high-performance' })
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2))
    renderer.outputColorSpace = THREE.SRGBColorSpace
    renderer.domElement.className = 'shader-canvas'
    host.appendChild(renderer.domElement)
    const texture = new THREE.DataTexture(new Uint8Array(size * size * 4), size, size, THREE.RGBAFormat)
    texture.magFilter = THREE.NearestFilter
    texture.minFilter = THREE.NearestFilter
    texture.generateMipmaps = false
    texture.colorSpace = THREE.SRGBColorSpace
    texture.needsUpdate = true
    const material = new THREE.ShaderMaterial({
      vertexShader,
      fragmentShader,
      uniforms: {
        uArtwork: { value: texture }, uResolution: { value: new THREE.Vector2(1, 1) },
        uAspect: { value: 1 }, uRotation: { value: 0 }, uGap: { value: 30 }, uPitch: { value: 16 },
        uDepth: { value: 0.9 }, uPreset: { value: 0 }, uTime: { value: 0 },
        uAutoWalk: { value: 0 }, uStereo: { value: 0 }, uPan: { value: new THREE.Vector2(0, 0) },
      },
    })
    const scene = new THREE.Scene()
    scene.add(new THREE.Mesh(new THREE.PlaneGeometry(2, 2), material))
    const resize = () => {
      const { width, height } = host.getBoundingClientRect()
      if (width < 1 || height < 1) return
      renderer.setSize(width, height, false)
      material.uniforms.uResolution.value.set(width, height)
      material.uniforms.uAspect.value = width / height
    }
    resize()
    const observer = new ResizeObserver(resize)
    observer.observe(host)
    const start = performance.now()
    let frame = 0
    const animate = (now: number) => {
      frame = requestAnimationFrame(animate)
      material.uniforms.uTime.value = (now - start) / 1000
      renderer.render(scene, new THREE.Camera())
    }
    frame = requestAnimationFrame(animate)
    rendererRef.current = renderer
    materialRef.current = material
    artTextureRef.current = texture
    return () => {
      cancelAnimationFrame(frame)
      observer.disconnect()
      texture.dispose()
      material.dispose()
      renderer.dispose()
      renderer.domElement.remove()
      rendererRef.current = null
      materialRef.current = null
      artTextureRef.current = null
    }
  }, [])

  useEffect(() => {
    const texture = artTextureRef.current
    if (!texture) return
    const data = new Uint8Array(size * size * 4)
    pixels.forEach((hex, i) => {
      const [r, g, b] = rgb(hex)
      data.set([r, g, b, 255], i * 4)
    })
    texture.image = { data, width: size, height: size }
    texture.needsUpdate = true
  }, [pixels, size])

  useEffect(() => {
    const material = materialRef.current
    if (!material) return
    const indices: Record<Preset, number> = { Reeded: 0, 'Concave fluted': 1, 'Cross-reeded': 2, Pyramidal: 3, Hammered: 4 }
    material.uniforms.uRotation.value = glass.rotation
    material.uniforms.uGap.value = glass.gap
    material.uniforms.uPitch.value = glass.pitch
    material.uniforms.uDepth.value = glass.depth
    material.uniforms.uPreset.value = indices[glass.preset]
    material.uniforms.uAutoWalk.value = autoWalk ? 1 : 0
    material.uniforms.uStereo.value = stereo ? 1 : 0
    material.uniforms.uPan.value.set(pan.x, pan.y)
  }, [glass, autoWalk, stereo, pan])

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
  })

  const undo = useCallback(() => {
    if (historyIndexRef.current <= 0) return
    historyIndexRef.current--
    setPixels([...historyRef.current[historyIndexRef.current]])
  }, [])
  const redo = useCallback(() => {
    if (historyIndexRef.current >= historyRef.current.length - 1) return
    historyIndexRef.current++
    setPixels([...historyRef.current[historyIndexRef.current]])
  }, [])

  const updateGlass = (key: keyof GlassSettings, value: number | Preset) => setGlass(prev => ({ ...prev, [key]: value }))
  const paintPoint = (target: string[], x: number, y: number, paint: string) => {
    const pts: [number, number][] = [[x, y]]
    if (symmetryX) pts.push([size - 1 - x, y])
    if (symmetryY) pts.push([x, size - 1 - y])
    if (symmetryX && symmetryY) pts.push([size - 1 - x, size - 1 - y])
    pts.forEach(([px, py]) => { if (px >= 0 && py >= 0 && px < size && py < size) target[py * size + px] = paint })
  }
  const applySegment = (target: string[], a: [number, number], b: [number, number], paint: string) => {
    if (tool === 'line' || tool === 'rectangle') {
      if (tool === 'line') pointLine(a[0], a[1], b[0], b[1], (x, y) => paintPoint(target, x, y, paint))
      else {
        const x0 = Math.min(a[0], b[0]), x1 = Math.max(a[0], b[0])
        const y0 = Math.min(a[1], b[1]), y1 = Math.max(a[1], b[1])
        for (let x = x0; x <= x1; x++) { paintPoint(target, x, y0, paint); paintPoint(target, x, y1, paint) }
        for (let y = y0; y <= y1; y++) { paintPoint(target, x0, y, paint); paintPoint(target, x1, y, paint) }
      }
    } else {
      pointLine(a[0], a[1], b[0], b[1], (x, y) => paintPoint(target, x, y, paint))
    }
  }
  const canvasPoint = (event: ReactPointerEvent<HTMLCanvasElement>): [number, number] => {
    const rect = event.currentTarget.getBoundingClientRect()
    return [
      Math.max(0, Math.min(size - 1, Math.floor((event.clientX - rect.left) / rect.width * size))),
      Math.max(0, Math.min(size - 1, Math.floor((event.clientY - rect.top) / rect.height * size))),
    ]
  }
  const onDrawStart = (event: ReactPointerEvent<HTMLCanvasElement>) => {
    event.currentTarget.setPointerCapture(event.pointerId)
    const [x, y] = canvasPoint(event)
    if (tool === 'eyedropper') { setColor(pixels[y * size + x]); setTool('pencil'); return }
    if (tool === 'bucket') {
      const next = [...pixels], targetColor = next[y * size + x], replacement = color
      if (targetColor === replacement) return
      const stack: [number, number][] = [[x, y]]
      const seen = new Uint8Array(size * size)
      while (stack.length) {
        const [cx, cy] = stack.pop()!, index = cy * size + cx
        if (seen[index] || next[index] !== targetColor) continue
        seen[index] = 1
        paintPoint(next, cx, cy, replacement)
        if (cx > 0) stack.push([cx - 1, cy])
        if (cx < size - 1) stack.push([cx + 1, cy])
        if (cy > 0) stack.push([cx, cy - 1])
        if (cy < size - 1) stack.push([cx, cy + 1])
      }
      remember(next)
      return
    }
    gestureRef.current = true
    const startPixels = [...pixels]
    dragRef.current = { start: [x, y], last: [x, y], pixels: startPixels }
    const replacement = tool === 'eraser' ? '#f5f2e9' : color
    applySegment(startPixels, [x, y], [x, y], replacement)
    setPixels([...startPixels])
  }
  const onDrawMove = (event: ReactPointerEvent<HTMLCanvasElement>) => {
    if (!gestureRef.current || !dragRef.current) return
    const point = canvasPoint(event)
    const target = [...dragRef.current.pixels]
    const replacement = tool === 'eraser' ? '#f5f2e9' : color
    applySegment(target, dragRef.current.start, point, replacement)
    dragRef.current.pixels = target
    dragRef.current.last = point
    setPixels(target)
  }
  const onDrawEnd = () => {
    if (!gestureRef.current || !dragRef.current) return
    gestureRef.current = false
    remember(dragRef.current.pixels)
    dragRef.current = null
  }

  const generate = (kind: 'stripes' | 'checker' | 'concentric' | 'blocks') => {
    const next = Array(size * size).fill(palette[0])
    for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
      if (kind === 'stripes') next[y * size + x] = Math.floor(x / Math.max(1, Math.floor(size / 8))) % 2 ? palette[1] : palette[0]
      if (kind === 'checker') next[y * size + x] = (Math.floor(x / Math.max(1, size / 8)) + Math.floor(y / Math.max(1, size / 8))) % 2 ? palette[1] : palette[0]
      if (kind === 'concentric') next[y * size + x] = Math.floor(Math.max(Math.abs(x - (size - 1) / 2), Math.abs(y - (size - 1) / 2)) / Math.max(1, size / 8)) % 2 ? palette[1] : palette[2]
      if (kind === 'blocks') {
        const tile = Math.max(1, Math.floor(size / 8))
        const block = (Math.floor(x / tile) + Math.floor(y / tile * 0.5)) % palette.length
        next[y * size + x] = palette[block]
      }
    }
    remember(next)
  }

  const changeSize = (nextSize: number) => {
    const next = Array(nextSize * nextSize).fill(palette[0])
    for (let y = 0; y < nextSize; y++) for (let x = 0; x < nextSize; x++) {
      next[y * nextSize + x] = pixels[Math.floor(y * size / nextSize) * size + Math.floor(x * size / nextSize)]
    }
    historyRef.current = [next]
    historyIndexRef.current = 0
    setPixels(next)
    setSize(nextSize)
  }

  const importImage = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0]
    if (!file) return
    const image = new Image()
    image.onload = () => {
      const temp = document.createElement('canvas')
      temp.width = size; temp.height = size
      const ctx = temp.getContext('2d', { willReadFrequently: true })
      if (!ctx) { notify('Could not read that image.'); return }
      ctx.imageSmoothingEnabled = false
      const scale = Math.max(size / image.width, size / image.height)
      const width = image.width * scale, height = image.height * scale
      ctx.drawImage(image, (size - width) / 2, (size - height) / 2, width, height)
      const data = ctx.getImageData(0, 0, size, size).data
      const next = Array.from({ length: size * size }, (_, i) => nearestColor([data[i * 4], data[i * 4 + 1], data[i * 4 + 2]]))
      remember(next)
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
    const json = JSON.stringify({ size, runs, glass })
    const encoded = btoa(String.fromCharCode(...new TextEncoder().encode(json))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
    return `${location.href.split('#')[0]}#data=${encoded}`
  }

  const exportPng = () => {
    const canvas = document.createElement('canvas')
    canvas.width = canvas.height = 1024
    const ctx = canvas.getContext('2d')
    if (!ctx) { notify('Could not create the PNG.'); return }
    ctx.imageSmoothingEnabled = false
    const source = editorRef.current
    if (source) ctx.drawImage(source, 0, 0, 1024, 1024)
    canvas.toBlob(blob => { if (blob) download(blob, `hinterglas-${size}px.png`); else notify('PNG export failed.') }, 'image/png')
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
      `Artwork grid: ${size} × ${size} pixels`,
      'Suggested print size: 200 × 200 mm (square)',
      `Glass sheet: 220 × 220 mm (10 mm perimeter allowance)`,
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
      const artCanvas = document.createElement('canvas')
      artCanvas.width = artCanvas.height = size
      const ctx = artCanvas.getContext('2d')
      if (!ctx) throw new Error('Could not prepare artwork texture.')
      const image = ctx.createImageData(size, size)
      pixels.forEach((hex, i) => { const [r, g, b] = rgb(hex); image.data.set([r, g, b, 255], i * 4) })
      ctx.putImageData(image, 0, 0)
      const artTexture = new THREE.CanvasTexture(artCanvas)
      artTexture.magFilter = THREE.NearestFilter
      artTexture.minFilter = THREE.NearestFilter
      artTexture.colorSpace = THREE.SRGBColorSpace
      const art = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), new THREE.MeshBasicMaterial({ map: artTexture, side: THREE.DoubleSide }))
      art.name = 'Pixel artwork backing'
      art.position.z = 0
      scene.add(art)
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
      scene.add(glassMesh)
      const frameMaterial = new THREE.MeshStandardMaterial({ color: 0x242321, roughness: 0.34, metalness: 0.28 })
      const addFrame = (w: number, h: number, x: number, y: number) => {
        const bar = new THREE.Mesh(new THREE.BoxGeometry(w, h, 0.12), frameMaterial)
        bar.position.set(x, y, glass.gap / 200)
        scene.add(bar)
      }
      addFrame(2.2, 0.12, 0, 1.06); addFrame(2.2, 0.12, 0, -1.06)
      addFrame(0.12, 2, 1.04, 0); addFrame(0.12, 2, -1.04, 0)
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
    const onTilt = (event: DeviceOrientationEvent) => setPan({ x: Math.max(-0.8, Math.min(0.8, (event.gamma || 0) / 38)), y: Math.max(-0.5, Math.min(0.5, (event.beta || 0) / 90)) })
    window.addEventListener('deviceorientation', onTilt)
    return () => window.removeEventListener('deviceorientation', onTilt)
  }, [gyroOn])

  const startPan = (event: ReactPointerEvent<HTMLDivElement>) => {
    if ((event.target as HTMLElement).closest('button')) return
    panDragRef.current = { x: event.clientX, y: event.clientY, panX: pan.x, panY: pan.y }
    event.currentTarget.setPointerCapture(event.pointerId)
  }
  const movePan = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!panDragRef.current) return
    setPan({
      x: Math.max(-0.8, Math.min(0.8, panDragRef.current.panX - (event.clientX - panDragRef.current.x) / 360)),
      y: Math.max(-0.5, Math.min(0.5, panDragRef.current.panY + (event.clientY - panDragRef.current.y) / 420)),
    })
  }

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
          <div className="editor-canvas-wrap" ref={editorWrapRef} onDrop={onDrop} onDragOver={e => e.preventDefault()}>
            <div className="canvas-checker"><canvas ref={editorRef} className="pixel-editor" aria-label="Pixel art drawing canvas" onPointerDown={onDrawStart} onPointerMove={onDrawMove} onPointerUp={onDrawEnd} onPointerCancel={onDrawEnd} /></div>
            <div className="canvas-corner corner-tl" /><div className="canvas-corner corner-br" />
          </div>
          <div className="canvas-meta"><span>{size} × {size} PX</span><span>NEAREST / {pixels.length.toLocaleString()} CELLS</span></div>

          <section className="editor-section palette-section">
            <div className="section-title"><span>Ink palette</span><span className="section-note">OP-ART / 06</span></div>
            <div className="palette-row">
              {palette.slice(0, 6).map((swatch, i) => <button key={swatch} className={`swatch ${color === swatch ? 'chosen' : ''}`} style={{ backgroundColor: swatch }} title={['Chalk', 'Carbon', 'Cadmium red', 'Cobalt blue', 'Cadmium yellow', 'Emerald'][i]} onClick={() => setColor(swatch)} />)}
              <label className="custom-swatch" title="Custom color"><input type="color" value={customColor} onChange={e => { setCustomColor(e.target.value); setColor(e.target.value) }} /><span>+</span></label>
              <span className="selected-color" style={{ backgroundColor: color }} />
            </div>
          </section>

          <section className="editor-section">
            <div className="section-title"><span>Canvas</span><span className="section-note">SQUARE / 1:1</span></div>
            <div className="size-control">{sizes.map(n => <button key={n} className={size === n ? 'selected' : ''} onClick={() => changeSize(n)}>{n}</button>)}</div>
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
              <button className={`icon-button ${gyroOn ? 'active' : ''}`} title="Enable device tilt" onClick={enableGyro}><Move size={15} /></button>
            </div>
          </div>
          <div className="viewer-stage">
            <div className="ambient-label ambient-left"><span>CAMERA /</span><b>VIRTUAL EYE</b></div>
            <div className="ambient-label ambient-right"><span>IOR /</span><b>1.520</b></div>
            <div className="shadow-box">
              <div className="frame-bevel"><div className="frame-inner"><div className="art-window" id="glass-renderer" onPointerDown={startPan} onPointerMove={movePan} onPointerUp={() => { panDragRef.current = null }} onPointerCancel={() => { panDragRef.current = null }} /></div></div>
              <div className="frame-shadow" />
            </div>
            <div className="viewer-hint"><Hand size={13} /> DRAG TO MOVE VIEWER <span>·</span> REAL-TIME REFRACTION</div>
            <div className="stage-crosshair"><span /><span /></div>
          </div>
          <div className="glass-panel">
            <div className="glass-panel-top"><div><span className="eyebrow">GLASS PROFILE</span><span className="glass-readout">{glass.preset.toUpperCase()}</span></div><button className={`stereo-toggle ${stereo ? 'checked' : ''}`} onClick={() => setStereo(!stereo)}><span className="stereo-eyes"><Eye size={14} /><Eye size={14} /></span><span>STEREO</span><i /></button></div>
            <div className="preset-list">
              {presetOptions.map(({ name, note, index }) => <button key={name} className={`preset-option ${glass.preset === name ? 'chosen' : ''}`} onClick={() => updateGlass('preset', name)}><span className="preset-index">{index}</span><span className={`preset-glyph glyph-${index}`}></span><span className="preset-copy"><b>{name}</b><small>{note}</small></span>{glass.preset === name && <span className="preset-check"><Check size={12} /></span>}</button>)}
            </div>
            <div className="glass-sliders">
              <div className="slider-control rotation-control">
                <div className="slider-label"><span>Glass rotation</span><b>{Math.round(glass.rotation).toString().padStart(3, '0')}<small>°</small></b></div>
                <input aria-label="Glass rotation" type="range" min="0" max="360" step="1" value={glass.rotation} onChange={e => updateGlass('rotation', Number(e.target.value))} />
                <div className="snap-row">{[0, 45, 90].map(deg => <button key={deg} className={glass.rotation === deg ? 'selected' : ''} onClick={() => updateGlass('rotation', deg)}>{deg}°</button>)}</div>
              </div>
              <RangeControl label="Air gap / spacer" value={glass.gap} min={0} max={80} step={1} suffix="mm" onChange={v => updateGlass('gap', v)} />
              <RangeControl label="Pattern pitch" value={glass.pitch} min={4} max={40} step={1} suffix="mm" onChange={v => updateGlass('pitch', v)} />
              <RangeControl label="Ridge depth" value={glass.depth} min={0.1} max={2} step={0.01} suffix="" decimals={2} onChange={v => updateGlass('depth', v)} />
            </div>
          </div>
          <footer className="viewer-footer"><span><span className="status-dot" /> OPTICAL SIMULATION ACTIVE</span><span>Snell's law / AIR 1.00 → GLASS 1.52</span><span>FRAME / 200 × 200 MM</span></footer>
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
  return <div className="slider-control">
    <div className="slider-label"><span>{label}</span><b>{value.toFixed(decimals)}<small>{suffix}</small></b></div>
    <input aria-label={label} type="range" min={min} max={max} step={step} value={value} onChange={e => onChange(Number(e.target.value))} />
  </div>
}

export default App
