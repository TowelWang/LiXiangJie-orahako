import type { DerivedComponentProps, ObservableSource } from "@orahako/sdk"
import type { XlbController, XlbState } from "./controller"
import type { XlbDictionary } from "./dictionary"

/** 注入页面/插槽的业务数据与回调（全部来自 apply 闭包，不经 React Context） */
export interface XlbInject {
  readonly hooks: {
    readonly xlb: ObservableSource<XlbState>
    readonly clock: ObservableSource<number>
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
