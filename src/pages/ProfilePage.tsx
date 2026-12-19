import { useEffect, useRef, useState } from "react"
import { Copy, CreditCard, LogOut, MapPin, RotateCcw, UserRound } from "lucide-react"
import { toast } from "sonner"
import {
  Badge,
  Button,
  LoadingCards,
  ResponsiveSelect,
  SectionCard,
} from "@orahako/ui-primitives"
import type { XlbPageProps } from "../ui-types"
import { DEFAULT_CONFIG, fmtDistance, maskToken, tokenUserId } from "../utils"
import { LoginView } from "../ui/common"

const RADIUS_OPTIONS = [500, 1000, 2000, 3000, 5000, 10000]

export function ProfilePage(props: XlbPageProps) {
  const { t, locale, act } = props
  const xlb = props.useXlb()

  const [revealed, setRevealed] = useState(false)
  const [plainToken, setPlainToken] = useState("")
  const [confirmLogout, setConfirmLogout] = useState(false)

  const loggedIn = xlb.loggedIn
  const bootRef = useRef(false)

  // 进入页面补拉一次骑行卡与今日统计；失败也不循环重试，靠下拉刷新
  useEffect(() => {
    if (!loggedIn) {
      bootRef.current = false
      return
    }
    if (bootRef.current) return
    bootRef.current = true
    if (!xlb.cards) void act.loadCards()
    if (!xlb.today) void act.loadTodayStats(true)
  }, [loggedIn, act, xlb.cards, xlb.today])

  if (!xlb.hydrated) return <LoadingCards count={3} />
  if (!xlb.loggedIn) {
    return <LoginView t={t} locale={locale} act={act} busy={xlb.loginBusy} error={xlb.loginError} />
  }

  const u = xlb.user ?? {}
  const phone = String(u.phone || "")
  const arrears = Boolean(u.arrears)
  const userId = tokenUserId(xlb.token)
  const today = xlb.today
  const cards = xlb.cards
  // 「可用次数」= 当前有效骑行卡剩余次数之和
  const availableTimes = cards
    ? cards.valid.reduce((sum, card) => sum + (Number(card.remain_times) || 0), 0)
    : null

  const radiusItems = RADIUS_OPTIONS.includes(xlb.config.radius)
    ? RADIUS_OPTIONS
    : [...RADIUS_OPTIONS, xlb.config.radius].sort((a, b) => a - b)

  const toggleReveal = async () => {
    if (revealed) {
      setRevealed(false)
      setPlainToken("")
      return
    }
    const token = await act.revealToken()
    setPlainToken(token)
    setRevealed(true)
  }

  const copyToken = async () => {
    const ok = await act.copyToken()
    if (ok) toast.success(t("profile.copyTokenOk"))
    else toast.error(t("common.copyFailed"))
  }

  const doLogout = async () => {
    setConfirmLogout(false)
    setRevealed(false)
    setPlainToken("")
    await act.logout()
  }

  const resetCenter = () => {
    act.setCenter(DEFAULT_CONFIG.lat, DEFAULT_CONFIG.lng, "default", { query: true })
    toast.success(t("profile.resetCenterOk"))
  }

  return (
    <div className="flex flex-col gap-4" data-page="lixiangjie-profile">
      <div className="flex items-center gap-3 py-1">
        <div className="flex size-12 shrink-0 items-center justify-center rounded-2xl bg-primary/10 text-primary dark:bg-primary/14">
          <UserRound className="size-6" />
        </div>
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <div className="flex flex-wrap items-center gap-2">
            <span className="truncate text-lg font-semibold">{phone || t("profile.hello")}</span>
            {arrears ? (
              <Badge
                variant="outline"
                className="h-5 border-transparent bg-destructive/12 px-1.5 text-[11px] text-destructive"
              >
                {t("profile.arrears")}
              </Badge>
            ) : null}
          </div>
          <span className="text-xs text-muted-foreground">
            {userId ? t("profile.userId", { id: userId }) : t("profile.hello")}
          </span>
        </div>
      </div>

      <div className="grid grid-cols-3 gap-2">
        <div className="flex flex-col items-center gap-0.5 rounded-2xl bg-card px-2 py-3 ring-1 ring-foreground/[0.05] dark:ring-foreground/10">
          <span className="font-mono text-xl font-semibold tabular-nums">
            {today ? today.times : "—"}
          </span>
          <span className="text-center text-[11px] text-muted-foreground">{t("profile.todayTimes")}</span>
        </div>
        <div className="flex flex-col items-center gap-0.5 rounded-2xl bg-card px-2 py-3 ring-1 ring-foreground/[0.05] dark:ring-foreground/10">
          <span className="font-mono text-xl font-semibold tabular-nums">
            {today ? `${today.km.toFixed(2)}` : "—"}
          </span>
          <span className="text-center text-[11px] text-muted-foreground">{t("profile.todayKm")}</span>
        </div>
        <div className="flex flex-col items-center gap-0.5 rounded-2xl bg-card px-2 py-3 ring-1 ring-foreground/[0.05] dark:ring-foreground/10">
          <span className="font-mono text-xl font-semibold tabular-nums">
            {availableTimes !== null ? availableTimes : "—"}
          </span>
          <span className="text-center text-[11px] text-muted-foreground">{t("profile.availableTimes")}</span>
        </div>
      </div>

      <SectionCard title={t("profile.cardsTitle")} icon={<CreditCard className="size-4" />}>
        {cards && cards.valid.length > 0 ? (
          <div className="flex flex-col divide-y divide-border/60">
            {cards.valid.map((card, index) => (
              <div key={`${card.name}-${index}`} className="flex flex-col gap-1 py-2.5 first:pt-0 last:pb-0">
                <div className="flex items-center justify-between gap-2">
                  <span className="truncate text-sm font-medium">{card.name || t("profile.cardsTitle")}</span>
                  <Badge
                    variant="outline"
                    className="h-5 shrink-0 border-transparent bg-emerald-500/15 px-1.5 text-[11px] text-emerald-700 dark:bg-emerald-500/20 dark:text-emerald-400"
                  >
                    {t("profile.cardRemain", { remain: card.remain_times, total: card.total_times })}
                  </Badge>
                </div>
                <div className="flex flex-wrap gap-x-2.5 gap-y-0.5 text-xs text-muted-foreground">
                  {card.per_trip_min ? <span>{t("profile.cardTrip", { n: card.per_trip_min })}</span> : null}
                  {card.today_num ? <span>{t("profile.cardToday", { n: card.today_num })}</span> : null}
                  {card.due ? <span>{t("profile.cardDue", { due: card.due })}</span> : null}
                </div>
                {card.fee_name ? (
                  <span className="text-[11px] text-muted-foreground/80">{card.fee_name}</span>
                ) : null}
              </div>
            ))}
          </div>
        ) : (
          <p className="py-1 text-sm text-muted-foreground">{t("profile.noCards")}</p>
        )}
      </SectionCard>

      <SectionCard title={t("profile.settingsTitle")} icon={<MapPin className="size-4" />}>
        <div className="flex flex-col gap-3">
          <div className="flex flex-col gap-1.5">
            <span className="text-sm">{t("profile.radiusLabel")}</span>
            <ResponsiveSelect
              value={String(xlb.config.radius)}
              onValueChange={(value) => act.setRadius(Number(value))}
              items={radiusItems.map((radius) => ({ value: String(radius), label: fmtDistance(radius) }))}
              title={t("profile.radiusLabel")}
              ariaLabel={t("profile.radiusLabel")}
            />
          </div>
          <div className="flex items-center justify-between gap-2">
            <div className="flex min-w-0 flex-col gap-0.5">
              <span className="text-sm">{t("profile.centerLabel")}</span>
              <span className="font-mono text-xs text-muted-foreground">
                {t("profile.centerValue", {
                  lat: xlb.center.lat.toFixed(5),
                  lng: xlb.center.lng.toFixed(5),
                })}
              </span>
            </div>
            <Button type="button" size="sm" variant="outline" className="shrink-0" onClick={resetCenter}>
              <RotateCcw />
              {t("profile.resetCenter")}
            </Button>
          </div>
        </div>
      </SectionCard>

      <SectionCard title={t("profile.accountTitle")} icon={<UserRound className="size-4" />}>
        <div className="flex flex-col gap-3">
          <div className="flex flex-col gap-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-sm">{t("profile.tokenLabel")}</span>
              <div className="flex items-center gap-1.5">
                <Button type="button" size="xs" variant="ghost" onClick={() => void toggleReveal()}>
                  {revealed ? t("profile.hideToken") : t("profile.showToken")}
                </Button>
                <Button type="button" size="xs" variant="outline" onClick={() => void copyToken()}>
                  <Copy className="size-3" />
                  {t("profile.copyToken")}
                </Button>
              </div>
            </div>
            <code className="block overflow-x-auto rounded-lg bg-muted/50 px-2.5 py-1.5 font-mono text-[11px] whitespace-nowrap text-muted-foreground">
              {revealed ? plainToken || "—" : maskToken(xlb.token) || "—"}
            </code>
          </div>

          {confirmLogout ? (
            <div className="flex flex-col gap-2 rounded-xl bg-destructive/8 p-3">
              <p className="text-sm text-destructive">{t("profile.logoutConfirm")}</p>
              <div className="flex gap-2">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="flex-1"
                  onClick={() => setConfirmLogout(false)}
                >
                  {t("common.cancel")}
                </Button>
                <Button
                  type="button"
                  variant="destructive"
                  size="sm"
                  className="flex-1"
                  onClick={() => void doLogout()}
                >
                  {t("profile.logoutOk")}
                </Button>
              </div>
            </div>
          ) : (
            <Button
              type="button"
              variant="outline"
              size="lg"
              className="w-full text-destructive"
              onClick={() => setConfirmLogout(true)}
            >
              <LogOut />
              {t("profile.logout")}
            </Button>
          )}
        </div>
      </SectionCard>
    </div>
  )
}
