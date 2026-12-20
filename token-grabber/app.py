# -*- coding: utf-8 -*-
"""理享界 Token 自动抓取 —— 本地网页界面（标准库 HTTP 服务，无 Flask 依赖）。

启动后在浏览器打开 http://127.0.0.1:8898 ，输入访问密码解锁，点「开启抓取」即可：
自动生成并信任本地证书 → 系统代理临时指向本机抓包端口 → 打开车辆 App / 小程序 → 抓到 Token 自动显示、可一键复制 → 自动还原系统代理。

访问密码：请联系 Towelwang@163.com 获取；解锁后本浏览器 30 天免输，页面底部可修改密码、锁定页面。
整个工具只监听 127.0.0.1，不对外网开放，不向任何服务器上传数据。
"""
import atexit
import hashlib
import hmac
import json
import logging
import os
import secrets
import signal
import socket
import sys
import threading
import time
import webbrowser
from http.cookies import SimpleCookie
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlsplit

import sniffer

FROZEN = bool(getattr(sys, "frozen", False))
HERE = os.path.dirname(os.path.abspath(__file__))
RESOURCE_DIR = getattr(sys, "_MEIPASS", HERE)
DEFAULT_APP_PORT = int(os.environ.get("GRABBER_APP_PORT", "8898"))
APP_NAME = "理享界 Token 自动抓取"
INITIAL_PASSWORD = "12345687"  # 初始密码（不在页面 / 文档中展示，获取方式见页面提示）
PASSWORD_MIN_LEN = 6
PASSWORD_MAX_LEN = 64
MAX_FAIL_BEFORE_COOLDOWN = 5
FAIL_COOLDOWN_SECONDS = 30
PBKDF2_ITERATIONS = 120_000
SESSION_DAYS = 30
SESSION_COOKIE = "lixiangjie_grabber"
MAX_BODY_BYTES = 1_000_000

AUTH_FILE = os.path.join(sniffer.BASE_DIR, "auth.json")
SESSION_FILE = os.path.join(sniffer.BASE_DIR, ".session_secret")
LOG_FILE = os.path.join(sniffer.BASE_DIR, "app.log")


def _pick_port(start, tries=20):
    for port in range(start, start + tries):
        with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as probe:
            try:
                probe.bind(("127.0.0.1", port))
                return port
            except OSError:
                continue
    return start


# ----------------------------------------------------------------------------
# 访问密码：只存 PBKDF2 哈希；首次运行落盘初始密码 12345687 的哈希
# ----------------------------------------------------------------------------
def _hash_password(password, salt=None, iterations=PBKDF2_ITERATIONS):
    salt = salt or secrets.token_hex(16)
    digest = hashlib.pbkdf2_hmac(
        "sha256", password.encode("utf-8"), bytes.fromhex(salt), int(iterations)
    )
    return {
        "algo": "pbkdf2_sha256",
        "iterations": int(iterations),
        "salt": salt,
        "hash": digest.hex(),
    }


def _read_auth():
    try:
        with open(AUTH_FILE, "r", encoding="utf-8") as f:
            data = json.load(f)
        if (
            isinstance(data, dict)
            and data.get("algo") == "pbkdf2_sha256"
            and str(data.get("salt") or "")
            and str(data.get("hash") or "")
        ):
            return data
    except Exception:
        pass
    return None


def _write_auth(data):
    os.makedirs(os.path.dirname(AUTH_FILE), exist_ok=True)
    tmp = AUTH_FILE + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(data, f, ensure_ascii=False, indent=2)
    os.replace(tmp, AUTH_FILE)


def ensure_auth(force_default=False):
    """读取密码记录；没有（或损坏）时写入初始密码 12345687。"""
    data = None if force_default else _read_auth()
    if data is None:
        data = _hash_password(INITIAL_PASSWORD)
        data.update({"is_default": True, "updated_at": int(time.time())})
        try:
            _write_auth(data)
        except Exception:
            pass
    return data


def verify_password(password):
    data = ensure_auth()
    try:
        iterations = int(data.get("iterations") or PBKDF2_ITERATIONS)
        salt = bytes.fromhex(str(data.get("salt")))
        expected = str(data.get("hash"))
    except Exception:
        return False
    actual = hashlib.pbkdf2_hmac(
        "sha256", (password or "").encode("utf-8"), salt, iterations
    ).hex()
    return hmac.compare_digest(actual, expected)


def set_password(new_password):
    data = _hash_password(new_password)
    data.update({"is_default": False, "updated_at": int(time.time())})
    _write_auth(data)
    return data


# ----------------------------------------------------------------------------
# 解锁会话：HMAC 签名的 Cookie（30 天有效），不保存服务端会话
# ----------------------------------------------------------------------------
def _session_secret():
    try:
        if os.path.exists(SESSION_FILE):
            with open(SESSION_FILE, "r", encoding="utf-8") as f:
                saved = f.read().strip()
            if len(saved) >= 32:
                return saved
        secret = secrets.token_hex(32)
        os.makedirs(os.path.dirname(SESSION_FILE), exist_ok=True)
        with open(SESSION_FILE, "w", encoding="utf-8") as f:
            f.write(secret)
        return secret
    except Exception:
        return secrets.token_hex(32)


SESSION_SECRET = _session_secret()


def _sign_expiry(exp):
    message = "v1.%d" % int(exp)
    sig = hmac.new(
        SESSION_SECRET.encode("utf-8"), message.encode("ascii"), hashlib.sha256
    ).hexdigest()
    return "%s.%s" % (message, sig)


def _unlocked_from_cookie(header_value):
    if not header_value:
        return False
    try:
        jar = SimpleCookie()
        jar.load(header_value)
        morsel = jar.get(SESSION_COOKIE)
        if morsel is None:
            return False
        parts = morsel.value.split(".")
    except Exception:
        return False
    if len(parts) != 3 or parts[0] != "v1":
        return False
    try:
        exp = int(parts[1])
        if exp < int(time.time()):
            return False
        expected = _sign_expiry(exp).rsplit(".", 1)[1]
    except Exception:
        return False
    return hmac.compare_digest(expected, parts[2])


def _session_cookie_header(token, max_age):
    return "%s=%s; Max-Age=%d; Path=/; HttpOnly; SameSite=Lax" % (
        SESSION_COOKIE,
        token,
        int(max_age),
    )


# ----------------------------------------------------------------------------
# 业务状态
# ----------------------------------------------------------------------------
_fail_lock = threading.Lock()
_fail_count = 0
_fail_until = 0.0

_index_cache = {"html": None}


def _index_html():
    if _index_cache["html"] is None:
        with open(os.path.join(RESOURCE_DIR, "templates", "index.html"), "r", encoding="utf-8") as f:
            _index_cache["html"] = f.read().replace("{{ app_name }}", APP_NAME).encode("utf-8")
    return _index_cache["html"]


def payload():
    st = sniffer.status()
    st.update({
        "token_file": os.path.join("data", os.path.basename(sniffer.TOKEN_FILE)),
        "idle_stop_seconds": sniffer.IDLE_STOP_SECONDS,
        "active_stop_seconds": sniffer.ACTIVE_STOP_SECONDS,
        "auto_stop_delay": sniffer.AUTO_STOP_DELAY,
        "target_domains": list(sniffer.TARGET_DOMAINS),
        "windows": sniffer.IS_WINDOWS,
        "is_default_password": bool(ensure_auth().get("is_default")),
        "data_dir": sniffer.BASE_DIR,
    })
    return st


# ----------------------------------------------------------------------------
# 接口处理（保持与原 Flask 路由一致的 JSON 结构）
# ----------------------------------------------------------------------------
def handle_index():
    return 200, _index_html(), "text/html; charset=utf-8", None


def api_auth(unlocked):
    return 200, {
        "ok": True,
        "msg": "",
        "data": {
            "locked": not unlocked,
            "is_default": bool(ensure_auth().get("is_default")),
        },
    }, None


def api_unlock(body):
    global _fail_count, _fail_until
    now = time.time()
    with _fail_lock:
        if now < _fail_until:
            wait = int(_fail_until - now + 0.999)
            return 200, {
                "ok": False,
                "locked": True,
                "msg": "密码错误次数太多，请 %d 秒后再试" % max(1, wait),
                "data": {"locked": True},
            }, None
    password = str(body.get("password") or "")
    if not password:
        return 200, {"ok": False, "locked": True, "msg": "请输入访问密码", "data": {"locked": True}}, None
    if not verify_password(password):
        with _fail_lock:
            _fail_count += 1
            if _fail_count >= MAX_FAIL_BEFORE_COOLDOWN:
                _fail_count = 0
                _fail_until = time.time() + FAIL_COOLDOWN_SECONDS
                msg = "密码错误次数太多，请 %d 秒后再试" % FAIL_COOLDOWN_SECONDS
            else:
                msg = "密码不正确，请重试"
        return 200, {"ok": False, "locked": True, "msg": msg, "data": {"locked": True}}, None
    with _fail_lock:
        _fail_count = 0
        _fail_until = 0.0
    token = _sign_expiry(int(time.time()) + SESSION_DAYS * 86400)
    cookie = _session_cookie_header(token, SESSION_DAYS * 86400)
    return 200, {
        "ok": True,
        "locked": False,
        "msg": "已解锁",
        "data": {"locked": False, "is_default": bool(ensure_auth().get("is_default"))},
    }, [("Set-Cookie", cookie)]


def api_lock():
    cookie = _session_cookie_header("", 0)
    return 200, {"ok": True, "locked": True, "msg": "已锁定", "data": {"locked": True}}, [("Set-Cookie", cookie)]


def api_password(body):
    current = str(body.get("current") or "")
    new_password = str(body.get("next") or "")
    if not verify_password(current):
        return 200, {"ok": False, "msg": "当前密码不正确", "data": payload()}, None
    if len(new_password) < PASSWORD_MIN_LEN or len(new_password) > PASSWORD_MAX_LEN:
        return 200, {
            "ok": False,
            "msg": "新密码长度需在 %d–%d 位之间" % (PASSWORD_MIN_LEN, PASSWORD_MAX_LEN),
            "data": payload(),
        }, None
    if new_password == current:
        return 200, {"ok": False, "msg": "新密码不能和当前密码相同", "data": payload()}, None
    try:
        set_password(new_password)
    except Exception as exc:
        logging.exception("write auth failed")
        return 200, {"ok": False, "msg": "保存新密码失败：%s" % exc, "data": payload()}, None
    # 换密后刷新当前浏览器的解锁 Cookie，保持 30 天免输
    token = _sign_expiry(int(time.time()) + SESSION_DAYS * 86400)
    cookie = _session_cookie_header(token, SESSION_DAYS * 86400)
    return 200, {"ok": True, "msg": "访问密码已修改，下次解锁请使用新密码", "data": payload()}, [("Set-Cookie", cookie)]


def api_status():
    return 200, {"ok": True, "msg": "", "data": payload()}, None


def api_start():
    ok, msg = sniffer.start(set_system_proxy=True)
    return 200, {"ok": ok, "msg": msg, "data": payload()}, None


def api_stop():
    ok, msg = sniffer.stop()
    return 200, {"ok": ok, "msg": msg, "data": payload()}, None


def api_install_ca():
    trusted, detail = sniffer.install_ca()
    msg = "证书已装进「当前用户 → 受信任的根证书颁发机构」" if trusted else "证书安装没成功：%s" % (detail or "未知原因")
    return 200, {"ok": bool(trusted), "msg": msg, "data": payload()}, None


def api_uninstall_ca():
    ok, detail = sniffer.uninstall_ca()
    return 200, {"ok": bool(ok), "msg": detail, "data": payload()}, None


def api_options(body):
    if "auto_stop_on_hit" in body:
        sniffer.set_auto_stop(bool(body.get("auto_stop_on_hit")))
    return 200, {"ok": True, "msg": "", "data": payload()}, None


def api_clear():
    sniffer.clear_token()
    return 200, {"ok": True, "msg": "已清空抓取记录", "data": payload()}, None


def api_shutdown():
    """停止抓取、还原系统代理并退出进程。"""

    def bye():
        time.sleep(0.4)             # 先把响应发回去，别让页面等超时
        try:
            sniffer.stop()
        finally:
            os._exit(0)

    threading.Thread(target=bye, daemon=True).start()
    return 200, {"ok": True, "msg": "正在退出", "data": payload()}, None


GET_ROUTES = {
    "/api/auth": lambda unlocked, _body: api_auth(unlocked),
    "/api/status": lambda unlocked, _body: api_status(),
}

POST_ROUTES = {
    "/api/unlock": lambda unlocked, body: api_unlock(body),
    "/api/lock": lambda unlocked, _body: api_lock(),
    "/api/password": lambda unlocked, body: api_password(body),
    "/api/start": lambda unlocked, _body: api_start(),
    "/api/stop": lambda unlocked, _body: api_stop(),
    "/api/install-ca": lambda unlocked, _body: api_install_ca(),
    "/api/uninstall-ca": lambda unlocked, _body: api_uninstall_ca(),
    "/api/options": lambda unlocked, body: api_options(body),
    "/api/clear": lambda unlocked, _body: api_clear(),
    "/api/shutdown": lambda unlocked, _body: api_shutdown(),
}

PUBLIC_PATHS = {"/", "/api/auth", "/api/unlock"}
LOCKED_BODY = {"ok": False, "locked": True, "msg": "请先输入访问密码", "data": {"locked": True}}


class GrabberHandler(BaseHTTPRequestHandler):
    server_version = "LixiangjieGrabber/1.0"
    protocol_version = "HTTP/1.1"

    def log_message(self, fmt, *args):
        logging.debug("%s - %s", self.address_string(), fmt % args)

    def _read_json(self):
        try:
            length = int(self.headers.get("Content-Length") or 0)
        except (TypeError, ValueError):
            length = 0
        if length <= 0 or length > MAX_BODY_BYTES:
            return {}
        try:
            raw = self.rfile.read(length)
            data = json.loads(raw.decode("utf-8"))
            return data if isinstance(data, dict) else {}
        except Exception:
            return {}

    def _send_bytes(self, status, body, content_type, extra_headers=None):
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Referrer-Policy", "no-referrer")
        if status >= 400:
            self.send_header("Connection", "close")
            self.close_connection = True
        for key, value in extra_headers or ():
            self.send_header(key, value)
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(body)
            try:
                self.wfile.flush()
            except Exception:
                pass

    def _send_json(self, status, obj, extra_headers=None):
        body = json.dumps(obj, ensure_ascii=False).encode("utf-8")
        self._send_bytes(status, body, "application/json; charset=utf-8", extra_headers)

    def _unlocked(self):
        return _unlocked_from_cookie(self.headers.get("Cookie", ""))

    def _dispatch(self, method):
        path = urlsplit(self.path).path
        try:
            unlocked = self._unlocked()
            if path not in PUBLIC_PATHS and not unlocked:
                self._send_json(401, LOCKED_BODY)
                return
            if method == "GET":
                if path == "/":
                    status, body, ctype, extra = handle_index()
                    self._send_bytes(status, body, ctype, extra)
                    return
                fn = GET_ROUTES.get(path)
            else:
                fn = POST_ROUTES.get(path)
            if fn is None:
                self._send_json(404, {"ok": False, "msg": "接口不存在", "data": None})
                return
            body = self._read_json() if method == "POST" else {}
            status, result, extra = fn(unlocked, body)
            self._send_json(status, result, extra)
        except Exception:
            logging.exception("request failed: %s %s", method, path)
            try:
                self._send_json(500, {"ok": False, "msg": "本地服务内部错误，详见 data/app.log", "data": None})
            except Exception:
                pass

    def do_GET(self):
        self._dispatch("GET")

    def do_HEAD(self):
        self._dispatch("GET")

    def do_POST(self):
        self._dispatch("POST")


class GrabberServer(ThreadingHTTPServer):
    daemon_threads = True
    allow_reuse_address = True


def make_server(port):
    return GrabberServer(("127.0.0.1", int(port)), GrabberHandler)


def _cleanup():
    try:
        sniffer.stop()
    except Exception:
        pass


def _on_signal(signum, frame):
    _cleanup()
    os._exit(0)


def _setup_logging():
    """窗口版（无控制台）时把 stdout/stderr 与日志落到 data/app.log，方便排查。"""
    streams = []
    try:
        os.makedirs(sniffer.BASE_DIR, exist_ok=True)
        log_stream = open(LOG_FILE, "a", encoding="utf-8", buffering=1)
        streams.append(log_stream)
        if sys.stdout is None:
            sys.stdout = log_stream
        if sys.stderr is None:
            sys.stderr = log_stream
        logging.basicConfig(
            stream=log_stream,
            level=logging.INFO,
            format="%(asctime)s %(levelname)s %(name)s: %(message)s",
        )
    except Exception:
        pass
    for stream in (sys.stdout, sys.stderr):
        if stream is None:
            continue
        try:
            stream.reconfigure(encoding="utf-8", errors="replace")
        except Exception:
            pass
    return streams


def main():
    _log_streams = _setup_logging()
    logging.getLogger("GrabberHandler").setLevel(logging.WARNING)

    try:
        ensure_auth()
    except Exception:
        logging.exception("ensure_auth failed")
    sniffer.ensure_clean_proxy()
    sniffer.refresh_ca_trusted()
    atexit.register(_cleanup)
    for sig in ("SIGINT", "SIGTERM", "SIGBREAK"):
        if hasattr(signal, sig):
            try:
                signal.signal(getattr(signal, sig), _on_signal)
            except Exception:
                pass

    port = _pick_port(DEFAULT_APP_PORT)
    try:
        server = make_server(port)
    except OSError:
        server = make_server(0)
        port = server.server_address[1]
    url = "http://127.0.0.1:%d/" % port
    print("=" * 56)
    print("  %s" % APP_NAME)
    print("  页面地址：%s" % url)
    print("  抓包端口：127.0.0.1:%d（仅本机）" % sniffer.PORT)
    print("  数据目录：%s" % sniffer.BASE_DIR)
    print("  访问密码：请联系 Towelwang@163.com 获取（解锁后可在页面底部修改）")
    print("  点页面「退出程序」或关闭本程序会停止抓取并还原系统代理")
    print("=" * 56)
    if os.environ.get("GRABBER_NO_BROWSER") != "1":
        threading.Timer(0.8, lambda: webbrowser.open(url)).start()
    try:
        server.serve_forever(poll_interval=0.25)
    except Exception:
        logging.exception("server exited unexpectedly")
        raise
    finally:
        try:
            server.server_close()
        except Exception:
            pass


if __name__ == "__main__":
    main()
