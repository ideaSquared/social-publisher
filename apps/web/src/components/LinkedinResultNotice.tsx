import { useSearchParams } from 'react-router';
import { LINKEDIN_NOT_CONFIGURED_MESSAGE, isLinkedinResult } from '@sp/contracts';
import type { LinkedinResult } from '@sp/contracts';

export const LINKEDIN_RESULT_MESSAGES: Readonly<
  Record<LinkedinResult, { readonly tone: 'status' | 'alert'; readonly text: string }>
> = {
  connected: {
    tone: 'status',
    text: 'LinkedIn is connected. Check that each page below is linked to the right LinkedIn account, then test the accounts.',
  },
  denied: {
    tone: 'alert',
    text: 'The LinkedIn login was cancelled, or LinkedIn did not give access. Nothing was changed.',
  },
  state_invalid: {
    tone: 'alert',
    text: 'The login link was not valid or had expired. Start the connection again.',
  },
  not_configured: { tone: 'alert', text: LINKEDIN_NOT_CONFIGURED_MESSAGE },
  exchange_failed: {
    tone: 'alert',
    text: 'LinkedIn did not complete the login. Try again. If it keeps failing, check the LinkedIn app: the redirect URL on its Auth tab, and that the Community Management API is approved.',
  },
  scope_missing: {
    tone: 'alert',
    text: 'LinkedIn did not give this app permission to post as your pages (w_organization_social, r_organization_social and rw_organization_admin). Check that the Community Management API is approved for the app, then connect again.',
  },
  no_pages: {
    tone: 'alert',
    text: 'The LinkedIn member who logged in is not a super admin or content admin of any page, so nothing was connected. Log in as an admin of the company page and the showcase pages.',
  },
};

/** The result of the last LinkedIn login, read from the address. Shows a fixed message only. */
export function LinkedinResultNotice() {
  const [params, setParams] = useSearchParams();
  const result = params.get('linkedin');
  if (!isLinkedinResult(result)) return null;
  const message = LINKEDIN_RESULT_MESSAGES[result];
  return (
    <div className={message.tone === 'alert' ? 'form-error' : 'notice'} role={message.tone}>
      {message.tone === 'alert' && <span className="error-prefix">Error: </span>}
      {message.text}{' '}
      <button
        type="button"
        onClick={() => {
          const next = new URLSearchParams(params);
          next.delete('linkedin');
          setParams(next, { replace: true });
        }}
      >
        Dismiss
      </button>
    </div>
  );
}
