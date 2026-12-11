/* Accessible tabs, following the Amber design system: roving tabindex, arrow/Home/End keys, sliding selection thumb. */
function createTabs(root, options) {
  const list = root.querySelector('[role="tablist"]');
  // Read live, because the dashboard cards can reorder or hide their tabs.
  const allTabs = () => Array.from(list.querySelectorAll(':scope > [role="tab"]'));
  const visibleTabs = () => allTabs().filter(t => !t.hidden);

  const thumb = document.createElement('span');
  thumb.className = 'amber-seg-thumb';
  thumb.setAttribute('aria-hidden', 'true');
  list.insertBefore(thumb, list.firstChild);
  list.classList.add('has-thumb');

  const syncThumb = () => {
    const active = allTabs().find(t => t.classList.contains('is-active'));
    if (!active || !active.offsetWidth) { thumb.style.opacity = '0'; return; }
    thumb.style.opacity = '';
    thumb.style.width = active.offsetWidth + 'px';
    thumb.style.height = active.offsetHeight + 'px';
    thumb.style.transform = `translate(${active.offsetLeft}px, ${active.offsetTop}px)`;
  };

  const select = (tab, focus) => {
    for (const t of allTabs()) {
      const active = t === tab;
      t.classList.toggle('is-active', active);
      t.setAttribute('aria-selected', String(active));
      t.tabIndex = active ? 0 : -1;
      document.getElementById(t.getAttribute('aria-controls')).hidden = !active;
    }
    if (focus) tab.focus();
    syncThumb();
    if (options && options.onSelect) options.onSelect(tab);
  };

  allTabs().forEach(tab => tab.addEventListener('click', () => select(tab)));

  list.addEventListener('keydown', event => {
    const shown = visibleTabs();
    const current = shown.indexOf(document.activeElement);
    if (current < 0) return;
    let next;
    if (event.key === 'ArrowRight') next = (current + 1) % shown.length;
    else if (event.key === 'ArrowLeft') next = (current - 1 + shown.length) % shown.length;
    else if (event.key === 'Home') next = 0;
    else if (event.key === 'End') next = shown.length - 1;
    else return;
    event.preventDefault();
    select(shown[next], true);
  });

  // Enable the thumb transition only after the first placement so it doesn't slide in on load.
  requestAnimationFrame(() => requestAnimationFrame(() => list.classList.add('is-thumb-ready')));
  if ('ResizeObserver' in window) new ResizeObserver(syncThumb).observe(list);
  if (document.fonts && document.fonts.ready) document.fonts.ready.then(syncThumb);
  syncThumb();

  return {
    selectFirst() { select(allTabs()[0]); },
    // Keeps a visible tab selected after tabs were hidden or reordered; `first` starts over at the first visible tab.
    ensureVisible(first) {
      const shown = visibleTabs();
      const active = shown.find(t => t.classList.contains('is-active'));
      if (active && !(first && active !== shown[0])) syncThumb();
      else if (shown.length) select(shown[0]);
      return shown.length;
    },
    sync: syncThumb,
    // Reveals the tab that contains the given element, for example a field that failed validation.
    reveal(element) {
      const panel = element.closest('[role="tabpanel"]');
      const tab = allTabs().find(t => t.getAttribute('aria-controls') === (panel && panel.id));
      if (tab) select(tab);
    }
  };
}

