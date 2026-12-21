import { createObservableSource, type MutableObservableSource } from "@orahako/sdk"
import type { PluginHttpService, PluginStorageService } from "@orahako/sdk"
import { toast } from "sonner"
import { XlbApi, emptyParkStatus } from "./api"
import type {
  CurrentOrder,
  GeoArea,
  JsonObject,
  MachineDetail,
  NearbyData,
  OccupyLog,
  OccupyMode,
  OccupyPhase,
  OccupyStatus,
  ParkStatus,
  RideCardsData,
  RideDetail,
  RideLogRow,
  RideTrack,
  XlbConfig,
  XlbResult,
  XlbStep,
} from "./types"
import {
  DEFAULT_CONFIG,
  describeFee,
  extractToken,
  haversine,
  isValidToken,
  LEGACY_DEFAULT_LAT,
  LEGACY_DEFAULT_LNG,
  maskToken,
  normalizeToken,
  nowSec,
  todayKey,
} from "./utils"

export type CenterLabel = "default" | "map" | "gps"

export interface CenterState {
  lat: number
  lng: number
  label: CenterLabel
}

export interface HistoryState {
  rows: RideLogRow[]
  total: number
  page: number
  loading: boolean
  error: string
  loaded: boolean
}

export interface UnlockIssue {
  code: string
  msg: string
  steps: XlbStep[]
  kind: "unlock" | "has-order"
}

export interface XlbState {
  hydrated: boolean
  loggedIn: boolean
  token: string
  loginBusy: boolean
  loginError: string
  config: XlbConfig
  center: CenterState
  user: JsonObject | null
  order: CurrentOrder | null
  elapsedBase: number
  elapsedAt: number
  park: ParkStatus
  occupy: OccupyStatus
  cards: RideCardsData | null
  unread: number
  nearby: NearbyData | null
  nearbyLoading: boolean
  nearbyError: string
  area: GeoArea | null
  detailCode: string
  detail: MachineDetail | null
  detailLoading: boolean
  detailError: string
  detailSteps: XlbStep[] | null
  detailFieldsOpen: boolean
  ringMuteUntil: number
  unlocking: boolean
  locking: boolean
  returning: boolean
  parkingBusy: boolean
  unlockIssue: UnlockIssue | null
  history: HistoryState
  today: { key: string; times: number; km: number; at: number } | null
  track: { orderNo: string; loading: boolean; data: RideTrack | null; error: string }
  detailRecord: {
    orderNo: string
    loading: boolean
    error: string
    data: RideDetail | null
  }
}

export const DEFAULT_CENTER: CenterState = {
  lat: DEFAULT_CONFIG.lat,
  lng: DEFAULT_CONFIG.lng,
  label: "default",
}

const OCCUPY_PHASE_TEXT: Record<OccupyPhase, string> = {
  idle: "未占用",
  unlocking: "正在解锁…",
  parking: "临时停车中",
  riding: "占用中",
  returning: "到点还车…",
  retry: "出错重试中…",
  stopped: "已停止",
}

const OCCUPY_MODE_TEXT: Record<OccupyMode, string> = {
  ride: "占用",
  park: "临时停车保号",
}

export const DEFAULT_CYCLE_MIN = 9
export const MIN_CYCLE_MIN = 1
export const MAX_CYCLE_MIN = 60

const RING_THRESHOLD = 510 // 8.5 分钟
const RING_INTERVAL = 5000

function blankOccupy(): OccupyStatus {
  return {
    active: false,
    mode: "ride",
    mode_text: OCCUPY_MODE_TEXT.ride,
    user_code: "",
    cycle_minutes: DEFAULT_CYCLE_MIN,
    cycle: 0,
    phase: "idle",
    phase_text: OCCUPY_PHASE_TEXT.idle,
    started_at: 0,
    next_at: 0,
    order_no: "",
    order_start_ts: 0,
    parking: false,
    parked_since: 0,
    last_error: "",
    logs: [],
  }
}

function asRecord(v: unknown): JsonObject {
  return v && typeof v === "object" && !Array.isArray(v) ? (v as JsonObject) : {}
}

function errorText(e: unknown): string {
  if (e instanceof Error) return e.message
  return String(e)
}

/** 以服务端给的秒数为基准，本地按毫秒补差 */
export function computeLiveElapsed(state: XlbState, nowMs: number): number {
  if (!state.order) return 0
  return state.elapsedBase + (nowMs - state.elapsedAt) / 1000
}

export const RING_NEAR_THRESHOLD = RING_THRESHOLD - 60

export interface ControllerDeps {
  http: Pick<PluginHttpService, "send">
  storage: PluginStorageService
}

export class XlbController {
  readonly state: MutableObservableSource<XlbState>
  /** 1s 心跳时钟（本地毫秒时间戳），页面用 useClock() 驱动倒计时 */
  readonly clock: MutableObservableSource<number>

  private readonly api: XlbApi
  private readonly storage: PluginStorageService

  private occupyRun = 0
  private occupyTask: Promise<void> | null = null
  private readonly waiters = new Set<() => void>()
  private disposed = false

  private clockTimer: ReturnType<typeof setInterval> | null = null
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null

  private nearbySeq = 0
  private nearbyCache = new Map<string, { at: number; data: NearbyData }>()
  private detailSeq = 0
  /** 计费规则按账号统一（费率一致），本次登录只取一次，所有车辆详情复用 */
  private feeCache: { fee: JsonObject | null; fee_text: string } | null = null
  /** 最近成功拿到的车辆详情，短时间重新打开先显示旧数据再后台刷新 */
  private detailCache = new Map<string, { at: number; detail: MachineDetail }>()

  // 自动响铃节流
  private ringOrderNo = ""
  private lastRingAt = 0
  private ringWarned = false
  private ringInFlight = false

  private lastOrderPoll = 0
  private lastDetailPoll = 0

  private visibilityHandler: (() => void) | null = null

  constructor(deps: ControllerDeps) {
    this.storage = deps.storage
    this.api = new XlbApi(deps.http, "", { ...DEFAULT_CONFIG })
    this.state = createObservableSource<XlbState>({
      hydrated: false,
      loggedIn: false,
      token: "",
      loginBusy: false,
      loginError: "",
      config: { ...DEFAULT_CONFIG },
      center: { ...DEFAULT_CENTER },
      user: null,
      order: null,
      elapsedBase: 0,
      elapsedAt: 0,
      park: emptyParkStatus(),
      occupy: blankOccupy(),
      cards: null,
      unread: 0,
      nearby: null,
      nearbyLoading: false,
      nearbyError: "",
      area: null,
      detailCode: "",
      detail: null,
      detailLoading: false,
      detailError: "",
      detailSteps: null,
      detailFieldsOpen: false,
      ringMuteUntil: 0,
      unlocking: false,
      locking: false,
      returning: false,
      parkingBusy: false,
      unlockIssue: null,
      history: { rows: [], total: 0, page: 1, loading: false, error: "", loaded: false },
      today: null,
      track: { orderNo: "", loading: false, data: null, error: "" },
      detailRecord: { orderNo: "", loading: false, error: "", data: null },
    })
    this.clock = createObservableSource<number>(Date.now())
  }

  // ---------------------------------------------------------------- 生命周期

  async init(): Promise<void> {
    const [token, configRaw, occupyRaw] = await Promise.all([
      this.safeGet(this.storage.secure, "token"),
      this.safeGet(this.storage.local, "config"),
      this.safeGet(this.storage.local, "occupy"),
    ])
    if (this.disposed) return

    const config = this.parseConfig(configRaw)
    this.api.config = config
    let occupy = blankOccupy()
    if (occupyRaw) {
      try {
        const parsed = JSON.parse(occupyRaw) as Partial<OccupyStatus> | null
        if (parsed && typeof parsed === "object") occupy = { ...blankOccupy(), ...parsed }
      } catch {
        occupy = blankOccupy()
      }
    }

    const center: CenterState = { lat: config.lat, lng: config.lng, label: "default" }
    this.state.set({
      ...this.state.getSnapshot(),
      hydrated: true,
      token: token || "",
      loggedIn: Boolean(token),
      config,
      center,
      occupy,
    })
    if (token) this.api.token = token

    this.startTimers()
    if (token) {
      void this.bootstrap()
    }
    if (occupy.active && occupy.user_code) {
      // 上次还有没跑完的循环：恢复状态并重新起循环
      const mode: OccupyMode = occupy.mode === "park" ? "park" : "ride"
      const mins = Math.min(MAX_CYCLE_MIN, Math.max(MIN_CYCLE_MIN, Number(occupy.cycle_minutes) || DEFAULT_CYCLE_MIN))
      const cycle = Number(occupy.cycle) || 0
      const restored: OccupyStatus = {
        ...blankOccupy(),
        active: true,
        mode,
        mode_text: OCCUPY_MODE_TEXT[mode],
        user_code: occupy.user_code,
        cycle_minutes: mins,
        cycle,
        phase: "unlocking",
        phase_text: OCCUPY_PHASE_TEXT.unlocking,
        started_at: nowSec(),
      }
      this.patchOccupy(() => restored)
      this.addOccupyLog("已恢复上次未结束的循环", true)
      this.launchOccupyLoop(occupy.user_code, mins * 60, mode)
    }
  }

  dispose(): void {
    this.disposed = true
    this.occupyRun += 1
    this.wakeAll()
    if (this.clockTimer) clearInterval(this.clockTimer)
    if (this.heartbeatTimer) clearInterval(this.heartbeatTimer)
    this.clockTimer = null
    this.heartbeatTimer = null
    if (this.visibilityHandler) {
      document.removeEventListener("visibilitychange", this.visibilityHandler)
      this.visibilityHandler = null
    }
  }

  private async safeGet(store: { getItem(key: string): Promise<string | null> }, key: string): Promise<string | null> {
    try {
      return await store.getItem(key)
    } catch {
      return null
    }
  }

  private async safeSet(store: { setItem(key: string, value: string): Promise<void> }, key: string, value: string): Promise<void> {
    try {
      await store.setItem(key, value)
    } catch {
      /* 持久化失败不影响主流程 */
    }
  }

  private async safeRemove(store: { removeItem(key: string): Promise<void> }, key: string): Promise<void> {
    try {
      await store.removeItem(key)
    } catch {
      /* ignore */
    }
  }

  private parseConfig(raw: string | null): XlbConfig {
    const cfg: XlbConfig = { ...DEFAULT_CONFIG }
    if (!raw) return cfg
    try {
      const parsed = JSON.parse(raw) as Partial<XlbConfig> | null
      if (parsed && typeof parsed === "object") {
        if (typeof parsed.lat === "number" && Number.isFinite(parsed.lat)) cfg.lat = parsed.lat
        if (typeof parsed.lng === "number" && Number.isFinite(parsed.lng)) cfg.lng = parsed.lng
        // 旧版默认坐标（市区中心）自动迁到运营区中心，用户自己选过的位置不动
        if (Math.abs(cfg.lat - LEGACY_DEFAULT_LAT) < 1e-6 && Math.abs(cfg.lng - LEGACY_DEFAULT_LNG) < 1e-6) {
          cfg.lat = DEFAULT_CONFIG.lat
          cfg.lng = DEFAULT_CONFIG.lng
        }
        if (typeof parsed.radius === "number" && Number.isFinite(parsed.radius)) {
          cfg.radius = Math.max(200, Math.min(Math.trunc(parsed.radius), 20000))
        }
        // 旧版本地配置里 limit 是 40（只显示最近 40 辆），已废弃：统一回到默认全量上限
        cfg.limit = DEFAULT_CONFIG.limit
      }
    } catch {
      /* 坏配置回退默认 */
    }
    return cfg
  }

  private update(patch: Partial<XlbState> | ((prev: XlbState) => XlbState)): void {
    if (this.disposed) return
    this.state.set((prev) => (typeof patch === "function" ? patch(prev) : { ...prev, ...patch }))
  }

  private snapshot(): XlbState {
    return this.state.getSnapshot()
  }

  private startTimers(): void {
    this.clockTimer = setInterval(() => {
      this.clock.set(Date.now())
    }, 1000)
    this.heartbeatTimer = setInterval(() => this.heartbeat(), 1500)
    if (typeof document !== "undefined") {
      this.visibilityHandler = () => {
        if (document.hidden) return
        this.lastOrderPoll = 0
        this.lastDetailPoll = 0
        // 回到前台立即唤醒循环等待，到点/超时的还车不用等下一个 3s 切片
        this.wakeAll()
        this.heartbeat()
      }
      document.addEventListener("visibilitychange", this.visibilityHandler)
    }
  }

  /** 统一心跳：订单 8s/30s、详情 20s、超时自动响铃 */
  private heartbeat(): void {
    if (this.disposed) return
    const s = this.snapshot()
    if (!s.loggedIn) return
    const now = Date.now()
    const hidden = typeof document !== "undefined" && document.hidden
    const occActive = s.occupy.active
    const pollEvery = hidden ? 30000 : s.order || occActive ? 8000 : 30000
    if (now - this.lastOrderPoll > pollEvery) {
      this.lastOrderPoll = now
      void this.refreshOrder()
    }
    if (!hidden && s.detailCode && now - this.lastDetailPoll > 20000) {
      this.lastDetailPoll = now
      void this.fetchDetail(true)
    }
    this.autoRing()
  }

  // ---------------------------------------------------------------- 登录 / 配置

  get token(): string {
    return this.snapshot().token
  }

  async login(raw: string): Promise<boolean> {
    this.update({ loginBusy: true, loginError: "" })
    const text = String(raw || "").trim()
    const extracted = normalizeToken(extractToken(text) || text)
    if (!extracted) {
      this.update({ loginBusy: false, loginError: "先把 Token 粘进来" })
      return false
    }
    if (!isValidToken(extracted)) {
      this.update({ loginBusy: false, loginError: "Token 格式不对，应形如 TOKEN:xxxx:xxxx:uuid" })
      return false
    }
    const old = this.api.token
    this.api.token = extracted
    const r = await this.api.userInfo()
    if (!r.ok) {
      this.api.token = old
      this.update({ loginBusy: false, loginError: r.msg || "登录失败" })
      return false
    }
    await this.safeSet(this.storage.secure, "token", extracted)
    this.feeCache = null
    this.detailCache.clear()
    this.api.clearNearbyPool()
    this.update({
      loggedIn: true,
      token: extracted,
      loginBusy: false,
      loginError: "",
      user: r.data,
    })
    toast.success("登录成功")
    await this.bootstrap()
    return true
  }

  async logout(): Promise<void> {
    this.occupyRun += 1
    this.wakeAll()
    this.occupyTask = null
    await this.safeRemove(this.storage.secure, "token")
    await this.safeRemove(this.storage.local, "occupy")
    this.api.token = ""
    this.cancelAutoRing()
    this.nearbyCache.clear()
    this.api.clearNearbyPool()
    this.feeCache = null
    this.detailCache.clear()
    this.update((prev) => ({
      ...prev,
      loggedIn: false,
      token: "",
      user: null,
      order: null,
      elapsedBase: 0,
      elapsedAt: Date.now(),
      park: emptyParkStatus(),
      occupy: blankOccupy(),
      cards: null,
      unread: 0,
      nearby: null,
      nearbyError: "",
      area: null,
      detailCode: "",
      detail: null,
      detailError: "",
      detailSteps: null,
      detailFieldsOpen: false,
      ringMuteUntil: 0,
      unlockIssue: null,
      detailLoading: false,
      unlocking: false,
      history: { rows: [], total: 0, page: 1, loading: false, error: "", loaded: false },
      today: null,
      track: { orderNo: "", loading: false, data: null, error: "" },
      detailRecord: { orderNo: "", loading: false, error: "", data: null },
      loginError: "",
      loginBusy: false,
    }))
  }

  private async forceLogout(message: string): Promise<void> {
    toast.error(message || "登录已失效，请重新获取 Token")
    await this.logout()
    this.update({ loginError: message || "登录已失效，请重新获取 Token" })
  }

  private clearLoginError(): void {
    this.update({ loginError: "" })
  }

  /** 一次拿齐首屏：用户、当前订单、未读数、骑行卡（并发） */
  async bootstrap(): Promise<void> {
    const s = this.snapshot()
    if (!s.token) return
    const [userR, orderR, unreadR, cardsR] = await Promise.all([
      this.api.userInfo(),
      this.api.currentOrder().catch((): XlbResult<CurrentOrder | null> => ({ ok: false, data: null, msg: "", code: "" })),
      this.api.unread().catch(() => ({ ok: false, data: null, msg: "", code: "" })),
      this.api.rideCards().catch((): XlbResult<RideCardsData> => ({ ok: false, data: null, msg: "", code: "" })),
    ])
    if (this.disposed) return
    if (userR.code === "LOGIN_EXPIRED" || orderR.code === "LOGIN_EXPIRED") {
      await this.forceLogout(userR.msg || orderR.msg || "登录已失效，请重新获取 Token")
      return
    }
    this.update({
      user: userR.ok ? userR.data : this.snapshot().user,
      unread: unreadR.ok && unreadR.data ? Number(unreadR.data.count) || 0 : this.snapshot().unread,
      cards: cardsR.ok ? cardsR.data : this.snapshot().cards,
    })
    if (orderR.ok) {
      const order = orderR.data
      if (order) this.handleOrder(order)
      else this.handleOrder(null)
    }
    if (this.snapshot().loggedIn) {
      if (!this.snapshot().nearby && !this.snapshot().nearbyLoading) {
        void this.loadNearby()
        void this.loadArea()
      }
    }
  }

  private parseCoordinate(v: number): number | null {
    return Number.isFinite(v) ? v : null
  }

  /** 地图拖动 / 定位 / 恢复默认位置 */
  setCenter(lat: number, lng: number, label: CenterLabel, opts: { query?: boolean } = {}): void {
    const nlat = this.parseCoordinate(lat)
    const nlng = this.parseCoordinate(lng)
    if (nlat === null || nlng === null) return
    const prev = this.snapshot()
    const config: XlbConfig = { ...prev.config, lat: nlat, lng: nlng }
    this.update({ center: { lat: nlat, lng: nlng, label }, config })
    void this.safeSet(this.storage.local, "config", JSON.stringify(config))
    if (opts.query) {
      this.nearbyCache.clear()
      void this.loadNearby()
      void this.loadArea()
    }
  }

  setRadius(radius: number): void {
    const r = Math.max(200, Math.min(Math.trunc(radius || 3000), 20000))
    const prev = this.snapshot()
    if (prev.config.radius === r) {
      void this.loadNearby(true)
      return
    }
    const config = { ...prev.config, radius: r }
    this.update({ config })
    void this.safeSet(this.storage.local, "config", JSON.stringify(config))
    void this.loadNearby()
  }

  // ---------------------------------------------------------------- 附近

  async loadNearby(force = false): Promise<void> {
    const s = this.snapshot()
    const { lat, lng } = s.center
    const radius = s.config.radius
    const key = `${lat.toFixed(5)},${lng.toFixed(5)},${radius}`
    const hit = this.nearbyCache.get(key)
    if (!force && hit && Date.now() - hit.at < 15000) {
      this.update({ nearby: hit.data, nearbyLoading: false, nearbyError: "" })
      return
    }
    const seq = ++this.nearbySeq
    this.update({ nearbyLoading: true, nearbyError: "" })
    const r = await this.api.nearby(lat, lng, radius, s.config.limit, true, force)
    if (this.disposed || seq !== this.nearbySeq) return
    if (!r.ok || !r.data) {
      if (r.code === "LOGIN_EXPIRED") {
        void this.forceLogout(r.msg)
        return
      }
      this.update({ nearbyLoading: false, nearbyError: r.msg || "加载失败" })
      return
    }
    this.nearbyCache.set(key, { at: Date.now(), data: r.data })
    if (this.nearbyCache.size > 12) {
      const oldest = [...this.nearbyCache.entries()].sort((a, b) => a[1].at - b[1].at)[0]
      if (oldest) this.nearbyCache.delete(oldest[0])
    }
    this.update({ nearby: r.data, nearbyLoading: false, nearbyError: "" })
  }

  async loadArea(): Promise<void> {
    const s = this.snapshot()
    const r = await this.api.geoArea(s.center.lat, s.center.lng)
    if (this.disposed) return
    this.update({ area: r.ok && r.data ? r.data : null })
  }

  // ---------------------------------------------------------------- 车辆详情

  openDetail(rawCode: string): void {
    const code = String(rawCode || "").replace(/[^0-9a-zA-Z]/g, "")
    if (!code) {
      toast.error("先输入车辆编号")
      return
    }
    const cached = this.detailCache.get(code)
    const prefill =
      cached && Date.now() - cached.at <= 60_000
        ? { ...cached.detail, occupy: this.occupyStatus(), server_time: nowSec() }
        : null
    this.update({
      detailCode: code,
      detail: prefill,
      detailError: "",
      detailSteps: null,
      detailLoading: true,
      detailFieldsOpen: false,
      unlockIssue: null,
    })
    void this.fetchDetail(Boolean(prefill))
  }

  clearDetail(): void {
    this.detailSeq += 1
    this.update({ detailCode: "", detail: null, detailError: "", detailSteps: null, detailLoading: false })
  }

  toggleDetailFields(): void {
    this.update({ detailFieldsOpen: !this.snapshot().detailFieldsOpen })
  }

  async fetchDetail(silent = false): Promise<void> {
    const code = this.snapshot().detailCode
    if (!code) return
    const seq = ++this.detailSeq
    if (!silent) this.update({ detailLoading: true })
    const res = await this.api.resolveCode(code)
    if (this.disposed || seq !== this.detailSeq) return
    if (!res.ok || !res.data) {
      if (res.code === "LOGIN_EXPIRED") {
        void this.forceLogout(res.msg)
        return
      }
      this.failDetail(res.msg || "未知原因", silent)
      return
    }
    const uc = res.data.user_code
    const feeCached = this.feeCache
    // 只等车辆状态这一个请求：费用规则命中缓存、订单直接用正在轮询的 state.order
    const [stR, feeR] = await Promise.all([
      this.api.machineStatus(uc),
      feeCached ? Promise.resolve(null) : this.api.machineFee(uc),
    ])
    if (this.disposed || seq !== this.detailSeq) return
    if (
      stR.code === "LOGIN_EXPIRED" ||
      (feeR !== null && feeR.code === "LOGIN_EXPIRED")
    ) {
      void this.forceLogout(stR.msg || (feeR ? feeR.msg : ""))
      return
    }
    if (!stR.ok || !stR.data) {
      this.failDetail(stR.msg || "读取车辆状态失败", silent)
      return
    }
    const prev = this.snapshot()
    const center = prev.center
    const status = stR.data
    let distance: number | null = null
    if (typeof status.lat === "number" && typeof status.lon === "number") {
      distance = Math.round(haversine(center.lat, center.lng, status.lat, status.lon) * 10) / 10
    }
    let feeInfo = feeCached
    if (!feeInfo && feeR && feeR.ok && feeR.data) {
      feeInfo = { fee: feeR.data, fee_text: describeFee(feeR.data) }
      this.feeCache = feeInfo
    }
    const curOrder = prev.order
    const riding = Boolean(curOrder && String(curOrder.user_code || "") === uc)
    const order = riding ? curOrder : null
    const orderNo = order?.order_no || ""
    const park = this.parkStatusFor(orderNo)
    const serverTime = nowSec()
    const detail: MachineDetail = {
      user_code: uc,
      machine_no: res.data.machine_no,
      resolved_by: res.data.resolved_by,
      status,
      fee: feeInfo ? feeInfo.fee : null,
      fee_text: feeInfo ? feeInfo.fee_text : "",
      center: { lat: center.lat, lng: center.lng },
      distance,
      riding,
      order: order ? { ...order, parked: park.parked } : null,
      park,
      occupy: this.occupyStatus(),
      server_time: serverTime,
    }
    const patch: Partial<XlbState> = {
      detail,
      detailLoading: false,
      detailError: "",
    }
    // 服务端订单列表还没刷出来时，用刚解锁成功的信息顶上，别让还车按钮闪一下就没
    if (!riding && prev.order && String(prev.order.user_code) === uc && prev.order._pending) {
      detail.riding = true
      detail.order = { ...prev.order, parked: false }
      patch.detail = { ...detail }
    }
    this.detailCache.set(uc, { at: Date.now(), detail })
    if (this.detailCache.size > 24) {
      const oldest = [...this.detailCache.entries()].sort((a, b) => a[1].at - b[1].at)[0]
      if (oldest) this.detailCache.delete(oldest[0])
    }
    this.update(patch)
  }

  private failDetail(msg: string, silent: boolean): void {
    const prev = this.snapshot()
    if (silent && prev.detail) {
      this.update({ detailLoading: false })
      return
    }
    this.update({ detailLoading: false, detail: null, detailError: msg })
  }

  private parkStatusFor(orderNo = ""): ParkStatus {
    const p = this.snapshot().park
    const parked = Boolean(p.order_no) && (!orderNo || p.order_no === orderNo)
    if (!parked) return emptyParkStatus()
    return {
      parked: true,
      order_no: p.order_no,
      user_code: p.user_code,
      parked_at: p.parked_at,
      elapsed: p.parked_at ? nowSec() - p.parked_at : 0,
      source: p.source,
    }
  }

  private setPark(orderNo: string, userCode: string, source: string): void {
    const park: ParkStatus = {
      parked: Boolean(orderNo),
      order_no: orderNo || "",
      user_code: userCode || "",
      parked_at: orderNo ? nowSec() : 0,
      elapsed: 0,
      source: orderNo ? source : "",
    }
    this.update({ park })
  }

  private clearPark(orderNo = ""): void {
    const p = this.snapshot().park
    if (orderNo && p.order_no && p.order_no !== orderNo) return
    this.update({ park: emptyParkStatus() })
  }

  // ---------------------------------------------------------------- 订单 / 计时

  /** 当前这一单已经骑了多少秒：以服务端给的数为基准，本地每秒补差 */
  liveElapsed(): number {
    const s = this.snapshot()
    if (!s.order) return 0
    return s.elapsedBase + (Date.now() - s.elapsedAt) / 1000
  }

  private handleOrder(order: CurrentOrder | null): void {
    const prev = this.snapshot()
    const prevOrder = prev.order
    if (!order || !(order.order_no || order._pending)) {
      this.cancelAutoRing()
      this.update({ order: null, elapsedBase: 0, elapsedAt: Date.now() })
      return
    }
    const next: CurrentOrder = { ...order }
    const park = this.parkStatusFor(next.order_no || "")
    next.parked = park.parked
    const srvSec = Number(next.elapsed || 0)
    const sameOrder =
      prevOrder && prevOrder.order_no && next.order_no && prevOrder.order_no === next.order_no && !prevOrder._pending
    if (sameOrder) {
      const live = prev.elapsedBase + (Date.now() - prev.elapsedAt) / 1000
      if (Math.abs(srvSec - live) > 3) {
        this.update({ order: next, elapsedBase: srvSec, elapsedAt: Date.now() })
      } else {
        this.update({ order: next })
      }
    } else {
      this.ringOrderNo = String(next.order_no || "")
      this.lastRingAt = 0
      this.ringWarned = false
      this.update({ order: next, elapsedBase: srvSec, elapsedAt: Date.now(), ringMuteUntil: 0 })
    }
  }

  private cancelAutoRing(): void {
    this.lastRingAt = 0
    this.ringWarned = false
    this.ringOrderNo = ""
    this.ringInFlight = false
  }

  async refreshOrder(): Promise<void> {
    const r = await this.api.currentOrder()
    if (this.disposed) return
    if (!r.ok) {
      if (r.code === "LOGIN_EXPIRED") void this.forceLogout(r.msg)
      return
    }
    const prev = this.snapshot()
    const before = prev.order?.order_no ?? null
    const data = r.data
    if (!data && prev.order && prev.order._pending && Date.now() - prev.elapsedAt < 15000) {
      // 刚解锁、服务端还没落好订单：本地占位别被一次空结果抹掉
      return
    }
    if (!data) {
      if (prev.park.parked) this.clearPark()
      this.handleOrder(null)
    } else {
      this.handleOrder(data)
    }
    const after = data?.order_no ?? null
    if (before !== after) {
      if (this.snapshot().loggedIn) void this.loadNearby()
      if (this.snapshot().detailCode) void this.fetchDetail(true)
    }
  }

  // ---------------------------------------------------------------- 响铃

  private async ringAuto(): Promise<void> {
    const s = this.snapshot()
    if (!s.order || !s.order.user_code) return
    if (this.ringInFlight) return
    this.ringInFlight = true
    try {
      const r = await this.api.ring(s.order.user_code, "")
      if (this.disposed) return
      if (r.ok || !r.code) return
      if (r.code === "NO_ORDER") {
        this.lastRingAt = 0
        this.ringWarned = false
        this.ringOrderNo = ""
        this.handleOrder(null)
        toast("订单已结束，自动响铃已停")
      } else if (r.code === "ORDER_MISMATCH" || r.code === "ORDER_UNKNOWN") {
        this.update({ ringMuteUntil: Date.now() + 10000 })
        void this.refreshOrder()
      }
    } finally {
      this.ringInFlight = false
    }
  }

  private autoRing(): void {
    const s = this.snapshot()
    if (!s.order || !s.order.user_code) return
    const sec = this.liveElapsed()
    const now = Date.now()
    const curNo = String(s.order.order_no || "")
    if (this.ringOrderNo !== curNo) {
      this.ringOrderNo = curNo
      this.lastRingAt = 0
      this.ringWarned = false
    }
    if (sec < RING_THRESHOLD) {
      this.ringWarned = false
      return
    }
    if (s.ringMuteUntil && now < s.ringMuteUntil) return
    if (!this.ringWarned) {
      this.ringWarned = true
      toast.warning("骑行已超过 8 分半，开始自动响铃（每 5 秒一次），点「还车」或骑行条的「静音」即停")
    }
    if (now - this.lastRingAt >= RING_INTERVAL) {
      this.lastRingAt = now
      void this.ringAuto()
    }
  }

  isRingMuted(): boolean {
    const until = this.snapshot().ringMuteUntil
    return Boolean(until && Date.now() < until)
  }

  isNearRingTime(): boolean {
    const s = this.snapshot()
    if (!s.order) return false
    return this.liveElapsed() >= RING_THRESHOLD - 60 || this.isRingMuted()
  }

  toggleRingMute(): void {
    const now = Date.now()
    const s = this.snapshot()
    if (s.ringMuteUntil && now < s.ringMuteUntil) {
      this.update({ ringMuteUntil: 0 })
      toast.success("已恢复自动响铃")
    } else {
      this.update({ ringMuteUntil: now + 30 * 60 * 1000 })
      toast.success("自动响铃已静音 30 分钟，再点一次恢复")
    }
  }

  /** 手动响铃（用户亲手点了响铃，直接响） */
  async ringCode(rawCode: string, machineNo = ""): Promise<boolean> {
    const code = String(rawCode || "").replace(/[^0-9a-zA-Z]/g, "")
    if (!code) {
      toast.error("车辆编号不对")
      return false
    }
    const res = await this.api.resolveCode(code)
    if (!res.ok || !res.data) {
      toast.error(res.msg || "响铃没成功")
      return false
    }
    const r = await this.api.ring(res.data.user_code, machineNo || res.data.machine_no || "")
    if (r.ok) {
      toast.success(r.msg || "已发送响铃，听一下附近的声音")
    } else {
      if (r.code === "LOGIN_EXPIRED") void this.forceLogout(r.msg)
      toast.error(r.msg || "响铃没成功")
    }
    return r.ok
  }

  // ---------------------------------------------------------------- 解锁 / 还车 / 临时停车

  async unlock(rawCode: string): Promise<boolean> {
    let code = String(rawCode || "").replace(/[^0-9a-zA-Z]/g, "")
    if (!code) {
      toast.error("先输入车辆编号")
      return false
    }
    this.update({ unlocking: true, unlockIssue: null, detailSteps: null })
    toast("正在解锁…")
    const res = await this.api.resolveCode(code)
    if (!res.ok || !res.data) {
      this.update({ unlocking: false })
      toast.error(res.msg || "解锁失败")
      return false
    }
    code = res.data.user_code
    const r = await this.api.borrow(code)
    if (this.disposed) return false
    this.update({ unlocking: false })
    if (r.ok) {
      const od = asRecord(r.data)
      const odCode = String(od.user_code || code)
      this.handleOrder({
        order_no: String(od.order_no || ""),
        user_code: odCode,
        elapsed: 0,
        start_ts: Number(od.start_ts) || nowSec(),
        _pending: !od.order_no,
      })
      this.clearPark()
      toast.success("解锁成功，可以直接骑了")
      this.openDetail(code)
      this.nearbyCache.clear()
      void this.loadNearby(true)
      setTimeout(() => void this.refreshOrder(), 700)
      setTimeout(() => {
        if (this.snapshot().detailCode === code) void this.fetchDetail(true)
      }, 1500)
      return true
    }
    toast.error(r.msg || "解锁失败")
    const steps = r.steps || []
    if (r.code === "ALREADY_RIDING") {
      void this.refreshOrder()
      this.openDetail(code)
      this.update({ detailSteps: steps })
      return false
    }
    if (r.code === "HAS_ORDER") {
      void this.refreshOrder()
      this.update({ unlockIssue: { code: r.code, msg: r.msg || "先还掉手上的车再解这辆", steps, kind: "has-order" } })
      return false
    }
    const prev = this.snapshot()
    if (prev.detailCode === code) {
      this.update({ detailSteps: steps })
    } else {
      this.update({ unlockIssue: { code: r.code, msg: r.msg || "解锁失败", steps, kind: "unlock" } })
    }
    return false
  }

  dismissUnlockIssue(): void {
    this.update({ unlockIssue: null })
  }

  /** 用户点「还车」：直接还；循环在跑时先停循环并还车 */
  async returnBike(): Promise<void> {
    const s = this.snapshot()
    if (!s.order) {
      toast.error("当前没有进行中的订单")
      return
    }
    if (!s.order.order_no) {
      toast("订单号还在生成，稍等一下")
      void this.refreshOrder()
      return
    }
    if (s.returning) return
    if (s.occupy.active) {
      this.update({ returning: true })
      try {
        await this.stopOccupy(true)
      } finally {
        this.update({ returning: false })
      }
      return
    }
    const orderNo = s.order.order_no
    const userCode = s.order.user_code
    this.update({ returning: true })
    toast("正在还车…")
    try {
      const r = await this.api.returnBike(orderNo, userCode, true)
      if (this.disposed) return
      if (r.code === "LOGIN_EXPIRED") {
        void this.forceLogout(r.msg)
        return
      }
      if (r.ok) {
        toast.success(r.msg || "还车成功")
        this.clearPark()
        this.handleOrder(null)
        setTimeout(() => void this.refreshOrder(), 900)
        if (this.snapshot().detailCode) void this.fetchDetail(true)
        this.nearbyCache.clear()
        void this.loadNearby(true)
      } else {
        toast.error(r.msg || "还车失败")
        void this.refreshOrder()
      }
    } finally {
      this.update({ returning: false })
    }
  }

  /** 临时停车（订单不结束、计费继续），默认同时启动保号循环 */
  async parkOrder(minutes = DEFAULT_CYCLE_MIN): Promise<void> {
    const s = this.snapshot()
    if (!s.order) {
      toast.error("当前没有进行中的订单")
      return
    }
    const orderNo = s.order.order_no
    const userCode = s.order.user_code
    if (!orderNo) {
      toast("订单号还在生成，稍等一下")
      void this.refreshOrder()
      return
    }
    if (s.parkingBusy) return
    const mins = Math.min(MAX_CYCLE_MIN, Math.max(MIN_CYCLE_MIN, Math.trunc(minutes) || DEFAULT_CYCLE_MIN))
    this.update({ parkingBusy: true })
    toast("正在临时停车…")
    try {
      const r = await this.api.parkRide(orderNo, userCode)
      if (this.disposed) return
      if (!r.ok) {
        toast.error(r.msg || "临时停车失败")
        void this.refreshOrder()
        return
      }
      this.setPark(orderNo, userCode, "user")
      const st = this.snapshot().occupy
      let started = false
      if (!st.active && userCode) {
        const res = await this.startOccupy(userCode, mins, "park")
        started = res.ok
      }
      const cur = this.snapshot().occupy
      if (started) {
        toast.success(`已临时停车，计费继续；第 ${mins} 分钟自动还车并重新解锁`)
      } else if (cur.active && cur.mode !== "park") {
        toast("已临时停车；但当前「占用」循环在跑，保号循环要等它停下来才会启用")
      } else {
        toast.success("已临时停车，计费继续")
      }
      this.refreshOrderAfterPark()
    } finally {
      this.update({ parkingBusy: false })
    }
  }

  private refreshOrderAfterPark(): void {
    const s = this.snapshot()
    if (s.order) {
      this.update({ order: { ...s.order, parked: true } })
    }
    if (s.detail) {
      this.update({
        detail: {
          ...s.detail,
          park: this.parkStatusFor(s.detail.order?.order_no || ""),
          order: s.detail.order ? { ...s.detail.order, parked: true } : null,
        },
      })
    }
    void this.refreshOrder()
  }

  /** 解除临时停车，恢复骑行；若保号循环在跑一并停掉 */
  async continueRide(): Promise<void> {
    const s = this.snapshot()
    if (s.occupy.active && s.occupy.mode === "park") {
      const res = await this.stopOccupy(false)
      if (res.ok) toast.success(res.msg)
      else toast.error(res.msg)
      return
    }
    if (!s.order || !s.order.order_no) {
      toast.error("当前没有进行中的订单")
      return
    }
    toast("正在解除临时停车…")
    const r = await this.api.continueRide(s.order.order_no, s.order.user_code)
    if (this.disposed) return
    if (r.code === "LOGIN_EXPIRED") {
      void this.forceLogout(r.msg)
      return
    }
    if (r.ok) {
      this.clearPark()
      toast.success(r.msg || "已继续骑行")
    } else {
      toast.error(r.msg || "解除失败")
    }
    void this.refreshOrder()
    if (this.snapshot().detailCode) void this.fetchDetail(true)
  }

  // ---------------------------------------------------------------- 占用 / 临时停车保号循环

  occupyStatus(): OccupyStatus {
    const s = this.snapshot()
    const o = s.occupy
    const now = nowSec()
    return {
      ...o,
      logs: [...o.logs],
      remaining: o.next_at ? Math.max(0, o.next_at - now) : 0,
      elapsed: o.started_at ? now - o.started_at : 0,
      server_time: now,
    } as OccupyStatus & { remaining: number; elapsed: number; server_time: number }
  }

  private patchOccupy(updater: (prev: OccupyStatus) => OccupyStatus, runId?: number): boolean {
    if (runId !== undefined && runId !== this.occupyRun) return false
    if (this.disposed) return false
    const prev = this.snapshot().occupy
    const next = updater(prev)
    this.update({ occupy: next })
    this.persistOccupy(next)
    return true
  }

  private persistOccupy(o: OccupyStatus): void {
    if (this.disposed) return
    const plain: OccupyStatus = { ...o, logs: o.logs.slice(-40) }
    void this.safeSet(this.storage.local, "occupy", JSON.stringify(plain))
  }

  private addOccupyLog(text: string, ok = true, runId?: number): void {
    if (runId !== undefined && runId !== this.occupyRun) return
    this.patchOccupy(
      (prev) => {
        const logs: OccupyLog[] = [...prev.logs, { t: nowSec(), text, ok }].slice(-40)
        return { ...prev, logs }
      },
      runId
    )
  }

  private updateOccupy(patch: Partial<OccupyStatus>, runId?: number): void {
    this.patchOccupy((prev) => {
      const next = { ...prev, ...patch }
      if (patch.phase && !patch.phase_text) next.phase_text = OCCUPY_PHASE_TEXT[patch.phase] || patch.phase
      return next
    }, runId)
  }

  private waitAbortable(ms: number): Promise<void> {
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.waiters.delete(wake)
        resolve()
      }, ms)
      const wake = () => {
        clearTimeout(timer)
        resolve()
      }
      this.waiters.add(wake)
    })
  }

  private wakeAll(): void {
    for (const w of [...this.waiters]) {
      this.waiters.delete(w)
      w()
    }
  }

  private isOccupyRun(runId: number): boolean {
    return !this.disposed && runId === this.occupyRun && this.snapshot().occupy.active
  }

  async startOccupy(
    userCode: string,
    cycleMinutes: number = DEFAULT_CYCLE_MIN,
    mode: OccupyMode = "ride"
  ): Promise<{ ok: boolean; msg: string; code?: string }> {
    const code = String(userCode || "").trim()
    if (!code) return { ok: false, msg: "缺少车辆编号", code: "BAD_INPUT" }
    const m: OccupyMode = String(mode).toLowerCase() === "park" ? "park" : "ride"
    const mins = Math.min(MAX_CYCLE_MIN, Math.max(MIN_CYCLE_MIN, Math.trunc(Number(cycleMinutes)) || DEFAULT_CYCLE_MIN))
    const cur = this.snapshot().occupy
    if (cur.active) {
      const same = cur.user_code === code
      return {
        ok: false,
        msg: same ? "已经在占用这台车了" : `已经在占用 ${cur.user_code} 了，先停止再换车`,
        code: "BUSY",
      }
    }
    const next: OccupyStatus = {
      ...blankOccupy(),
      active: true,
      mode: m,
      mode_text: OCCUPY_MODE_TEXT[m],
      user_code: code,
      cycle_minutes: mins,
      phase: "unlocking",
      phase_text: OCCUPY_PHASE_TEXT.unlocking,
      started_at: nowSec(),
      logs: [],
    }
    this.occupyRun += 1
    this.patchOccupy(() => next)
    this.addOccupyLog(
      m === "park"
        ? `开始临时停车保号 ${code}，第 ${mins} 分钟自动还车并重新解锁`
        : `开始占用 ${code}，每 ${mins} 分钟还车再解锁一次`,
      true
    )
    this.launchOccupyLoop(code, mins * 60, m)
    return { ok: true, msg: m === "park" ? "已开始临时停车保号" : "已开始占用" }
  }

  private launchOccupyLoop(code: string, cycleSec: number, mode: OccupyMode): void {
    const runId = this.occupyRun
    this.occupyTask = this.runOccupyLoop(code, cycleSec, mode, runId).catch((e) => {
      if (!this.disposed) this.addOccupyLog(`循环异常：${errorText(e)}`, false, runId)
    })
  }

  private async runOccupyLoop(code: string, cycleSec: number, mode: OccupyMode, runId: number): Promise<void> {
    const parkMode = mode === "park"
    while (this.isOccupyRun(runId)) {
      const order = await this.ensureOccupyOrder(code, runId)
      if (!this.isOccupyRun(runId)) break
      if (!order) {
        if (!this.isOccupyRun(runId)) break
        this.updateOccupy({ phase: "retry" }, runId)
        await this.waitAbortable(20000)
        continue
      }
      const startTs = Number(order.start_ts) || nowSec()
      let target = startTs + cycleSec
      if (target <= nowSec()) {
        target = nowSec() + 5
        this.addOccupyLog(`这张单已超过 ${Math.round(cycleSec / 60)} 分钟，5 秒后还车重解`, true, runId)
      }
      const ok = this.patchOccupy(
        (prev) => ({
          ...prev,
          phase: parkMode ? "parking" : "riding",
          phase_text: OCCUPY_PHASE_TEXT[parkMode ? "parking" : "riding"],
          order_no: order.order_no || "",
          order_start_ts: startTs,
          next_at: target,
        }),
        runId
      )
      if (!ok) break

      if (parkMode) await this.doOccupyPark(order, runId)

      while (this.isOccupyRun(runId) && nowSec() < target) {
        const remainMs = (target - nowSec()) * 1000
        await this.waitAbortable(Math.min(3000, Math.max(500, remainMs)))
      }
      if (!this.isOccupyRun(runId)) break

      if (await this.doOccupyReturn(order, runId)) {
        if (!this.isOccupyRun(runId)) break
        const cycle = this.snapshot().occupy.cycle + 1
        this.patchOccupy((prev) => ({ ...prev, cycle, parking: false }), runId)
        this.addOccupyLog(`第 ${cycle} 轮完成：已还车，马上再解锁${parkMode ? "并临时停车" : ""}`, true, runId)
        this.updateOccupy({ next_at: 0, order_no: "" }, runId)
        await this.waitAbortable(1500)
      } else if (this.isOccupyRun(runId)) {
        this.updateOccupy({ phase: "retry" }, runId)
        await this.waitAbortable(15000)
      }
    }
  }

  private async ensureOccupyOrder(code: string, runId: number): Promise<CurrentOrder | null> {
    const cur = await this.api.currentOrder()
    if (!this.isOccupyRun(runId)) return null
    if (cur.ok && cur.data) {
      const order = cur.data
      if (order.user_code && order.user_code !== code) {
        this.addOccupyLog(`发现其它订单（${order.user_code}），先还车`, true, runId)
        await this.api.returnBike(order.order_no, order.user_code, true)
        await this.waitAbortable(3000)
        if (!this.isOccupyRun(runId)) return null
      } else if (order.user_code === code) {
        return order
      }
    }

    this.updateOccupy({ phase: "unlocking" }, runId)
    const r = await this.api.borrow(code)
    if (!this.isOccupyRun(runId)) return null
    if (!r.ok) {
      if (r.code === "ALREADY_RIDING" || r.code === "HAS_ORDER") {
        const again = await this.api.currentOrder()
        if (!this.isOccupyRun(runId)) return null
        if (again.ok && again.data && again.data.user_code === code) {
          this.addOccupyLog(`已在本车订单上，继续（${again.data.order_no}）`, true, runId)
          return again.data
        }
      }
      this.updateOccupy({ last_error: r.msg || "解锁失败" }, runId)
      this.addOccupyLog(`解锁失败：${r.msg || "未知原因"}`, false, runId)
      return null
    }
    const data = asRecord(r.data)
    const orderNo = String(data.order_no || "")
    const startTs = Number(data.start_ts) || nowSec()
    const elapsedMs = Number(data.elapsed_ms) || 0
    const cur2 = await this.api.currentOrder()
    if (!this.isOccupyRun(runId)) return null
    if (cur2.ok && cur2.data) {
      const order: CurrentOrder = { ...cur2.data, start_ts: cur2.data.start_ts || startTs }
      this.addOccupyLog(
        `已解锁，订单 ${order.order_no}${elapsedMs ? `（${(elapsedMs / 1000).toFixed(1)}s）` : ""}`,
        true,
        runId
      )
      return order
    }
    if (orderNo) {
      this.addOccupyLog(`已解锁，订单 ${orderNo}（接口未刷新，按本地时间计时）`, true, runId)
      return { order_no: orderNo, user_code: code, start_ts: startTs, elapsed: 0 }
    }
    this.updateOccupy({ last_error: "解锁成功但没拿到订单号" }, runId)
    this.addOccupyLog("解锁成功但没拿到订单号", false, runId)
    return null
  }

  private async doOccupyPark(order: CurrentOrder, runId: number): Promise<boolean> {
    const orderNo = String(order.order_no || "")
    const code = String(order.user_code || "")
    if (this.parkStatusFor(orderNo).parked) {
      this.updateOccupy({ parking: true, parked_since: nowSec(), last_error: "", phase: "parking" }, runId)
      this.addOccupyLog("已是临时停车状态，继续计时", true, runId)
      return true
    }
    const r = await this.api.parkRide(orderNo, code)
    if (!this.isOccupyRun(runId)) return false
    if (r.ok) {
      this.setPark(orderNo, code, "auto")
      this.updateOccupy({ parking: true, parked_since: nowSec(), last_error: "", phase: "parking" }, runId)
      this.addOccupyLog("已临时停车，订单继续计费", true, runId)
      return true
    }
    const msg = r.msg || ""
    if (msg.includes("已") && msg.includes("停车")) {
      this.setPark(orderNo, code, "auto")
      this.updateOccupy({ parking: true, parked_since: nowSec(), last_error: "", phase: "parking" }, runId)
      this.addOccupyLog("已经是临时停车状态，继续计时", true, runId)
      return true
    }
    this.updateOccupy({ parking: false, last_error: msg || "临时停车失败" }, runId)
    this.addOccupyLog(`临时停车失败：${msg || "未知原因"}（订单继续，到点仍会还车重解）`, false, runId)
    return false
  }

  private async doOccupyReturn(order: CurrentOrder, runId: number): Promise<boolean> {
    let orderNo = String(order.order_no || "")
    const cur = await this.api.currentOrder()
    if (!this.isOccupyRun(runId)) return false
    if (cur.ok && cur.data && cur.data.order_no) orderNo = cur.data.order_no
    if (!orderNo) {
      this.addOccupyLog("没有订单号，跳过还车", false, runId)
      return false
    }
    this.updateOccupy({ phase: "returning" }, runId)
    // 重启后内存里的临时停车标记会丢，但保号模式下还车前必须解除临时停车，否则还车接口可能拒绝
    const mustContinue =
      this.parkStatusFor(orderNo).parked || this.snapshot().occupy.mode === "park"
    if (mustContinue) {
      const cr = await this.api.continueRide(orderNo, String(order.user_code || ""))
      if (!this.isOccupyRun(runId)) return false
      if (cr.ok) {
        this.clearPark()
        this.addOccupyLog("还车前已解除临时停车", true, runId)
      } else {
        this.addOccupyLog(`解除临时停车失败（继续尝试还车）：${cr.msg || ""}`, false, runId)
      }
    }
    const r = await this.api.returnBike(orderNo, String(order.user_code || ""), true)
    if (!this.isOccupyRun(runId)) return false
    if (!r.ok) {
      this.updateOccupy({ last_error: r.msg || "还车失败" }, runId)
      this.addOccupyLog(`还车失败：${r.msg || "未知原因"}`, false, runId)
      return false
    }
    const verified = Boolean(asRecord(r.data).verified)
    this.clearPark(orderNo)
    this.updateOccupy({ last_error: "", parking: false, parked_since: 0 }, runId)
    if (verified) return true
    await this.waitAbortable(600)
    if (!this.isOccupyRun(runId)) return false
    const again = await this.api.currentOrder()
    if (!this.isOccupyRun(runId)) return false
    const still = Boolean(again.ok && again.data && again.data.order_no)
    if (still) {
      this.addOccupyLog("还车接口返回成功，但订单仍在，稍后重试", false, runId)
      return false
    }
    return true
  }

  /** 停止循环。returnBike=true：停止并还掉；false 且是保号模式：解除临时停车恢复骑行 */
  async stopOccupy(returnBike: boolean): Promise<{ ok: boolean; msg: string }> {
    const wasActive = this.snapshot().occupy.active
    const mode = this.snapshot().occupy.mode
    if (!wasActive && !returnBike) {
      return { ok: true, msg: "当前没有占用任务" }
    }
    this.occupyRun += 1
    this.wakeAll()
    this.updateOccupy({
      active: false,
      phase: "stopped",
      phase_text: OCCUPY_PHASE_TEXT.stopped,
      next_at: 0,
      parking: false,
    })
    const task = this.occupyTask
    this.occupyTask = null
    if (task) {
      await Promise.race([task.catch(() => undefined), new Promise<void>((resolve) => setTimeout(resolve, 3500))])
    }
    if (this.disposed) return { ok: true, msg: "已停止" }

    const logText = mode === "park" && !returnBike ? "已解除临时停车" : "已停止占用"
    this.addOccupyLog(logText, true)

    let ok = true
    let msg = "已停止占用"
    const cur = await this.api.currentOrder()
    const order = cur.ok ? cur.data : null
    if (returnBike) {
      if (order) {
        const ono = String(order.order_no)
        const ucode = String(order.user_code || "")
        if (this.parkStatusFor(ono).parked) {
          const cr = await this.api.continueRide(ono, ucode)
          this.addOccupyLog(
            cr.ok ? "还车前解除临时停车" : `解除临时停车失败，继续尝试还车：${cr.msg || ""}`,
            Boolean(cr.ok)
          )
          this.clearPark(ono)
        }
        const r = await this.api.returnBike(ono, ucode, true)
        if (r.ok) {
          this.addOccupyLog("停止时还车成功", true)
          msg = "已停止并还车"
          this.clearPark()
          this.handleOrder(null)
        } else {
          this.addOccupyLog(`停止时还车失败：${r.msg || ""}`, false)
          msg = `已停止循环，但还车失败：${r.msg || "未知原因"}`
          ok = false
        }
      } else {
        msg = "已停止循环（当前没有进行中的订单）"
      }
    } else if (mode === "park") {
      if (order) {
        const r = await this.api.continueRide(order.order_no, String(order.user_code || ""))
        if (r.ok) {
          this.clearPark()
          this.addOccupyLog("已解除临时停车，恢复骑行（计费继续）", true)
          msg = "已解除临时停车，可以继续骑了（计费继续）"
        } else {
          this.addOccupyLog(`解除临时停车失败：${r.msg || ""}`, false)
          msg = `已停止自动循环，但解除临时停车失败：${r.msg || "未知原因"}`
          ok = false
          this.clearPark(order.order_no)
        }
      } else {
        msg = "已解除临时停车（当前没有进行中的订单）"
      }
    }
    this.persistOccupy(this.snapshot().occupy)
    void this.refreshOrder()
    if (this.snapshot().detailCode) void this.fetchDetail(true)
    this.nearbyCache.clear()
    void this.loadNearby(true)
    return { ok, msg }
  }

  // ---------------------------------------------------------------- 记录 / 个人

  async loadHistory(reset: boolean): Promise<void> {
    const prev = this.snapshot().history
    const page = reset ? 1 : prev.page
    this.update({ history: { ...prev, page, loading: true, error: "", ...(reset ? { rows: [], total: 0 } : {}) } })
    const r = await this.api.rideLogs(page, 10)
    if (this.disposed) return
    if (!r.ok || !r.data) {
      if (r.code === "LOGIN_EXPIRED") {
        void this.forceLogout(r.msg)
        return
      }
      this.update({ history: { ...this.snapshot().history, loading: false, error: r.msg || "加载失败" } })
      return
    }
    const cur = this.snapshot().history
    const rows = reset ? r.data.rows : [...cur.rows, ...r.data.rows]
    this.update({
      history: {
        rows,
        total: r.data.total || r.data.rows.length,
        page,
        loading: false,
        error: "",
        loaded: true,
      },
    })
  }

  async loadMoreHistory(): Promise<void> {
    const h = this.snapshot().history
    if (h.loading) return
    if (h.page * 10 >= h.total) return
    this.update({ history: { ...h, page: h.page + 1 } })
    await this.loadHistory(false)
  }

  async loadTodayStats(force = false): Promise<void> {
    const key = todayKey()
    const cur = this.snapshot().today
    if (!force && cur && cur.key === key && Date.now() - cur.at < 60000) return
    const r = await this.api.rideLogs(1, 50)
    if (this.disposed) return
    if (!r.ok || !r.data) {
      this.update({ today: null })
      return
    }
    let times = 0
    let km = 0
    for (const row of r.data.rows) {
      const day = String(row.start_time || "").slice(0, 10).replace(/\//g, "-")
      if (day === key) {
        times += 1
        km += Number(row.mileage) || 0
      }
    }
    this.update({ today: { key, times, km, at: Date.now() } })
  }

  async loadCards(): Promise<void> {
    const r = await this.api.rideCards()
    if (this.disposed) return
    if (r.ok && r.data) {
      this.update({ cards: r.data })
    } else if (r.code === "LOGIN_EXPIRED") {
      void this.forceLogout(r.msg)
    }
  }

  async refreshUser(): Promise<void> {
    const r = await this.api.userInfo()
    if (this.disposed) return
    if (!r.ok) {
      if (r.code === "LOGIN_EXPIRED") void this.forceLogout(r.msg)
      else toast.error(r.msg || "刷新失败")
      return
    }
    this.update({ user: r.data })
    toast.success("已刷新")
    await Promise.all([this.loadTodayStats(true), this.loadCards()])
  }

  async revealToken(): Promise<string> {
    return this.snapshot().token
  }

  maskedToken(): string {
    return maskToken(this.snapshot().token)
  }

  async copyToken(): Promise<boolean> {
    const token = this.snapshot().token
    if (!token) return false
    try {
      if (navigator.clipboard && window.isSecureContext) {
        await navigator.clipboard.writeText(token)
        return true
      }
    } catch {
      /* fall through to legacy copy */
    }
    try {
      const ta = document.createElement("textarea")
      ta.value = token
      ta.setAttribute("readonly", "")
      ta.style.cssText = "position:fixed;top:-1000px;opacity:0"
      document.body.appendChild(ta)
      ta.select()
      const ok = document.execCommand("copy")
      ta.remove()
      return ok
    } catch {
      return false
    }
  }

  // ---------------------------------------------------------------- 记录详情 / 轨迹

  async loadRideDetail(orderNo: string): Promise<void> {
    if (!orderNo) return
    this.update({
      detailRecord: { orderNo, loading: true, error: "", data: null },
      track: { orderNo, loading: true, data: null, error: "" },
    })
    const r = await this.api.rideDetail(orderNo)
    if (this.disposed) return
    if (this.snapshot().detailRecord.orderNo !== orderNo) return
    if (!r.ok || !r.data) {
      this.update({ detailRecord: { orderNo, loading: false, error: r.msg || "读取失败", data: null } })
      this.update({ track: { orderNo, loading: false, data: null, error: "—" } })
      return
    }
    this.update({ detailRecord: { orderNo, loading: false, error: "", data: r.data } })
    // 轨迹后到：失败也不影响详情展示
    const t = await this.api.rideTrack(orderNo)
    if (this.disposed) return
    if (this.snapshot().detailRecord.orderNo !== orderNo) return
    if (t.ok && t.data) {
      this.update({ track: { orderNo, loading: false, data: t.data, error: "" } })
    } else {
      this.update({ track: { orderNo, loading: false, data: null, error: t.msg || "没有轨迹" } })
    }
  }

  closeRideDetail(): void {
    this.update({
      detailRecord: { orderNo: "", loading: false, error: "", data: null },
      track: { orderNo: "", loading: false, data: null, error: "" },
    })
  }

  /** 「骑这辆」：选中车辆详情（由页面负责跳到用车页） */
  rideAgain(rawCode: string): void {
    const code = String(rawCode || "").replace(/[^0-9a-zA-Z]/g, "")
    if (!code) {
      toast.error("这条记录里没有车辆编号")
      return
    }
    const s = this.snapshot()
    if (s.order && String(s.order.user_code) !== code) {
      toast.warning(`你正在骑 ${s.order.user_code}，还车后才能解锁这辆`)
    } else {
      toast.success(`已选中 ${code}，确认后点「解锁这辆」`)
    }
    this.openDetail(code)
  }
}
