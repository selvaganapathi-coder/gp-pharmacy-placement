import { useCallback, useEffect, useMemo, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { DashboardShell } from "@/components/DashboardShell";
import { api } from "@/lib/api";
import { formatAcademic, type Program } from "@/lib/academic";
import { adminSidebarNav, staffSidebarNav } from "@/lib/dashboardNav";

type LiveStudent = {
  userId: string;
  name: string;
  email: string;
  rollNo: string | null;
  program: Program | null;
  level: number | null;
  section: string | null;
  status: "IN_PROGRESS" | "COMPLETED" | "NOT_STARTED";
  attemptId: string | null;
  startedAt: string | null;
  submittedAt: string | null;
  answeredCount: number;
  unansweredCount: number;
  totalQuestions: number;
  tabSwitchCount: number;
  fullscreenExitCount: number;
  windowBlurCount?: number;
  copyAttemptCount?: number;
  ipChangeCount?: number;
  startIp?: string | null;
  lastIp?: string | null;
  proctorFlagged: boolean;
};

type LivePayload = {
  test: {
    id: string;
    title: string;
    durationMin: number;
    questionTimeSec: number | null;
    isPublished: boolean;
    availableUntil?: string | null;
    examEnded?: boolean;
  };
  summary: {
    totalStudents: number;
    inProgressCount: number;
    completedCount: number;
    notStartedCount: number;
    proctorFlaggedCount: number;
    totalQuestions: number;
  };
  students: LiveStudent[];
  serverNowIso: string;
};

type StudentQuestionDetail = {
  test: { id: string; title: string; durationMin: number; questionTimeSec: number | null };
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
    proctorFlagged: boolean;
  } | null;
  summary: {
    answeredCount: number;
    unansweredCount: number;
    totalQuestions: number;
  };
  questions: {
    id: string;
    order: number;
    prompt: string;
    topic: string | null;
    marks: number;
    timeLimitSec: number | null;
    completed: boolean;
  }[];
};

type StatusFilter = "ALL" | "IN_PROGRESS" | "COMPLETED" | "NOT_STARTED";

export function LiveTrackingPage({ role = "staff" }: { role?: "staff" | "admin" }) {
  const { id } = useParams<{ id: string }>();
  const apiBase = role === "admin" ? "/api/admin/tests" : "/api/staff/tests";
  const backHref = role === "admin" ? "/dashboard/admin?tab=tests" : "/dashboard/staff/tests";
  const resultsHref =
    role === "admin" ? `/dashboard/admin/tests/${id}/results` : `/dashboard/staff/tests/${id}/results`;
  const nav = role === "admin" ? adminSidebarNav : staffSidebarNav;

  const [data, setData] = useState<LivePayload | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [autoRefresh, setAutoRefresh] = useState(true);
  const [statusFilter, setStatusFilter] = useState<StatusFilter>("ALL");
  const [search, setSearch] = useState("");
  const [selectedUserId, setSelectedUserId] = useState<string | null>(null);
  const [detail, setDetail] = useState<StudentQuestionDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);

  const loadLive = useCallback(async () => {
    if (!id) return;
    try {
      const res = await api<LivePayload>(`${apiBase}/${id}/live`);
      setData(res);
      setErr(null);
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Could not load live tracking.");
    } finally {
      setLoading(false);
    }
  }, [apiBase, id]);

  const loadStudentDetail = useCallback(
    async (userId: string) => {
      if (!id) return;
      setDetailLoading(true);
      try {
        const res = await api<StudentQuestionDetail>(`${apiBase}/${id}/live/students/${userId}`);
        setDetail(res);
      } catch {
        setDetail(null);
      } finally {
        setDetailLoading(false);
      }
    },
    [apiBase, id]
  );

  useEffect(() => {
    void loadLive();
  }, [loadLive]);

  const examEnded = Boolean(
    data?.test.examEnded ||
      (data?.test.availableUntil && new Date(data.test.availableUntil).getTime() <= Date.now())
  );

  useEffect(() => {
    if (examEnded && autoRefresh) setAutoRefresh(false);
  }, [examEnded, autoRefresh]);

  useEffect(() => {
    if (!autoRefresh || examEnded) return;
    const refresh = () => {
      if (document.hidden) return;
      void loadLive();
      if (selectedUserId) void loadStudentDetail(selectedUserId);
    };
    const timer = window.setInterval(refresh, 15_000);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [autoRefresh, examEnded, loadLive, loadStudentDetail, selectedUserId]);

  const filtered = useMemo(() => {
    const list = data?.students ?? [];
    const needle = search.trim().toLowerCase();
    return list.filter((s) => {
      if (statusFilter !== "ALL" && s.status !== statusFilter) return false;
      if (
        needle &&
        !`${s.name} ${s.email} ${s.rollNo ?? ""}`.toLowerCase().includes(needle)
      ) {
        return false;
      }
      return true;
    });
  }, [data?.students, statusFilter, search]);

  return (
    <DashboardShell
      title={data ? `Live monitor · ${data.test.title}` : "Live monitor"}
      subtitle="Real-time student attendance and question completion"
      nav={nav}
    >
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-3">
          <Link to={backHref} className="text-sm font-semibold text-brand-800 hover:underline">
            ← Assessments
          </Link>
          <Link to={resultsHref} className="text-sm font-semibold text-slate-600 hover:underline">
            View results
          </Link>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {examEnded ? (
            <span className="rounded-lg border border-slate-200 bg-slate-100 px-3 py-1.5 text-xs font-semibold text-slate-600">
              Exam ended · Auto-refresh off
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
          <button type="button" onClick={() => void loadLive()} className="btn-primary text-xs">
            Refresh now
          </button>
        </div>
      </div>

      {err ? <p className="mb-4 text-sm text-red-600">{err}</p> : null}
      {loading && !data ? <p className="text-sm text-slate-600">Loading live status…</p> : null}

      {data ? (
        <div className="space-y-5">
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
            <div className="panel p-4">
              <p className="text-xs font-semibold uppercase text-slate-500">Assigned students</p>
              <p className="mt-1 text-2xl font-bold text-slate-900">{data.summary.totalStudents}</p>
            </div>
            <div className="panel p-4">
              <p className="text-xs font-semibold uppercase text-sky-700">Attending now</p>
              <p className="mt-1 text-2xl font-bold text-sky-700">{data.summary.inProgressCount}</p>
            </div>
            <div className="panel p-4">
              <p className="text-xs font-semibold uppercase text-emerald-700">Completed</p>
              <p className="mt-1 text-2xl font-bold text-emerald-700">{data.summary.completedCount}</p>
            </div>
            <div className="panel p-4">
              <p className="text-xs font-semibold uppercase text-slate-500">Not started</p>
              <p className="mt-1 text-2xl font-bold text-slate-700">{data.summary.notStartedCount}</p>
            </div>
            <div className="panel p-4">
              <p className="text-xs font-semibold uppercase text-amber-700">Flagged</p>
              <p className="mt-1 text-2xl font-bold text-amber-700">
                {data.summary.proctorFlaggedCount}
              </p>
            </div>
          </div>

          <div className="panel p-4">
            <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap gap-2">
                {(
                  [
                    ["ALL", "All"],
                    ["IN_PROGRESS", "In progress"],
                    ["COMPLETED", "Completed"],
                    ["NOT_STARTED", "Not started"],
                  ] as const
                ).map(([key, label]) => (
                  <button
                    key={key}
                    type="button"
                    onClick={() => setStatusFilter(key)}
                    className={`rounded-full px-3 py-1 text-xs font-semibold ${
                      statusFilter === key
                        ? "bg-brand-700 text-white"
                        : "border border-slate-200 bg-white text-slate-700 hover:bg-slate-50"
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>
              <input
                type="search"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search name, email, or roll…"
                className="w-full rounded-xl border border-sky-200 px-3 py-1.5 text-sm sm:w-64"
              />
            </div>

            {filtered.length === 0 ? (
              <p className="text-sm text-slate-600">No students match this filter.</p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-sm">
                  <thead>
                    <tr className="border-b border-slate-200 text-xs uppercase text-slate-500">
                      <th className="py-2 pr-3">Student</th>
                      <th className="py-2 pr-3">Class</th>
                      <th className="py-2 pr-3">Status</th>
                      <th className="py-2 pr-3">Completed / Remaining</th>
                      <th className="py-2 pr-3">Proctor</th>
                      <th className="py-2 text-right">Details</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {filtered.map((s) => {
                      const pct =
                        s.totalQuestions > 0
                          ? Math.round((s.answeredCount / s.totalQuestions) * 100)
                          : 0;
                      return (
                        <tr key={s.userId} className="hover:bg-sky-50/40">
                          <td className="py-2.5 pr-3">
                            <p className="font-semibold text-slate-900">{s.name}</p>
                            <p className="text-xs text-slate-500">
                              {s.rollNo ? `#${s.rollNo} · ` : ""}
                              {s.email}
                            </p>
                          </td>
                          <td className="py-2.5 pr-3 text-xs text-slate-600">
                            {s.program ? formatAcademic(s.program, "YEAR", s.level, s.section) : "—"}
                          </td>
                          <td className="py-2.5 pr-3">
                            {s.status === "IN_PROGRESS" ? (
                              <span className="badge-info">In progress</span>
                            ) : s.status === "COMPLETED" ? (
                              <span className="badge-ok">Completed</span>
                            ) : (
                              <span className="badge-warn">Not started</span>
                            )}
                          </td>
                          <td className="py-2.5 pr-3">
                            <div className="flex items-center gap-2">
                              <div className="h-2 w-24 overflow-hidden rounded-full bg-slate-200">
                                <div
                                  className="h-full bg-brand-600"
                                  style={{ width: `${pct}%` }}
                                />
                              </div>
                              <span className="text-xs font-medium text-slate-700">
                                {s.answeredCount}/{s.totalQuestions} done ({s.unansweredCount} left)
                              </span>
                            </div>
                          </td>
                          <td className="py-2.5 pr-3 text-xs text-slate-600">
                            <div>
                              {s.proctorFlagged ? (
                                <span className="font-semibold text-red-600">
                                  Flagged ({s.tabSwitchCount} tab / {s.fullscreenExitCount} fs
                                  {(s.windowBlurCount ?? 0) > 0 ? ` / ${s.windowBlurCount} blur` : ""}
                                  {(s.copyAttemptCount ?? 0) > 0 ? ` / ${s.copyAttemptCount} copy` : ""}
                                  {(s.ipChangeCount ?? 0) > 0 ? ` / ${s.ipChangeCount} IP!` : ""})
                                </span>
                              ) : s.tabSwitchCount > 0 ||
                                s.fullscreenExitCount > 0 ||
                                (s.windowBlurCount ?? 0) > 0 ||
                                (s.copyAttemptCount ?? 0) > 0 ? (
                                <span>
                                  {s.tabSwitchCount} tab / {s.fullscreenExitCount} fs
                                  {(s.windowBlurCount ?? 0) > 0 ? ` / ${s.windowBlurCount} blur` : ""}
                                  {(s.copyAttemptCount ?? 0) > 0 ? ` / ${s.copyAttemptCount} copy` : ""}
                                </span>
                              ) : (
                                "Clean"
                              )}
                            </div>
                            {s.lastIp || s.startIp ? (
                              <p className="mt-0.5 font-mono text-[10px] text-slate-400">
                                IP: {s.lastIp || s.startIp}
                                {(s.ipChangeCount ?? 0) > 0 ? " (changed!)" : ""}
                              </p>
                            ) : null}
                          </td>
                          <td className="py-2.5 text-right">
                            <Link
                              to={`/dashboard/${role}/tests/${id}/live/students/${s.userId}`}
                              className="text-xs font-semibold text-brand-700 hover:underline"
                            >
                              Student view
                            </Link>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          {selectedUserId ? (
            <section className="panel p-5">
              <div className="mb-3 flex items-center justify-between gap-3">
                <div>
                  <h3 className="section-title">
                    {detail ? `${detail.student.name} — Question progress` : "Loading student view…"}
                  </h3>
                  {detail ? (
                    <p className="section-sub">
                      {detail.summary.answeredCount} completed · {detail.summary.unansweredCount} not
                      completed (out of {detail.summary.totalQuestions})
                    </p>
                  ) : null}
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setSelectedUserId(null);
                    setDetail(null);
                  }}
                  className="btn-secondary text-xs"
                >
                  Close
                </button>
              </div>
              {detailLoading && !detail ? (
                <p className="text-sm text-slate-600">Loading questions…</p>
              ) : detail ? (
                <ul className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
                  {detail.questions.map((q) => (
                    <li
                      key={q.id}
                      className={`rounded-xl border p-3 text-sm ${
                        q.completed
                          ? "border-emerald-200 bg-emerald-50/60"
                          : "border-slate-200 bg-slate-50/60"
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-semibold text-slate-900">Q{q.order}</span>
                        <span className={q.completed ? "badge-ok" : "badge-warn"}>
                          {q.completed ? "Completed" : "Not completed"}
                        </span>
                      </div>
                      <p className="mt-1 line-clamp-2 text-xs text-slate-700">{q.prompt}</p>
                    </li>
                  ))}
                </ul>
              ) : null}
            </section>
          ) : null}
        </div>
      ) : null}
    </DashboardShell>
  );
}
