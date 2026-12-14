import { Navigate, Route, Routes, useLocation } from 'react-router';
import { RequireSession } from './components/RequireSession.js';
import { Shell } from './components/Shell.js';
import { WorkspaceLayout } from './components/WorkspaceLayout.js';
import { AddAccountsFromListPage } from './pages/AddAccountsFromListPage.js';
import { CalendarPage, WorkspaceCalendarPage } from './pages/CalendarPages.js';
import { CampaignPage } from './pages/CampaignPage.js';
import { CampaignsPage } from './pages/CampaignsPage.js';
import { ImportKeysPage } from './pages/ImportKeysPage.js';
import { LoginPage } from './pages/LoginPage.js';
import { MetaAccountsPage } from './pages/MetaAccountsPage.js';
import { NeedsApprovalPage } from './pages/NeedsApprovalPage.js';
import { NotFoundPage } from './pages/NotFoundPage.js';
import { PostComposerPage } from './pages/PostComposerPage.js';
import { PostsPage } from './pages/PostsPage.js';
import { ReadyToPostPage } from './pages/ReadyToPostPage.js';
import { ScheduleSettingsPage } from './pages/ScheduleSettingsPage.js';
import { SystemPage } from './pages/SystemPage.js';
import { WorkspaceDetailPage } from './pages/WorkspaceDetailPage.js';
import { WorkspacesPage } from './pages/WorkspacesPage.js';
import { SessionProvider } from './session.js';

/** The page used to be called Instagram accounts. Old bookmarks and links keep their query. */
function RedirectToMetaAccounts() {
  const { search } = useLocation();
  return <Navigate to={`/meta-accounts${search}`} replace />;
}

/** The whole app below the router, so tests can supply their own router. */
export function App() {
  return (
    <SessionProvider>
      <Routes>
        <Route path="/login" element={<LoginPage />} />
        <Route element={<RequireSession />}>
          <Route element={<Shell />}>
            <Route index element={<Navigate to="/calendar" replace />} />
            <Route path="calendar" element={<CalendarPage />} />
            <Route path="needs-approval" element={<NeedsApprovalPage />} />
            <Route path="ready-to-post" element={<ReadyToPostPage />} />
            <Route path="workspaces" element={<WorkspacesPage />} />
            <Route path="workspaces/:workspaceId" element={<WorkspaceLayout />}>
              <Route index element={<WorkspaceDetailPage />} />
              <Route path="calendar" element={<WorkspaceCalendarPage />} />
              <Route path="posts" element={<PostsPage />} />
              <Route path="posts/new" element={<PostComposerPage />} />
              <Route path="posts/:postId" element={<PostComposerPage />} />
              <Route path="campaigns" element={<CampaignsPage />} />
              <Route path="campaigns/:campaignId" element={<CampaignPage />} />
              <Route path="schedule" element={<ScheduleSettingsPage />} />
            </Route>
            <Route path="meta-accounts" element={<MetaAccountsPage />} />
            <Route path="instagram-accounts" element={<RedirectToMetaAccounts />} />
            <Route path="add-accounts" element={<AddAccountsFromListPage />} />
            <Route path="system" element={<SystemPage />} />
            <Route path="system/import-keys" element={<ImportKeysPage />} />
            <Route path="*" element={<NotFoundPage />} />
          </Route>
        </Route>
      </Routes>
    </SessionProvider>
  );
}
