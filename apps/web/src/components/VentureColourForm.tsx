import { useId, useState } from 'react';
import type { FormEvent } from 'react';
import { isPlaceholderVentureColour, ventureColourOf } from '@sp/contracts';
import type { WorkspaceDto } from '@sp/contracts';
import { toApiError, updateWorkspace } from '../api/client.js';
import { VentureSwatch } from './VentureSwatch.js';

type SaveState =
  | { readonly status: 'idle' | 'saving' | 'saved' }
  | { readonly status: 'error'; readonly message: string };

/** Why the colour is what it is, when it is not the venture's own brand colour. */
function ColourNote({ workspace }: { readonly workspace: WorkspaceDto }) {
  if (workspace.colour === null) {
    return <p className="meta">No colour chosen: this one is picked automatically.</p>;
  }
  if (isPlaceholderVentureColour(workspace.name, workspace.colour)) {
    return (
      <p className="meta">
        Placeholder: {workspace.name} has no brand colour yet. Choose one to replace it.
      </p>
    );
  }
  return null;
}

/**
 * A venture's colour on the Ventures page: what marks its posts on the calendar. An
 * organisation owner or admin can change it; everyone else sees it.
 */
export function VentureColourForm({
  workspace,
  canChange,
  onSaved,
}: {
  readonly workspace: WorkspaceDto;
  readonly canChange: boolean;
  readonly onSaved: () => void;
}) {
  const current = ventureColourOf(workspace);
  const [value, setValue] = useState(current);
  const [state, setState] = useState<SaveState>({ status: 'idle' });
  const inputId = useId();
  const hexId = useId();

  if (!canChange) {
    return (
      <div className="venture-colour">
        <p className="venture-colour-line">
          <VentureSwatch venture={workspace} />
          Colour: <span className="venture-colour-hex">{current}</span>
        </p>
        <ColourNote workspace={workspace} />
      </div>
    );
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setState({ status: 'saving' });
    try {
      await updateWorkspace(workspace.id, { colour: value });
      setState({ status: 'saved' });
      onSaved();
    } catch (error) {
      setState({ status: 'error', message: toApiError(error).message });
    }
  }

  return (
    <form
      className="venture-colour"
      noValidate
      onSubmit={(event) => {
        void save(event);
      }}
    >
      <div className="venture-colour-line">
        <label htmlFor={inputId}>
          Colour <span className="visually-hidden">for {workspace.name}</span>
        </label>
        <input
          id={inputId}
          type="color"
          value={value}
          aria-describedby={hexId}
          onChange={(event) => {
            setValue(event.target.value.toLowerCase());
            setState({ status: 'idle' });
          }}
        />
        <span id={hexId} className="venture-colour-hex">
          {value}
        </span>
        <button type="submit" className="sm" disabled={state.status === 'saving'}>
          Save colour <span className="visually-hidden">for {workspace.name}</span>
        </button>
      </div>
      <ColourNote workspace={workspace} />
      {state.status === 'saved' && <p role="status">Colour saved.</p>}
      {state.status === 'error' && (
        <p className="form-error" role="alert">
          <span className="error-prefix">Error: </span>
          {state.message}
        </p>
      )}
    </form>
  );
}
