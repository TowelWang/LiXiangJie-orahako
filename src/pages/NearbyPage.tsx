import { useEffect, useMemo, useRef, useState, type FormEvent } from "react"
import {
  AlertTriangle,
  Bike,
  Loader2,
  LocateFixed,
  ScanLine,
  Search,
} from "lucide-react"
import { toast } from "sonner"
import {
  Alert,
  AlertDescription,
  Button,
  EmptyState,
  Input,
  LoadingCards,
  Spinner,
  cn,
} from "@orahako/ui-primitives"
import type { NearbyMachine } from "../types"
import type { XlbPageProps } from "../ui-types"
import { fmtAge, fmtDistance, haversine } from "../utils"
import { LoginView, UnlockIssueAlert } from "../ui/common"
import { LeafletMap, type MapMarker } from "../ui/LeafletMap"
import { MachineDetailSheet } from "../ui/MachineDetailSheet"
import { ScannerOverlay } from "../ui/ScannerOverlay"

/** 电量颜色（沿用原版阈值：≥60 绿、≥25 橙、<25 红，未知灰色）；列表圆环与地图点位共用 */
function batteryColor(soc: number | null): string {
  if (soc === null) return "#9ca3af"
  if (soc >= 60) return "#12b668"
  if (soc >= 25) return "#f59e0b"
  return "#ef4444"
}

function parseSoc(value: unknown): number | null {
  if (value === null || value === undefined || value === "") return null
  const n = Number(value)
  if (!Number.isFinite(n) || n < 0) return null
  return Math.trunc(n)
}

const MACHINE_ROW_HEIGHT = 86
const MACHINE_LIST_MAX_HEIGHT = 520
const MACHINE_LIST_OVERSCAN = 4
const MACHINE_LIST_MIN_VIEWPORT = 420

interface MachineListProps {
  t: XlbPageProps["t"]
  machines: NearbyMachine[]
  ringing: string
  unlocking: boolean
  onOpen: (code: string) => void
  onRing: (machine: NearbyMachine) => void
  onUnlock: (code: string) => void
}

/** 1000+ 辆列表只渲染视口附近十几行：固定行高虚拟滚动，拖地图重排列表也不卡 */
function MachineList({ t, machines, ringing, unlocking, onOpen, onRing, onUnlock }: MachineListProps) {
  const scrollerRef = useRef<HTMLDivElement | null>(null)
  const [viewport, setViewport] = useState({ top: 0, height: MACHINE_LIST_MIN_VIEWPORT })

  useEffect(() => {
    const el = scrollerRef.current
    if (!el) return
    const sync = () => {
      const height = el.clientHeight || MACHINE_LIST_MIN_VIEWPORT
      const top = el.scrollTop
      setViewport((prev) => (prev.top === top && prev.height === height ? prev : { top, height }))
    }
    sync()
    el.addEventListener("scroll", sync, { passive: true })
    let observer: ResizeObserver | null = null
    if (typeof ResizeObserver !== "undefined") {
      observer = new ResizeObserver(sync)
      observer.observe(el)
    }
    return () => {
      el.removeEventListener("scroll", sync)
      observer?.disconnect()
    }
  }, [])

  const maxScroll = Math.max(0, machines.length * MACHINE_ROW_HEIGHT - viewport.height)
  const scrollTop = Math.min(viewport.top, maxScroll)
  const start = Math.max(0, Math.floor(scrollTop / MACHINE_ROW_HEIGHT) - MACHINE_LIST_OVERSCAN)
  const end = Math.min(
    machines.length,
    Math.ceil((scrollTop + viewport.height) / MACHINE_ROW_HEIGHT) + MACHINE_LIST_OVERSCAN
  )
  const visible = machines.slice(start, end)

  return (
    <div
      ref={scrollerRef}
      className="overflow-y-auto overscroll-contain"
      style={{ maxHeight: `min(60vh, ${MACHINE_LIST_MAX_HEIGHT}px)` }}
      data-xlb-machines
    >
      <div className="relative" style={{ height: machines.length * MACHINE_ROW_HEIGHT }}>
        {visible.map((m, offset) => {
          const index = start + offset
          const soc = m.soc
          const known = soc !== null
          const pct = known ? Math.max(0, Math.min(100, Math.round(Number(soc)))) : 0
          const metaParts: string[] = [t("nearby.mileage", { km: m.mileage })]
          if (m.pos_age !== null) metaParts.push(t("nearby.posAge", { age: fmtAge(m.pos_age) }))
          const batteryLabel = known ? t("nearby.battery", { soc }) : t("nearby.batteryUnknown")
          return (
            <div
              key={m.user_code}
              className={cn(
                "absolute inset-x-0 flex items-center gap-3 px-3.5",
                index > 0 && "border-t border-border/50",
                m.stale && "opacity-60"
              )}
              style={{ top: index * MACHINE_ROW_HEIGHT, height: MACHINE_ROW_HEIGHT }}
            >
              <button
                type="button"
                className="flex min-w-0 flex-1 items-center gap-3 text-left"
                onClick={() => onOpen(m.user_code)}
              >
                {/* 原版电量圆环：左侧大号百分比环，一眼看清电量 */}
                <span
                  className="relative grid h-[46px] w-[46px] shrink-0 place-items-center rounded-full"
                  style={{
                    background: known
                      ? `conic-gradient(${batteryColor(soc)} ${pct}%, var(--muted) 0)`
                      : "var(--muted)",
                  }}
                  aria-label={batteryLabel}
                >
                  <span className="absolute inset-[5px] rounded-full bg-card" />
                  <span
                    className={cn(
                      "relative z-10 font-mono text-xs font-bold tabular-nums",
                      !known && "text-muted-foreground"
                    )}
                  >
                    {known ? `${pct}%` : "?"}
                  </span>
                </span>

                <span className="min-w-0 flex-1">
                  <span className="flex items-baseline gap-2">
                    <span className="font-mono text-base font-bold tracking-wide tabular-nums">
                      {m.user_code}
                    </span>
                    <span
                      className={cn(
                        "font-mono text-[13px] font-semibold",
                        m.distance !== null && m.distance < 150 ? "text-primary" : "text-muted-foreground"
                      )}
                    >
                      {m.distance !== null ? fmtDistance(m.distance) : "—"}
                    </span>
                  </span>
                  <span className="mt-0.5 flex items-center gap-x-1.5 overflow-hidden whitespace-nowrap text-xs text-muted-foreground">
                    <span className="truncate">{metaParts.join(" · ")}</span>
                    {m.stale ? (
                      <span className="shrink-0 font-medium text-amber-700 dark:text-amber-400">
                        {t("nearby.stale")}
                      </span>
                    ) : null}
                  </span>
                </span>
              </button>

              <div className="flex shrink-0 flex-col gap-1.5">
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  className="h-7 min-w-14 px-2 text-xs"
                  disabled={ringing === m.user_code || undefined}
                  onClick={() => onRing(m)}
                >
                  {ringing === m.user_code ? <Loader2 className="size-3 animate-spin" /> : null}
                  {t("nearby.ring")}
                </Button>
                <Button
                  type="button"
                  size="xs"
                  variant="default"
                  className="h-7 min-w-14 px-2 text-xs"
                  disabled={unlocking || undefined}
                  onClick={() => onUnlock(m.user_code)}
                >
                  {unlocking ? t("machine.unlocking") : t("nearby.unlock")}
                </Button>
              </div>
            </div>
          )
        })}
      </div>
    </div>
  )
}

/** 单独在详情弹层里订阅 1s 心跳，上方 1000+ 辆车列表不跟着每秒重渲染 */
function NearbyDetailSheet(props: XlbPageProps) {
  const xlb = props.useXlb()
  const nowMs = props.useClock()
  return (
    <MachineDetailSheet
      t={props.t}
      locale={props.locale}
      xlb={xlb}
      nowMs={nowMs}
      act={props.act}
      onGoUse={() => props.goUse()}
    />
  )
}

export function NearbyPage(props: XlbPageProps) {
  const { t, locale, act } = props
  const xlb = props.useXlb()
  const night = props.useAppearance().isDark

  const [codeInput, setCodeInput] = useState("")
  const [scanOpen, setScanOpen] = useState(false)
  const [locating, setLocating] = useState(false)
  const [ringing, setRinging] = useState("")
  const moveTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const centerRef = useRef(xlb.center)
  centerRef.current = xlb.center

  const loggedIn = xlb.loggedIn
  const hasNearby = xlb.nearby !== null
  const nearbyLoading = xlb.nearbyLoading
  const nearbyError = xlb.nearbyError

  // 登录后首次进入（或登录态恢复）自动拉一次附近；失败后等用户手动重试
  useEffect(() => {
    if (loggedIn && !hasNearby && !nearbyLoading && !nearbyError) {
      void act.loadNearby()
    }
  }, [loggedIn, hasNearby, nearbyLoading, nearbyError, act])

  // 卸载时清掉拖动地图的防抖定时器
  useEffect(
    () => () => {
      if (moveTimer.current) clearTimeout(moveTimer.current)
    },
    []
  )

  const clearMoveTimer = () => {
    if (moveTimer.current) {
      clearTimeout(moveTimer.current)
      moveTimer.current = null
    }
  }

  /**
   * 拖动地图停下后自动按新中心找车（沿用原版：约 320ms 防抖，无「搜索此区域」按钮）。
   * 中心没变（小于 1.5m）或仍在原位置时不重复请求。
   */
  const handleMapCenterChange = (point: { lat: number; lng: number }) => {
    clearMoveTimer()
    moveTimer.current = setTimeout(() => {
      moveTimer.current = null
      const c = centerRef.current
      if (haversine(point.lat, point.lng, c.lat, c.lng) < 1.5) return
      act.setCenter(point.lat, point.lng, "map", { query: true })
    }, 320)
  }

  const markers = useMemo<MapMarker[]>(() => {
    const list: MapMarker[] = []
    const n = xlb.nearby
    if (n) {
      for (const m of n.machines) {
        if (m.lat === null || m.lng === null || m.lat === 0 || m.lng === 0) continue
        const selected = xlb.detail?.user_code === m.user_code
        list.push({
          id: m.user_code,
          lat: m.lat,
          lng: m.lng,
          tone: selected ? "selected" : "ok",
          color: batteryColor(m.soc),
          radius: selected ? 9 : 6,
          label: `${m.user_code} · ${fmtDistance(m.distance)}`,
        })
      }
    }
    const d = xlb.detail
    const lat = d?.status.lat
    const lon = d?.status.lon
    if (d && typeof lat === "number" && typeof lon === "number") {
      if (!list.some((item) => item.id === d.user_code)) {
        list.push({
          id: d.user_code,
          lat,
          lng: lon,
          tone: "selected",
          color: batteryColor(parseSoc(d.status.socPercent ?? d.status.soc)),
          radius: 9,
          label: d.user_code,
        })
      }
    }
    return list
  }, [
    xlb.nearby,
    xlb.detail?.user_code,
    xlb.detail?.status.lat,
    xlb.detail?.status.lon,
    xlb.detail?.status.socPercent,
    xlb.detail?.status.soc,
  ])

  const polygon = useMemo(() => {
    const area = xlb.area
    return area && area.points.length >= 3 ? area.points : null
  }, [xlb.area])

  const submitCode = (event: FormEvent) => {
    event.preventDefault()
    const code = codeInput.trim()
    if (!code) {
      toast.error(t("nearby.codeRequired"))
      return
    }
    act.openDetail(code)
  }

  const locateMe = () => {
    if (typeof navigator === "undefined" || !navigator.geolocation) {
      toast.error(t("nearby.geoUnsupported"))
      return
    }
    setLocating(true)
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setLocating(false)
        clearMoveTimer()
        act.setCenter(pos.coords.latitude, pos.coords.longitude, "gps", { query: true })
      },
      () => {
        setLocating(false)
        toast.error(t("nearby.geoDenied"))
      },
      { enableHighAccuracy: true, timeout: 10000, maximumAge: 30000 }
    )
  }

  const ringMachine = async (m: NearbyMachine) => {
    if (ringing) return
    setRinging(m.user_code)
    try {
      await act.ringCode(m.user_code, m.machine_no)
    } finally {
      setRinging("")
    }
  }

  if (!xlb.hydrated) return <LoadingCards count={3} />
  if (!xlb.loggedIn) {
    return <LoginView t={t} locale={locale} act={act} busy={xlb.loginBusy} error={xlb.loginError} />
  }

  const nearby = xlb.nearby
  const mapCenter = { lat: xlb.center.lat, lng: xlb.center.lng }

  return (
    <div className="flex flex-col gap-4" data-page="lixiangjie-nearby">
      <form className="flex items-center gap-2" onSubmit={submitCode}>
        <Input
          value={codeInput}
          onChange={(event) => setCodeInput(event.target.value)}
          placeholder={t("nearby.codePlaceholder")}
          inputMode="numeric"
          autoComplete="off"
          autoCapitalize="off"
          spellCheck={false}
          className="h-10 flex-1 font-mono"
          aria-label={t("nearby.codePlaceholder")}
        />
        <Button type="submit" size="lg" className="shrink-0" disabled={!codeInput.trim()}>
          <Search />
          {t("nearby.query")}
        </Button>
        <Button
          type="button"
          size="lg"
          variant="outline"
          className="shrink-0"
          onClick={() => setScanOpen(true)}
        >
          <ScanLine />
          {t("nearby.scan")}
        </Button>
      </form>

      <div className="overflow-hidden rounded-2xl bg-card shadow-[0_1px_2px_oklch(0_0_0/0.04)] ring-1 ring-foreground/[0.05] dark:shadow-none dark:ring-foreground/10">
        <div className="relative h-[300px] w-full sm:h-[360px]">
          <LeafletMap
            center={mapCenter}
            zoom={16}
            night={night}
            markers={markers}
            polygon={polygon}
            onMarkerClick={(id) => act.openDetail(id)}
            onCenterChange={handleMapCenterChange}
          />
          <div className="xlb-map-center" aria-hidden="true">
            <svg className="xlb-center-pin" viewBox="0 0 30 40" width="30" height="40">
              <path
                d="M15 38.2C15 38.2 2.6 24.4 2.6 14.2A12.4 12.4 0 0 1 27.4 14.2C27.4 24.4 15 38.2 15 38.2Z"
                fill="#12b668"
                stroke="#fff"
                strokeWidth="2"
                strokeLinejoin="round"
              />
              <circle cx="15" cy="14.2" r="4.6" fill="#fff" />
            </svg>
            <span className="xlb-center-dot" />
          </div>
          <button
            type="button"
            className="xlb-map-fab"
            onClick={locateMe}
            disabled={locating || undefined}
            title={t("nearby.useMyLocation")}
            aria-label={t("nearby.useMyLocation")}
          >
            {locating ? <Loader2 className="size-5 animate-spin" /> : <LocateFixed className="size-5" />}
          </button>
        </div>
      </div>

      {xlb.nearbyLoading && !nearby ? (
        <div className="flex items-center justify-center gap-2 py-8 text-sm text-muted-foreground">
          <Spinner />
          <span>{t("nearby.listLoading")}</span>
        </div>
      ) : null}

      {!xlb.nearbyLoading && xlb.nearbyError && !nearby ? (
        <Alert variant="destructive">
          <AlertTriangle />
          <AlertDescription className="flex items-center justify-between gap-2">
            <span>{t("nearby.loadError")}：{xlb.nearbyError}</span>
            <Button type="button" size="sm" variant="outline" className="shrink-0" onClick={() => void act.loadNearby(true)}>
              {t("common.retry")}
            </Button>
          </AlertDescription>
        </Alert>
      ) : null}

      {nearby && nearby.machines.length === 0 ? (
        <EmptyState icon={<Bike />} title={t("nearby.empty")} description={t("nearby.emptyDesc")} />
      ) : null}

      {xlb.unlockIssue ? (
        <UnlockIssueAlert t={t} issue={xlb.unlockIssue} onDismiss={() => act.dismissUnlockIssue()} />
      ) : null}

      {nearby && nearby.machines.length > 0 ? (
        <div className="overflow-hidden rounded-2xl bg-card shadow-[0_1px_2px_oklch(0_0_0/0.04)] ring-1 ring-foreground/[0.05] dark:shadow-none dark:ring-foreground/10">
          <MachineList
            t={t}
            machines={nearby.machines}
            ringing={ringing}
            unlocking={xlb.unlocking}
            onOpen={(code) => act.openDetail(code)}
            onRing={(m) => void ringMachine(m)}
            onUnlock={(code) => void act.unlock(code)}
          />
        </div>
      ) : null}

      <NearbyDetailSheet {...props} />

      {scanOpen ? (
        <ScannerOverlay
          t={t}
          locale={locale}
          onClose={() => setScanOpen(false)}
          onCode={(code) => {
            setCodeInput(code)
            act.openDetail(code)
          }}
        />
      ) : null}
    </div>
  )
}
