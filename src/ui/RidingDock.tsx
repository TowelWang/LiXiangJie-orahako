import { Button } from "@orahako/ui-primitives"
import { computeLiveElapsed, RING_NEAR_THRESHOLD } from "../controller"
import type { XlbPageProps } from "../ui-types"
import { fmtDuration } from "../utils"

/** 全局骑行条：注册到 shell.dock，有订单或临时停车循环时出现（沿用原版悬浮条：状态 · 计时 · 占用轮次 · 静音 / 临时停车 / 还车） */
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
  const nowSec = Math.floor(nowMs / 1000)
  const remainSec = occ.active && occ.next_at > 0 ? Math.max(0, occ.next_at - nowSec) : 0
  const round = Number(occ.cycle || 0) + 1
  const code = order?.user_code || occ.user_code

  const label = order?.parked
    ? t("use.parked")
    : occ.active
      ? occ.mode === "park"
        ? t("use.labelParkKeep")
        : t("use.labelOccupy")
      : t("use.riding")

  const occText = occ.active
    ? remainSec > 0
      ? t("use.dockKeep", { n: round, time: fmtDuration(remainSec) })
      : t("use.dockKeepReturning", { n: round })
    : ""

  let sub = ""
  if (occText) sub = occText
  else if (muted) sub = t("rings.muted")
  else if (nearRing) sub = t("rings.on")

  return (
    <div
      data-xlb-dock=""
      className="border-t border-border/60 bg-card/92 shadow-[0_-4px_20px_oklch(0_0_0/0.06)] backdrop-blur-md"
    >
      <div
        className="mx-auto flex w-full max-w-3xl items-center gap-2 px-3 pt-2.5"
        style={{
          paddingBottom: "max(0.625rem, var(--safe-area-inset-bottom, env(safe-area-inset-bottom, 0px)))",
        }}
      >
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <div className="flex min-w-0 items-center gap-1.5 text-sm">
            <span className="shrink-0 font-semibold">{label}</span>
            {order ? (
              <span className="shrink-0 font-mono tabular-nums text-foreground/90">{fmtDuration(elapsed)}</span>
            ) : null}
            {code ? <span className="truncate text-xs text-muted-foreground">· {code}</span> : null}
          </div>
          {sub ? (
            <div className="truncate text-xs text-muted-foreground">{sub}</div>
          ) : null}
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          {order && (nearRing || muted) ? (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="h-8 px-2 text-xs"
              onClick={() => act.toggleRingMute()}
            >
              {muted ? t("rings.unmute") : t("rings.mute")}
            </Button>
          ) : null}

          {order ? (
            order.parked ? (
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="h-8 px-2 text-xs"
                disabled={xlb.returning || xlb.parkingBusy}
                onClick={() => void act.continueRide()}
              >
                {t("use.continueRide")}
              </Button>
            ) : (
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="h-8 px-2 text-xs"
                disabled={xlb.returning || xlb.parkingBusy || occ.active}
                onClick={() => void act.parkOrder()}
              >
                {xlb.parkingBusy ? t("use.parkingBusy") : t("use.park")}
              </Button>
            )
          ) : null}

          <Button
            type="button"
            variant="destructive"
            size="sm"
            className="h-8 px-2.5 text-xs"
            disabled={xlb.returning && !occ.active}
            onClick={() => void (order ? act.returnBike() : occ.active ? act.stopOccupy(true) : undefined)}
          >
            {xlb.returning ? t("use.returning") : t("use.returnBike")}
          </Button>
        </div>
      </div>
    </div>
  )
}
