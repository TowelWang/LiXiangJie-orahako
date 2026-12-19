import { useMemo, useState } from "react"
import { AlertTriangle, BatteryMedium, Bell, MapPin, RefreshCw, ShieldCheck } from "lucide-react"
import {
  Alert,
  AlertDescription,
  Badge,
  Button,
  GroupedList,
  GroupedListItem,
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
import { computeLiveElapsed } from "../controller"
import type { MachineDetail } from "../types"
import type { XlbTranslate } from "../ui-types"
import { fmtAge, fmtDistance, fmtDuration, parseDt } from "../utils"
import { StepList, phaseLabel } from "./common"

type T = XlbTranslate["t"]

function num(value: unknown): number | null {
  if (value === null || value === undefined || value === "") return null
  const n = Number(value)
  return Number.isFinite(n) ? n : null
}

function resolvedLabel(t: T, by: string): string {
  switch (by) {
    case "direct":
      return t("machine.resolvedDirect")
    case "support":
      return t("machine.resolvedSupport")
    case "nearby":
      return t("machine.resolvedNearby")
    default:
      return t("machine.resolvedAsIs")
  }
}

function statusPill(t: T, detail: MachineDetail): { label: string; className: string } {
  const st = detail.status
  if (detail.riding) {
    return detail.park && detail.park.parked
      ? {
          label: t("machine.statusMineParked"),
          className: "border-transparent bg-amber-500/15 text-amber-700 dark:bg-amber-500/20 dark:text-amber-400",
        }
      : {
          label: t("machine.statusMine"),
          className:
            "border-transparent bg-emerald-500/15 text-emerald-700 dark:bg-emerald-500/20 dark:text-emerald-400",
        }
  }
  if (st.isBorrow) {
    return { label: t("machine.statusOther"), className: "border-transparent bg-muted text-muted-foreground" }
  }
  if (st.forbidden) {
    return { label: t("machine.statusForbidden"), className: "border-transparent bg-destructive/12 text-destructive" }
  }
  if (st.inGeo === false) {
    return {
      label: t("machine.statusOutArea"),
      className: "border-transparent bg-amber-500/15 text-amber-700 dark:bg-amber-500/20 dark:text-amber-400",
    }
  }
  return {
    label: t("machine.statusAvailable"),
    className: "border-transparent bg-emerald-500/15 text-emerald-700 dark:bg-emerald-500/20 dark:text-emerald-400",
  }
}

export interface MachineDetailSheetProps extends XlbTranslate {
  xlb: XlbState
  nowMs: number
  act: XlbController
  onGoUse?: () => void
  showGoUse?: boolean
}

/** 车辆详情弹层：附近页与用车页共用 */
export function MachineDetailSheet({
  t,
  xlb,
  nowMs,
  act,
  onGoUse,
  showGoUse = true,
}: MachineDetailSheetProps) {
  const open = Boolean(xlb.detailCode)
  const [ringing, setRinging] = useState(false)
  const detail = xlb.detail
  const code = detail?.user_code || xlb.detailCode

  const status = detail ? detail.status : {}
  const soc = detail ? num(status.socPercent) : null
  const range = detail ? num(status.surplusMileage) : null
  const posTs = detail ? parseDt(status.posDt) : null
  const posAge = posTs !== null ? Math.max(0, Math.floor(nowMs / 1000) - posTs) : null

  const liveSec =
    detail && xlb.order && String(xlb.order.user_code) === detail.user_code
      ? computeLiveElapsed(xlb, nowMs)
      : Number(detail?.order?.elapsed || 0)

  const rawRows = useMemo(() => {
    if (!detail) return []
    const out: { key: string; value: string }[] = []
    const push = (source: Record<string, unknown> | null | undefined) => {
      if (!source) return
      for (const [key, value] of Object.entries(source)) {
        if (value === null || value === undefined) continue
        if (typeof value === "object") continue
        out.push({ key, value: String(value) })
      }
    }
    push(detail.status)
    push(detail.fee)
    return out
  }, [detail])

  const pill = detail ? statusPill(t, detail) : null
  const blockedByOther = Boolean(detail && xlb.order && xlb.order.user_code !== detail.user_code)
  const ringingNow = ringing

  const handleRing = async (userCode: string, machineNo: string) => {
    if (ringingNow) return
    setRinging(true)
    try {
      await act.ringCode(userCode, machineNo)
    } finally {
      setRinging(false)
    }
  }

  const handleGoUse = () => {
    act.clearDetail()
    onGoUse?.()
  }

  return (
    <ResponsiveModal
      open={open}
      onOpenChange={(next) => {
        if (!next) act.clearDetail()
      }}
    >
      <ResponsiveModalContent className="sm:max-w-md">
        <ResponsiveModalHeader>
          <ResponsiveModalTitle>{code ? t("machine.title", { code }) : t("nearby.queryTitle")}</ResponsiveModalTitle>
          <ResponsiveModalDescription>
            {detail
              ? `${t("machine.resolvedBy", { by: resolvedLabel(t, detail.resolved_by) })} · ${
                  detail.distance !== null ? t("machine.distance", { dist: fmtDistance(detail.distance) }) : t("machine.distanceUnknown")
                }`
              : t("machine.loading")}
          </ResponsiveModalDescription>
        </ResponsiveModalHeader>

        <ResponsiveModalBody className="flex flex-col gap-3.5">
          {xlb.detailLoading && !detail ? (
            <div className="flex items-center justify-center gap-2 py-8 text-sm text-muted-foreground">
              <Spinner />
              <span>{t("machine.loading")}</span>
            </div>
          ) : null}

          {!xlb.detailLoading && xlb.detailError && !detail ? (
            <Alert variant="destructive">
              <AlertTriangle />
              <AlertDescription className="flex flex-col gap-2">
                <span>{xlb.detailError}</span>
                <div>
                  <Button type="button" size="sm" variant="outline" onClick={() => void act.fetchDetail(false)}>
                    <RefreshCw />
                    {t("machine.retry")}
                  </Button>
                </div>
              </AlertDescription>
            </Alert>
          ) : null}

          {detail && pill ? (
            <>
              <div className="flex flex-wrap items-center gap-2">
                <Badge variant="outline" className={cn("h-6 px-2 text-xs font-medium", pill.className)}>
                  {pill.label}
                </Badge>
                {detail.park && detail.park.parked && !detail.riding ? (
                  <Badge variant="outline" className="h-6 px-2 text-xs">
                    {t("machine.parked")}
                  </Badge>
                ) : null}
                {xlb.occupy.active && xlb.occupy.user_code === detail.user_code ? (
                  <Badge variant="outline" className="h-6 px-2 text-xs">
                    {t("machine.occupyActive", { phase: phaseLabel(t, xlb.occupy.phase) })}
                  </Badge>
                ) : null}
                <span className="ml-auto text-xs text-muted-foreground">
                  {t("machine.resolvedBy", { by: resolvedLabel(t, detail.resolved_by) })}
                </span>
              </div>

              <div className="grid grid-cols-3 gap-2">
                <div className="flex flex-col items-center gap-0.5 rounded-xl bg-muted/50 px-2 py-2.5">
                  <span className="flex items-center gap-1 text-sm font-semibold">
                    <BatteryMedium className="size-3.5 text-muted-foreground" />
                    {soc !== null ? t("machine.socValue", { soc }) : t("machine.socUnknown")}
                  </span>
                  <span className="text-[11px] text-muted-foreground">{t("machine.soc")}</span>
                </div>
                <div className="flex flex-col items-center gap-0.5 rounded-xl bg-muted/50 px-2 py-2.5">
                  <span className="text-sm font-semibold">{range !== null ? `${range} km` : "—"}</span>
                  <span className="text-[11px] text-muted-foreground">{t("machine.mileage")}</span>
                </div>
                <div className="flex flex-col items-center gap-0.5 rounded-xl bg-muted/50 px-2 py-2.5">
                  <span className="text-sm font-semibold">
                    {detail.distance !== null ? fmtDistance(detail.distance) : "—"}
                  </span>
                  <span className="text-[11px] text-muted-foreground">{t("machine.distanceLabel")}</span>
                </div>
              </div>

              <GroupedList inset="edge">
                <GroupedListItem
                  icon={<MapPin />}
                  title={t("machine.posTime")}
                  description={
                    status.posDt
                      ? `${String(status.posDt).slice(0, 16)}${posAge !== null ? ` · ${fmtAge(posAge)}` : ""}`
                      : t("common.unknown")
                  }
                  trailing={
                    posAge !== null && posAge > 6 * 3600 ? (
                      <Badge variant="outline" className="h-5 border-transparent bg-amber-500/15 px-1.5 text-[11px] text-amber-700 dark:text-amber-400">
                        {t("nearby.stale")}
                      </Badge>
                    ) : undefined
                  }
                />
                <GroupedListItem
                  icon={<ShieldCheck />}
                  title={t("machine.fee")}
                  description={detail.fee_text || t("machine.feeUnknown")}
                />
              </GroupedList>

              {detail.riding && detail.order ? (
                <div className="flex flex-col gap-2.5 rounded-xl bg-primary/8 p-3 ring-1 ring-primary/15">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-sm font-medium">
                      {detail.park && detail.park.parked ? t("machine.parked") : t("machine.riding")}
                    </span>
                    <span className="font-mono text-lg font-semibold tabular-nums">{fmtDuration(liveSec)}</span>
                  </div>
                  <div className="truncate text-xs text-muted-foreground">
                    {detail.order.order_no
                      ? `${t("use.orderNo")} ${detail.order.order_no}`
                      : t("use.orderPending")}
                  </div>
                  <div className="flex gap-2">
                    {detail.park && detail.park.parked ? (
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        className="flex-1"
                        disabled={xlb.returning}
                        onClick={() => void act.continueRide()}
                      >
                        {t("machine.continueRide")}
                      </Button>
                    ) : (
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        className="flex-1"
                        disabled={xlb.parkingBusy}
                        onClick={() => void act.parkOrder()}
                      >
                        {xlb.parkingBusy ? t("machine.parking") : t("machine.park")}
                      </Button>
                    )}
                    <Button
                      type="button"
                      size="sm"
                      className="flex-1"
                      disabled={xlb.returning}
                      onClick={() => void act.returnBike()}
                    >
                      {xlb.returning ? t("machine.returning") : t("machine.returnBike")}
                    </Button>
                  </div>
                </div>
              ) : (
                <div className="flex flex-col gap-2">
                  {blockedByOther ? (
                    <p className="text-xs text-amber-700 dark:text-amber-400">
                      {t("machine.ridingOther", { code: xlb.order?.user_code || "" })}
                    </p>
                  ) : null}
                  <div className="flex gap-2">
                    <Button
                      type="button"
                      variant="outline"
                      className="flex-1"
                      disabled={ringingNow}
                      onClick={() => void handleRing(detail.user_code, detail.machine_no)}
                    >
                      <Bell />
                      {t("machine.ring")}
                    </Button>
                    <Button
                      type="button"
                      className="flex-1"
                      disabled={xlb.unlocking || blockedByOther}
                      onClick={() => void act.unlock(detail.user_code)}
                    >
                      {xlb.unlocking ? t("machine.unlocking") : t("machine.unlock")}
                    </Button>
                  </div>
                  <p className="text-[11px] text-muted-foreground">{t("machine.oddHint")}</p>
                </div>
              )}

              {xlb.detailSteps && xlb.detailSteps.length > 0 ? (
                <div className="rounded-xl bg-muted/45 p-3">
                  <StepList t={t} steps={xlb.detailSteps} />
                </div>
              ) : null}

              <div className="flex flex-col gap-1.5">
                <button
                  type="button"
                  className="self-start text-xs font-medium text-primary"
                  onClick={() => act.toggleDetailFields()}
                >
                  {xlb.detailFieldsOpen ? t("machine.rawHide") : t("machine.rawShow")}
                </button>
                {xlb.detailFieldsOpen ? (
                  rawRows.length > 0 ? (
                    <div className="grid grid-cols-1 gap-1 sm:grid-cols-2">
                      {rawRows.map((row) => (
                        <div
                          key={row.key}
                          className="flex items-center justify-between gap-2 rounded-lg bg-muted/40 px-2 py-1 text-[11px]"
                        >
                          <span className="shrink-0 text-muted-foreground">{row.key}</span>
                          <span className="truncate font-mono" title={row.value}>
                            {row.value}
                          </span>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <p className="text-xs text-muted-foreground">{t("machine.noRaw")}</p>
                  )
                ) : null}
              </div>
            </>
          ) : null}
        </ResponsiveModalBody>

        <ResponsiveModalFooter>
          <Button type="button" variant="outline" onClick={() => act.clearDetail()}>
            {t("common.close")}
          </Button>
          {showGoUse ? (
            <Button type="button" onClick={handleGoUse}>
              {t("machine.goUse")}
            </Button>
          ) : null}
        </ResponsiveModalFooter>
      </ResponsiveModalContent>
    </ResponsiveModal>
  )
}
