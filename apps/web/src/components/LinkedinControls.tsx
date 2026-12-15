import { Link } from 'react-router';
import { LINKEDIN_BY_HAND_MESSAGE, linkedinLoginState } from '@sp/contracts';
import type { SocialAccountDto } from '@sp/contracts';
import { formatUtcDate } from '../format.js';

/**
 * A LinkedIn account's link to a page. Linking, reconnecting and disconnecting happen on the
 * LinkedIn connection page, because one login covers every page.
 */
export function LinkedinControls({
  account,
  managesOrganisation,
}: {
  readonly account: SocialAccountDto;
  readonly managesOrganisation: boolean;
}) {
  const linkedin = account.linkedin;
  const ending = linkedin === null ? 'ok' : linkedinLoginState(linkedin.loginEndsAt, new Date());
  return (
    <div className="linkedin-connection">
      {linkedin === null && <p>LinkedIn: not linked to a page. {LINKEDIN_BY_HAND_MESSAGE}</p>}
      {linkedin !== null && linkedin.state === 'connected' && (
        <p>
          LinkedIn: linked to the {linkedin.kind === 'showcase' ? 'showcase page' : 'company page'}{' '}
          {linkedin.pageName ?? 'with no name given'}. The app posts text, images, several images
          (as one multi-image post) and videos to it.
        </p>
      )}
      {linkedin !== null && linkedin.state === 'needs_attention' && (
        <p className="form-error" role="alert">
          <span className="error-prefix">Error: </span>
          {linkedin.message ?? 'The LinkedIn login has to be made again.'}
        </p>
      )}
      {linkedin !== null && linkedin.loginEndsAt !== null && ending !== 'expired' && (
        <p>
          The LinkedIn login ends on {formatUtcDate(linkedin.loginEndsAt)}
          {ending === 'soon' ? '. Reconnect LinkedIn before then.' : '.'}
        </p>
      )}
      {managesOrganisation ? (
        <p>
          <Link to="/accounts/linkedin">Open the LinkedIn connection</Link> to connect LinkedIn or
          change which page this account is linked to.
        </p>
      ) : (
        <p>An organisation owner or admin links LinkedIn pages.</p>
      )}
    </div>
  );
}
