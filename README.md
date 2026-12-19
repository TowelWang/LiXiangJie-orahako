# 理享界 · Orahako 插件

> 校园享车助手 · （需购卡）附近找车、扫码解锁、响铃寻车、临时停车到点自动还车、骑行记录与轨迹

把校园享车助手搬进 Orahako：需先在官方渠道购买骑行卡（次卡 / 月卡等）后使用；不用开电脑挂服务，在手机上直接看附近有哪些车、扫码解锁、还车，临时停车时按原版逻辑每 9 分钟自动还车并重新解锁保号。

- 插件 ID：`cn.lixiangjie.terminal`
- 版本：`1.0.1`（API v1，`minAppVersion: 0.7.0`；1.0.0 已上架，1.0.1 更新了市场简介并兼容 Token 前缀大小写）
- 平台：`*`（Web / Android / Windows / macOS / Linux）
- 分类：`campus`（校园生活）、`general`（功能）

> 非官方工具，与任何学校及滑板车运营方无关。请遵守运营方的用车规则与计费约定；账号与费用以官方 App / 小程序为准。

## 截图

> 以下截图由插件真实页面组件 + 模拟数据静态渲染生成，地图底纹为示意绘制（实际运行使用高德瓦片），不代表真实账号数据。

| 附近找车 | 骑行中 / 还车 | 临时停车自动保号 |
| --- | --- | --- |
| ![附近](market/screenshots/01-nearby.png) | ![骑行中](market/screenshots/02-riding.png) | ![保号循环](market/screenshots/03-parking-loop.png) |

| 骑行记录 | 我的 / 可用次数 |
| --- | --- |
| ![记录](market/screenshots/04-history.png) | ![我的](market/screenshots/05-profile.png) |

![图标](assets/icon.png)

## 功能

- **附近车辆地图**：高德瓦片底图 + 运营区多边形；车辆按可骑 / 禁骑 / 选中分色，支持拖动地图选点、当前定位、一键回到默认位置；超过 6 小时未上报或低电车辆自动隐藏。
- **扫码识车 / 查车**：全屏扫码（优先系统 `BarcodeDetector`，不可用时自动降级内置 jsQR），也可手动输入车身编号。车辆详情含状态、电量、续航、距离、位置上报时间、计费规则，可展开查看原始字段。
- **解锁 / 还车 / 响铃**：按「解析车码 → 加入账号 → 检查支持 → 借车」顺序编排接口并展示每一步结果；还车后自动复核，若仍在计费会补发一次并复验；对陌生车辆可响铃寻车。
- **临时停车（默认 9 分钟自动还车）**：订单不结束、计费继续；点「临时停车」后自动启动保号循环 —— 每 9 分钟到点自动还车并重新解锁，保持车辆归你使用，直到点「继续骑行」或「还车」。面板沿用原版：轮次、到点倒计时、进度条、每 9 分钟一轮、已持续分钟数、当前阶段、最近 5 条日志、继续骑行 / 还车。状态持久化，重启后自动恢复。骑行超过 8 分 30 秒提醒自动响铃，可静音 30 分钟。
- **骑行记录**：分页加载历史订单；详情含时长 / 里程 / 实付、高德底图轨迹（起终点标记）、借还车站点、计费与优惠明细、账单文本；可一键「骑这辆」回到用车页。
- **我的**：手机号与欠费状态、今日骑行次数 / 里程 / 可用次数（有效骑行卡剩余次数之和）、骑行卡列表、默认搜索半径与搜索中心、登录 Token（默认脱敏，按需显示 / 复制）与退出登录。
- **全局骑行条**：骑行或临时停车循环进行中，在底栏上方常驻状态、计时、保号轮次与静音 / 临时停车（或继续骑行）/ 还车按钮。

## 安装

1. 从 [Releases](../../releases) 或社区市场下载 `cn.lixiangjie.terminal-1.0.1.zip`（或本地执行 `npm run pack` 生成）。
2. 打开 Orahako → 插件管理 → 安装本地插件，选择该 ZIP。
3. 进入「理享界」任意页面，粘贴车辆账号的 Token 并登录。

### 如何获取 Token

在已登录车辆账号的官方小程序 / App 中抓包，可得到形如 `TOKEN:{accountId}:{userId}:{uuid}` 的字符串；前缀不区分大小写，粘贴 `token:` / `Token:` 等写法会自动规范为 `TOKEN:`（原桌面端的「自动抓取」依赖系统代理与证书，属于桌面壳专属能力，本插件不包含）。Token 仅保存在宿主提供的加密存储中，不会写入日志或打包产物。

## 权限与网络披露

| 项目 | 说明 |
| --- | --- |
| `hosts` | `client3.uqbike.cn`（车辆服务上游接口）、`webrd01`–`webrd04.is.autonavi.com`（高德地图瓦片） |
| `inject` | `ui`、`slots`、`router`、`storage`、`http` |
| 本地存储 | `storage.secure`：登录 Token；`storage.local`：搜索半径 / 中心、临时停车循环状态 |
| Web 端注意 | Web 端 `ctx.http.send` 走宿主 `/api/proxy`，需要宿主边缘代理允许访问 `client3.uqbike.cn`；地图瓦片为 `<img>` 直连，不经过该代理。原生端走 `NativeHostBridge`，不受影响 |

## 开发

```bash
npm install
npm run typecheck       # TypeScript 严格检查
npm test                # 23 项单元 + SSR 渲染测试
npm run pack            # 生成 cn.lixiangjie.terminal-1.0.1.zip（dist/index.js、dist/index.css、dist/tailwind.css、assets/icon.png、manifest.json）
npm run inspect         # 查看打包后的 manifest 与 releaseMetadata
npm run shots           # 重新生成 market/screenshots/*.png（需本机 Chrome）
npm run market:build    # 由 ZIP 生成 market/plugins.json 与注册表条目
npm run verify:market   # orahako verify-market：校验索引与 ZIP 的 sha256 / size / manifest 字段一致
```

目录结构：

```
src/
  index.tsx          插件入口：注册 4 个页面、app 导航、插件底栏 Tab、shell.dock 骑行条
  controller.ts      状态机（ObservableSource）：登录、附近、详情、订单、响铃、还车、临时停车循环、记录
  api.ts             上游接口封装与业务编排（resolveCode / borrow / returnBike 复核 / nearby 过滤）
  utils.ts           坐标转换、距离、费用估算、Token 与车码解析等纯函数
  dictionary.ts      中英文文案
  pages/             附近 / 用车 / 记录 / 我的
  ui/                地图、扫码层、车辆详情抽屉、骑行底栏、通用小组件
assets/icon.png      插件图标
market/              市场发布元数据、图标源文件与宣传截图
scripts/             截图生成与市场元数据生成脚本（不参与打包）
tests/               单元测试与 SSR 渲染冒烟测试
```

## 发布到社区市场

社区市场索引 `plugins.json` 的规范见 [orahako-community/plugin-registry](https://github.com/orahako-community/plugin-registry)。本仓库已准备好所需元数据：

| 字段 | 值 |
| --- | --- |
| `id` / `name` | `cn.lixiangjie.terminal` / 理享界 |
| `summary` | 校园享车助手 · （需购卡）附近找车、扫码解锁、响铃寻车、临时停车到点自动还车、骑行记录与轨迹 |
| `author` | TowelWang |
| `icon` | `assets/icon.png`（已打包在 ZIP 内） |
| `categories` | `campus`、`general` |
| `trust` | `verified`（注册表默认值，审核走 PR 流程） |
| `platforms` | `*` |

> 说明：当前市场索引 schema（`MarketplacePlugin`）只有 `icon`、`summary` 等字段，**没有 `screenshots` 字段**；本仓库的 `market/screenshots/` 用于 README / 发布说明展示，若后续注册表支持截图可直接引用。

提交步骤（需要你的 GitHub 账号，不需要把密码或 Token 交给任何人）：

1. 公开仓库：`https://github.com/TowelWang/LiXiangJie-orahako`。
2. 推送源码后，用提交 SHA 生成注册表条目（同步更新 `market/plugins.json`）：

   ```bash
   node scripts/build-market.mjs --repository TowelWang/LiXiangJie-orahako --source-ref $(git rev-parse HEAD)
   ```

3. Fork [orahako-community/plugin-registry](https://github.com/orahako-community/plugin-registry)，把生成的 `market/registry/cn.lixiangjie.terminal.json` 放到 `plugins/`，提交 Pull Request。CI 会按 `sourceRef` 拉取源码、用注册表锁定的 `@orahako/cli` 重新构建 ZIP 并校验权限披露，合并后由注册表发布不可变的下载地址与索引。
