import { Bike, ClipboardList, MapPin, ScanLine, UserRound } from "lucide-react"
import {
  definePlugin,
  validatePluginManifest,
  type PluginAppNavigationDefinition,
  type PluginScopedNavigationDefinition,
} from "@orahako/sdk"
import manifest from "../manifest.json"
import { XlbController } from "./controller"
import { xlbDictionary } from "./dictionary"
import { HistoryPage } from "./pages/HistoryPage"
import { NearbyPage } from "./pages/NearbyPage"
import { ProfilePage } from "./pages/ProfilePage"
import { UsePage } from "./pages/UsePage"
import { HomeEntryAction } from "./ui/HomeEntryAction"
import { RidingDock } from "./ui/RidingDock"
import type { XlbHomeEntryInject, XlbInject } from "./ui-types"
import "leaflet/dist/leaflet.css"
import "./ui.css"

const PLUGIN_ID = "cn.lixiangjie.terminal"
const INJECT = ["ui", "slots", "router", "storage", "http", "appearance"] as const

export default definePlugin({
  manifest: validatePluginManifest(manifest),
  inject: INJECT,
  apply(ctx) {
    const controller = new XlbController({ http: ctx.http, storage: ctx.storage })

    const inject = (): XlbInject => ({
      hooks: {
        xlb: controller.state,
        clock: controller.clock,
        appearance: ctx.appearance.state,
      },
      act: controller,
      goUse: (code) => {
        if (code) controller.rideAgain(code)
        ctx.router.push({ pluginId: PLUGIN_ID, pageId: "use" })
      },
    })

    // 页面注册（使用插件内底部标签导航）
    ctx.ui.registerPage(
      {
        id: "index",
        route: "lixiangjie-nearby",
        title: "附近车辆",
        titleKey: "nearby.title",
        dictionary: xlbDictionary,
        requiresProvider: false,
        inject,
        pullRefresh: {
          onRefresh: async () => {
            await Promise.all([controller.loadNearby(true), controller.loadArea()])
          },
          // 地图拖拽与下拉刷新手势冲突，改用顶栏刷新按钮
          gesture: false,
        },
      },
      NearbyPage
    )

    ctx.ui.registerPage(
      {
        id: "use",
        route: "lixiangjie-use",
        title: "用车",
        titleKey: "use.title",
        dictionary: xlbDictionary,
        requiresProvider: false,
        inject,
        pullRefresh: {
          onRefresh: async () => {
            await controller.refreshOrder()
            if (controller.state.getSnapshot().detailCode) {
              await controller.fetchDetail(true)
            }
          },
        },
      },
      UsePage
    )

    ctx.ui.registerPage(
      {
        id: "history",
        route: "lixiangjie-history",
        title: "骑行记录",
        titleKey: "history.title",
        dictionary: xlbDictionary,
        requiresProvider: false,
        inject,
        pullRefresh: {
          onRefresh: () => controller.loadHistory(true),
        },
      },
      HistoryPage
    )

    ctx.ui.registerPage(
      {
        id: "profile",
        route: "lixiangjie-profile",
        title: "我的",
        titleKey: "profile.title",
        dictionary: xlbDictionary,
        requiresProvider: false,
        inject,
        pullRefresh: {
          onRefresh: () => controller.refreshUser(),
        },
      },
      ProfilePage
    )

    // 应用级入口：侧栏 / 应用列表中的「生活」分组
    const appNav: PluginAppNavigationDefinition = {
      id: "lixiangjie",
      title: "理享界",
      titleKey: "nav.title",
      page: "index",
      icon: Bike,
      group: "life",
      order: 50,
    }
    ctx.ui.registerNavigation(appNav)

    // 插件内移动端底部标签（桌面端由宿主内联在顶栏）
    const scopedTabs: PluginScopedNavigationDefinition[] = [
      { id: "lixiangjie-nearby", scope: "plugin", titleKey: "nav.nearby", page: "index", icon: MapPin, order: 10 },
      { id: "lixiangjie-use", scope: "plugin", titleKey: "nav.use", page: "use", icon: ScanLine, order: 20 },
      { id: "lixiangjie-history", scope: "plugin", titleKey: "nav.history", page: "history", icon: ClipboardList, order: 30 },
      { id: "lixiangjie-profile", scope: "plugin", titleKey: "nav.profile", page: "profile", icon: UserRound, order: 40 },
    ]
    for (const tab of scopedTabs) {
      ctx.ui.registerNavigation(tab)
    }

    // 全局骑行条：有进行中订单或临时停车循环时出现在底栏
    ctx.slots.inject("shell.dock", () =>
      ctx.slots.register(
        {
          id: "lixiangjie-riding-dock",
          slot: "shell.dock",
          order: 10,
          dictionary: xlbDictionary,
          inject,
        },
        RidingDock
      )
    )

    // 酸橙盒首页扩展槽「宏萌智行」快捷入口（仅 orahako.overview 首页显示）
    ctx.slots.inject("shell.header.actions", () =>
      ctx.slots.register(
        {
          id: "lixiangjie-home-entry",
          slot: "shell.header.actions",
          order: 20,
          dictionary: xlbDictionary,
          inject: (): XlbHomeEntryInject => ({
            hooks: {
              location: ctx.router.current,
            },
            openPlugin: () => {
              ctx.router.push({ pluginId: PLUGIN_ID, pageId: "index" })
            },
          }),
        },
        HomeEntryAction
      )
    )

    ctx.effect(() => () => {
      controller.dispose()
    })

    void controller.init()
  },
})
