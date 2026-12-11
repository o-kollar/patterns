/* PWA install and update banners. Paths are relative so the app works from a GitHub Pages sub-path. */
(function () {
  const DISMISS_KEY = 'budget_install_dismissed';
  const DISMISS_MS = 7 * 24 * 60 * 60 * 1000;
  const AUTO_HIDE_MS = 15000;
  const UPDATE_CHECK_MS = 60 * 60 * 1000;

  let deferredPrompt = null;
  let installBanner = null;
  let updateBanner = null;

  const ICONS = {
    download: '<path d="M4 16v1a3 3 0 0 0 3 3h10a3 3 0 0 0 3-3v-1M8 12l4 4 4-4M12 4v12"/>',
    refresh: '<path d="M4 4v5h5M20 20v-5h-5M5.6 15A8 8 0 0 0 20 12M18.4 9A8 8 0 0 0 4 12"/>',
    close: '<path d="M18 6 6 18M6 6l12 12"/>'
  };

  function icon(name) {
    const span = document.createElement('span');
    span.className = 'li';
    span.innerHTML = `<svg viewBox="0 0 24 24" aria-hidden="true">${ICONS[name]}</svg>`;
    return span;
  }

  function button(className, label) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = className;
    if (label) btn.textContent = label;
    return btn;
  }

  function buildBanner({ iconName, title, text, actionLabel, onAction, onDismiss }) {
    const banner = document.createElement('div');
    banner.className = 'pwa-banner';
    banner.setAttribute('role', 'status');

    const badge = document.createElement('div');
    badge.className = 'pwa-banner-icon';
    badge.append(icon(iconName));

    const copy = document.createElement('div');
    copy.className = 'pwa-banner-copy';
    const strong = document.createElement('strong');
    strong.textContent = title;
    const small = document.createElement('span');
    small.textContent = text;
    copy.append(strong, small);

    const action = button('btn btn-primary btn-sm', actionLabel);
    action.addEventListener('click', onAction);
    banner.append(badge, copy, action);

    if (onDismiss) {
      const dismiss = button('btn btn-ghost icon-btn');
      dismiss.setAttribute('aria-label', 'Dismiss');
      dismiss.append(icon('close'));
      dismiss.addEventListener('click', onDismiss);
      banner.append(dismiss);
    }

    document.body.append(banner);
    return banner;
  }

  function removeBanner(banner) {
    if (!banner) return;
    banner.classList.add('is-leaving');
    setTimeout(() => banner.remove(), 250);
  }

  /* ---------- Install ---------- */

  function recentlyDismissed() {
    try { return Date.now() - Number(localStorage.getItem(DISMISS_KEY)) < DISMISS_MS; } catch (e) { return false; }
  }

  function hideInstallBanner(remember) {
    if (remember) {
      try { localStorage.setItem(DISMISS_KEY, String(Date.now())); } catch (e) { /* storage unavailable */ }
    }
    removeBanner(installBanner);
    installBanner = null;
  }

  function showInstallBanner() {
    if (installBanner || recentlyDismissed()) return;
    installBanner = buildBanner({
      iconName: 'download',
      title: 'Install Patterns',
      text: 'Add the app to your home screen',
      actionLabel: 'Install',
      onAction: async () => {
        if (!deferredPrompt) return;
        deferredPrompt.prompt();
        await deferredPrompt.userChoice;
        deferredPrompt = null;
        hideInstallBanner(false);
      },
      onDismiss: () => hideInstallBanner(true)
    });
    setTimeout(() => hideInstallBanner(false), AUTO_HIDE_MS);
  }

  window.addEventListener('beforeinstallprompt', event => {
    event.preventDefault();
    deferredPrompt = event;
    showInstallBanner();
  });

  window.addEventListener('appinstalled', () => {
    deferredPrompt = null;
    hideInstallBanner(false);
  });

  /* ---------- Update ---------- */

  function showUpdateBanner(registration) {
    if (updateBanner) return;
    updateBanner = buildBanner({
      iconName: 'refresh',
      title: 'Update available',
      text: 'A new version of Patterns is ready. Your data stays as it is.',
      actionLabel: 'Refresh',
      onAction: () => {
        if (registration.waiting) registration.waiting.postMessage({ type: 'SKIP_WAITING' });
        else location.reload();
      }
    });
  }

  if ('serviceWorker' in navigator) {
    // On the very first visit there is no controller yet; only reload when an existing one is replaced.
    const hadController = !!navigator.serviceWorker.controller;
    let reloading = false;
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (!hadController || reloading) return;
      reloading = true;
      location.reload();
    });

    window.addEventListener('load', () => {
      navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' }).then(registration => {
        if (registration.waiting && navigator.serviceWorker.controller) showUpdateBanner(registration);
        registration.addEventListener('updatefound', () => {
          const worker = registration.installing;
          if (!worker) return;
          worker.addEventListener('statechange', () => {
            if (worker.state === 'installed' && navigator.serviceWorker.controller) showUpdateBanner(registration);
          });
        });
        // An installed app can stay open for days, so look for a new version when it comes back to the front, and hourly.
        const check = () => { if (navigator.onLine !== false) registration.update().catch(() => {}); };
        document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') check(); });
        setInterval(check, UPDATE_CHECK_MS);
      }).catch(err => console.error('SW registration failed:', err));
    });
  }
}());
