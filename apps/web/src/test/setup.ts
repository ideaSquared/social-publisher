import '@testing-library/jest-dom/vitest';
import { cleanup, configure } from '@testing-library/react';
import { afterEach, vi } from 'vitest';

// The default wait of one second for something to appear is too short when the whole
// repository's checks run at once and the machine is busy. Tests still finish as soon
// as what they wait for appears.
configure({ asyncUtilTimeout: 5000 });

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});
