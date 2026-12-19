import { useEffect, useMemo, useState, type FormEvent } from "react"
import {
  AlertTriangle,
  Bike,
  Crosshair,
  LocateFixed,
  MapPin,
  RotateCcw,
  ScanLine,
  Search,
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
import { DEFAULT_CONFIG, fmtAge, fmtDistance } from "../utils"
import { LoginView } from "../ui/common"
import { LeafletMap, type MapMarker } from "../ui/LeafletMap"
import { MachineDetailSheet } from "../ui/MachineDetailSheet"
import { ScannerOverlay } from "../ui/ScannerOverlay"

const RADIUS_OPTIONS = [500, 1000, 2000, 3000, 5000, 10000]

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
    <div className="flex flex-col gap-4" data-page="xiaoluban-nearby">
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
            zoom={15}
            markers={markers}
            polygon={polygon}
            onMarkerClick={(id) => act.openDetail(id)}
            onCenterChange={(point) => setDraft(point)}
          />
          {draft ? (
            <div className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center">
              <Crosshair className="size-9 text-primary drop-shadow-[0_1px_2px_rgba(255,255,255,0.9)]" />
            </div>
          ) : null}
          <div className="pointer-events-none absolute top-2.5 left-1/2 z-10 -translate-x-1/2">
            <Badge
              variant="secondary"
              className="h-6 gap-1 border-transparent bg-card/88 px-2 text-xs shadow-sm backdrop-blur-md"
            >
              <MapPin className="size-3" />
              {centerText}
            </Badge>
          </div>
        </div>

        <div className="flex flex-col gap-2 px-3 py-3">
          {draft ? (
            <div className="flex items-center gap-2">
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
          <div className="flex flex-wrap items-center gap-1.5">
            <Button type="button" size="sm" variant="outline" disabled={locating} onClick={locateMe}>
              <LocateFixed />
              {locating ? t("nearby.locating") : t("nearby.useMyLocation")}
            </Button>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              onClick={() => {
                setDraft(null)
                act.setCenter(DEFAULT_CONFIG.lat, DEFAULT_CONFIG.lng, "default", { query: true })
              }}
            >
              <RotateCcw />
              {t("nearby.resetCenter")}
            </Button>
          </div>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-1.5">
        <span className="mr-1 text-xs text-muted-foreground">{t("nearby.radiusLabel")}</span>
        {RADIUS_OPTIONS.map((radius) => {
          const active = xlb.config.radius === radius
          return (
            <Button
              key={radius}
              type="button"
              size="xs"
              variant={active ? "default" : "outline"}
              className="h-7 rounded-full px-2.5 text-xs"
              onClick={() => act.setRadius(radius)}
            >
              {fmtDistance(radius)}
            </Button>
          )
        })}
      </div>

      {nearby ? (
        <div className="flex flex-col gap-1.5">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <span className="text-sm font-medium">
              {t("nearby.summary", {
                radius: fmtDistance(nearby.radius),
                rideable: nearby.rideable,
                total: nearby.total,
              })}
            </span>
            {nearby.hidden > 0 ? (
              <span className="text-xs text-muted-foreground">
                {t("nearby.hiddenNote", { hidden: nearby.hidden })}
              </span>
            ) : null}
          </div>
          {nearby.expanded_from && nearby.expanded_to ? (
            <span className="text-xs text-amber-700 dark:text-amber-400">
              {t("nearby.expandedNote", {
                from: fmtDistance(nearby.expanded_from),
                to: fmtDistance(nearby.expanded_to),
              })}
            </span>
          ) : null}
          {xlb.area?.name ? (
            <span className="text-xs text-muted-foreground">{t("nearby.areaName", { name: xlb.area.name })}</span>
          ) : null}
        </div>
      ) : null}

      <div className="flex items-center justify-between gap-2">
        <h2 className="text-xs font-medium tracking-wide text-muted-foreground uppercase">
          {t("nearby.listTitle")}
        </h2>
        <span className="text-[11px] text-muted-foreground">{t("nearby.legend")}</span>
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
