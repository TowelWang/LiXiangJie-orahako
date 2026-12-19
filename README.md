# 小鲁班出行 · Orahako 插件

> 燕山大学小鲁班滑板车助手 · 附近找车、扫码解锁、响铃寻车、临时停车保号、骑行记录与轨迹

把「小鲁班终端」的核心能力搬进 Orahako：不用再开电脑挂 Flask 服务，在手机上直接看附近有哪些车、扫码解锁、还车，并在临时停车时自动保号，避免车被别人骑走。

- 插件 ID：`cn.xiaoluban.terminal`
- 版本：`1.0.0`（API v1，`minAppVersion: 0.7.0`）
- 平台：`*`（Web / Android / Windows / macOS / Linux）
- 分类：`campus`（校园生活）、`general`（功能）

> 非官方工具，与燕山大学及小鲁班运营方无关。请遵守运营方的用车规则与计费约定；账号与费用以官方 App / 小程序为准。

## 截图

> 以下截图由插件真实页面组件 + 模拟数据静态渲染生成，地图底纹为示意绘制（实际运行使用高德瓦片），不代表真实账号数据。

| 附近找车 | 骑行中 / 还车 | 临时停车保号 |
| --- | --- | --- |
| ![附近](market/screenshots/01-nearby.png) | ![骑行中](market/screenshots/02-riding.png) | ![保号循环](market/screenshots/03-parking-loop.png) |

| 骑行记录 | 我的 / 骑行卡 |
| --- | --- |
| ![记录](market/screenshots/04-history.png) | ![我的](market/screenshots/05-profile.png) |

![图标](assets/icon.png)

## 功能

- **附近车辆地图**：高德瓦片底图 + 运营区多边形；车辆按可骑 / 禁骑 / 选中分色，支持拖动地图选点、当前定位、回到燕山大学、500 m – 10 km 半径切换；超过 6 小时未上报或低电车辆自动折叠并提示原因。
- **扫码识车 / 查车**：全屏扫码（优先系统 `BarcodeDetector`，不可用时自动降级内置 jsQR），也可手动输入车身编号。车辆详情含状态、电量、续航、距离、位置上报时间、计费规则，可展开查看原始字段。
- **解锁 / 还车 / 响铃**：按「解析车码 → 加入账号 → 检查支持 → 借车」顺序编排接口并展示每一步结果；还车后自动复核，若仍在计费会补发一次并复验；对陌生车辆可响铃寻车。
- **临时停车保号 / 占用循环**：临时停车不结束订单；保号循环按周期（3 / 5 / 9 / 15 / 30 分钟，或 1–60 分钟自定义）自动执行「临时停车 → 到时前继续骑行」保持车辆归属，实时显示当前阶段、距下次动作倒计时、本轮用时与运行日志；状态持久化，重启后自动恢复。骑行超过 8 分 30 秒提醒自动响铃，可静音 30 分钟。
- **骑行记录**：分页加载历史订单；详情含时长 / 里程 / 实付、高德底图轨迹（起终点标记）、借还车站点、计费与优惠明细、账单文本；可一键「骑这辆」回到用车页。
- **我的**：手机号与欠费状态、今日骑行次数 / 里程 / 未读消息、骑行卡剩余次数与有效期、默认搜索半径与定位中心、登录 Token（默认脱敏，按需显示 / 复制）与退出登录。
- **全局骑行条**：骑行或保号循环进行中，在宿主底栏上方常驻计时与一键还车。

## 安装

1. 从 [Releases](../../releases) 或社区市场下载 `cn.xiaoluban.terminal-1.0.0.zip`（或本地执行 `npm run pack` 生成）。
2. 打开 Orahako → 插件管理 → 安装本地插件，选择该 ZIP。
3. 进入「小鲁班出行」任意页面，粘贴小鲁班账号的 Token 并登录。

### 如何获取 Token

在浏览器中登录小鲁班网页端 / 官方小程序抓包可得到形如 `TOKEN:{accountId}:{userId}:{uuid}` 的字符串（原桌面端的「自动抓取」依赖系统代理与证书，属于桌面壳专属能力，本插件不包含）。Token 仅保存在宿主提供的加密存储中，不会写入日志或打包产物。

## 权限与网络披露

| 项目 | 说明 |
| --- | --- |
| `hosts` | `client3.uqbike.cn`（小鲁班上游接口）、`webrd01`–`webrd04.is.autonavi.com`（高德地图瓦片） |
| `inject` | `ui`、`slots`、`router`、`storage`、`http` |
| 本地存储 | `storage.secure`：登录 Token；`storage.local`：搜索半径 / 中心、保号循环状态 |
| Web 端注意 | Web 端 `ctx.http.send` 走宿主 `/api/proxy`，需要宿主边缘代理允许访问 `client3.uqbike.cn`；地图瓦片为 `<img>` 直连，不经过该代理。原生端走 `NativeHostBridge`，不受影响 |

## 开发

```bash
npm install
npm run typecheck       # TypeScript 严格检查
npm test                # 22 项单元 + SSR 渲染测试
npm run pack            # 生成 cn.xiaoluban.terminal-1.0.0.zip（dist/index.js、dist/index.css、dist/tailwind.css、assets/icon.png、manifest.json）
npm run inspect         # 查看打包后的 manifest 与 releaseMetadata
npm run shots           # 重新生成 market/screenshots/*.png（需本机 Chrome）
npm run market:build    # 由 ZIP 生成 market/plugins.json 与注册表条目
npm run verify:market   # orahako verify-market：校验索引与 ZIP 的 sha256 / size / manifest 字段一致
```

目录结构：

```
src/
  index.tsx          插件入口：注册 4 个页面、app 导航、插件底栏 Tab、shell.dock 骑行条
  controller.ts      状态机（ObservableSource）：登录、附近、详情、订单、响铃、还车、保号循环、记录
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
| `id` / `name` | `cn.xiaoluban.terminal` / 小鲁班出行 |
| `summary` | 燕山大学小鲁班滑板车助手 · 附近找车、扫码解锁、响铃寻车、临时停车保号、骑行记录与轨迹 |
| `author` | 小鲁班终端 |
| `icon` | `assets/icon.png`（已打包在 ZIP 内） |
| `categories` | `campus`、`general` |
| `trust` | `unreviewed`（首次提交，待维护者审核） |
| `platforms` | `*` |

> 说明：当前市场索引 schema（`MarketplacePlugin`）只有 `icon`、`summary` 等字段，**没有 `screenshots` 字段**；本仓库的 `market/screenshots/` 用于 README / 发布说明展示，若后续注册表支持截图可直接引用。

提交步骤（需要你的 GitHub 账号，不需要把密码或 Token 交给任何人）：

1. 在 GitHub 新建公开仓库（例如 `xiaoluban-orahako`），不要初始化 README。
2. 在本目录把源码推到该仓库：

   ```bash
   git remote add origin https://github.com/<用户名>/<仓库名>.git
   git commit -m "feat: xiaoluban orahako plugin v1.0.0"
   git branch -M main
   git push -u origin main
   ```

3. 用提交 SHA 生成注册表条目（同步更新 `market/plugins.json`）：

   ```bash
   node scripts/build-market.mjs --repository <用户名>/<仓库名> --source-ref $(git rev-parse HEAD)
   ```

4. Fork [orahako-community/plugin-registry](https://github.com/orahako-community/plugin-registry)，把生成的 `market/registry/cn.xiaoluban.terminal.json` 放到 `plugins/`，提交 Pull Request。CI 会按 `sourceRef` 拉取源码、用注册表锁定的 `@orahako/cli` 重新构建 ZIP 并校验权限披露，合并后由注册表发布不可变的下载地址与索引。
