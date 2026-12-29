import { Route, Routes } from 'react-router';
import { RequireSession } from './components/RequireSession.js';
import { Shell } from './components/Shell.js';
import { VentureFrame } from './components/WorkspaceData.js';
import { AccountsPage } from './pages/AccountsPage.js';
import { AddAccountsFromListPage } from './pages/AddAccountsFromListPage.js';
import { CalendarPage } from './pages/CalendarPages.js';
import { CampaignPage } from './pages/CampaignPage.js';
import { CampaignsPage } from './pages/CampaignsPage.js';
import { ImportKeysPage } from './pages/ImportKeysPage.js';
import { LoginPage } from './pages/LoginPage.js';
import { MetaAccountsPage } from './pages/MetaAccountsPage.js';
import { LinkedinAccountsPage } from './pages/LinkedinAccountsPage.js';
import { DraftsPage } from './pages/DraftsPage.js';
import { NeedsApprovalPage } from './pages/NeedsApprovalPage.js';
import { NotFoundPage } from './pages/NotFoundPage.js';
import { NewPostRoute, PostRoute } from './pages/PostComposerPage.js';
import { ResultsPage } from './pages/ResultsPage.js';
import { PostsPage } from './pages/PostsPage.js';
import { ReadyToPostPage } from './pages/ReadyToPostPage.js';
import { ScheduleSettingsPage } from './pages/ScheduleSettingsPage.js';
import { SystemPage } from './pages/SystemPage.js';
import { ThisWeekPage } from './pages/ThisWeekPage.js';
import { WorkspaceDetailPage } from './pages/WorkspaceDetailPage.js';
import { WorkspacesPage } from './pages/WorkspacesPage.js';
import { OldAccountAddress, RedirectTo, RedirectWithParams } from './redirects.js';
import { SessionProvider } from './session.js';

/** The whole app below the router, so tests can supply their own router. */
export function App() {
  return (
    <SessionProvider>
      <Routes>
        <Route path="/login" element={<LoginPage />} />
        <Route element={<RequireSession />}>
          {/* Old addresses. They keep the query string and the hash. */}
          <Route path="workspaces" element={<RedirectTo to="/ventures" />} />
          <Route
            path="workspaces/:workspaceId"
            element={<RedirectWithParams to="/ventures/:workspaceId" />}
          />
          <Route
            path="workspaces/:workspaceId/calendar"
            element={<RedirectWithParams to="/calendar" asVenture />}
          />
          <Route
            path="workspaces/:workspaceId/posts"
            element={<RedirectWithParams to="/posts" asVenture />}
          />
          <Route
            path="workspaces/:workspaceId/posts/new"
            element={<RedirectWithParams to="/posts/new" asVenture />}
          />
          <Route
            path="workspaces/:workspaceId/posts/:postId"
            element={<RedirectWithParams to="/posts/:postId" />}
          />
          <Route
            path="workspaces/:workspaceId/campaigns"
            element={<RedirectWithParams to="/campaigns" asVenture />}
          />
          <Route
            path="workspaces/:workspaceId/campaigns/:campaignId"
            element={<RedirectWithParams to="/campaigns/:campaignId" />}
          />
          <Route
            path="workspaces/:workspaceId/schedule"
            element={<RedirectWithParams to="/ventures/:workspaceId/schedule" />}
          />
          <Route path="meta-accounts" element={<RedirectTo to="/accounts/meta" />} />
          <Route path="instagram-accounts" element={<RedirectTo to="/accounts/meta" />} />
          <Route path="add-accounts" element={<RedirectTo to="/accounts/add" />} />

          <Route element={<Shell />}>
            <Route index element={<ThisWeekPage />} />
            <Route path="calendar" element={<CalendarPage />} />
            <Route path="posts" element={<PostsPage />} />
            <Route path="posts/new" element={<NewPostRoute />} />
            <Route path="posts/:postId" element={<PostRoute />} />
            <Route path="results" element={<ResultsPage />} />
            <Route path="drafts" element={<DraftsPage />} />
            <Route path="needs-approval" element={<NeedsApprovalPage />} />
            <Route path="ready-to-post" element={<ReadyToPostPage />} />
            <Route path="campaigns" element={<CampaignsPage />} />
            <Route path="campaigns/:campaignId" element={<CampaignPage />} />
            <Route path="accounts" element={<AccountsPage />} />
            <Route path="accounts/meta" element={<MetaAccountsPage />} />
            <Route path="accounts/linkedin" element={<LinkedinAccountsPage />} />
            <Route path="accounts/add" element={<AddAccountsFromListPage />} />
            <Route path="ventures" element={<WorkspacesPage />} />
            <Route
              path="ventures/:workspaceId"
              element={
                <OldAccountAddress>
                  <VentureFrame />
                </OldAccountAddress>
              }
            >
              <Route index element={<WorkspaceDetailPage />} />
              <Route path="schedule" element={<ScheduleSettingsPage />} />
            </Route>
            <Route path="system" element={<SystemPage />} />
            <Route path="system/import-keys" element={<ImportKeysPage />} />
            <Route path="*" element={<NotFoundPage />} />
          </Route>
        </Route>
      </Routes>
    </SessionProvider>
  );
}
