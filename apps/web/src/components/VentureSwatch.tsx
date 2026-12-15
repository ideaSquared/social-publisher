import { ventureColourOf } from '@sp/contracts';
import type { WorkspaceDto } from '@sp/contracts';
import { ventureStyle } from './PostBox.js';

/** A small square of the venture's colour. Decoration: the venture's name is always beside it. */
export function VentureSwatch({
  venture,
}: {
  readonly venture: Pick<WorkspaceDto, 'id' | 'colour'>;
}) {
  return (
    <span
      className="venture-swatch"
      style={ventureStyle(ventureColourOf(venture))}
      aria-hidden="true"
    />
  );
}
