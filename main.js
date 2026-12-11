/* Theme setting and start-up. Loaded last so every other script is ready. */

// Light, dark, or whatever the device uses. Applied the moment it's picked, not on Save.
const systemDark = window.matchMedia('(prefers-color-scheme: dark)');
function savedTheme() {
  try { const t = localStorage.getItem(THEME_KEY); return t === 'light' || t === 'dark' ? t : 'system'; } catch (e) { return 'system'; }
}
function applyTheme(choice) {
  const theme = choice === 'system' ? (systemDark.matches ? 'dark' : 'light') : choice;
  document.documentElement.setAttribute('data-theme', theme);
  document.documentElement.style.colorScheme = theme;
}
$('setup-theme').value = savedTheme();
$('setup-theme').addEventListener('change', event => {
  const choice = event.target.value;
  try { if (choice === 'system') localStorage.removeItem(THEME_KEY); else localStorage.setItem(THEME_KEY, choice); } catch (e) { /* storage unavailable */ }
  applyTheme(choice);
});
systemDark.addEventListener('change', () => { if (savedTheme() === 'system') applyTheme('system'); });

flushLoadChanges();
if (state.settings.setupDone) openApp();
else openSetup(false);
performance.mark('app-ready');
