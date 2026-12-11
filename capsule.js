/* Capsule slider, following the Amber design system: pointer-capture drag, keyboard support, aria-valuetext. */
function createCapsuleSlider(el, options) {
  const o = Object.assign({ min: 0, max: 100, step: 1, value: 0, unit: '%', format: null, onChange: null, onEnd: null }, options);
  const fill = el.querySelector('.amber-capsule-fill');
  const readout = el.querySelector('.amber-capsule-readout');
  let dragging = false;

  const align = v => {
    const n = Math.max(o.min, Math.min(o.max, Number(v)));
    if (!Number.isFinite(n)) return o.min;
    const stepped = o.min + Math.round((n - o.min) / o.step) * o.step;
    return Math.max(o.min, Math.min(o.max, Number(stepped.toFixed(6))));
  };

  const api = {
    get value() { return o.value; },
    // A new range, for sliders in money whose sensible maximum follows your income.
    configure(next) { Object.assign(o, next); el.setAttribute('aria-valuemin', String(o.min)); el.setAttribute('aria-valuemax', String(o.max)); },
    setValue(v, emit) {
      const next = align(v);
      const changed = next !== o.value;
      o.value = next;
      const text = o.format ? o.format(next) : next + o.unit;
      fill.style.width = (o.max === o.min ? 0 : (next - o.min) / (o.max - o.min) * 100) + '%';
      readout.textContent = text;
      el.setAttribute('aria-valuenow', String(next));
      el.setAttribute('aria-valuetext', text);
      if (emit && changed && o.onChange) o.onChange(next, api);
    }
  };

  const fromPointer = event => {
    const rect = el.getBoundingClientRect();
    const ratio = rect.width ? (event.clientX - rect.left) / rect.width : 0;
    api.setValue(o.min + Math.max(0, Math.min(1, ratio)) * (o.max - o.min), true);
  };

  el.setAttribute('role', 'slider');
  el.setAttribute('aria-valuemin', String(o.min));
  el.setAttribute('aria-valuemax', String(o.max));
  el.tabIndex = 0;

  el.addEventListener('pointerdown', event => {
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    dragging = true;
    el.classList.add('is-dragging');
    el.focus();
    try { el.setPointerCapture(event.pointerId); } catch (e) { /* pointer already released */ }
    fromPointer(event);
    event.preventDefault();
  });
  el.addEventListener('pointermove', event => { if (dragging) fromPointer(event); });
  const end = event => {
    if (!dragging) return;
    dragging = false;
    el.classList.remove('is-dragging');
    try { el.releasePointerCapture(event.pointerId); } catch (e) { /* pointer already released */ }
    if (o.onEnd) o.onEnd(o.value, api);
  };
  el.addEventListener('pointerup', end);
  el.addEventListener('pointercancel', end);

  el.addEventListener('keydown', event => {
    let next = o.value;
    if (event.key === 'ArrowRight' || event.key === 'ArrowUp') next += o.step;
    else if (event.key === 'ArrowLeft' || event.key === 'ArrowDown') next -= o.step;
    else if (event.key === 'PageUp') next += o.step * 10;
    else if (event.key === 'PageDown') next -= o.step * 10;
    else if (event.key === 'Home') next = o.min;
    else if (event.key === 'End') next = o.max;
    else return;
    event.preventDefault();
    api.setValue(next, true);
    if (o.onEnd) o.onEnd(o.value, api);
  });

  api.setValue(o.value, false);
  return api;
}
