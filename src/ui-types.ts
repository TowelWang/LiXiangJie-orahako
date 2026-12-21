import type {
  AppearanceSnapshot,
  DerivedComponentProps,
  ObservableSource,
  RouteLocation,
} from "@orahako/sdk"
import type { XlbController, XlbState } from "./controller"
import type { XlbDictionary } from "./dictionary"

/** 注入页面/插槽的业务数据与回调（全部来自 apply 闭包，不经 React Context） */
export interface XlbInject {
  readonly hooks: {
    readonly xlb: ObservableSource<XlbState>
    readonly clock: ObservableSource<number>
    /** 宿主页面深浅色（跟随系统 / 用户主题设置，地图昼夜配色据此切换） */
    readonly appearance: ObservableSource<AppearanceSnapshot>
  }
  readonly act: XlbController
  /** 跳到本插件的用车页；带 code 时同时选中该车（打开详情） */
  readonly goUse: (code?: string) => void
}

/** 页面与插槽组件拿到的派生 Props：t / locale / useXlb / useClock / act */
export type XlbPageProps = DerivedComponentProps<
  Record<string, never>,
  XlbDictionary,
  undefined,
  undefined,
  XlbInject
>

/** 仅带运行时（t / locale）的轻量 props，子组件用 */
export type XlbTranslate = Pick<XlbPageProps, "t" | "locale">


/** 首页扩展槽「宏萌智行」快捷入口的注入（仅总览首页显示，点击进入本插件附近页） */
export interface XlbHomeEntryInject {
  readonly hooks: {
    readonly location: ObservableSource<RouteLocation>
  }
  readonly openPlugin: () => void
}

export type XlbHomeEntryProps = DerivedComponentProps<
  Record<string, never>,
  XlbDictionary,
  undefined,
  undefined,
  XlbHomeEntryInject
>
