import { listWorkspaces } from '../api/client.js';
import { Calendar } from '../components/Calendar.js';
import { useWorkspace } from '../components/WorkspaceLayout.js';
import { useDocumentTitle, useResource } from '../hooks.js';

/** The organisation calendar: every workspace the user can see. */
export function CalendarPage() {
  const { state } = useResource(listWorkspaces);
  useDocumentTitle('Calendar');

  // The heading is drawn once, outside the loading, error and loaded states, so it is the
  // same element throughout.
  return (
    <>
      <h1>Calendar</h1>
      {state.status === 'loading' && <p role="status">Loading calendar.</p>}
      {state.status === 'error' && (
        <p className="form-error" role="alert">
          <span className="error-prefix">Error: </span>
          {state.error.message}
        </p>
      )}
      {state.status === 'ready' && <Calendar kind="organisation" workspaces={state.data} />}
    </>
  );
}

/** The Calendar tab of a workspace, shown in the workspace's own time zone. */
export function WorkspaceCalendarPage() {
  const { workspace, brands } = useWorkspace();
  useDocumentTitle(`Calendar - ${workspace.name}`);
  return <Calendar kind="workspace" workspace={workspace} brands={brands} />;
}
