const fs = require('fs');
const { chromium } = require('playwright');
const US = fs.readFileSync(require('path').join(__dirname, '..', 'autofill-field-marker.user.js'), 'utf8').replace("mode: 'closed'", "mode: 'open'");
const SHIM = `(() => {
  const K='__gm_store'; const read=()=>JSON.parse(localStorage.getItem(K)||'{}');
  window.GM_getValue=(k,d)=>{const s=read();return k in s?JSON.parse(JSON.stringify(s[k])):d;};
  window.GM_setValue=(k,v)=>{const s=read();s[k]=v;localStorage.setItem(K,JSON.stringify(s));};
  window.__menu={}; window.GM_registerMenuCommand=(n,f)=>{window.__menu[n]=f;};
})();`;
const OUT = __dirname;
let fails = 0;
const ok = (cond, label, extra) => { console.log(`${cond ? 'PASS' : 'FAIL'}  ${label}${extra !== undefined ? '  ' + JSON.stringify(extra) : ''}`); if (!cond) fails++; };

// Bitwarden-like checks: type, readonly, autocomplete, and "viewable" = elementFromPoint(centre) is the field or its label.
const bw = (h) => h.evaluate((el) => {
  const r = el.getBoundingClientRect(); const root = el.getRootNode();
  const hit = root.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
  const labels = new Set(el.labels || []);
  const viewable = hit === el || labels.has(hit) || labels.has(hit && hit.closest && hit.closest('label'));
  return { type: el.type, ac: el.getAttribute('autocomplete'), ro: el.readOnly, mark: el.getAttribute('data-fieldmark'), aria: el.getAttribute('aria-label'), viewable };
});
const menu = (p, prefix) => p.evaluate((pre) => { const k = Object.keys(window.__menu).find((n) => n.startsWith(pre)); window.__menu[k](); }, prefix);
const centre = async (h) => { const b = await h.boundingBox(); return [b.x + b.width / 2, b.y + b.height / 2]; };
const bannerShown = (p) => p.evaluate(() => { const h = document.querySelector('autofill-field-marker'); if (!h) return false; const divs = h.shadowRoot.querySelectorAll('div'); return divs[1].style.display === 'block'; });

(async () => {
  const b = await chromium.launch({ args: ['--no-sandbox', '--disable-dev-shm-usage', '--disable-gpu'] });
  const ctx = await b.newContext({ viewport: { width: 900, height: 700 } });
  await ctx.addInitScript(SHIM + '\n' + US);
  const p = await ctx.newPage();
  p.on('pageerror', (e) => console.log('[pageerror]', e.message));
  p.on('console', (m) => m.type() === 'error' && console.log('[console]', m.text()));
  await p.goto('http://localhost:8701/'); await p.waitForTimeout(1200);
  const frame = () => p.frames().find((f) => f.url().includes('8702'));

  const user = await p.$('input[name=user]'); const pw = await p.$('#pw');
  const before = await bw(pw);
  ok(before.type === 'text' && before.ac === 'new-password' && !before.viewable, 'baseline: password field fails Bitwarden checks', before);

  await user.focus(); await p.keyboard.press('Alt+Shift+KeyU');
  let s = await bw(user);
  ok(s.type === 'text' && s.ac === 'username' && !s.ro && s.mark === 'username' && s.viewable, 'Alt+Shift+U marks username (search->text, readonly removed)', s);

  await pw.focus(); await p.keyboard.press('Alt+Shift+KeyP');
  s = await bw(pw);
  ok(s.type === 'password' && s.ac === 'current-password' && s.viewable && s.aria === 'Password', 'Alt+Shift+P marks password (type, autocomplete, overlay made click-through)', s);

  await p.click('#toggle'); await p.waitForTimeout(600);
  ok((await bw(pw)).type === 'text', 'site show-password toggle is not fought');
  await p.click('#toggle');

  const spa = await p.$('#mat-input-3'); await spa.focus(); await p.keyboard.press('Alt+Shift+KeyU');
  s = await bw(spa);
  ok(s.type === 'text' && s.ac === 'username', 'late-rendered number field marked as username', s);

  // picker -> shadow DOM field
  await menu(p, 'Mark 2FA');
  ok(await bannerShown(p), 'picker banner shown');
  const sh = await p.$('#sh >> input.c');
  await p.mouse.click(...(await centre(sh)));
  s = await bw(sh);
  ok(s.ac === 'one-time-code' && s.mark === 'totp', 'picker marks field inside open shadow DOM', s);
  ok(!(await bannerShown(p)), 'banner hidden after pick');

  // picker -> cross-origin iframe; Esc first to check cancel
  await menu(p, 'Mark password'); await p.keyboard.press('Escape');
  ok(!(await bannerShown(p)), 'Esc cancels picker');
  await menu(p, 'Mark password'); await p.waitForTimeout(100);
  const fpass = await frame().$('input[name=pass]');
  await p.mouse.click(...(await centre(fpass))); await p.waitForTimeout(200);
  s = await bw(fpass);
  ok(s.type === 'password' && s.ac === 'current-password', 'picker marks field in cross-origin iframe', s);
  ok(!(await bannerShown(p)), 'top banner closed after pick in iframe');
  const femail = await frame().$('input[name=email]'); await femail.focus(); await p.keyboard.press('Alt+Shift+KeyU');
  ok((await bw(femail)).ac === 'username', 'shortcut works inside iframe');

  const topRules = await p.evaluate(() => JSON.parse(localStorage.__gm_store).rules);
  console.log('stored (top):', JSON.stringify(topRules, null, 1));
  console.log('stored (iframe):', JSON.stringify(await frame().evaluate(() => JSON.parse(localStorage.__gm_store).rules)));

  // reload: everything re-applied automatically, including late SPA + shadow content and iframe
  await p.reload(); await p.waitForTimeout(2500);
  const r = {
    user: await bw(await p.$('input[name=user]')), pw: await bw(await p.$('#pw')), spa: await bw(await p.$('#mat-input-3')),
    sh: await bw(await p.$('#sh >> input.c')), fpass: await bw(await frame().$('input[name=pass]')), femail: await bw(await frame().$('input[name=email]')),
  };
  ok(r.user.ac === 'username' && r.pw.type === 'password' && r.pw.viewable && r.spa.ac === 'username' && r.sh.ac === 'one-time-code'
     && r.fpass.type === 'password' && r.femail.ac === 'username', 'after reload all six marks re-applied', r);

  // panel screenshot, then unmark
  await menu(p, 'Manage'); await p.waitForTimeout(200);
  await p.screenshot({ path: OUT + '/panel.png' });
  await p.$('#pw').then((h) => h.focus()); await p.keyboard.press('Alt+Shift+KeyX');
  s = await bw(await p.$('#pw'));
  ok(s.type === 'text' && s.ac === 'new-password' && !s.viewable && s.aria === null, 'Alt+Shift+X restores the original field', s);
  ok((await p.evaluate(() => JSON.parse(localStorage.__gm_store).rules['localhost:8701'].length)) === 3, '3 rules left on top host');

  // remove via panel button (open shadow in test build)
  await menu(p, 'Manage'); await p.waitForTimeout(100);
  await p.locator('autofill-field-marker button', { hasText: 'Remove' }).first().click();
  ok((await p.evaluate(() => JSON.parse(localStorage.__gm_store).rules['localhost:8701'].length)) === 2, 'panel Remove deletes a rule');
  s = await bw(await p.$('input[name=user]'));
  ok(s.ac === null && s.type === 'search', 'removed rule reverted on page', s);

  // picker screenshot
  await p.locator('autofill-field-marker button', { hasText: 'Close' }).click();
  await menu(p, 'Mark password'); await p.mouse.move(...(await centre(await p.$('#pw')))); await p.waitForTimeout(100);
  await p.screenshot({ path: OUT + '/picker.png' });
  // username-only step: an invisible, unnamed password companion is added (Firefox Android needs one)
  const comp = () => p.evaluate(() => [...document.querySelectorAll('input[data-fieldmark-companion]')].map((c) => ({ type: c.type, name: c.name, inForm: !!c.form, op: getComputedStyle(c).opacity })));
  ok((await p.goto('http://localhost:8701/'), await p.waitForTimeout(800), (await comp()).length === 0), 'no companion where the form already has a password field');
  await p.goto('http://localhost:8701/u-only.html'); await p.waitForTimeout(500);
  await p.focus('input'); await p.keyboard.press('Alt+Shift+KeyU');
  let c = await comp();
  ok(c.length === 1 && c[0].type === 'password' && c[0].name === '' && c[0].inForm && c[0].op === '0', 'username-only form gets one hidden unnamed password companion', c);
  await p.reload(); await p.waitForTimeout(800);
  ok((await comp()).length === 1, 'companion re-added after reload');
  ok((await p.evaluate(() => [...new FormData(document.querySelector('form')).keys()])).length === 0, 'companion is not submitted with the form');
  await p.focus('input:not([data-fieldmark-companion])'); await p.keyboard.press('Alt+Shift+KeyX');
  ok((await comp()).length === 0, 'unmark removes the companion');
  await b.close();
  console.log(fails ? `${fails} FAILED` : 'ALL PASSED');
})();
