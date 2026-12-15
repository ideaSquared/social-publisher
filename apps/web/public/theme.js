// Applies the stored theme choice before the first paint, so the page never flashes the wrong
// theme. It is an external file because the Content Security Policy allows no inline scripts.
// With no stored choice the page follows the device setting through prefers-color-scheme.
(function () {
  try {
    var choice = globalThis.localStorage.getItem('sp-theme');
    if (choice === 'light' || choice === 'dark') {
      globalThis.document.documentElement.setAttribute('data-theme', choice);
    }
  } catch {
    // Storage is blocked: follow the device setting.
  }
})();
