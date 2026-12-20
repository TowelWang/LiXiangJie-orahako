import { useEffect, useMemo, useState, type FormEvent } from "react"
import {
  AlertTriangle,
  Bike,
  Loader2,
  LocateFixed,
  MapPin,
  Moon,
  ScanLine,
  Search,
  Sun,
} from "lucide-react"
import { toast } from "sonner"
import {
  Alert,
  AlertDescription,
  Badge,
  Button,
  EmptyState,
  GroupedList,
  GroupedListItem,
  Input,
  LoadingCards,
  Spinner,
  cn,
} from "@orahako/ui-primitives"
import type { XlbPageProps } from "../ui-types"
import { fmtAge, fmtDistance } from "../utils"
import { LoginView } from "../ui/common"
import { LeafletMap, type MapMarker } from "../ui/LeafletMap"
import { MachineDetailSheet } from "../ui/MachineDetailSheet"
import { ScannerOverlay } from "../ui/ScannerOverlay"

export function NearbyPage(props: XlbPageProps) {
  const { t, locale, act, goUse } = props
  const xlb = props.useXlb()
  const nowMs = props.useClock()

  const [codeInput, setCodeInput] = useState("")
  const [scanOpen, setScanOpen] = useState(false)
  const [draft, setDraft] = useState<{ lat: number; lng: number } | null>(null)
  const [locating, setLocating] = useState(false)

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

  // 搜索中心变化（定位 / 列表按钮）后清掉手动拖图的草稿
  useEffect(() => {
    setDraft(null)
  }, [xlb.center.lat, xlb.center.lng])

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
        list.push({ id: d.user_code, lat, lng: lon, tone: "selected", radius: 9, label: d.user_code })
      }
    }
    return list
  }, [xlb.nearby, xlb.detail])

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
        setDraft(null)
        act.setCenter(pos.coords.latitude, pos.coords.longitude, "gps", { query: true })
      },
      () => {
        setLocating(false)
        toast.error(t("nearby.geoDenied"))
      },
      { enableHighAccuracy: true, timeout: 10000, maximumAge: 30000 }
    )
  }

  if (!xlb.hydrated) return <LoadingCards count={3} />
  if (!xlb.loggedIn) {
    return <LoginView t={t} locale={locale} act={act} busy={xlb.loginBusy} error={xlb.loginError} />
  }

  const nearby = xlb.nearby
  const mapCenter = draft ?? { lat: xlb.center.lat, lng: xlb.center.lng }
  const centerText =
    xlb.center.label === "gps"
      ? t("nearby.centerGps")
      : xlb.center.label === "map"
        ? t("nearby.centerMap")
        : t("nearby.centerDefault")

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
            night={xlb.mapNight}
            markers={markers}
            polygon={polygon}
            onMarkerClick={(id) => act.openDetail(id)}
            onCenterChange={(point) => setDraft(point)}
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
          <div className="pointer-events-none absolute top-2.5 left-2.5 z-20 whitespace-nowrap">
            <Badge
              variant="secondary"
              className="h-6 gap-1 border-transparent bg-card/88 px-2 text-xs shadow-sm backdrop-blur-md"
            >
              <MapPin className="size-3" />
              {centerText}
            </Badge>
          </div>
          <button
            type="button"
            className="xlb-map-theme-btn"
            onClick={() => act.toggleMapNight()}
            title={t("nearby.toggleTheme")}
            aria-label={t("nearby.toggleTheme")}
          >
            {xlb.mapNight ? <Sun className="size-3.5" /> : <Moon className="size-3.5" />}
            <span>{xlb.mapNight ? t("nearby.dayMode") : t("nearby.nightMode")}</span>
          </button>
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

        {draft ? (
          <div className="flex items-center gap-2 px-3 py-3">
            <span className="min-w-0 flex-1 text-xs text-muted-foreground">{t("nearby.pickHint")}</span>
            <Button
              type="button"
              size="sm"
              className="shrink-0"
              onClick={() => {
                const point = draft
                setDraft(null)
                act.setCenter(point.lat, point.lng, "map", { query: true })
              }}
            >
              <Search />
              {t("nearby.searchHere")}
            </Button>
          </div>
        ) : null}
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

      {nearby && nearby.machines.length > 0 ? (
        <GroupedList inset="edge">
          {nearby.machines.map((m) => {
            const soc = m.soc
            const low = soc !== null && soc <= 20
            const descParts: string[] = []
            descParts.push(soc !== null ? t("nearby.battery", { soc }) : t("nearby.batteryUnknown"))
            descParts.push(t("nearby.mileage", { km: m.mileage }))
            if (m.pos_age !== null) descParts.push(t("nearby.posAge", { age: fmtAge(m.pos_age) }))
            if (m.stale) descParts.push(t("nearby.stale"))
            return (
              <GroupedListItem
                key={m.user_code}
                onClick={() => act.openDetail(m.user_code)}
                icon={<Bike />}
                title={
                  <span className="flex items-center gap-1.5">
                    <span className="font-mono font-medium">{m.user_code}</span>
                    {low ? (
                      <Badge
                        variant="outline"
                        className="h-5 border-transparent bg-amber-500/15 px-1.5 text-[11px] text-amber-700 dark:text-amber-400"
                      >
                        {t("nearby.battery", { soc })}
                      </Badge>
                    ) : null}
                  </span>
                }
                description={descParts.join(" · ")}
                trailing={
                  <span
                    className={cn(
                      "font-mono text-xs tabular-nums",
                      m.distance !== null && m.distance < 150 ? "text-primary" : "text-muted-foreground"
                    )}
                  >
                    {m.distance !== null ? fmtDistance(m.distance) : "—"}
                  </span>
                }
                chevron
              />
            )
          })}
        </GroupedList>
      ) : null}

      <MachineDetailSheet
        t={t}
        locale={locale}
        xlb={xlb}
        nowMs={nowMs}
        act={act}
        onGoUse={() => goUse()}
      />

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
