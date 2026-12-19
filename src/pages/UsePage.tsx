import { useState, type FormEvent } from "react"
import { Bell, Bike, ScanLine, Search, Unlock } from "lucide-react"
import { toast } from "sonner"
import {
  Badge,
  Button,
  Card,
  CardContent,
  Input,
  LoadingCards,
  cn,
} from "@orahako/ui-primitives"
import { DEFAULT_CYCLE_MIN, RING_NEAR_THRESHOLD, computeLiveElapsed } from "../controller"
import type { XlbPageProps } from "../ui-types"
import { fmtDuration, timeOfDay } from "../utils"
import { LoginView, UnlockIssueAlert, phaseLabel } from "../ui/common"
import { MachineDetailSheet } from "../ui/MachineDetailSheet"
import { ScannerOverlay } from "../ui/ScannerOverlay"

export function UsePage(props: XlbPageProps) {
  const { t, locale, act } = props
  const xlb = props.useXlb()
  const nowMs = props.useClock()

  const [codeInput, setCodeInput] = useState("")
  const [scanOpen, setScanOpen] = useState(false)
  const [holdBusy, setHoldBusy] = useState<"" | "keep" | "return">("")

  if (!xlb.hydrated) return <LoadingCards count={3} />
  if (!xlb.loggedIn) {
    return <LoginView t={t} locale={locale} act={act} busy={xlb.loginBusy} error={xlb.loginError} />
  }

  const order = xlb.order
  const occ = xlb.occupy
  const elapsed = order ? computeLiveElapsed(xlb, nowMs) : 0
  const ringMuted = xlb.ringMuteUntil > nowMs
  const nearRing = Boolean(order && elapsed >= RING_NEAR_THRESHOLD)
  const nowSec = Math.floor(nowMs / 1000)
  const cycleMin = Math.max(1, Number(occ.cycle_minutes) || DEFAULT_CYCLE_MIN)
  const cycleSec = cycleMin * 60
  const remainSec = occ.active && occ.next_at > 0 ? Math.max(0, occ.next_at - nowSec) : 0
  const progress = occ.active ? Math.min(100, Math.max(0, (1 - remainSec / cycleSec) * 100)) : 0
  const inCycle = occ.order_start_ts > 0 ? Math.max(0, nowSec - occ.order_start_ts) : 0
  const lastedMin = Math.floor((Number(occ.cycle || 0) * cycleSec + inCycle) / 60)
  const round = Number(occ.cycle || 0) + 1
  const code = codeInput.trim()
  const recentLogs = occ.logs.slice(-5)

  const submitQuery = (event: FormEvent) => {
    event.preventDefault()
    if (!code) {
      toast.error(t("nearby.codeRequired"))
      return
    }
    act.openDetail(code)
  }

  // 继续骑行（解除临时停车）与还车：循环激活时都先停循环，按钮期间防重复点击
  const continueRide = async () => {
    if (holdBusy) return
    setHoldBusy("keep")
    try {
      await act.continueRide()
    } finally {
      setHoldBusy("")
    }
  }

  const returnBike = async () => {
    if (holdBusy) return
    setHoldBusy("return")
    try {
      await act.returnBike()
    } finally {
      setHoldBusy("")
    }
  }

  return (
    <div className="flex flex-col gap-4" data-page="lixiangjie-use">
      {xlb.unlockIssue ? (
        <UnlockIssueAlert t={t} issue={xlb.unlockIssue} onDismiss={() => act.dismissUnlockIssue()} />
      ) : null}

      {occ.active ? (
        /* 临时停车保号面板：沿用原版排版 —— 轮次 + 到点倒计时、进度条、周期统计、当前阶段、最近 5 条日志、继续骑行 / 还车 */
        <Card className="border-0 ring-2 ring-primary/25">
          <CardContent className="flex flex-col gap-3">
            <div className="flex items-center justify-between gap-2">
              <span className="flex min-w-0 items-center gap-1.5 text-sm font-semibold">
                <span className="inline-block size-2 shrink-0 animate-pulse rounded-full bg-emerald-500" />
                <span className="truncate">
                  {occ.mode === "park"
                    ? t("use.occupyRound", { n: round })
                    : t("use.occupyRoundRide", { n: round })}
                </span>
              </span>
              <span className="shrink-0 font-mono text-sm font-semibold tabular-nums text-foreground/90">
                {remainSec > 0
                  ? t("use.returnIn", { time: fmtDuration(remainSec) })
                  : t("use.returning")}
              </span>
            </div>

            <div className="h-1.5 w-full overflow-hidden rounded-full bg-muted">
              <div
                className="h-full rounded-full bg-primary transition-[width] duration-500"
                style={{ width: `${progress.toFixed(1)}%` }}
              />
            </div>

            <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-0.5 text-xs text-muted-foreground">
              <span>{t("use.cyclePerRound", { n: cycleMin })}</span>
              <span>{t("use.lastedMin", { n: lastedMin })}</span>
            </div>

            <div className="text-xs text-muted-foreground">
              {t("use.currentPhase", { phase: phaseLabel(t, occ.phase) })}
              {occ.last_error ? <span className="text-destructive"> · {occ.last_error}</span> : null}
            </div>

            {recentLogs.length > 0 ? (
              <ul className="flex flex-col gap-1 rounded-xl bg-muted/40 p-2.5">
                {recentLogs.map((log, index) => (
                  <li key={`${log.t}-${index}`} className="flex items-start gap-2 text-xs">
                    <span className="shrink-0 font-mono text-[11px] text-muted-foreground tabular-nums">
                      {timeOfDay(log.t)}
                    </span>
                    <span
                      className={cn(
                        "min-w-0 flex-1 break-words",
                        log.ok ? "text-foreground/90" : "text-destructive"
                      )}
                    >
                      {log.text}
                    </span>
                  </li>
                ))}
              </ul>
            ) : null}

            <div className="flex items-center gap-2">
              <Button
                type="button"
                size="lg"
                className="min-w-32 flex-1"
                disabled={holdBusy !== "" || xlb.returning}
                onClick={() => void continueRide()}
              >
                {t("use.continueRide")}
              </Button>
              <Button
                type="button"
                size="lg"
                variant="destructive"
                className="min-w-32 flex-1"
                disabled={holdBusy !== "" || xlb.returning}
                onClick={() => void returnBike()}
              >
                {holdBusy === "return" || xlb.returning ? t("use.returning") : t("use.returnBike")}
              </Button>
            </div>
          </CardContent>
        </Card>
      ) : order ? (
        /* 当前订单卡片：骑行中给「临时停车 / 还车」，已临时停车给「继续骑行 / 还车」 */
        <Card
          className={cn(
            "border-0",
            order.parked ? "ring-2 ring-amber-500/35" : "ring-2 ring-primary/25"
          )}
        >
          <CardContent className="flex flex-col gap-3">
            <div className="flex items-start justify-between gap-3">
              <div className="flex min-w-0 flex-col gap-0.5">
                <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
                  <span
                    className={cn(
                      "inline-block size-1.5 rounded-full",
                      order.parked ? "bg-amber-500" : "bg-primary"
                    )}
                  />
                  {order.parked ? t("use.parkedBilling") : t("use.currentOrder")}
                </span>
                <span className="font-mono text-3xl font-semibold tabular-nums">{fmtDuration(elapsed)}</span>
              </div>
              <Badge
                variant="outline"
                className={cn(
                  "h-7 shrink-0 px-2.5 font-mono text-sm",
                  order.parked
                    ? "border-transparent bg-amber-500/15 text-amber-700 dark:text-amber-400"
                    : "border-transparent bg-primary/10 text-primary"
                )}
              >
                <Bike className="size-3.5" />
                {order.user_code}
              </Badge>
            </div>

            <div className="truncate text-xs text-muted-foreground">
              {t("use.orderNo")}：{order.order_no || t("use.orderPending")}
            </div>

            <div className="flex items-center gap-2">
              {order.parked ? (
                <Button
                  type="button"
                  size="lg"
                  variant="outline"
                  className="min-w-32 flex-1"
                  disabled={xlb.returning || xlb.parkingBusy}
                  onClick={() => void continueRide()}
                >
                  {t("use.continueRide")}
                </Button>
              ) : (
                <Button
                  type="button"
                  size="lg"
                  variant="outline"
                  className="min-w-32 flex-1"
                  disabled={xlb.parkingBusy || xlb.returning}
                  onClick={() => void act.parkOrder(DEFAULT_CYCLE_MIN)}
                >
                  {xlb.parkingBusy ? t("use.parkingBusy") : t("use.park")}
                </Button>
              )}
              <Button
                type="button"
                size="lg"
                variant="destructive"
                className="min-w-32 flex-1"
                disabled={xlb.returning || xlb.parkingBusy}
                onClick={() => void returnBike()}
              >
                {xlb.returning ? t("use.returning") : t("use.returnBike")}
              </Button>
            </div>

            {nearRing || ringMuted ? (
              <div className="flex items-center justify-between gap-2 rounded-xl bg-muted/50 px-3 py-2 text-xs">
                <span className="flex min-w-0 items-center gap-1.5 text-muted-foreground">
                  <Bell className="size-3.5 shrink-0" />
                  <span className="truncate">{ringMuted ? t("rings.muted") : t("use.autoRingOn")}</span>
                </span>
                <Button type="button" size="xs" variant="outline" className="shrink-0" onClick={() => act.toggleRingMute()}>
                  {ringMuted ? t("use.unmuteRing") : t("use.muteRing")}
                </Button>
              </div>
            ) : null}
          </CardContent>
        </Card>
      ) : (
        <div className="flex items-start gap-2 rounded-xl bg-muted/45 p-3 text-xs text-muted-foreground">
          <Bike className="mt-0.5 size-4 shrink-0" />
          <div className="flex min-w-0 flex-col gap-0.5">
            <span className="text-sm font-medium text-foreground">{t("use.noOrder")}</span>
            <span>{t("use.noOrderDesc")}</span>
          </div>
        </div>
      )}

      <Card>
        <CardContent className="flex flex-col gap-3">
          <h2 className="flex items-center gap-1.5 text-sm font-semibold">
            <ScanLine className="size-4 text-primary" />
            {t("use.sectionScan")}
          </h2>
          <form className="flex flex-col gap-2.5" onSubmit={submitQuery}>
            <Input
              value={codeInput}
              onChange={(event) => setCodeInput(event.target.value)}
              placeholder={t("use.codePlaceholder")}
              inputMode="numeric"
              autoComplete="off"
              autoCapitalize="off"
              spellCheck={false}
              className="h-10 font-mono"
              aria-label={t("use.codePlaceholder")}
            />
            <div className="flex items-center gap-2">
              <Button type="button" size="lg" variant="outline" className="min-w-0 flex-1 px-2" onClick={() => setScanOpen(true)}>
                <ScanLine />
                {t("use.scan")}
              </Button>
              <Button type="submit" size="lg" variant="outline" className="min-w-0 flex-1 px-2" disabled={!code}>
                <Search />
                {t("use.query")}
              </Button>
              <Button
                type="button"
                size="lg"
                className="min-w-0 flex-1 px-2"
                disabled={!code || xlb.unlocking}
                onClick={() => void act.unlock(code)}
              >
                <Unlock />
                {xlb.unlocking ? t("machine.unlocking") : t("use.unlock")}
              </Button>
            </div>
          </form>
        </CardContent>
      </Card>

      <MachineDetailSheet
        t={t}
        locale={locale}
        xlb={xlb}
        nowMs={nowMs}
        act={act}
        showGoUse={false}
      />

      {scanOpen ? (
        <ScannerOverlay
          t={t}
          locale={locale}
          onClose={() => setScanOpen(false)}
          onCode={(codeValue) => {
            setCodeInput(codeValue)
            act.openDetail(codeValue)
          }}
        />
      ) : null}
    </div>
  )
}
