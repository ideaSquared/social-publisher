import { useVenture } from '../venture.js';
import { VentureSwatch } from './VentureSwatch.js';

/**
 * The venture switcher in the top bar. Choosing a venture filters every section at once. The
 * chosen venture's colour is a swatch beside it (a native select cannot draw one per option).
 */
export function VentureSwitcher() {
  const { status, ventures, venture, setVentureId } = useVenture();
  return (
    <div className={venture === undefined ? 'venture-switcher' : 'venture-switcher has-swatch'}>
      {venture !== undefined && <VentureSwatch venture={venture} />}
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
