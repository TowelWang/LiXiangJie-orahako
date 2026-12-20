# 理享界 · Token 自动抓取

一个独立的小工具：在电脑上点一下「开启抓取」，打开车辆小程序 / App 点两下，**Token 自动被抓到并显示在网页里**，一键复制即可。

不需要开 Fiddler / Charles，不需要手动找请求；只在本机 `127.0.0.1` 运行，只解密发往 `uqbike.cn` / `uqbike.com` 的流量用来提取 Token，其他网站原样转发、不记录、不上传。

## 快速开始（单文件 exe，推荐）

从本仓库 [Releases](../releases) 下载 `理享界Token抓取工具.exe`（约 11.6 MB，Windows 10/11，无需安装 Python）；`理享界Token抓取工具-UPX.exe` 是进一步压缩到约 9.1 MB 的版本（功能相同，更容易被杀软误报，按需选用）。下载后直接双击运行：

1. 程序启动后会自动打开浏览器 `http://127.0.0.1:8898/`，先看到锁屏页。
2. **首次使用输入访问密码 `12345687`** 解锁（解锁后本浏览器 30 天内免输；页面底部「修改访问密码」可改成自己的密码，「锁定」立即重新上锁）。
3. 在页面上点 **开启抓取**：
   - 首次会自动生成一张本地证书并装进「当前用户 → 受信任的根证书颁发机构」（不需要管理员）；
   - 系统代理会临时指向本机抓包端口 `127.0.0.1:8899`，原来的代理设置（如 Clash）会自动备份并作为上游继续转发其他网站。
4. 打开车辆小程序 / App，进入「附近」或「我的」页面刷新一下。
5. 页面上立刻显示抓到的 Token，点 **复制 Token**；默认 3 秒后自动停止抓取并还原系统代理（也可以手动点「停止抓取」）。

把 Token 粘贴到 Orahako 插件「理享界」的登录框即可（`token:` / `Token:` 等大小写写法都能识别）。

> exe 是单文件程序，运行时数据放在 **exe 同目录的 `data\`**（`token.txt`、`auth.json`、证书等）；若该目录不可写（例如放在 `Program Files`），会自动改用 `%LOCALAPPDATA%\LixiangjieTokenGrabber\data\`。日志在 `data\app.log`。

### 从源码运行（开发 / 调试）

1. 确认电脑已安装 Python 3.10+（开发环境为 3.13）与依赖：

   ```bash
   pip install -r requirements.txt
   ```

2. 双击 `start.bat`（或命令行 `python app.py`），浏览器会自动打开 `http://127.0.0.1:8898/`，同样需要输入访问密码（初始 `12345687`）。
3. 其余步骤同上。

## 页面功能

| 区域 | 说明 |
| --- | --- |
| 抓取状态 | 开启 / 停止抓取；显示「抓取中 · 等待请求 / 已抓到 Token」，以及倒计时（很久没抓到 10 分钟自动停止；抓到过但 15 分钟没有新命中也会自动停止） |
| 本地证书 | 是否已信任；未信任时点「安装证书」 |
| 抓包端口 | 默认 `127.0.0.1:8899`，可用环境变量 `GRABBER_SNIFF_PORT` 改 |
| 自动停止 | 勾选后抓到 Token 约 3 秒自动停止并还原系统代理；取消勾选则一直抓到手动停止 |
| 抓到的 Token | 完整 Token 文本框 + 「复制 Token」「清空记录」，并列出最近 20 条历史（可单条复制） |
| 锁屏 | 打开页面先输入访问密码；初始密码 `12345687`，可在页面底部「修改访问密码」改掉（只保存 PBKDF2 哈希在 `data/auth.json`，页面源码里不出现密码）；连续输错 5 次冷却 30 秒 |
| 底部 | 「重新安装证书」「移除本地证书」「修改访问密码」「锁定」「退出程序」 |

直接关闭浏览器标签页不影响抓取；点「退出程序」或关闭程序窗口会自动停止抓取并还原系统代理。

## 工作原理

- 在本机 `127.0.0.1:8899` 起一个 HTTP 代理，并把系统代理临时指向它（只改当前用户，原始设置备份在 `data/proxy_backup.json`，停止时还原）。
- 只对目标域名（`*.uqbike.cn` / `*.uqbike.com`，可用 `GRABBER_TARGET_DOMAINS` 改）做 TLS 解密：用本地自签 CA 现签域名证书，从请求行 / 请求头 / 请求体 / 响应体里匹配 `TOKEN:{accountId}:{userId}:{uuid}`（前缀大小写不敏感，兼容 URL 编码）。
- 其它域名的 `CONNECT` 一律原样转发为字节隧道；若原本有上游代理（Clash 等），隧道会顺着上游走，不会断网。
- 抓到 Token 后写入 `data/token.txt` 并记历史，按设置自动停止并还原系统代理。

## 数据与文件

```
token-grabber/
  dist/理享界Token抓取工具.exe      单文件可执行程序（PyInstaller onefile，内置 Python/cryptography 与页面，约 11.6 MB）
  dist/理享界Token抓取工具-UPX.exe  同内容再经 UPX 压缩的版本（约 9.1 MB，可选，杀软误报率更高）
  app.py              本地网页服务（标准库 http.server，127.0.0.1:8898）与访问密码
  sniffer.py          本地 HTTPS 抓包代理与系统代理开关（也可单独命令行用）
  templates/index.html 页面（含锁屏）
  selftest.py         离线自检（不碰系统代理、不装系统证书）
  build_exe.bat       重新打包 exe（需要 pip install pyinstaller；`build_exe.bat upx` 生成 UPX 压缩版）
  tools/upx.exe       UPX 5.3.1（仅重新打 UPX 版时使用）
  icon.ico            程序图标
  start.bat           从源码双击启动
  data/               运行时生成（exe 时在 exe 同目录）：
    token.txt         最新抓到的 Token
    auth.json         访问密码哈希（PBKDF2 + 随机盐，不保存明文）
    .session_secret   解锁会话签名密钥（30 天免输用）
    sniff_state.json  状态与历史记录
    _sniff.log / app.log  抓包与程序日志
    proxy_backup.json 原系统代理设置备份
    certs/            本地 CA 与按域名签发的证书
```

## 命令行（可选）

```bash
python sniffer.py status        # 查看抓取状态与已抓到的 Token
python sniffer.py start         # 开启抓取（终端里等抓到后自动停止；Ctrl+C 立刻停止）
python sniffer.py stop          # 停止并还原系统代理
python sniffer.py install-ca    # 安装本地 CA 到当前用户受信任根证书
python sniffer.py uninstall-ca  # 移除本地 CA
python selftest.py              # 离线自检：Token 识别 / 证书 / 本地 MITM 闭环 / 网页接口
```

## 常见问题

- **提示端口被占用**：关掉旧的抓包工具，或设置环境变量 `GRABBER_SNIFF_PORT`（抓包） / `GRABBER_APP_PORT`（页面，默认 8898）换端口。
- **上不了网 / 代理没还原**：点页面「停止抓取」；若程序异常退出，再运行一次 `python sniffer.py stop` 即可还原。
- **一直抓不到**：确认装证书后（页面显示「已信任」）再重新开启抓取；部分安卓模拟器 / 微信小程序如果不走系统代理，需要把设备 Wi-Fi 代理手动设为电脑的 `IP:8899`。
- **不再使用本工具**：点页面「移除本地证书」（或 `python sniffer.py uninstall-ca`），然后删除本目录即可；`data/` 里保存的 Token 会一起删掉。
- **是否安全**：所有内容只留在本机；代理只监听 `127.0.0.1`，不对外开放；除目标域名外的 HTTPS 流量只做透明字节转发，不解密也不记录。访问密码只用于防止误开/旁人随手打开，数据本身仍以当前系统用户权限存放，不能替代磁盘加密。
- **忘了访问密码**：删除 `data\auth.json`（只重置密码，不影响已抓到的 Token 和证书），重新打开程序后初始密码恢复为 `12345687`。
- **exe 被杀毒/ SmartScreen 拦**：PyInstaller 单文件程序没有代码签名，首次运行可能弹「Windows 已保护你的电脑」，点「更多信息 → 仍要运行」即可；不放心可直接用源码 `python app.py` 运行。UPX 压缩版被误报的概率更高，拿不准就用默认版。
- **体积怎么来的**：最初 15.9 MB → 12.6 MB（排除 setuptools、pydoc/pdb、asyncio/multiprocessing、_pyrepl/_pydecimal、tarfile/_lzma/_bz2 等并用 `--optimize 2`）→ 11.6 MB（去掉 Flask/Werkzeug/Jinja2/click，网页服务改用标准库 http.server，Cookie 用 HMAC 签名）；再经 UPX 为 9.1 MB。剩下的大头是 cryptography 的 `_rust.pyd`（3.5 MB，签证书必需）、Python 运行库（2.5 MB）、OpenSSL 的 libcrypto/libssl（2.5 MB），以及 1.4 MB 的 Python 模块包，继续压缩空间很有限。

> 仅供抓取自己的账号 Token 自用，请勿用于他人账号或非法用途。
