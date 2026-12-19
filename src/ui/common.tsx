import { useState, type FormEvent } from "react"
import { AlertTriangle, CheckCircle2, CircleHelp, KeyRound, XCircle } from "lucide-react"
import {
  Alert,
  AlertDescription,
  AlertTitle,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  Input,
} from "@orahako/ui-primitives"
import type { XlbController } from "../controller"
import type { OccupyMode, OccupyPhase, XlbStep } from "../types"
import type { XlbTranslate } from "../ui-types"
import { extractToken, isValidToken, normalizeToken } from "../utils"

type T = XlbTranslate["t"]

/** 未登录时的统一登录视图（各页面共用） */
export function LoginView({
  t,
  act,
  busy,
  error,
}: XlbTranslate & { act: XlbController; busy: boolean; error: string }) {
  const [value, setValue] = useState("")
  const [localError, setLocalError] = useState("")

  const submit = async (event: FormEvent) => {
    event.preventDefault()
    if (busy) return
    const text = value.trim()
    if (!text) {
      setLocalError(t("login.empty"))
      return
    }
    const token = normalizeToken(extractToken(text) || text)
    if (!isValidToken(token)) {
      setLocalError(t("login.invalid"))
      return
    }
    setLocalError("")
    await act.login(text)
  }

  const err = localError || error

  return (
    <div className="mx-auto flex w-full max-w-md flex-col gap-4 py-2" data-testid="xlb-login">
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <KeyRound className="size-4 text-primary" />
            {t("login.title")}
          </CardTitle>
          <CardDescription>{t("login.desc")}</CardDescription>
        </CardHeader>
        <CardContent>
          <form className="flex flex-col gap-3" onSubmit={(event) => void submit(event)}>
            <Input
              value={value}
              onChange={(event) => {
                setValue(event.target.value)
                if (localError) setLocalError("")
              }}
              placeholder={t("login.placeholder")}
              autoCapitalize="off"
              autoCorrect="off"
              spellCheck={false}
              autoComplete="off"
              className="font-mono text-xs"
              aria-label={t("profile.tokenLabel")}
            />
            {err ? (
              <p className="text-sm text-destructive" role="alert">
                {err}
              </p>
            ) : null}
            <Button type="submit" size="lg" disabled={busy}>
              {busy ? t("login.submitting") : t("login.submit")}
            </Button>
          </form>
        </CardContent>
      </Card>

      <Card size="sm">
        <CardHeader>
          <CardTitle className="flex items-center gap-1.5 text-sm">
            <CircleHelp className="size-4" />
            {t("login.helpTitle")}
          </CardTitle>
        </CardHeader>
        <CardContent className="flex flex-col gap-2 text-sm text-muted-foreground">
          <p>{t("login.help1")}</p>
          <p>{t("login.help2")}</p>
          <p className="text-xs">{t("login.privacy")}</p>
        </CardContent>
      </Card>
    </div>
  )
}

/** 解锁 / 借车多步结果列表 */
export function StepList({ t, steps }: { t: T; steps: XlbStep[] }) {
  if (steps.length === 0) return null
  return (
    <div className="flex flex-col gap-1.5">
      <span className="text-xs font-medium text-muted-foreground">{t("machine.stepsTitle")}</span>
      <ul className="flex flex-col gap-1">
        {steps.map((step, index) => {
          const Icon = step.ok ? CheckCircle2 : step.warn ? AlertTriangle : XCircle
          return (
            <li key={`${step.step}-${index}`} className="flex items-start gap-2 text-xs">
              <Icon
                className={
                  step.ok
                    ? "mt-0.5 size-3.5 shrink-0 text-emerald-600 dark:text-emerald-400"
                    : step.warn
                      ? "mt-0.5 size-3.5 shrink-0 text-amber-600 dark:text-amber-400"
                      : "mt-0.5 size-3.5 shrink-0 text-destructive"
                }
              />
              <span className="min-w-0 break-words">
                <span className="text-foreground">{step.step}</span>
                {step.msg ? <span className="text-muted-foreground">：{step.msg}</span> : null}
              </span>
            </li>
          )
        })}
      </ul>
    </div>
  )
}

export function phaseLabel(t: T, phase: OccupyPhase): string {
  switch (phase) {
    case "unlocking":
      return t("use.phaseUnlocking")
    case "parking":
      return t("use.phaseParking")
    case "riding":
      return t("use.phaseRiding")
    case "returning":
      return t("use.phaseReturning")
    case "retry":
      return t("use.phaseRetry")
    case "stopped":
      return t("use.phaseStopped")
    default:
      return t("use.phaseIdle")
  }
}

export function modeLabel(t: T, mode: OccupyMode): string {
  return mode === "park" ? t("use.modePark") : t("use.modeRide")
}

export interface UnlockIssue {
  code: string
  msg: string
  steps: XlbStep[]
  kind: "unlock" | "has-order"
}

/** 解锁失败（且不在详情弹层内）时的提示条 */
export function UnlockIssueAlert({
  t,
  issue,
  onDismiss,
}: {
  t: T
  issue: UnlockIssue
  onDismiss: () => void
}) {
  return (
    <Alert variant="destructive">
      <AlertTriangle />
      <AlertTitle className="flex items-center justify-between gap-2">
        <span className="min-w-0 flex-1 break-words">{issue.msg}</span>
        <Button type="button" variant="ghost" size="xs" className="shrink-0" onClick={onDismiss}>
          {t("common.close")}
        </Button>
      </AlertTitle>
      <AlertDescription className="flex flex-col gap-2">
        {issue.steps.length > 0 ? <StepList t={t} steps={issue.steps} /> : null}
      </AlertDescription>
    </Alert>
  )
}
