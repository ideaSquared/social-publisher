import { useCallback, useEffect, useRef, useState } from 'react';
import { Icon } from './Icons.js';
import { SearchDialog } from './SearchDialog.js';

function shortcutLabel(): string {
  const platform = typeof navigator === 'undefined' ? '' : navigator.platform;
  return /Mac|iPhone|iPad/.test(platform) ? '⌘K' : 'Ctrl K';
}

/**
 * The search control in the top bar: a button that looks like a search field and opens the
 * search dialog. Ctrl+K and Cmd+K open it from anywhere. Closing returns focus to the button.
 */
export function SearchLauncher() {
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        setOpen(true);
      }
    }
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, []);

  const close = useCallback(() => {
    setOpen(false);
    button.current?.focus();
  }, []);

  return (
    <>
      <button
        type="button"
        ref={button}
        className="search-button"
        aria-haspopup="dialog"
        aria-keyshortcuts="Control+K Meta+K"
        onClick={() => setOpen(true)}
      >
        <Icon name="search" />
        <span className="search-label-wide">Search posts, campaigns, accounts and pages</span>
        <span className="search-label-narrow">Search</span>
        <kbd aria-hidden="true">{shortcutLabel()}</kbd>
      </button>
      {open && <SearchDialog onClose={close} />}
    </>
  );
}
