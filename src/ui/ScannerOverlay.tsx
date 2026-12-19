import { useEffect, useRef, useState, type FormEvent } from "react"
import { createPortal } from "react-dom"
import jsQR from "jsqr"
import { X } from "lucide-react"
import { Button, Input } from "@orahako/ui-primitives"
import type { XlbTranslate } from "../ui-types"
import { extractCode } from "../utils"

interface BarcodeHit {
  rawValue?: string
}
interface BarcodeDetectorLike {
  detect(source: CanvasImageSource): Promise<BarcodeHit[]>
}
type BarcodeDetectorCtor = new (options?: { formats?: string[] }) => BarcodeDetectorLike

function getDetectorCtor(): BarcodeDetectorCtor | null {
  const w: Window & { BarcodeDetector?: BarcodeDetectorCtor } = window
  return typeof w.BarcodeDetector === "function" ? w.BarcodeDetector : null
}

type ScanPhase = "starting" | "scanning" | "error"
type ScanErrorKey = "" | "permissionDenied" | "cameraFail" | "insecure"

export interface ScannerOverlayProps extends XlbTranslate {
  onClose: () => void
  onCode: (code: string) => void
}

/**
 * 全屏扫码层：优先 BarcodeDetector，连续识别不到时自动降级到 jsQR。
 * 通过 portal 挂到 document.body，避免受页面进场 transform 影响。
 */
export function ScannerOverlay({ t, onClose, onCode }: ScannerOverlayProps) {
  const videoRef = useRef<HTMLVideoElement | null>(null)
  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const streamRef = useRef<MediaStream | null>(null)
  const timerRef = useRef<number | null>(null)
  const foundRef = useRef(false)
  const closeRef = useRef(onClose)
  const codeRef = useRef(onCode)
  closeRef.current = onClose
  codeRef.current = onCode

  const [phase, setPhase] = useState<ScanPhase>("starting")
  const [errorKey, setErrorKey] = useState<ScanErrorKey>("")
  const [notice, setNotice] = useState(false)
  const [manual, setManual] = useState("")

  useEffect(() => {
    let cancelled = false
    const prevOverflow = document.body.style.overflow
    document.body.style.overflow = "hidden"

    const finish = (code: string) => {
      if (cancelled || foundRef.current) return
      foundRef.current = true
      codeRef.current(code)
      closeRef.current()
    }

    const start = async () => {
      if (
        typeof navigator === "undefined" ||
        !navigator.mediaDevices ||
        typeof navigator.mediaDevices.getUserMedia !== "function"
      ) {
        setErrorKey("insecure")
        setPhase("error")
        return
      }
      let stream: MediaStream
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          audio: false,
          video: { facingMode: { ideal: "environment" } },
        })
      } catch (error) {
        if (cancelled) return
        const name = error instanceof Error ? error.name : ""
        const denied = name === "NotAllowedError" || name === "PermissionDeniedError" || name === "SecurityError"
        setErrorKey(denied ? "permissionDenied" : "cameraFail")
        setPhase("error")
        return
      }
      if (cancelled) {
        for (const track of stream.getTracks()) track.stop()
        return
      }
      streamRef.current = stream
      const video = videoRef.current
      if (!video) return
      video.srcObject = stream
      try {
        await video.play()
      } catch {
        /* 某些 WebView 需要用户手势后才真正开播，下面的 tick 会在就绪后继续 */
      }
      if (cancelled) return
      setPhase("scanning")

      const Ctor = getDetectorCtor()
      let detector: BarcodeDetectorLike | null = null
      if (Ctor) {
        try {
          detector = new Ctor({ formats: ["qr_code"] })
        } catch {
          detector = null
        }
      }
      let bdMiss = 0
      let bdDead = detector === null

      const schedule = () => {
        timerRef.current = window.setTimeout(() => {
          void tick()
        }, 180)
      }

      const tick = async () => {
        if (cancelled || foundRef.current) return
        const v = videoRef.current
        const canvas = canvasRef.current
        const ctx = canvas ? canvas.getContext("2d", { willReadFrequently: true }) : null
        if (v && canvas && ctx && v.readyState >= 2 && v.videoWidth > 0 && v.videoHeight > 0) {
          const scale = Math.min(1, 640 / v.videoWidth)
          const w = Math.max(1, Math.round(v.videoWidth * scale))
          const h = Math.max(1, Math.round(v.videoHeight * scale))
          if (canvas.width !== w) canvas.width = w
          if (canvas.height !== h) canvas.height = h
          ctx.drawImage(v, 0, 0, w, h)
          let text = ""
          if (detector && !bdDead) {
            try {
              const codes = await detector.detect(canvas)
              const first = codes[0]
              if (first && first.rawValue) {
                text = first.rawValue
              } else {
                bdMiss += 1
                if (bdMiss > 6) bdDead = true
              }
            } catch {
              bdDead = true
            }
          }
          if (!text && bdDead) {
            try {
              const frame = ctx.getImageData(0, 0, w, h)
              const hit = jsQR(frame.data, w, h, { inversionAttempts: "dontInvert" })
              if (hit && hit.data) text = hit.data
            } catch {
              /* 忽略单帧解码异常 */
            }
          }
          if (cancelled || foundRef.current) return
          if (text) {
            const code = extractCode(text)
            if (code) {
              finish(code)
              return
            }
            setNotice(true)
          }
        }
        if (!cancelled && !foundRef.current) schedule()
      }

      schedule()
    }

    void start()

    return () => {
      cancelled = true
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current)
        timerRef.current = null
      }
      const stream = streamRef.current
      streamRef.current = null
      if (stream) {
        for (const track of stream.getTracks()) track.stop()
      }
      const video = videoRef.current
      if (video) {
        video.srcObject = null
      }
      document.body.style.overflow = prevOverflow
    }
  }, [])

  const submitManual = (event: FormEvent) => {
    event.preventDefault()
    const raw = manual.trim()
    if (!raw || foundRef.current) return
    const code = extractCode(raw) || raw.replace(/[^0-9a-zA-Z]/g, "")
    if (!code) return
    foundRef.current = true
    codeRef.current(code)
    closeRef.current()
  }

  return createPortal(
    <div
      className="fixed inset-0 z-50 flex flex-col bg-black/95 text-white"
      role="dialog"
      aria-modal="true"
      aria-label={t("scan.title")}
    >
      <div
        className="flex items-center justify-between gap-2 px-4 pb-3"
        style={{ paddingTop: "max(1rem, var(--safe-area-inset-top, env(safe-area-inset-top, 0px)))" }}
      >
        <div className="min-w-0">
          <h2 className="text-base font-semibold">{t("scan.title")}</h2>
          <p className="truncate text-xs text-white/70">{t("scan.hint")}</p>
        </div>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          className="shrink-0 text-white hover:bg-white/15 hover:text-white"
          onClick={onClose}
          aria-label={t("scan.close")}
        >
          <X />
        </Button>
      </div>

      <div className="mx-auto flex w-full max-w-md flex-1 flex-col items-center justify-center gap-4 px-4">
        <div className="relative aspect-square w-full max-w-sm overflow-hidden rounded-3xl bg-black ring-1 ring-white/20">
          <video ref={videoRef} className="h-full w-full object-cover" muted playsInline autoPlay />
          <canvas ref={canvasRef} className="hidden" />
          <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
            <div className="h-3/5 w-3/5 rounded-2xl border-2 border-white/85 shadow-[0_0_0_9999px_rgba(0,0,0,0.35)]" />
          </div>
          {phase !== "scanning" && (
            <div className="absolute inset-0 flex items-center justify-center bg-black/70 p-4 text-center text-sm text-white/90">
              {phase === "starting"
                ? t("scan.cameraStarting")
                : errorKey === "permissionDenied"
                  ? t("scan.permissionDenied")
                  : errorKey === "insecure"
                    ? t("scan.insecure")
                    : t("scan.cameraFail")}
            </div>
          )}
        </div>

        <p className="min-h-5 text-center text-xs text-white/75">
          {phase === "scanning" ? (notice ? t("scan.notFound") : t("scan.scanning")) : ""}
        </p>

        <form
          className="flex w-full max-w-sm items-center gap-2"
          style={{ paddingBottom: "max(1rem, var(--safe-area-inset-bottom, env(safe-area-inset-bottom, 0px)))" }}
          onSubmit={submitManual}
        >
          <Input
            value={manual}
            onChange={(event) => setManual(event.target.value)}
            placeholder={t("scan.manualPlaceholder")}
            inputMode="numeric"
            autoComplete="off"
            className="h-10 border-white/20 bg-white/10 text-white placeholder:text-white/50"
          />
          <Button type="submit" className="h-10 shrink-0" disabled={!manual.trim()}>
            {t("scan.manualOk")}
          </Button>
        </form>
      </div>
    </div>,
    document.body
  )
}
