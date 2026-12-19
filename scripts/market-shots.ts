/*
 * 市场宣传截图生成器（仅用于生成 market/screenshots/*.png，不参与插件打包）
 *
 * 流程：jsdom 环境 → 用插件真实的页面组件 + 模拟数据做 SSR → 编译宿主同款 Tailwind 样式
 *      → 套上模拟的 Orahako 移动端外壳 → 无头 Chrome 截图。
 * 截图中的数据均为演示用虚构数据，地图底纹为示意绘制。
 *
 * 运行：node --import tsx scripts/market-shots.ts
 */
import { spawnSync } from "node:child_process"
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import path from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"
import { JSDOM } from "jsdom"
import postcss from "postcss"
import tailwindcss from "@tailwindcss/postcss"

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, "..")
const TMP_DIR = path.join(ROOT, "shots-tmp")
const OUT_DIR = path.join(ROOT, "market", "screenshots")
const CHROME =
  process.env.CHROME_PATH ?? "C:/Program Files/Google/Chrome/Application/chrome.exe"

const VIEWPORT = { width: 430, height: 932, scale: 2 }

/* ------------------------------------------------------------------ */
/* jsdom 环境（与 tests/render.test.ts 保持一致）                       */
/* ------------------------------------------------------------------ */
const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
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
g.cancelAnimationFrame = (id: number) => clearTimeout(id)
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
win.HTMLElement.prototype.scrollIntoView = function scrollIntoView() {}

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
const Icons = await import("lucide-react")

const t = createTranslator(xlbDictionary, () => "zh")
const TOKEN = "TOKEN:123:456:aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee"

function memStore() {
  const map = new Map<string, string>()
  return {
    async getItem(key: string) {
      return map.has(key) ? (map.get(key) ?? null) : null
    },
    async setItem(key: string, value: string) {
      map.set(key, value)
    },
    async removeItem(key: string) {
      map.delete(key)
    },
  }
}

const storage = {
  local: memStore(),
  secure: memStore(),
  blobs: {
    async put() {
      throw new Error("blobs unused")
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
      throw new Error("blobs unused")
    },
  },
}

const http = {
  async send(): Promise<never> {
    throw new Error("network disabled in screenshot generator")
  },
}

function makeProps(controller: InstanceType<typeof XlbController>) {
  const useXlb = (selector?: (value: never) => unknown) => {
    const snap = controller.state.getSnapshot()
    return selector ? selector(snap as never) : snap
  }
  const useClock = (selector?: (value: number) => unknown) => {
    const now = Date.now()
    return selector ? selector(now) : now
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

function render(Component: unknown, props: unknown): string {
  return renderToStaticMarkup(createElement(Component as never, props as never))
}

function iconSvg(name: keyof typeof Icons, className: string): string {
  const Icon = Icons[name] as unknown as Parameters<typeof createElement>[0]
  return renderToStaticMarkup(createElement(Icon, { className } as never))
}

/* ------------------------------------------------------------------ */
/* 模拟数据                                                            */
/* ------------------------------------------------------------------ */
const CENTER = { lat: 39.9345, lng: 119.6106 }
const M_PER_PX = 3.66
const MAP_W = 398
const MAP_H = 300

function offsetPoint(px: number, py: number) {
  const dx = (px - MAP_W / 2) * M_PER_PX
  const dy = (MAP_H / 2 - py) * M_PER_PX
  return {
    lat: CENTER.lat + dy / 110540,
    lng: CENTER.lng + dx / (111320 * Math.cos((CENTER.lat * Math.PI) / 180)),
    dx,
    dy,
  }
}

type DemoMachine = {
  code: string
  soc: number
  mileage: number
  posAge: number
  stale: boolean
  px: number
  py: number
}

const DEMO_MACHINES: DemoMachine[] = [
  { code: "30281746", soc: 86, mileage: 14, posAge: 45, stale: false, px: 232, py: 118 },
  { code: "30291105", soc: 64, mileage: 21, posAge: 160, stale: false, px: 122, py: 182 },
  { code: "30310482", soc: 18, mileage: 6, posAge: 520, stale: false, px: 298, py: 204 },
  { code: "30277431", soc: 41, mileage: 11, posAge: 8700, stale: true, px: 88, py: 92 },
]

function nearbyFixture() {
  const machines = DEMO_MACHINES.map((m) => {
    const p = offsetPoint(m.px, m.py)
    return {
      user_code: m.code,
      machine_no: m.code,
      soc: m.soc,
      mileage: m.mileage,
      lat: p.lat,
      lng: p.lng,
      distance: Math.round(Math.hypot(p.dx, p.dy)),
      pos_time: "",
      pos_age: m.posAge,
      stale: m.stale,
      can_ride: true,
      block: "",
    }
  }).sort((a, b) => (a.distance ?? 0) - (b.distance ?? 0))
  return { center: CENTER, radius: 3000, total: 21, rideable: 14, hidden: 7, machines }
}

const AREA_FIXTURE = {
  name: "燕山大学",
  id: 1,
  center: CENTER,
  points: [] as { lat: number; lng: number }[],
  auto_finish: false,
  auto_finish_min: 0,
  park_max_min: 0,
}

const CARDS_FIXTURE = {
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
}

const HISTORY_FIXTURE = {
  rows: [
    {
      order_no: "HL20261219001",
      user_code: "30281746",
      machine_no: "30281746",
      machine_id: "1",
      start_time: "2026-12-19 18:42:10",
      end_time: "2026-12-19 18:55:10",
      duration: 780,
      mileage: 2.31,
      mileage_raw: 2310,
      money: 3,
      money_raw: 300,
      pay_status: 1,
      remark: "",
    },
    {
      order_no: "HL20261219002",
      user_code: "30281746",
      machine_no: "30281746",
      machine_id: "1",
      start_time: "2026-12-19 12:08:45",
      end_time: "2026-12-19 12:16:30",
      duration: 465,
      mileage: 1.24,
      mileage_raw: 1240,
      money: 0,
      money_raw: 0,
      pay_status: 1,
      remark: "",
    },
    {
      order_no: "HL20261218001",
      user_code: "30281746",
      machine_no: "30281746",
      machine_id: "1",
      start_time: "2026-12-18 08:02:11",
      end_time: "2026-12-18 08:14:02",
      duration: 711,
      mileage: 2.06,
      mileage_raw: 2060,
      money: 2.5,
      money_raw: 250,
      pay_status: 1,
      remark: "",
    },
    {
      order_no: "HL20261217001",
      user_code: "30281746",
      machine_no: "30281746",
      machine_id: "1",
      start_time: "2026-12-17 21:30:00",
      end_time: "2026-12-17 21:41:20",
      duration: 680,
      mileage: 1.88,
      mileage_raw: 1880,
      money: 2.5,
      money_raw: 250,
      pay_status: 1,
      remark: "",
    },
  ],
  total: 12,
  page: 1,
  size: 4,
  loading: false,
  error: "",
  loaded: true,
}

const ORDER_FIXTURE = {
  order_no: "202612200001",
  user_code: "30281746",
  elapsed: 642,
  start_ts: Math.floor(Date.now() / 1000) - 642,
  parked: false,
}

function fillBase(controller: InstanceType<typeof XlbController>) {
  const now = Date.now()
  const base = controller.state.getSnapshot()
  controller.state.set({
    ...base,
    hydrated: true,
    loggedIn: true,
    token: TOKEN,
    user: { phone: "13800001111" },
    unread: 2,
    center: { lat: CENTER.lat, lng: CENTER.lng, label: "default" },
    nearby: nearbyFixture(),
    area: AREA_FIXTURE,
    cards: CARDS_FIXTURE,
    history: HISTORY_FIXTURE,
    today: { key: "2026-12-20", times: 3, km: 4.62, at: now },
    elapsedBase: 642,
    elapsedAt: now,
    order: { ...ORDER_FIXTURE },
  })
}

/* ------------------------------------------------------------------ */
/* 地图示意图（真实地图由 Leaflet + 高德瓦片渲染，这里仅作静态示意）    */
/* ------------------------------------------------------------------ */
function mapArtSvg(): string {
  const cx = MAP_W / 2
  const cy = MAP_H / 2
  // 运营区多边形（模拟校园边界），相对地图中心的像素偏移
  const polygon: Array<[number, number]> = [
    [-132, -58],
    [-16, -104],
    [118, -84],
    [150, 18],
    [86, 92],
    [-42, 88],
    [-148, 26],
  ]
  const polyPoints = polygon.map(([dx, dy]) => `${cx + dx},${cy + dy}`).join(" ")
  const dots = DEMO_MACHINES.map((m) => {
    const color = m.stale ? "#9ca3af" : "#2563eb"
    return `<circle cx="${m.px}" cy="${m.py}" r="7" fill="${color}" stroke="#ffffff" stroke-width="2.5"/><circle cx="${m.px}" cy="${m.py}" r="14" fill="${color}" fill-opacity="0.14"/>`
  }).join("")
  return `
<div class="absolute inset-0">
  <svg viewBox="0 0 ${MAP_W} ${MAP_H}" width="100%" height="100%" preserveAspectRatio="xMidYMid slice" xmlns="http://www.w3.org/2000/svg">
    <rect width="${MAP_W}" height="${MAP_H}" fill="#f1efe9"/>
    <!-- 街区 -->
    <g fill="#e7e4db">
      <rect x="-10" y="12" width="96" height="64" rx="8"/>
      <rect x="118" y="-18" width="86" height="58" rx="8"/>
      <rect x="236" y="8" width="110" height="66" rx="8"/>
      <rect x="12" y="196" width="104" height="72" rx="8"/>
      <rect x="152" y="222" width="96" height="66" rx="8"/>
      <rect x="286" y="188" width="128" height="82" rx="8"/>
    </g>
    <!-- 校园绿地与水面 -->
    <ellipse cx="318" cy="118" rx="74" ry="46" fill="#d5ead0"/>
    <ellipse cx="64" cy="132" rx="52" ry="30" fill="#d5ead0"/>
    <path d="M236 262 C 268 240, 312 246, 344 266 L 398 268 L 398 302 L 232 302 Z" fill="#cfe3f5"/>
    <!-- 道路 -->
    <g fill="none" stroke-linecap="round">
      <path d="M-20 158 C 90 138, 210 178, 420 142" stroke="#dedacd" stroke-width="15"/>
      <path d="M-20 158 C 90 138, 210 178, 420 142" stroke="#ffffff" stroke-width="11"/>
      <path d="M188 -20 C 176 70, 204 200, 176 320" stroke="#dedacd" stroke-width="13"/>
      <path d="M188 -20 C 176 70, 204 200, 176 320" stroke="#ffffff" stroke-width="9"/>
      <path d="M-20 86 C 60 92, 132 74, 186 84" stroke="#ffffff" stroke-width="6"/>
      <path d="M204 96 C 268 100, 330 86, 420 104" stroke="#ffffff" stroke-width="6"/>
      <path d="M286 132 C 292 180, 282 232, 300 320" stroke="#ffffff" stroke-width="6"/>
      <path d="M40 196 C 96 186, 150 202, 190 198" stroke="#ffffff" stroke-width="6"/>
      <path d="M-20 158 C 90 138, 210 178, 420 142" stroke="#f6c453" stroke-width="2.5" stroke-dasharray="14 12" opacity="0.85"/>
    </g>
    <!-- 运营区 -->
    <polygon points="${polyPoints}" fill="#2563eb" fill-opacity="0.07" stroke="#2563eb" stroke-width="2" stroke-dasharray="7 6" stroke-linejoin="round" opacity="0.75"/>
    <!-- 车辆点位 -->
    ${dots}
  </svg>
  <span class="pointer-events-none absolute bottom-1 left-1.5 rounded bg-card/70 px-1 text-[9px] leading-4 text-muted-foreground">示意图</span>
</div>`
}

function injectMapArt(html: string): string {
  return html.replace(
    /(<div class="xlb-map[^"]*">)<\/div>/,
    (match, open: string) => (open.includes("xlb-map") ? `${open}${mapArtSvg()}</div>` : match)
  )
}

/* ------------------------------------------------------------------ */
/* 外壳（模拟 Orahako 移动端 header / 底部 Tab / 骑行 Dock）            */
/* ------------------------------------------------------------------ */
const TABS = [
  { key: "nearby", label: "附近", icon: "MapPin" as const, title: "附近车辆" },
  { key: "use", label: "用车", icon: "ScanLine" as const, title: "用车" },
  { key: "history", label: "记录", icon: "ClipboardList" as const, title: "骑行记录" },
  { key: "profile", label: "我的", icon: "UserRound" as const, title: "我的" },
]

function frameHtml(options: { active: (typeof TABS)[number]["key"]; body: string; dock?: string }): string {
  const tab = TABS.find((item) => item.key === options.active) ?? TABS[0]!
  const tabs = TABS.map((item) => {
    const active = item.key === options.active
    const icon = iconSvg(item.icon, active ? "size-[19px] stroke-[2.2]" : "size-[19px] stroke-[1.85]")
    return `
      <div class="flex flex-col items-center justify-center gap-0.5 py-0.5 text-[11px] ${active ? "font-semibold text-primary" : "font-medium text-muted-foreground"}">
        <span class="flex h-7 w-13 items-center justify-center rounded-full ${active ? "bg-primary/12 text-primary" : ""}">${icon}</span>
        <span class="leading-tight">${item.label}</span>
      </div>`
  }).join("")

  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=${VIEWPORT.width}, initial-scale=1">
<title>${tab.title}</title>
<link rel="stylesheet" href="shots.css">
</head>
<body class="bg-background text-foreground antialiased">
  <div id="frame" class="relative h-[${VIEWPORT.height}px] w-[${VIEWPORT.width}px] overflow-hidden bg-background text-foreground">
    <header class="absolute inset-x-0 top-0 z-30 flex h-[3.75rem] items-center justify-between gap-3 bg-background/85 px-4 pt-1 backdrop-blur-xl">
      <h1 class="min-w-0 truncate text-[26px] leading-tight font-bold tracking-tight">${tab.title}</h1>
      <div class="flex shrink-0 items-center gap-1 text-muted-foreground">
        <span class="inline-flex size-8 items-center justify-center rounded-full">${iconSvg("RefreshCw", "size-4")}</span>
        <span class="inline-flex size-8 items-center justify-center rounded-full">${iconSvg("Settings", "size-4")}</span>
      </div>
    </header>
    <main class="relative z-10 px-4 pt-[4.35rem] pb-[7.5rem]">${options.body}</main>
    <div class="absolute inset-x-0 bottom-0 z-40">
      ${options.dock ?? ""}
      <nav class="grid grid-cols-4 border-t border-border/60 bg-background/92 px-2 pt-2 pb-3 backdrop-blur-xl">${tabs}</nav>
    </div>
  </div>
</body>
</html>`
}

/* ------------------------------------------------------------------ */
/* Tailwind 编译（宿主同款 token）                                      */
/* ------------------------------------------------------------------ */
const THEME_CSS = `
@import "tailwindcss" source(none);
@import "tw-animate-css";
@custom-variant dark (&:is(.dark *));
@source "./*.html";
@source "../src/**/*.{ts,tsx}";
@source "../node_modules/@orahako/ui-primitives/dist/index.js";

@theme inline {
  --font-heading: var(--font-sans);
  --font-sans: var(--font-sans);
  --color-sidebar-ring: var(--sidebar-ring);
  --color-sidebar-border: var(--sidebar-border);
  --color-sidebar-accent-foreground: var(--sidebar-accent-foreground);
  --color-sidebar-accent: var(--sidebar-accent);
  --color-sidebar-primary-foreground: var(--sidebar-primary-foreground);
  --color-sidebar-primary: var(--sidebar-primary);
  --color-sidebar-foreground: var(--sidebar-foreground);
  --color-sidebar: var(--sidebar);
  --color-chart-5: var(--chart-5);
  --color-chart-4: var(--chart-4);
  --color-chart-3: var(--chart-3);
  --color-chart-2: var(--chart-2);
  --color-chart-1: var(--chart-1);
  --color-ring: var(--ring);
  --color-input: var(--input);
  --color-border: var(--border);
  --color-destructive: var(--destructive);
  --color-accent-foreground: var(--accent-foreground);
  --color-accent: var(--accent);
  --color-muted-foreground: var(--muted-foreground);
  --color-muted: var(--muted);
  --color-secondary-foreground: var(--secondary-foreground);
  --color-secondary: var(--secondary);
  --color-primary-foreground: var(--primary-foreground);
  --color-primary: var(--primary);
  --color-popover-foreground: var(--popover-foreground);
  --color-popover: var(--popover);
  --color-card-foreground: var(--card-foreground);
  --color-card: var(--card);
  --color-foreground: var(--foreground);
  --color-background: var(--background);
  --radius-sm: calc(var(--radius) * 0.6);
  --radius-md: calc(var(--radius) * 0.8);
  --radius-lg: var(--radius);
  --radius-xl: calc(var(--radius) * 1.4);
  --radius-2xl: calc(var(--radius) * 1.8);
  --radius-3xl: calc(var(--radius) * 2.2);
  --radius-4xl: calc(var(--radius) * 2.6);
  --color-schedule-1: var(--schedule-1);
  --color-schedule-2: var(--schedule-2);
  --color-schedule-3: var(--schedule-3);
  --color-schedule-4: var(--schedule-4);
  --color-schedule-5: var(--schedule-5);
  --color-schedule-6: var(--schedule-6);
  --color-schedule-7: var(--schedule-7);
  --color-schedule-8: var(--schedule-8);
}

:root {
  color-scheme: light;
  --font-sans: "Segoe UI", "Microsoft YaHei UI", "Microsoft YaHei", "PingFang SC", "Noto Sans SC", system-ui, sans-serif;
  --background: oklch(0.965 0.002 240);
  --foreground: oklch(0.145 0 0);
  --card: oklch(1 0 0);
  --card-foreground: oklch(0.145 0 0);
  --popover: oklch(1 0 0);
  --popover-foreground: oklch(0.145 0 0);
  --primary: oklch(0.205 0 0);
  --primary-foreground: oklch(0.985 0 0);
  --secondary: oklch(0.945 0.003 240);
  --secondary-foreground: oklch(0.205 0 0);
  --muted: oklch(0.945 0.003 240);
  --muted-foreground: oklch(0.52 0 0);
  --accent: oklch(0.945 0.003 240);
  --accent-foreground: oklch(0.205 0 0);
  --destructive: oklch(0.577 0.245 27.325);
  --border: oklch(0.905 0.003 240);
  --input: oklch(0.905 0.003 240);
  --ring: oklch(0.708 0 0);
  --radius: 0.625rem;
  --sidebar: oklch(0.985 0 0);
  --sidebar-foreground: oklch(0.145 0 0);
  --sidebar-primary: oklch(0.205 0 0);
  --sidebar-primary-foreground: oklch(0.985 0 0);
  --sidebar-accent: oklch(0.97 0 0);
  --sidebar-accent-foreground: oklch(0.205 0 0);
  --sidebar-border: oklch(0.922 0 0);
  --sidebar-ring: oklch(0.708 0 0);
  --schedule-1: oklch(0.88 0.06 148);
  --schedule-2: oklch(0.94 0.03 153);
  --schedule-3: oklch(0.95 0.06 99);
  --schedule-4: oklch(0.93 0.04 60);
  --schedule-5: oklch(0.88 0.06 11);
  --schedule-6: oklch(0.88 0.05 308);
  --schedule-7: oklch(0.88 0.05 254);
  --schedule-8: oklch(0.88 0.06 241);
}

@layer base {
  * {
    border-color: var(--border);
  }
  body {
    background-color: var(--background);
    color: var(--foreground);
    font-family: var(--font-sans);
    -webkit-font-smoothing: antialiased;
    text-rendering: optimizeLegibility;
  }
}
`

/* ------------------------------------------------------------------ */
/* 五张截图                                                             */
/* ------------------------------------------------------------------ */
type Shot = { name: string; html: string }

function buildShots(): Shot[] {
  const shots: Shot[] = []

  // 01 附近：地图 + 车辆列表
  {
    const controller = new XlbController({ http: http as never, storage: storage as never })
    fillBase(controller)
    controller.state.set({
      ...controller.state.getSnapshot(),
      order: null,
      elapsedBase: 0,
      elapsedAt: 0,
    })
    const body = injectMapArt(render(NearbyPage, makeProps(controller)))
    shots.push({ name: "01-nearby", html: frameHtml({ active: "nearby", body }) })
  }

  // 02 用车：骑行中订单 + 还车/保号 + 底部骑行条
  {
    const controller = new XlbController({ http: http as never, storage: storage as never })
    fillBase(controller)
    const props = makeProps(controller)
    const dock = render(RidingDock, props)
    const body = render(UsePage, props)
    shots.push({ name: "02-riding", html: frameHtml({ active: "use", body, dock }) })
  }

  // 03 用车：临时停车保号循环进行中
  {
    const controller = new XlbController({ http: http as never, storage: storage as never })
    fillBase(controller)
    const nowSec = Math.floor(Date.now() / 1000)
    const base = controller.state.getSnapshot()
    controller.state.set({
      ...base,
      order: { ...ORDER_FIXTURE, parked: true },
      occupy: {
        ...base.occupy,
        active: true,
        mode: "park",
        mode_text: "临时停车保号",
        user_code: "30281746",
        cycle_minutes: 9,
        cycle: 1,
        phase: "parking",
        phase_text: "临时停车中",
        started_at: nowSec - 321,
        next_at: nowSec + 219,
        order_no: ORDER_FIXTURE.order_no,
        order_start_ts: nowSec - 642,
        parking: true,
        parked_since: nowSec - 321,
        last_error: "",
        logs: [
          { t: nowSec - 642, text: "已解锁，订单 202612200001", ok: true },
          { t: nowSec - 321, text: "已临时停车并保号 30281746", ok: true },
          { t: nowSec - 320, text: "等待 9 分钟后继续保号", ok: true },
        ],
      },
    })
    const props = makeProps(controller)
    const dock = render(RidingDock, props)
    const body = render(UsePage, props)
    shots.push({ name: "03-parking-loop", html: frameHtml({ active: "use", body, dock }) })
  }

  // 04 记录：历史骑行列表
  {
    const controller = new XlbController({ http: http as never, storage: storage as never })
    fillBase(controller)
    controller.state.set({
      ...controller.state.getSnapshot(),
      order: null,
      elapsedBase: 0,
      elapsedAt: 0,
    })
    const body = render(HistoryPage, makeProps(controller))
    shots.push({ name: "04-history", html: frameHtml({ active: "history", body }) })
  }

  // 05 我的：账号、今日统计、骑行卡、设置与 Token
  {
    const controller = new XlbController({ http: http as never, storage: storage as never })
    fillBase(controller)
    controller.state.set({
      ...controller.state.getSnapshot(),
      order: null,
      elapsedBase: 0,
      elapsedAt: 0,
    })
    // Radix Select 的选中值只在客户端挂载后出现，静态渲染时手动补上当前半径文案
    const body = render(ProfilePage, makeProps(controller)).replace(
      '<span data-slot="select-value" style="pointer-events:none"></span>',
      '<span data-slot="select-value" style="pointer-events:none">3.0 km</span>'
    )
    shots.push({ name: "05-profile", html: frameHtml({ active: "profile", body }) })
  }

  return shots
}

/* ------------------------------------------------------------------ */
/* 主流程                                                               */
/* ------------------------------------------------------------------ */
async function main() {
  if (!existsSync(CHROME)) {
    throw new Error(`Chrome not found: ${CHROME}. Set CHROME_PATH to your Chromium-based browser.`)
  }
  rmSync(TMP_DIR, { recursive: true, force: true })
  mkdirSync(TMP_DIR, { recursive: true })
  mkdirSync(OUT_DIR, { recursive: true })

  const shots = buildShots()
  for (const shot of shots) {
    writeFileSync(path.join(TMP_DIR, `${shot.name}.html`), shot.html)
  }

  const cssPath = path.join(TMP_DIR, "shots.css")
  const compiled = await postcss([tailwindcss({ base: TMP_DIR })]).process(THEME_CSS, {
    from: cssPath,
  })
  writeFileSync(cssPath, compiled.css)
  console.log(`CSS compiled: ${(compiled.css.length / 1024).toFixed(0)} KB`)

  const profileDir = path.join(TMP_DIR, "chrome-profile")
  for (const shot of shots) {
    const htmlPath = path.join(TMP_DIR, `${shot.name}.html`)
    const outPath = path.join(OUT_DIR, `${shot.name}.png`)
    const result = spawnSync(
      CHROME,
      [
        "--headless=new",
        "--disable-gpu",
        "--hide-scrollbars",
        "--no-first-run",
        "--disable-extensions",
        "--force-device-scale-factor=" + VIEWPORT.scale,
        `--window-size=${VIEWPORT.width},${VIEWPORT.height}`,
        `--user-data-dir=${profileDir.replace(/\//g, "\\")}`,
        `--screenshot=${outPath.replace(/\//g, "\\")}`,
        pathToFileURL(htmlPath).href,
      ],
      { encoding: "utf8", timeout: 60000 }
    )
    if (!existsSync(outPath)) {
      throw new Error(`Chrome failed to capture ${shot.name}: ${result.stderr || result.stdout}`)
    }
    console.log(`Captured ${shot.name}.png`)
  }
  rmSync(TMP_DIR, { recursive: true, force: true })
}

await main()
