import type { JsonObject, Point, XlbConfig } from "./types"

/** 旧版默认坐标（市区中心，已迁移到运营区中心） */
export const LEGACY_DEFAULT_LAT = 39.93450164794922
export const LEGACY_DEFAULT_LNG = 119.61062622070312

export const DEFAULT_CONFIG: XlbConfig = {
  // 默认位置（WGS-84，运营区中心，离线底图覆盖范围内）
  lat: 39.9048,
  lng: 119.5324,
  radius: 3000,
  // 附近列表一次铺出半径内的全部车辆（整池约 1000+ 辆）
  limit: 5000,
}

export const AD_ACCOUNT_ID = "11423"
export const BASE_URL = "https://client3.uqbike.cn"

export function nowSec(): number {
  return Math.floor(Date.now() / 1000)
}

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

/** 两点球面距离（米） */
export function haversine(lat1: number, lng1: number, lat2: number, lng2: number): number {
  try {
    const r = 6371000.0
    const p1 = (lat1 * Math.PI) / 180
    const p2 = (lat2 * Math.PI) / 180
    const dp = p2 - p1
    const dl = ((lng2 - lng1) * Math.PI) / 180
    const a = Math.sin(dp / 2) ** 2 + Math.cos(p1) * Math.cos(p2) * Math.sin(dl / 2) ** 2
    return 2 * r * Math.asin(Math.min(1.0, Math.sqrt(a)))
  } catch {
    return 0.0
  }
}

/**
 * 接口时间字符串（本地时区）→ epoch 秒。
 * 支持 "YYYY-MM-DD HH:MM:SS"、"YYYY-MM-DD HH:MM"、"YYYY/MM/DD HH:MM:SS"。
 */
export function parseDt(text: unknown): number | null {
  if (typeof text !== "string" || !text) return null
  const m = text
    .trim()
    .match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})(?:[ T](\d{1,2}):(\d{1,2})(?::(\d{1,2}))?)?/)
  if (!m) return null
  const [, y, mo, d, h, mi, s] = m
  const date = new Date(
    Number(y),
    Number(mo) - 1,
    Number(d),
    Number(h ?? 0),
    Number(mi ?? 0),
    Number(s ?? 0)
  )
  const t = date.getTime()
  return Number.isFinite(t) ? Math.floor(t / 1000) : null
}

/**
 * 接口的里程单位并不统一：有的单按「米」给，有的按公里给。
 * 用骑行时长反推平均速度判断：滑板车不可能跑 40km/h 以上。
 */
export function normalizeMileage(mileage: unknown, durationSec: unknown): number {
  let n = Number(mileage ?? 0)
  if (!Number.isFinite(n) || n <= 0) return 0
  let sec = Number(durationSec ?? 0)
  if (!Number.isFinite(sec)) sec = 0
  const hours = Math.max(sec, 60) / 3600
  if (n / hours > 40) n = n / 1000
  return Math.round(n * 100) / 100
}

/** 上游金额字段是「分」，统一换成元；已经是小数的按元处理 */
export function moneyYuan(value: unknown): number {
  const n = Number(value ?? 0)
  if (!Number.isFinite(n)) return 0
  if (Math.abs(n - Math.round(n)) > 1e-9) return Math.round(n * 100) / 100
  return Math.round((n / 100) * 100) / 100
}

export function fmtDistance(meters: number | null | undefined): string {
  if (meters === null || meters === undefined) return ""
  if (meters < 1000) return `${Math.round(meters)} m`
  return `${(meters / 1000).toFixed(1)} km`
}

export function fmtDuration(sec: number): string {
  const total = Math.max(0, Math.floor(sec || 0))
  const h = Math.floor(total / 3600)
  const m = Math.floor((total % 3600) / 60)
  const s = total % 60
  const pad = (n: number) => (n < 10 ? `0${n}` : `${n}`)
  return `${h > 0 ? `${h}:` : ""}${pad(m)}:${pad(s)}`
}

export function fmtAge(sec: number | null | undefined): string {
  if (sec === null || sec === undefined) return ""
  if (sec < 120) return "刚刚上报"
  if (sec < 3600) return `${Math.floor(sec / 60)} 分钟前`
  if (sec < 86400) return `${Math.floor(sec / 3600)} 小时前`
  return `${Math.floor(sec / 86400)} 天前`
}

export function money(v: unknown): string {
  const n = Number(v ?? 0)
  return (Math.round(n * 100) / 100).toFixed(2)
}

/* ------------------------- 坐标系换算 -------------------------
   接口要 WGS-84（GPS 原始坐标），高德瓦片是 GCJ-02（火星坐标）。 */

const AXIS = 6378245.0
const ECC = 0.00669342162296594323

function outOfChina(lat: number, lng: number): boolean {
  return lng < 72.004 || lng > 137.8347 || lat < 0.8293 || lat > 55.8271
}

function transformLat(x: number, y: number): number {
  let r = -100 + 2 * x + 3 * y + 0.2 * y * y + 0.1 * x * y + 0.2 * Math.sqrt(Math.abs(x))
  r += ((20 * Math.sin(6 * x * Math.PI) + 20 * Math.sin(2 * x * Math.PI)) * 2) / 3
  r += ((20 * Math.sin(y * Math.PI) + 40 * Math.sin((y / 3) * Math.PI)) * 2) / 3
  r += ((160 * Math.sin((y / 12) * Math.PI) + 320 * Math.sin((y * Math.PI) / 30)) * 2) / 3
  return r
}

function transformLng(x: number, y: number): number {
  let r = 300 + x + 2 * y + 0.1 * x * x + 0.1 * x * y + 0.1 * Math.sqrt(Math.abs(x))
  r += ((20 * Math.sin(6 * x * Math.PI) + 20 * Math.sin(2 * x * Math.PI)) * 2) / 3
  r += ((20 * Math.sin(x * Math.PI) + 40 * Math.sin((x / 3) * Math.PI)) * 2) / 3
  r += ((150 * Math.sin((x / 12) * Math.PI) + 300 * Math.sin((x / 30) * Math.PI)) * 2) / 3
  return r
}

export function wgs2gcj(lat: number, lng: number): [number, number] {
  if (outOfChina(lat, lng)) return [lat, lng]
  let dLat = transformLat(lng - 105, lat - 35)
  let dLng = transformLng(lng - 105, lat - 35)
  const radLat = (lat / 180) * Math.PI
  let magic = Math.sin(radLat)
  magic = 1 - ECC * magic * magic
  const sqrtMagic = Math.sqrt(magic)
  dLat = (dLat * 180) / ((AXIS * (1 - ECC)) / (magic * sqrtMagic) * Math.PI)
  dLng = (dLng * 180) / ((AXIS / sqrtMagic) * Math.cos(radLat) * Math.PI)
  return [lat + dLat, lng + dLng]
}

export function gcj2wgs(lat: number, lng: number): [number, number] {
  if (outOfChina(lat, lng)) return [lat, lng]
  const g = wgs2gcj(lat, lng)
  return [lat * 2 - g[0], lng * 2 - g[1]]
}

/* ------------------------- 坐标字段猜测 ------------------------- */

function parseLonLat(v: unknown): Point | null {
  if (typeof v === "string") {
    const parts = v.trim().split(/[,\s|]+/)
    if (parts.length >= 2) {
      let a = Number(parts[0])
      let b = Number(parts[1])
      if (!Number.isFinite(a) || !Number.isFinite(b)) return null
      // 这家约定「经度,纬度」，按数值范围兜底纠正
      if (Math.abs(a) < 180 && Math.abs(b) < 90) return { lat: b, lng: a }
      if (Math.abs(b) < 180 && Math.abs(a) < 90) return { lat: a, lng: b }
    }
  }
  if (v && typeof v === "object" && !Array.isArray(v)) {
    const o = v as JsonObject
    const la = o.lat ?? o.la ?? o.latitude ?? o.Lat
    const lo = o.lon ?? o.lng ?? o.lo ?? o.longitude ?? o.Lon
    if (isValidCoord(la, lo)) return { lat: Number(la), lng: Number(lo) }
  }
  return null
}

function isValidCoord(la: unknown, lo: unknown): boolean {
  return (
    typeof la === "number" &&
    typeof lo === "number" &&
    !Number.isNaN(la) &&
    !Number.isNaN(lo) &&
    Math.abs(la) > 0 &&
    Math.abs(la) < 90 &&
    Math.abs(lo) > 0 &&
    Math.abs(lo) < 180
  )
}

/** 从订单详情里猜起点/终点坐标（字段名各版本不同） */
export function pickPoint(d: JsonObject | null | undefined, prefixes: readonly string[]): Point | null {
  if (!d || typeof d !== "object") return null
  const suffixes = [
    "lonlat",
    "LonLat",
    "lonLat",
    "LONLAT",
    "location",
    "Location",
    "point",
    "Point",
    "coordinate",
    "Coordinate",
    "coord",
    "Coord",
    "pos",
    "Pos",
  ]
  const latNames = ["lat", "la", "latitude", "Lat", "La"]
  const lngNames = ["lon", "lng", "lo", "longitude", "Lon", "Lng", "Lo"]
  for (const pre of prefixes) {
    for (const suf of suffixes) {
      const v = d[`${pre}${suf}`]
      if (v !== undefined && v !== null && v !== "" && typeof v !== "boolean") {
        const p = parseLonLat(v)
        if (p) return p
      }
    }
    for (const lk of latNames) {
      for (const gk of lngNames) {
        const la = d[`${pre}${lk}`]
        const lo = d[`${pre}${gk}`]
        if (isValidCoord(la, lo)) return { lat: la as number, lng: lo as number }
      }
    }
    for (const objKey of ["Point", "Location", "Coordinate"]) {
      const nested = d[`${pre}${objKey}`]
      if (nested && typeof nested === "object") {
        const p = parseLonLat(nested)
        if (p) return p
      }
    }
  }
  return null
}

/* ------------------------- 费用规则 ------------------------- */

/** 把计费字典翻译成人话。金额单位是「分」。 */
export function describeFee(fee: JsonObject | null | undefined): string {
  if (!fee || typeof fee !== "object") return ""
  const yuan = (fen: unknown) => {
    const n = Number(fen ?? 0)
    return Number.isFinite(n) ? n / 100 : 0
  }
  const parts: string[] = []
  const baseTime = Math.trunc(Number(fee.baseTime ?? 0))
  const baseFee = yuan(fee.baseTimeFee)
  if (baseFee) parts.push(baseTime ? `前 ${baseTime} 分钟 ${baseFee.toFixed(2)} 元` : `起步 ${baseFee.toFixed(2)} 元`)
  const overTime = Math.trunc(Number(fee.overTime ?? 0))
  const overFee = yuan(fee.overTimeFee)
  if (overFee && overTime) parts.push(`之后每 ${overTime} 分钟 ${overFee.toFixed(2)} 元`)
  const baseMile = fee.baseMile ?? 0
  const baseMileFee = yuan(fee.baseMileFee)
  if (baseMileFee) parts.push(`含 ${baseMile} 公里 ${baseMileFee.toFixed(2)} 元`)
  const overMileFee = yuan(fee.overMileFee)
  if (overMileFee) parts.push(`超出每公里 ${overMileFee.toFixed(2)} 元`)
  if (yuan(fee.areaMoney)) parts.push(`区外调度费 ${yuan(fee.areaMoney).toFixed(2)} 元`)
  if (yuan(fee.parkPointMoney)) parts.push(`非停车点还车 ${yuan(fee.parkPointMoney).toFixed(2)} 元`)
  return parts.join("；")
}

/** 按计费规则估算骑行 N 分钟的金额（元） */
export function estimateFee(fee: JsonObject | null | undefined, minutes: number): number {
  if (!fee) return 0
  const baseMin = Number(fee.baseTime ?? 0)
  const baseFee = Number(fee.baseTimeFee ?? 0) / 100
  const overMin = Number(fee.overTime ?? 0)
  const overFee = Number(fee.overTimeFee ?? 0) / 100
  const m = Math.max(0, Number(minutes) || 0)
  let cost = baseFee
  if (overMin > 0 && m > baseMin) cost += Math.ceil((m - baseMin) / overMin) * overFee
  return cost
}

/* ------------------------- Token / 车码 ------------------------- */

/** 统一 Token 前缀为规范的大写 `TOKEN:`（兼容用户粘贴 `token:` / `Token:` 等大小写写法） */
export function normalizeToken(raw: string): string {
  const text = String(raw ?? "").trim()
  return /^token:/i.test(text) ? `TOKEN:${text.slice(6)}` : text
}

export function tokenAccountId(token: string): string {
  const m = /^TOKEN:(\d+):/i.exec(normalizeToken(token))
  return m ? m[1] : ""
}

export function tokenUserId(token: string): string {
  const m = /^TOKEN:\d+:(\d+):/i.exec(normalizeToken(token))
  return m ? m[1] : ""
}

/** TOKEN:{账户}:{用户}:{uuid} -> 只留头尾，uuid 中间打码 */
export function maskToken(tok: string): string {
  if (!tok) return ""
  const normalized = normalizeToken(tok)
  try {
    const idx = normalized.lastIndexOf(":")
    const head = normalized.slice(0, idx)
    let uuid = normalized.slice(idx + 1)
    if (uuid.length >= 12) uuid = `${uuid.slice(0, 4)}-****-****-****-${uuid.slice(-4)}`
    else if (uuid.length > 6) uuid = `${uuid.slice(0, 2)}****${uuid.slice(-2)}`
    return `${head}:${uuid}`
  } catch {
    return normalized.length > 10 ? `${normalized.slice(0, 8)}…` : "***"
  }
}

/** 从抓包文本里抠出 token，兼容明文与 URL 编码两种形态，前缀不区分大小写，取最后一个（最新） */
export function extractToken(text: string): string | null {
  if (!text) return null
  const trimmed = text.trim()
  if (/^TOKEN:\d+:\d+:[0-9a-fA-F-]{36}$/i.test(trimmed)) return normalizeToken(trimmed)
  const hits = trimmed.match(/TOKEN:\d+:\d+:[0-9a-fA-F-]{36}/gi)
  if (hits && hits.length) return normalizeToken(hits[hits.length - 1])
  const enc = [...trimmed.matchAll(/token=([A-Za-z]{5})%3A(\d+)%3A(\d+)%3A([0-9a-fA-F-]{36})/gi)].filter(
    (m) => m[1].toLowerCase() === "token"
  )
  if (enc.length) {
    const last = enc[enc.length - 1]
    return `TOKEN:${last[2]}:${last[3]}:${last[4]}`
  }
  return null
}

export function isValidToken(token: string): boolean {
  return /^TOKEN:[^:\s]+:[^:\s]+:[^:\s]+$/.test(normalizeToken(token))
}

/** 车身二维码里可能是纯 8 位车码，也可能是带 code=xxx 的链接，统一抠出数字 */
export function extractCode(text: unknown): string {
  const s = String(text ?? "").trim()
  if (!s) return ""
  let m = s.match(/(?:userCode|machineNO|machineNo|code|no)=([0-9]{6,12})/i)
  if (m) return m[1]
  m = s.match(/(?:^|\D)(\d{8})(?!\d)/)
  if (m) return m[1]
  m = s.match(/(\d{6,12})/)
  return m ? m[1] : ""
}

export function todayKey(): string {
  const d = new Date()
  const m = d.getMonth() + 1
  const day = d.getDate()
  return `${d.getFullYear()}-${m < 10 ? `0${m}` : m}-${day < 10 ? `0${day}` : day}`
}

export function stamp(ms: number): string {
  const d = new Date(Number(ms))
  if (Number.isNaN(d.getTime())) return String(ms)
  const p = (n: number) => (n < 10 ? `0${n}` : `${n}`)
  return `${d.getMonth() + 1}/${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`
}

export function timeOfDay(epochSec: number): string {
  const d = new Date(epochSec * 1000)
  const p = (n: number) => (n < 10 ? `0${n}` : `${n}`)
  return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`
}
