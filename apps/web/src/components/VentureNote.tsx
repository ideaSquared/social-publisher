import { useVenture } from '../venture.js';

/** Under a page heading: says the page shows one venture only, with a way back to all of them. */
export function VentureNote() {
  const { venture, setVentureId } = useVenture();
  if (venture === undefined) return null;
  return (
    <div className="venture-note">
      <p>Showing {venture.name} only.</p>
      <button type="button" className="sm" onClick={() => setVentureId('')}>
        Show all ventures
      </button>
    </div>
  );
}
