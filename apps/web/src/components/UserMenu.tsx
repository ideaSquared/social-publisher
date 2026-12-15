import { useEffect, useId, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { useSession } from '../session.js';
import { THEME_CHOICES, useThemeChoice } from '../theme.js';
import { Icon } from './Icons.js';

/**
 * The user menu in the top bar: who is signed in, the theme, a link to System and Sign out.
 * A disclosure: the button opens a panel. Escape and a click outside close it, and Escape
 * returns focus to the button.
 */
export function UserMenu() {
  const { state, signOut } = useSession();
  const navigate = useNavigate();
  const { choice, setChoice } = useThemeChoice();
  const [open, setOpen] = useState(false);
  const wrapper = useRef<HTMLDivElement | null>(null);
  const button = useRef<HTMLButtonElement | null>(null);
  const panelId = useId();
  const name = state.status === 'signed-in' ? state.session.user.name : '';

  useEffect(() => {
    if (!open) return undefined;
    function onPointerDown(event: MouseEvent) {
      if (event.target instanceof Node && wrapper.current?.contains(event.target) !== true) {
        setOpen(false);
      }
    }
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        setOpen(false);
        button.current?.focus();
      }
    }
    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  return (
    <div
      className="user-menu"
      ref={wrapper}
      onBlur={(event) => {
        // Moving focus out of the menu closes it.
        if (
          open &&
          event.relatedTarget instanceof Node &&
          wrapper.current?.contains(event.relatedTarget) !== true
        ) {
          setOpen(false);
        }
      }}
    >
      <button
        type="button"
        ref={button}
        className="user-menu-button"
        aria-expanded={open}
        aria-controls={panelId}
        onClick={() => setOpen((current) => !current)}
      >
        <Icon name="user" />
        <span className="user-name">{name}</span>
        <span className="caret">
          <Icon name="caret" />
        </span>
      </button>
      {open && (
        <div className="user-menu-panel" id={panelId} role="group" aria-label="User menu">
          <p className="menu-signed-in">Signed in as {name}</p>
          <fieldset>
            <legend>Theme</legend>
            {THEME_CHOICES.map((option) => (
              <label key={option.value} className="check">
                <input
                  type="radio"
                  name={`${panelId}-theme`}
                  value={option.value}
                  checked={choice === option.value}
                  onChange={() => setChoice(option.value)}
                />
                <span>{option.label}</span>
              </label>
            ))}
          </fieldset>
          <p className="menu-link">
            <Link to="/system" onClick={() => setOpen(false)}>
              System
            </Link>
          </p>
          <button
            type="button"
            onClick={() => {
              void signOut().then(() => navigate('/login', { replace: true }));
            }}
          >
            Sign out
          </button>
        </div>
      )}
    </div>
  );
}
