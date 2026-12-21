import { useEffect, useRef } from "react"
import L from "leaflet"
import { cn } from "@orahako/ui-primitives"
import type { Point } from "../types"
import { gcj2wgs, haversine, wgs2gcj } from "../utils"
import { OFFLINE_MAP_DATA_URL } from "../assets/map-offline"

export type MapTone = "ok" | "blocked" | "selected"

export interface MapMarker {
  id: string
  /** WGS-84 */
  lat: number
  lng: number
  tone?: MapTone
  /** 点位填充色（如按电量着色）；不传则按 tone 取默认色 */
  color?: string
  label?: string
  radius?: number
}

export interface MapTrack {
  /** [lat, lng] */
  points: [number, number][]
  /** true 表示点已经是 GCJ-02，无需转换 */
  gcj: boolean
}

export interface LeafletMapProps {
  /** WGS-84 */
  center: Point
  zoom?: number
  markers?: MapMarker[]
  /** WGS-84 多边形（运营区） */
  polygon?: Point[] | null
  track?: MapTrack | null
  /** WGS-84 点集：给出时自动缩放到刚好包含这些点 */
  fit?: Point[] | null
  /** 深夜配色（只作用于底图，不影响车辆点位与运营区线条） */
  night?: boolean
  onMarkerClick?: (id: string) => void
  /** 用户拖动 / 缩放地图停下来后回调（WGS-84） */
  onCenterChange?: (point: Point) => void
  className?: string
}

const TONE_COLOR: Record<MapTone, string> = {
  ok: "#12b668",
  blocked: "#9ca3af",
  selected: "#f97316",
}

const MAX_ZOOM = 18

const TILE_URL =
  "https://webrd0{s}.is.autonavi.com/appmaptile?lang=zh_cn&size=1&scale=1&style=8&x={x}&y={y}&z={z}"

/**
 * 运营区离线底图：脚本 scripts/build-offline-map.py 把校区周边高德瓦片（style=8）
 * 拼成一张 WebP 打进包里，覆盖范围内的视口不再请求在线瓦片；拖出范围才回退在线瓦片。
 * 边界是 GCJ-02（与瓦片一致），顺序 [[南, 西], [北, 东]]。
 */
const OFFLINE_BOUNDS: [[number, number], [number, number]] = [
  [39.8937471191638, 119.51999896351657],
  [39.91815569334178, 119.5563619735836],
]

interface PreparedMarker {
  id: string
  latlng: L.LatLng
  color: string
  radius: number
  selected: boolean
  label?: string
}

interface HitPoint {
  id: string
  x: number
  y: number
  r: number
  label?: string
}

function toGcjPair(lat: number, lng: number): [number, number] {
  const g = wgs2gcj(lat, lng)
  return [g[0], g[1]]
}

/** 高德瓦片（GCJ-02）底图；业务坐标一律 WGS-84，进出地图时转换 */
export function LeafletMap({
  center,
  zoom = 15,
  markers,
  polygon,
  track,
  fit,
  night = false,
  onMarkerClick,
  onCenterChange,
  className,
}: LeafletMapProps) {
  const hostRef = useRef<HTMLDivElement | null>(null)
  const mapRef = useRef<L.Map | null>(null)
  const shapeLayerRef = useRef<L.LayerGroup | null>(null)
  /** 车辆点位走单张自绘 Canvas：上千个点拖拽/更新只重绘一张画布，不再创建上千个 Leaflet 图层 */
  const markersRef = useRef<PreparedMarker[]>([])
  const redrawRef = useRef<(() => void) | null>(null)
  const cbRef = useRef<{ onMarkerClick?: (id: string) => void; onCenterChange?: (p: Point) => void }>({})
  cbRef.current.onMarkerClick = onMarkerClick
  cbRef.current.onCenterChange = onCenterChange
  const suppressRef = useRef(false)
  const initialCenterRef = useRef(center)
  const initialZoomRef = useRef(zoom)

  // 创建地图（只执行一次）
  useEffect(() => {
    const el = hostRef.current
    if (!el) return
    const c0 = initialCenterRef.current
    const gc = toGcjPair(c0.lat, c0.lng)
    const map = L.map(el, {
      center: gc,
      zoom: initialZoomRef.current,
      minZoom: 3,
      maxZoom: MAX_ZOOM,
      zoomControl: false,
      attributionControl: false,
      zoomAnimation: false,
      fadeAnimation: false,
      // 整池 1000+ 辆车点位走 Canvas，拖拽/缩放比上千个 SVG 节点顺滑
      preferCanvas: true,
    })
    L.control.zoom({ position: "topright" }).addTo(map)
    const attribution = L.control.attribution({ position: "bottomleft", prefix: false })
    attribution.addAttribution("© 高德地图")
    attribution.addTo(map)

    // 离线底图单独一层（tilePane 之上、markerPane 之下），方便统一套昼夜滤镜
    const offlinePane = map.createPane("xlbOffline")
    offlinePane.style.zIndex = "250"
    offlinePane.style.pointerEvents = "none"
    const offlineBounds = L.latLngBounds(OFFLINE_BOUNDS[0], OFFLINE_BOUNDS[1])
    L.imageOverlay(OFFLINE_MAP_DATA_URL, offlineBounds, {
      pane: "xlbOffline",
      interactive: false,
      alt: "地图",
      className: "xlb-offline-image",
    }).addTo(map)

    // 视口完全落在离线底图内就不加载在线瓦片；拖出覆盖范围才按需挂上在线瓦片
    let tiles: L.TileLayer | null = null
    const syncTiles = () => {
      const covered = offlineBounds.contains(map.getBounds())
      if (covered) {
        if (tiles) {
          map.removeLayer(tiles)
          tiles = null
        }
        return
      }
      if (!tiles) {
        tiles = L.tileLayer(TILE_URL, {
          subdomains: "1234",
          minZoom: 3,
          maxZoom: MAX_ZOOM,
          maxNativeZoom: MAX_ZOOM,
          className: "xlb-map-tiles",
        }).addTo(map)
      }
    }
    syncTiles()
    map.on("moveend zoomend", syncTiles)

    shapeLayerRef.current = L.layerGroup().addTo(map)
    map.on("moveend", () => {
      if (suppressRef.current) return
      const c = map.getCenter()
      const [lat, lng] = gcj2wgs(c.lat, c.lng)
      cbRef.current.onCenterChange?.({ lat, lng })
    })

    // 车辆点位画布：固定在视口上，拖动/缩放时用 rAF 节流重绘（上千个点用离屏小圆贴图 drawImage）
    const canvas = document.createElement("canvas")
    canvas.className = "xlb-dots-canvas"
    el.appendChild(canvas)
    const tip = document.createElement("div")
    tip.className = "xlb-map-tip xlb-dots-tip"
    tip.style.display = "none"
    el.appendChild(tip)
    const ctx = canvas.getContext("2d")
    const dpr = Math.min(2, (typeof window !== "undefined" && window.devicePixelRatio) || 1)
    const sprites = new Map<string, HTMLCanvasElement>()
    let hits: HitPoint[] = []
    let frame = 0

    const getSprite = (color: string, radius: number, selected: boolean): HTMLCanvasElement | null => {
      const key = `${color}|${radius}|${selected ? 1 : 0}`
      const cached = sprites.get(key)
      if (cached) return cached
      const size = Math.ceil((radius + 2) * 2)
      const c = document.createElement("canvas")
      c.width = Math.round(size * dpr)
      c.height = Math.round(size * dpr)
      const cx = c.getContext("2d")
      if (cx) {
        cx.scale(dpr, dpr)
        cx.beginPath()
        cx.arc(size / 2, size / 2, radius, 0, Math.PI * 2)
        cx.fillStyle = color
        cx.fill()
        cx.lineWidth = selected ? 2.5 : 2
        cx.strokeStyle = "#ffffff"
        cx.stroke()
      }
      sprites.set(key, c)
      return c
    }

    const drawMarkers = () => {
      frame = 0
      if (!ctx) return
      const w = el.clientWidth
      const h = el.clientHeight
      if (!w || !h) return
      const pw = Math.round(w * dpr)
      const ph = Math.round(h * dpr)
      if (canvas.width !== pw || canvas.height !== ph) {
        canvas.width = pw
        canvas.height = ph
      }
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
      ctx.clearRect(0, 0, w, h)
      hits = []
      for (const m of markersRef.current) {
        const p = map.latLngToContainerPoint(m.latlng)
        if (p.x < -20 || p.y < -20 || p.x > w + 20 || p.y > h + 20) continue
        const size = Math.ceil((m.radius + 2) * 2)
        const sprite = getSprite(m.color, m.radius, m.selected)
        if (sprite) ctx.drawImage(sprite, p.x - size / 2, p.y - size / 2, size, size)
        hits.push({ id: m.id, x: p.x, y: p.y, r: m.radius + 3, label: m.label })
      }
    }
    const scheduleMarkers = () => {
      if (frame) return
      frame = requestAnimationFrame(drawMarkers)
    }
    const findHit = (x: number, y: number): HitPoint | null => {
      let best: HitPoint | null = null
      let bestD = Infinity
      for (const hit of hits) {
        const dx = x - hit.x
        const dy = y - hit.y
        const d = dx * dx + dy * dy
        if (d <= hit.r * hit.r && d < bestD) {
          bestD = d
          best = hit
        }
      }
      return best
    }
    map.on("click", (e: L.LeafletMouseEvent) => {
      const hit = findHit(e.containerPoint.x, e.containerPoint.y)
      if (hit) cbRef.current.onMarkerClick?.(hit.id)
    })
    map.on("mousemove", (e: L.LeafletMouseEvent) => {
      const hit = findHit(e.containerPoint.x, e.containerPoint.y)
      if (hit && hit.label) {
        tip.textContent = hit.label
        tip.style.display = "block"
        tip.style.left = `${e.containerPoint.x}px`
        tip.style.top = `${e.containerPoint.y - hit.r - 2}px`
      } else {
        tip.style.display = "none"
      }
    })
    map.on("mouseout", () => {
      tip.style.display = "none"
    })
    map.on("move zoom resize viewreset", scheduleMarkers)
    mapRef.current = map
    redrawRef.current = scheduleMarkers

    let observer: ResizeObserver | null = null
    if (typeof ResizeObserver !== "undefined") {
      observer = new ResizeObserver(() => {
        map.invalidateSize()
        syncTiles()
        scheduleMarkers()
      })
      observer.observe(el)
    }
    const raf = requestAnimationFrame(() => {
      map.invalidateSize()
      syncTiles()
      scheduleMarkers()
    })

    return () => {
      cancelAnimationFrame(raf)
      if (frame) cancelAnimationFrame(frame)
      observer?.disconnect()
      redrawRef.current = null
      canvas.remove()
      tip.remove()
      map.off()
      map.remove()
      mapRef.current = null
      shapeLayerRef.current = null
    }
  }, [])

  // 中心点变化 → 移动地图
  useEffect(() => {
    const map = mapRef.current
    if (!map) return
    const cur = map.getCenter()
    const curWgs = gcj2wgs(cur.lat, cur.lng)
    if (haversine(curWgs[0], curWgs[1], center.lat, center.lng) < 1.5) return
    suppressRef.current = true
    map.setView(toGcjPair(center.lat, center.lng), Math.min(map.getZoom(), MAX_ZOOM), { animate: false })
    suppressRef.current = false
  }, [center.lat, center.lng])

  // 车辆点位：只更新数据引用并通知画布重绘
  useEffect(() => {
    const prepared: PreparedMarker[] = []
    for (const m of markers ?? []) {
      if (!Number.isFinite(m.lat) || !Number.isFinite(m.lng)) continue
      if (m.lat === 0 || m.lng === 0) continue
      const tone = m.tone ?? "ok"
      const selected = tone === "selected"
      const g = toGcjPair(m.lat, m.lng)
      prepared.push({
        id: m.id,
        latlng: L.latLng(g[0], g[1]),
        color: m.color ?? TONE_COLOR[tone],
        radius: m.radius ?? (selected ? 9 : 6),
        selected,
        label: m.label,
      })
    }
    markersRef.current = prepared
    redrawRef.current?.()
  }, [markers])

  // 运营区 + 轨迹 + 自动缩放
  useEffect(() => {
    const map = mapRef.current
    const layer = shapeLayerRef.current
    if (!map || !layer) return
    layer.clearLayers()

    if (polygon && polygon.length >= 3) {
      const ring = polygon.map((p) => toGcjPair(p.lat, p.lng))
      L.polygon(ring, {
        color: "#12b668",
        weight: 1.5,
        opacity: 0.75,
        dashArray: "7,5",
        fillColor: "#12b668",
        fillOpacity: 0.06,
        interactive: false,
      }).addTo(layer)
    }

    const fitPts: Point[] = []
    if (track && track.points.length > 0) {
      const pts: [number, number][] = track.points.map(([lat, lng]) =>
        track.gcj ? [lat, lng] : toGcjPair(lat, lng)
      )
      if (pts.length >= 2) {
        L.polyline(pts, { color: "#f97316", weight: 4, opacity: 0.9, interactive: false }).addTo(layer)
      }
      const first = pts[0]
      const last = pts[pts.length - 1]
      if (first) {
        L.circleMarker(first, {
          radius: 5,
          color: "#ffffff",
          weight: 2,
          fillColor: "#16a34a",
          fillOpacity: 1,
          interactive: false,
        }).addTo(layer)
      }
      if (last && pts.length > 1) {
        L.circleMarker(last, {
          radius: 5,
          color: "#ffffff",
          weight: 2,
          fillColor: "#dc2626",
          fillOpacity: 1,
          interactive: false,
        }).addTo(layer)
      }
      for (const p of pts) {
        const w = gcj2wgs(p[0], p[1])
        fitPts.push({ lat: w[0], lng: w[1] })
      }
    }
    if (fit && fit.length > 0) {
      for (const p of fit) fitPts.push(p)
    }
    if (fitPts.length > 0) {
      const bounds = L.latLngBounds(fitPts.map((p) => toGcjPair(p.lat, p.lng)))
      suppressRef.current = true
      map.fitBounds(bounds, { padding: [28, 28], maxZoom: 17, animate: false })
      suppressRef.current = false
    }
  }, [polygon, track, fit])

  return (
    <div
      ref={hostRef}
      className={cn(
        "xlb-map relative z-0 h-full w-full overflow-hidden rounded-2xl bg-muted",
        night && "xlb-map-night",
        className
      )}
    />
  )
}
