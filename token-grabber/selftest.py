# -*- coding: utf-8 -*-
"""离线自检：Token 识别、证书生成、本地 HTTPS 抓包闭环、Web 页面接口。

运行：python selftest.py
不会修改系统代理、不会安装证书到系统（全部在临时目录里完成）。
"""
import datetime
import http.client
import http.cookiejar
import http.server
import json
import os
import shutil
import socket
import ssl
import sys
import tempfile
import threading
import time
import urllib.error
import urllib.parse
import urllib.request

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)

import sniffer  # noqa: E402

TOKEN_A = "TOKEN:123:456:aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee"
TOKEN_B = "TOKEN:777:888:11111111-2222-3333-4444-555555555555"
TOKEN_C = "TOKEN:999:888:12121212-3434-5656-7878-909090909090"


def pick_free_port():
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


def make_self_signed(host, cert_path, key_path):
    from cryptography import x509
    from cryptography.hazmat.primitives import hashes, serialization
    from cryptography.hazmat.primitives.asymmetric import rsa
    from cryptography.x509.oid import NameOID

    key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    now = datetime.datetime.now(datetime.timezone.utc)
    name = x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, host)])
    cert = (
        x509.CertificateBuilder()
        .subject_name(name).issuer_name(name)
        .public_key(key.public_key())
        .serial_number(x509.random_serial_number())
        .not_valid_before(now - datetime.timedelta(days=1))
        .not_valid_after(now + datetime.timedelta(days=30))
        .add_extension(x509.SubjectAlternativeName([x509.DNSName(host)]), critical=False)
        .add_extension(x509.BasicConstraints(ca=False, path_length=None), critical=True)
        .sign(key, hashes.SHA256())
    )
    with open(key_path, "wb") as f:
        f.write(key.private_bytes(serialization.Encoding.PEM,
                                  serialization.PrivateFormat.TraditionalOpenSSL,
                                  serialization.NoEncryption()))
    with open(cert_path, "wb") as f:
        f.write(cert.public_bytes(serialization.Encoding.PEM))


class FakeUpstream(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        if "resp_token" in self.path:
            body = json.dumps({"ok": True, "data": "token:" + TOKEN_B[6:]}).encode("utf-8")
        else:
            body = json.dumps({"ok": True, "path": self.path}).encode("utf-8")
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Connection", "close")
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, *args):
        pass


def proxy_get(up_host, up_port, path, proxy_port, cafile):
    ctx = ssl.create_default_context(cafile=cafile)
    conn = http.client.HTTPSConnection("127.0.0.1", proxy_port, timeout=15, context=ctx)
    conn.set_tunnel(up_host, up_port)
    conn.request("GET", path)
    resp = conn.getresponse()
    data = resp.read()
    conn.close()
    return resp.status, data


def wait_for(predicate, timeout=5.0, step=0.05):
    end = time.time() + timeout
    while time.time() < end:
        if predicate():
            return True
        time.sleep(step)
    return predicate()


def test_find_token():
    assert sniffer.find_token(TOKEN_A) == TOKEN_A
    assert sniffer.find_token("x?token=" + TOKEN_A.replace("TOKEN:", "token:")) == TOKEN_A
    assert sniffer.find_token("ToKeN:" + TOKEN_A[6:]) == TOKEN_A
    enc = urllib.parse.quote(TOKEN_A, safe="")
    assert sniffer.find_token("GET /a?token=" + enc + " HTTP/1.1") == TOKEN_A
    enc_lower = urllib.parse.quote(TOKEN_A.replace("TOKEN:", "token:"), safe="")
    assert sniffer.find_token("token=" + enc_lower) == TOKEN_A
    assert sniffer.find_token('{"token":"' + TOKEN_A.replace("TOKEN:", "Token:") + '"}') == TOKEN_A
    assert sniffer.find_token("nothing here TOKEN:1:2") is None
    assert sniffer.find_token("") is None
    older = "TOKEN:1:2:11111111-1111-1111-1111-111111111111"
    assert sniffer.find_token(older + " then " + TOKEN_A) == TOKEN_A
    print("ok  token recognition (case-insensitive + url-encoded + latest)")


def test_ca_and_host_cert(tmp):
    assert sniffer.ensure_ca()
    assert os.path.exists(sniffer.CA_CERT) and os.path.exists(sniffer.CA_KEY)
    assert sniffer.ca_thumbprint() and len(sniffer.ca_thumbprint()) == 40
    ctx = sniffer._host_context("localhost")
    assert ctx is not None
    assert os.path.exists(os.path.join(sniffer.HOST_CERT_DIR, "localhost.pem"))
    print("ok  local CA + per-host certificate generation")


def test_mitm_roundtrip(tmp):
    # 临时改到自检目录，避免污染真实 data/
    port = pick_free_port()
    sniffer.PORT = port
    sniffer.TARGET_DOMAINS = ("localhost",)
    sniffer.AUTO_STOP_DELAY = 0.35
    sniffer.set_auto_stop(False)
    sniffer._upstream_ssl_context = lambda: ssl._create_unverified_context()
    sniffer.proxy_points_here = lambda: False
    sniffer.ca_trusted = lambda: True          # 自检不往系统证书库装证书
    sniffer.UPSTREAM["host"], sniffer.UPSTREAM["port"] = "", 0

    # 假上游：本地 HTTPS 服务，模拟上游返回 token
    up_cert = os.path.join(tmp, "up.pem")
    up_key = os.path.join(tmp, "up.key")
    make_self_signed("localhost", up_cert, up_key)
    upstream = http.server.ThreadingHTTPServer(("127.0.0.1", 0), FakeUpstream)
    up_ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    up_ctx.load_cert_chain(up_cert, up_key)
    upstream.socket = up_ctx.wrap_socket(upstream.socket, server_side=True)
    up_port = upstream.server_address[1]
    threading.Thread(target=upstream.serve_forever, kwargs={"poll_interval": 0.1}, daemon=True).start()

    ok, msg = sniffer.start(set_system_proxy=False)
    assert ok, msg

    # 1) 从请求 URL 抓取（URL 编码 + 小写 token 前缀）
    enc = urllib.parse.quote(TOKEN_A.replace("TOKEN:", "token:"), safe="")
    status, body = proxy_get("localhost", up_port, "/api/hello?token=" + enc, port, sniffer.CA_CERT)
    assert status == 200 and b'"ok": true' in body, (status, body[:120])
    assert wait_for(lambda: sniffer.status()["last_token"] == TOKEN_A), sniffer.status()["last_token"]
    assert sniffer.status()["last_host"] == "localhost"
    assert wait_for(lambda: os.path.exists(sniffer.TOKEN_FILE))
    with open(sniffer.TOKEN_FILE, "r", encoding="utf-8") as f:
        assert f.read().strip() == TOKEN_A
    assert "localhost" in sniffer.status()["seen_hosts"]
    print("ok  request URL capture through local HTTPS MITM + pass-through")

    # 2) 从响应体抓取（前缀不区分大小写）
    status, body = proxy_get("localhost", up_port, "/api/resp_token", port, sniffer.CA_CERT)
    assert status == 200
    assert wait_for(lambda: sniffer.status()["last_token"] == TOKEN_B), sniffer.status()["last_token"]
    history = sniffer.status()["history"]
    assert history[0]["token"] == TOKEN_B and history[1]["token"] == TOKEN_A
    print("ok  response body capture + history order")

    # 3) 非目标域名走隧道原样转发（不抓、不改）—— 这里用另一个 host 名直接校验隧道逻辑不崩
    #    （不实际连接外网：CONNECT 到未监听的端口应收到 502，而不是异常）
    s = socket.create_connection(("127.0.0.1", port), timeout=5)
    s.sendall(b"CONNECT example.invalid:443 HTTP/1.1\r\nHost: example.invalid:443\r\n\r\n")
    reply = s.recv(64)
    s.close()
    assert reply.startswith(b"HTTP/1.1 502"), reply[:40]
    print("ok  non-target host is tunnelled, unreachable -> 502 without crashing")

    # 4) 抓到 token 后按选项自动停止（并还原代理；自检里 proxy_points_here 恒 False）
    sniffer.set_auto_stop(True)
    enc_c = urllib.parse.quote(TOKEN_C, safe="")
    status, _ = proxy_get("localhost", up_port, "/api/third?token=" + enc_c, port, sniffer.CA_CERT)
    assert status == 200
    assert wait_for(lambda: sniffer.status()["last_token"] == TOKEN_C)
    assert wait_for(lambda: sniffer.status()["enabled"] is False, timeout=4.0)
    print("ok  auto stop after capture")

    upstream.shutdown()
    upstream.server_close()


def test_web_app():
    import app as webapp
    server = webapp.make_server(0)
    port = server.server_address[1]
    threading.Thread(target=server.serve_forever, kwargs={"poll_interval": 0.05}, daemon=True).start()
    base = "http://127.0.0.1:%d" % port
    jar = http.cookiejar.CookieJar()
    opener = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(jar))

    def req(path, body=None, method=None, raw_headers=None):
        data = None if body is None else json.dumps(body).encode("utf-8")
        headers = {"Accept": "application/json"}
        if data is not None:
            headers["Content-Type"] = "application/json"
        if raw_headers:
            headers.update(raw_headers)
        r = urllib.request.Request(base + path, data=data, headers=headers, method=method)
        try:
            with opener.open(r, timeout=8) as resp:
                return resp.status, resp.read().decode("utf-8"), resp.headers
        except urllib.error.HTTPError as e:
            return e.code, e.read().decode("utf-8"), e.headers

    try:
        st, html, headers = req("/")
        assert st == 200 and "text/html" in headers.get("Content-Type", "")
        assert "理享界" in html and "开启抓取" in html and "lock-screen" in html and "修改访问密码" in html
        assert "{{ app_name }}" not in html
        assert "12345687" not in html, "初始密码不应出现在页面源码里"

        # 未解锁：业务接口一律 401
        st, txt, _ = req("/api/status")
        assert st == 401 and json.loads(txt)["locked"] is True
        st, txt, _ = req("/api/start", {})
        assert st == 401
        st, txt, _ = req("/api/auth")
        a = json.loads(txt)
        assert st == 200 and a["ok"] and a["data"]["locked"] is True and a["data"]["is_default"] is True

        # 错误密码不解锁、不下发 Cookie
        st, txt, _ = req("/api/unlock", {"password": "wrong-pass"})
        d = json.loads(txt)
        assert st == 200 and d["ok"] is False and "不正确" in d["msg"], d
        assert len(jar) == 0
        # 非法 JSON 不应 500
        st, txt, _ = req("/api/unlock", method="POST", raw_headers={"Content-Type": "application/json"})
        # 无 body 时等价于空密码
        assert st == 200 and json.loads(txt)["ok"] is False

        # 初始密码 12345687 解锁（Cookie 生效）
        st, txt, _ = req("/api/unlock", {"password": webapp.INITIAL_PASSWORD})
        d = json.loads(txt)
        assert d["ok"] and d["locked"] is False and d["data"]["locked"] is False, d
        assert any(c.name == "lixiangjie_grabber" for c in jar)
        cookie = [c for c in jar if c.name == "lixiangjie_grabber"][0]
        assert cookie.has_nonstandard_attr("HttpOnly") and (cookie.value or "").startswith("v1.")
        assert json.loads(req("/api/auth")[1])["data"]["locked"] is False

        st, txt, _ = req("/api/status")
        data = json.loads(txt)
        assert st == 200 and data["ok"] and "enabled" in data["data"] and "history" in data["data"]
        assert data["data"]["is_default_password"] is True
        assert json.loads(req("/api/options", {"auto_stop_on_hit": False})[1])["data"]["auto_stop_on_hit"] is False
        assert json.loads(req("/api/options", {"auto_stop_on_hit": True})[1])["data"]["auto_stop_on_hit"] is True
        st, txt, _ = req("/no/such/path")
        assert st == 404

        # 篡改 Cookie 不能通过
        tampered = cookie.value[:-4] + ("0000" if not cookie.value.endswith("0000") else "1111")
        st, txt, _ = req("/api/status", raw_headers={"Cookie": "lixiangjie_grabber=" + tampered})
        assert st == 401, "tampered cookie must be rejected"

        # 修改密码：旧密码错拒绝，长度/相同校验，正确则生效
        assert json.loads(req("/api/password", {"current": "bad", "next": "abc12345"})[1])["ok"] is False
        assert json.loads(req("/api/password", {"current": webapp.INITIAL_PASSWORD, "next": "123"})[1])["ok"] is False
        assert json.loads(req("/api/password", {"current": webapp.INITIAL_PASSWORD, "next": webapp.INITIAL_PASSWORD})[1])["ok"] is False
        d = json.loads(req("/api/password", {"current": webapp.INITIAL_PASSWORD, "next": "abc12345"})[1])
        assert d["ok"] is True, d
        assert webapp.verify_password("abc12345") and not webapp.verify_password(webapp.INITIAL_PASSWORD)
        assert json.loads(req("/api/status")[1])["data"]["is_default_password"] is False

        # 锁定后旧密码失效、新密码生效
        d = json.loads(req("/api/lock", {})[1])
        assert d["ok"] is True and d["locked"] is True
        st, txt, _ = req("/api/status")
        assert st == 401
        assert json.loads(req("/api/unlock", {"password": webapp.INITIAL_PASSWORD})[1])["ok"] is False
        assert json.loads(req("/api/unlock", {"password": "abc12345"})[1])["ok"] is True
        st, txt, _ = req("/api/status")
        assert st == 200

        # 连续输错 5 次进入冷却
        req("/api/lock", {})
        for _ in range(5):
            req("/api/unlock", {"password": "nope-nope"})
        d = json.loads(req("/api/unlock", {"password": "abc12345"})[1])
        assert d["ok"] is False and "秒" in d["msg"], d
        webapp._fail_until = 0.0
        webapp._fail_count = 0
        print("ok  web UI page + password lock/unlock/change + cookie HMAC + status/options API (stdlib server)")
    finally:
        server.shutdown()
        server.server_close()


def main():
    tmp = tempfile.mkdtemp(prefix="grabber-selftest-")
    try:
        # 把 sniffer 的所有落盘路径指到临时目录
        sniffer.BASE_DIR = tmp
        sniffer.CERT_DIR = os.path.join(tmp, "certs")
        sniffer.HOST_CERT_DIR = os.path.join(sniffer.CERT_DIR, "hosts")
        sniffer.CA_CERT = os.path.join(sniffer.CERT_DIR, "sniff-ca.pem")
        sniffer.CA_KEY = os.path.join(sniffer.CERT_DIR, "sniff-ca.key")
        sniffer.STATE_FILE = os.path.join(tmp, "sniff_state.json")
        sniffer.TOKEN_FILE = os.path.join(tmp, "token.txt")
        sniffer.LOG_FILE = os.path.join(tmp, "_sniff.log")
        sniffer.BACKUP_FILE = os.path.join(tmp, "proxy_backup.json")
        with sniffer._lock:
            sniffer._state.update({
                "enabled": False, "last_token": "", "last_at": 0, "last_host": "",
                "hits": 0, "seen_hosts": [], "started_at": 0, "history": [],
                "auto_stop_on_hit": True,
            })

        test_find_token()
        test_ca_and_host_cert(tmp)
        test_mitm_roundtrip(tmp)
        test_web_app()
        print("ALL PASSED")
    finally:
        try:
            sniffer.stop(restore_proxy=False)
        except Exception:
            pass
        shutil.rmtree(tmp, ignore_errors=True)


if __name__ == "__main__":
    for stream in (sys.stdout, sys.stderr):
        try:
            stream.reconfigure(encoding="utf-8", errors="replace")
        except Exception:
            pass
    main()
