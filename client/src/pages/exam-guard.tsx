import { useEffect, useMemo, useRef, useState } from "react";
import { motion } from "framer-motion";
import {
  AlertTriangle,
  Camera,
  CheckCircle2,
  Clock,
  Copy,
  Eye,
  FileText,
  Gauge,
  Laptop,
  Lock,
  Shield,
  Sparkles,
  TimerReset,
  TriangleAlert,
} from "lucide-react";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Badge } from "@/components/ui/badge";
import { Switch } from "@/components/ui/switch";
import { Progress } from "@/components/ui/progress";
import { Separator } from "@/components/ui/separator";
import { useToast } from "@/hooks/use-toast";

type BehaviorEventType =
  | "focus_lost"
  | "focus_gained"
  | "visibility_hidden"
  | "visibility_visible"
  | "copy"
  | "paste"
  | "contextmenu"
  | "key_suspicious"
  | "fullscreen_exit";

type BehaviorEvent = {
  id: string;
  t: number;
  type: BehaviorEventType;
  details?: string;
};

type RiskResult = {
  riskScore: number; // 0-100
  level: "Low" | "Medium" | "High";
  summary: string;
  keySignals: string[];
  recommendedAction: string;
  model?: string;
  raw?: unknown;
};

function clamp(n: number, min: number, max: number) {
  return Math.max(min, Math.min(max, n));
}

function now() {
  return Date.now();
}

function fmtTime(ms: number) {
  const s = Math.max(0, Math.floor(ms / 1000));
  const mm = String(Math.floor(s / 60)).padStart(2, "0");
  const ss = String(s % 60).padStart(2, "0");
  return `${mm}:${ss}`;
}

function uid() {
  return `${Math.random().toString(16).slice(2)}-${Date.now().toString(16)}`;
}

function scoreToLevel(score: number): RiskResult["level"] {
  if (score >= 70) return "High";
  if (score >= 35) return "Medium";
  return "Low";
}

function levelStyles(level: RiskResult["level"]) {
  if (level === "High")
    return {
      badge: "bg-red-500/15 text-red-700 dark:text-red-300 border-red-500/25",
      ring: "shadow-[0_0_0_1px_rgba(239,68,68,.28),0_18px_60px_-18px_rgba(239,68,68,.35)]",
      accent: "text-red-600 dark:text-red-300",
    };
  if (level === "Medium")
    return {
      badge:
        "bg-amber-500/15 text-amber-800 dark:text-amber-200 border-amber-500/25",
      ring: "shadow-[0_0_0_1px_rgba(245,158,11,.25),0_18px_60px_-18px_rgba(245,158,11,.35)]",
      accent: "text-amber-700 dark:text-amber-200",
    };
  return {
    badge:
      "bg-emerald-500/15 text-emerald-800 dark:text-emerald-200 border-emerald-500/25",
    ring: "shadow-[0_0_0_1px_rgba(16,185,129,.22),0_18px_60px_-18px_rgba(16,185,129,.25)]",
    accent: "text-emerald-700 dark:text-emerald-200",
  };
}

const DEFAULT_QUESTIONS = [
  {
    id: "q1",
    prompt:
      "Which data structure offers average O(1) lookup time when implemented correctly?",
    options: ["Binary search tree", "Hash table", "Heap", "Linked list"],
    answerIndex: 1,
  },
  {
    id: "q2",
    prompt:
      "What does HTTPS primarily add on top of HTTP?",
    options: [
      "Compression",
      "Encryption + authenticity (TLS)",
      "Faster routing",
      "More headers",
    ],
    answerIndex: 1,
  },
  {
    id: "q3",
    prompt: "In SQL, which clause filters rows before aggregation?",
    options: ["HAVING", "WHERE", "GROUP BY", "ORDER BY"],
    answerIndex: 1,
  },
] as const;

function baseHeuristicRisk(events: BehaviorEvent[], webcamAttempted: boolean) {
  const counts = events.reduce<Record<string, number>>((acc, e) => {
    acc[e.type] = (acc[e.type] ?? 0) + 1;
    return acc;
  }, {});

  const focusLoss = (counts.focus_lost ?? 0) + (counts.visibility_hidden ?? 0);
  const copy = counts.copy ?? 0;
  const paste = counts.paste ?? 0;
  const ctx = counts.contextmenu ?? 0;
  const suspiciousKeys = counts.key_suspicious ?? 0;
  const fsExit = counts.fullscreen_exit ?? 0;

  // simple, explainable baseline scoring
  let score = 8;
  score += focusLoss * 18;
  score += copy * 10;
  score += paste * 14;
  score += ctx * 6;
  score += suspiciousKeys * 12;
  score += fsExit * 14;

  if (webcamAttempted) score += 3; // proctoring attempt is a (slight) positive signal, but we keep it neutral

  score = clamp(score, 0, 100);

  const keySignals: string[] = [];
  if (focusLoss > 0)
    keySignals.push(`Left the exam tab / window ${focusLoss} time(s)`);
  if (paste > 0) keySignals.push(`Paste detected ${paste} time(s)`);
  if (copy > 0) keySignals.push(`Copy detected ${copy} time(s)`);
  if (ctx > 0) keySignals.push(`Right-click/context menu opened ${ctx} time(s)`);
  if (suspiciousKeys > 0)
    keySignals.push(`Devtools-style shortcut detected ${suspiciousKeys} time(s)`);
  if (fsExit > 0) keySignals.push(`Fullscreen exit detected ${fsExit} time(s)`);
  if (keySignals.length === 0) keySignals.push("No notable suspicious signals");

  return {
    riskScore: score,
    level: scoreToLevel(score),
    summary:
      score >= 70
        ? "Multiple high-signal behaviors suggest possible outside assistance."
        : score >= 35
          ? "Some behaviors could indicate distraction or minor policy violations."
          : "Behavior looks consistent with normal exam-taking.",
    keySignals,
    recommendedAction:
      score >= 70
        ? "Flag for review and consider live proctor follow-up."
        : score >= 35
          ? "Remind candidate to stay in-tab and avoid copy/paste."
          : "No action needed; continue monitoring.",
  } satisfies RiskResult;
}

async function callGeminiRiskSummary(payload: {
  examTitle: string;
  elapsedMs: number;
  events: BehaviorEvent[];
  notes: string;
  webcam: {
    enabled: boolean;
    attempted: boolean;
    status: "idle" | "granted" | "blocked" | "error";
  };
  heuristic: RiskResult;
}): Promise<RiskResult> {
  const apiKey = (import.meta as any).env?.VITE_GEMINI_API_KEY as string | undefined;
  if (!apiKey) {
    return {
      ...payload.heuristic,
      summary:
        "Gemini key not set — showing the built-in heuristic score for the demo.",
      model: "heuristic-only",
    };
  }

  const model = "gemini-1.5-flash";
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${encodeURIComponent(apiKey)}`;

  const prompt = {
    role: "user",
    parts: [
      {
        text:
          "You are an exam proctoring risk analyst.\n" +
          "Given the signals below, produce a JSON object with:\n" +
          "- riskScore (0-100 integer)\n" +
          "- level (Low|Medium|High)\n" +
          "- summary (1-2 sentences, plain English, explainable)\n" +
          "- keySignals (3-6 bullet strings, specific)\n" +
          "- recommendedAction (1 sentence)\n\n" +
          "Rules:\n" +
          "- Be conservative: avoid accusing; phrase as 'may indicate'.\n" +
          "- Base your output ONLY on provided signals.\n" +
          "- Keep it suitable for a live demo.\n" +
          "- Output MUST be valid JSON and nothing else.\n\n" +
          `Exam: ${payload.examTitle}\n` +
          `Elapsed: ${Math.round(payload.elapsedMs / 1000)} seconds\n` +
          `Webcam: enabled=${payload.webcam.enabled}, attempted=${payload.webcam.attempted}, status=${payload.webcam.status}\n` +
          `Heuristic baseline: score=${payload.heuristic.riskScore}, level=${payload.heuristic.level}\n` +
          `Notes: ${payload.notes || "(none)"}\n\n` +
          "Events (timestamp ms + type + details):\n" +
          payload.events
            .slice(-60)
            .map((e) => `${e.t} ${e.type}${e.details ? ` (${e.details})` : ""}`)
            .join("\n"),
      },
    ],
  };

  const res = await fetch(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      contents: [prompt],
      generationConfig: {
        temperature: 0.2,
        maxOutputTokens: 400,
      },
    }),
  });

  if (!res.ok) {
    const text = await res.text().catch(() => "");
    return {
      ...payload.heuristic,
      summary:
        "Gemini request failed — showing the built-in heuristic score for the demo.",
      model: "heuristic-fallback",
      raw: text,
    };
  }

  const data = (await res.json()) as any;
  const outText =
    data?.candidates?.[0]?.content?.parts?.map((p: any) => p?.text).join("") ??
    "";

  try {
    const parsed = JSON.parse(outText);
    const score = clamp(Math.round(Number(parsed?.riskScore ?? payload.heuristic.riskScore)), 0, 100);
    const level =
      parsed?.level === "High" || parsed?.level === "Medium" || parsed?.level === "Low"
        ? (parsed.level as RiskResult["level"])
        : scoreToLevel(score);

    return {
      riskScore: score,
      level,
      summary: String(parsed?.summary ?? payload.heuristic.summary),
      keySignals: Array.isArray(parsed?.keySignals)
        ? parsed.keySignals.map((x: any) => String(x)).slice(0, 8)
        : payload.heuristic.keySignals,
      recommendedAction: String(
        parsed?.recommendedAction ?? payload.heuristic.recommendedAction,
      ),
      model,
      raw: data,
    };
  } catch {
    return {
      ...payload.heuristic,
      summary:
        "Gemini returned a non-JSON response — showing the built-in heuristic score for the demo.",
      model: "heuristic-fallback",
      raw: data,
    };
  }
}

function RiskDial({ value, level }: { value: number; level: RiskResult["level"] }) {
  const styles = levelStyles(level);

  return (
    <div
      className={`relative rounded-3xl border bg-card/75 backdrop-blur-xl grain ${styles.ring}`}
      data-testid="card-risk"
    >
      <div className="p-5 sm:p-6">
        <div className="flex items-start justify-between gap-4">
          <div>
            <div className="flex items-center gap-2">
              <div
                className="inline-flex size-9 items-center justify-center rounded-2xl bg-primary/10 text-primary"
                data-testid="icon-risk"
              >
                <Gauge className="size-5" strokeWidth={2.25} />
              </div>
              <div>
                <p
                  className="font-serif text-[15px] text-muted-foreground"
                  data-testid="text-risk-label"
                >
                  AI Risk Score
                </p>
                <p
                  className="font-serif text-2xl leading-none"
                  data-testid="text-risk-value"
                >
                  {value}
                  <span className="text-muted-foreground">/100</span>
                </p>
              </div>
            </div>
          </div>
          <Badge
            className={`border ${styles.badge}`}
            data-testid="badge-risk-level"
          >
            {level} risk
          </Badge>
        </div>

        <div className="mt-5">
          <Progress value={value} data-testid="progress-risk" />
          <div className="mt-2 flex items-center justify-between text-xs text-muted-foreground">
            <span data-testid="text-risk-low">Low</span>
            <span data-testid="text-risk-medium">Medium</span>
            <span data-testid="text-risk-high">High</span>
          </div>
        </div>
      </div>
    </div>
  );
}

function MiniSignal({
  icon,
  label,
  value,
  tone,
  testId,
}: {
  icon: React.ReactNode;
  label: string;
  value: string;
  tone: "good" | "warn" | "bad" | "neutral";
  testId: string;
}) {
  const toneCls =
    tone === "good"
      ? "bg-emerald-500/10 text-emerald-700 dark:text-emerald-200"
      : tone === "warn"
        ? "bg-amber-500/10 text-amber-800 dark:text-amber-200"
        : tone === "bad"
          ? "bg-red-500/10 text-red-700 dark:text-red-200"
          : "bg-primary/10 text-primary";

  return (
    <div
      className="rounded-2xl border bg-card/70 p-4 backdrop-blur-xl"
      data-testid={testId}
    >
      <div className="flex items-center gap-3">
        <div
          className={`inline-flex size-9 items-center justify-center rounded-2xl ${toneCls}`}
        >
          {icon}
        </div>
        <div className="min-w-0">
          <p className="text-xs text-muted-foreground" data-testid={`${testId}-label`}>
            {label}
          </p>
          <p
            className="truncate font-medium"
            data-testid={`${testId}-value`}
          >
            {value}
          </p>
        </div>
      </div>
    </div>
  );
}

export default function ExamGuard() {
  const { toast } = useToast();

  const [candidateName, setCandidateName] = useState("Ava Patel");
  const [examTitle, setExamTitle] = useState("Hackathon Secure Exam Demo");
  const [notes, setNotes] = useState("");

  const [startedAt, setStartedAt] = useState<number | null>(null);
  const [elapsedMs, setElapsedMs] = useState(0);

  const [webcamEnabled, setWebcamEnabled] = useState(true);
  const [webcamStatus, setWebcamStatus] = useState<
    "idle" | "granted" | "blocked" | "error"
  >("idle");
  const [webcamAttempted, setWebcamAttempted] = useState(false);

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const mediaStreamRef = useRef<MediaStream | null>(null);

  const [events, setEvents] = useState<BehaviorEvent[]>([]);

  const [aiBusy, setAiBusy] = useState(false);
  const [risk, setRisk] = useState<RiskResult>(() =>
    baseHeuristicRisk([], false),
  );

  const examActive = startedAt !== null;

  const counts = useMemo(() => {
    return events.reduce<Record<string, number>>((acc, e) => {
      acc[e.type] = (acc[e.type] ?? 0) + 1;
      return acc;
    }, {});
  }, [events]);

  function pushEvent(type: BehaviorEventType, details?: string) {
    setEvents((prev) => [{ id: uid(), t: now(), type, details }, ...prev].slice(0, 120));
  }

  useEffect(() => {
    if (!examActive) return;
    const id = window.setInterval(() => {
      setElapsedMs(Date.now() - (startedAt ?? Date.now()));
    }, 250);
    return () => window.clearInterval(id);
  }, [examActive, startedAt]);

  useEffect(() => {
    // listeners for browser focus / visibility signals
    function onBlur() {
      if (!examActive) return;
      pushEvent("focus_lost");
    }
    function onFocus() {
      if (!examActive) return;
      pushEvent("focus_gained");
    }
    function onVisibility() {
      if (!examActive) return;
      if (document.visibilityState === "hidden") pushEvent("visibility_hidden");
      else pushEvent("visibility_visible");
    }

    function onCopy() {
      if (!examActive) return;
      pushEvent("copy");
    }
    function onPaste() {
      if (!examActive) return;
      pushEvent("paste");
    }
    function onContextMenu() {
      if (!examActive) return;
      pushEvent("contextmenu");
    }

    function onKeyDown(e: KeyboardEvent) {
      if (!examActive) return;
      const key = e.key.toLowerCase();
      const isDevtools =
        (e.ctrlKey && e.shiftKey && (key === "i" || key === "j" || key === "c")) ||
        key === "f12";
      if (isDevtools) pushEvent("key_suspicious", "Devtools shortcut");

      const isEscape = key === "escape";
      if (isEscape && document.fullscreenElement) {
        // user might exit via escape; handled separately by fullscreenchange
      }
    }

    function onFullscreenChange() {
      if (!examActive) return;
      if (!document.fullscreenElement) {
        pushEvent("fullscreen_exit");
      }
    }

    window.addEventListener("blur", onBlur);
    window.addEventListener("focus", onFocus);
    document.addEventListener("visibilitychange", onVisibility);
    document.addEventListener("copy", onCopy);
    document.addEventListener("paste", onPaste);
    document.addEventListener("contextmenu", onContextMenu);
    window.addEventListener("keydown", onKeyDown);
    document.addEventListener("fullscreenchange", onFullscreenChange);

    return () => {
      window.removeEventListener("blur", onBlur);
      window.removeEventListener("focus", onFocus);
      document.removeEventListener("visibilitychange", onVisibility);
      document.removeEventListener("copy", onCopy);
      document.removeEventListener("paste", onPaste);
      document.removeEventListener("contextmenu", onContextMenu);
      window.removeEventListener("keydown", onKeyDown);
      document.removeEventListener("fullscreenchange", onFullscreenChange);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [examActive]);

  async function stopWebcam() {
    mediaStreamRef.current?.getTracks()?.forEach((t) => t.stop());
    mediaStreamRef.current = null;
    if (videoRef.current) videoRef.current.srcObject = null;
  }

  async function startWebcam() {
    setWebcamAttempted(true);
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { width: 640, height: 360 },
        audio: false,
      });
      mediaStreamRef.current = stream;
      if (videoRef.current) videoRef.current.srcObject = stream;
      setWebcamStatus("granted");
      toast({
        title: "Webcam enabled",
        description: "Camera stream connected (demo mode).",
      });
    } catch (e: any) {
      const name = String(e?.name ?? "");
      if (name.includes("NotAllowed") || name.includes("Permission")) {
        setWebcamStatus("blocked");
      } else {
        setWebcamStatus("error");
      }
      toast({
        title: "Webcam unavailable",
        description:
          "Camera access was blocked or not supported. The demo will continue without video.",
        variant: "destructive",
      });
    }
  }

  useEffect(() => {
    if (!examActive) return;
    if (!webcamEnabled) {
      stopWebcam();
      setWebcamStatus("idle");
      return;
    }
    startWebcam();
    return () => {
      stopWebcam();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [examActive, webcamEnabled]);

  useEffect(() => {
    // update heuristic anytime events change
    const h = baseHeuristicRisk(events, webcamAttempted);
    setRisk((prev) => ({ ...h, model: prev.model }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [events]);

  const violations =
    (counts.focus_lost ?? 0) +
    (counts.visibility_hidden ?? 0) +
    (counts.paste ?? 0) +
    (counts.key_suspicious ?? 0) +
    (counts.fullscreen_exit ?? 0);

  const examQuestions = DEFAULT_QUESTIONS;
  const [answers, setAnswers] = useState<Record<string, number>>({});

  function resetExam() {
    setStartedAt(null);
    setElapsedMs(0);
    setEvents([]);
    setAnswers({});
    setWebcamStatus("idle");
    setWebcamAttempted(false);
    stopWebcam();
    setRisk(baseHeuristicRisk([], false));
  }

  async function startExam() {
    setStartedAt(Date.now());
    setElapsedMs(0);
    setEvents([]);
    setAnswers({});
    setRisk(baseHeuristicRisk([], false));

    toast({
      title: "Exam started",
      description: "Signals are now being monitored in this tab.",
    });

    try {
      await document.documentElement.requestFullscreen?.();
    } catch {
      // ignore fullscreen failures
    }
  }

  function endExam() {
    setStartedAt(null);
    stopWebcam();
    toast({
      title: "Exam ended",
      description: "Monitoring paused. Generate a risk explanation to show the demo output.",
    });
  }

  async function generateAI() {
    setAiBusy(true);
    const heuristic = baseHeuristicRisk(events, webcamAttempted);

    try {
      const ai = await callGeminiRiskSummary({
        examTitle,
        elapsedMs,
        events,
        notes,
        webcam: {
          enabled: webcamEnabled,
          attempted: webcamAttempted,
          status: webcamStatus,
        },
        heuristic,
      });
      setRisk(ai);
      toast({
        title: "Risk explanation ready",
        description: ai.model?.includes("gemini")
          ? "Generated with Gemini."
          : "Generated with the built-in heuristic fallback.",
      });
    } finally {
      setAiBusy(false);
    }
  }

  const level = risk.level;
  const styles = levelStyles(level);

  const scoreIcon =
    level === "High" ? (
      <TriangleAlert className={`size-4 ${styles.accent}`} />
    ) : level === "Medium" ? (
      <AlertTriangle className={`size-4 ${styles.accent}`} />
    ) : (
      <CheckCircle2 className={`size-4 ${styles.accent}`} />
    );

  return (
    <div className="min-h-screen bg-grid">
      <div className="absolute inset-0 -z-10">
        <div className="absolute -top-24 left-1/2 h-[520px] w-[900px] -translate-x-1/2 rounded-full bg-[radial-gradient(circle_at_center,hsl(var(--primary)/.25),transparent_62%)] blur-2xl" />
        <div className="absolute -bottom-24 left-1/2 h-[520px] w-[900px] -translate-x-1/2 rounded-full bg-[radial-gradient(circle_at_center,hsl(var(--accent)/.20),transparent_62%)] blur-2xl" />
      </div>

      <div className="mx-auto w-full max-w-6xl px-4 py-8 sm:px-6 sm:py-10">
        <motion.div
          initial={{ opacity: 0, y: 10 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.45 }}
          className="flex flex-col gap-6"
        >
          <header className="flex flex-col gap-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-3">
                <div
                  className="inline-flex size-11 items-center justify-center rounded-3xl border bg-card/70 backdrop-blur-xl grain"
                  data-testid="icon-brand"
                >
                  <Shield className="size-5 text-primary" strokeWidth={2.25} />
                </div>
                <div>
                  <h1
                    className="font-serif text-3xl tracking-tight"
                    data-testid="text-title"
                  >
                    ExamGuard Demo
                  </h1>
                  <p
                    className="text-sm text-muted-foreground"
                    data-testid="text-subtitle"
                  >
                    Online exam UI + behavior signals + optional webcam + explainable AI
                    risk.
                  </p>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <Badge
                  variant="secondary"
                  className="gap-2"
                  data-testid="badge-status"
                >
                  <Lock className="size-3.5" />
                  Demo mode
                </Badge>
                <Badge
                  variant="secondary"
                  className="gap-2"
                  data-testid="badge-timer"
                >
                  <Clock className="size-3.5" />
                  {examActive ? fmtTime(elapsedMs) : "Not started"}
                </Badge>
              </div>
            </div>

            <Card className="border bg-card/70 backdrop-blur-xl grain" data-testid="card-setup">
              <div className="p-5 sm:p-6">
                <div className="grid grid-cols-1 gap-4 sm:grid-cols-12">
                  <div className="sm:col-span-4">
                    <p className="text-xs text-muted-foreground" data-testid="text-setup-label">
                      Candidate
                    </p>
                    <Input
                      value={candidateName}
                      onChange={(e) => setCandidateName(e.target.value)}
                      className="mt-2"
                      data-testid="input-candidate"
                      placeholder="Candidate name"
                    />
                  </div>
                  <div className="sm:col-span-5">
                    <p className="text-xs text-muted-foreground" data-testid="text-exam-label">
                      Exam title
                    </p>
                    <Input
                      value={examTitle}
                      onChange={(e) => setExamTitle(e.target.value)}
                      className="mt-2"
                      data-testid="input-exam-title"
                      placeholder="Exam title"
                    />
                  </div>
                  <div className="sm:col-span-3">
                    <p className="text-xs text-muted-foreground" data-testid="text-webcam-label">
                      Webcam (optional)
                    </p>
                    <div className="mt-2 flex items-center justify-between rounded-2xl border bg-background/40 px-3 py-2">
                      <div className="flex items-center gap-2">
                        <Camera className="size-4 text-muted-foreground" />
                        <span className="text-sm" data-testid="text-webcam-toggle">
                          {webcamEnabled ? "On" : "Off"}
                        </span>
                      </div>
                      <Switch
                        checked={webcamEnabled}
                        onCheckedChange={(v) => setWebcamEnabled(Boolean(v))}
                        data-testid="switch-webcam"
                      />
                    </div>
                  </div>
                </div>

                <div className="mt-4 flex flex-wrap items-center gap-2">
                  {!examActive ? (
                    <Button
                      onClick={startExam}
                      className="gap-2"
                      data-testid="button-start-exam"
                    >
                      <FileText className="size-4" />
                      Start exam
                    </Button>
                  ) : (
                    <Button
                      variant="secondary"
                      onClick={endExam}
                      className="gap-2"
                      data-testid="button-end-exam"
                    >
                      <TimerReset className="size-4" />
                      End exam
                    </Button>
                  )}

                  <Button
                    variant="outline"
                    onClick={resetExam}
                    className="gap-2"
                    data-testid="button-reset"
                  >
                    Reset
                  </Button>

                  <div className="ml-auto flex items-center gap-2">
                    <Button
                      onClick={generateAI}
                      disabled={aiBusy}
                      className="gap-2"
                      data-testid="button-generate-ai"
                    >
                      <Sparkles className="size-4" />
                      {aiBusy ? "Analyzing…" : "Generate AI risk"}
                    </Button>
                  </div>
                </div>

                <p className="mt-3 text-xs text-muted-foreground" data-testid="text-hint">
                  Tip: switch tabs, copy/paste, or open context menu during the exam to
                  create signals for the demo.
                </p>
              </div>
            </Card>
          </header>

          <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
            <div className="lg:col-span-7">
              <Card className="border bg-card/70 backdrop-blur-xl grain" data-testid="card-exam">
                <div className="p-5 sm:p-6">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div>
                      <p className="text-xs text-muted-foreground" data-testid="text-exam-meta">
                        Candidate: <span className="font-medium text-foreground" data-testid="text-candidate">{candidateName || "(unnamed)"}</span>
                      </p>
                      <h2 className="mt-1 font-serif text-2xl" data-testid="text-exam-title">
                        {examTitle}
                      </h2>
                    </div>
                    <Badge variant="secondary" className="gap-2" data-testid="badge-policy">
                      <Eye className="size-3.5" />
                      Signals monitored
                    </Badge>
                  </div>

                  <Separator className="my-5" />

                  <div className="space-y-5">
                    {examQuestions.map((q, idx) => {
                      const selected = answers[q.id];
                      return (
                        <div
                          key={q.id}
                          className="rounded-3xl border bg-background/40 p-4 sm:p-5"
                          data-testid={`card-question-${q.id}`}
                        >
                          <div className="flex items-start justify-between gap-4">
                            <p className="font-medium" data-testid={`text-question-${q.id}`}>
                              <span className="text-muted-foreground">Q{idx + 1}.</span> {q.prompt}
                            </p>
                            <Badge variant="secondary" data-testid={`badge-question-${q.id}`}>
                              {selected === undefined ? "Unanswered" : "Answered"}
                            </Badge>
                          </div>

                          <div className="mt-3 grid grid-cols-1 gap-2">
                            {q.options.map((opt, optIdx) => {
                              const isSelected = selected === optIdx;
                              return (
                                <button
                                  key={opt}
                                  type="button"
                                  onClick={() =>
                                    setAnswers((prev) => ({
                                      ...prev,
                                      [q.id]: optIdx,
                                    }))
                                  }
                                  className={`group flex w-full items-center justify-between gap-3 rounded-2xl border px-4 py-3 text-left transition ${
                                    isSelected
                                      ? "border-primary/40 bg-primary/10"
                                      : "bg-card/30 hover:bg-card/55"
                                  }`}
                                  data-testid={`button-answer-${q.id}-${optIdx}`}
                                >
                                  <span className="text-sm sm:text-[15px]">{opt}</span>
                                  <span
                                    className={`inline-flex size-6 items-center justify-center rounded-full border text-xs transition ${
                                      isSelected
                                        ? "border-primary/50 bg-primary/15 text-primary"
                                        : "border-border text-muted-foreground group-hover:text-foreground"
                                    }`}
                                    data-testid={`chip-answer-${q.id}-${optIdx}`}
                                  >
                                    {String.fromCharCode(65 + optIdx)}
                                  </span>
                                </button>
                              );
                            })}
                          </div>
                        </div>
                      );
                    })}
                  </div>

                  <div className="mt-5 flex flex-wrap items-center justify-between gap-3">
                    <div className="text-xs text-muted-foreground" data-testid="text-exam-footnote">
                      This is a demo. No answers are submitted to a server.
                    </div>
                    <Button
                      variant="secondary"
                      disabled={!examActive}
                      onClick={() => {
                        toast({
                          title: "Answers saved locally",
                          description: "In demo mode, answers stay in your browser state.",
                        });
                      }}
                      className="gap-2"
                      data-testid="button-save-answers"
                    >
                      <CheckCircle2 className="size-4" />
                      Save answers
                    </Button>
                  </div>
                </div>
              </Card>
            </div>

            <div className="lg:col-span-5 space-y-6">
              <RiskDial value={risk.riskScore} level={risk.level} />

              <Card
                className="border bg-card/70 backdrop-blur-xl grain"
                data-testid="card-explain"
              >
                <div className="p-5 sm:p-6">
                  <div className="flex items-start justify-between gap-3">
                    <div>
                      <p className="text-xs text-muted-foreground" data-testid="text-explain-label">
                        Explainable output
                      </p>
                      <h3 className="mt-1 font-serif text-xl" data-testid="text-explain-title">
                        Why this score?
                      </h3>
                    </div>
                    <Badge
                      variant="secondary"
                      className="gap-2"
                      data-testid="badge-model"
                    >
                      <Sparkles className="size-3.5" />
                      {risk.model?.includes("gemini") ? "Gemini" : "Heuristic"}
                    </Badge>
                  </div>

                  <div className="mt-4 rounded-3xl border bg-background/40 p-4">
                    <div className="flex items-center gap-2" data-testid="row-level">
                      {scoreIcon}
                      <p className="font-medium" data-testid="text-level">
                        {risk.level} risk
                      </p>
                    </div>
                    <p className="mt-2 text-sm text-muted-foreground" data-testid="text-summary">
                      {risk.summary}
                    </p>

                    <div className="mt-4">
                      <p className="text-xs text-muted-foreground" data-testid="text-signals-label">
                        Key signals
                      </p>
                      <ul className="mt-2 space-y-2">
                        {risk.keySignals.slice(0, 6).map((s, i) => (
                          <li
                            key={`${s}-${i}`}
                            className="flex gap-2 text-sm"
                            data-testid={`text-signal-${i}`}
                          >
                            <span className="mt-1 size-1.5 shrink-0 rounded-full bg-primary/70" />
                            <span>{s}</span>
                          </li>
                        ))}
                      </ul>
                    </div>

                    <div className="mt-4 rounded-2xl border bg-card/35 p-3">
                      <p className="text-xs text-muted-foreground" data-testid="text-action-label">
                        Recommended action
                      </p>
                      <p className="mt-1 text-sm" data-testid="text-action">
                        {risk.recommendedAction}
                      </p>
                    </div>
                  </div>

                  <div className="mt-4">
                    <p className="text-xs text-muted-foreground" data-testid="text-notes-label">
                      Proctor notes (optional)
                    </p>
                    <Textarea
                      value={notes}
                      onChange={(e) => setNotes(e.target.value)}
                      className="mt-2 min-h-[90px]"
                      placeholder="Add context for the AI: e.g., candidate reported technical issues…"
                      data-testid="textarea-notes"
                    />
                  </div>
                </div>
              </Card>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <MiniSignal
                  icon={<Laptop className="size-4" />}
                  label="Focus losses"
                  value={String((counts.focus_lost ?? 0) + (counts.visibility_hidden ?? 0))}
                  tone={
                    (counts.focus_lost ?? 0) + (counts.visibility_hidden ?? 0) >= 2
                      ? "bad"
                      : (counts.focus_lost ?? 0) + (counts.visibility_hidden ?? 0) === 1
                        ? "warn"
                        : "good"
                  }
                  testId="card-signal-focus"
                />
                <MiniSignal
                  icon={<Copy className="size-4" />}
                  label="Copy/Paste"
                  value={`${counts.copy ?? 0}/${counts.paste ?? 0}`}
                  tone={(counts.paste ?? 0) > 0 ? "bad" : (counts.copy ?? 0) > 0 ? "warn" : "good"}
                  testId="card-signal-copypaste"
                />
                <MiniSignal
                  icon={<AlertTriangle className="size-4" />}
                  label="Policy flags"
                  value={String(violations)}
                  tone={violations >= 3 ? "bad" : violations >= 1 ? "warn" : "good"}
                  testId="card-signal-flags"
                />
                <MiniSignal
                  icon={<Camera className="size-4" />}
                  label="Webcam status"
                  value={
                    !webcamEnabled
                      ? "Off"
                      : webcamStatus === "granted"
                        ? "Streaming"
                        : webcamStatus === "blocked"
                          ? "Blocked"
                          : webcamStatus === "error"
                            ? "Error"
                            : "Idle"
                  }
                  tone={
                    !webcamEnabled
                      ? "neutral"
                      : webcamStatus === "granted"
                        ? "good"
                        : webcamStatus === "blocked"
                          ? "warn"
                          : webcamStatus === "error"
                            ? "warn"
                            : "neutral"
                  }
                  testId="card-signal-webcam"
                />
              </div>

              <Card className="border bg-card/70 backdrop-blur-xl grain" data-testid="card-webcam">
                <div className="p-5 sm:p-6">
                  <div className="flex items-start justify-between gap-3">
                    <div>
                      <p className="text-xs text-muted-foreground" data-testid="text-webcam-title">
                        Proctor view (optional)
                      </p>
                      <h3 className="mt-1 font-serif text-xl" data-testid="text-webcam-subtitle">
                        Webcam preview
                      </h3>
                    </div>
                    <Badge variant="secondary" data-testid="badge-webcam-status">
                      {webcamEnabled ? webcamStatus : "disabled"}
                    </Badge>
                  </div>

                  <div className="mt-4 overflow-hidden rounded-3xl border bg-background/40">
                    {webcamEnabled && webcamStatus === "granted" ? (
                      <video
                        ref={videoRef}
                        autoPlay
                        playsInline
                        muted
                        className="aspect-video w-full object-cover"
                        data-testid="video-webcam"
                      />
                    ) : (
                      <div
                        className="flex aspect-video w-full flex-col items-center justify-center gap-2 p-6 text-center"
                        data-testid="empty-webcam"
                      >
                        <div className="inline-flex size-11 items-center justify-center rounded-3xl bg-primary/10 text-primary">
                          <Camera className="size-5" strokeWidth={2.25} />
                        </div>
                        <p className="text-sm font-medium" data-testid="text-webcam-empty-title">
                          {webcamEnabled
                            ? webcamStatus === "blocked"
                              ? "Camera permission blocked"
                              : webcamStatus === "error"
                                ? "Camera not available"
                                : "Camera not started"
                            : "Webcam disabled"}
                        </p>
                        <p className="text-xs text-muted-foreground" data-testid="text-webcam-empty-desc">
                          {webcamEnabled
                            ? "This is normal in many browsers/iframes. The demo continues without video."
                            : "Turn it on if your browser allows camera access."}
                        </p>
                        {webcamEnabled && examActive ? (
                          <Button
                            variant="secondary"
                            onClick={startWebcam}
                            className="mt-2 gap-2"
                            data-testid="button-retry-webcam"
                          >
                            <Camera className="size-4" />
                            Retry webcam
                          </Button>
                        ) : null}
                      </div>
                    )}
                  </div>

                  <p className="mt-3 text-xs text-muted-foreground" data-testid="text-webcam-note">
                    If your environment blocks webcam access (common on embedded previews),
                    we show a graceful fallback state.
                  </p>
                </div>
              </Card>

              <Card className="border bg-card/70 backdrop-blur-xl grain" data-testid="card-events">
                <div className="p-5 sm:p-6">
                  <div className="flex items-start justify-between gap-3">
                    <div>
                      <p className="text-xs text-muted-foreground" data-testid="text-events-label">
                        Signal timeline
                      </p>
                      <h3 className="mt-1 font-serif text-xl" data-testid="text-events-title">
                        Recent events
                      </h3>
                    </div>
                    <Badge variant="secondary" className="gap-2" data-testid="badge-events-count">
                      <Shield className="size-3.5" />
                      {events.length}
                    </Badge>
                  </div>

                  <div className="mt-4 max-h-[240px] overflow-auto rounded-3xl border bg-background/40">
                    <div className="divide-y">
                      {events.length === 0 ? (
                        <div className="p-4 text-sm text-muted-foreground" data-testid="text-events-empty">
                          Start the exam to begin capturing signals.
                        </div>
                      ) : (
                        events.slice(0, 24).map((e, i) => (
                          <div
                            key={e.id}
                            className="flex items-center justify-between gap-3 p-3 text-sm"
                            data-testid={`row-event-${i}`}
                          >
                            <div className="min-w-0">
                              <p className="font-medium" data-testid={`text-event-type-${i}`}>
                                {e.type.replaceAll("_", " ")}
                              </p>
                              {e.details ? (
                                <p className="truncate text-xs text-muted-foreground" data-testid={`text-event-details-${i}`}>
                                  {e.details}
                                </p>
                              ) : null}
                            </div>
                            <p className="shrink-0 font-mono text-xs text-muted-foreground" data-testid={`text-event-time-${i}`}>
                              {new Date(e.t).toLocaleTimeString()}
                            </p>
                          </div>
                        ))
                      )}
                    </div>
                  </div>

                  <div className="mt-4 flex flex-wrap items-center justify-between gap-2">
                    <p className="text-xs text-muted-foreground" data-testid="text-events-footnote">
                      We only collect basic client-side signals for demo purposes.
                    </p>
                    <Button
                      variant="outline"
                      onClick={() => {
                        navigator.clipboard
                          ?.writeText(JSON.stringify({ examTitle, elapsedMs, events }, null, 2))
                          .then(() =>
                            toast({
                              title: "Copied",
                              description: "Signal data copied to clipboard.",
                            }),
                          )
                          .catch(() =>
                            toast({
                              title: "Copy failed",
                              description:
                                "Clipboard access was blocked by the browser.",
                              variant: "destructive",
                            }),
                          );
                      }}
                      className="gap-2"
                      data-testid="button-copy-signals"
                    >
                      <Copy className="size-4" />
                      Copy signals
                    </Button>
                  </div>
                </div>
              </Card>

              <Card className="border bg-card/70 backdrop-blur-xl grain" data-testid="card-setup-key">
                <div className="p-5 sm:p-6">
                  <div className="flex items-start justify-between gap-3">
                    <div>
                      <p className="text-xs text-muted-foreground" data-testid="text-key-label">
                        Gemini setup
                      </p>
                      <h3 className="mt-1 font-serif text-xl" data-testid="text-key-title">
                        Use a secret for the API key
                      </h3>
                    </div>
                    <Badge variant="secondary" className="gap-2" data-testid="badge-key">
                      <Sparkles className="size-3.5" />
                      VITE_GEMINI_API_KEY
                    </Badge>
                  </div>

                  <div className="mt-4 rounded-3xl border bg-background/40 p-4">
                    <p className="text-sm text-muted-foreground" data-testid="text-key-desc">
                      Add <span className="font-mono text-foreground">VITE_GEMINI_API_KEY</span> in
                      Replit Secrets to enable live AI scoring. If it’s missing, the
                      demo uses a built-in heuristic.
                    </p>
                    <div className="mt-3 flex flex-wrap items-center gap-2">
                      <Badge variant="secondary" className="gap-2" data-testid="badge-key-status">
                        {((import.meta as any).env?.VITE_GEMINI_API_KEY as string | undefined)
                          ? "Key detected"
                          : "Key not set"}
                      </Badge>
                      <Badge variant="secondary" className="gap-2" data-testid="badge-key-safety">
                        <Shield className="size-3.5" />
                        Stored as a secret
                      </Badge>
                    </div>
                    <p className="mt-3 text-xs text-muted-foreground" data-testid="text-key-warning">
                      Note: For a true secure architecture, call Gemini from a backend.
                      This prototype calls it from the browser for hackathon/demo speed.
                    </p>
                  </div>
                </div>
              </Card>

              <Card className="border bg-card/70 backdrop-blur-xl grain" data-testid="card-disclaimer">
                <div className="p-5 sm:p-6">
                  <div className="flex items-start gap-3">
                    <div className="mt-0.5 inline-flex size-9 items-center justify-center rounded-2xl bg-amber-500/10 text-amber-800 dark:text-amber-200" data-testid="icon-disclaimer">
                      <TriangleAlert className="size-5" strokeWidth={2.25} />
                    </div>
                    <div>
                      <p className="font-medium" data-testid="text-disclaimer-title">
                        Demo disclaimer
                      </p>
                      <p className="mt-1 text-sm text-muted-foreground" data-testid="text-disclaimer-desc">
                        This is not a real proctoring product. Signals can be noisy, and
                        privacy/security requirements differ by region. Use this only
                        for hackathon demos.
                      </p>
                    </div>
                  </div>
                </div>
              </Card>
            </div>
          </div>
        </motion.div>
      </div>
    </div>
  );
}
