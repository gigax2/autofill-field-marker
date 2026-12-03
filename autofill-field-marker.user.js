// ==UserScript==
// @name         Autofill Field Marker
// @namespace    local.autofill-field-marker
// @version      1.1.1
// @description  Tell password managers (Bitwarden etc.) which input is the username, password or 2FA field on sites where autofill finds nothing. Marks are saved per site and re-applied on every visit.
// @homepageURL  https://github.com/gigax2/autofill-field-marker
// @supportURL   https://github.com/gigax2/autofill-field-marker/issues
// @updateURL    https://raw.githubusercontent.com/gigax2/autofill-field-marker/main/autofill-field-marker.user.js
// @downloadURL  https://raw.githubusercontent.com/gigax2/autofill-field-marker/main/autofill-field-marker.user.js
// @license      MIT
// @match        *://*/*
// @run-at       document-idle
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_registerMenuCommand
// @grant        GM_addValueChangeListener
// ==/UserScript==

/*
 * Usage
 *   Click into the field, then press
 *     Alt+Shift+U   mark it as the username field
 *     Alt+Shift+P   mark it as the password field
 *     Alt+Shift+O   mark it as the 2FA / one-time-code field
 *     Alt+Shift+X   remove the mark from the focused field
 *   A mark shortcut pressed while no field is focused starts a picker: click the field, Esc cancels.
 *   The pickers and "Manage marked fields" are also in the Tampermonkey menu.
 *   Works in iframes and open shadow DOM. Closed shadow DOM cannot be reached by any script.
 *
 * What a mark changes on the field, now and on every later visit
 *   username  autocomplete="username"; type becomes text if it was search/number/url. If the form has no
 *             password field (an "email first, password next" step), an invisible unnamed one is added,
 *             because Firefox for Android only offers such forms to autofill apps like Bitwarden.
 *   password  type="password"; autocomplete="current-password" (Bitwarden skips "new-password")
 *   2FA       autocomplete="one-time-code"
 *   all       removes readonly; adds an aria-label when the field has no label; makes small
 *             elements drawn over the field (fake placeholders) click-through, because Bitwarden
 *             skips a field when another element covers its centre.
 */

(function () {
  'use strict';

  const SHORTCUTS = { KeyU: 'username', KeyP: 'password', KeyO: 'totp' }; // pressed with Alt+Shift
  const UNMARK_KEY = 'KeyX';
  const ROLES = {
    username: { label: 'Username', autocomplete: 'username', aria: 'Username', color: '#2563eb' },
    password: { label: 'Password', autocomplete: 'current-password', aria: 'Password', color: '#dc2626' },
    totp: { label: '2FA code', autocomplete: 'one-time-code', aria: 'One-time code', color: '#7c3aed' },
  };
  const STORE_KEY = 'rules';
  const MSG = '__autofillFieldMarker';
  const TEXT_TYPES = ['text', 'email', 'tel', 'password', 'search', 'number', 'url'];
  const TOUCHED_ATTRS = ['type', 'autocomplete', 'aria-label', 'readonly', 'data-bwignore', 'data-fieldmark'];
  const FONT = '13px/1.45 system-ui, -apple-system, "Segoe UI", Roboto, sans-serif';

  const IS_TOP = (() => { try { return window.self === window.top; } catch (_) { return false; } })();
  const HOST = location.host;

  // ---------------------------------------------------------------- storage

  function allRules() {
    const v = GM_getValue(STORE_KEY, {});
    return v && typeof v === 'object' ? v : {};
  }
  const hostRules = () => allRules()[HOST] || [];
  function saveRules(host, list) {
    const all = allRules();
    if (list.length) all[host] = list; else delete all[host];
    GM_setValue(STORE_KEY, all);
  }

  // ---------------------------------------------------------------- finding fields again

  const isField = (el) => !!el && el.tagName === 'INPUT' && TEXT_TYPES.includes(el.type) && !el.disabled;
  const esc = (s) => CSS.escape(s);
  // ids like "mat-input-3", ":r5:", "input_8f3a9c01d2" change between visits
  const looksGenerated = (v) => /\d{3,}|[0-9a-f]{10,}|:|(^|[-_])\d+$/i.test(v) || v.length > 64;

  function isUnique(root, sel, el) {
    try { const m = root.querySelectorAll(sel); return m.length === 1 && m[0] === el; } catch (_) { return false; }
  }
  function stableId(el, root) {
    const id = el.getAttribute('id');
    return id && !looksGenerated(id) && isUnique(root, '#' + esc(id), el) ? '#' + esc(id) : null;
  }
  function stableAnchor(el, root) {
    for (let a = el.parentElement; a; a = a.parentElement) {
      const s = stableId(a, root);
      if (s) return s;
    }
    return null;
  }
  function structuralPath(el, root) {
    const parts = [];
    for (let cur = el; cur; cur = cur.parentElement) {
      const s = cur !== el && stableId(cur, root);
      if (s) { parts.unshift(s); break; }
      let n = 1;
      for (let sib = cur.previousElementSibling; sib; sib = sib.previousElementSibling) if (sib.tagName === cur.tagName) n++;
      parts.unshift(`${cur.tagName.toLowerCase()}:nth-of-type(${n})`);
    }
    return parts.join(' > ');
  }
  // Several independent selectors; on later visits they vote, so one broken selector does not hit the wrong field.
  function selectorCandidates(el, root) {
    const tag = el.tagName.toLowerCase();
    const out = [];
    const add = (sel) => {
      if (!sel || out.includes(sel) || !isUnique(root, sel, el)) return false;
      out.push(sel);
      return true;
    };
    add(stableId(el, root));
    const anchor = stableAnchor(el, root);
    for (const a of ['name', 'formcontrolname', 'data-testid', 'data-test', 'data-qa', 'data-cy', 'placeholder']) {
      if (out.length >= 3) break;
      const v = el.getAttribute(a);
      if (!v || v.length > 100) continue;
      const sel = `${tag}[${a}="${esc(v)}"]`;
      if (!add(sel) && anchor) add(`${anchor} ${sel}`);
    }
    const id = el.getAttribute('id');
    if (out.length < 3 && id && looksGenerated(id)) add('#' + esc(id));
    add(structuralPath(el, root));
    return out;
  }
  // One candidate list per DOM level: document, then each open shadow root down to the field.
  function buildChain(el) {
    const chain = [];
    for (let cur = el; ;) {
      const root = cur.getRootNode();
      chain.unshift(selectorCandidates(cur, root));
      if (!root.host) break;
      cur = root.host;
    }
    return chain;
  }
  function pickBest(root, cands, fp) {
    const votes = new Map();
    for (const sel of cands) {
      let m = null;
      try { m = root.querySelector(sel); } catch (_) { /* invalid selector */ }
      if (m) votes.set(m, (votes.get(m) || 0) + 1);
    }
    let best = null;
    let bestScore = -1;
    for (const [m, v] of votes) {
      let hits = 0;
      let total = 0;
      if (fp) for (const k of ['id', 'name', 'placeholder']) if (fp[k]) { total++; if (m.getAttribute(k) === fp[k]) hits++; }
      if (total && !hits && v < 2) continue; // a lone selector hit with nothing else in common: likely a different field
      const score = v * 2 + hits;
      if (score > bestScore) { best = m; bestScore = score; }
    }
    return best;
  }
  function resolve(rule) {
    let root = document;
    let el = null;
    for (let i = 0; i < rule.chain.length; i++) {
      if (i) {
        root = el.shadowRoot;
        if (!root) return null;
        observeRoot(root);
      }
      el = pickBest(root, rule.chain[i], i === rule.chain.length - 1 ? rule.fp : null);
      if (!el) return null;
    }
    return isField(el) ? el : null;
  }
  function describe(el) {
    const bits = [el.tagName.toLowerCase()];
    for (const [a, fmt] of [['id', (v) => '#' + v], ['name', (v) => `name="${v}"`], ['placeholder', (v) => `placeholder="${v}"`]]) {
      const v = el.getAttribute(a);
      if (v) bits.push(fmt(v));
    }
    if (el.getRootNode() !== document) bits.push('(shadow DOM)');
    return bits.join(' ').slice(0, 140);
  }

  // ---------------------------------------------------------------- changing fields

  const state = new WeakMap(); // field -> { role, saved attrs, overlays made click-through }
  const patched = new Set();

  function patch(el, role) {
    patched.add(el);
    const cur = state.get(el);
    if (cur && cur.role === role) { ensureCompanion(el, cur); uncover(el, cur); return; }
    if (cur) restore(el);
    patched.add(el);
    const s = { role, saved: {}, overlays: [] };
    for (const a of TOUCHED_ATTRS) s.saved[a] = el.getAttribute(a);
    state.set(el, s);
    const R = ROLES[role];
    el.setAttribute('data-fieldmark', role); // Bitwarden also reads data-* values when guessing field roles
    el.removeAttribute('data-bwignore');
    el.removeAttribute('readonly');
    el.setAttribute('autocomplete', R.autocomplete);
    if (role === 'password') {
      if (el.type !== 'password') el.type = 'password';
    } else if (!['text', 'email', 'tel'].includes(el.type) && !(role === 'totp' && el.type === 'number')) {
      el.type = 'text';
    }
    const labelled = el.getAttribute('aria-label') || el.getAttribute('aria-labelledby') || (el.labels && el.labels.length);
    if (!labelled) el.setAttribute('aria-label', R.aria);
    ensureCompanion(el, s);
    uncover(el, s);
  }

  // Firefox for Android hands a form to Android's autofill service (e.g. the Bitwarden app) only when the form
  // has a password field. For a username-only step, add an invisible password field without a name, so it is
  // never submitted. Desktop Bitwarden ignores it because it is invisible.
  function ensureCompanion(el, s) {
    if (s.role !== 'username' || (s.companion && s.companion.isConnected)) return;
    const scope = el.form || el.getRootNode();
    const hasPassword = [...scope.querySelectorAll('input[type="password"]')].some((p) => !p.hasAttribute('data-fieldmark-companion'));
    if (hasPassword) return;
    const pw = document.createElement('input');
    pw.type = 'password';
    pw.autocomplete = 'current-password';
    pw.tabIndex = -1;
    pw.setAttribute('aria-hidden', 'true');
    pw.setAttribute('data-fieldmark-companion', '');
    pw.style.cssText = 'position:absolute;width:1px;height:1px;opacity:0;border:0;padding:0;margin:0;pointer-events:none;';
    if (el.form) el.form.appendChild(pw); else el.after(pw);
    s.companion = pw;
  }

  // Bitwarden treats a field as hidden when elementFromPoint(centre) is something other than the field or its label.
  function uncover(el, s) {
    const r = el.getBoundingClientRect();
    if (r.width < 2 || r.height < 2) return;
    const x = r.left + r.width / 2;
    const y = r.top + r.height / 2;
    if (x < 0 || y < 0 || x >= innerWidth || y >= innerHeight) return; // off screen: cannot test now, retried on scroll
    const root = el.getRootNode();
    const labels = new Set(el.labels || []);
    for (let i = 0; i < 4; i++) {
      const hit = root.elementFromPoint(x, y);
      if (!hit || hit === el || hit.contains(el) || el.contains(hit)) return;
      if (hit.closest && labels.has(hit.closest('label'))) return;
      const h = hit.getBoundingClientRect();
      if (h.width * h.height > r.width * r.height * 4) return; // a large overlay (dialog, backdrop): leave it alone
      s.overlays.push([hit, hit.style.getPropertyValue('pointer-events'), hit.style.getPropertyPriority('pointer-events')]);
      hit.style.setProperty('pointer-events', 'none', 'important');
    }
  }

  function restore(el) {
    const s = state.get(el);
    if (!s) return;
    for (const [a, v] of Object.entries(s.saved)) {
      if (v === null) el.removeAttribute(a); else el.setAttribute(a, v);
    }
    for (const [o, v, p] of s.overlays) setStyle(o, 'pointer-events', v, p);
    if (s.companion) s.companion.remove();
    state.delete(el);
    patched.delete(el);
  }
  function setStyle(el, prop, value, prio) {
    if (value) el.style.setProperty(prop, value, prio); else el.style.removeProperty(prop);
  }

  function applyAll() {
    for (const el of patched) if (!el.isConnected) patched.delete(el);
    for (const r of hostRules()) {
      const el = resolve(r);
      if (el) patch(el, r.role);
    }
  }
  // Like applyAll, and also reverts fields whose mark was removed (from the panel or another tab).
  function sync() {
    const want = new Map();
    for (const r of hostRules()) {
      const el = resolve(r);
      if (el) want.set(el, r.role);
    }
    for (const el of [...patched]) if (!want.has(el)) restore(el);
    for (const [el, role] of want) patch(el, role);
    if (want.size) ensureWatching();
  }

  // ---------------------------------------------------------------- watching the page

  const mo = new MutationObserver(() => schedule());
  const observed = new WeakSet();
  function observeRoot(root) {
    if (observed.has(root)) return;
    observed.add(root);
    mo.observe(root, { childList: true, subtree: true });
  }
  let soon = null;
  let late = null;
  function schedule() {
    if (!soon) soon = setTimeout(() => { soon = null; applyAll(); }, 200);
    clearTimeout(late);
    late = setTimeout(applyAll, 1500); // catches shadow DOM content rendered after its host appears
  }
  let watching = false;
  function ensureWatching() {
    if (watching) return;
    watching = true;
    observeRoot(document);
    document.addEventListener('focusin', schedule, true);
    window.addEventListener('scroll', schedule, { capture: true, passive: true });
    window.addEventListener('resize', schedule, { passive: true });
  }

  // ---------------------------------------------------------------- marking

  function mark(el, role) {
    const chain = buildChain(el);
    const rule = {
      id: Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
      role,
      chain,
      fp: { id: el.getAttribute('id') || '', name: el.getAttribute('name') || '', placeholder: el.getAttribute('placeholder') || '' },
      desc: describe(el),
    };
    if (chain.some((c) => !c.length) || resolve(rule) !== el) {
      toast('Could not build a reliable selector for this field. Nothing saved.', true);
      return;
    }
    saveRules(HOST, hostRules().filter((r) => resolve(r) !== el).concat(rule));
    patch(el, role);
    ensureWatching();
    flash(el, ROLES[role].color);
    toast(`Saved: ${ROLES[role].label} field on ${HOST}. Try autofill again.`);
  }

  function unmark(el) {
    const before = hostRules();
    const after = before.filter((r) => resolve(r) !== el);
    if (after.length === before.length) {
      toast('This field has no saved mark.', true);
      return;
    }
    saveRules(HOST, after);
    restore(el);
    toast('Mark removed.');
  }

  window.addEventListener('keydown', (e) => {
    if (!e.isTrusted || !e.altKey || !e.shiftKey || e.ctrlKey || e.metaKey) return;
    const role = SHORTCUTS[e.code];
    if (!role && e.code !== UNMARK_KEY) return;
    e.preventDefault();
    e.stopPropagation();
    const target = e.composedPath()[0];
    const el = isField(target) ? target : null;
    if (!role) {
      if (el) unmark(el); else toast('Click into a marked field first, then press Alt+Shift+X.', true);
    } else if (el) {
      mark(el, role);
    } else {
      startPickingEverywhere(role);
    }
  }, true);

  // ---------------------------------------------------------------- picker (spans iframes via postMessage)

  let picking = null;
  const PICK_EVENTS = ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click', 'dblclick', 'contextmenu'];

  function fieldAt(x, y, root = document, depth = 0) {
    if (depth > 8) return null;
    for (const n of root.elementsFromPoint(x, y)) {
      if (isField(n)) return n;
      if (n.shadowRoot && n.shadowRoot !== root) {
        const f = fieldAt(x, y, n.shadowRoot, depth + 1);
        if (f) return f;
      }
    }
    return null;
  }
  function fieldFromEvent(e) {
    const t = e.composedPath()[0];
    if (isField(t)) return t;
    if (t && t.tagName === 'LABEL' && isField(t.control)) return t.control;
    return fieldAt(e.clientX, e.clientY); // sees through fake placeholders drawn over the input
  }
  function onPickEvent(e) {
    if (!picking || !e.isTrusted) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    if (e.type !== 'click') return;
    const el = fieldFromEvent(e);
    if (!el) { toast('No text field there. Click directly on the field.', true); return; }
    const role = picking.role;
    stopPickingEverywhere();
    mark(el, role);
  }
  function onPickMove(e) {
    if (!picking) return;
    const el = fieldFromEvent(e);
    const { hl } = getUI();
    if (!el) { hl.style.display = 'none'; return; }
    const r = el.getBoundingClientRect();
    const c = ROLES[picking.role].color;
    Object.assign(hl.style, {
      display: 'block', left: r.left - 3 + 'px', top: r.top - 3 + 'px', width: r.width + 6 + 'px', height: r.height + 6 + 'px',
      borderColor: c, background: c + '22',
    });
  }
  function onPickKey(e) {
    if (picking && e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      stopPickingEverywhere();
      toast('Picking cancelled.');
    }
  }
  function startPickLocal(role) {
    stopPickLocal();
    picking = { role };
    for (const t of PICK_EVENTS) window.addEventListener(t, onPickEvent, true);
    window.addEventListener('mousemove', onPickMove, true);
    window.addEventListener('keydown', onPickKey, true);
    if (IS_TOP) showBanner(`Click the ${ROLES[role].label.toUpperCase()} field  ·  Esc to cancel`, ROLES[role].color);
  }
  function stopPickLocal() {
    if (!picking) return;
    picking = null;
    for (const t of PICK_EVENTS) window.removeEventListener(t, onPickEvent, true);
    window.removeEventListener('mousemove', onPickMove, true);
    window.removeEventListener('keydown', onPickKey, true);
    if (ui) ui.hl.style.display = 'none';
    if (IS_TOP) showBanner(null);
  }
  const msg = (cmd, extra) => Object.assign({ [MSG]: true, cmd }, extra);
  function broadcast(data) {
    for (let i = 0; i < window.frames.length; i++) {
      try { window.frames[i].postMessage(data, '*'); } catch (_) { /* frame gone */ }
    }
  }
  function startPickingEverywhere(role) {
    if (!IS_TOP) { window.top.postMessage(msg('pick-request', { role }), '*'); return; }
    startPickLocal(role);
    broadcast(msg('pick', { role }));
  }
  function stopPickingEverywhere() {
    stopPickLocal();
    if (IS_TOP) broadcast(msg('stop')); else window.top.postMessage(msg('stop'), '*');
  }
  window.addEventListener('message', (e) => {
    const d = e.data;
    if (!d || typeof d !== 'object' || d[MSG] !== true) return;
    if (d.cmd === 'pick' && !IS_TOP && e.source === window.parent && ROLES[d.role]) {
      startPickLocal(d.role);
      broadcast(d);
    } else if (d.cmd === 'stop' && (IS_TOP || e.source === window.parent)) {
      stopPickLocal();
      broadcast(d);
    } else if (d.cmd === 'pick-request' && IS_TOP && ROLES[d.role]) {
      startPickingEverywhere(d.role);
    }
  });

  // ---------------------------------------------------------------- UI (closed shadow root, CSSOM only so page CSP cannot block it)

  let ui = null;
  function el(tag, css, text) {
    const n = document.createElement(tag);
    if (css) n.style.cssText = css;
    if (text != null) n.textContent = text;
    return n;
  }
  function getUI() {
    if (ui && ui.host.isConnected) return ui;
    const host = el('autofill-field-marker', 'all:initial;position:fixed;inset:0;z-index:2147483647;pointer-events:none;');
    const root = host.attachShadow({ mode: 'closed' });
    const box = `position:fixed;font:${FONT};color:#f9fafb;background:#111827;border-radius:8px;box-shadow:0 6px 24px rgba(0,0,0,.35);display:none;`;
    const hl = el('div', 'position:fixed;display:none;box-sizing:border-box;border:2px solid;border-radius:5px;pointer-events:none;');
    const banner = el('div', box + 'top:12px;left:50%;transform:translateX(-50%);padding:8px 14px;border-left:4px solid;white-space:nowrap;');
    const toastEl = el('div', box + 'bottom:16px;right:16px;max-width:min(420px,calc(100vw - 32px));padding:9px 14px;');
    root.append(hl, banner, toastEl);
    (document.body || document.documentElement).appendChild(host);
    ui = { host, root, hl, banner, toast: toastEl, panel: null };
    return ui;
  }
  function showBanner(text, color) {
    if (!text) { if (ui) ui.banner.style.display = 'none'; return; }
    const { banner } = getUI();
    banner.textContent = text;
    banner.style.borderLeftColor = color;
    banner.style.display = 'block';
  }
  let toastTimer = null;
  function toast(text, isError) {
    const { toast: t } = getUI();
    t.textContent = text;
    t.style.background = isError ? '#7f1d1d' : '#111827';
    t.style.display = 'block';
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { t.style.display = 'none'; }, 3500);
  }
  function flash(field, color) {
    const prev = ['outline', 'outline-offset'].map((p) => [p, field.style.getPropertyValue(p), field.style.getPropertyPriority(p)]);
    field.style.setProperty('outline', `3px solid ${color}`, 'important');
    field.style.setProperty('outline-offset', '2px', 'important');
    setTimeout(() => prev.forEach(([p, v, pr]) => setStyle(field, p, v, pr)), 1600);
  }

  function openPanel() {
    const u = getUI();
    if (u.panel) u.panel.remove();
    const panel = el('div', `position:fixed;top:16px;right:16px;width:min(460px,calc(100vw - 32px));max-height:75vh;overflow:auto;
      box-sizing:border-box;padding:14px 16px;font:${FONT};color:#f9fafb;background:#111827;border-radius:10px;
      box-shadow:0 10px 40px rgba(0,0,0,.45);pointer-events:auto;`);
    u.root.appendChild(panel);
    u.panel = panel;
    const close = () => { panel.remove(); u.panel = null; };
    const button = (text, css, onClick) => {
      const b = el('button', 'font:inherit;cursor:pointer;border:0;border-radius:6px;padding:3px 9px;' + css, text);
      b.addEventListener('click', onClick);
      return b;
    };
    const render = () => {
      panel.textContent = '';
      const head = el('div', 'display:flex;align-items:center;justify-content:space-between;margin-bottom:10px;');
      head.append(el('div', 'font-weight:600;font-size:14px;', 'Marked autofill fields'), button('Close', 'background:#374151;color:#f9fafb;', close));
      panel.append(head);
      const all = allRules();
      const hosts = Object.keys(all).sort((a, b) => (b === HOST) - (a === HOST) || a.localeCompare(b));
      if (!hosts.length) panel.append(el('div', 'color:#9ca3af;', 'Nothing marked yet.'));
      for (const h of hosts) {
        panel.append(el('div', 'margin:12px 0 4px;font-weight:600;color:#d1d5db;', h + (h === HOST ? '  (this page)' : '')));
        for (const rule of all[h]) {
          const R = ROLES[rule.role] || { label: rule.role, color: '#6b7280' };
          const row = el('div', 'display:flex;align-items:center;gap:8px;padding:5px 0;border-top:1px solid #1f2937;');
          const chip = el('span', `flex:none;font-size:11px;font-weight:600;padding:1px 7px;border-radius:999px;background:${R.color};color:#fff;`, R.label);
          const desc = el('span', 'flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:#e5e7eb;font-family:ui-monospace,monospace;font-size:12px;', rule.desc || '');
          desc.title = rule.desc || '';
          const rm = button('Remove', 'flex:none;background:#7f1d1d;color:#fff;', () => {
            saveRules(h, (allRules()[h] || []).filter((r) => r.id !== rule.id));
            if (h === HOST) sync();
            render();
          });
          row.append(chip, desc, rm);
          panel.append(row);
        }
      }
      panel.append(el('div', 'margin-top:12px;color:#9ca3af;font-size:12px;',
        'In a field: Alt+Shift+U username · Alt+Shift+P password · Alt+Shift+O 2FA · Alt+Shift+X unmark'));
    };
    render();
    for (const r of hostRules()) {
      const f = resolve(r);
      if (f) flash(f, ROLES[r.role].color);
    }
  }

  // ---------------------------------------------------------------- start

  if (IS_TOP && typeof GM_registerMenuCommand === 'function') {
    GM_registerMenuCommand('Mark username field  (Alt+Shift+U)', () => startPickingEverywhere('username'));
    GM_registerMenuCommand('Mark password field  (Alt+Shift+P)', () => startPickingEverywhere('password'));
    GM_registerMenuCommand('Mark 2FA code field  (Alt+Shift+O)', () => startPickingEverywhere('totp'));
    GM_registerMenuCommand('Manage marked fields', openPanel);
  }
  if (typeof GM_addValueChangeListener === 'function') GM_addValueChangeListener(STORE_KEY, () => sync());

  const init = () => { if (hostRules().length) { applyAll(); ensureWatching(); } };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init, { once: true }); else init();
})();
