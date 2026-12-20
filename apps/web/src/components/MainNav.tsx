import { useRef } from 'react';
import type { ReactNode } from 'react';
import { Link, NavLink } from 'react-router';
import { useReadyCount } from '../attention.js';
import { Icon } from './Icons.js';
import type { IconName } from './Icons.js';

type CountKey = 'approval' | 'ready' | 'reconnect' | 'drafts' | 'trends';

interface Section {
  readonly to: string;
  readonly label: string;
  readonly icon: IconName;
  readonly end?: boolean;
  readonly count?: CountKey;
}

/** The ten sections, in the order they are listed everywhere: the daily work first. */
export const SECTIONS: readonly Section[] = [
  { to: '/', label: 'Inbox', icon: 'home', end: true },
  { to: '/needs-approval', label: 'Needs approval', icon: 'approval', count: 'approval' },
  { to: '/ready-to-post', label: 'Ready to post', icon: 'ready', count: 'ready' },
  { to: '/trends', label: 'Trends', icon: 'trends', count: 'trends' },
  { to: '/calendar', label: 'Calendar', icon: 'calendar' },
  { to: '/campaigns', label: 'Campaigns', icon: 'campaigns' },
  { to: '/drafts', label: 'Drafts', icon: 'drafts', count: 'drafts' },
  { to: '/posts', label: 'Posts', icon: 'posts' },
  { to: '/accounts', label: 'Accounts', icon: 'accounts', count: 'reconnect' },
  { to: '/ventures', label: 'Ventures', icon: 'ventures' },
];

const COUNT_WORDS: Readonly<Record<CountKey, string>> = {
  approval: 'waiting',
  ready: 'waiting',
  reconnect: 'need reconnection',
  drafts: 'waiting or failed',
  trends: 'to post',
};

function useCounts(): Readonly<Record<CountKey, number>> {
  const { count, approvalCount, deletionCount, reconnectCount, draftCount, trendCount } =
    useReadyCount();
  return {
    approval: approvalCount + deletionCount,
    ready: count,
    reconnect: reconnectCount,
    drafts: draftCount,
    trends: trendCount,
  };
}

function CountBadge({ count, word }: { readonly count: number; readonly word: string }) {
  return (
    <span className="nav-count">
      {count} <span className="visually-hidden">{word}</span>
    </span>
  );
}

/** The sections as a list of links with icons and counts. Used in the sidebar and the sheet. */
export function MainNav({
  onNavigate,
  landmark = true,
}: {
  readonly onNavigate?: () => void;
  /** False inside the sheet, which is already a labelled dialog, so there is one "Main" landmark. */
  readonly landmark?: boolean;
}) {
  const counts = useCounts();
  const Wrapper = landmark ? 'nav' : 'div';
  return (
    <Wrapper className="main-nav" {...(landmark ? { 'aria-label': 'Main' } : {})}>
      <ul>
        {SECTIONS.map((section) => {
          const count = section.count === undefined ? 0 : counts[section.count];
          return (
            <li key={section.to}>
              <NavLink
                to={section.to}
                {...(section.end === true ? { end: true } : {})}
                {...(onNavigate === undefined ? {} : { onClick: onNavigate })}
              >
                <Icon name={section.icon} />
                {section.label}
                {section.count !== undefined && count > 0 && (
                  <>
                    {' '}
                    <CountBadge count={count} word={COUNT_WORDS[section.count]} />
                  </>
                )}
              </NavLink>
            </li>
          );
        })}
      </ul>
    </Wrapper>
  );
}

/** The sections the tab bar shows directly. The rest are under "More". */
const TAB_SECTIONS = SECTIONS.filter((section) =>
  ['/', '/ready-to-post', '/trends', '/calendar'].includes(section.to),
);

/**
 * The bottom bar on narrow screens: four sections and "More". "More" opens a sheet that lists
 * every section and System, so nothing is out of reach.
 */
export function TabBar() {
  const counts = useCounts();
  const sheet = useRef<HTMLDialogElement | null>(null);
  const opener = useRef<HTMLButtonElement | null>(null);
  const moreCount = counts.approval + counts.reconnect + counts.drafts;

  function open() {
    sheet.current?.showModal();
  }
  function close() {
    sheet.current?.close();
  }

  const moreLabel: ReactNode = (
    <>
      <Icon name="more" />
      More
      {moreCount > 0 && (
        <>
          {' '}
          <CountBadge count={moreCount} word="need attention" />
        </>
      )}
    </>
  );

  return (
    <>
      <nav className="tabbar" aria-label="Main">
        <ul>
          {TAB_SECTIONS.map((section) => {
            const count = section.count === undefined ? 0 : counts[section.count];
            return (
              <li key={section.to}>
                <NavLink to={section.to} {...(section.end === true ? { end: true } : {})}>
                  <Icon name={section.icon} />
                  {section.label}
                  {section.count !== undefined && count > 0 && (
                    <>
                      {' '}
                      <CountBadge count={count} word={COUNT_WORDS[section.count]} />
                    </>
                  )}
                </NavLink>
              </li>
            );
          })}
          <li>
            <button type="button" ref={opener} aria-haspopup="dialog" onClick={open}>
              {moreLabel}
            </button>
          </li>
        </ul>
      </nav>
      <dialog
        ref={sheet}
        className="sheet"
        aria-labelledby="more-sheet-title"
        onClose={() => opener.current?.focus()}
        onClick={(event) => {
          if (event.target === sheet.current) close();
        }}
        onKeyDown={(event) => {
          if (event.key === 'Escape') {
            event.preventDefault();
            close();
          }
        }}
      >
        <div className="sheet-head">
          <h2 id="more-sheet-title">All sections</h2>
          <button type="button" className="sm" onClick={close}>
            Close
          </button>
        </div>
        <MainNav landmark={false} onNavigate={close} />
        <p className="sheet-system">
          <Link to="/system" onClick={close}>
            System
          </Link>
        </p>
      </dialog>
    </>
  );
}
