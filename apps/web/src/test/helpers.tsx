import { render } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router';
import { App } from '../App.js';
import type { BrandDto, SocialAccountDto } from '@sp/contracts';
import { brandDto, sessionDto, workspaceDto } from './mockApi.js';

/** Shows the router's address, so a test can read it. */
function LocationProbe() {
  const location = useLocation();
  return <p data-testid="location">{`${location.pathname}${location.search}${location.hash}`}</p>;
}

/** Renders the whole app at an address. The address is readable with `currentAddress()`. */
export function renderApp(path: string) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <App />
      <LocationProbe />
    </MemoryRouter>,
  );
}

export function currentAddress(): string {
  const element = document.querySelector('[data-testid="location"]');
  return element?.textContent ?? '';
}

export const SESSION = { 'GET /auth/session': { status: 200, body: sessionDto() } };

export const ISQ = '3e1d2c3e-1111-4222-8333-444455556601';
export const ADS = '3e1d2c3e-1111-4222-8333-444455556602';

export const isq = workspaceDto({ id: ISQ, name: 'ideaSquared', slug: 'ideasquared' });
export const ads = workspaceDto({
  id: ADS,
  name: 'AdoptDontShop',
  slug: 'adoptdontshop',
  timezone: 'America/New_York',
});

/** The session, and two ventures to choose between. */
export const TWO_VENTURES = {
  ...SESSION,
  'GET /workspaces': { status: 200, body: { workspaces: [isq, ads] } },
};

/**
 * The answers the Accounts page needs for the venture `w1`: the venture, its brands and every
 * account. Spread after a page's own routes. `/accounts?account=<id>` then opens one account.
 */
export function accountsPageRoutes(
  accounts: readonly SocialAccountDto[],
  options: { readonly canManage?: boolean; readonly brands?: readonly BrandDto[] } = {},
) {
  const venture = workspaceDto({ canManage: options.canManage ?? true });
  return {
    'GET /workspaces': { status: 200, body: { workspaces: [venture] } },
    'GET /workspaces/w1/brands': {
      status: 200,
      body: { brands: options.brands ?? [brandDto({ id: 'b1' })] },
    },
    'GET /accounts': {
      status: 200,
      body: { accounts: accounts.map((account) => ({ ...account, workspaceName: venture.name })) },
    },
  };
}
