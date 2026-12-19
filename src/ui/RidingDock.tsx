import { Badge, Button } from "@orahako/ui-primitives"
import { computeLiveElapsed, RING_NEAR_THRESHOLD } from "../controller"
import type { XlbPageProps } from "../ui-types"
import { fmtDuration } from "../utils"
import { modeLabel, phaseLabel } from "./common"

/** 全局骑行条：注册到 shell.dock，有订单或保号循环时出现 */
export function RidingDock(props: XlbPageProps) {
  const { t, act } = props
  const xlb = props.useXlb()
  const nowMs = props.useClock()

  if (!xlb.loggedIn) return null
  const order = xlb.order
  const occ = xlb.occupy
  if (!order && !occ.active) return null

  const elapsed = order ? computeLiveElapsed(xlb, nowMs) : 0
  const nearRing = Boolean(order && elapsed >= RING_NEAR_THRESHOLD)
  const muted = xlb.ringMuteUntil > nowMs
  const remainSec = occ.active && occ.next_at ? Math.max(0, occ.next_at - Math.floor(nowMs / 1000)) : 0

  const title = order
    ? order.parked
      ? t("use.parked")
      : t("use.riding")
    : occ.active
      ? modeLabel(t, occ.mode)
      : ""

  let sub = ""
  if (occ.active) {
    sub = `${phaseLabel(t, occ.phase)}${remainSec > 0 ? ` · ${fmtDuration(remainSec)}` : ""}`
  } else if (order?.parked) {
    sub = t("machine.parked")
  } else if (muted) {
    sub = t("rings.muted")
  } else if (nearRing) {
    sub = t("rings.on")
  }

  return (
    <div
      data-xlb-dock=""
      className="border-t border-border/60 bg-card/92 shadow-[0_-4px_20px_oklch(0_0_0/0.06)] backdrop-blur-md"
    >
      <div
        className="mx-auto flex w-full max-w-3xl items-center gap-2.5 px-3 pt-2.5"
        style={{
          paddingBottom: "max(0.625rem, var(--safe-area-inset-bottom, env(safe-area-inset-bottom, 0px)))",
        }}
      >
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <div className="flex min-w-0 items-center gap-1.5">
            <span className="truncate text-sm font-semibold">{title}</span>
            {order ? (
              <Badge variant="outline" className="h-5 shrink-0 px-1.5 font-mono text-[11px]">
                {order.user_code}
              </Badge>
            ) : null}
          </div>
          <div className="flex min-w-0 items-center gap-1.5 truncate text-xs text-muted-foreground">
            {order ? (
              <span className="shrink-0 font-mono tabular-nums text-foreground/90">{fmtDuration(elapsed)}</span>
            ) : null}
            {sub ? <span className="truncate">{sub}</span> : null}
          </div>
        </div>

        {nearRing && order ? (
          <Button type="button" variant="outline" size="sm" className="shrink-0" onClick={() => act.toggleRingMute()}>
            {muted ? t("rings.unmute") : t("rings.mute")}
          </Button>
        ) : null}

        {order ? (
          <Button
            type="button"
            size="sm"
            className="shrink-0"
            disabled={xlb.returning}
            onClick={() => void act.returnBike()}
          >
            {xlb.returning ? t("machine.returning") : t("machine.returnBike")}
          </Button>
        ) : occ.active ? (
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="shrink-0"
            disabled={xlb.returning}
            onClick={() => void act.stopOccupy(true)}
          >
            {xlb.returning ? t("use.stopOccupyBusy") : t("use.stopOccupy")}
          </Button>
        ) : null}
      </div>
    </div>
  )
}
