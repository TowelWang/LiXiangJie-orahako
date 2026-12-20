# -*- coding: utf-8 -*-
"""理享界 Token 自动抓取 —— 本地 HTTPS 中间人代理。

只做一件事：盯住发往 *.uqbike.cn / *.uqbike.com 的请求，从请求行、请求头、请求体、
响应体里认出 `TOKEN:{accountId}:{userId}:{uuid}`（前缀大小写不敏感），认出来就写到
data/token.txt 并存一条历史记录。

工作原理：
  1. 在本机 127.0.0.1:8899 起一个 HTTP 代理，并把系统代理临时指向它（当前用户，可还原）；
  2. 只对目标域名做 TLS 解密（用本地自签 CA，自动装进「当前用户 → 受信任的根证书」）；
  3. 其它网站的 CONNECT 一律原样转发（若原本有上游代理，会顺着上游走），不碰、不记、不存；
  4. 抓到 token 后默认 3 秒自动停止抓取并还原系统代理；10 分钟没抓到 / 15 分钟没有新命中也会自动收摊。

注意：只监听 127.0.0.1，不对外网开放，也不向任何服务器上传数据。
"""
import datetime
import json
import os
import re
import select
import socket
import socketserver
import ssl
import subprocess
import sys
import threading
import time
import urllib.parse

IS_WINDOWS = os.name == "nt"

def _default_base_dir():
    """数据目录：源码运行时在脚本旁 data/；打包成 exe 后在 exe 旁 data/，不可写则退到 %LOCALAPPDATA%。"""
    if getattr(sys, "frozen", False):
        app_dir = os.path.dirname(os.path.abspath(sys.executable))
        candidate = os.path.join(app_dir, "data")
        try:
            os.makedirs(candidate, exist_ok=True)
            probe = os.path.join(candidate, ".write-test")
            with open(probe, "w", encoding="utf-8") as f:
                f.write("ok")
            os.remove(probe)
            return candidate
        except Exception:
            local = os.environ.get("LOCALAPPDATA") or os.path.expanduser("~")
            return os.path.join(local, "LixiangjieTokenGrabber", "data")
    return os.path.join(os.path.dirname(os.path.abspath(__file__)), "data")


BASE_DIR = _default_base_dir()
CERT_DIR = os.path.join(BASE_DIR, "certs")
HOST_CERT_DIR = os.path.join(CERT_DIR, "hosts")
CA_CERT = os.path.join(CERT_DIR, "sniff-ca.pem")
CA_KEY = os.path.join(CERT_DIR, "sniff-ca.key")
STATE_FILE = os.path.join(BASE_DIR, "sniff_state.json")
TOKEN_FILE = os.path.join(BASE_DIR, "token.txt")
LOG_FILE = os.path.join(BASE_DIR, "_sniff.log")
BACKUP_FILE = os.path.join(BASE_DIR, "proxy_backup.json")

PORT = int(os.environ.get("GRABBER_SNIFF_PORT", "8899"))
TARGET_DOMAINS = tuple(
    item.strip().lower()
    for item in os.environ.get("GRABBER_TARGET_DOMAINS", "uqbike.cn,uqbike.com").split(",")
    if item.strip()
)
MAX_HEADER = 65536

# 10 分钟一个都没抓到 / 抓到过但 15 分钟没有新命中 → 自动停止，避免系统代理一直挂着
IDLE_STOP_SECONDS = 600
ACTIVE_STOP_SECONDS = 900
AUTO_STOP_DELAY = 3.0          # 抓到 token 后延迟几秒再自动停，给小程序把页面加载完

TOKEN_RE = re.compile(r"TOKEN:\d+:\d+:[0-9a-fA-F-]{36}", re.IGNORECASE)

_CA_CERT_NAME = "Lixiangjie Local Capture CA"
_CA_ORG_NAME = "Lixiangjie Token Grabber"
_CA_STORE_LABEL = "理享界抓包证书"

_lock = threading.Lock()
_server = None
_server_thread = None
_watchdog_thread = None
_auto_stop_scheduled = False

_state = {
    "enabled": False,
    "port": PORT,
    "ca_trusted": False,
    "last_token": "",
    "last_at": 0,
    "last_host": "",
    "hits": 0,
    "seen_hosts": [],
    "started_at": 0,
    "history": [],
    "auto_stop_on_hit": True,
}


# --------------------------------------------------------------------------
# 日志 / 状态持久化
# --------------------------------------------------------------------------

def _log(msg):
    line = "%s  %s\n" % (time.strftime("%Y-%m-%d %H:%M:%S"), msg)
    try:
        os.makedirs(BASE_DIR, exist_ok=True)
        with open(LOG_FILE, "a", encoding="utf-8") as f:
            f.write(line)
    except OSError:
        pass


def _load_state():
    """恢复上次的 token / 历史 / 开关；enabled 永远从 False 开始（重启后不自动开代理）。"""
    try:
        with open(STATE_FILE, "r", encoding="utf-8") as f:
            saved = json.load(f)
    except (OSError, ValueError):
        saved = {}
    if not isinstance(saved, dict):
        return
    with _lock:
        if isinstance(saved.get("last_token"), str):
            _state["last_token"] = saved["last_token"]
        if isinstance(saved.get("last_at"), (int, float)):
            _state["last_at"] = int(saved["last_at"])
        if isinstance(saved.get("last_host"), str):
            _state["last_host"] = saved["last_host"]
        if isinstance(saved.get("hits"), (int, float)):
            _state["hits"] = int(saved["hits"])
        if isinstance(saved.get("history"), list):
            _state["history"] = [
                item for item in saved["history"]
                if isinstance(item, dict) and isinstance(item.get("token"), str)
            ][:20]
        if isinstance(saved.get("auto_stop_on_hit"), bool):
            _state["auto_stop_on_hit"] = saved["auto_stop_on_hit"]


def _save_state():
    try:
        os.makedirs(BASE_DIR, exist_ok=True)
        snap = status()
        snap.pop("now", None)
        snap.pop("deadline_at", None)
        with open(STATE_FILE, "w", encoding="utf-8") as f:
            json.dump(snap, f, ensure_ascii=False, indent=2)
    except OSError:
        pass


def status():
    with _lock:
        d = dict(_state)
        d["seen_hosts"] = list(_state.get("seen_hosts") or [])
        d["history"] = [dict(item) for item in (_state.get("history") or [])]
    now = int(time.time())
    d["ca_ready"] = os.path.exists(CA_CERT)
    d["token_file"] = TOKEN_FILE
    deadline = 0
    if d["enabled"]:
        if int(d["hits"] or 0) == 0 and d["started_at"]:
            deadline = int(d["started_at"] + IDLE_STOP_SECONDS)
        elif int(d["hits"] or 0) > 0 and d["last_at"]:
            deadline = int(d["last_at"] + ACTIVE_STOP_SECONDS)
    d["deadline_at"] = deadline
    d["now"] = now
    return d


def set_auto_stop(enabled):
    with _lock:
        _state["auto_stop_on_hit"] = bool(enabled)
    _save_state()
    return bool(enabled)


def clear_token():
    """清空已抓到的 token 与历史（不会动系统代理）。"""
    with _lock:
        _state["last_token"] = ""
        _state["last_at"] = 0
        _state["last_host"] = ""
        _state["hits"] = 0
        _state["history"] = []
    for path in (TOKEN_FILE,):
        try:
            os.remove(path)
        except OSError:
            pass
    _save_state()
    _log("已清空抓取记录")


_load_state()


# --------------------------------------------------------------------------
# Token 识别
# --------------------------------------------------------------------------

def find_token(text):
    """从任意文本里找 TOKEN（前缀大小写不敏感，兼容 URL 编码），返回规范的大写 TOKEN: 形式。"""
    if not text:
        return None
    raw = text if isinstance(text, str) else str(text)
    hits = TOKEN_RE.findall(raw)
    if not hits:
        try:
            unquoted = urllib.parse.unquote(raw)
        except Exception:
            unquoted = raw
        hits = TOKEN_RE.findall(unquoted)
    if not hits:
        return None
    return "TOKEN:" + hits[-1][6:]


# --------------------------------------------------------------------------
# 证书：自签 CA + 按域名签发（首次使用时现签，缓存复用）
# --------------------------------------------------------------------------

def ensure_ca():
    """没有就生成一张本地自签 CA（十年有效）。只用于本机抓包，不冒充任何机构。"""
    if os.path.exists(CA_CERT) and os.path.exists(CA_KEY):
        return True
    from cryptography import x509
    from cryptography.hazmat.primitives import hashes, serialization
    from cryptography.hazmat.primitives.asymmetric import rsa
    from cryptography.x509.oid import NameOID

    os.makedirs(CERT_DIR, exist_ok=True)
    key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    name = x509.Name([
        x509.NameAttribute(NameOID.COMMON_NAME, _CA_CERT_NAME),
        x509.NameAttribute(NameOID.ORGANIZATION_NAME, _CA_ORG_NAME),
    ])
    now = datetime.datetime.now(datetime.timezone.utc)
    cert = (
        x509.CertificateBuilder()
        .subject_name(name).issuer_name(name)
        .public_key(key.public_key())
        .serial_number(x509.random_serial_number())
        .not_valid_before(now - datetime.timedelta(days=1))
        .not_valid_after(now + datetime.timedelta(days=3650))
        .add_extension(x509.BasicConstraints(ca=True, path_length=None), critical=True)
        .add_extension(x509.KeyUsage(
            digital_signature=True, content_commitment=False, key_encipherment=False,
            data_encipherment=False, key_agreement=False, key_cert_sign=True,
            crl_sign=True, encipher_only=False, decipher_only=False), critical=True)
        .add_extension(x509.SubjectKeyIdentifier.from_public_key(key.public_key()), critical=False)
        .add_extension(x509.AuthorityKeyIdentifier.from_issuer_public_key(key.public_key()), critical=False)
        .sign(key, hashes.SHA256())
    )
    with open(CA_KEY, "wb") as f:
        f.write(key.private_bytes(
            serialization.Encoding.PEM,
            serialization.PrivateFormat.TraditionalOpenSSL,
            serialization.NoEncryption()))
    with open(CA_CERT, "wb") as f:
        f.write(cert.public_bytes(serialization.Encoding.PEM))
    _log("已生成本地 CA：%s" % CA_CERT)
    return True


def _host_context(host):
    """给某个域名现签一张证书（缓存到 data/certs/hosts），返回 TLS 上下文。"""
    from cryptography import x509
    from cryptography.hazmat.primitives import hashes, serialization
    from cryptography.hazmat.primitives.asymmetric import rsa
    from cryptography.x509.oid import NameOID

    safe = re.sub(r"[^0-9a-zA-Z.-]", "_", host)
    crt_path = os.path.join(HOST_CERT_DIR, safe + ".pem")
    key_path = os.path.join(HOST_CERT_DIR, safe + ".key")
    if not (os.path.exists(crt_path) and os.path.exists(key_path)):
        ensure_ca()
        os.makedirs(HOST_CERT_DIR, exist_ok=True)
        with open(CA_CERT, "rb") as f:
            ca_cert = x509.load_pem_x509_certificate(f.read())
        with open(CA_KEY, "rb") as f:
            ca_key = serialization.load_pem_private_key(f.read(), password=None)

        key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
        now = datetime.datetime.now(datetime.timezone.utc)
        cert = (
            x509.CertificateBuilder()
            .subject_name(x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, host)]))
            .issuer_name(ca_cert.subject)
            .public_key(key.public_key())
            .serial_number(x509.random_serial_number())
            .not_valid_before(now - datetime.timedelta(days=1))
            .not_valid_after(now + datetime.timedelta(days=3650))
            .add_extension(x509.SubjectAlternativeName([x509.DNSName(host)]), critical=False)
            .add_extension(x509.BasicConstraints(ca=False, path_length=None), critical=True)
            .add_extension(x509.ExtendedKeyUsage([x509.oid.ExtendedKeyUsageOID.SERVER_AUTH]), critical=False)
            .add_extension(x509.SubjectKeyIdentifier.from_public_key(key.public_key()), critical=False)
            .add_extension(x509.AuthorityKeyIdentifier.from_issuer_public_key(ca_key.public_key()), critical=False)
            .sign(ca_key, hashes.SHA256())
        )
        with open(key_path, "wb") as f:
            f.write(key.private_bytes(serialization.Encoding.PEM,
                                      serialization.PrivateFormat.TraditionalOpenSSL,
                                      serialization.NoEncryption()))
        with open(crt_path, "wb") as f:
            f.write(cert.public_bytes(serialization.Encoding.PEM) +
                    ca_cert.public_bytes(serialization.Encoding.PEM))

    ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    ctx.load_cert_chain(crt_path, key_path)
    ctx.set_alpn_protocols(["http/1.1"])
    return ctx


def ca_thumbprint():
    """CA 证书的 SHA1 指纹（大写十六进制），用来问 Windows 装没装。"""
    if not os.path.exists(CA_CERT):
        return ""
    try:
        import hashlib
        from cryptography import x509
        from cryptography.hazmat.primitives import serialization
        with open(CA_CERT, "rb") as f:
            cert = x509.load_pem_x509_certificate(f.read())
        der = cert.public_bytes(serialization.Encoding.DER)
        return hashlib.sha1(der).hexdigest().upper()
    except Exception:
        return ""


def ca_trusted():
    """CA 是否已在「当前用户 → 受信任的根证书颁发机构」里。"""
    if not IS_WINDOWS:
        return False
    tp = ca_thumbprint()
    if not tp:
        return False
    for _ in range(3):          # certutil 偶尔抽风，多问两次，别误报成没装
        try:
            out = subprocess.run(["certutil", "-user", "-verifystore", "Root", tp],
                                 capture_output=True, text=True, encoding="utf-8",
                                 errors="ignore", stdin=subprocess.DEVNULL, timeout=15)
        except Exception:
            continue
        if out.returncode == 0:
            return True
        time.sleep(0.3)
    return False


def refresh_ca_trusted():
    trusted = _safe(ca_trusted)
    with _lock:
        _state["ca_trusted"] = bool(trusted)
    _save_state()
    return bool(trusted)


def _addstore_silent():
    """把 CA 静默装进「当前用户 → 受信任的根证书」，不弹框、不需要管理员。"""
    import ctypes
    from ctypes import wintypes

    class SRC_INFO(ctypes.Structure):
        _fields_ = [
            ("dwSize", wintypes.DWORD),
            ("dwSubjectChoice", wintypes.DWORD),
            ("pszFileName", wintypes.LPCWSTR),
            ("pwszPassword", wintypes.LPCWSTR),
            ("dwFlags", wintypes.DWORD),
        ]

    CERT_STORE_PROV_SYSTEM_W = 10
    CERT_SYSTEM_STORE_CURRENT_USER = 0x00010000
    CRYPTUI_WIZ_NO_UI = 0x1
    CRYPTUI_WIZ_IMPORT_SUBJECT_FILE = 0x1

    crypt32 = ctypes.windll.crypt32
    crypt32.CertOpenStore.restype = wintypes.HANDLE
    store = crypt32.CertOpenStore(
        ctypes.c_wchar_p("System"), 0, None,
        CERT_SYSTEM_STORE_CURRENT_USER, ctypes.c_wchar_p("Root"))
    if not store:
        return False, "打开证书库失败"
    try:
        src = SRC_INFO()
        src.dwSize = ctypes.sizeof(SRC_INFO)
        src.dwSubjectChoice = CRYPTUI_WIZ_IMPORT_SUBJECT_FILE
        src.pszFileName = CA_CERT
        src.pwszPassword = None
        src.dwFlags = 0
        ok = ctypes.windll.cryptui.CryptUIWizImport(
            CRYPTUI_WIZ_NO_UI, None, _CA_STORE_LABEL, ctypes.byref(src), store)
        return bool(ok), "ok" if ok else "CryptUIWizImport 返回 0"
    finally:
        crypt32.CertCloseStore(store, 0)


def install_ca():
    """把 CA 装进当前用户根证书（Windows）。不需要管理员、不弹框。返回 (是否已信任, 细节)。"""
    try:
        ensure_ca()
    except Exception as e:
        return False, "证书生成失败：%s" % e
    if not IS_WINDOWS:
        return False, "当前系统不是 Windows，请手动把 %s 加入系统信任证书" % CA_CERT
    detail = ""
    try:
        out = subprocess.run(["certutil", "-user", "-addstore", "-f", "Root", CA_CERT],
                             capture_output=True, timeout=40)
        raw = (out.stdout or out.stderr or b"")
        detail = raw.decode("gbk", "ignore") or raw.decode("utf-8", "ignore")
        detail = " ".join(detail.split())[-160:]
    except Exception as e:
        detail = repr(e)
    trusted = ca_trusted()
    if not trusted:
        try:
            ok, why = _addstore_silent()
            trusted = ca_trusted()
            detail = "%s / 静默安装：%s" % (detail, why)
        except Exception as e:
            detail = "%s / %r" % (detail, e)
    _log("安装 CA -> %s（%s）" % ("已信任" if trusted else "未信任", detail[:160]))
    with _lock:
        _state["ca_trusted"] = trusted
    _save_state()
    return trusted, detail


def uninstall_ca():
    """把我们的 CA 从当前用户根证书里移除（卸载 / 不再使用本工具时）。"""
    if not IS_WINDOWS:
        return False, "当前系统不是 Windows"
    tp = ca_thumbprint()
    if not tp:
        return False, "还没有生成过 CA"
    try:
        out = subprocess.run(["certutil", "-user", "-delstore", "Root", tp],
                             capture_output=True, timeout=30)
        ok = out.returncode == 0
    except Exception as e:
        ok = False
        _log("移除 CA 失败：%r" % (e,))
    trusted = _safe(ca_trusted)
    with _lock:
        _state["ca_trusted"] = bool(trusted)
    _save_state()
    _log("移除 CA -> %s" % ("成功" if ok else "失败"))
    return ok, "证书已移除" if ok else "证书移除失败（可能本来就没装）"


# --------------------------------------------------------------------------
# 系统代理开关（当前用户，改完立刻生效；原始设置备份在 data/proxy_backup.json）
# --------------------------------------------------------------------------

_PROXY_KEY = r"Software\Microsoft\Windows\CurrentVersion\Internet Settings"
UPSTREAM = {"host": "", "port": 0}      # 原来就有的代理（Clash 之类），非目标域名顺着它走


def _reg_get(name):
    import winreg
    try:
        with winreg.OpenKey(winreg.HKEY_CURRENT_USER, _PROXY_KEY) as k:
            return winreg.QueryValueEx(k, name)[0]
    except OSError:
        return None


def _reg_set(name, value, kind=None):
    import winreg
    with winreg.OpenKey(winreg.HKEY_CURRENT_USER, _PROXY_KEY, 0, winreg.KEY_SET_VALUE) as k:
        winreg.SetValueEx(k, name, 0, kind or winreg.REG_SZ, value)


def _notify_wininet():
    import ctypes
    try:
        wininet = ctypes.windll.wininet
        wininet.InternetSetOptionW(None, 39, None, 0)   # SETTINGS_CHANGED
        wininet.InternetSetOptionW(None, 37, None, 0)   # REFRESH
    except Exception:
        pass


def system_proxy_on():
    """把系统代理指到本机抓包端口，并记下原来的设置。"""
    if not IS_WINDOWS:
        return False
    import winreg
    old = {
        "ProxyEnable": _reg_get("ProxyEnable"),
        "ProxyServer": _reg_get("ProxyServer"),
        "ProxyOverride": _reg_get("ProxyOverride"),
    }
    _parse_upstream(old.get("ProxyServer"), old.get("ProxyEnable"))
    try:
        os.makedirs(BASE_DIR, exist_ok=True)
        with open(BACKUP_FILE, "w", encoding="utf-8") as f:
            json.dump(old, f, ensure_ascii=False)
    except OSError:
        pass
    _reg_set("ProxyEnable", 1, winreg.REG_DWORD)
    _reg_set("ProxyServer", "127.0.0.1:%d" % PORT)
    _reg_set("ProxyOverride", "<local>;127.*;localhost;10.*;172.*;192.168.*")
    _notify_wininet()
    _log("系统代理 -> 127.0.0.1:%d%s" % (
        PORT, "（上游 %s:%d）" % (UPSTREAM["host"], UPSTREAM["port"]) if UPSTREAM["host"] else ""))
    return True


def _parse_upstream(server, enabled):
    """记住原来的代理（例如 Clash）：非目标域名要顺着它出去，不然会断网。"""
    UPSTREAM["host"], UPSTREAM["port"] = "", 0
    if not enabled or not server:
        return
    s = str(server)
    for part in re.split(r"[;\s]+", s):
        if "=" in part:
            k, _, v = part.partition("=")
            if k.strip().lower() in ("https", "http"):
                s = v.strip()
                break
    s = s.split("://")[-1].strip("/")
    host, _, port = s.partition(":")
    try:
        port = int(port)
    except ValueError:
        port = 80
    if host and port and not (host.endswith("127.0.0.1") and port == PORT):
        UPSTREAM["host"], UPSTREAM["port"] = host, port


def system_proxy_off():
    if not IS_WINDOWS:
        return False
    import winreg
    try:
        with open(BACKUP_FILE, "r", encoding="utf-8") as f:
            old = json.load(f)
    except (OSError, ValueError):
        old = {"ProxyEnable": 0, "ProxyServer": "", "ProxyOverride": ""}
    try:
        if old.get("ProxyEnable") is not None:
            _reg_set("ProxyEnable", int(old.get("ProxyEnable") or 0), winreg.REG_DWORD)
        if old.get("ProxyServer") is not None:
            _reg_set("ProxyServer", old.get("ProxyServer") or "")
        if old.get("ProxyOverride") is not None:
            _reg_set("ProxyOverride", old.get("ProxyOverride") or "")
        _notify_wininet()
    except OSError as e:
        _log("还原系统代理失败：%r" % (e,))
        return False
    UPSTREAM["host"], UPSTREAM["port"] = "", 0
    _log("系统代理已还原")
    return True


def proxy_points_here():
    if not IS_WINDOWS:
        return False
    srv = _reg_get("ProxyServer") or ""
    return ("127.0.0.1:%d" % PORT) in str(srv) or ("localhost:%d" % PORT) in str(srv)


def _port_in_use(port):
    with socket.socket() as s:
        s.settimeout(0.4)
        return s.connect_ex(("127.0.0.1", port)) == 0


# --------------------------------------------------------------------------
# HTTP 解析小工具
# --------------------------------------------------------------------------

def _recv_headers(sock):
    buf = b""
    while b"\r\n\r\n" not in buf:
        chunk = sock.recv(4096)
        if not chunk:
            return buf, b""
        buf += chunk
        if len(buf) > MAX_HEADER:
            break
    head, _, rest = buf.partition(b"\r\n\r\n")
    return head, rest


def _read_body(sock, head, rest, until_close=False):
    headers = {}
    for line in head.split(b"\r\n")[1:]:
        k, _, v = line.partition(b":")
        headers[k.strip().lower()] = v.strip()
    body = rest
    if until_close:
        while True:
            chunk = sock.recv(8192)
            if not chunk:
                break
            body += chunk
        return headers, body
    length = headers.get(b"content-length")
    if length:
        try:
            need = int(length)
        except ValueError:
            need = 0
        while len(body) < need:
            chunk = sock.recv(8192)
            if not chunk:
                break
            body += chunk
    return headers, body


def _dechunk(data):
    out = b""
    while data:
        line, _, rest = data.partition(b"\r\n")
        try:
            size = int(line.strip().split(b";")[0] or b"0", 16)
        except ValueError:
            return out or data
        if size == 0:
            return out
        out += rest[:size]
        data = rest[size + 2:]
    return out


# --------------------------------------------------------------------------
# 抓到 token 之后
# --------------------------------------------------------------------------

def _hit(text, host):
    """从任意文本里抠 token；认出来就落盘、记历史，并按需安排自动停止。"""
    tok = find_token(text)
    if not tok:
        return None
    now = int(time.time())
    with _lock:
        changed = tok != _state["last_token"]
        _state["last_token"] = tok
        _state["last_at"] = now
        _state["last_host"] = host
        _state["hits"] = int(_state.get("hits") or 0) + 1
        hist = _state.get("history") or []
        if not hist or hist[0].get("token") != tok:
            hist.insert(0, {"token": tok, "at": now, "host": host})
            _state["history"] = hist[:20]
        auto = bool(_state.get("auto_stop_on_hit"))
    _save_state()
    try:
        os.makedirs(BASE_DIR, exist_ok=True)
        with open(TOKEN_FILE, "w", encoding="utf-8") as f:
            f.write(tok)
    except OSError:
        pass
    if changed:
        _log("抓到 Token（%s）：%s" % (host, tok))
        if auto:
            _schedule_auto_stop()
    return tok


def _schedule_auto_stop():
    """抓到 token 后稍等几秒再自动停止并还原代理（只安排一次）。"""
    global _auto_stop_scheduled
    with _lock:
        if _auto_stop_scheduled or not _state["enabled"] or not _state.get("auto_stop_on_hit"):
            return
        _auto_stop_scheduled = True

    def worker():
        time.sleep(AUTO_STOP_DELAY)
        with _lock:
            still_enabled = _state["enabled"]
        if still_enabled:
            _log("已抓到 Token，自动停止抓取并还原系统代理")
            stop()

    threading.Thread(target=worker, daemon=True, name="auto-stop").start()


# --------------------------------------------------------------------------
# 代理本体
# --------------------------------------------------------------------------

def _is_target(host):
    host = (host or "").lower().split(":")[0]
    return any(host == d or host.endswith("." + d) for d in TARGET_DOMAINS)


def _upstream_ssl_context():
    """连接真实上游时校验证书的 TLS 上下文（独立成函数，便于自检替换）。"""
    return ssl.create_default_context()


class _Handler(socketserver.BaseRequestHandler):
    def setup(self):
        self.request.settimeout(20)

    def handle(self):
        try:
            head, rest = _recv_headers(self.request)
            if not head:
                return
            first = head.split(b"\r\n")[0].decode("latin-1")
            parts = first.split()
            if len(parts) < 2:
                return
            method, target = parts[0].upper(), parts[1]

            if method != "CONNECT":
                self._plain_http(head, rest, target)
                return

            host, _, port = target.partition(":")
            port = int(port or 443)
            with _lock:
                hosts = _state.get("seen_hosts") or []
                if host not in hosts:
                    hosts.append(host)
                    _state["seen_hosts"] = hosts[-40:]
            if not _is_target(host):
                self._tunnel(host, port)
            else:
                self._mitm(host, port)
        except Exception as e:      # 单个连接出错不影响其它
            _log("连接异常：%r" % (e,))

    # ---- 不解密的直接隧道（非目标域名）----
    def _tunnel(self, host, port):
        up = None
        try:
            if UPSTREAM["host"]:
                up = socket.create_connection((UPSTREAM["host"], UPSTREAM["port"]), timeout=10)
                up.sendall(("CONNECT %s:%d HTTP/1.1\r\nHost: %s:%d\r\n\r\n"
                            % (host, port, host, port)).encode())
                head, _ = _recv_headers(up)
                if b" 200 " not in head.split(b"\r\n")[0]:
                    raise OSError("upstream refused")
            else:
                up = socket.create_connection((host, port), timeout=10)
        except OSError:
            if up:
                try:
                    up.close()
                except OSError:
                    pass
            self.request.sendall(b"HTTP/1.1 502 Bad Gateway\r\n\r\n")
            return
        self.request.sendall(b"HTTP/1.1 200 Connection established\r\n\r\n")
        socks = [self.request, up]
        try:
            while True:
                r, _, _ = select.select(socks, [], [], 30)
                if not r:
                    break
                for s in r:
                    data = s.recv(16384)
                    if not data:
                        return
                    (up if s is self.request else self.request).sendall(data)
        except OSError:
            pass
        finally:
            up.close()

    # ---- 明文 HTTP（少见，但目标域名若走 http 也能抓）----
    def _plain_http(self, head, rest, target):
        url = urllib.parse.urlsplit(target)
        host = url.hostname or ""
        port = url.port or 80
        path = url.path or "/"
        if url.query:
            path += "?" + url.query
        headers, body = _read_body(self.request, head, rest)
        if _is_target(host):
            _hit(head.decode("latin-1", "ignore") + "\n" + body.decode("utf-8", "ignore"), host)
        lines = head.split(b"\r\n")
        new = [("%s %s HTTP/1.1" % ("GET", path)).encode()] + lines[1:]
        new = [l for l in new if not l.lower().startswith(b"proxy-connection")]
        new.append(b"Connection: close")
        payload = b"\r\n".join(new) + b"\r\n\r\n" + body
        try:
            up = socket.create_connection((host, port), timeout=8)
            up.sendall(payload)
            head2, rest2 = _recv_headers(up)
            _, body2 = _read_body(up, head2, rest2, until_close=True)
            self.request.sendall(head2 + b"\r\n\r\n" + body2)
            if _is_target(host):
                _hit(body2.decode("utf-8", "ignore"), host)
            up.close()
        except OSError:
            self.request.sendall(b"HTTP/1.1 502 Bad Gateway\r\n\r\n")

    # ---- 解密目标域名 ----
    def _mitm(self, host, port):
        self.request.sendall(b"HTTP/1.1 200 Connection established\r\n\r\n")
        try:
            tls = _host_context(host).wrap_socket(self.request, server_side=True)
        except Exception as e:
            _log("TLS 握手失败（%s）：%r —— 多半是 CA 没装进受信任根证书" % (host, e))
            return

        try:
            head, rest = _recv_headers(tls)
            if not head:
                return
            headers, body = _read_body(tls, head, rest)
            first = head.split(b"\r\n")[0].decode("latin-1")
            parts = first.split()
            method, target = parts[0], parts[1] if len(parts) > 1 else "/"
            _hit(head.decode("latin-1", "ignore") + "\n" + body.decode("utf-8", "ignore"), host)

            # 转发到真实服务器
            raw = socket.create_connection((host, port), timeout=10)
            upstream = _upstream_ssl_context().wrap_socket(raw, server_hostname=host)
            lines = [("%s %s HTTP/1.1" % (method, target)).encode()]
            for line in head.split(b"\r\n")[1:]:
                low = line.lower()
                if low.startswith((b"proxy-connection", b"connection", b"accept-encoding")):
                    continue
                lines.append(line)
            lines.append(b"Connection: close")
            upstream.sendall(b"\r\n".join(lines) + b"\r\n\r\n" + body)

            rhead, rrest = _recv_headers(upstream)
            rh, rbody = _read_body(upstream, rhead, rrest, until_close=True)

            if rh.get(b"transfer-encoding", b"").lower() == b"chunked":
                rbody = _dechunk(rbody)
            _hit(rbody.decode("utf-8", "ignore"), host)

            # 回写给客户端：长度重算，保持短连接
            status = rhead.split(b"\r\n")[0]
            keep = [l for l in rhead.split(b"\r\n")[1:]
                    if not l.lower().startswith((b"content-length", b"transfer-encoding",
                                                 b"connection"))]
            out = [status] + keep + [b"Content-Length: %d" % len(rbody), b"Connection: close"]
            tls.sendall(b"\r\n".join(out) + b"\r\n\r\n" + rbody)
            upstream.close()
        except Exception as e:
            _log("解密转发失败（%s）：%r" % (host, e))
        finally:
            try:
                tls.close()
            except OSError:
                pass


class _Server(socketserver.ThreadingTCPServer):
    allow_reuse_address = True
    daemon_threads = True


# --------------------------------------------------------------------------
# 对外：开 / 关 / 查
# --------------------------------------------------------------------------

def _safe(fn, *a):
    try:
        return fn(*a)
    except Exception:
        return False


def _watchdog():
    """时间到就自己收摊：开着抓取等于整台机器走我们的代理，忘了关会很难受。"""
    global _watchdog_thread
    while True:
        time.sleep(10)
        with _lock:
            if not _state["enabled"]:
                _watchdog_thread = None
                return
            started = int(_state.get("started_at") or 0)
            hits = int(_state.get("hits") or 0)
            last_at = int(_state.get("last_at") or 0)
        now = time.time()
        if hits == 0 and started and now - started > IDLE_STOP_SECONDS:
            _log("%d 分钟内没有抓到 Token，自动关闭并还原系统代理" % (IDLE_STOP_SECONDS // 60))
            stop()
            return
        if hits > 0 and last_at and now - last_at > ACTIVE_STOP_SECONDS:
            _log("%d 分钟没有新的命中，自动关闭并还原系统代理" % (ACTIVE_STOP_SECONDS // 60))
            stop(idle=True)
            return


def start(set_system_proxy=True):
    """开启抓取：生成/信任证书 → 起本地代理 → 设置系统代理。返回 (ok, msg)。"""
    global _server, _server_thread, _watchdog_thread, _auto_stop_scheduled
    with _lock:
        if _state["enabled"] and _server is not None:
            return True, "已在抓取中"
    try:
        ensure_ca()
    except Exception as e:
        return False, "证书生成失败：%s" % e
    # 证书没信任就自动装上（静默，当前用户根证书，不需要管理员）
    try:
        if not ca_trusted():
            _log("证书未信任，自动安装")
            install_ca()
        else:
            with _lock:
                _state["ca_trusted"] = True
    except Exception as e:
        _log("自动装证书失败：%r" % (e,))
    try:
        _server = _Server(("127.0.0.1", PORT), _Handler)
    except OSError as e:
        _server = None
        return False, "端口 %d 被占用（%s），请关掉占用程序或设置环境变量 GRABBER_SNIFF_PORT 换端口" % (PORT, e)
    _auto_stop_scheduled = False
    _server_thread = threading.Thread(target=_server.serve_forever, kwargs={"poll_interval": 0.2},
                                      daemon=True, name="token-sniff")
    _server_thread.start()
    proxy_ok = True
    if set_system_proxy and IS_WINDOWS:
        try:
            proxy_ok = bool(system_proxy_on())
        except Exception as e:
            proxy_ok = False
            _log("系统代理设置失败：%r" % (e,))
    with _lock:
        _state["enabled"] = True
        _state["ca_trusted"] = bool(_safe(ca_trusted))
        _state["started_at"] = int(time.time())
        _state["seen_hosts"] = []
        _state["hits"] = 0
    _save_state()
    _log("抓取已开启，监听 127.0.0.1:%d（目标域名：%s）" % (PORT, ", ".join(TARGET_DOMAINS)))
    if _watchdog_thread is None or not _watchdog_thread.is_alive():
        _watchdog_thread = threading.Thread(target=_watchdog, daemon=True, name="sniff-watchdog")
        _watchdog_thread.start()
    if not proxy_ok:
        return True, "代理已开启，但系统代理没能自动设置（请检查系统代理设置或手动指向 127.0.0.1:%d）" % PORT
    return True, "已开启"


def stop(restore_proxy=True, idle=False):
    """关闭抓取并还原系统代理。idle=True 表示不是用户主动点停止（自动收摊时正常还原）。"""
    global _server, _server_thread, _auto_stop_scheduled
    srv, _server = _server, None
    if srv is not None:
        try:
            srv.shutdown()
            srv.server_close()
        except Exception:
            pass
    if restore_proxy:
        try:
            # 只还原我们自己改过的代理（有备份文件才动），避免误伤其它工具的同端口设置
            if os.path.exists(BACKUP_FILE) and (UPSTREAM["host"] or proxy_points_here()):
                system_proxy_off()
        except Exception:
            pass
    with _lock:
        was_enabled = _state["enabled"]
        _state["enabled"] = False
        _state["started_at"] = 0
    _auto_stop_scheduled = False
    _save_state()
    if was_enabled:
        _log("抓取已关闭")
    return True, "已关闭"


def ensure_clean_proxy():
    """程序启动时调用：上次异常退出可能把系统代理留在我们端口上，这里顺手还原。"""
    try:
        if IS_WINDOWS and os.path.exists(BACKUP_FILE) and proxy_points_here() and not _port_in_use(PORT):
            system_proxy_off()
            _log("检测到残留的系统代理设置，已还原")
    except Exception:
        pass


if __name__ == "__main__":
    cmd = (sys.argv[1] if len(sys.argv) > 1 else "status").lower()
    if not IS_WINDOWS and cmd != "status":
        print("提示：系统代理与证书信任只对 Windows 自动处理；其它系统请手动配置。")
    if cmd == "start":
        ensure_ca()
        ok, msg = start()
        print(msg, "—— 端口", PORT)
        if ok:
            print("现在去 App / 小程序里打开车辆页面点一下，Token 会自动写进 %s" % TOKEN_FILE)
            print("抓到后会自动停止并还原系统代理；也可按 Ctrl+C 立刻停止。")
            try:
                while True:
                    time.sleep(1)
                    st = status()
                    if st["last_at"]:
                        print("已捕获：%s  %s" % (
                            time.strftime("%H:%M:%S", time.localtime(st["last_at"])),
                            st["last_token"]))
                        break
                    if not st["enabled"]:
                        print("抓取已自动停止（超时未命中）")
                        break
            except KeyboardInterrupt:
                pass
            finally:
                stop()
    elif cmd == "stop":
        print(stop()[1])
    elif cmd == "install-ca":
        trusted, detail = install_ca()
        print("安装 CA：", "成功" if trusted else "失败", detail)
    elif cmd == "uninstall-ca":
        ok, detail = uninstall_ca()
        print("移除 CA：", detail)
    elif cmd == "status":
        st = status()
        print(json.dumps(st, ensure_ascii=False, indent=2))
    else:
        print("用法：python sniffer.py [start|stop|install-ca|uninstall-ca|status]")
