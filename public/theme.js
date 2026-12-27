// Runs before the page is drawn, so a chosen look never flashes in the wrong colors.
// Without a choice, or with a blocked browser storage, the page follows the device.
{
  const root = document.documentElement, dark = matchMedia('(prefers-color-scheme: dark)');
  const apply = (choice) => {
    if (choice === 'light' || choice === 'dark') root.dataset.theme = choice; else delete root.dataset.theme;
    const look = root.dataset.theme ?? (dark.matches ? 'dark' : 'light');
    document.querySelector('meta[name=theme-color]')?.setAttribute('content', look === 'dark' ? '#111514' : '#f3f5f4');
  };
  const read = () => { try { return localStorage.getItem('theme'); } catch { return null; } };
  apply(read());
  dark.addEventListener('change', () => apply(root.dataset.theme));
  addEventListener('storage', (e) => { if (e.key === 'theme' || e.key === null) apply(read()); });
  window.setTheme = (choice) => {
    try { if (choice) localStorage.setItem('theme', choice); else localStorage.removeItem('theme'); } catch { /* stays for this visit only */ }
    apply(choice);
  };
}
