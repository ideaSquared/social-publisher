import { useCallback, useEffect, useId, useRef } from 'react';
import { useSearchParams } from 'react-router';
import type { WorkspaceDto } from '@sp/contracts';
import { listBrands } from '../api/client.js';
import { Calendar } from '../components/Calendar.js';
import { Icon } from '../components/Icons.js';
import { VentureSwatch } from '../components/VentureSwatch.js';
import { useDocumentTitle, useResource } from '../hooks.js';
import { CALENDAR_VENTURES_PARAM, useVenture } from '../venture.js';

/**
 * The ventures the calendar shows: the ids in `?ventures=` that the user can see, in the order
 * of the venture list. An empty list means every venture.
 */
export function parseVentureSelection(
  value: string | null,
  ventures: readonly WorkspaceDto[],
): string[] {
  if (value === null) return [];
  const wanted = new Set(value.split(',').map((part) => part.trim()));
  return ventures.filter((venture) => wanted.has(venture.id)).map((venture) => venture.id);
}

/**
 * The calendar of every venture, of some of them, or of one venture in its own time zone with a
 * filter for its brands.
 *
 * The chips choose the ventures and keep the choice in `?ventures=<id>,<id>`. They and the top
 * bar's venture switcher are one choice seen twice:
 * - With no `?ventures=`, the top bar decides: one venture, or all of them.
 * - Choosing chips sets the top bar too: one chip chooses that venture there, several or all
 *   choose "All ventures" there. So other pages follow a one-venture choice.
 * - Choosing in the top bar removes `?ventures=`, so the top bar's choice is what shows.
 */
export function CalendarPage() {
  const { venture, ventures, followVentureId } = useVenture();
  const [searchParams, setSearchParams] = useSearchParams();
  useDocumentTitle('Calendar');

  const raw = searchParams.get(CALENDAR_VENTURES_PARAM);
  const fromAddress = parseVentureSelection(raw, ventures);
  const usable = fromAddress.length > 0 && fromAddress.length < ventures.length;
  const selection: readonly string[] = usable
    ? fromAddress
    : raw === null && venture !== undefined
      ? [venture.id]
      : [];
  const onlyId = selection.length === 1 ? selection[0] : undefined;
  const only = ventures.find((candidate) => candidate.id === onlyId);

  // When the address changes, the top bar follows it: one venture there, or "All ventures" for
  // several. An address naming none of the ventures, or all of them, is tidied to no parameter.
  // Only a change of address does this, so a choice made in the top bar is never undone here.
  const syncedRaw = useRef<string | null | undefined>(undefined);
  useEffect(() => {
    if (syncedRaw.current === raw) return;
    syncedRaw.current = raw;
    if (raw === null) return;
    if (!usable) {
      const next = new URLSearchParams(searchParams);
      next.delete(CALENDAR_VENTURES_PARAM);
      setSearchParams(next, { replace: true });
      if (fromAddress.length > 0) followVentureId('');
      return;
    }
    const wantedTopBar = onlyId ?? '';
    if ((venture?.id ?? '') !== wantedTopBar) followVentureId(wantedTopBar);
  }, [
    raw,
    usable,
    onlyId,
    venture,
    fromAddress.length,
    searchParams,
    setSearchParams,
    followVentureId,
  ]);

  const choose = (ids: readonly string[]): void => {
    const next = new URLSearchParams(searchParams);
    const all = ids.length === 0 || ids.length >= ventures.length;
    if (all) next.delete(CALENDAR_VENTURES_PARAM);
    else next.set(CALENDAR_VENTURES_PARAM, ids.join(','));
    // The brand filter belongs to one venture.
    if (all || ids.length > 1) next.delete('brand');
    setSearchParams(next);
    followVentureId(!all && ids.length === 1 ? (ids[0] ?? '') : '');
  };
  const toggle = (id: string): void => {
    if (selection.length === 0) {
      choose([id]);
      return;
    }
    const chosen = new Set(
      selection.includes(id) ? selection.filter((x) => x !== id) : [...selection, id],
    );
    choose(
      ventures.filter((candidate) => chosen.has(candidate.id)).map((candidate) => candidate.id),
    );
  };

  return (
    <>
      <h1>Calendar</h1>
      {ventures.length > 1 && (
        <VentureChips
          ventures={ventures}
          selection={selection}
          onAll={() => choose([])}
          onToggle={toggle}
        />
      )}
      {only !== undefined ? (
        <VentureCalendar key={only.id} venture={only} />
      ) : (
        <Calendar kind="organisation" ventureIds={selection} />
      )}
    </>
  );
}

/** Toggle buttons, one per venture, and "All ventures". */
function VentureChips({
  ventures,
  selection,
  onAll,
  onToggle,
}: {
  readonly ventures: readonly WorkspaceDto[];
  readonly selection: readonly string[];
  readonly onAll: () => void;
  readonly onToggle: (id: string) => void;
}) {
  const labelId = useId();
  const all = selection.length === 0;
  return (
    <div className="venture-chips" role="group" aria-labelledby={labelId}>
      <span id={labelId} className="venture-chips-label">
        Ventures
      </span>
      <button type="button" className="venture-chip" aria-pressed={all} onClick={onAll}>
        {all && <Icon name="check" />}
        All ventures
      </button>
      {ventures.map((venture) => {
        const pressed = !all && selection.includes(venture.id);
        return (
          <button
            key={venture.id}
            type="button"
            className="venture-chip"
            aria-pressed={pressed}
            onClick={() => onToggle(venture.id)}
          >
            {pressed && <Icon name="check" />}
            <VentureSwatch venture={venture} />
            {venture.name}
          </button>
        );
      })}
    </div>
  );
}

function VentureCalendar({ venture }: { readonly venture: WorkspaceDto }) {
  const workspaceId = venture.id;
  const { state } = useResource(
    useCallback((signal: AbortSignal) => listBrands(workspaceId, signal), [workspaceId]),
  );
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
