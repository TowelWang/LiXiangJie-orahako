/* 领域类型：与 xiaoluban_core.py / xiaoluban_web.py 的输出结构保持一致 */

export type JsonObject = Record<string, any>

export interface XlbStep {
  step: string
  ok: boolean
  msg?: string
  warn?: boolean
}

export interface XlbResult<T = unknown> {
  ok: boolean
  data: T | null
  msg: string
  code: string
  raw?: JsonObject
  steps?: XlbStep[]
  warnings?: string[]
}

export interface XlbConfig {
  /** 默认搜索点（WGS-84）。未定位时使用燕山大学坐标，与原终端一致 */
  lat: number
  lng: number
  /** 附近搜索半径（米） */
  radius: number
  /** 列表最多显示多少辆 */
  limit: number
}

export type Point = { lat: number; lng: number }

export interface NearbyMachine {
  user_code: string
  machine_no: string
  soc: number | null
  mileage: number
  lat: number | null
  lng: number | null
  distance: number | null
  pos_time: string
  pos_age: number | null
  stale: boolean
  can_ride: boolean
  block: string
}

export interface NearbyData {
  center: Point
  radius: number
  total: number
  rideable: number
  hidden: number
  in_radius?: number
  expanded_from?: number
  expanded_to?: number
  machines: NearbyMachine[]
}

export interface CurrentOrder {
  order_no: string
  user_code: string
  start_time?: string | null
  start_ts?: number | null
  elapsed: number
  parked?: boolean
  /** 刚解锁成功、服务端订单列表还没刷出来的本地占位 */
  _pending?: boolean
}

export interface ParkStatus {
  parked: boolean
  order_no: string
  user_code: string
  parked_at: number
  elapsed: number
  source: string
}

export interface GeoArea {
  name: string
  id: unknown
  center: { lat: number | null; lng: number | null }
  points: Point[]
  auto_finish: boolean
  auto_finish_min: number
  park_max_min: number
}

export interface RideCard {
  name: string
  fee_name: string
  start: string
  due: string
  remain_times: number
  total_times: number
  used_times: number
  per_trip_min: number
  today_num: number
  valid: boolean
}

export interface RideCardsData {
  total: number
  cards: RideCard[]
  valid: RideCard[]
  has_card: boolean
}

export interface RideLogRow {
  order_no: string
  user_code: string
  machine_no: string
  machine_id: string | number
  start_time: string
  end_time: string
  duration: number
  mileage: number
  mileage_raw: number
  money: number
  money_raw: number
  pay_status: unknown
  remark: string
}

export interface RideLogsData {
  total: number
  page: number
  size: number
  rows: RideLogRow[]
}

export interface RideDetail {
  order_no: string
  start_time: string
  end_time: string
  mileage: number
  mileage_raw: number
  duration: number
  borrow_station: string
  return_station: string
  borrow_address: string
  return_address: string
  rule_name: string
  billing_detail: string
  ride_card: string
  machine_id: string | number
  machine_no: string
  card_cut: number
  gift_cut: number
  fine: number
  parking_fee: number
  cycling_money: number
  pay_money: number
  pay_status: unknown
  pay_time: string
  return_way: unknown
  user_code: string
  start_point: Point | null
  end_point: Point | null
  start_point_source: string
  end_point_source: string
  fields: JsonObject
}

export interface RideTrack {
  order_no: string
  gcj: boolean
  count: number
  points: [number, number][]
  first_t: string
  last_t: string
  machine_no: string
}

export interface MachineDetail {
  user_code: string
  machine_no: string
  resolved_by: string
  status: JsonObject
  fee: JsonObject | null
  fee_text: string
  center: Point
  distance: number | null
  riding: boolean
  order: CurrentOrder | null
  park: ParkStatus
  occupy: OccupyStatus
  server_time: number
}

export type OccupyMode = "ride" | "park"

export type OccupyPhase =
  | "idle"
  | "unlocking"
  | "parking"
  | "riding"
  | "returning"
  | "retry"
  | "stopped"

export interface OccupyLog {
  t: number
  text: string
  ok: boolean
}

export interface OccupyStatus {
  active: boolean
  mode: OccupyMode
  mode_text: string
  user_code: string
  cycle_minutes: number
  cycle: number
  phase: OccupyPhase
  phase_text: string
  started_at: number
  next_at: number
  order_no: string
  order_start_ts: number
  parking: boolean
  parked_since: number
  last_error: string
  logs: OccupyLog[]
  /** 由控制器按当前时间计算出的展示字段 */
  remaining?: number
  elapsed?: number
  server_time?: number
}
