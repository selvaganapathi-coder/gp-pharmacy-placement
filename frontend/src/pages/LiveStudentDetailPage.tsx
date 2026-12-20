import { useCallback, useEffect, useMemo, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { DashboardShell } from "@/components/DashboardShell";
import { api } from "@/lib/api";
import { formatAcademic, type Program } from "@/lib/academic";
import { adminSidebarNav, staffSidebarNav } from "@/lib/dashboardNav";

type OptionItem = {
  id: string;
  text: string;
  isCorrect: boolean;
  selected: boolean;
};

type QuestionDetail = {
  id: string;
  order: number;
  prompt: string;
  topic: string | null;
  marks: number;
  timeLimitSec: number | null;
  completed: boolean;
  selectedOptionId: string | null;
  selectedOptionText: string | null;
  correctOptionText: string | null;
  isCorrect: boolean | null;
  options: OptionItem[];
};

type StudentLivePayload = {
  test: { id: string; title: string; durationMin: number; questionTimeSec: number | null; examEnded?: boolean };
  student: {
    id: string;
    name: string;
    email: string;
    rollNo: string | null;
    program: Program | null;
    level: number | null;
    section: string | null;
  };
  attempt: {
    id: string;
    status: string;
    startedAt: string;
    submittedAt: string | null;
    tabSwitchCount: number;
    fullscreenExitCount: number;
    windowBlurCount?: number;
    copyAttemptCount?: number;
    ipChangeCount?: number;
    startIp?: string | null;
    lastIp?: string | null;
    userAgent?: string | null;
    proctorFlagged: boolean;
    proctorEvents?: { at: string; event: string; ip?: string | null; detail?: string | null }[];
  } | null;
  summary: {
    answeredCount: number;
    unansweredCount: number;
    totalQuestions: number;
  };
  questions: QuestionDetail[];
};

type FilterTab = "ALL" | "COMPLETED" | "NOT_COMPLETED";

export function LiveStudentDetailPage({ role = "staff" }: { role?: "staff" | "admin" }) {
  const { id, userId } = useParams<{ id: string; userId: string }>();
  const apiBase = role === "admin" ? "/api/admin/tests" : "/api/staff/tests";
  const backLiveHref =
    role === "admin" ? `/dashboard/admin/tests/${id}/live` : `/dashboard/staff/tests/${id}/live`;
  const nav = role === "admin" ? adminSidebarNav : staffSidebarNav;

  const [data, setData] = useState<StudentLivePayload | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [autoRefresh, setAutoRefresh] = useState(true);
  const [tab, setTab] = useState<FilterTab>("ALL");

  const load = useCallback(async () => {
    if (!id || !userId) return;
    try {
      const res = await api<StudentLivePayload>(`${apiBase}/${id}/live/students/${userId}`);
      setData(res);
      setErr(null);
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Could not load student live view.");
    } finally {
      setLoading(false);
    }
  }, [apiBase, id, userId]);

  useEffect(() => {
    void load();
  }, [load]);

  const examEnded = Boolean(
    data?.test.examEnded ||
      data?.attempt?.status === "SUBMITTED" ||
      data?.attempt?.status === "AUTO_SUBMITTED"
  );

  useEffect(() => {
    if (examEnded && autoRefresh) setAutoRefresh(false);
  }, [examEnded, autoRefresh]);

  useEffect(() => {
    if (!autoRefresh || examEnded) return;
    const refresh = () => {
      if (!document.hidden) void load();
    };
    const timer = window.setInterval(refresh, 15_000);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [autoRefresh, examEnded, load]);

  const filteredQuestions = useMemo(() => {
    const qs = data?.questions ?? [];
    if (tab === "COMPLETED") return qs.filter((q) => q.completed);
    if (tab === "NOT_COMPLETED") return qs.filter((q) => !q.completed);
    return qs;
  }, [data?.questions, tab]);

  return (
    <DashboardShell
      title={data ? `${data.student.name} · Live answers` : "Student live view"}
      subtitle={data ? data.test.title : "Completed & not completed questions"}
      nav={nav}
    >
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <Link to={backLiveHref} className="text-sm font-semibold text-brand-800 hover:underline">
          ← Back to live monitor
        </Link>
        <div className="flex flex-wrap items-center gap-2">
          {examEnded ? (
            <span className="rounded-lg border border-slate-200 bg-slate-100 px-3 py-1.5 text-xs font-semibold text-slate-600">
              {data?.attempt?.status === "SUBMITTED" || data?.attempt?.status === "AUTO_SUBMITTED"
                ? "Submitted · Auto-refresh off"
                : "Exam ended · Auto-refresh off"}
            </span>
          ) : (
            <button
              type="button"
              onClick={() => setAutoRefresh((v) => !v)}
              className="btn-secondary text-xs"
            >
              {autoRefresh ? "Live (15s) · Pause" : "Paused · Resume"}
            </button>
          )}
          <button type="button" onClick={() => void load()} className="btn-primary text-xs">
            Refresh now
          </button>
        </div>
      </div>

      {err ? <p className="mb-4 text-sm text-red-600">{err}</p> : null}
      {loading && !data ? <p className="text-sm text-slate-600">Loading student answers…</p> : null}

      {data ? (
        <div className="space-y-5">
          <div className="panel flex flex-wrap items-center justify-between gap-4 p-4">
            <div>
              <h2 className="font-display text-lg font-bold text-slate-900">{data.student.name}</h2>
              <p className="text-xs text-slate-600">
                {data.student.rollNo ? `#${data.student.rollNo} · ` : ""}
                {data.student.email}
                {data.student.program
                  ? ` · ${formatAcademic(data.student.program, "YEAR", data.student.level, data.student.section)}`
                  : ""}
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2 text-xs">
              {data.attempt ? (
                <span className={data.attempt.status === "IN_PROGRESS" ? "badge-info" : "badge-ok"}>
                  {data.attempt.status === "IN_PROGRESS" ? "In progress" : "Submitted"}
                </span>
              ) : (
                <span className="badge-warn">Not started</span>
              )}
              {data.attempt?.proctorFlagged ? (
                <span className="badge-warn">
                  Flagged ({data.attempt.tabSwitchCount} tab / {data.attempt.fullscreenExitCount} fs)
                </span>
              ) : null}
            </div>
          </div>

          <div className="grid gap-3 sm:grid-cols-3">
            <div className="panel p-4">
              <p className="text-xs font-semibold uppercase text-emerald-700">Completed</p>
              <p className="mt-1 text-2xl font-bold text-emerald-700">
                {data.summary.answeredCount}
              </p>
            </div>
            <div className="panel p-4">
              <p className="text-xs font-semibold uppercase text-amber-700">Not completed</p>
              <p className="mt-1 text-2xl font-bold text-amber-700">
                {data.summary.unansweredCount}
              </p>
            </div>
            <div className="panel p-4">
              <p className="text-xs font-semibold uppercase text-slate-500">Total questions</p>
              <p className="mt-1 text-2xl font-bold text-slate-900">
                {data.summary.totalQuestions}
              </p>
            </div>
          </div>

          {data.attempt ? (
            <div className="panel p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-sm font-semibold text-slate-900">Proctoring &amp; Network Info</h3>
                {data.attempt.proctorFlagged ? (
                  <span className="badge-danger">Flagged for review</span>
                ) : (
                  <span className="badge-ok">Clean</span>
                )}
              </div>
              <div className="mt-3 grid gap-2 text-xs text-slate-700 sm:grid-cols-3 lg:grid-cols-6">
                <div>
                  <span className="block text-slate-400">Start IP</span>
                  <span className="font-mono font-medium">{data.attempt.startIp || "—"}</span>
                </div>
                <div>
                  <span className="block text-slate-400">Last IP</span>
                  <span className="font-mono font-medium">
                    {data.attempt.lastIp || "—"}
                    {(data.attempt.ipChangeCount ?? 0) > 0 ? (
                      <span className="ml-1 font-sans font-semibold text-red-600">
                        ({data.attempt.ipChangeCount}x changed)
                      </span>
                    ) : null}
                  </span>
                </div>
                <div>
                  <span className="block text-slate-400">Tab Switches</span>
                  <span className="font-semibold">{data.attempt.tabSwitchCount}</span>
                </div>
                <div>
                  <span className="block text-slate-400">Fullscreen Exits</span>
                  <span className="font-semibold">{data.attempt.fullscreenExitCount}</span>
                </div>
                <div>
                  <span className="block text-slate-400">Focus Losses</span>
                  <span className="font-semibold">{data.attempt.windowBlurCount ?? 0}</span>
                </div>
                <div>
                  <span className="block text-slate-400">Copy / DevTools</span>
                  <span className="font-semibold">{data.attempt.copyAttemptCount ?? 0}</span>
                </div>
              </div>
              {data.attempt.userAgent ? (
                <p className="mt-2 truncate font-mono text-[11px] text-slate-400" title={data.attempt.userAgent}>
                  Device: {data.attempt.userAgent}
                </p>
              ) : null}
              {data.attempt.proctorEvents && data.attempt.proctorEvents.length > 0 ? (
                <div className="mt-3 max-h-40 overflow-y-auto rounded border border-slate-200 bg-slate-50 p-2 text-xs">
                  <p className="mb-1 font-semibold text-slate-600">
                    Event log ({data.attempt.proctorEvents.length})
                  </p>
                  <ul className="space-y-1">
                    {data.attempt.proctorEvents
                      .slice()
                      .reverse()
                      .map((ev, idx) => (
                        <li key={idx} className="flex flex-wrap items-center gap-2 text-slate-700">
                          <span className="font-mono text-[10px] text-slate-400">
                            {new Date(ev.at).toLocaleTimeString()}
                          </span>
                          <span className="font-semibold">{ev.event}</span>
                          {ev.ip ? <span className="font-mono text-[10px] text-slate-500">{ev.ip}</span> : null}
                          {ev.detail ? <span className="text-slate-500">· {ev.detail}</span> : null}
                        </li>
                      ))}
                  </ul>
                </div>
              ) : null}
            </div>
          ) : null}

          <div className="panel p-4">
            <div className="mb-4 flex flex-wrap gap-2">
              {(
                [
                  ["ALL", `All (${data.questions.length})`],
                  ["COMPLETED", `Completed (${data.summary.answeredCount})`],
                  ["NOT_COMPLETED", `Not completed (${data.summary.unansweredCount})`],
                ] as const
              ).map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  onClick={() => setTab(key)}
                  className={`rounded-full px-3 py-1 text-xs font-semibold ${
                    tab === key
                      ? "bg-brand-700 text-white"
                      : "border border-slate-200 bg-white text-slate-700 hover:bg-slate-50"
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>

            <ul className="space-y-3">
              {filteredQuestions.map((q) => (
                <li
                  key={q.id}
                  className={`rounded-xl border p-4 ${
                    q.completed
                      ? "border-emerald-200 bg-emerald-50/40"
                      : "border-slate-200 bg-slate-50/40"
                  }`}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-display text-sm font-bold text-slate-900">
                      Q{q.order} {q.topic ? `· ${q.topic}` : ""} ({q.marks} mk)
                    </span>
                    <div className="flex items-center gap-2">
                      {q.completed ? (
                        <span className={q.isCorrect ? "badge-ok" : "badge-info"}>
                          {q.isCorrect ? "Completed · Correct" : "Completed · Answered"}
                        </span>
                      ) : (
                        <span className="badge-warn">Not completed</span>
                      )}
                    </div>
                  </div>
                  <p className="mt-2 text-sm font-medium text-slate-900">{q.prompt}</p>

                  <div className="mt-3 grid gap-1.5 sm:grid-cols-2">
                    {q.options.map((o, idx) => (
                      <div
                        key={o.id}
                        className={`rounded-lg border px-3 py-2 text-xs ${
                          o.selected
                            ? o.isCorrect
                              ? "border-emerald-400 bg-emerald-100/70 font-semibold text-emerald-950"
                              : "border-sky-400 bg-sky-100/70 font-semibold text-sky-950"
                            : o.isCorrect
                              ? "border-emerald-200 bg-white text-emerald-800"
                              : "border-slate-200 bg-white text-slate-700"
                        }`}
                      >
                        <span className="mr-1.5 font-bold">{String.fromCharCode(65 + idx)}.</span>
                        {o.text}
                        {o.selected ? "  ✓ Student answer" : ""}
                      </div>
                    ))}
                  </div>

                  <p className="mt-2 text-xs text-slate-600">
                    <span className="font-semibold">Student answer:</span>{" "}
                    {q.selectedOptionText ?? "Not answered yet"}
                  </p>
                </li>
              ))}
            </ul>
          </div>
        </div>
      ) : null}
    </DashboardShell>
  );
}
