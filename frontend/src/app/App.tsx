import { lazy, Suspense } from "react";
import { BrowserRouter, Routes, Route, Navigate } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import Layout from "./Layout";
import Home from "../features/catalog/Home";
import { PageAnalytics } from "../lib/analytics";
const Browse = lazy(() => import("../features/catalog/Browse")),
  Detail = lazy(() => import("../features/catalog/Detail")),
  Info = lazy(() => import("../features/Info")),
  Leaderboard = lazy(() => import("../features/community/Leaderboard")),
  BecomeContributor = lazy(
    () => import("../features/community/BecomeContributor"),
  );
const Login = lazy(() =>
    import("../features/staff/Auth").then((m) => ({ default: m.Login })),
  ),
  ForgotPassword = lazy(() =>
    import("../features/staff/PasswordReset").then((m) => ({
      default: m.ForgotPassword,
    })),
  ),
  ResetPassword = lazy(() =>
    import("../features/staff/PasswordReset").then((m) => ({
      default: m.ResetPassword,
    })),
  ),
  VerifyEmail = lazy(() =>
    import("../features/staff/PasswordReset").then((m) => ({
      default: m.VerifyEmail,
    })),
  ),
  Guard = lazy(() =>
    import("../features/staff/Auth").then((m) => ({ default: m.Guard })),
  ),
  Workspace = lazy(() => import("../features/staff/Workspace")),
  Dashboard = lazy(() => import("../features/staff/Dashboard")),
  Content = lazy(() => import("../features/staff/Content")),
  Duplicates = lazy(() => import("../features/staff/Duplicates")),
  Upload = lazy(() => import("../features/staff/Upload")),
  ContributorProfile = lazy(() => import("../features/staff/Profile")),
  Taxonomy = lazy(() => import("../features/staff/Taxonomy")),
  StaffSettings = lazy(() => import("../features/staff/Settings")),
  Contributors = lazy(() => import("../features/staff/Contributors")),
  Messages = lazy(() => import("../features/staff/Messages")),
  Inbox = lazy(() => import("../features/staff/Inbox"));
const Analytics = lazy(() => import("../features/staff/Analytics"));
const MyEarnings = lazy(() =>
  import("../features/staff/Earnings").then((m) => ({ default: m.MyEarnings })),
);
const Payouts = lazy(() =>
  import("../features/staff/Earnings").then((m) => ({ default: m.Payouts })),
);
const Legacy = lazy(() => import("../features/Legacy"));
const Jobs = lazy(() => import("../features/careers/Jobs")),
  JobDetail = lazy(() =>
    import("../features/careers/Jobs").then((m) => ({ default: m.JobDetail })),
  ),
  Careers = lazy(() => import("../features/staff/Careers"));
const SyllabusIndex = lazy(() => import("../features/catalog/Syllabus")),
  SyllabusPage = lazy(() =>
    import("../features/catalog/Syllabus").then((m) => ({
      default: m.SyllabusPage,
    })),
  ),
  SyllabusAdmin = lazy(() => import("../features/staff/SyllabusAdmin"));
const client = new QueryClient({
  defaultOptions: { queries: { retry: 1, refetchOnWindowFocus: false } },
});
export default function App() {
  return (
    <QueryClientProvider client={client}>
      <BrowserRouter>
        <PageAnalytics />
        <Suspense
          fallback={
            <main className="page" role="status">
              Opening the library…
            </main>
          }
        >
          <Routes>
            <Route element={<Layout />}>
              <Route path="/" element={<Home />} />
              <Route path="/papers" element={<Browse />} />
              <Route path="/notes" element={<Browse kind="notes" />} />
              <Route path="/programs/:program/:branch" element={<Browse />} />
              <Route
                path="/subjects/:program/:branch/:semester/:subject"
                element={<Browse />}
              />
              <Route
                path="/papers/:program/:branch/:semester/:subject/:year/:slug"
                element={<Detail />}
              />
              <Route path="/paper/:slug" element={<Detail />} />
              <Route path="/notes/:slug" element={<Detail kind="notes" />} />
              <Route path="/contributors" element={<Leaderboard />} />
              <Route path="/contribute" element={<BecomeContributor />} />
              <Route path="/syllabus" element={<SyllabusIndex />} />
              <Route path="/syllabus/:slug" element={<SyllabusPage />} />
              <Route path="/jobs" element={<Jobs />} />
              <Route path="/jobs/:slug" element={<JobDetail />} />
              <Route path="/papers/:filename.pdf" element={<Legacy />} />
              <Route path="/New papers/*" element={<Legacy />} />
              <Route path="/images/:filename.pdf" element={<Legacy />} />
              <Route path="/other pages 1/*" element={<Legacy />} />
              <Route path="/Portfolio_Website/*" element={<Legacy />} />
              {["about", "privacy", "copyright", "contact"].map((page) => (
                <Route
                  key={page}
                  path={`/${page}`}
                  element={<Info page={page} />}
                />
              ))}
              <Route
                path="/our-story"
                element={<Navigate to="/about" replace />}
              />
              <Route path="/story" element={<Navigate to="/about" replace />} />
              <Route path="/admin/login" element={<Login />} />
              <Route path="/contributor/login" element={<Login />} />
              <Route path="/forgot-password" element={<ForgotPassword />} />
              <Route path="/reset-password" element={<ResetPassword />} />
              <Route path="/verify-email" element={<VerifyEmail />} />
              <Route element={<Guard role="admin" />}>
                <Route path="/admin" element={<Workspace />}>
                  <Route index element={<Dashboard />} />
                  <Route path="papers" element={<Content />} />
                  <Route path="notes" element={<Content kind="notes" />} />
                  <Route path="upload" element={<Upload />} />
                  <Route path="moderation" element={<Content moderation />} />
                  <Route path="duplicates" element={<Duplicates />} />
                  <Route path="taxonomy" element={<Taxonomy />} />
                  <Route path="contributors" element={<Contributors />} />
                  <Route path="messages" element={<Messages />} />
                  <Route
                    path="messages/:contributorId"
                    element={<Messages />}
                  />
                  <Route path="inbox" element={<Inbox />} />
                  <Route path="audit" element={<Inbox audit />} />
                  <Route path="analytics" element={<Analytics />} />
                  <Route path="payouts" element={<Payouts />} />
                  <Route path="jobs" element={<Careers />} />
                  <Route path="syllabus" element={<SyllabusAdmin />} />
                  <Route path="settings" element={<StaffSettings />} />
                </Route>
              </Route>
              <Route element={<Guard role="contributor" />}>
                <Route path="/contributor" element={<Workspace />}>
                  <Route index element={<Content />} />
                  <Route path="notes" element={<Content kind="notes" />} />
                  <Route path="upload" element={<Upload />} />
                  <Route path="earnings" element={<MyEarnings />} />
                  <Route path="messages" element={<Messages />} />
                  <Route path="profile" element={<ContributorProfile />} />
                </Route>
              </Route>
              <Route path="*" element={<Info page="missing" />} />
            </Route>
          </Routes>
        </Suspense>
      </BrowserRouter>
    </QueryClientProvider>
  );
}
