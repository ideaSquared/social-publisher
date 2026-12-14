import type { FacebookPagesState } from '@sp/contracts';
import { discoverFacebookPages } from './discovery.js';
import type { DiscoveredPage } from './discovery.js';
import { GraphError, classifyGraphError } from './graph.js';
import type { GraphClient } from './graph.js';

export type PagesReading =
  | { readonly state: 'available'; readonly pages: readonly DiscoveredPage[] }
  | {
      readonly state: Exclude<FacebookPagesState, 'available' | 'not_checked'>;
      /** Meta's own message. It contains no token. */
      readonly message: string;
    };

/**
 * Reads the Facebook Pages for a login without ever failing the caller. Instagram must keep
 * working when Pages cannot be listed, so every failure becomes a state:
 *
 * - a permission error (the login lacks the Page permissions) is `permission_missing`;
 * - anything else (an invalid token, a timeout, Meta being down) is `error`.
 */
export async function readFacebookPages(graph: GraphClient, token: string): Promise<PagesReading> {
  try {
    return { state: 'available', pages: await discoverFacebookPages(graph, token) };
  } catch (error) {
    if (!(error instanceof GraphError)) throw error;
    return {
      state: classifyGraphError(error) === 'permission' ? 'permission_missing' : 'error',
      message: error.message,
    };
  }
}
