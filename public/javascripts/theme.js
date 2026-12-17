// Applies the saved site theme before the page is drawn (loaded without defer, so there is no flash
// of the wrong theme). A separate file instead of an inline script: the CSP allows only own scripts.
(function () {
  try {
    var mode = localStorage.getItem('mv-site-theme') || 'system';
    var dark = mode === 'dark' || (mode === 'system' && window.matchMedia('(prefers-color-scheme: dark)').matches);
    document.documentElement.dataset.theme = dark ? 'dark' : 'light';
    var accent = localStorage.getItem('mv-site-accent');
    if (accent && /^#[0-9a-f]{6}$/i.test(accent)) document.documentElement.style.setProperty('--site-accent', accent);
  } catch (e) { /* storage blocked: default light theme */ }
})();
