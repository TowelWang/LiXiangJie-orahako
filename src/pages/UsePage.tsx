import { useState, type FormEvent } from "react"
import {
  Bell,
  Bike,
  PauseCircle,
  PlayCircle,
  Repeat,
  ScanLine,
  Search,
  Timer,
  Unlock,
} from "lucide-react"
import { toast } from "sonner"
import {
  Badge,
  Button,
  Card,
  CardContent,
  Input,
  LoadingCards,
  Separator,
  cn,
} from "@orahako/ui-primitives"
import { DEFAULT_CYCLE_MIN, MAX_CYCLE_MIN, MIN_CYCLE_MIN, RING_NEAR_THRESHOLD, computeLiveElapsed } from "../controller"
import type { XlbPageProps } from "../ui-types"
import { fmtDuration, stamp } from "../utils"
import { LoginView, UnlockIssueAlert, modeLabel, phaseLabel } from "../ui/common"
import { MachineDetailSheet } from "../ui/MachineDetailSheet"
import { ScannerOverlay } from "../ui/ScannerOverlay"

const CYCLE_OPTIONS = [3, 5, 9, 15, 30]

function clampCycle(value: number): number {
  if (!Number.isFinite(value)) return DEFAULT_CYCLE_MIN
  return Math.min(MAX_CYCLE_MIN, Math.max(MIN_CYCLE_MIN, Math.trunc(value)))
}

export function UsePage(props: XlbPageProps) {
  const { t, locale, act } = props
  const xlb = props.useXlb()
  const nowMs = props.useClock()

  const [codeInput, setCodeInput] = useState("")
  const [scanOpen, setScanOpen] = useState(false)
  const [cycleMin, setCycleMin] = useState(DEFAULT_CYCLE_MIN)
  const [holdBusy, setHoldBusy] = useState<"" | "return" | "keep">("")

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
  const occRemain = occ.active && occ.next_at > 0 ? Math.max(0, occ.next_at - nowSec) : 0
  const occElapsed = occ.active && occ.order_start_ts > 0 ? Math.max(0, nowSec - occ.order_start_ts) : 0
  const cycle = clampCycle(cycleMin)
  const code = codeInput.trim()
  const recentLogs = occ.logs.slice(-8).reverse()

  const submitQuery = (event: FormEvent) => {
    event.preventDefault()
    if (!code) {
      toast.error(t("nearby.codeRequired"))
      return
    }
    act.openDetail(code)
  }

  const startOccupyLoop = async () => {
    if (!order) return
    const res = await act.startOccupy(order.user_code, cycle, "ride")
    if (res.ok) toast.success(res.msg)
    else toast.error(res.msg)
  }

  const stopHold = async (returnBike: boolean) => {
    if (holdBusy) return
    setHoldBusy(returnBike ? "return" : "keep")
    try {
      const res = await act.stopOccupy(returnBike)
      if (res.ok) toast.success(res.msg)
      else toast.error(res.msg)
    } finally {
      setHoldBusy("")
    }
  }

  return (
    <div className="flex flex-col gap-4" data-page="xiaoluban-use">
      {xlb.unlockIssue ? (
        <UnlockIssueAlert t={t} issue={xlb.unlockIssue} onDismiss={() => act.dismissUnlockIssue()} />
      ) : null}

      {order ? (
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
                  {order.parked ? t("use.parked") : t("use.riding")}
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

            <div className="flex flex-wrap items-center gap-2">
              <Button
                type="button"
                size="lg"
                className="min-w-32 flex-1"
                disabled={xlb.returning || xlb.parkingBusy}
                onClick={() => void act.returnBike()}
              >
                {xlb.returning ? t("use.returning") : t("use.returnBike")}
              </Button>
              {order.parked ? (
                <Button
                  type="button"
                  size="lg"
                  variant="outline"
                  className="min-w-32 flex-1"
                  disabled={xlb.returning}
                  onClick={() => void act.continueRide()}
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
                  onClick={() => void act.parkOrder(cycle)}
                >
                  {xlb.parkingBusy ? t("use.parkAndHoldBusy") : t("use.parkAndHold")}
                </Button>
              )}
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

      {occ.active ? (
        <Card>
          <CardContent className="flex flex-col gap-3">
            <div className="flex items-center justify-between gap-2">
              <h2 className="flex items-center gap-1.5 text-sm font-semibold">
                <Timer className="size-4 text-primary" />
                {t("use.occupyTitle")}
              </h2>
              <Badge variant="secondary" className="h-6 gap-1.5 px-2 text-xs">
                <span className="font-mono">{occ.user_code}</span>
                <span className="text-muted-foreground">·</span>
                <span>{modeLabel(t, occ.mode)}</span>
              </Badge>
            </div>

            <div className="grid grid-cols-2 gap-2">
              <div className="flex flex-col gap-0.5 rounded-xl bg-muted/50 px-3 py-2">
                <span className="text-[11px] text-muted-foreground">{t("use.phase")}</span>
                <span className="text-sm font-medium">{phaseLabel(t, occ.phase)}</span>
              </div>
              <div className="flex flex-col gap-0.5 rounded-xl bg-muted/50 px-3 py-2">
                <span className="text-[11px] text-muted-foreground">{t("use.nextIn")}</span>
                <span className="font-mono text-sm font-medium tabular-nums">
                  {occRemain > 0 ? fmtDuration(occRemain) : "—"}
                </span>
              </div>
              <div className="flex flex-col gap-0.5 rounded-xl bg-muted/50 px-3 py-2">
                <span className="text-[11px] text-muted-foreground">{t("use.cycleElapsed")}</span>
                <span className="font-mono text-sm font-medium tabular-nums">
                  {occ.order_start_ts > 0 ? fmtDuration(occElapsed) : "—"}
                </span>
              </div>
              <div className="flex flex-col gap-0.5 rounded-xl bg-muted/50 px-3 py-2">
                <span className="text-[11px] text-muted-foreground">{t("use.cycle")}</span>
                <span className="text-sm font-medium">{t("use.cycleValueN", { n: occ.cycle })}</span>
              </div>
            </div>

            <div className="flex flex-col gap-1.5">
              <span className="text-xs font-medium text-muted-foreground">{t("use.logs")}</span>
              {recentLogs.length > 0 ? (
                <ul className="flex max-h-44 flex-col gap-1 overflow-y-auto rounded-xl bg-muted/40 p-2.5">
                  {recentLogs.map((log, index) => (
                    <li key={`${log.t}-${index}`} className="flex items-start gap-2 text-xs">
                      <span className="shrink-0 font-mono text-[11px] text-muted-foreground tabular-nums">
                        {stamp(log.t * 1000)}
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
              ) : (
                <span className="text-xs text-muted-foreground">{t("use.noLogs")}</span>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {occ.mode === "park" ? (
                <Button
                  type="button"
                  size="lg"
                  className="min-w-32 flex-1"
                  disabled={holdBusy !== ""}
                  onClick={() => void stopHold(false)}
                >
                  <PlayCircle />
                  {holdBusy === "keep" ? t("use.stopOccupyBusyKeep") : t("use.stopOccupyKeep")}
                </Button>
              ) : null}
              <Button
                type="button"
                size="lg"
                variant={occ.mode === "park" ? "outline" : "default"}
                className="min-w-32 flex-1"
                disabled={holdBusy !== ""}
                onClick={() => void stopHold(true)}
              >
                <PauseCircle />
                {holdBusy === "return" ? t("use.stopOccupyBusy") : t("use.stopOccupy")}
              </Button>
            </div>
          </CardContent>
        </Card>
      ) : order ? (
        <Card>
          <CardContent className="flex flex-col gap-3">
            <div className="flex flex-col gap-1">
              <h2 className="flex items-center gap-1.5 text-sm font-semibold">
                <Timer className="size-4 text-primary" />
                {t("use.parkTitle")}
              </h2>
              <p className="text-xs text-muted-foreground">{t("use.parkDesc")}</p>
            </div>

            <div className="flex flex-col gap-1.5">
              <span className="text-xs font-medium text-muted-foreground">{t("use.cycleLabel")}</span>
              <div className="flex flex-wrap items-center gap-1.5">
                {CYCLE_OPTIONS.map((option) => {
                  const active = cycle === option
                  return (
                    <Button
                      key={option}
                      type="button"
                      size="xs"
                      variant={active ? "default" : "outline"}
                      className="h-7 rounded-full px-2.5 text-xs"
                      onClick={() => setCycleMin(option)}
                    >
                      {t("use.cycleValue", { n: option })}
                    </Button>
                  )
                })}
              </div>
            </div>

            <Separator />

            <div className="flex flex-col gap-1">
              <h3 className="text-sm font-semibold">{t("use.occupyTitle")}</h3>
              <p className="text-xs text-muted-foreground">{t("use.occupyDesc")}</p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <Button
                type="button"
                size="lg"
                variant="outline"
                className="min-w-32 flex-1"
                disabled={xlb.parkingBusy || xlb.returning}
                onClick={() => void act.parkOrder(cycle)}
              >
                {xlb.parkingBusy ? t("use.parkAndHoldBusy") : t("use.parkAndHold")}
              </Button>
              <Button
                type="button"
                size="lg"
                className="min-w-32 flex-1"
                disabled={xlb.returning || xlb.unlocking || !order.order_no}
                onClick={() => void startOccupyLoop()}
              >
                <Repeat />
                {t("use.startOccupy")}
              </Button>
            </div>
            <p className="text-[11px] text-muted-foreground">
              {t("use.parkSuccessHint", { n: cycle })}
            </p>
          </CardContent>
        </Card>
      ) : null}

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
