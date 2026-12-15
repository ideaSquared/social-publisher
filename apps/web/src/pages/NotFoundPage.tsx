import { Link } from 'react-router';
import { useDocumentTitle } from '../hooks.js';

export function NotFoundPage() {
  useDocumentTitle('Page not found');
  return (
    <>
      <h1>Page not found</h1>
      <p>There is no page at this address.</p>
      <p>
        <Link to="/">Go to This week</Link>
      </p>
    </>
  );
}
