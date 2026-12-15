import { Link } from 'react-router';
import { linkedinLoginState } from '@sp/contracts';
import type { SocialAccountDto } from '@sp/contracts';
import { formatUtcDate } from '../format.js';
import { HowThisWorks } from './HowThisWorks.js';

/**
 * A LinkedIn account's link to a page. Linking, reconnecting and disconnecting happen on the
 * LinkedIn connection page, because one login covers every page. What is wrong, and the step to
 * fix it, are said under Status in the account's panel.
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
      {linkedin !== null && (
        <p>
          LinkedIn: linked to the {linkedin.kind === 'showcase' ? 'showcase page' : 'company page'}{' '}
          {linkedin.pageName ?? 'with no name given'}.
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
          <Link to="/accounts/linkedin">Open the LinkedIn connection</Link>
        </p>
      ) : (
        <p>An organisation owner or admin links LinkedIn pages.</p>
      )}
      <HowThisWorks>
        <p>
          One LinkedIn login covers every page. Pages are linked to accounts on the LinkedIn
          connection page. The app posts text, images, several images (as one multi-image post) and
          videos.
        </p>
      </HowThisWorks>
    </div>
  );
}
