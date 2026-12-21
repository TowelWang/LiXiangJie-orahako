import test from "node:test"
import assert from "node:assert/strict"
import type { HttpResponse } from "@orahako/sdk"
import { XlbApi, normalizePayload } from "../src/api"
import {
  DEFAULT_CONFIG,
  describeFee,
  estimateFee,
  extractCode,
  extractToken,
  gcj2wgs,
  haversine,
  isValidToken,
  maskToken,
  moneyYuan,
  normalizeMileage,
  normalizeToken,
  parseDt,
  tokenAccountId,
  tokenUserId,
  wgs2gcj,
} from "../src/utils"

type Handler = (url: URL) => unknown

function mockHttp(handler: Handler) {
  const urls: URL[] = []
  const http = {
    async send(req: { url: string }): Promise<HttpResponse> {
      const u = new URL(req.url)
      urls.push(u)
      const body = JSON.stringify(handler(u))
      return {
        status: 200,
        headers: {},
        url: req.url,
        async text() {
          return body
        },
        async arrayBuffer() {
          return new TextEncoder().encode(body).buffer
        },
      }
    },
  }
  return { http, urls }
}

const TOKEN = "TOKEN:123:456:aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee"
const ACCOUNT = "12345678"

function localDt(d: Date): string {
  const p = (n: number) => (n < 10 ? `0${n}` : `${n}`)
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`
}

function freshDt(): string {
  return localDt(new Date(Date.now() - 60_000))
}

test("normalizePayload: 成功、登录失效、业务失败、格式异常", () => {
  const ok = normalizePayload({ ret: 1, code: "0", msg: "", data: { a: 1 } })
  assert.equal(ok.ok, true)
  assert.deepEqual(ok.data, { a: 1 })

  const expired = normalizePayload({ ret: 0, code: "-1002", msg: "whatever" })
  assert.equal(expired.ok, false)
  assert.equal(expired.code, "LOGIN_EXPIRED")

  const expiredText = normalizePayload({ ret: 0, code: "1", msg: "请先登录后再操作" })
  assert.equal(expiredText.code, "LOGIN_EXPIRED")

  const biz = normalizePayload({ ret: 0, code: "E42", msg: "余额不足" })
  assert.equal(biz.ok, false)
  assert.equal(biz.code, "E42")
  assert.equal(biz.msg, "余额不足")

  const bad = normalizePayload("not-json-object")
  assert.equal(bad.ok, false)
  assert.equal(bad.code, "BAD_JSON")
})

test("token 解析与脱敏", () => {
  assert.equal(extractToken(TOKEN), TOKEN)
  assert.equal(extractToken(`https://client3.uqbike.cn/x?token=${TOKEN}&a=1`), TOKEN)
  assert.equal(
    extractToken("https://x/?token=TOKEN%3A123%3A456%3Aaaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee"),
    TOKEN
  )
  // 取最后一个（最新的）
  const older = "TOKEN:1:2:11111111-1111-1111-1111-111111111111"
  assert.equal(extractToken(`${older} and then ${TOKEN}`), TOKEN)
  assert.equal(extractToken("nothing here"), null)
  assert.equal(isValidToken(TOKEN), true)
  assert.equal(isValidToken("TOKEN:1:2"), false)
  assert.equal(tokenAccountId(TOKEN), "123")
  assert.equal(tokenUserId(TOKEN), "456")
  assert.equal(maskToken(TOKEN), "TOKEN:123:456:aaaa-****-****-****-eeee")
  assert.equal(maskToken(""), "")

  // TOKEN 前缀大小写兼容：token: / Token: / tOkEn: 都能识别，并统一规范为大写 TOKEN:
  const lower = TOKEN.replace("TOKEN:", "token:")
  const mixed = TOKEN.replace("TOKEN:", "ToKeN:")
  assert.equal(normalizeToken(lower), TOKEN)
  assert.equal(normalizeToken(mixed), TOKEN)
  assert.equal(normalizeToken(TOKEN), TOKEN)
  assert.equal(extractToken(lower), TOKEN)
  assert.equal(extractToken(mixed), TOKEN)
  assert.equal(extractToken(`https://client3.uqbike.cn/x?token=${lower}&a=1`), TOKEN)
  assert.equal(extractToken("https://x/?token=token%3A123%3A456%3Aaaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee"), TOKEN)
  assert.equal(extractToken("https://x/?token=ToKeN%3A123%3A456%3Aaaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee"), TOKEN)
  assert.equal(extractToken("token=TOKEN%3A123%3A456%3Aaaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee"), TOKEN)
  assert.equal(isValidToken(lower), true)
  assert.equal(isValidToken(mixed), true)
  assert.equal(isValidToken("token:1:2"), false)
  assert.equal(tokenAccountId(lower), "123")
  assert.equal(tokenUserId(mixed), "456")
  assert.equal(maskToken(lower), "TOKEN:123:456:aaaa-****-****-****-eeee")
  // 不是 token=... 形态的 %3A 编码串不会被误拼成 Token
  assert.equal(extractToken("xx=token%3A123%3A456%3Aaaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee"), null)
})

test("extractCode 从二维码文本里抠车码", () => {
  assert.equal(extractCode("12345678"), "12345678")
  assert.equal(extractCode("https://m.uqbike.cn/scan?code=87654321&x=1"), "87654321")
  assert.equal(extractCode("https://x/ride/20240102/abc"), "20240102")
  assert.equal(extractCode("编号 123456 号车"), "123456")
  assert.equal(extractCode(""), "")
  assert.equal(extractCode("abc"), "")
})

test("里程 / 金额 / 时间归一", () => {
  // 600 秒骑 1520「米」→ 1.52 km（否则平均速度 9 km/h 以上会超过 40 的判定）
  assert.equal(normalizeMileage(1520, 600), 1.52)
  // 已经按公里给的小数保持
  assert.equal(normalizeMileage(1.52, 600), 1.52)
  assert.equal(normalizeMileage(0, 600), 0)
  assert.equal(normalizeMileage("bad", 600), 0)

  assert.equal(moneyYuan(250), 2.5)
  assert.equal(moneyYuan(0), 0)
  assert.equal(moneyYuan(1.5), 1.5)
  assert.equal(moneyYuan("bad"), 0)

  assert.equal(parseDt("2026-12-19 10:00:00"), Math.floor(new Date(2026, 11, 19, 10, 0, 0).getTime() / 1000))
  assert.equal(parseDt("2026/12/19 10:00"), Math.floor(new Date(2026, 11, 19, 10, 0, 0).getTime() / 1000))
  assert.equal(parseDt("bad"), null)
})

test("坐标系换算与距离", () => {
  const lat = 39.9345
  const lng = 119.6106
  const [glat, glng] = wgs2gcj(lat, lng)
  assert.ok(glat !== lat || glng !== lng)
  assert.ok(Math.abs(glat - lat) < 0.01 && Math.abs(glng - lng) < 0.01)
  const [wlat, wlng] = gcj2wgs(glat, glng)
  assert.ok(Math.abs(wlat - lat) < 1e-4 && Math.abs(wlng - lng) < 1e-4)
  // 境外不纠偏
  assert.deepEqual(wgs2gcj(35.68, 139.76), [35.68, 139.76])

  const d = haversine(lat, lng, lat + 0.01, lng)
  assert.ok(d > 1100 && d < 1120, `unexpected distance ${d}`)
  assert.equal(haversine(lat, lng, lat, lng), 0)
})

test("计费描述与估算", () => {
  const fee = { baseTime: 10, baseTimeFee: 100, overTime: 5, overTimeFee: 50, areaMoney: 200 }
  const text = describeFee(fee)
  assert.match(text, /前 10 分钟 1\.00 元/)
  assert.match(text, /每 5 分钟 0\.50 元/)
  assert.match(text, /区外调度费 2\.00 元/)
  assert.equal(estimateFee(fee, 5), 1)
  assert.equal(estimateFee(fee, 10), 1)
  assert.equal(estimateFee(fee, 15), 1.5)
  assert.equal(estimateFee(fee, 16), 2)
  assert.equal(describeFee(null), "")
})

test("XlbApi 请求拼 token 与 accountId", async () => {
  const { http, urls } = mockHttp((u) => {
    if (u.pathname.endsWith("/user/getByUserId.do")) return { ret: 1, data: { phone: "13800000000" } }
    return { ret: 1, data: null }
  })
  const api = new XlbApi(http, TOKEN, { ...DEFAULT_CONFIG })
  const r = await api.userInfo()
  assert.equal(r.ok, true)
  assert.equal(r.data?.phone, "13800000000")
  assert.equal(urls.length, 1)
  assert.equal(urls[0].searchParams.get("token"), TOKEN)
  assert.equal(urls[0].searchParams.get("adAccountId"), "11423")
  assert.equal(api.accountId, "123")
})

test("XlbApi.resolveCode：8 位直通、6 位走校验、附近反查", async () => {
  {
    const { http, urls } = mockHttp(() => ({ ret: 1, data: null }))
    const api = new XlbApi(http, TOKEN)
    const r = await api.resolveCode("12345678")
    assert.equal(r.ok, true)
    assert.equal(r.data?.user_code, "12345678")
    assert.equal(urls.length, 0)
  }
  {
    const { http } = mockHttp((u) => {
      if (u.pathname.endsWith("/machine/isSupport.do")) return { ret: 1, data: null }
      return { ret: 1, data: null }
    })
    const api = new XlbApi(http, TOKEN)
    const r = await api.resolveCode("1234567")
    assert.equal(r.ok, true)
    assert.equal(r.data?.resolved_by, "support")
  }
  {
    const { http, urls } = mockHttp((u) => {
      if (u.pathname.endsWith("/machine/isSupport.do")) return { ret: 0, msg: "车辆不存在" }
      if (u.pathname.endsWith("/machineStatus/getNearMachine.do")) {
        return {
          ret: 1,
          data: [
            {
              userCode: "88888888",
              machineNO: "1234567",
              socPercent: 90,
              lat: 39.9345,
              lon: 119.6106,
              posDt: freshDt(),
            },
          ],
        }
      }
      return { ret: 0, msg: "unexpected" }
    })
    const api = new XlbApi(http, TOKEN)
    const r = await api.resolveCode("1234567")
    assert.equal(r.ok, true)
    assert.equal(r.data?.resolved_by, "nearby")
    assert.equal(r.data?.user_code, "88888888")
    assert.ok(urls.some((u) => u.pathname.endsWith("/machineStatus/getNearMachine.do")))
  }
})

test("XlbApi.nearby：过滤、排序、没电隐藏与自动扩大范围", async () => {
  const center = { lat: 39.9345, lng: 119.6106 }
  const machine = (over: Record<string, unknown>) => ({
    userCode: "A",
    machineNO: "A",
    socPercent: 80,
    lat: center.lat,
    lon: center.lng,
    posDt: freshDt(),
    ...over,
  })
  {
    const { http } = mockHttp((u) => {
      if (u.pathname.endsWith("/machineStatus/getNearMachine.do")) {
        return {
          ret: 1,
          data: [
            machine({ userCode: "NEAR", machineNO: "NEAR", lat: center.lat + 0.002 }),
            machine({ userCode: "FAR", machineNO: "FAR", lat: center.lat + 0.05 }),
            machine({ userCode: "EMPTY", machineNO: "EMPTY", socPercent: 0 }),
          ],
        }
      }
      return { ret: 0 }
    })
    const api = new XlbApi(http, TOKEN, { ...DEFAULT_CONFIG, radius: 1000, limit: 40 })
    const r = await api.nearby(center.lat, center.lng, 1000, 40)
    assert.equal(r.ok, true)
    const d = r.data
    assert.ok(d)
    assert.equal(d.radius, 1000)
    assert.equal(d.hidden, 1)
    assert.equal(d.total, 3)
    assert.equal(d.rideable, 2)
    assert.equal(d.machines.length, 1)
    assert.equal(d.in_radius, 1)
    assert.equal(d.machines[0].user_code, "NEAR")
    assert.ok(d.machines[0].distance !== null && d.machines[0].distance < 1000)
    assert.equal(d.expanded_from, undefined)
  }
  {
    // 半径 500 内没有车，但 10km 内有 → 本地自动扩大（不再发第二次请求）
    const { http, urls } = mockHttp((u) => {
      if (u.pathname.endsWith("/machineStatus/getNearMachine.do")) {
        return { ret: 1, data: [machine({ userCode: "MID", machineNO: "MID", lat: center.lat + 0.05 })] }
      }
      return { ret: 0 }
    })
    const api = new XlbApi(http, TOKEN, { ...DEFAULT_CONFIG, radius: 500, limit: 40 })
    const r = await api.nearby(center.lat, center.lng, 500, 40)
    assert.equal(r.ok, true)
    const d = r.data
    assert.ok(d)
    assert.equal(d.radius, 10000)
    assert.equal(d.expanded_from, 500)
    assert.equal(d.expanded_to, 10000)
    assert.equal(d.machines.length, 1)
    assert.equal(urls.filter((u) => u.pathname.endsWith("/machineStatus/getNearMachine.do")).length, 1)
  }
})

test("XlbApi.nearby：一次拉全量车辆池，换中心/半径本地筛选，force 才重新请求", async () => {
  const center = { lat: 39.9345, lng: 119.6106 }
  let calls = 0
  const { http, urls } = mockHttp((u) => {
    if (u.pathname.endsWith("/machineStatus/getNearMachine.do")) {
      calls += 1
      return {
        ret: 1,
        data: [
          { userCode: "NEAR", machineNO: "NEAR", socPercent: 80, lat: center.lat, lon: center.lng, posDt: freshDt() },
          { userCode: "FAR", machineNO: "FAR", socPercent: 70, lat: center.lat + 0.05, lon: center.lng, posDt: freshDt() },
        ],
      }
    }
    return { ret: 0 }
  })
  const api = new XlbApi(http, TOKEN, { ...DEFAULT_CONFIG, radius: 1000, limit: 40 })

  const r1 = await api.nearby(center.lat, center.lng, 1000, 40)
  assert.equal(r1.ok, true)
  assert.equal(r1.data?.in_radius, 1)
  assert.equal(r1.data?.machines.length, 1)
  assert.equal(calls, 1)
  const first = urls.find((u) => u.pathname.endsWith("/machineStatus/getNearMachine.do"))
  assert.equal(first?.searchParams.get("radius"), "20000")

  // 换中心、换半径：都从同一份车辆池本地筛，不再请求接口
  const r2 = await api.nearby(center.lat + 0.003, center.lng, 500, 40)
  assert.equal(r2.ok, true)
  assert.equal(r2.data?.machines.length, 1)
  assert.ok((r2.data?.machines[0].distance ?? 0) > 300 && (r2.data?.machines[0].distance ?? 0) < 400)
  const r3 = await api.nearby(center.lat, center.lng, 10000, 40)
  assert.equal(r3.data?.in_radius, 2)
  assert.equal(calls, 1)

  // force=true 才重新拉全量
  const r4 = await api.nearby(center.lat, center.lng, 1000, 40, true, true)
  assert.equal(r4.data?.machines.length, 1)
  assert.equal(calls, 2)

  // 清空缓存后下一次重新请求
  api.clearNearbyPool()
  await api.nearby(center.lat, center.lng, 1000, 40)
  assert.equal(calls, 3)
})

test("XlbApi.nearby：默认上限一次返回 40 辆以上全部可骑车辆", async () => {
  const data = Array.from({ length: 60 }, (_, i) => ({
    userCode: `C${i}`,
    machineNO: `M${i}`,
    socPercent: 80,
    lat: 39.9345 + i * 0.0001,
    lon: 119.6106,
    posDt: freshDt(),
  }))
  const { http } = mockHttp((u) =>
    u.pathname.endsWith("/machineStatus/getNearMachine.do") ? { ret: 1, data } : { ret: 0 }
  )
  const api = new XlbApi(http, TOKEN, { ...DEFAULT_CONFIG, radius: 3000 })
  const r = await api.nearby(39.9345, 119.6106, 3000, DEFAULT_CONFIG.limit)
  assert.equal(r.ok, true)
  assert.equal(r.data?.in_radius, 60)
  assert.equal(r.data?.machines.length, 60)
})

test("XlbApi.borrow：完整解锁编排（录入→校验→状态→订单→解锁）", async () => {
  let borrowing = 0
  const { http, urls } = mockHttp((u) => {
    const p = u.pathname
    if (p.endsWith("/machine/addNum.do")) return { ret: 1, data: null }
    if (p.endsWith("/machine/isSupport.do")) return { ret: 1, data: null }
    if (p.endsWith("/machineStatus/getByMachineNO.do")) {
      return { ret: 1, data: { socPercent: 75, inGeo: true, lat: 39.9345, lon: 119.6106 } }
    }
    if (p.endsWith("/machine/getBorrowing.do")) {
      // 进入 borrow 时还没有订单
      return borrowing > 0 ? { ret: 1, data: {} } : { ret: 1, data: null }
    }
    if (p.endsWith("/machine/lastUse.do")) return { ret: 1, data: "POS-9" }
    if (p.endsWith("/machine/validPopUp.do")) return { ret: 1, data: { tooFarPopUp: true } }
    if (p.endsWith("/machine/borrowBike.do")) {
      borrowing += 1
      return { ret: 1, data: { orderNo: "ORD-1" } }
    }
    return { ret: 0, msg: "unexpected " + p }
  })
  const api = new XlbApi(http, TOKEN)
  const r = await api.borrow(ACCOUNT)
  assert.equal(r.ok, true)
  assert.equal(r.msg, "解锁成功")
  assert.equal(r.data?.order_no, "ORD-1")
  assert.equal(r.data?.user_code, ACCOUNT)
  assert.equal(typeof r.data?.start_ts, "number")

  const indexOf = (suffix: string) => urls.findIndex((u) => u.pathname.endsWith(suffix))
  assert.ok(indexOf("/machine/addNum.do") >= 0)
  assert.ok(indexOf("/machine/addNum.do") < indexOf("/machine/borrowBike.do"))
  const borrowUrl = urls[indexOf("/machine/borrowBike.do")]
  assert.equal(borrowUrl.searchParams.get("userCode"), ACCOUNT)
  assert.equal(borrowUrl.searchParams.get("borrowPosLogId"), "POS-9")
  assert.ok(urls.some((u) => u.pathname.endsWith("/machine/validPopUp.do")))
  assert.ok(r.steps && r.steps.length > 0)
  assert.ok(r.warnings && r.warnings.some((w) => w.includes("有点远")))
})

test("XlbApi.borrow：已有订单与正在骑这辆的判定", async () => {
  const base = (u: URL) => {
    const p = u.pathname
    if (p.endsWith("/machine/addNum.do") || p.endsWith("/machine/isSupport.do") || p.endsWith("/machine/lastUse.do") || p.endsWith("/machine/validPopUp.do")) {
      return { ret: 1, data: null }
    }
    if (p.endsWith("/machineStatus/getByMachineNO.do")) return { ret: 1, data: { socPercent: 88 } }
    return { ret: 1, data: null }
  }
  {
    const { http, urls } = mockHttp((u) => {
      if (u.pathname.endsWith("/machine/getBorrowing.do")) {
        return { ret: 1, data: { orderNo: "O-OTHER", userCode: "99999999" } }
      }
      return base(u)
    })
    const api = new XlbApi(http, TOKEN)
    const r = await api.borrow(ACCOUNT)
    assert.equal(r.ok, false)
    assert.equal(r.code, "HAS_ORDER")
    assert.ok(!urls.some((u) => u.pathname.endsWith("/machine/borrowBike.do")))
  }
  {
    const { http } = mockHttp((u) => {
      if (u.pathname.endsWith("/machine/getBorrowing.do")) {
        return { ret: 1, data: { orderNo: "O-MINE", userCode: ACCOUNT } }
      }
      return base(u)
    })
    const api = new XlbApi(http, TOKEN)
    const r = await api.borrow(ACCOUNT)
    assert.equal(r.ok, false)
    assert.equal(r.code, "ALREADY_RIDING")
    assert.equal(r.data?.order_no, "O-MINE")
    assert.ok(r.steps && r.steps.some((s) => s.step === "已有订单" && s.ok === false))
  }
})

test("XlbApi.returnBike：还车成功并核对订单已结束", async () => {
  let returned = false
  const { http, urls } = mockHttp((u) => {
    if (u.pathname.endsWith("/machine/returnBike.do")) {
      returned = true
      return { ret: 1, data: null }
    }
    if (u.pathname.endsWith("/machine/getBorrowing.do")) {
      return { ret: 1, data: returned ? {} : { orderNo: "ORD-1", userCode: ACCOUNT } }
    }
    return { ret: 0, msg: "unexpected" }
  })
  const api = new XlbApi(http, TOKEN)
  const r = await api.returnBike("ORD-1", ACCOUNT, true)
  assert.equal(r.ok, true)
  assert.equal(r.msg, "还车成功")
  assert.equal(r.data?.verified, true)
  const ret = urls.find((u) => u.pathname.endsWith("/machine/returnBike.do"))
  assert.ok(ret)
  assert.equal(ret.searchParams.get("orderNo"), "ORD-1")
  assert.equal(ret.searchParams.get("dispatchType"), "1")
  // 只该还一次
  assert.equal(urls.filter((u) => u.pathname.endsWith("/machine/returnBike.do")).length, 1)
})

test("XlbApi.returnBike：订单仍在时会补还一次，仍在则报 STILL_RIDING", async () => {
  const { http, urls } = mockHttp((u) => {
    if (u.pathname.endsWith("/machine/returnBike.do")) return { ret: 1, data: null }
    if (u.pathname.endsWith("/machine/getBorrowing.do")) {
      return { ret: 1, data: { orderNo: "ORD-2", userCode: ACCOUNT } }
    }
    return { ret: 0 }
  })
  const api = new XlbApi(http, TOKEN)
  const r = await api.returnBike("ORD-2", ACCOUNT, true)
  assert.equal(r.ok, false)
  assert.equal(r.code, "STILL_RIDING")
  assert.equal(urls.filter((u) => u.pathname.endsWith("/machine/returnBike.do")).length, 2)
})

test("XlbApi.ring：paramName=9 控车指令", async () => {
  const { http, urls } = mockHttp(() => ({ ret: 1, data: null }))
  const api = new XlbApi(http, TOKEN)
  const r = await api.ring(ACCOUNT, "M-01")
  assert.equal(r.ok, true)
  assert.equal(urls.length, 1)
  assert.ok(urls[0].pathname.endsWith("/terControl/sendControl.do"))
  assert.equal(urls[0].searchParams.get("paramName"), "9")
  assert.equal(urls[0].searchParams.get("userCode"), ACCOUNT)
  assert.equal(urls[0].searchParams.get("machineNO"), "M-01")
})

test("XlbApi.currentOrder 与 rideLogs 归一", async () => {
  {
    let called = 0
    const { http } = mockHttp(() => {
      called += 1
      if (called === 1) return { ret: 1, data: { orderNo: "O9", userCode: ACCOUNT, startTime: localDt(new Date(Date.now() - 120_000)) } }
      return { ret: 1, data: {} }
    })
    const api = new XlbApi(http, TOKEN)
    const active = await api.currentOrder()
    assert.equal(active.ok, true)
    assert.equal(active.data?.order_no, "O9")
    assert.equal(active.data?.user_code, ACCOUNT)
    assert.ok((active.data?.elapsed ?? 0) >= 119)
    const none = await api.currentOrder()
    assert.equal(none.ok, true)
    assert.equal(none.data, null)
  }
  {
    const { http } = mockHttp((u) => {
      if (u.pathname.endsWith("/rideLog/queryPage.do")) {
        return {
          ret: 1,
          total: 1,
          data: [
            {
              orderNO: "O1",
              userCode: ACCOUNT,
              machineNO: "M8",
              startTime: "2026-12-19 10:00:00",
              endTime: "2026-12-19 10:10:00",
              mileage: 1520,
              money: 250,
            },
          ],
        }
      }
      return { ret: 0 }
    })
    const api = new XlbApi(http, TOKEN)
    const r = await api.rideLogs(1, 10)
    assert.equal(r.ok, true)
    assert.equal(r.data?.total, 1)
    const row = r.data?.rows[0]
    assert.ok(row)
    assert.equal(row.order_no, "O1")
    assert.equal(row.duration, 600)
    assert.equal(row.mileage, 1.52)
    assert.equal(row.mileage_raw, 1520)
    assert.equal(row.money, 2.5)
  }
})
