import { useVenture } from '../venture.js';

/** The venture switcher in the top bar. Choosing a venture filters every section at once. */
export function VentureSwitcher() {
  const { status, ventures, venture, setVentureId } = useVenture();
  return (
    <div className="venture-switcher">
      <select
        aria-label="Venture"
        value={venture?.id ?? ''}
        disabled={status === 'loading'}
        onChange={(event) => setVentureId(event.target.value)}
      >
        <option value="">All ventures</option>
        {ventures.map((option) => (
          <option key={option.id} value={option.id}>
            {option.name}
          </option>
        ))}
      </select>
    </div>
  );
}
