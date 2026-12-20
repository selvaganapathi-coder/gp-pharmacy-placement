import { Suspense, lazy } from "react";
import { Routes, Route, Navigate } from "react-router-dom";
import { AuthProvider } from "@/context/AuthContext";
import { RequireAuth, RequireRoles } from "@/components/Guard";
import { HomeRedirect } from "@/pages/HomeRedirect";
import { LoginPage } from "@/pages/LoginPage";
import { DashboardRedirect } from "@/pages/DashboardRedirect";

const ForgotPasswordPage = lazy(() => import("@/pages/ForgotPasswordPage").then((m) => ({ default: m.ForgotPasswordPage })));
const ResetPasswordPage = lazy(() => import("@/pages/ResetPasswordPage").then((m) => ({ default: m.ResetPasswordPage })));
const ChangePasswordPage = lazy(() => import("@/pages/ChangePasswordPage").then((m) => ({ default: m.ChangePasswordPage })));
const StudentDashboard = lazy(() => import("@/pages/StudentDashboard").then((m) => ({ default: m.StudentDashboard })));
const StudentTestPage = lazy(() => import("@/pages/StudentTestPage").then((m) => ({ default: m.StudentTestPage })));
const StudentTestResultPage = lazy(() => import("@/pages/StudentTestResultPage").then((m) => ({ default: m.StudentTestResultPage })));
const StudentResultsPage = lazy(() => import("@/pages/StudentResultsPage").then((m) => ({ default: m.StudentResultsPage })));
const StudentTestsPage = lazy(() => import("@/pages/StudentTestsPage").then((m) => ({ default: m.StudentTestsPage })));
const StudentPracticePage = lazy(() => import("@/pages/StudentPracticePage").then((m) => ({ default: m.StudentPracticePage })));
const StudentSelfAssessPage = lazy(() => import("@/pages/StudentSelfAssessPage").then((m) => ({ default: m.StudentSelfAssessPage })));
const StaffDashboard = lazy(() => import("@/pages/StaffDashboard").then((m) => ({ default: m.StaffDashboard })));
const StaffNewTestPage = lazy(() => import("@/pages/StaffNewTestPage").then((m) => ({ default: m.StaffNewTestPage })));
const StaffTestsPage = lazy(() => import("@/pages/StaffTestsPage").then((m) => ({ default: m.StaffTestsPage })));
const StaffTestResultsPage = lazy(() => import("@/pages/StaffTestResultsPage").then((m) => ({ default: m.StaffTestResultsPage })));
const StaffAttemptReviewPage = lazy(() => import("@/pages/StaffAttemptReviewPage").then((m) => ({ default: m.StaffAttemptReviewPage })));
const LeaderboardPage = lazy(() => import("@/pages/LeaderboardPage").then((m) => ({ default: m.LeaderboardPage })));
const StaffTestViewPage = lazy(() => import("@/pages/StaffTestViewPage").then((m) => ({ default: m.StaffTestViewPage })));
const StaffTestEditPage = lazy(() => import("@/pages/StaffTestEditPage").then((m) => ({ default: m.StaffTestEditPage })));
const StaffStudentsPage = lazy(() => import("@/pages/StaffStudentsPage").then((m) => ({ default: m.StaffStudentsPage })));
const StaffStudentDetailPage = lazy(() => import("@/pages/StaffStudentDetailPage").then((m) => ({ default: m.StaffStudentDetailPage })));
const ResultsByTestPage = lazy(() => import("@/pages/ResultsByTestPage").then((m) => ({ default: m.ResultsByTestPage })));
const AdminDashboard = lazy(() => import("@/pages/AdminDashboard").then((m) => ({ default: m.AdminDashboard })));
const AdminNewTestPage = lazy(() => import("@/pages/AdminNewTestPage").then((m) => ({ default: m.AdminNewTestPage })));
const AdminPersonPage = lazy(() => import("@/pages/AdminPersonPage").then((m) => ({ default: m.AdminPersonPage })));
const AdminSettingsPage = lazy(() => import("@/pages/AdminSettingsPage").then((m) => ({ default: m.AdminSettingsPage })));
const AnalyticsPage = lazy(() => import("@/pages/AnalyticsPage").then((m) => ({ default: m.AnalyticsPage })));
const QuestionBanksPage = lazy(() => import("@/pages/QuestionBanksPage").then((m) => ({ default: m.QuestionBanksPage })));
const QuestionBankDetailPage = lazy(() => import("@/pages/QuestionBankDetailPage").then((m) => ({ default: m.QuestionBankDetailPage })));
const LiveTrackingPage = lazy(() => import("@/pages/LiveTrackingPage").then((m) => ({ default: m.LiveTrackingPage })));
const LiveStudentDetailPage = lazy(() => import("@/pages/LiveStudentDetailPage").then((m) => ({ default: m.LiveStudentDetailPage })));
const SkillMasterPage = lazy(() => import("@/modules/skill-assessment").then((m) => ({ default: m.SkillMasterPage })));
const SkillCategoryDetailPage = lazy(() => import("@/modules/skill-assessment").then((m) => ({ default: m.SkillCategoryDetailPage })));

export default function App() {
  return (
    <AuthProvider>
      <Suspense fallback={<div className="flex min-h-screen items-center justify-center text-sm text-slate-500">Loading…</div>}>
      <Routes>
        <Route path="/login" element={<LoginPage />} />
        <Route path="/forgot-password" element={<ForgotPasswordPage />} />
        <Route path="/reset-password" element={<ResetPasswordPage />} />
        <Route
          path="/change-password"
          element={
            <RequireAuth>
              <ChangePasswordPage />
            </RequireAuth>
          }
        />
        <Route path="/" element={<HomeRedirect />} />
        <Route
          path="/dashboard"
          element={
            <RequireAuth>
              <DashboardRedirect />
            </RequireAuth>
          }
        />
        <Route
          path="/dashboard/student"
          element={
            <RequireAuth>
              <RequireRoles roles={["STUDENT"]}>
                <StudentDashboard />
              </RequireRoles>
            </RequireAuth>
          }
        />
        <Route
          path="/dashboard/student/test/:id"
          element={
            <RequireAuth>
              <RequireRoles roles={["STUDENT"]}>
                <StudentTestPage />
              </RequireRoles>
            </RequireAuth>
          }
        />
        <Route
          path="/dashboard/student/attempts/:attemptId/result"
          element={
            <RequireAuth>
              <RequireRoles roles={["STUDENT"]}>
                <StudentTestResultPage />
              </RequireRoles>
            </RequireAuth>
          }
        />
        <Route
          path="/dashboard/student/results"
          element={
            <RequireAuth>
              <RequireRoles roles={["STUDENT"]}>
                <StudentResultsPage />
              </RequireRoles>
            </RequireAuth>
          }
        />
        <Route
          path="/dashboard/student/leaderboard"
          element={
            <RequireAuth>
              <RequireRoles roles={["STUDENT"]}>
                <LeaderboardPage role="student" />
              </RequireRoles>
            </RequireAuth>
          }
        />
        <Route
          path="/dashboard/student/tests"
          element={
            <RequireAuth>
              <RequireRoles roles={["STUDENT"]}>
                <StudentTestsPage />
              </RequireRoles>
            </RequireAuth>
          }
        />
        <Route
          path="/dashboard/student/practice"
          element={
            <RequireAuth>
              <RequireRoles roles={["STUDENT"]}>
                <StudentPracticePage />
              </RequireRoles>
            </RequireAuth>
          }
        />
        <Route
          path="/dashboard/student/assess/:id"
          element={
            <RequireAuth>
              <RequireRoles roles={["STUDENT"]}>
                <StudentSelfAssessPage />
              </RequireRoles>
            </RequireAuth>
          }
        />
        <Route
          path="/dashboard/staff"
          element={
            <RequireAuth>
              <RequireRoles roles={["STAFF"]}>
                <StaffDashboard />
              </RequireRoles>
            </RequireAuth>
          }
        />
        <Route
          path="/dashboard/staff/tests"
          element={
            <RequireAuth>
              <RequireRoles roles={["STAFF"]}>
                <StaffTestsPage />
              </RequireRoles>
            </RequireAuth>
          }
        />
        <Route
          path="/dashboard/staff/results"
          element={
            <RequireAuth>
              <RequireRoles roles={["STAFF"]}>
                <ResultsByTestPage role="staff" />
              </RequireRoles>
            </RequireAuth>
          }
        />
        <Route
          path="/dashboard/staff/students"
          element={
            <RequireAuth>
              <RequireRoles roles={["STAFF"]}>
                <StaffStudentsPage role="staff" />
              </RequireRoles>
            </RequireAuth>
          }
        />
        <Route
          path="/dashboard/staff/students/:id"
          element={
            <RequireAuth>
              <RequireRoles roles={["STAFF"]}>
                <StaffStudentDetailPage role="staff" />
              </RequireRoles>
            </RequireAuth>
          }
        />
        <Route
          path="/dashboard/staff/tests/new"
          element={
            <RequireAuth>
              <RequireRoles roles={["STAFF"]}>
                <StaffNewTestPage />
              </RequireRoles>
            </RequireAuth>
          }
        />
        <Route
          path="/dashboard/staff/tests/:id/edit"
          element={
            <RequireAuth>
              <RequireRoles roles={["STAFF"]}>
                <StaffTestEditPage />
              </RequireRoles>
            </RequireAuth>
          }
        />
        <Route
          path="/dashboard/staff/tests/:id"
          element={
            <RequireAuth>
              <RequireRoles roles={["STAFF"]}>
                <StaffTestViewPage />
              </RequireRoles>
            </RequireAuth>
          }
        />
        <Route
          path="/dashboard/staff/tests/:id/results"
          element={
            <RequireAuth>
              <RequireRoles roles={["STAFF"]}>
                <StaffTestResultsPage />
              </RequireRoles>
            </RequireAuth>
          }
        />
        <Route
          path="/dashboard/staff/tests/:id/live"
          element={
            <RequireAuth>
              <RequireRoles roles={["STAFF"]}>
                <LiveTrackingPage role="staff" />
              </RequireRoles>
            </RequireAuth>
          }
        />
        <Route
          path="/dashboard/staff/tests/:id/live/students/:userId"
          element={
            <RequireAuth>
              <RequireRoles roles={["STAFF"]}>
                <LiveStudentDetailPage role="staff" />
              </RequireRoles>
            </RequireAuth>
          }
        />
        <Route
          path="/dashboard/staff/tests/:id/attempts/:attemptId"
          element={
            <RequireAuth>
              <RequireRoles roles={["STAFF"]}>
                <StaffAttemptReviewPage />
              </RequireRoles>
            </RequireAuth>
          }
        />
        <Route
          path="/dashboard/staff/analytics"
          element={
            <RequireAuth>
              <RequireRoles roles={["STAFF"]}>
                <AnalyticsPage role="staff" />
              </RequireRoles>
            </RequireAuth>
          }
        />
        <Route
          path="/dashboard/staff/leaderboard"
          element={
            <RequireAuth>
              <RequireRoles roles={["STAFF"]}>
                <LeaderboardPage role="staff" />
              </RequireRoles>
            </RequireAuth>
          }
        />
        <Route
          path="/dashboard/staff/question-banks"
          element={
            <RequireAuth>
              <RequireRoles roles={["STAFF"]}>
                <QuestionBanksPage role="staff" />
              </RequireRoles>
            </RequireAuth>
          }
        />
        <Route
          path="/dashboard/staff/question-banks/:id"
          element={
            <RequireAuth>
              <RequireRoles roles={["STAFF"]}>
                <QuestionBankDetailPage role="staff" />
              </RequireRoles>
            </RequireAuth>
          }
        />
        <Route
          path="/dashboard/admin"
          element={
            <RequireAuth>
              <RequireRoles roles={["ADMIN"]}>
                <AdminDashboard />
              </RequireRoles>
            </RequireAuth>
          }
        />
        <Route
          path="/dashboard/admin/settings"
          element={
            <RequireAuth>
              <RequireRoles roles={["ADMIN"]}>
                <AdminSettingsPage />
              </RequireRoles>
            </RequireAuth>
          }
        />
        <Route
          path="/dashboard/admin/people/:id"
          element={
            <RequireAuth>
              <RequireRoles roles={["ADMIN"]}>
                <AdminPersonPage />
              </RequireRoles>
            </RequireAuth>
          }
        />
        <Route
          path="/dashboard/admin/analytics"
          element={
            <RequireAuth>
              <RequireRoles roles={["ADMIN"]}>
                <AnalyticsPage role="admin" />
              </RequireRoles>
            </RequireAuth>
          }
        />
        <Route
          path="/dashboard/admin/leaderboard"
          element={
            <RequireAuth>
              <RequireRoles roles={["ADMIN"]}>
                <LeaderboardPage role="admin" />
              </RequireRoles>
            </RequireAuth>
          }
        />
        <Route
          path="/dashboard/admin/skills/master"
          element={
            <RequireAuth>
              <RequireRoles roles={["ADMIN"]}>
                <SkillMasterPage />
              </RequireRoles>
            </RequireAuth>
          }
        />
        <Route
          path="/dashboard/admin/skills/master/:categoryId"
          element={
            <RequireAuth>
              <RequireRoles roles={["ADMIN"]}>
                <SkillCategoryDetailPage />
              </RequireRoles>
            </RequireAuth>
          }
        />
        <Route
          path="/dashboard/admin/results"
          element={
            <RequireAuth>
              <RequireRoles roles={["ADMIN"]}>
                <ResultsByTestPage role="admin" />
              </RequireRoles>
            </RequireAuth>
          }
        />
        <Route
          path="/dashboard/admin/students"
          element={
            <RequireAuth>
              <RequireRoles roles={["ADMIN"]}>
                <StaffStudentsPage role="admin" />
              </RequireRoles>
            </RequireAuth>
          }
        />
        <Route
          path="/dashboard/admin/students/:id"
          element={
            <RequireAuth>
              <RequireRoles roles={["ADMIN"]}>
                <StaffStudentDetailPage role="admin" />
              </RequireRoles>
            </RequireAuth>
          }
        />
        <Route
          path="/dashboard/admin/tests/new"
          element={
            <RequireAuth>
              <RequireRoles roles={["ADMIN"]}>
                <AdminNewTestPage />
              </RequireRoles>
            </RequireAuth>
          }
        />
        <Route
          path="/dashboard/admin/tests/:id/edit"
          element={
            <RequireAuth>
              <RequireRoles roles={["ADMIN"]}>
                <StaffTestEditPage
                  backHref="/dashboard/admin?tab=tests"
                  testsBase="/dashboard/admin/tests"
                />
              </RequireRoles>
            </RequireAuth>
          }
        />
        <Route
          path="/dashboard/admin/tests/:id"
          element={
            <RequireAuth>
              <RequireRoles roles={["ADMIN"]}>
                <StaffTestViewPage
                  backHref="/dashboard/admin?tab=tests"
                  backLabel="All tests"
                />
              </RequireRoles>
            </RequireAuth>
          }
        />
        <Route
          path="/dashboard/admin/tests/:id/results"
          element={
            <RequireAuth>
              <RequireRoles roles={["ADMIN"]}>
                <StaffTestResultsPage role="admin" />
              </RequireRoles>
            </RequireAuth>
          }
        />
        <Route
          path="/dashboard/admin/tests/:id/live"
          element={
            <RequireAuth>
              <RequireRoles roles={["ADMIN"]}>
                <LiveTrackingPage role="admin" />
              </RequireRoles>
            </RequireAuth>
          }
        />
        <Route
          path="/dashboard/admin/tests/:id/live/students/:userId"
          element={
            <RequireAuth>
              <RequireRoles roles={["ADMIN"]}>
                <LiveStudentDetailPage role="admin" />
              </RequireRoles>
            </RequireAuth>
          }
        />
        <Route
          path="/dashboard/admin/tests/:id/attempts/:attemptId"
          element={
            <RequireAuth>
              <RequireRoles roles={["ADMIN"]}>
                <StaffAttemptReviewPage role="admin" />
              </RequireRoles>
            </RequireAuth>
          }
        />
        <Route
          path="/dashboard/admin/question-banks"
          element={
            <RequireAuth>
              <RequireRoles roles={["ADMIN"]}>
                <QuestionBanksPage role="admin" />
              </RequireRoles>
            </RequireAuth>
          }
        />
        <Route
          path="/dashboard/admin/question-banks/:id"
          element={
            <RequireAuth>
              <RequireRoles roles={["ADMIN"]}>
                <QuestionBankDetailPage role="admin" />
              </RequireRoles>
            </RequireAuth>
          }
        />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
      </Suspense>
    </AuthProvider>
  );
}
