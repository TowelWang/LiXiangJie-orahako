import { useEffect } from "react"
import { AlertTriangle, Bike, Route } from "lucide-react"
import {
  Alert,
  AlertDescription,
  Button,
  EmptyState,
  GroupedList,
  GroupedListItem,
  LoadingCards,
  ResponsiveModal,
  ResponsiveModalBody,
  ResponsiveModalContent,
  ResponsiveModalDescription,
  ResponsiveModalFooter,
  ResponsiveModalHeader,
  ResponsiveModalTitle,
  Spinner,
  cn,
} from "@orahako/ui-primitives"
import type { XlbController, XlbState } from "../controller"
import type { XlbPageProps, XlbTranslate } from "../ui-types"
import { fmtDuration, gcj2wgs, money } from "../utils"
import { LoginView } from "../ui/common"
import { LeafletMap } from "../ui/LeafletMap"

type T = XlbTranslate["t"]

function RideDetailSheet({
  t,
  xlb,
  act,
  goUse,
  night,
}: XlbTranslate & { xlb: XlbState; act: XlbController; goUse: (code?: string) => void; night: boolean }) {
  const rec = xlb.detailRecord
  const track = xlb.track
  const open = Boolean(rec.orderNo)
  const d = rec.data

  const firstPoint = track.data?.points[0]
  const trackCenter = firstPoint
    ? (() => {
        const c = track.data?.gcj ? gcj2wgs(firstPoint[0], firstPoint[1]) : firstPoint
        return { lat: c[0], lng: c[1] }
      })()
    : null

  const moneyRows: { label: string; value: string; tone?: "green" | "normal" | "strong" }[] = []
  if (d) {
    if (Number(d.cycling_money)) moneyRows.push({ label: t("history.cyclingMoney"), value: `¥${money(d.cycling_money)}` })
    if (Number(d.parking_fee)) moneyRows.push({ label: t("history.parkingFee"), value: `¥${money(d.parking_fee)}` })
    if (Number(d.fine)) moneyRows.push({ label: t("history.fine"), value: `¥${money(d.fine)}` })
    if (Number(d.card_cut)) moneyRows.push({ label: t("history.cardCut"), value: `-¥${money(d.card_cut)}`, tone: "green" })
    if (Number(d.gift_cut)) moneyRows.push({ label: t("history.giftCut"), value: `-¥${money(d.gift_cut)}`, tone: "green" })
    moneyRows.push({ label: t("history.payMoney"), value: `¥${money(d.pay_money)}`, tone: "strong" })
    if (d.ride_card) moneyRows.push({ label: t("history.rideCard"), value: d.ride_card })
    if (d.pay_time) moneyRows.push({ label: t("history.payTime"), value: d.pay_time })
  }

  return (
    <ResponsiveModal
      open={open}
      onOpenChange={(next) => {
        if (!next) act.closeRideDetail()
      }}
    >
      <ResponsiveModalContent className="sm:max-w-lg">
        <ResponsiveModalHeader>
          <ResponsiveModalTitle>{t("history.detailTitle")}</ResponsiveModalTitle>
          <ResponsiveModalDescription>
            {d ? `${d.start_time || "—"} ~ ${d.end_time || "—"}` : rec.orderNo}
          </ResponsiveModalDescription>
        </ResponsiveModalHeader>

        <ResponsiveModalBody className="flex flex-col gap-3.5">
          {rec.loading && !d ? (
            <div className="flex items-center justify-center gap-2 py-8 text-sm text-muted-foreground">
              <Spinner />
              <span>{t("history.detailLoading")}</span>
            </div>
          ) : null}

          {!rec.loading && rec.error && !d ? (
            <Alert variant="destructive">
              <AlertTriangle />
              <AlertDescription className="flex flex-col gap-2">
                <span>
                  {t("history.detailError")}：{rec.error}
                </span>
                <div>
                  <Button type="button" size="sm" variant="outline" onClick={() => void act.loadRideDetail(rec.orderNo)}>
                    {t("common.retry")}
                  </Button>
                </div>
              </AlertDescription>
            </Alert>
          ) : null}

          {d ? (
            <>
              <div className="grid grid-cols-3 gap-2">
                <div className="flex flex-col items-center gap-0.5 rounded-xl bg-muted/50 px-2 py-2.5">
                  <span className="font-mono text-base font-semibold tabular-nums">{fmtDuration(d.duration)}</span>
                  <span className="text-[11px] text-muted-foreground">{t("history.durationLabel")}</span>
                </div>
                <div className="flex flex-col items-center gap-0.5 rounded-xl bg-muted/50 px-2 py-2.5">
                  <span className="font-mono text-base font-semibold tabular-nums">{d.mileage} km</span>
                  <span className="text-[11px] text-muted-foreground">{t("history.mileageLabel")}</span>
                </div>
                <div className="flex flex-col items-center gap-0.5 rounded-xl bg-muted/50 px-2 py-2.5">
                  <span className="font-mono text-base font-semibold tabular-nums">¥{money(d.pay_money)}</span>
                  <span className="text-[11px] text-muted-foreground">{t("history.payMoney")}</span>
                </div>
              </div>

              {track.loading ? (
                <div className="flex items-center gap-2 text-xs text-muted-foreground">
                  <Spinner />
                  <span>{t("history.trackLoading")}</span>
                </div>
              ) : track.data && track.data.points.length > 0 && trackCenter ? (
                <div className="flex flex-col gap-1.5">
                  <div className="flex flex-wrap items-center justify-between gap-x-2 text-xs">
                    <span className="flex items-center gap-1 font-medium text-muted-foreground">
                      <Route className="size-3.5" />
                      {t("history.track")}
                    </span>
                    <span className="text-[11px] text-muted-foreground">
                      {t("history.trackSummary", {
                        n: track.data.count,
                        from: track.data.first_t ? String(track.data.first_t).slice(11, 16) || "—" : "—",
                        to: track.data.last_t ? String(track.data.last_t).slice(11, 16) || "—" : "—",
                      })}
                    </span>
                  </div>
                  <div className="h-56 w-full overflow-hidden rounded-2xl ring-1 ring-foreground/[0.06]">
                    <LeafletMap
                      center={trackCenter}
                      zoom={15}
                      night={night}
                      track={{ points: track.data.points, gcj: track.data.gcj }}
                    />
                  </div>
                </div>
              ) : (
                <p className="text-xs text-muted-foreground">{t("history.trackEmpty")}</p>
              )}

              <GroupedList inset="edge">
                <GroupedListItem
                  title={t("history.bikeLabel")}
                  trailing={<span className="font-mono text-sm">{d.user_code || "—"}</span>}
                />
                <GroupedListItem
                  title={t("history.orderNo")}
                  trailing={<span className="max-w-40 truncate font-mono text-xs sm:max-w-56">{d.order_no || "—"}</span>}
                />
                <GroupedListItem title={t("history.startTime")} trailing={d.start_time || "—"} />
                <GroupedListItem title={t("history.endTime")} trailing={d.end_time || "—"} />
                {d.borrow_station || d.borrow_address ? (
                  <GroupedListItem
                    title={t("history.borrowStation")}
                    description={d.borrow_address || undefined}
                    trailing={<span className="max-w-36 truncate text-xs sm:max-w-52">{d.borrow_station || "—"}</span>}
                  />
                ) : null}
                {d.return_station || d.return_address ? (
                  <GroupedListItem
                    title={t("history.returnStation")}
                    description={d.return_address || undefined}
                    trailing={<span className="max-w-36 truncate text-xs sm:max-w-52">{d.return_station || "—"}</span>}
                  />
                ) : null}
                {d.rule_name ? <GroupedListItem title={t("history.ruleName")} trailing={d.rule_name} /> : null}
              </GroupedList>

              {moneyRows.length > 0 ? (
                <div className="flex flex-col gap-1 rounded-xl bg-muted/45 px-3 py-2.5">
                  {moneyRows.map((row) => (
                    <div key={row.label} className="flex items-center justify-between gap-2 text-xs">
                      <span className="text-muted-foreground">{row.label}</span>
                      <span
                        className={cn(
                          "min-w-0 truncate text-right",
                          row.tone === "green" && "text-emerald-600 dark:text-emerald-400",
                          row.tone === "strong" && "text-sm font-semibold text-foreground"
                        )}
                      >
                        {row.value}
                      </span>
                    </div>
                  ))}
                </div>
              ) : null}

              {d.billing_detail ? (
                <div className="rounded-xl bg-muted/45 p-3">
                  <p className="mb-1 text-xs font-medium text-foreground">{t("history.billing")}</p>
                  <p className="text-xs break-words whitespace-pre-wrap text-muted-foreground">{d.billing_detail}</p>
                </div>
              ) : null}
            </>
          ) : null}
        </ResponsiveModalBody>

        <ResponsiveModalFooter>
          <Button type="button" variant="outline" onClick={() => act.closeRideDetail()}>
            {t("common.close")}
          </Button>
          {d && d.user_code ? (
            <Button
              type="button"
              onClick={() => {
                const code = d.user_code
                act.closeRideDetail()
                goUse(code)
              }}
            >
              {t("history.rideAgain")}
            </Button>
          ) : null}
        </ResponsiveModalFooter>
      </ResponsiveModalContent>
    </ResponsiveModal>
  )
}

export function HistoryPage(props: XlbPageProps) {
  const { t, locale, act, goUse } = props
  const xlb = props.useXlb()
  const night = props.useAppearance().isDark
  const h = xlb.history

  const loggedIn = xlb.loggedIn
  const loaded = h.loaded
  const loading = h.loading

  useEffect(() => {
    if (loggedIn && !loaded && !loading) {
      void act.loadHistory(true)
    }
  }, [loggedIn, loaded, loading, act])

  if (!xlb.hydrated) return <LoadingCards count={3} />
  if (!xlb.loggedIn) {
    return <LoginView t={t} locale={locale} act={act} busy={xlb.loginBusy} error={xlb.loginError} />
  }

  const canMore = h.rows.length < h.total

  return (
    <div className="flex flex-col gap-4" data-page="lixiangjie-history">
      <div className="flex items-baseline justify-between gap-2">
        <h2 className="text-sm font-semibold">{t("history.title")}</h2>
        {h.loaded ? (
          <span className="text-xs text-muted-foreground">{t("history.total", { total: h.total })}</span>
        ) : null}
      </div>

      {h.loading && h.rows.length === 0 ? (
        <div className="flex items-center justify-center gap-2 py-8 text-sm text-muted-foreground">
          <Spinner />
          <span>{t("common.loading")}</span>
        </div>
      ) : null}

      {!h.loading && h.error && h.rows.length === 0 ? (
        <Alert variant="destructive">
          <AlertTriangle />
          <AlertDescription className="flex items-center justify-between gap-2">
            <span>
              {t("history.loadError")}：{h.error}
            </span>
            <Button type="button" size="sm" variant="outline" className="shrink-0" onClick={() => void act.loadHistory(true)}>
              {t("common.retry")}
            </Button>
          </AlertDescription>
        </Alert>
      ) : null}

      {h.loaded && h.rows.length === 0 && !h.error ? (
        <EmptyState icon={<Bike />} title={t("history.empty")} description={t("history.emptyDesc")} />
      ) : null}

      {h.rows.length > 0 ? (
        <GroupedList inset="edge">
          {h.rows.map((row, index) => {
            const paid = Number(row.money) > 0
            const meta = [fmtDuration(row.duration), `${row.mileage} km`, row.user_code].filter(Boolean).join(" · ")
            return (
              <GroupedListItem
                key={row.order_no || `${row.start_time}-${index}`}
                onClick={() => act.loadRideDetail(row.order_no)}
                icon={<Bike />}
                title={row.start_time || "—"}
                description={<span className="font-mono">{meta}</span>}
                trailing={
                  <span
                    className={cn(
                      "font-mono text-sm font-medium tabular-nums",
                      paid ? "text-foreground" : "text-emerald-600 dark:text-emerald-400"
                    )}
                  >
                    {paid ? `¥${money(row.money)}` : t("history.free")}
                  </span>
                }
                chevron
              />
            )
          })}
        </GroupedList>
      ) : null}

      {h.rows.length > 0 && canMore ? (
        <Button
          type="button"
          variant="outline"
          size="lg"
          disabled={h.loading}
          onClick={() => void act.loadMoreHistory()}
        >
          {h.loading ? t("history.loadingMore") : t("history.loadMore")}
        </Button>
      ) : null}

      {h.rows.length > 0 && !canMore && !h.loading ? (
        <p className="text-center text-xs text-muted-foreground">{t("history.noMore")}</p>
      ) : null}

      <RideDetailSheet t={t} locale={locale} xlb={xlb} act={act} goUse={goUse} night={night} />
    </div>
  )
}
