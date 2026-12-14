import { useSearchParams } from 'react-router';
import { isMetaResult } from '@sp/contracts';
import type { MetaResult } from '@sp/contracts';

export const META_RESULT_MESSAGES: Readonly<
  Record<MetaResult, { readonly tone: 'status' | 'alert'; readonly text: string }>
> = {
  connected: {
    tone: 'status',
    text: 'The Meta login is complete. Assign each Instagram account and Facebook Page below to a workspace and brand.',
  },
  denied: {
    tone: 'alert',
    text: 'The Meta login was cancelled, or Meta did not give access. Nothing was changed.',
  },
  state_invalid: {
    tone: 'alert',
    text: 'The login link was not valid or had expired. Start the connection again.',
  },
  not_configured: {
    tone: 'alert',
    text: 'Meta app secret is not configured, so Meta cannot be connected. See the Meta app set-up guide.',
  },
  exchange_failed: {
    tone: 'alert',
    text: 'Meta did not complete the login. Try again. If it keeps failing, check the Meta app settings.',
  },
  no_accounts: {
    tone: 'alert',
    text: 'The login did not share any Instagram professional accounts or Facebook Pages. Connect again and select at least one.',
  },
};

/** The result of the last Meta login, read from the address. Shows a fixed message only. */
export function MetaResultNotice() {
  const [params, setParams] = useSearchParams();
  const result = params.get('meta');
  if (!isMetaResult(result)) return null;
  const message = META_RESULT_MESSAGES[result];
  return (
    <div className={message.tone === 'alert' ? 'form-error' : 'notice'} role={message.tone}>
      {message.tone === 'alert' && <span className="error-prefix">Error: </span>}
      {message.text}{' '}
      <button
        type="button"
        onClick={() => {
          const next = new URLSearchParams(params);
          next.delete('meta');
          setParams(next, { replace: true });
        }}
      >
        Dismiss
      </button>
    </div>
  );
}
