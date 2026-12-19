import test from "node:test"
import assert from "node:assert/strict"
import { JSDOM } from "jsdom"
import type { PluginHttpService, PluginStorageService } from "@orahako/sdk"
import type { XlbPageProps } from "../src/ui-types"
import type { XlbState } from "../src/controller"
import type { ComponentType, ReactNode } from "react"

/* 用 jsdom 提供最小浏览器环境，再用 react-dom/server 做页面渲染冒烟测试 */
const dom = new JSDOM("<!doctype html><html><body><div id=\"root\"></div></body></html>", {
  url: "http://localhost/",
})
const win = dom.window
const g = globalThis as Record<string, unknown>
g.window = win
g.document = win.document
Object.defineProperty(g, "navigator", { value: win.navigator, configurable: true, writable: true })
g.HTMLElement = win.HTMLElement
g.SVGElement = win.SVGElement
g.Element = win.Element
g.Node = win.Node
g.Event = win.Event
g.CustomEvent = win.CustomEvent
g.getComputedStyle = win.getComputedStyle.bind(win)
g.requestAnimationFrame = (cb: (time: number) => void) => Number(setTimeout(() => cb(Date.now()), 16))
g.cancelAnimationFrame = (id: number) => {
  clearTimeout(id)
}
class ResizeObserverStub {
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
}
g.ResizeObserver = ResizeObserverStub

Object.defineProperty(win, "matchMedia", {
  writable: true,
  value: (query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => false,
  }),
})
// jsdom 没有实现滚动相关 API，Radix 在挂载时可能调用
win.HTMLElement.prototype.scrollIntoView = function scrollIntoView() {}

const TOKEN = "TOKEN:123:456:aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee"

function memStore() {
  const map = new Map<string, string>()
  return {
    async getItem(key: string): Promise<string | null> {
      return map.has(key) ? (map.get(key) ?? null) : null
    },
    async setItem(key: string, value: string): Promise<void> {
      map.set(key, value)
    },
    async removeItem(key: string): Promise<void> {
      map.delete(key)
    },
  }
}

const storage: PluginStorageService = {
  local: memStore(),
  secure: memStore(),
  blobs: {
    async put() {
      throw new Error("blobs unused in test")
    },
    async get() {
      return null
    },
    async stat() {
      return null
    },
    async delete() {},
    async list() {
      return []
    },
    async clear() {},
    async usage() {
      throw new Error("blobs unused in test")
    },
  },
}

const http: Pick<PluginHttpService, "send"> = {
  async send() {
    throw new Error("network disabled in render test")
  },
}

function castValue<R>(value: unknown): R {
  return value as R
}

const { renderToStaticMarkup } = await import("react-dom/server")
const { createElement } = await import("react")
const { createTranslator } = await import("@orahako/sdk")
const { xlbDictionary } = await import("../src/dictionary")
const { XlbController } = await import("../src/controller")
const { NearbyPage } = await import("../src/pages/NearbyPage")
const { UsePage } = await import("../src/pages/UsePage")
const { HistoryPage } = await import("../src/pages/HistoryPage")
const { ProfilePage } = await import("../src/pages/ProfilePage")
const { RidingDock } = await import("../src/ui/RidingDock")

const t = createTranslator(xlbDictionary, () => "zh")

function makeController(): InstanceType<typeof XlbController> {
  return new XlbController({ http, storage })
}

function makeProps(controller: InstanceType<typeof XlbController>): XlbPageProps {
  const useXlb = <R = XlbState>(selector?: (value: XlbState) => R): R => {
    const snap = controller.state.getSnapshot()
    return selector ? selector(snap) : castValue<R>(snap)
  }
  const useClock = <R = number>(selector?: (value: number) => R): R => {
    const now = Date.now()
    return selector ? selector(now) : castValue<R>(now)
  }
  return {
    t,
    locale: "zh",
    act: controller,
    goUse: () => {},
    useXlb,
    useClock,
    renderSlotChain: () => null,
  }
}

function render(Component: ComponentType<XlbPageProps>, props: XlbPageProps): string {
  return renderToStaticMarkup(createElement(Component, props))
}

function fillLoggedIn(controller: InstanceType<typeof XlbController>): void {
  const now = Date.now()
  const base = controller.state.getSnapshot()
  controller.state.set({
    ...base,
    hydrated: true,
    loggedIn: true,
    token: TOKEN,
    user: { phone: "13800001111" },
    unread: 2,
    center: { lat: 39.9345, lng: 119.6106, label: "default" },
    nearby: {
      center: { lat: 39.9345, lng: 119.6106 },
      radius: 3000,
      total: 5,
      rideable: 2,
      hidden: 3,
      machines: [
        {
          user_code: "11111111",
          machine_no: "11111111",
          soc: 85,
          mileage: 12,
          lat: 39.934,
          lng: 119.61,
          distance: 120,
          pos_time: "",
          pos_age: 180,
          stale: false,
          can_ride: true,
          block: "",
        },
        {
          user_code: "22222222",
          machine_no: "22222222",
          soc: 15,
          mileage: 3,
          lat: 39.935,
          lng: 119.612,
          distance: 640,
          pos_time: "",
          pos_age: 400,
          stale: false,
          can_ride: true,
          block: "",
        },
      ],
    },
    area: {
      name: "燕山大学",
      id: 1,
      center: { lat: 39.9345, lng: 119.6106 },
      points: [
        { lat: 39.93, lng: 119.6 },
        { lat: 39.94, lng: 119.6 },
        { lat: 39.94, lng: 119.62 },
      ],
      auto_finish: false,
      auto_finish_min: 0,
      park_max_min: 0,
    },
    order: {
      order_no: "ORD123",
      user_code: "11111111",
      elapsed: 600,
      start_ts: Math.floor(now / 1000) - 600,
      parked: false,
    },
    elapsedBase: 600,
    elapsedAt: now,
    cards: {
      total: 1,
      has_card: true,
      cards: [
        {
          name: "校园月卡",
          fee_name: "月卡套餐",
          start: "2026-12-01",
          due: "2027-01-01",
          remain_times: 20,
          total_times: 30,
          used_times: 10,
          per_trip_min: 30,
          today_num: 2,
          valid: true,
        },
      ],
      valid: [
        {
          name: "校园月卡",
          fee_name: "月卡套餐",
          start: "2026-12-01",
          due: "2027-01-01",
          remain_times: 20,
          total_times: 30,
          used_times: 10,
          per_trip_min: 30,
          today_num: 2,
          valid: true,
        },
      ],
    },
    history: {
      rows: [
        {
          order_no: "H1",
          user_code: "11111111",
          machine_no: "11111111",
          machine_id: "1",
          start_time: "2026-12-19 10:00:00",
          end_time: "2026-12-19 10:12:00",
          duration: 720,
          mileage: 1.85,
          mileage_raw: 1850,
          money: 2.5,
          money_raw: 250,
          pay_status: 1,
          remark: "",
        },
      ],
      total: 1,
      page: 1,
      loading: false,
      error: "",
      loaded: true,
    },
    today: { key: "2026-12-19", times: 1, km: 1.85, at: now },
  })
}

test("未登录时四个页面都显示登录视图", () => {
  const controller = makeController()
  controller.state.set({ ...controller.state.getSnapshot(), hydrated: true })
  const props = makeProps(controller)
  for (const Page of [NearbyPage, UsePage, HistoryPage, ProfilePage]) {
    const html = render(Page, props)
    assert.ok(html.includes("登录小鲁班账号"), `${Page.name} should render login view`)
    assert.ok(html.includes("验证并登录"))
  }
})

test("附近页：地图容器、统计、车辆列表与扫码入口", () => {
  const controller = makeController()
  fillLoggedIn(controller)
  const html = render(NearbyPage, makeProps(controller))
  assert.ok(html.includes("xlb-map"), "map container missing")
  assert.ok(html.includes("车辆列表"))
  assert.ok(html.includes("11111111"))
  assert.ok(html.includes("22222222"))
  assert.ok(html.includes("可骑 2 辆"))
  assert.ok(html.includes("已隐藏 3 辆"))
  assert.ok(html.includes("燕山大学"))
  assert.ok(html.includes("扫码"))
})

test("用车页：订单计时、还车/保号按钮、扫码与解锁", () => {
  const controller = makeController()
  fillLoggedIn(controller)
  const html = render(UsePage, makeProps(controller))
  assert.ok(html.includes("ORD123"))
  assert.ok(html.includes("11111111"))
  assert.ok(html.includes("还车"))
  assert.ok(html.includes("临时停车并保号"))
  assert.ok(html.includes("启动占用循环"))
  assert.ok(html.includes("扫码识车"))
  assert.ok(html.includes("直接解锁"))
  assert.ok(html.includes("10:0"), "elapsed timer should be rendered")
})

test("用车页：保号循环面板与日志", () => {
  const controller = makeController()
  fillLoggedIn(controller)
  const nowSec = Math.floor(Date.now() / 1000)
  const base = controller.state.getSnapshot()
  controller.state.set({
    ...base,
    occupy: {
      ...base.occupy,
      active: true,
      mode: "park",
      mode_text: "临时停车保号",
      user_code: "11111111",
      cycle_minutes: 9,
      cycle: 2,
      phase: "parking",
      phase_text: "临时停车中",
      started_at: nowSec - 120,
      next_at: nowSec + 300,
      order_no: "ORD123",
      order_start_ts: nowSec - 120,
      parking: true,
      parked_since: nowSec - 100,
      last_error: "",
      logs: [
        { t: nowSec - 150, text: "开始临时停车保号 11111111", ok: true },
        { t: nowSec - 140, text: "已解锁，订单 ORD123", ok: true },
      ],
    },
  })
  const html = render(UsePage, makeProps(controller))
  assert.ok(html.includes("运行日志"))
  assert.ok(html.includes("已解锁，订单 ORD123"))
  assert.ok(html.includes("停止保号，继续骑"))
  assert.ok(html.includes("停止循环并还车"))
  assert.ok(html.includes("保号循环"))
})

test("记录页：列表渲染与统计", () => {
  const controller = makeController()
  fillLoggedIn(controller)
  const html = render(HistoryPage, makeProps(controller))
  assert.ok(html.includes("2026-12-19 10:00:00"))
  assert.ok(html.includes("共 1 条记录"))
  assert.ok(html.includes("¥2.50"))
  assert.ok(html.includes("12:00"))
  assert.ok(html.includes("已经到底了"))
})

test("我的页：用户信息、今日统计、骑行卡与脱敏 Token", () => {
  const controller = makeController()
  fillLoggedIn(controller)
  const html = render(ProfilePage, makeProps(controller))
  assert.ok(html.includes("13800001111"))
  assert.ok(html.includes("校园月卡"))
  assert.ok(html.includes("剩余 20/30 次"))
  assert.ok(html.includes("TOKEN:123:456:aaaa-****-****-****-eeee"))
  assert.ok(html.includes("恢复燕山大学默认位置"))
  assert.ok(html.includes("退出登录"))
  assert.ok(!html.includes(TOKEN), "plain token must not be in default markup")
})

test("底部骑行条：有订单时显示计时与还车，未登录不渲染", () => {
  const controller = makeController()
  fillLoggedIn(controller)
  const html = render(RidingDock, makeProps(controller))
  assert.ok(html.includes("11111111"))
  assert.ok(html.includes("还车"))
  assert.ok(html.includes("data-xlb-dock"))

  const anon = makeController()
  anon.state.set({ ...anon.state.getSnapshot(), hydrated: true })
  const empty = render(RidingDock, makeProps(anon))
  assert.equal(empty, "")
})
