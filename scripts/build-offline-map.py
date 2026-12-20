# -*- coding: utf-8 -*-
"""把运营区（燕山大学东/西校区周边）的高德瓦片拼成一张离线底图。

用法：python scripts/build-offline-map.py
输出：src/assets/map-offline.ts（base64 data URL，LeafletMap.tsx 直接 import，打包内联进 JS）
说明：瓦片为 GCJ-02，业务坐标 WGS-84；离线覆盖边界写在 LeafletMap.tsx 的 OFFLINE_BOUNDS。
"""
import concurrent.futures
import io
import math
import os
import sys
import urllib.request

from PIL import Image

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT_PATH = os.path.join(ROOT, "src", "assets", "map-offline.ts")
Z = 17
# 覆盖燕山大学东/西校区与周边（WGS-84）：lat_min, lng_min, lat_max, lng_max
WGS = (39.8925, 119.5140, 39.9170, 119.5505)
URL = "https://webrd0{s}.is.autonavi.com/appmaptile?lang=zh_cn&size=1&scale=1&style=8&x={x}&y={y}&z={z}"
QUALITY = 68


def _transform_lat(x, y):
    ret = -100.0 + 2.0 * x + 3.0 * y + 0.2 * y * y + 0.1 * x * y + 0.2 * math.sqrt(abs(x))
    ret += (20.0 * math.sin(6.0 * x * math.pi) + 20.0 * math.sin(2.0 * x * math.pi)) * 2.0 / 3.0
    ret += (20.0 * math.sin(y * math.pi) + 40.0 * math.sin(y / 3.0 * math.pi)) * 2.0 / 3.0
    ret += (160.0 * math.sin(y / 12.0 * math.pi) + 320 * math.sin(y * math.pi / 30.0)) * 2.0 / 3.0
    return ret


def _transform_lng(x, y):
    ret = 300.0 + x + 2.0 * y + 0.1 * x * x + 0.1 * x * y + 0.1 * math.sqrt(abs(x))
    ret += (20.0 * math.sin(6.0 * x * math.pi) + 20.0 * math.sin(2.0 * x * math.pi)) * 2.0 / 3.0
    ret += (20.0 * math.sin(x * math.pi) + 40.0 * math.sin(x / 3.0 * math.pi)) * 2.0 / 3.0
    ret += (150.0 * math.sin(x / 12.0 * math.pi) + 300.0 * math.sin(x / 30.0 * math.pi)) * 2.0 / 3.0
    return ret


def wgs2gcj(lat, lng):
    a = 6378245.0
    ee = 0.00669342162296594323
    dlat = _transform_lat(lng - 105.0, lat - 35.0)
    dlng = _transform_lng(lng - 105.0, lat - 35.0)
    radlat = lat / 180.0 * math.pi
    magic = math.sin(radlat)
    magic = 1 - ee * magic * magic
    sm = math.sqrt(magic)
    dlat = (dlat * 180.0) / ((a * (1 - ee)) / (magic * sm) * math.pi)
    dlng = (dlng * 180.0) / (a / sm * math.cos(radlat) * math.pi)
    return lat + dlat, lng + dlng


def lng_px(lng, z=Z):
    return (lng + 180.0) / 360.0 * 256.0 * (2 ** z)


def lat_px(lat, z=Z):
    return (1.0 - math.asinh(math.tan(math.radians(lat))) / math.pi) / 2.0 * 256.0 * (2 ** z)


def main():
    s, w = wgs2gcj(WGS[0], WGS[1])
    n, e = wgs2gcj(WGS[2], WGS[3])
    print("GCJ bounds: (%.13f, %.14f, %.13f, %.14f)" % (s, w, n, e))
    left, right, top, bottom = lng_px(w), lng_px(e), lat_px(n), lat_px(s)
    x0, x1 = int(left // 256), int((right - 1e-6) // 256)
    y0, y1 = int(top // 256), int((bottom - 1e-6) // 256)
    width, height = int(round(right - left)), int(round(bottom - top))
    tasks = [(x, y) for y in range(y0, y1 + 1) for x in range(x0, x1 + 1)]
    print("tiles:", len(tasks), "-> image %dx%d" % (width, height))

    proxies = urllib.request.getproxies()
    handler = urllib.request.ProxyHandler(proxies) if proxies else urllib.request.ProxyHandler({})
    opener = urllib.request.build_opener(handler)

    def fetch(tile):
        x, y = tile
        url = URL.format(s=(x + y) % 4 + 1, x=x, y=y, z=Z)
        err = None
        for _ in range(3):
            try:
                req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0", "Accept": "image/png,image/*;q=0.8"})
                return x, y, opener.open(req, timeout=25).read()
            except Exception as exc:
                err = exc
        raise RuntimeError("tile failed %s,%s: %s" % (x, y, err))

    canvas = Image.new("RGB", ((x1 - x0 + 1) * 256, (y1 - y0 + 1) * 256), (223, 231, 238))
    with concurrent.futures.ThreadPoolExecutor(max_workers=10) as pool:
        for x, y, data in pool.map(fetch, tasks):
            tile = Image.open(io.BytesIO(data)).convert("RGB")
            canvas.paste(tile, ((x - x0) * 256, (y - y0) * 256))
    ox, oy = int(round(left - x0 * 256)), int(round(top - y0 * 256))
    image = canvas.crop((ox, oy, ox + width, oy + height))
    os.makedirs(os.path.dirname(OUT_PATH), exist_ok=True)
    buf = io.BytesIO()
    image.save(buf, "WEBP", quality=QUALITY, method=6)
    raw = buf.getvalue()
    import base64
    data_url = "data:image/webp;base64," + base64.b64encode(raw).decode("ascii")
    with open(OUT_PATH, "w", encoding="utf-8", newline="\n") as f:
        f.write("// 由 scripts/build-offline-map.py 生成，请勿手改\n")
        f.write("export const OFFLINE_MAP_DATA_URL =\n  \"%s\"\n" % data_url)
    print("saved", OUT_PATH, os.path.getsize(OUT_PATH), "bytes (webp %d bytes)" % len(raw))


if __name__ == "__main__":
    main()
