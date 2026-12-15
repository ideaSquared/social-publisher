import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router';
import { PLATFORM_RULES, SEARCH_MIN_LENGTH, formatPlatformAccount } from '@sp/contracts';
import type { SearchResultsDto } from '@sp/contracts';
import { searchEverything, toApiError } from '../api/client.js';
import { useVenture } from '../venture.js';
import { Icon } from './Icons.js';

/** How long typing must pause before the API is asked. */
export const SEARCH_DEBOUNCE_MS = 200;

const GROUPS = ['Pages', 'Posts', 'Campaigns', 'Accounts'] as const;
type Group = (typeof GROUPS)[number];

export interface SearchResult {
  /** A stable key within the list. */
  readonly key: string;
  readonly group: Group;
  readonly label: string;
  readonly detail: string;
  readonly to: string;
}

const FIXED_PAGES: ReadonlyArray<{ readonly label: string; readonly to: string }> = [
  { label: 'This week', to: '/' },
  { label: 'Calendar', to: '/calendar' },
  { label: 'Posts', to: '/posts' },
  { label: 'Needs approval', to: '/needs-approval' },
  { label: 'Ready to post', to: '/ready-to-post' },
  { label: 'Campaigns', to: '/campaigns' },
  { label: 'Accounts', to: '/accounts' },
  { label: 'Ventures', to: '/ventures' },
  { label: 'System', to: '/system' },
  { label: 'New post', to: '/posts/new' },
  { label: 'Add accounts from a list', to: '/accounts/add' },
  { label: 'Instagram and Facebook connection', to: '/accounts/meta' },
];

/** The pages that match the text, matched here in the browser. Empty text lists every page. */
export function matchPages(
  text: string,
  ventures: ReadonlyArray<{ readonly id: string; readonly name: string }>,
): SearchResult[] {
  const needle = text.trim().toLowerCase();
  const pages: SearchResult[] = [
    ...FIXED_PAGES.map((page) => ({
      key: `page:${page.to}`,
      group: 'Pages' as const,
      label: page.label,
      detail: 'Page',
      to: page.to,
    })),
    ...ventures.map((venture) => ({
      key: `venture:${venture.id}`,
      group: 'Pages' as const,
      label: venture.name,
      detail: 'Venture',
      to: `/ventures/${encodeURIComponent(venture.id)}`,
    })),
  ];
  return needle === '' ? pages : pages.filter((page) => page.label.toLowerCase().includes(needle));
}

/** The results from the API as one flat list of options. */
export function resultsFromApi(data: SearchResultsDto): SearchResult[] {
  return [
    ...data.posts.map((post) => ({
      key: `post:${post.postId}`,
      group: 'Posts' as const,
      label:
        post.title !== ''
          ? post.title
          : post.captionPreview !== ''
            ? post.captionPreview
            : 'Untitled post',
      detail: [
        post.workspaceName,
        post.brandName,
        post.postCode ?? '',
        post.platforms.map((platform) => PLATFORM_RULES[platform].label).join(', '),
      ]
        .filter((part) => part !== '')
        .join(' · '),
      to: `/posts/${encodeURIComponent(post.postId)}`,
    })),
    ...data.campaigns.map((campaign) => ({
      key: `campaign:${campaign.campaignId}`,
      group: 'Campaigns' as const,
      label: campaign.name,
      detail: `${campaign.workspaceName} · ${campaign.brandName}`,
      to: `/campaigns/${encodeURIComponent(campaign.campaignId)}`,
    })),
    ...data.accounts.map((account) => ({
      key: `account:${account.accountId}`,
      group: 'Accounts' as const,
      label: formatPlatformAccount(account.platform, account.handle),
      detail: [account.displayName, account.workspaceName, account.brandName]
        .filter((part) => part !== '')
        .join(' · '),
      to: `/ventures/${encodeURIComponent(account.workspaceId)}#account-${encodeURIComponent(account.accountId)}`,
    })),
  ];
}

type Remote =
  | { readonly text: string; readonly status: 'ready'; readonly results: SearchResult[] }
  | { readonly text: string; readonly status: 'error'; readonly message: string };

/**
 * The search and jump dialog. Pages are matched in the browser. Posts, campaigns and accounts
 * come from the API once the text is long enough, after a short pause in typing. The search
 * always covers every venture: its purpose is finding things, so the venture switcher does not
 * narrow it.
 */
export function SearchDialog({ onClose }: { readonly onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement | null>(null);
  const input = useRef<HTMLInputElement | null>(null);
  const navigate = useNavigate();
  const { ventures } = useVenture();
  const [text, setText] = useState('');
  const [remote, setRemote] = useState<Remote | undefined>(undefined);
  const [activeKey, setActiveKey] = useState<string | undefined>(undefined);
  const listId = useId();
  const trimmed = text.trim();
  const longEnough = trimmed.length >= SEARCH_MIN_LENGTH;

  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    input.current?.focus();
  }, []);

  useEffect(() => {
    if (!longEnough) return undefined;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      searchEverything(trimmed, controller.signal).then(
        (data) => {
          if (!controller.signal.aborted) {
            setRemote({ text: trimmed, status: 'ready', results: resultsFromApi(data) });
          }
        },
        (error: unknown) => {
          if (!controller.signal.aborted) {
            setRemote({ text: trimmed, status: 'error', message: toApiError(error).message });
          }
        },
      );
    }, SEARCH_DEBOUNCE_MS);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [trimmed, longEnough]);

  const pages = useMemo(() => matchPages(text, ventures), [text, ventures]);
  const current = longEnough && remote?.text === trimmed ? remote : undefined;
  const results = useMemo(
    () => [...pages, ...(current?.status === 'ready' ? current.results : [])],
    [pages, current],
  );
  const activeIndex = Math.max(
    0,
    results.findIndex((result) => result.key === activeKey),
  );
  const active = results[activeIndex];

  useEffect(() => {
    if (active === undefined) return;
    const element = document.getElementById(`${listId}-${active.key}`);
    if (typeof element?.scrollIntoView === 'function') element.scrollIntoView({ block: 'nearest' });
  }, [active, listId]);

  let status: string;
  if (!longEnough) {
    status = `Type at least ${SEARCH_MIN_LENGTH} characters to search posts, campaigns and accounts.`;
  } else if (current === undefined) {
    status = 'Searching.';
  } else if (current.status === 'error') {
    status = `Error: ${current.message}`;
  } else if (results.length === 0) {
    status = `No results for "${trimmed}".`;
  } else {
    status = results.length === 1 ? '1 result.' : `${results.length} results.`;
  }

  function open(result: SearchResult | undefined) {
    if (result === undefined) return;
    dialog.current?.close();
    void navigate(result.to);
  }

  function move(step: 1 | -1) {
    if (results.length === 0) return;
    const next = results[(activeIndex + step + results.length) % results.length];
    if (next !== undefined) setActiveKey(next.key);
  }

  return (
    <dialog
      ref={dialog}
      className="search-dialog"
      aria-label="Search"
      onClose={onClose}
      onClick={(event) => {
        if (event.target === dialog.current) dialog.current?.close();
      }}
      onKeyDown={(event) => {
        if (event.key === 'Escape') {
          event.preventDefault();
          dialog.current?.close();
        }
      }}
    >
      <div className="search-box">
        <Icon name="search" />
        <input
          ref={input}
          type="text"
          role="combobox"
          aria-label="Search posts, campaigns, accounts and pages"
          aria-autocomplete="list"
          aria-expanded={results.length > 0}
          aria-controls={listId}
          {...(active === undefined ? {} : { 'aria-activedescendant': `${listId}-${active.key}` })}
          autoComplete="off"
          value={text}
          onChange={(event) => {
            setText(event.target.value);
            setActiveKey(undefined);
          }}
          onKeyDown={(event) => {
            if (event.key === 'ArrowDown') {
              event.preventDefault();
              move(1);
            } else if (event.key === 'ArrowUp') {
              event.preventDefault();
              move(-1);
            } else if (event.key === 'Enter') {
              event.preventDefault();
              open(active);
            }
          }}
        />
        <button type="button" className="sm" onClick={() => dialog.current?.close()}>
          Close
        </button>
      </div>
      <p className="search-status" role="status">
        {status}
      </p>
      <div className="search-results" role="listbox" id={listId} aria-label="Results">
        {GROUPS.map((group) => {
          const inGroup = results.filter((result) => result.group === group);
          if (inGroup.length === 0) return null;
          return (
            <div key={group} role="group" aria-label={group}>
              <p className="search-group-title" aria-hidden="true">
                {group}
              </p>
              {inGroup.map((result) => (
                <div
                  key={result.key}
                  id={`${listId}-${result.key}`}
                  role="option"
                  aria-selected={result.key === active?.key}
                  className="search-option"
                  onMouseMove={() => setActiveKey(result.key)}
                  onClick={() => open(result)}
                >
                  <span className="search-option-label">{result.label}</span>
                  {result.detail !== '' && (
                    <span className="search-option-detail">{result.detail}</span>
                  )}
                </div>
              ))}
            </div>
          );
        })}
      </div>
    </dialog>
  );
}
