import { useCallback } from 'react';
import { listBrands } from '../api/client.js';
import { Calendar } from '../components/Calendar.js';
import { VentureNote } from '../components/VentureNote.js';
import { useDocumentTitle, useResource } from '../hooks.js';
import { useVenture } from '../venture.js';

/**
 * The calendar of every venture, or of the chosen venture in its own time zone with a filter
 * for its brands. The venture is chosen in the top bar.
 */
export function CalendarPage() {
  const { venture } = useVenture();
  useDocumentTitle('Calendar');
  // The heading is drawn once, outside the loading, error and loaded states, so it is the
  // same element throughout.
  return (
    <>
      <h1>Calendar</h1>
      <VentureNote />
      {venture === undefined ? (
        <Calendar kind="organisation" />
      ) : (
        <VentureCalendar key={venture.id} />
      )}
    </>
  );
}

function VentureCalendar() {
  const { venture } = useVenture();
  const workspaceId = venture?.id ?? '';
  const { state } = useResource(
    useCallback((signal: AbortSignal) => listBrands(workspaceId, signal), [workspaceId]),
  );
  if (venture === undefined) return null;
  if (state.status === 'loading') return <p role="status">Loading calendar.</p>;
  if (state.status === 'error') {
    return (
      <p className="form-error" role="alert">
        <span className="error-prefix">Error: </span>
        {state.error.message}
      </p>
    );
  }
  return <Calendar kind="workspace" workspace={venture} brands={state.data} />;
}
