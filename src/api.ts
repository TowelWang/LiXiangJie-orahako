import type { HttpResponse, PluginHttpService } from "@orahako/sdk"
import type {
  CurrentOrder,
  GeoArea,
  JsonObject,
  NearbyData,
  NearbyMachine,
  ParkStatus,
  Point,
  RideCard,
  RideCardsData,
  RideDetail,
  RideLogRow,
  RideLogsData,
  RideTrack,
  XlbConfig,
  XlbResult,
  XlbStep,
} from "./types"
import {
  AD_ACCOUNT_ID,
  BASE_URL,
  DEFAULT_CONFIG,
  describeFee,
  haversine,
  moneyYuan,
  normalizeMileage,
  normalizeToken,
  nowSec,
  parseDt,
  pickPoint,
  sleep,
  tokenAccountId,
} from "./utils"

type QueryParams = Record<string, string | number | boolean | null | undefined>

function ok<T>(data: T | null = null, raw: JsonObject = {}): XlbResult<T> {
  return { ok: true, data, msg: "", code: "", raw }
}

function err<T = unknown>(msg: string, code = "", raw: JsonObject = {}): XlbResult<T> {
  return { ok: false, data: null, msg, code, raw }
}

function asObject(v: unknown): JsonObject {
  return v && typeof v === "object" && !Array.isArray(v) ? (v as JsonObject) : {}
}

function asArray(v: unknown): unknown[] {
  return Array.isArray(v) ? v : []
}

/**
 * 把服务端 {"ret":1,...} 归一成统一结构，并识别登录失效。
 * 归一为 { ok, code, msg, data } 结构。
 */
export function normalizePayload(payload: unknown): XlbResult<unknown> {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    return err("返回格式异常", "BAD_JSON")
  }
  const p = payload as JsonObject
  const code = String(p.code ?? "")
  const ret = p.ret
  const msg = String(p.msg ?? "").trim()
  if (code === "-1002" || msg.includes("请先登录") || msg.includes("登录失效")) {
    return err("登录已失效，请重新获取 Token", "LOGIN_EXPIRED", p)
  }
  if (ret === 1 || ret === "1") {
    return ok(p.data ?? null, p)
  }
  return err(msg || "操作失败", code || "BIZ", p)
}

function classifyTransportError(error: unknown): { msg: string; code: string } {
  const e = error as { name?: string; message?: string } | null
  const name = String(e?.name ?? "")
  const message = String(e?.message ?? "")
  if (name === "AbortError" || /abort/i.test(name)) {
    return { msg: "请求超时，网络较慢请重试", code: "TIMEOUT" }
  }
  if (name === "TimeoutError" || /timeout|timed out/i.test(message) || /timeout/i.test(name)) {
    return { msg: "请求超时，网络较慢请重试", code: "TIMEOUT" }
  }
  if (name === "ProxyTransportError" || /proxy/i.test(message)) {
    return { msg: "网络代理异常，请稍后重试", code: "NETWORK" }
  }
  return { msg: "网络连接失败，请检查网络", code: "NETWORK" }
}

/**
 * 后端 getNearMachine.do 的 radius 只是粗略闸门：≥ 约 2000 就忽略中心返回整个运营区车辆池。
 * 这里一次请求把全量车辆位置取回来缓存，拖动地图/换半径时本地按距离筛选，不再反复扫接口。
 */
const NEARBY_POOL_RADIUS = 20000
const NEARBY_POOL_TTL_MS = 60_000

interface PoolMachine {
  user_code: string
  machine_no: string
  soc: number | null
  mileage: number
  lat: number | null
  lng: number | null
  pos_time: string
  pos_ts: number | null
}

export class XlbApi {
  public token: string
  public config: XlbConfig
  private readonly http: Pick<PluginHttpService, "send">
  private parkPointsCache: { at: number; key: string; pts: JsonObject[] } | null = null
  private nearbyPoolCache: { at: number; token: string; machines: PoolMachine[] } | null = null

  constructor(
    http: Pick<PluginHttpService, "send">,
    token: string,
    config: XlbConfig = { ...DEFAULT_CONFIG }
  ) {
    this.http = http
    this.token = normalizeToken(token)
    this.config = { ...config }
  }

  /** accountId 优先从 token 里取（TOKEN:{accountId}:{userId}:{uuid}） */
  get accountId(): string {
    return tokenAccountId(this.token) || "11389"
  }

  private async get(path: string, params: QueryParams = {}, retry = 1): Promise<XlbResult<any>> {
    const query = new URLSearchParams()
    for (const [k, v] of Object.entries(params)) {
      if (v !== undefined && v !== null) query.set(k, String(v))
    }
    query.set("token", this.token)
    const url = `${BASE_URL}${path}?${query.toString()}`

    let last: XlbResult<any> = err("请求失败", "NETWORK")
    for (let attempt = 0; attempt <= retry; attempt += 1) {
      let resp: HttpResponse
      try {
        resp = await this.http.send({
          method: "GET",
          url,
          headers: {
            Accept: "application/json, text/plain, */*",
            "Accept-Language": "zh-CN,zh;q=0.9",
          },
          redirect: "follow",
          timeoutMs: 12000,
        })
      } catch (error) {
        const c = classifyTransportError(error)
        last = err(c.msg, c.code)
        if (attempt < retry) await sleep(400)
        continue
      }

      if (resp.status >= 500) {
        last = err(`服务端开小差了（HTTP ${resp.status}）`, "SERVER")
      } else {
        let payload: unknown
        try {
          payload = JSON.parse(await resp.text())
        } catch {
          return err("返回内容不是 JSON，接口可能已变更", "BAD_JSON")
        }
        return normalizePayload(payload)
      }
      if (attempt < retry) await sleep(400)
    }
    return last
  }

  // ---------------- 用户 ----------------

  async userInfo(): Promise<XlbResult<JsonObject>> {
    const r = await this.get("/user/getByUserId.do", { adAccountId: AD_ACCOUNT_ID })
    if (r.ok) {
      const d: JsonObject = { ...asObject(r.data) }
      d.phone = d.phone || ""
      r.data = d
    }
    return r as XlbResult<JsonObject>
  }

  async unread(): Promise<XlbResult<{ count: number; allCount: number; unread: unknown }>> {
    const r = await this.get("/userMsg/getNotRead.do")
    if (r.ok) {
      const raw = asObject(r.raw)
      r.data = {
        count: raw.count ?? 0,
        allCount: raw.allCount ?? 0,
        unread: raw.data ?? 0,
      }
    }
    return r as XlbResult<{ count: number; allCount: number; unread: unknown }>
  }

  async tokenAlive(): Promise<boolean> {
    if (!this.token) return false
    const r = await this.get("/machine/getBorrowing.do", { online: 1 })
    return r.ok || r.code !== "LOGIN_EXPIRED"
  }

  // ---------------- 车辆 ----------------

  /** 账号/登录态切换时清空车辆池缓存 */
  clearNearbyPool(): void {
    this.nearbyPoolCache = null
  }

  /**
   * 附近车辆。radius 单位米，按自己算的直线距离筛，不用上游 radius 参数。
   * 整个车辆池只取一次并缓存（默认 60 秒），换中心/半径都在本地筛选；
   * 所设半径内一辆都没有才自动扩大到 10km（同样本地计算，不再发第二次请求）。
   * force=true 时忽略缓存重新拉全量。
   */
  async nearby(
    lat?: number,
    lng?: number,
    radius?: number,
    limit?: number,
    autoExpand = true,
    force = false
  ): Promise<XlbResult<NearbyData>> {
    const useLat = lat ?? this.config.lat
    const useLng = lng ?? this.config.lng
    const useRadius = radius ?? this.config.radius ?? 3000
    const useLimit = limit ?? this.config.limit ?? 40
    const freshHours = 24

    const pool = await this.fetchNearbyPool(useLat, useLng, force)
    if (!pool.ok || !pool.data) {
      return err(pool.msg || "附近车辆查询失败", pool.code || "BIZ")
    }

    const now = nowSec()
    const all = pool.data.map((m) => this.toNearbyMachine(m, useLat, useLng, freshHours, now))
    all.sort((a, b) => {
      const na = a.distance === null ? 1 : 0
      const nb = b.distance === null ? 1 : 0
      return na - nb || (a.distance ?? 0) - (b.distance ?? 0)
    })
    const rideable = all.filter((m) => m.can_ride)
    const inside = rideable.filter((m) => m.distance !== null && m.distance <= useRadius)
    const base: NearbyData = {
      center: { lat: useLat, lng: useLng },
      radius: useRadius,
      total: all.length,
      rideable: rideable.length,
      hidden: all.length - rideable.length,
      in_radius: inside.length,
      machines: inside.slice(0, useLimit),
    }
    if (inside.length > 0) return ok(base)

    if (autoExpand && useRadius < 10000 && rideable.length > 0) {
      return ok({
        ...base,
        expanded_from: useRadius,
        expanded_to: 10000,
        radius: 10000,
        in_radius: rideable.length,
        machines: rideable.slice(0, useLimit),
      })
    }
    return ok(base)
  }

  private async fetchNearbyPool(
    lat: number,
    lng: number,
    force: boolean
  ): Promise<XlbResult<PoolMachine[]>> {
    const cached = this.nearbyPoolCache
    if (
      !force &&
      cached &&
      cached.token === this.token &&
      Date.now() - cached.at <= NEARBY_POOL_TTL_MS
    ) {
      return ok(cached.machines)
    }

    const r = await this.get("/machineStatus/getNearMachine.do", {
      accountId: this.accountId,
      adAccountId: AD_ACCOUNT_ID,
      mapType: 2,
      lo: lng,
      la: lat,
      radius: NEARBY_POOL_RADIUS,
      pageSize: 100,
    })
    if (!r.ok) return err(r.msg || "附近车辆查询失败", r.code || "BIZ")

    const machines: PoolMachine[] = []
    const seen = new Set<string>()
    for (const item of asArray(r.data)) {
      if (!item || typeof item !== "object") continue
      const m = item as JsonObject
      const uc = String(m.userCode ?? "")
      if (!uc || seen.has(uc)) continue
      seen.add(uc)

      let socRaw: unknown = m.socPercent
      if (socRaw === null || socRaw === undefined || Math.trunc(Number(socRaw)) < 0) {
        socRaw = m.soc
      }
      const soc =
        typeof socRaw === "number" && !Number.isNaN(socRaw) && socRaw >= 0 ? Math.trunc(socRaw) : null
      const posTime = String(m.posDt || m.batDt || "")
      machines.push({
        user_code: uc,
        machine_no: String(m.machineNO ?? ""),
        soc,
        mileage: m.surplusMileage || 0,
        lat: typeof m.lat === "number" ? m.lat : null,
        lng: typeof m.lon === "number" ? m.lon : null,
        pos_time: posTime,
        pos_ts: posTime ? parseDt(posTime) : null,
      })
    }
    this.nearbyPoolCache = { at: Date.now(), token: this.token, machines }
    return ok(machines)
  }

  private toNearbyMachine(
    p: PoolMachine,
    lat: number,
    lng: number,
    freshHours: number,
    now: number
  ): NearbyMachine {
    let distance: number | null = null
    if (p.lat !== null && p.lng !== null) {
      distance = haversine(lat, lng, p.lat, p.lng)
    }
    const posAge = p.pos_ts !== null ? now - p.pos_ts : null

    let canRide = true
    let block = ""
    if (!p.soc) {
      canRide = false
      block = "没电了"
    } else if (posAge === null || posAge > freshHours * 3600) {
      canRide = false
      block = "很久没上报，大概率已停用"
    }

    return {
      user_code: p.user_code,
      machine_no: p.machine_no,
      soc: p.soc,
      mileage: p.mileage,
      lat: p.lat,
      lng: p.lng,
      distance: distance !== null ? Math.round(distance * 10) / 10 : null,
      pos_time: p.pos_time,
      pos_age: posAge,
      stale: posAge !== null && posAge > 6 * 3600,
      can_ride: canRide,
      block,
    }
  }

  async machineStatus(userCode: string): Promise<XlbResult<JsonObject>> {
    const r = await this.get("/machineStatus/getByMachineNO.do", { userCode })
    if (r.ok && r.data && typeof r.data === "object" && !Array.isArray(r.data)) {
      const raw = asObject(r.raw)
      const d: JsonObject = {
        ...(r.data as JsonObject),
        times: raw.times !== undefined ? raw.times : -1,
        insurance: raw.haveEnoughInsuranceCount,
      }
      r.data = d
    }
    return r as XlbResult<JsonObject>
  }

  async machineFee(userCode: string): Promise<XlbResult<JsonObject>> {
    return (await this.get("/accountFee/getByMachineNO.do", { machineNO: userCode })) as XlbResult<JsonObject>
  }

  /** 响铃找车（paramName=9 蜂鸣指令） */
  async ring(userCode: string, machineNo = ""): Promise<XlbResult<unknown>> {
    return this.get("/terControl/sendControl.do", {
      userCode,
      machineNO: machineNo || "",
      controlType: "control",
      paramName: 9,
      lon: this.config.lng,
      lat: this.config.lat,
      mapType: 2,
    })
  }

  async isSupport(userCode: string): Promise<XlbResult<unknown>> {
    return this.get("/machine/isSupport.do", { userCode })
  }

  async addNum(userCode: string): Promise<XlbResult<unknown>> {
    return this.get("/machine/addNum.do", { userCode })
  }

  /** 把用户输入的编号解析成接口可用的 userCode */
  async resolveCode(rawCode: string): Promise<XlbResult<{ user_code: string; machine_no: string; resolved_by: string }>> {
    const code = String(rawCode ?? "").replace(/[^0-9a-zA-Z]/g, "")
    if (!code) return err("请输入车辆编号", "BAD_INPUT")
    if (code.length < 6) return err("车辆编号位数不对，请再核对一下", "BAD_INPUT")
    if (code.length === 8) {
      return ok({ user_code: code, machine_no: code, resolved_by: "direct" })
    }
    const sup = await this.isSupport(code)
    if (sup.ok) return ok({ user_code: code, machine_no: code, resolved_by: "support" })
    if (!sup.msg.includes("不存在")) return sup as XlbResult<any>

    const near = await this.nearby(undefined, undefined, 15000, 100000)
    if (near.ok && near.data) {
      for (const m of near.data.machines) {
        if (m.machine_no === code) {
          return ok({ user_code: m.user_code, machine_no: m.machine_no, resolved_by: "nearby" })
        }
      }
    }
    return ok({ user_code: code, machine_no: code, resolved_by: "as_is" })
  }

  /**
   * 完整解锁流程：录入 -> 支持校验 -> 状态体检 -> 下单解锁。
   * addNum / isSupport 有先后依赖（必须串），其余请求并发出去。
   */
  async borrow(userCode: string): Promise<XlbResult<JsonObject>> {
    const started = Date.now()
    const steps: XlbStep[] = []
    const lat = this.config.lat
    const lng = this.config.lng

    const addP = this.addNum(userCode)
    const supP = addP.then(() => this.isSupport(userCode))
    const stP = this.machineStatus(userCode)
    const curP = this.currentOrder()
    const lastP = this.get("/machine/lastUse.do", { mapType: 2, userCode, lo: lng, la: lat })
    const popP = this.get("/machine/validPopUp.do", { mapType: 2, lon: lng, lat, userCode })

    try {
      await addP
    } catch {
      /* addNum 失败不影响主流程 */
    }
    steps.push({ step: "录入编号", ok: true })

    const sup = await supP
    steps.push({ step: "设备校验", ok: sup.ok, msg: sup.msg })
    if (!sup.ok) {
      return { ok: false, msg: sup.msg, code: sup.code, data: null, raw: sup.raw, steps }
    }

    const st = await stP
    steps.push({ step: "读取状态", ok: st.ok, msg: st.msg })
    if (!st.ok) {
      return { ok: false, msg: st.msg, code: st.code, data: null, raw: st.raw, steps }
    }
    const info = asObject(st.data)

    const cur = await curP
    const mine = cur.ok ? asObject(cur.data) : null
    if (mine && mine.order_no) {
      const myCode = String(mine.user_code ?? "")
      const myOrder = String(mine.order_no ?? "")
      if (myCode && myCode === String(userCode)) {
        steps.push({ step: "已有订单", ok: false, msg: `这辆就是你在骑（订单 ${myOrder}）` })
        return {
          ok: false,
          code: "ALREADY_RIDING",
          msg: `你正在骑这辆车（订单 ${myOrder}），不用再解锁`,
          data: { order_no: myOrder, user_code: myCode },
          raw: st.raw,
          steps,
        }
      }
      steps.push({ step: "已有订单", ok: false, msg: `你手上有 ${myCode || "另一辆车"} 的订单还没还` })
      return {
        ok: false,
        code: "HAS_ORDER",
        msg: `你手上有 ${myCode || "另一辆"} 的订单还没还，先还车再解这辆`,
        data: { order_no: myOrder, user_code: myCode },
        raw: st.raw,
        steps,
      }
    }

    if (info.isBorrow) {
      steps.push({ step: "接口标记", ok: true, warn: true, msg: "接口显示这辆车正在被借用，仍按真实返回试一次" })
    }
    if (info.forbidden) {
      steps.push({ step: "接口标记", ok: true, warn: true, msg: "接口显示这辆车被禁用，仍按真实返回试一次" })
    }

    const warnings: string[] = []
    const soc = info.socPercent
    if (typeof soc === "number" && soc >= 0 && soc < 10) {
      warnings.push(`电量只有 ${Math.trunc(soc)}%，可能骑不远`)
    }
    if (info.inGeo === false) warnings.push("这台车不在运营区，还车可能产生调度费")

    const last = await lastP
    const posLog = last.ok ? String(last.data ?? "") : ""

    const vp = await popP
    const vd = vp.ok ? asObject(vp.data) : null
    if (vd) {
      for (const [flag, txt] of [
        [vd.outOfRangePopUp, "你当前不在运营区内，解锁后还车可能收调度费"],
        [vd.tooFarPopUp, "你离这辆车有点远，确认就在旁边再解锁"],
      ] as const) {
        if (flag) warnings.push(txt)
      }
    }
    for (const w of warnings) steps.push({ step: "提示", ok: true, warn: true, msg: w })

    const params: QueryParams = { userCode, orderSource: 3, lon: lng, lat }
    if (posLog) params.borrowPosLogId = posLog
    const r = await this.get("/machine/borrowBike.do", params)
    steps.push({ step: "解锁", ok: r.ok, msg: r.msg })
    if (!r.ok) {
      return { ok: false, msg: r.msg, code: r.code, data: null, raw: r.raw, steps }
    }

    let orderNo = ""
    if (r.data && typeof r.data === "object") {
      const rd = r.data as JsonObject
      orderNo = String(rd.orderNo ?? rd.orderNO ?? "")
    }
    if (!orderNo) {
      for (let i = 0; i < 2; i += 1) {
        const again = await this.currentOrder()
        const d = again.ok ? asObject(again.data) : null
        if (d && d.order_no) {
          orderNo = String(d.order_no)
          break
        }
        await sleep(400)
      }
    }
    const elapsedMs = Date.now() - started
    return {
      ok: true,
      msg: "解锁成功",
      code: "",
      data: {
        order_no: orderNo,
        user_code: userCode,
        start_ts: nowSec(),
        elapsed_ms: elapsedMs,
      },
      raw: r.raw,
      steps,
      warnings,
    }
  }

  // ---------------- 临时停车 / 继续骑行 ----------------

  async parkRide(orderNo = "", userCode = ""): Promise<XlbResult<unknown>> {
    const lat = this.config.lat
    const lng = this.config.lng
    const full: QueryParams = {
      orderNo: orderNo || "",
      userCode: userCode || "",
      orderSource: 3,
      mapType: 2,
      lo: lng,
      la: lat,
    }
    let r = await this.get("/park/parkRide.do", full)
    if (!r.ok && r.code !== "-3007" && !r.msg.includes("不存在骑行")) {
      r = await this.get("/park/parkRide.do", { orderNo: orderNo || "", mapType: 2, lo: lng, la: lat })
    }
    return r
  }

  async continueRide(orderNo = "", userCode = ""): Promise<XlbResult<unknown>> {
    const lat = this.config.lat
    const lng = this.config.lng
    const full: QueryParams = {
      orderNo: orderNo || "",
      userCode: userCode || "",
      orderSource: 3,
      mapType: 2,
      lo: lng,
      la: lat,
    }
    let r = await this.get("/park/continueRide.do", full)
    if (!r.ok && r.code !== "-3007" && !r.msg.includes("不存在骑行")) {
      r = await this.get("/park/continueRide.do", { orderNo: orderNo || "", mapType: 2, lo: lng, la: lat })
    }
    return r
  }

  private async orderStillOpen(orderNo: string): Promise<boolean | null> {
    const cur = await this.currentOrder()
    if (!cur.ok) return null
    const d = asObject(cur.data)
    if (!d.order_no) return false
    return String(d.order_no) === String(orderNo)
  }

  /** 还车。direct=true 直接调 returnBike（默认）；false 走完整校验流程 */
  async returnBike(orderNo: string, userCode = "", direct = true): Promise<XlbResult<JsonObject>> {
    const lat = this.config.lat
    const lng = this.config.lng
    if (direct) {
      const steps: XlbStep[] = []
      const t0 = Date.now()
      const call = () =>
        this.get("/machine/returnBike.do", {
          dispatchType: 1,
          orderSource: 3,
          orderNo,
          la: lat,
          lo: lng,
        })
      let r = await call()
      steps.push({ step: "直接还车", ok: r.ok, msg: r.msg })
      if (!r.ok) {
        return { ok: false, msg: r.msg, code: r.code, data: null, raw: r.raw, steps }
      }
      let still = await this.orderStillOpen(orderNo)
      if (still === true) {
        await sleep(450)
        still = await this.orderStillOpen(orderNo)
      }
      if (still === true) {
        const r2 = await call()
        steps.push({ step: "补一次还车", ok: r2.ok, msg: r2.msg })
        if (r2.ok) r = r2
        await sleep(250)
        still = await this.orderStillOpen(orderNo)
      }
      const cost = Math.round((Date.now() - t0) / 10) / 100
      if (still === false) {
        steps.push({ step: "核对订单", ok: true, msg: "订单已结束" })
        return {
          ok: true,
          msg: "还车成功",
          code: "",
          data: { order_no: orderNo, mode: "direct", verified: true, cost },
          raw: r.raw,
          steps,
        }
      }
      if (still === null) {
        return {
          ok: true,
          msg: "还车成功（订单状态未能确认）",
          code: "",
          data: { order_no: orderNo, mode: "direct", verified: false, cost },
          raw: r.raw,
          steps,
        }
      }
      steps.push({ step: "核对订单", ok: false, msg: "订单还在，未还成功" })
      return {
        ok: false,
        code: "STILL_RIDING",
        msg: `还车没成功，订单还在：${r.msg || "接口没有确认结束"}。挪到停车点后再点一次还车`,
        data: { order_no: orderNo, mode: "direct", verified: false, cost },
        raw: r.raw,
        steps,
      }
    }

    const steps: XlbStep[] = []
    let code = userCode
    if (!code) {
      const cur = await this.currentOrder()
      if (cur.ok) code = String(asObject(cur.data).userCode ?? "")
    }
    const rc = await this.get("/dispatch/returnCheck.do", { userCode: code })
    steps.push({ step: "还车检查", ok: rc.ok, msg: rc.msg })
    if (!rc.ok) return { ok: false, msg: rc.msg, code: rc.code, data: null, raw: rc.raw, steps }

    const dc = await this.get("/dispatch/check.do", {
      mapType: 2,
      combineDispatch: 1,
      orderNo,
      lo: lng,
      la: lat,
      phoneTimeStamp: Date.now(),
      accuracy: 100,
    })
    steps.push({ step: "调度检查", ok: dc.ok, msg: dc.msg })
    if (!dc.ok) return { ok: false, msg: dc.msg, code: dc.code, data: null, raw: dc.raw, steps }

    const r = await this.get("/machine/returnBike.do", {
      dispatchType: 1,
      orderSource: 3,
      orderNo,
      la: lat,
      lo: lng,
    })
    steps.push({ step: "还车", ok: r.ok, msg: r.msg })
    if (!r.ok) return { ok: false, msg: r.msg, code: r.code, data: null, raw: r.raw, steps }

    const cur = await this.currentOrder()
    const still = Boolean(cur.ok && asObject(cur.data).orderNo)
    steps.push({ step: "复核", ok: !still, msg: still ? "仍在骑行中" : "" })
    return {
      ok: !still,
      msg: still ? "还车请求已提交，但订单仍未结束，请再试一次" : "还车成功",
      code: still ? "STILL_RIDING" : "",
      data: { order_no: orderNo },
      raw: r.raw,
      steps,
    }
  }

  // ---------------- 订单 / 记录 ----------------

  async currentOrder(): Promise<XlbResult<CurrentOrder | null>> {
    const r = await this.get("/machine/getBorrowing.do", { online: 1 })
    if (!r.ok) return r as XlbResult<CurrentOrder | null>
    const d = asObject(r.data)
    if (!d.orderNo && !d.orderNO) return ok(null, r.raw)
    const start = d.startTime
    const startTs = typeof start === "string" ? parseDt(start) : null
    const orderNo = String(d.orderNo ?? d.orderNO ?? "")
    return ok(
      {
        order_no: orderNo,
        user_code: String(d.userCode ?? ""),
        start_time: typeof start === "string" ? start : null,
        start_ts: startTs,
        elapsed: startTs !== null ? nowSec() - startTs : 0,
      },
      r.raw
    )
  }

  async rideLogs(page = 1, size = 10): Promise<XlbResult<RideLogsData>> {
    const r = await this.get("/rideLog/queryPage.do", { rowCount: size, pageNO: page })
    if (!r.ok) return r as XlbResult<RideLogsData>
    const raw = asObject(r.raw)
    const rows: RideLogRow[] = []
    for (const item of asArray(r.data)) {
      if (!item || typeof item !== "object") continue
      const it = item as JsonObject
      const st = it.startTime
      const et = it.endTime
      const stTs = parseDt(st)
      const etTs = parseDt(et)
      const dur = stTs !== null && etTs !== null ? Math.trunc(etTs - stTs) : 0
      rows.push({
        order_no: String(it.orderNO ?? ""),
        user_code: String(it.userCode ?? ""),
        machine_no: String(it.machineNO ?? ""),
        machine_id: it.machineId || "",
        start_time: typeof st === "string" ? st : "",
        end_time: typeof et === "string" ? et : "",
        duration: dur,
        mileage: normalizeMileage(it.mileage, dur),
        mileage_raw: it.mileage || 0,
        money: moneyYuan(it.money),
        money_raw: it.money || 0,
        pay_status: it.payStatus,
        remark: it.remark || "",
      })
    }
    return ok({ total: raw.total ?? rows.length, page, size, rows }, raw)
  }

  /** 附近停车点（带坐标） */
  async parkPoints(lat: number, lng: number, radius = 5000): Promise<JsonObject[]> {
    const now = nowSec()
    const key = `${lat.toFixed(4)},${lng.toFixed(4)},${radius}`
    if (this.parkPointsCache && this.parkPointsCache.key === key && now - this.parkPointsCache.at < 600) {
      return this.parkPointsCache.pts
    }
    const r = await this.get("/parkPoint/getNear.do", {
      mapType: 2,
      lo: lng,
      la: lat,
      radius,
      pageSize: 200,
      accountId: AD_ACCOUNT_ID,
    })
    const pts = r.ok && Array.isArray(r.data) ? (r.data as JsonObject[]) : []
    this.parkPointsCache = { at: now, key, pts }
    return pts
  }

  /** 按站点名反查坐标（有些订单不直接给起点坐标） */
  async stationPoint(name: string, nearLat: number, nearLng: number): Promise<Point | null> {
    const target = (name || "").trim()
    if (!target) return null
    const pts = await this.parkPoints(nearLat, nearLng)
    const exact = pts.filter((p) => String(p.name ?? "").trim() === target)
    const pool = exact.length ? exact : pts.filter((p) => String(p.name ?? "").includes(target))
    let best: { dist: number; pt: Point } | null = null
    for (const p of pool) {
      const la = p.la
      const lo = p.lo
      if (
        typeof la === "number" &&
        typeof lo === "number" &&
        Math.abs(la) > 0 &&
        Math.abs(la) < 90 &&
        Math.abs(lo) > 0 &&
        Math.abs(lo) < 180
      ) {
        const dist = haversine(nearLat, nearLng, la, lo)
        if (!best || dist < best.dist) best = { dist, pt: { lat: la, lng: lo } }
      }
    }
    return best ? best.pt : null
  }

  async rideDetail(orderNo: string): Promise<XlbResult<RideDetail>> {
    const r = await this.get("/rideLogDetails/queryByOrderNO.do", { orderNO: orderNo })
    if (!r.ok) return r as XlbResult<RideDetail>
    const d = r.data
    if (!d || typeof d !== "object" || Array.isArray(d)) {
      return err("没有这单的详情", "NOT_FOUND", r.raw)
    }
    const obj = d as JsonObject
    const cents = (k: string) => Math.trunc(Number(obj[k] || 0)) / 100
    const stTs = parseDt(obj.orderStartTime)
    const etTs = parseDt(obj.orderEndTime)
    const duration = stTs !== null && etTs !== null ? Math.trunc(etTs - stTs) : 0
    let startPt = pickPoint(obj, ["borrow", "start", "open", "begin", ""])
    let endPt = pickPoint(obj, ["return", "end", "close", "stop", "finish"])
    let startSrc = startPt ? "api" : ""
    let endSrc = endPt ? "api" : ""
    const near = endPt ?? { lat: this.config.lat, lng: this.config.lng }
    if (!startPt) {
      startPt = await this.stationPoint(String(obj.borrowStationName ?? ""), near.lat, near.lng)
      if (startPt) startSrc = "station"
    }
    if (!endPt) {
      const near2 = startPt ?? near
      endPt = await this.stationPoint(String(obj.returnStationName ?? ""), near2.lat, near2.lng)
      if (endPt) endSrc = "station"
    }
    return ok(
      {
        order_no: String(obj.orderId ?? orderNo),
        start_time: String(obj.orderStartTime ?? ""),
        end_time: String(obj.orderEndTime ?? ""),
        mileage: normalizeMileage(obj.mileage, duration),
        mileage_raw: obj.mileage || 0,
        duration,
        borrow_station: String(obj.borrowStationName ?? ""),
        return_station: String(obj.returnStationName ?? ""),
        borrow_address: String(obj.borrowAddress ?? ""),
        return_address: String(obj.returnAddress ?? ""),
        rule_name: String(obj.billingRuleName ?? ""),
        billing_detail: String(obj.billingDetails ?? ""),
        ride_card: String(obj.rideCardName ?? ""),
        machine_id: obj.machineId || "",
        machine_no: String(obj.machineNO ?? ""),
        card_cut: cents("cardDeductionMoney"),
        gift_cut: cents("giftCardDeductionMoney"),
        fine: cents("fineMoney"),
        parking_fee: cents("parkingFees"),
        cycling_money: cents("cyclingMoney"),
        pay_money: cents("actualPayMoney"),
        pay_status: obj.payStatus,
        pay_time: String(obj.payTime ?? ""),
        return_way: obj.returnWay,
        user_code: String(obj.userCode ?? ""),
        start_point: startPt,
        end_point: endPt,
        start_point_source: startSrc,
        end_point_source: endSrc,
        fields: obj,
      },
      r.raw
    )
  }

  /** 这一单的 GPS 轨迹（参数全是车辆维度） */
  async rideTrack(orderNo: string): Promise<XlbResult<RideTrack>> {
    const det = await this.rideDetail(orderNo)
    if (!det.ok) return { ok: false, data: null, msg: det.msg, code: det.code, raw: det.raw }
    const info = det.data
    if (!info || !info.machine_id || !info.start_time || !info.end_time) {
      return err("这单缺车辆编号或时间，取不到轨迹", "NO_TRACK")
    }
    const r = await this.get("/history/query.do", {
      mapType: 2,
      machineId: info.machine_id,
      startTime: info.start_time,
      endTime: info.end_time,
    })
    if (!r.ok) return r as XlbResult<RideTrack>

    const pts: [number, number][] = []
    let last: string | null = null
    let allGcj = true
    const rows = asArray(r.data)
    for (const item of rows) {
      if (!item || typeof item !== "object") continue
      const p = item as JsonObject
      let la: unknown
      let lo: unknown
      if (p.latC && p.lonC) {
        la = p.latC
        lo = p.lonC
      } else {
        la = p.lat
        lo = p.lon
        allGcj = false
      }
      const nla = Number(la)
      const nlo = Number(lo)
      if (!Number.isFinite(nla) || !Number.isFinite(nlo)) continue
      if (!(Math.abs(nla) > 0 && Math.abs(nla) < 90 && Math.abs(nlo) > 0 && Math.abs(nlo) < 180)) continue
      const rla = Math.round(nla * 1e6) / 1e6
      const rlo = Math.round(nlo * 1e6) / 1e6
      const key = `${rla},${rlo}`
      if (key === last) continue
      last = key
      pts.push([rla, rlo])
      if (pts.length >= 2000) break
    }
    const first = rows[0] as JsonObject | undefined
    const lastRow = rows[rows.length - 1] as JsonObject | undefined
    return ok(
      {
        order_no: String(info.order_no || orderNo),
        gcj: allGcj,
        count: pts.length,
        points: pts,
        first_t: first && pts.length ? String(first.dt ?? "") : "",
        last_t: lastRow && pts.length ? String(lastRow.dt ?? "") : "",
        machine_no: info.machine_no || "",
      },
      r.raw
    )
  }

  /** 我的骑行卡（月卡/次卡），valid 只保留还在有效期内的 */
  async rideCards(): Promise<XlbResult<RideCardsData>> {
    const r = await this.get("/rideCardUser/queryPage.do", {
      pageNO: 1,
      rowCount: 20,
      adAccountId: AD_ACCOUNT_ID,
      lo: this.config.lng,
      la: this.config.lat,
    })
    if (!r.ok) return r as XlbResult<RideCardsData>
    const cards: RideCard[] = []
    const valid: RideCard[] = []
    for (const item of asArray(r.data)) {
      if (!item || typeof item !== "object") continue
      const it = item as JsonObject
      const c: RideCard = {
        name: it.name || "骑行卡",
        fee_name: it.feeName || "",
        start: it.startDate || "",
        due: it.dueTime || "",
        remain_times: it.remainingCount || 0,
        total_times: it.maxRide || 0,
        used_times: it.useCount || 0,
        per_trip_min: it.timeCount || 0,
        today_num: it.currentNum || 0,
        valid: Boolean(it.isValid),
      }
      cards.push(c)
      if (c.valid) valid.push(c)
    }
    return ok({ total: cards.length, cards, valid, has_card: valid.length > 0 }, r.raw)
  }

  /** 运营区边界多边形（WGS-84） */
  async geoArea(lat?: number, lng?: number): Promise<XlbResult<GeoArea>> {
    const useLat = lat ?? this.config.lat
    const useLng = lng ?? this.config.lng
    const r = await this.get("/geo/getInGeo.do", {
      lo: useLng,
      la: useLat,
      mapType: 2,
      accountId: this.accountId,
      adAccountId: AD_ACCOUNT_ID,
    })
    if (!r.ok) return r as XlbResult<GeoArea>
    const d = asObject(r.data)
    const pts: Point[] = []
    for (const p of asArray(d.pointList)) {
      if (p && typeof p === "object") {
        const o = p as JsonObject
        if (typeof o.x === "number" && typeof o.y === "number") pts.push({ lat: o.y, lng: o.x })
      }
    }
    if (pts.length < 3) return err("这个位置不在任何运营区内", "OUT_OF_AREA", r.raw)
    return ok(
      {
        name: d.name || "",
        id: d.geoId,
        center: { lat: d.centerLa ?? null, lng: d.centerLo ?? null },
        points: pts,
        auto_finish: Boolean(d.finishOrderSwitch),
        auto_finish_min: d.finishTime || 0,
        park_max_min: d.stopTime || 0,
      },
      r.raw
    )
  }
}

export function emptyParkStatus(): ParkStatus {
  return { parked: false, order_no: "", user_code: "", parked_at: 0, elapsed: 0, source: "" }
}

export { describeFee }
