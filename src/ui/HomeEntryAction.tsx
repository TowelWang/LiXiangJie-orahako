import { Button } from "@orahako/ui-primitives"
import { isRouteActive } from "@orahako/sdk"
import type { XlbHomeEntryProps } from "../ui-types"

/**
 * 酸橙盒首页（orahako.overview）扩展槽里的「宏萌智行」快捷入口：
 * 只在总览首页显示，点击直接进入本插件「附近」页（未登录时由插件页展示登录界面）。
 */
export function HomeEntryAction(props: XlbHomeEntryProps) {
  const { t, openPlugin } = props
  const location = props.useLocation()

  const onOverview = isRouteActive(location, "overview", "orahako.overview", "index")
  if (!onOverview) return null

  return (
    <Button
      type="button"
      variant="ghost"
      size="sm"
      className="h-8 shrink-0 px-2.5 text-xs font-medium"
      onClick={openPlugin}
      aria-label={t("home.entryAria")}
      title={t("home.entryAria")}
      data-home-entry=""
    >
      {t("home.entry")}
    </Button>
  )
}
