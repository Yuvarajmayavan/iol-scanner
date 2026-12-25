/* IOL Scanner: continuous camera scanning like a handheld scanner */
(function () {
  'use strict';
  const P = window.IOLParser;
  // Running inside the Android app (APK)?
  const NATIVE = !!(window.Capacitor && window.Capacitor.isNativePlatform && window.Capacitor.isNativePlatform());
  const NP = NATIVE ? (window.Capacitor.Plugins || {}) : {};
  const APP_VERSION = '1.4';
  const $ = (id) => document.getElementById(id);
  const KEY = 'iolAudit.v1', HIST = 'iolAudit.history', PREF = 'iolAudit.prefs';

  // ---------- state ----------
  let state = load(KEY, { customer: '', started: Date.now(), rows: [] });
  let prefs = load(PREF, { sound: true, zoom: null });
  // Lens type (UDI-DI / GTIN) -> power, confirmed by the user once per lens type
  const GMAP = 'iolAudit.gtinPower';
  let gmap = load(GMAP, {});
  function saveGmap() { try { localStorage.setItem(GMAP, JSON.stringify(gmap)); } catch (e) {} }
  function setPower(r, v) { r.power = v; r.powerText = v == null ? '' : P.fmtPower(v); }
  function applyGmap(gtin) {
    if (!gtin || gmap[gtin] == null) return;
    state.rows.forEach((x) => { if (x.gtin === gtin) setPower(x, gmap[gtin]); });
  }
  function load(k, d) { try { return Object.assign(d, JSON.parse(localStorage.getItem(k) || 'null') || {}); } catch (e) { return d; } }
  const newId = () => 'a' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  const rid = () => 'r' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
  const blankAudit = () => ({ id: newId(), customer: '', started: Date.now(), updated: Date.now(), rows: [] });
  if (!state.id) state.id = newId();
  const hasLib = !!(window.IOLStore && window.indexedDB);
  let rawIdx = null;                       // scanned code -> its row; rebuilt after every change
  let libTimer = null;
  function flushLib() {
    clearTimeout(libTimer); libTimer = null;
    if (hasLib) return IOLStore.put(state).catch(() => card('warn', 'Could not save to the audit library', { note: 'Download the Excel file now to keep this audit.' }));
    return Promise.resolve();
  }
  function save() {
    state.updated = Date.now(); rawIdx = null;
    try { localStorage.setItem(KEY, JSON.stringify(state)); } catch (e) { card('warn', 'Phone storage is full', { note: 'Download the Excel file now. New scans may not be saved.' }); }
    clearTimeout(libTimer); libTimer = setTimeout(flushLib, 400);
    if (window.__syncSoon) window.__syncSoon();
  }
  function savePrefs() { try { localStorage.setItem(PREF, JSON.stringify(prefs)); } catch (e) {} }
  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const codeHtml = (s) => esc(s).replace(/\((\d{2,4})\)/g, '<wbr>($1)');   // long codes wrap only before (01), (17), (21)...
  const icon = (id) => '<svg class="i" aria-hidden="true"><use href="#i-' + id + '"/></svg>';
  const plural = (n, one, many) => n + ' ' + (n === 1 ? one : many);

  // ---------- feedback ----------
  let actx = null;
  function audio() { if (!actx) { try { actx = new (window.AudioContext || window.webkitAudioContext)(); } catch (e) {} } if (actx && actx.state === 'suspended') actx.resume(); return actx; }
  function tone(freq, ms, at, vol) {
    const a = audio(); if (!a || !prefs.sound) return;
    const o = a.createOscillator(), g = a.createGain(), t = a.currentTime + (at || 0);
    o.type = 'square'; o.frequency.value = freq;
    g.gain.setValueAtTime(vol || 0.18, t); g.gain.setValueAtTime(0, t + ms / 1000);
    o.connect(g); g.connect(a.destination); o.start(t); o.stop(t + ms / 1000 + 0.02);
  }
  const vib = (p) => { try { navigator.vibrate && navigator.vibrate(p); } catch (e) {} };
  function fb(kind) {
    const f = $('frame'); f.classList.remove('hit-ok', 'hit-dup', 'hit-warn'); f.classList.add('hit-' + kind);
    clearTimeout(fb._t); fb._t = setTimeout(() => { f.classList.remove('hit-ok', 'hit-dup', 'hit-warn'); }, 450);
    if (kind === 'ok') { tone(2700, 90); vib(60); }
    else if (kind === 'warn') { tone(2700, 80); tone(1400, 160, 0.14); vib([60, 60, 120]); }
    else { tone(420, 180); tone(420, 180, 0.26); vib([200, 80, 200]); }
  }
  // The result card on the Scan screen, laid out like the box label.
  // cls: '' | 'ok' | 'warn' | 'dup' | 'idle'; o: { code, text, note, facts: row }
  function card(cls, title, o) {
    o = o || {};
    const el = $('last'); el.className = 'label ' + (cls || '');
    const ic = cls === 'ok' ? 'check' : cls === 'warn' ? 'alert' : cls === 'dup' ? 'x' : '';
    el.innerHTML = '<p class="st">' + (ic ? icon(ic) : '') + '<span></span></p><div class="bd"><p class="facts"></p><p class="code"></p><p class="txt"></p><p class="note"></p></div>';
    el.querySelector('.st span').textContent = title;
    if (o.facts) el.querySelector('.facts').innerHTML = factsHtml(o.facts, 'pow');
    el.querySelector('.code').innerHTML = codeHtml(o.code || '');
    el.querySelector('.txt').textContent = o.text || '';
    el.querySelector('.note').textContent = o.note || '';
  }
  function factsHtml(r, powCls) {
    const out = [];
    if (r.powerText) out.push(powCls === 'pow' ? '<span class="pow">' + esc(P.fmtPower(r.power).replace(/D$/, ' D')) + '</span>' : '<b>' + esc(r.powerText) + '</b>');
    if (r.exp) out.push('<span class="exp">' + icon('exp') + '<span class="vh">Expiry </span>' + esc(r.exp) + '</span>');
    return out.join('');
  }
  let snackT = null;
  function snack(msg, ms) {
    const s = $('snack'); s.textContent = msg;
    if (s.showPopover) { try { if (!s.matches(':popover-open')) s.showPopover(); } catch (e) {} } else s.hidden = false;
    clearTimeout(snackT);
    snackT = setTimeout(() => { if (s.hidePopover) { try { s.hidePopover(); } catch (e) {} } else s.hidden = true; }, ms || 3200);
  }
  if (!$('snack').showPopover) $('snack').hidden = true;
  // Confirmation sheet; resolves true when the user picks the action
  function ask(title, body, okLabel, danger) {
    return new Promise((res) => {
      const d = $('confirmDlg');
      $('cTitle').textContent = title; $('cBody').textContent = body || '';
      $('cOk').textContent = okLabel || 'OK'; $('cOk').className = 'btn ' + (danger ? 'danger' : 'primary');
      d.returnValue = '';
      d.addEventListener('close', () => { const ok = d.returnValue === 'ok'; d.returnValue = ''; res(ok); }, { once: true });
      d.showModal();
    });
  }
  // Enter in a sheet's text field picks its main button (not the first button, which is Skip or Delete)
  document.querySelectorAll('dialog form').forEach((f) => f.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' || e.target.tagName !== 'INPUT') return;
    e.preventDefault();
    const p = f.querySelector('.btn.primary');
    if (p && f.requestSubmit) f.requestSubmit(p);
  }));

  // ---------- rows ----------
  const fullOf = (r) => r.full || P.fullContent(r.raw);
  const incomplete = (r) => !r.powerText || !r.exp;
  function flagsOf(r) {                                     // codes kept as is: they go into Excel and the PC sheet
    const f = [], st = P.expiryStatus(r.exp);
    if (st === 'expired') f.push('EXPIRED'); else if (st === 'short') f.push('SHORT EXPIRY');
    if (r.kind === 'udi' && !r.sn) f.push('NO SERIAL');
    else if (r.kind === 'udi' && !r.powerText) f.push('NO POWER');
    return f;
  }
  const FLAG_WORDS = { 'EXPIRED': 'expired', 'SHORT EXPIRY': 'expires within 6 months', 'NO SERIAL': 'no serial number', 'NO POWER': 'power missing' };
  const FLAG_TAGS = { 'EXPIRED': ['t-exp', 'Expired'], 'SHORT EXPIRY': ['t-short', '6 months or less'], 'NO SERIAL': ['t-inc', 'No serial'], 'NO POWER': ['t-inc', 'No power'] };

  const seen = new Map();    // scanned code -> last time the camera saw it (a code still in view is not added again)
  const quiet = new Map();   // other codes on a label just scanned (LOT, EAN, REF barcodes) -> last time seen
  const alias = new Map();   // another code that belongs to an already scanned box -> that row
  const reads = new Map();   // 1D barcode -> last read time: a barcode must be read in two frames in a row
  const addTimes = [];       // for the scans/min counter
  function rowOfRaw(raw) {
    if (!rawIdx) {
      rawIdx = new Map(); const live = new Set(state.rows);
      state.rows.forEach((x) => { rawIdx.set(x.raw, x); (x.parts || []).forEach((q) => rawIdx.set(q, x)); });
      alias.forEach((x, k) => { if (!live.has(x)) alias.delete(k); else if (!rawIdx.has(k)) rawIdx.set(k, x); });
    }
    return rawIdx.get(raw);
  }
  function resetScanMemory() { seen.clear(); quiet.clear(); alias.clear(); reads.clear(); if (win) clearTimeout(win.timer); win = null; rawIdx = null; }

  // A code the camera decided on (see pick), or one typed / sent by a USB scanner
  function handleRaw(raw, source, fmt, parts) {
    raw = String(raw || '');
    if (!raw.trim()) return;
    const dm = raw.match(/[?&]desk=([A-HJ-NP-Z2-9]{8})\b/);
    if (dm) { pairDesk(dm[1]); return; }                              // the PC desk QR, not a lens box
    const r = P.parse(raw, fmt);
    if (r.kind === 'bad') {                                           // failed check digit / date: a misread
      if (source === 'camera') return;                                // ignore, the next frame reads it right
      fb('dup'); card('dup', 'Code not valid', { code: raw.slice(0, 60), note: 'Its check digit is wrong, so it was not added. Scan again or type the serial number.' });
      return;
    }
    if (r.kind === 'unknown') r.kind = 'other';                       // not an IOL code: save its full content as is
    commit(r, raw, source, fmt || (source === 'manual' ? 'typed' : ''), parts);
  }

  // GS1 fields of a code; a plain "21…" barcode is read as GS1 here (it may be the second half of a split label)
  function gs1Part(raw, r) { if (r && r.kind === 'udi') return r; const q = P.parse(raw); return q.kind === 'udi' ? q : null; }
  // A GS1 label split in two barcodes, (01)GTIN(17)expiry in one and (10)LOT(21)serial in the other,
  // read one after the other: join the second into the box just added
  function joinRow(last, r, raw) {
    if (!last || last.parts || last.kind !== 'udi') return false;   // the box before must itself be a GS1 code
    const a = gs1Part(last.raw, last.kind === 'udi' ? { kind: 'udi', serial: last.sn, gtin: last.gtin, expiry: last.exp, lot: last.lot } : null), b = gs1Part(raw, r);
    if (!a || !b) return false;
    if (!((a.gtin && !a.serial && b.serial && !b.gtin) || (b.gtin && !b.serial && a.serial && !a.gtin))) return false;
    if ((a.lot && b.lot && a.lot !== b.lot) || (a.expiry && b.expiry && a.expiry !== b.expiry)) return false;
    const g = a.gtin ? last.raw : raw, o = a.gtin ? raw : last.raw, both = g + P.GS + o, c = P.parse(both);
    if (c.kind !== 'udi' || !c.serial || !c.gtin || state.rows.some((x) => x !== last && x.sn === c.serial)) return false;
    Object.assign(last, { raw: both, parts: [g, o], full: P.fullContent(both), sn: c.serial, gtin: c.gtin, exp: c.expiry || last.exp, lot: c.lot || last.lot, mfg: c.mfg || last.mfg, kind: 'udi', fmt: last.fmt || 'code_128' });
    if (gmap[c.gtin] != null) setPower(last, gmap[c.gtin]); else if (last.power == null && c.power != null) setPower(last, c.power);
    return true;
  }

  function commit(r, raw, source, fmt, parts) {
    const now = Date.now();
    const key = r.serial || r.raw;
    const idx = state.rows.findIndex((x) => (x.sn || x.raw) === key || (x.parts && x.parts.includes(raw)));
    let sameAs = -1;
    if (idx >= 0) {
      const ex = state.rows[idx];
      if (r.kind === 'udi' && ex.kind !== 'udi' && incomplete(ex)) {                       // upgrade serial-only row
        Object.assign(ex, { full: P.fullContent(r.raw, fmt), power: r.power, powerText: r.powerText, exp: r.expiry, lot: r.lot, gtin: r.gtin, mfg: r.mfg, raw: r.raw, kind: 'udi', fmt });
        if (gmap[r.gtin] != null) setPower(ex, gmap[r.gtin]);
        save(); render(); announce(ex, idx, 'Updated');
        return;
      }
      if (r.serial || ex.sn) {                                       // a serial number means one box: never twice
        if (raw !== ex.raw) { alias.set(raw, ex); rawIdx = null; }   // another code of this box
        if (now - ex.t < 6000 && source !== 'manual') return;        // second code of the same box
        fb('dup');
        card('dup', 'Already scanned as #' + (idx + 1), { facts: ex, code: fullOf(ex), note: 'Not added again. Keep this box aside.' });
        return;
      }
      sameAs = idx;                                                  // no serial (product barcode): may be the next box
    }
    const last = state.rows[state.rows.length - 1];
    if (last && source !== 'manual' && now - last.t < 6000) {
      // the box just added read again through its EAN or LOT barcode
      if (!r.serial && last.sn && ((r.gtin && r.gtin === last.gtin) || (raw && (raw === last.lot || raw === last.sn)))) { alias.set(raw, last); rawIdx = null; return; }
      if (joinRow(last, r, raw)) {
        kbTypeRow(raw); save(); render();
        announce(last, state.rows.length - 1, 'Second barcode added to');
        nextPowerAsk();
        return;
      }
    }
    if (r.gtin && gmap[r.gtin] != null) { r.power = gmap[r.gtin]; r.powerText = P.fmtPower(r.power); }
    const row = { id: rid(), full: P.fullContent(r.raw, fmt), sn: r.serial, power: r.power, powerText: r.powerText, exp: r.expiry, lot: r.lot, gtin: r.gtin, mfg: r.mfg, raw: r.raw, kind: r.kind, fmt: fmt || '', t: now };
    if (parts) row.parts = parts;
    state.rows.push(row);
    kbTypeRow(r.raw);
    addTimes.push(now); if (addTimes.length > 20) addTimes.shift();
    save(); render();
    if (sameAs >= 0) {
      fb('warn');
      card('warn', 'Added #' + state.rows.length + '. Same code as #' + (sameAs + 1), { facts: row, code: fullOf(row), note: 'This code has no serial number, so it cannot tell two boxes apart. If you scanned the same box again, tap Undo last.' });
    } else announce(row, state.rows.length - 1, 'Added');
    if (syncOn() && !state.customer) card('warn', 'Added #' + state.rows.length + '. Type the customer name to send it to the PC', { facts: row, code: fullOf(row), note: 'Scans wait on this phone until the customer name is typed at the top.' });
    showRate();
    nextPowerAsk();
  }

  // ---------- ask power once per new lens type ----------
  const skipped = new Set();
  let askRow = null;
  function nextPowerAsk() {
    if (askRow || document.querySelector('dialog[open]')) return;
    const r = state.rows.find((x) => x.kind === 'udi' && x.gtin && gmap[x.gtin] == null && !skipped.has(x.gtin));
    if (!r) return;
    askRow = r; paused = true;
    $('pSn').textContent = 'Serial ' + (r.sn || 'not read') + ', LOT ' + (r.lot || 'not read') + ', expiry ' + (r.exp || 'not read');
    $('pGtin').textContent = 'Lens type code (UDI-DI) ' + r.gtin;
    $('pPow').value = r.powerText ? r.powerText.replace('D', '') : '';
    $('powDlg').showModal();
    setTimeout(() => { $('pPow').focus(); $('pPow').select(); }, 50);
  }
  $('powDlg').addEventListener('close', () => {
    const v = $('powDlg').returnValue; $('powDlg').returnValue = '';
    const r = askRow; askRow = null;
    if (r) {
      const pm = $('pPow').value.replace(/\s/g, '').match(/^([+-]?\d{1,2}(?:\.\d{1,2})?)/);
      if (v === 'save' && pm) {
        gmap[r.gtin] = parseFloat(pm[1]); saveGmap(); applyGmap(r.gtin); save(); render();
        card('ok', 'Power saved for this lens type', { facts: { power: gmap[r.gtin], powerText: P.fmtPower(gmap[r.gtin]) }, note: 'Every box with lens code ' + r.gtin + ' now gets this power automatically.' });
      } else skipped.add(r.gtin);
    }
    paused = false; holdUntil = Date.now() + 800;
    nextPowerAsk();
  });

  function announce(row, idx, verb) {
    const f = flagsOf(row);
    const cls = f.length ? 'warn' : 'ok';
    fb(cls);
    card(cls, verb + ' #' + (idx + 1) + (f.length ? ', ' + f.map((x) => FLAG_WORDS[x]).join(', ') : ''), {
      facts: row, code: fullOf(row),
      note: f.includes('NO POWER') ? 'This code does not carry the power. Open Boxes, tap Edit and type it once for this lens type.' : '',
    });
  }

  // ---------- screens: Scan, Boxes, Audits, PC ----------
  const VIEWS = ['scan', 'boxes', 'audits', 'pc'];
  let view = 'scan';
  function show(v) {
    if (!VIEWS.includes(v)) v = 'scan';
    if (v === view) return;
    view = v;
    VIEWS.forEach((k) => { $('v-' + k).hidden = k !== v; });
    document.querySelectorAll('.nav a[data-v]').forEach((a) => { if (a.dataset.v === v) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current'); });
    window.scrollTo(0, 0);
    if (v === 'boxes') render();
    if (v === 'audits') openLib();
    if (v === 'pc') fillPc();
    syncCam();
  }
  // Android back from another screen returns to Scan; back on Scan leaves the app
  function go(v) {
    if (v === view) { window.scrollTo({ top: 0, behavior: 'smooth' }); return; }
    if (v === 'scan') {
      if (history.state && history.state.iolView) { history.back(); return; }
      history.replaceState(null, '', location.pathname + location.search); show('scan'); return;
    }
    if (view === 'scan') history.pushState({ iolView: v }, '', '#' + v);
    else history.replaceState({ iolView: v }, '', '#' + v);
    show(v);
  }
  window.addEventListener('popstate', () => show((history.state && history.state.iolView) || 'scan'));
  document.addEventListener('click', (e) => {
    const a = e.target.closest('a[data-v]');
    if (!a) return;
    e.preventDefault(); go(a.dataset.v);
  });
  if (location.hash) history.replaceState(null, '', location.pathname + location.search);   // always open on Scan

  // ---------- Boxes list ----------
  let filter = 'all';
  function fmtDate(t) { return new Date(t).toLocaleString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit' }); }
  function render() {
    const rows = state.rows;
    $('total').textContent = rows.length;
    $('totalLbl').textContent = rows.length === 1 ? 'box' : 'boxes';
    $('countBtn').setAttribute('aria-label', plural(rows.length, 'box', 'boxes') + ' scanned. Show the list.');
    $('auditName').textContent = state.customer || 'Untitled audit';
    $('boxCount').textContent = plural(rows.length, 'box', 'boxes');
    $('boxDate').textContent = 'Started ' + fmtDate(state.started || Date.now());
    linkUI();
    if (view !== 'boxes') return;                                     // the long list is drawn only when it is on screen
    const ul = $('list'); ul.innerHTML = '';
    const frag = document.createDocumentFragment();
    let nExp = 0, nShort = 0, nInc = 0, shown = 0;
    const q = ($('search').value || '').trim().toLowerCase().replace(/^\+/, '');
    const isInc = (f) => f.includes('NO SERIAL') || f.includes('NO POWER');
    for (let i = rows.length - 1; i >= 0; i--) {
      const r = rows[i], f = flagsOf(r);
      if (f.includes('EXPIRED')) nExp++; if (f.includes('SHORT EXPIRY')) nShort++; if (isInc(f)) nInc++;
      if (filter === 'exp' && !f.includes('EXPIRED')) continue;
      if (filter === 'short' && !f.includes('SHORT EXPIRY')) continue;
      if (filter === 'inc' && !isInc(f)) continue;
      if (q && ![r.sn, r.powerText, r.exp, r.lot, fullOf(r)].join(' ').toLowerCase().replace(/\+/g, '').includes(q)) continue;
      shown++;
      const li = document.createElement('li');
      const tags = f.map((x) => '<span class="tag ' + FLAG_TAGS[x][0] + '">' + FLAG_TAGS[x][1] + '</span>').join('');
      const ct = r.kind !== 'udi' && r.kind !== 'text' && P.fmtName(r.fmt, r.kind) ? '<span class="ctype">' + esc(P.fmtName(r.fmt, r.kind)) + '</span>' : '';
      li.innerHTML = '<span class="n">' + (i + 1) + '</span><div><p class="code"></p><p class="facts">' + factsHtml(r) + ct + tags + '</p></div>' +
        '<button type="button" class="edit" aria-label="Edit box ' + (i + 1) + '">' + icon('edit') + '</button>';
      li.querySelector('.code').innerHTML = codeHtml(fullOf(r));
      li.querySelector('.edit').onclick = () => openEdit(i);
      frag.appendChild(li);
    }
    ul.appendChild(frag);
    if (!shown) ul.innerHTML = '<li class="empty">' + (rows.length ? 'No boxes match this search or filter.' : 'No boxes yet. Open Scan and point the camera at a box label.') + '</li>';
    const chip = (f, cls, label) => '<button type="button" class="chip ' + cls + '" data-f="' + f + '" aria-pressed="' + (filter === f) + '">' + label + '</button>';
    const chips = [chip('all', '', 'All ' + rows.length)];
    if (nExp || filter === 'exp') chips.push(chip('exp', 'bad', 'Expired ' + nExp));
    if (nShort || filter === 'short') chips.push(chip('short', 'warn', '6 months or less ' + nShort));
    if (nInc || filter === 'inc') chips.push(chip('inc', '', 'No power ' + nInc));
    $('stats').innerHTML = chips.join('');
    $('stats').querySelectorAll('button').forEach((b) => { b.onclick = () => { filter = b.dataset.f; render(); }; });
  }

  // ---------- edit ----------
  let editIdx = -1;
  function openEdit(i) {
    editIdx = i; const r = state.rows[i];
    $('editTitle').textContent = 'Edit box #' + (i + 1);
    $('eSn').value = r.sn || ''; $('ePow').value = r.powerText || ''; $('eExp').value = r.exp || '';
    $('eRaw').textContent = (P.fmtName(r.fmt, r.kind) ? P.fmtName(r.fmt, r.kind) + '. ' : '') + (r.raw ? 'Code: ' + r.raw.replace(/\x1d/g, '<GS>') : '');
    $('editDlg').showModal();
  }
  $('editDlg').addEventListener('close', async () => {
    const v = $('editDlg').returnValue; $('editDlg').returnValue = '';
    const i = editIdx, r = state.rows[i];
    if (!r) return;
    if (v === 'delete') {
      if (await ask('Delete box #' + (i + 1) + '?', (r.sn ? 'Serial ' + r.sn : fullOf(r)) + ' will be removed from this audit.', 'Delete', true) && state.rows[i] === r) {
        state.rows.splice(i, 1); save(); render(); snack('Box #' + (i + 1) + ' deleted');
      }
    } else if (v === 'save') {
      r.sn = $('eSn').value.trim();
      const pm = $('ePow').value.replace(/\s/g, '').match(/^([+-]?\d{1,2}(?:\.\d{1,2})?)/);
      setPower(r, pm ? parseFloat(pm[1]) : null);
      if (r.gtin && r.power != null) { gmap[r.gtin] = r.power; saveGmap(); applyGmap(r.gtin); }
      const em = $('eExp').value.trim().match(/^(20\d{2})\s*[\/.-]\s*(\d{1,2})$/) || null;
      const em2 = em ? null : $('eExp').value.trim().match(/^(\d{1,2})\s*[\/.-]\s*(20\d{2})$/);
      r.exp = em ? em[1] + '/' + em[2].padStart(2, '0') : em2 ? em2[2] + '/' + em2[1].padStart(2, '0') : $('eExp').value.trim();
      save(); render(); snack('Box #' + (i + 1) + ' saved');
    }
  });

  function showRate() {
    const recent = addTimes.filter((t) => Date.now() - t < 60000);
    const parts = [detector && detector._native ? 'Fast mode' : 'Compatible mode'];
    if (detMs) parts.push(Math.round(detMs) + ' ms');
    if (prefs.multi) parts.push('multi-box');
    if (recent.length >= 3) parts.push(Math.round((recent.length - 1) / ((recent[recent.length - 1] - recent[0]) / 60000)) + ' per min');
    $('engine').textContent = parts.join(', ');
  }

  // ---------- camera ----------
  let stream = null, track = null, detector = null, running = false, starting = false, paused = false, holdUntil = 0, wakeLock = null;
  let wantCam = false;                     // the user started scanning; the camera runs while Scan is on screen
  const canvas = document.createElement('canvas');
  const cctx = canvas.getContext('2d', { willReadFrequently: true });
  const video = $('video');

  // Self-test: really decode a sample label code with the phone's built-in reader.
  // (On Android the reader can report "no DataMatrix" until Google Play finishes a download.)
  const SELFTEST = 'data:image/png;base64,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';
  // Square codes always; normal barcodes too unless switched off in Settings
  const WANT_2D = ['data_matrix', 'qr_code'], WANT_1D = ['code_128', 'code_39', 'code_93', 'ean_13', 'ean_8', 'upc_a', 'upc_e', 'itf'];
  const wanted = () => prefs.bars === false ? WANT_2D : WANT_2D.concat(WANT_1D);
  async function nativeDetector() {
    if (!('BarcodeDetector' in window)) return null;
    const img = new Image(); img.src = SELFTEST;
    try { await img.decode(); } catch (e) { return null; }
    let sup = [];
    try { sup = await window.BarcodeDetector.getSupportedFormats(); } catch (e) {}
    const want = wanted().filter((f) => !sup.length || sup.includes(f));
    for (const opts of [{ formats: want }, { formats: WANT_2D }, { formats: ['data_matrix'] }, undefined]) {
      try {
        const d = opts ? new window.BarcodeDetector(opts) : new window.BarcodeDetector();
        const out = await d.detect(img);
        if (out.some((c) => /123522291/.test(c.rawValue))) { d._native = true; return d; }
      } catch (e) {}
    }
    return null;
  }
  let nativeRetry = null;
  function retryNative() {
    if (nativeRetry || !('BarcodeDetector' in window)) return;
    let n = 0;
    nativeRetry = setInterval(async () => {
      if (++n > 20) { clearInterval(nativeRetry); return; }
      const d = await nativeDetector();
      if (d) {
        clearInterval(nativeRetry); detector = d; showRate();
        card('ok', 'Switched to fast mode', { text: 'The phone\'s built-in code reader is ready.' });
      }
    }, 6000);
  }
  async function makeDetector() {
    const nd = await nativeDetector();
    if (nd) { $('engine').textContent = 'Fast mode'; return nd; }
    retryNative();
    await new Promise((res, rej) => { const s = document.createElement('script'); s.src = 'barcode-ponyfill.js'; s.onload = res; s.onerror = rej; document.head.appendChild(s); });
    const api = window.BarcodeDetectionAPI;
    api.setZXingModuleOverrides({ locateFile: (p, pre) => p.endsWith('.wasm') ? new URL('zxing_reader.wasm', location.href).href : pre + p });
    $('engine').textContent = 'Compatible mode';
    return new api.BarcodeDetector({ formats: wanted() });
  }
  function camMsg(text, btnLabel) {
    const m = $('camMsg'); m.style.display = '';
    m.querySelector('p').textContent = text;
    $('startBtn').hidden = !btnLabel;
    if (btnLabel) $('startBtn').lastChild.textContent = btnLabel;
  }

  async function startCamera() {
    if (starting || running) return;
    starting = true; wantCam = true;
    audio();
    camMsg('Starting the camera…');
    try {
      if (!detector) detector = await makeDetector();
      stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1080 }, frameRate: { ideal: 30 } } });
    } catch (e) {
      starting = false; wantCam = false;
      camMsg('The camera did not start (' + (e.message || e.name) + '). Allow the camera for this app, then try again. You can still type codes below.', 'Try again');
      return;
    }
    starting = false;
    if (!camShouldRun()) { stream.getTracks().forEach((t) => t.stop()); stream = null; return; }   // left Scan while starting
    video.srcObject = stream;
    await video.play().catch(() => {});
    track = stream.getVideoTracks()[0];
    const caps = (track.getCapabilities && track.getCapabilities()) || {};
    const adv = [];
    if (caps.focusMode && caps.focusMode.includes('continuous')) adv.push({ focusMode: 'continuous' });
    if (caps.zoom) {
      const z = prefs.zoom || Math.min(1.5, caps.zoom.max);
      adv.push({ zoom: z });
      const zi = $('zoom'); zi.min = caps.zoom.min; zi.max = Math.min(caps.zoom.max, 5); zi.value = z;
      $('zoomWrap').style.display = 'flex';
      zi.oninput = () => { prefs.zoom = +zi.value; savePrefs(); track.applyConstraints({ advanced: [{ zoom: +zi.value }] }).catch(() => {}); };
    }
    if (adv.length) track.applyConstraints({ advanced: adv }).catch(() => {});
    $('torchBtn').hidden = !caps.torch; torchOn = false; $('torchBtn').setAttribute('aria-pressed', 'false');
    $('camMsg').style.display = 'none';
    running = true; setPaused(false);
    try { wakeLock = await navigator.wakeLock.request('screen'); } catch (e) {}
    showRate();
    if (!looping) { looping = true; loop(); }
  }

  function stopCamera() {
    running = false;
    if (stream) stream.getTracks().forEach((t) => t.stop());
    stream = null; track = null;
    if (wakeLock) { wakeLock.release().catch(() => {}); wakeLock = null; }
  }
  const camShouldRun = () => wantCam && view === 'scan' && !document.hidden;
  function syncCam() {
    if (camShouldRun()) { if (!running && !starting) startCamera(); }
    else if (running) stopCamera();
  }

  // Crop exactly the on-screen frame area from the video, so only the box you aim at is read
  function cropRect() {
    const vw = video.videoWidth, vh = video.videoHeight;
    const el = video.getBoundingClientRect(), fr = $('frame').getBoundingClientRect();
    const scale = Math.max(el.width / vw, el.height / vh);
    const offX = (vw - el.width / scale) / 2, offY = (vh - el.height / scale) / 2;
    let x = offX + (fr.left - el.left) / scale, y = offY + (fr.top - el.top) / scale;
    let w = fr.width / scale, h = fr.height / scale;
    x = Math.max(0, x); y = Math.max(0, y); w = Math.min(vw - x, w); h = Math.min(vh - y, h);
    return { x, y, w, h };
  }

  // Scan every new camera frame, back to back (no fixed delay)
  let looping = false, bitmapOk = true, detMs = 0, detN = 0;
  async function grab(c) {
    const x = Math.round(c.x), y = Math.round(c.y), w = Math.round(c.w), h = Math.round(c.h);
    if (detector._native && bitmapOk && window.createImageBitmap) {
      try { return { src: await createImageBitmap(video, x, y, w, h), w, h }; } catch (e) { bitmapOk = false; }
    }
    const k = detector._native ? 1 : Math.min(1, 1280 / w);          // compatible mode: smaller image = faster
    const cw = Math.round(w * k), ch = Math.round(h * k);
    if (canvas.width !== cw || canvas.height !== ch) { canvas.width = cw; canvas.height = ch; }
    cctx.drawImage(video, x, y, w, h, 0, 0, cw, ch);
    return { src: canvas, w: cw, h: ch };
  }
  async function loop() {
    if (!running) { looping = false; return; }
    if (!paused && view === 'scan' && !document.querySelector('dialog[open]') && Date.now() > holdUntil && video.readyState >= 2 && video.videoWidth) {
      try {
        const g = await grab(cropRect());
        const t1 = performance.now();
        const codes = await detector.detect(g.src);
        detMs = detMs ? detMs * 0.9 + (performance.now() - t1) * 0.1 : performance.now() - t1;
        if (++detN % 30 === 0) showRate();
        if (g.src.close) g.src.close();
        if (codes && codes.length) pick(codes, g.w, g.h);
      } catch (e) { /* keep scanning */ }
    }
    if (video.requestVideoFrameCallback && !document.hidden) video.requestVideoFrameCallback(() => loop());
    else setTimeout(loop, 16);
  }

  // Which camera code counts. A label can carry several codes (square code, EAN, LOT, serial barcode):
  //  - a 1D barcode must be read in two frames in a row (a single read can be wrong)
  //  - only the label nearest the centre is looked at
  //  - a full box code (square code with serial, back-label QR) is added at once
  //  - other codes wait a moment in case a fuller code on the same label is read; the best one is added
  //  - the remaining codes on that label stay quiet while they are in view
  const full = (p) => (p.kind === 'udi' && !!p.serial && !!p.gtin) || (p.kind === 'text' && !!p.serial);
  const isId = (p) => !!p.serial;                                    // a serial number identifies one box
  const grp = (p) => full(p) ? 0 : p.serial ? 1 : p.kind === 'udi' ? 2 : p.kind === 'product' ? 3 : 4;
  let win = null;                                                    // codes waiting: { c: Map, t0, timer }
  function readTwice(raw, now) {
    const t = reads.get(raw); reads.set(raw, now);
    if (reads.size > 300) for (const [k, v] of reads) if (now - v > 5000) reads.delete(k);
    return !!(t && now - t < 700);
  }
  function joinFrame(items) {                                        // both halves of a split GS1 label in view
    const A = items.filter((i) => { const g = gs1Part(i.raw, i.p); return g && g.gtin && !g.serial; });
    const B = items.filter((i) => { const g = gs1Part(i.raw, i.p); return g && g.serial && !g.gtin; });
    if (!A.length || !B.length) return items;
    const used = new Set(), out = [];
    A.forEach((a) => {
      let best = null, bd = Infinity;
      B.forEach((b) => { if (!used.has(b)) { const dd = Math.hypot(a.x - b.x, a.y - b.y); if (dd < bd) { bd = dd; best = b; } } });
      const raw = best ? a.raw + P.GS + best.raw : '', p = best ? P.parse(raw, a.fmt) : null;
      if (p && full(p)) { used.add(best); used.add(a); out.push({ raw, fmt: a.fmt, p, x: (a.x + best.x) / 2, y: (a.y + best.y) / 2, size: Math.max(a.size, best.size), parts: [a.raw, best.raw] }); }
    });
    return items.filter((i) => !used.has(i)).concat(out);
  }
  const trace = (...a) => { if (Array.isArray(window.__iolTrace)) window.__iolTrace.push([Date.now() % 100000].concat(a)); };
  function take(i) {
    trace('take', i.raw, i.fmt);
    const before = state.rows.length;
    handleRaw(i.raw, 'camera', i.fmt, i.parts);
    seen.set(i.raw, Date.now());
    if (!rowOfRaw(i.raw)) quiet.set(i.raw, Date.now());
    if (state.rows.length > before) holdUntil = Date.now() + (prefs.multi ? 0 : 250);   // short trigger-release
  }
  function endWait() {                                               // codes waiting were on the label just handled
    if (!win) return;
    clearTimeout(win.timer);
    const now = Date.now();
    win.c.forEach((i) => { if (!isId(i.p)) quiet.set(i.raw, now); });
    win = null;
  }
  function wait(t, now) {
    if (!win) win = { c: new Map(), t0: now, timer: 0 };
    if (win.c.has(t.raw)) { win.c.set(t.raw, t); return; }
    win.c.set(t.raw, t);
    clearTimeout(win.timer);                                         // up to 1.5 s while new codes keep appearing
    win.timer = setTimeout(decide, Math.max(50, Math.min(win.t0 + 1500, Math.max(win.t0 + 700, now + 400)) - now));
  }
  function decide() {
    const w2 = win; win = null;
    if (!w2) return;
    const c = [...w2.c.values()].sort((a, b) => grp(a.p) - grp(b.p) || a.d - b.d);
    take(c[0]);
    const now = Date.now();
    c.slice(1).forEach((i) => { if (!isId(i.p)) quiet.set(i.raw, now); });
  }
  function pick(codes, w, h) {
    const now = Date.now();
    let items = [];
    for (const c of codes) {
      const raw = String(c.rawValue || ''), fmt = c.format || '';
      if (!raw.trim()) continue;
      if (/[?&]desk=([A-HJ-NP-Z2-9]{8})\b/.test(raw)) {            // the PC desk QR
        const ls = seen.get(raw); seen.set(raw, now);
        if (!(ls && now - ls < 2500)) handleRaw(raw, 'camera');
        return;
      }
      if (P.LINEAR.includes(fmt) && (prefs.bars === false || !readTwice(raw, now))) continue;
      const p = P.parse(raw, fmt);
      if (p.kind === 'bad') continue;
      const b = c.boundingBox || { x: 0, y: 0, width: 0, height: 0 };
      items.push({ raw, fmt, p, x: b.x + b.width / 2, y: b.y + b.height / 2, size: Math.max(b.width, b.height) });
    }
    if (!items.length) return;
    items = joinFrame(items);
    items.forEach((i) => {
      i.d = Math.hypot(i.x - w / 2, i.y - h / 2);
      const ls = seen.get(i.raw);                                    // handled and in view ever since: held
      if (ls && now - ls < (isId(i.p) ? 2500 : 1500)) { seen.set(i.raw, now); i.held = true; }
      else if (ls) seen.delete(i.raw);                               // back in view after a while: counts as new
      const q = quiet.get(i.raw);
      if (q && now - q < 1500) { quiet.set(i.raw, now); i.held = true; }
    });
    if (seen.size > 400) for (const [k, t] of seen) if (now - t > 5000) seen.delete(k);
    if (quiet.size > 400) for (const [k, t] of quiet) if (now - t > 5000) quiet.delete(k);
    const before = state.rows.length;
    if (prefs.multi && items.some((i) => full(i.p))) {              // multi-box: every full box code in view
      items.sort((a, b) => a.d - b.d).forEach((i) => { if (full(i.p) && !i.held) take(i); });
      items.forEach((i) => { if (!full(i.p) && !i.held && !isId(i.p)) quiet.set(i.raw, now); });
      endWait();
    } else {
      const near = items.reduce((a, b) => (b.d < a.d ? b : a));     // the label nearest the centre
      const R = Math.max(0.3 * w, 1.6 * near.size);
      const label = items.filter((i) => Math.hypot(i.x - near.x, i.y - near.y) <= R);
      const t = label.slice().sort((a, b) => grp(a.p) - grp(b.p) || a.d - b.d)[0];
      trace('frame', items.map((i) => i.raw + (i.held ? ' held' : '')).join(' | '), 't=' + t.raw);
      if (t.held) {                                                  // aiming at a box already scanned
        label.forEach((i) => { if (i !== t && !i.held && !isId(i.p)) quiet.set(i.raw, now); });
        endWait();
      } else if (full(t.p)) {
        take(t);
        label.forEach((i) => { if (i !== t && !isId(i.p)) quiet.set(i.raw, now); });
        endWait();
      } else wait(t, now);
    }
    const added = state.rows.length - before;
    if (added > 1) {
      const fresh = state.rows.slice(before), warn = fresh.filter((r) => flagsOf(r).length);
      card(warn.length ? 'warn' : 'ok', 'Added ' + added + ' boxes (#' + (before + 1) + ' to #' + state.rows.length + ')' + (warn.length ? ', ' + warn.length + ' need a look' : ''), {
        code: fresh.map((r) => r.sn || r.raw).join(', '),
        note: warn.length ? warn.map((r) => (r.sn || r.raw) + ': ' + flagsOf(r).map((x) => FLAG_WORDS[x]).join(', ')).join('. ') : 'All read correctly.',
      });
    }
  }

  function applyMulti() {
    $('multiBtn').setAttribute('aria-pressed', String(!!prefs.multi));
    $('frame').classList.toggle('wide', !!prefs.multi);
    showRate();
  }
  $('multiBtn').onclick = () => {
    prefs.multi = !prefs.multi; savePrefs(); applyMulti();
    card('', prefs.multi ? 'Multi-box mode is on' : 'Single-box mode', {
      text: prefs.multi ? 'Every front-label code inside the big frame is added.' : 'Only the code nearest the centre is added.',
      note: prefs.multi ? 'Line up 2 to 4 boxes with the labels facing you. Each new box beeps.' : 'Aim at one label at a time.',
    });
  };
  applyMulti();
  $('startBtn').onclick = startCamera;
  function setPaused(p) {
    paused = p;
    $('pauseBtn').innerHTML = icon(p ? 'play' : 'pause') + '<span>' + (p ? 'Resume' : 'Pause') + '</span>';
    $('laser').style.display = p ? 'none' : '';
  }
  $('pauseBtn').onclick = () => { if (!running) { startCamera(); return; } setPaused(!paused); };
  let torchOn = false;
  $('torchBtn').onclick = () => {
    if (!track) return; torchOn = !torchOn;
    track.applyConstraints({ advanced: [{ torch: torchOn }] }).catch(() => {});
    $('torchBtn').setAttribute('aria-pressed', String(torchOn));
  };
  document.addEventListener('visibilitychange', syncCam);

  // ---------- manual / hardware scanner input ----------
  function submitManual() { const v = $('manual').value; $('manual').value = ''; handleRaw(v, 'manual'); }
  $('manual').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); submitManual(); } });
  $('addBtn').onclick = submitManual;

  // ---------- export ----------
  function fileName(a) {
    a = a || state;
    const d = new Date(a.started || Date.now()), pad = (n) => String(n).padStart(2, '0');
    const cust = (a.customer || 'Customer').replace(/[^A-Za-z0-9 _-]/g, '').trim().replace(/\s+/g, '_') || 'Customer';
    return 'IOL_Audit_' + cust + '_' + d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) + '.xlsx';
  }
  function buildXlsx(a) {
    a = a || state;
    const X = window.XLSX, wb = X.utils.book_new();
    const a1 = [['S.No', 'Scanned Content']];
    a.rows.forEach((r, i) => a1.push([i + 1, fullOf(r)]));
    const s1 = X.utils.aoa_to_sheet(a1); s1['!cols'] = [{ wch: 6 }, { wch: 75 }];
    X.utils.book_append_sheet(wb, s1, 'Audit');

    const a2 = [['S.No', 'Serial No', 'Power', 'Expiry', 'Status', 'LOT', 'UDI-DI (GTIN)', 'Mfg', 'Scan time', 'Scanned Content', 'Code type']];
    a.rows.forEach((r, i) => a2.push([i + 1, r.sn, r.powerText, r.exp, flagsOf(r).join(', ') || 'OK', r.lot, r.gtin, r.mfg, new Date(r.t).toLocaleString('en-IN'), fullOf(r), P.fmtName(r.fmt, r.kind)]));
    const s2 = X.utils.aoa_to_sheet(a2); s2['!cols'] = [6, 14, 9, 10, 18, 16, 17, 9, 22, 75, 14].map((w) => ({ wch: w }));
    X.utils.book_append_sheet(wb, s2, 'Details');

    const by = {};
    a.rows.forEach((r) => {
      const k = r.powerText || (r.kind === 'other' ? '(other code)' : '(no power)');
      by[k] = by[k] || { q: 0, e: 0, s: 0, p: r.power == null ? 999 : r.power };
      by[k].q++; const st = P.expiryStatus(r.exp); if (st === 'expired') by[k].e++; if (st === 'short') by[k].s++;
    });
    const a3 = [['Customer', a.customer || ''], ['Audit date', new Date(a.started || Date.now()).toLocaleDateString('en-IN')], ['Total boxes', a.rows.length], [], ['Power', 'Qty', 'Expired', 'Expiry ≤6 months']];
    Object.keys(by).sort((a, b) => by[a].p - by[b].p).forEach((k) => a3.push([k, by[k].q, by[k].e, by[k].s]));
    const s3 = X.utils.aoa_to_sheet(a3); s3['!cols'] = [{ wch: 14 }, { wch: 10 }, { wch: 9 }, { wch: 16 }];
    X.utils.book_append_sheet(wb, s3, 'Power Summary');
    return X.write(wb, { bookType: 'xlsx', type: 'array' });
  }
  const XMIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
  function abToB64(buf) {
    const u = new Uint8Array(buf); let s = '';
    for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode.apply(null, u.subarray(i, i + 0x8000));
    return btoa(s);
  }
  async function nativeShare(au) {
    const name = fileName(au);
    const w = await NP.Filesystem.writeFile({ path: name, data: abToB64(buildXlsx(au)), directory: 'CACHE' });
    await NP.Share.share({ title: name, text: 'IOL stock audit, ' + (au.customer || 'customer') + ', ' + plural(au.rows.length, 'box', 'boxes'), files: [w.uri], dialogTitle: 'Save or send the Excel file' });
  }
  function downloadAudit(au) {
    au = au || state;
    if (!au.rows.length) { snack('Nothing scanned yet. Scan some boxes first.'); return; }
    if (NATIVE && NP.Filesystem && NP.Share) { nativeShare(au).catch((e) => { if (!/cancel/i.test(String(e && e.message))) snack('Could not export: ' + (e.message || e), 6000); }); return; }
    const blob = new Blob([buildXlsx(au)], { type: XMIME });
    const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = fileName(au);
    document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  }
  async function shareAudit(au) {
    au = au || state;
    if (!au.rows.length) { snack('Nothing scanned yet. Scan some boxes first.'); return; }
    if (NATIVE && NP.Filesystem && NP.Share) { downloadAudit(au); return; }
    const file = new File([buildXlsx(au)], fileName(au), { type: XMIME });
    if (navigator.canShare && navigator.canShare({ files: [file] })) {
      try { await navigator.share({ files: [file], title: fileName(au), text: 'IOL stock audit, ' + (au.customer || 'customer') + ', ' + plural(au.rows.length, 'box', 'boxes') }); } catch (e) {}
    } else downloadAudit(au);
  }
  $('exportBtn').onclick = () => downloadAudit();
  $('shareBtn').onclick = () => shareAudit();
  $('shareBtn2').onclick = () => shareAudit();
  if (NATIVE) {                                         // in the app one button opens Android's save/send sheet
    $('exportBtn').innerHTML = icon('share') + 'Save or send Excel';
    $('shareBtn2').hidden = true;
    $('exportBtn').parentElement.style.gridTemplateColumns = '1fr';
  }

  // ---------- desktop sync (Google Sheet) ----------
  const SQ = 'iolAudit.syncQ';
  if (!prefs.dev) { prefs.dev = 'd' + Math.random().toString(36).slice(2, 10); savePrefs(); }
  let syncQ = load(SQ, { ops: [] }).ops, syncBusy = false, syncErr = '', syncLast = 0, syncSoonT = null;
  const RELAY = 'https://script.google.com/macros/s/AKfycbyUxhquwkHbpurx-kWqmX97RE0Jdden2sprOjqGrY5SWRzFkJyEIYRPvlWzVTNAi5-7/exec';
  const syncOn = () => !!(prefs.desk || (prefs.syncUrl && prefs.syncKey)) && prefs.syncOn !== false;
  const destOf = () => prefs.desk ? { desk: prefs.desk } : { url: prefs.syncUrl, k: prefs.syncKey };
  const destId = (d) => d.desk ? 'desk:' + d.desk : 'sheet:' + d.url;
  const deskLabel = (c) => c.slice(0, 4) + '-' + c.slice(4);
  const saveQ = () => { try { localStorage.setItem(SQ, JSON.stringify({ ops: syncQ })); } catch (e) {} };
  const sigOf = (r) => JSON.stringify([fullOf(r), r.sn || '', r.powerText || '', r.exp || '', flagsOf(r).join(', ') || 'OK', r.lot || '', r.gtin || '']);
  const rowMsg = (r) => ({ full: fullOf(r), sn: r.sn || '', power: r.powerText || '', exp: r.exp || '', status: flagsOf(r).join(', ') || 'OK', lot: r.lot || '', gtin: r.gtin || '', t: r.t });
  function auditInfo() { return { id: state.id, name: state.customer || 'Untitled audit', started: state.started }; }

  // Compare the open audit with what the desktop already has; queue only the differences
  function syncDiff() {
    if (!syncOn()) return;
    // wait for the customer name (it names the desktop tab), and don't send a half-typed name
    if (!state.customer || document.activeElement === $('customer')) { linkUI(); return; }
    const dest = destOf(), did = destId(dest);
    if (state.syncDest !== did) { state.syncKeys = {}; state.syncDest = did; }   // new desk/sheet: send the whole audit there
    const keys = state.syncKeys || (state.syncKeys = {}), au = auditInfo(), seenIds = {};
    let n = 0;
    state.rows.forEach((r) => {
      if (!r.id) r.id = rid();
      seenIds[r.id] = 1;
      const sig = sigOf(r), key = r.sn || fullOf(r), rec = keys[r.id];
      if (!rec) { syncQ.push({ dest, type: 'add', rid: r.id, audit: au, row: rowMsg(r) }); n++; }
      else if (rec.sig !== sig) { syncQ.push({ dest, type: 'update', rid: r.id, oldKey: rec.key, audit: au, row: rowMsg(r) }); n++; }
      else return;
      keys[r.id] = { key, sig };
    });
    Object.keys(keys).forEach((id) => { if (!seenIds[id]) { syncQ.push({ dest, type: 'delete', rid: id, oldKey: keys[id].key, audit: au }); delete keys[id]; n++; } });
    if (n) {
      try { localStorage.setItem(KEY, JSON.stringify(state)); } catch (e) {}
      saveQ(); linkUI(); syncFlush();
    }
  }
  window.__syncSoon = () => { clearTimeout(syncSoonT); syncSoonT = setTimeout(syncDiff, 250); };

  async function syncFlush() {
    if (syncBusy || !syncOn() || !syncQ.length || navigator.onLine === false) { linkUI(); return; }
    syncBusy = true; linkUI();
    const d0 = syncQ[0].dest || destOf(), id0 = destId(d0);
    let n = 0; while (n < syncQ.length && n < 40 && destId(syncQ[n].dest || d0) === id0) n++;
    const batch = syncQ.slice(0, n);
    const ops = batch.map((o) => { const c = Object.assign({}, o, { by: prefs.syncName || '', dev: prefs.dev }); delete c.dest; return c; });
    try {
      const res = await fetch(d0.desk ? RELAY : d0.url, {
        method: 'POST', redirect: 'follow', headers: { 'Content-Type': 'text/plain;charset=utf-8' },
        body: JSON.stringify(d0.desk ? { desk: d0.desk, ops } : { k: d0.k, ops }),
      });
      const j = await res.json();
      if (!j.ok) throw new Error(j.error || 'desktop sheet refused');
      syncQ.splice(0, batch.length); saveQ();
      syncErr = ''; syncLast = Date.now();
      (j.results || []).forEach((r, i) => { if (r && r.dup) dupFromDesktop(batch[i], r); });
    } catch (e) {
      syncErr = e.message === 'wrong key' ? 'Wrong key. Check the Google Sheet settings.' : e.message === 'bad desk code' ? 'Desk code not found. Scan the QR code on the PC again.' : 'Not sent yet (' + (navigator.onLine === false ? 'offline' : (e.message || 'network')) + '). Will retry.';
    }
    syncBusy = false; linkUI();
    if (syncQ.length && !syncErr) setTimeout(syncFlush, 50);
  }
  // Another phone already scanned this box into the same desktop sheet
  function dupFromDesktop(op, r) {
    if (op.audit.id !== state.id) return;
    const i = state.rows.findIndex((x) => x.id === op.rid);
    if (i < 0) return;
    const row = state.rows.splice(i, 1)[0];
    if (state.syncKeys) delete state.syncKeys[op.rid];
    save(); render(); fb('dup');
    card('dup', 'Already scanned by ' + (r.by || 'another phone') + ' (#' + r.sno + ' on the PC)', { facts: row, code: fullOf(row), note: 'Removed from this phone. Keep this box aside.' });
  }
  setInterval(() => { if (syncQ.length) syncFlush(); }, 5000);
  window.addEventListener('online', () => syncFlush());

  // Status of the PC links: pills on the Scan screen, a dot on the PC tab, text on the PC screen
  function linkUI() {
    const needName = !!(syncOn() && !state.customer && state.rows.length);
    $('customer').classList.toggle('needname', needName);
    $('customer').placeholder = needName ? 'Type the customer name to send' : 'Hospital or clinic name';
    const pills = [];
    if (syncOn()) {
      const where = prefs.desk ? 'PC desk ' + deskLabel(prefs.desk) : 'the Google Sheet';
      pills.push(needName ? { st: 'wait', act: 'name', txt: plural(state.rows.length, 'scan waits', 'scans wait') + '. Type the customer name to send.' } :
        syncErr ? { st: 'err', txt: 'Not sent to ' + where + ' yet. Will retry.' } :
        syncQ.length ? { st: 'wait', txt: 'Sending ' + syncQ.length + ' to ' + where + '…' } :
        { st: 'ok', txt: 'Sending scans to ' + where });
      $('syncStatus').className = 'status ' + (needName || syncQ.length ? 'wait' : syncErr ? 'err' : 'ok');
      $('syncStatus').textContent = needName ? plural(state.rows.length, 'scan is', 'scans are') + ' waiting. Type the customer name on the Scan screen to send them.' :
        !state.customer ? 'Connected. Type the customer name on the Scan screen, then scan.' :
        syncErr ? syncErr + (syncQ.length ? ' ' + syncQ.length + ' waiting.' : '') :
        syncQ.length ? 'Sending ' + syncQ.length + '…' :
        'All scans are on the PC.' + (syncLast ? ' Last sent at ' + new Date(syncLast).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' }) + '.' : '');
    } else { $('syncStatus').className = 'status'; $('syncStatus').textContent = 'Not connected.'; }
    if (KB && prefs.kb) {
      const host = kbState.hostName || 'the PC';
      pills.push(!kbState.connected ? { st: 'err', txt: 'PC keyboard not connected. Open PC to connect.' } :
        kbPending ? { st: 'wait', txt: 'Typing on ' + host + ' (' + kbPending + ' left)…' } : { st: 'ok', txt: 'Typing each box into ' + host });
    }
    const box = $('links'); box.innerHTML = '';
    pills.forEach((p) => {
      const el = document.createElement(p.act === 'name' ? 'button' : 'a');
      el.className = 'pill ' + p.st;
      if (p.act === 'name') { el.type = 'button'; el.onclick = () => $('customer').focus(); }
      else { el.href = '#pc'; el.dataset.v = 'pc'; }
      el.innerHTML = '<span class="dot" aria-hidden="true"></span><span></span>';
      el.lastChild.textContent = p.txt;
      box.appendChild(el);
    });
    const worst = pills.some((p) => p.st === 'err') ? 'err' : pills.some((p) => p.st === 'wait') ? 'wait' : pills.length ? 'ok' : '';
    $('pcDot').hidden = !worst; $('pcDot').className = 'ndot ' + worst;
    $('pcDotTxt').textContent = worst ? (worst === 'ok' ? ', connected' : worst === 'wait' ? ', waiting' : ', needs attention') : '';
  }
  function pairDesk(c) {
    const same = prefs.desk === c && prefs.syncOn !== false;
    prefs.desk = c; prefs.syncOn = true; savePrefs();
    fb('ok');
    if (same) { card('ok', 'Already connected to desk ' + deskLabel(c), { text: 'Scan boxes and they appear on the PC.' }); return; }
    syncErr = ''; linkUI(); fillPc();
    card('ok', 'Connected to desk ' + deskLabel(c), { text: state.customer ? 'Scan boxes and they appear on the PC in a few seconds.' : 'Type the customer name at the top, then scan boxes.' });
    if (!prefs.syncName) { $('nName').value = ''; if (!document.querySelector('dialog[open]')) $('nameDlg').showModal(); }
    else if (!state.customer) $('customer').focus();
    setTimeout(() => { syncDiff(); syncFlush(); }, 300);
  }
  $('nameDlg').addEventListener('close', () => {
    const v = $('nameDlg').returnValue; $('nameDlg').returnValue = '';
    if (v === 'save' && $('nName').value.trim()) { prefs.syncName = $('nName').value.trim(); savePrefs(); $('myName').value = prefs.syncName; }
    if (!state.customer) setTimeout(() => $('customer').focus(), 50);
  });
  function fillPc() {
    $('deskOn').hidden = !prefs.desk; $('deskOff').hidden = !!prefs.desk;
    if (prefs.desk) $('deskCode').textContent = deskLabel(prefs.desk);
    $('sUrl').value = prefs.syncUrl || ''; $('sKey').value = prefs.syncKey || ''; $('myName').value = prefs.syncName || '';
    $('sOn').checked = prefs.syncOn !== false;
    $('sExcel').value = prefs.syncUrl && prefs.syncKey ? prefs.syncUrl + '?k=' + encodeURIComponent(prefs.syncKey) + '&csv=latest' : '';
    linkUI(); kbRefresh();
  }
  $('deskDisc').onclick = () => { prefs.desk = ''; savePrefs(); fillPc(); snack('Disconnected from the PC desk'); };
  $('myName').addEventListener('change', () => { prefs.syncName = $('myName').value.trim(); savePrefs(); });
  $('sSave').onclick = async () => {
    const url = $('sUrl').value.trim(), key = $('sKey').value.trim();
    if (url && !/^https:\/\/script\.google(usercontent)?\.com\//.test(url)) { $('syncStatus').className = 'status err'; $('syncStatus').textContent = 'The link must start with https://script.google.com/'; return; }
    prefs.syncUrl = url; prefs.syncKey = key; prefs.syncName = $('myName').value.trim(); prefs.syncOn = $('sOn').checked; savePrefs();
    syncErr = '';
    fillPc();
    if (!syncOn() || !url) { linkUI(); syncFlush(); return; }   // no sheet link entered: nothing to test
    $('syncStatus').className = 'status wait'; $('syncStatus').textContent = 'Testing the connection…';
    try {
      const j = await (await fetch(url + '?k=' + encodeURIComponent(key), { redirect: 'follow' })).json();
      if (!j.ok) throw new Error('wrong key');
      syncErr = ''; $('syncStatus').className = 'status ok'; $('syncStatus').textContent = 'Connected to "' + j.sheet + '". Sending this audit…';
      syncDiff(); syncFlush();
    } catch (e) { syncErr = 'Could not connect: ' + (e.message === 'wrong key' ? 'wrong key.' : 'check the link.'); linkUI(); }
  };
  $('sResend').onclick = () => { if (!syncOn()) return; state.syncKeys = {}; syncDiff(); snack('Sending this audit again. The sheet skips boxes it already has.'); };
  $('sCopyXl').onclick = async () => { try { await navigator.clipboard.writeText($('sExcel').value); $('sCopyXl').textContent = 'Copied'; } catch (e) { $('sExcel').select(); } };
  $('sShare').onclick = async () => {
    if (!prefs.syncUrl || !prefs.syncKey) { $('syncStatus').className = 'status err'; $('syncStatus').textContent = 'Save the link and key first.'; return; }
    const link = location.origin + location.pathname + '?setup=' + encodeURIComponent(btoa(JSON.stringify({ u: prefs.syncUrl, k: prefs.syncKey })));
    const text = 'IOL Scanner: tap to connect your phone to our desktop sheet: ' + link;
    if (navigator.share) { try { await navigator.share({ title: 'IOL Scanner desktop sync', text }); return; } catch (e) {} }
    try { await navigator.clipboard.writeText(link); $('sShare').textContent = 'Link copied'; } catch (e) { prompt('Copy this link', link); }
  };
  (function () {
    const m = location.search.match(/[?&]desk=([A-HJ-NP-Z2-9]{8})\b/);
    if (!m) return;
    history.replaceState(null, '', location.pathname);
    setTimeout(() => pairDesk(m[1]), 500);
  })();
  // Setup link from a colleague: ?setup=...
  (function () {
    const m = location.search.match(/[?&]setup=([^&]+)/);
    if (!m) return;
    try {
      const c = JSON.parse(atob(decodeURIComponent(m[1])));
      if (c.u && c.k) { prefs.syncUrl = c.u; prefs.syncKey = c.k; prefs.syncOn = true; savePrefs(); }
    } catch (e) {}
    history.replaceState(null, '', location.pathname);
    setTimeout(() => { go('pc'); document.querySelector('details.adv').open = true; $('myName').focus(); $('syncStatus').textContent = 'Desktop link added. Type your name and tap Save and test.'; }, 400);
  })();

  // ---------- Bluetooth keyboard mode (APK only): phone acts like a Bluetooth barcode scanner ----------
  const KB = NP.BtKeyboard;
  let kbState = {}, kbPending = 0;
  const KB_SPEED = { fast: 20, normal: 40, safe: 70, vsafe: 120 };   // ms per character
  const kbCharMs = () => KB_SPEED[prefs.kbSpeed] || KB_SPEED.normal;
  function kbSend(text) {
    kbPending++; kbBadge();
    return KB.type({ text, enter: prefs.kbEnter !== false, charMs: kbCharMs() })
      .finally(() => { kbPending = Math.max(0, kbPending - 1); kbBadge(); });
  }
  function kbText(raw) { return String(raw || '').replace(/[\x00-\x1f\x7f]+/g, '').trim(); }   // exact code text; the invisible GS separator is not typed
  function kbTypeRow(raw) {
    if (!KB || !prefs.kb) return;
    if (!kbState.connected) { setTimeout(() => card('warn', 'Not typed: the PC is not connected', { code: kbText(raw), note: 'Open PC to reconnect. The box is saved on this phone.' }), 50); return; }
    kbSend(kbText(raw)).catch((e) => card('warn', 'Not typed on the PC', { code: kbText(raw), note: e.message || String(e) }));
  }
  function kbBadge() {
    $('kbCard').hidden = !KB; $('kbWeb').hidden = NATIVE;
    linkUI();
    if (!KB) return;
    const on = !!prefs.kb;
    $('kbOff').hidden = on; $('kbOnBox').hidden = !on;
    $('kbStatus').className = 'status ' + (!on ? '' : kbState.connected ? 'ok' : 'wait');
    $('kbStatus').textContent = !on ? 'Keyboard mode is off.' :
      !kbState.bluetoothOn ? 'Turn on Bluetooth on this phone.' :
      !kbState.registered ? 'Starting…' :
      kbState.connected ? 'Connected to ' + (kbState.hostName || 'the PC') + '. Put the cursor in Excel or your billing software and scan.' : 'Waiting for a PC. Pair or connect below.';
    $('kbConnected').hidden = !kbState.connected; $('kbPair').hidden = !!kbState.connected;
    $('kbPhone').textContent = kbState.phoneName || 'this phone';
    $('kbEnter').checked = prefs.kbEnter !== false;
    $('kbSpeed').value = prefs.kbSpeed || 'normal';
    const list = $('kbBonded'); list.innerHTML = '';
    (kbState.bonded || []).forEach((d) => {
      const b2 = document.createElement('button'); b2.type = 'button'; b2.className = 'btn';
      b2.textContent = 'Connect to ' + d.name + (d.address === kbState.lastHost ? ' (last used)' : '');
      b2.onclick = async () => { $('kbStatus').textContent = 'Connecting to ' + d.name + '…'; try { await KB.connect({ address: d.address }); } catch (e) { $('kbStatus').textContent = e.message || String(e); } };
      list.appendChild(b2);
    });
    if (!(kbState.bonded || []).length) list.innerHTML = '<p class="meta" style="margin:0">No paired PCs yet.</p>';
  }
  async function kbRefresh() { if (!KB) { kbBadge(); return; } try { kbState = await KB.status(); } catch (e) {} kbBadge(); }
  async function kbStart() {
    try { kbState = await KB.start(); } catch (e) { $('kbStatus').textContent = e.message || String(e); }
    kbBadge();
  }
  if (KB) {
    KB.addListener('state', (st) => {
      const was = kbState.connected; kbState = st; kbBadge();
      if (st.connected && !was) { fb('ok'); card('ok', 'Connected to ' + (st.hostName || 'the PC') + ' as a keyboard', { text: 'Put the cursor in Excel and scan. Each new box is typed there.' }); }
      if (!st.connected && was && prefs.kb) card('warn', 'PC keyboard disconnected', { text: st.hostName || '', note: 'Scans are still saved on this phone. Open PC to reconnect.' });
    });
    $('kbTurnOn').onclick = async () => { prefs.kb = true; savePrefs(); kbBadge(); await kbStart(); };
    $('kbTurnOff').onclick = async () => { prefs.kb = false; savePrefs(); try { await KB.disconnect(); } catch (e) {} kbBadge(); };
    $('kbVisible').onclick = async () => { try { await KB.discoverable(); } catch (e) { $('kbStatus').textContent = e.message || String(e); } };
    // A fixed test line: if anything is missing or changed on the PC, choose a slower speed
    $('kbTest').onclick = () => kbSend('IOL TEST 0123456789 ABCDEFGHIJKLMNOPQRSTUVWXYZ 0123456789 HC26F01501900 2030/06 END').catch((e) => { $('kbStatus').textContent = e.message || String(e); });
    $('kbSpeed').onchange = () => { prefs.kbSpeed = $('kbSpeed').value; savePrefs(); };
    $('kbDisc').onclick = async () => { try { await KB.disconnect(); } catch (e) {} kbRefresh(); };
    $('kbEnter').onchange = () => { prefs.kbEnter = $('kbEnter').checked; savePrefs(); };
    (async () => {                      // reconnect to the last PC when the app opens
      await kbRefresh();
      if (prefs.kb && kbState.permission && kbState.bluetoothOn) kbStart();
    })();
  }
  kbBadge();

  // ---------- undo ----------
  $('undoBtn').onclick = async () => {
    const r = state.rows[state.rows.length - 1];
    if (!r) { snack('Nothing to undo yet.'); return; }
    const n = state.rows.length;
    if (!await ask('Remove the last box, #' + n + '?', r.sn ? 'Serial ' + r.sn : fullOf(r), 'Remove', true)) return;
    if (state.rows[state.rows.length - 1] !== r) return;
    state.rows.pop(); save(); render(); card('', 'Removed #' + n, { code: r.sn || r.raw });
  };

  // ---------- saved audits ----------
  async function openAudit(a, msg, dest) {
    syncDiff();
    await flushLib();
    state = a; filter = 'all'; $('search').value = '';
    resetScanMemory();
    $('customer').value = state.customer || '';
    save(); render();
    card('', (msg || 'Opened') + ' ' + (state.customer || 'Untitled audit'), { text: plural(state.rows.length, 'box', 'boxes') + ' in this audit.', note: 'Scan to add more boxes to it.' });
    go(dest || 'boxes');
    if (dest !== 'scan') snack((msg || 'Opened') + ' ' + (state.customer || 'Untitled audit'));
    setTimeout(nextPowerAsk, 300);
  }
  async function newAudit() {
    if (state.rows.length || state.customer) await openAudit(blankAudit(), 'New audit', 'scan');
    else go('scan');
    card('', 'New audit', { text: 'Type the customer name, then scan.', note: 'Your earlier audits are saved in Audits.' });
    setTimeout(() => $('customer').focus(), 150);
  }
  async function openLib() {
    await flushLib();
    renderLib();
    try {
      const e = await navigator.storage.estimate();
      $('libInfo').textContent = 'Saved on this phone. Works offline. ' + (e.usage / 1048576).toFixed(1) + ' MB used.';
    } catch (err) { $('libInfo').textContent = 'Saved on this phone. Works offline.'; }
  }
  async function renderLib() {
    const ul = $('libList');
    let all = [];
    try { all = hasLib ? await IOLStore.all() : [state]; } catch (e) { all = [state]; }
    if (!all.some((a) => a.id === state.id)) all.push(state);
    all = all.map((a) => a.id === state.id ? state : a);              // the open audit may be newer than its saved copy
    const q = $('libSearch').value.trim().toLowerCase();
    all = all.filter((a) => a.rows.length || a.customer || a.id === state.id)
      .filter((a) => !q || (a.customer || 'untitled').toLowerCase().includes(q) || a.rows.some((r) => (r.sn || '').includes(q)))
      .sort((a, b) => (b.updated || b.started) - (a.updated || a.started));
    ul.innerHTML = all.length ? '' : '<li class="empty">No saved audits match.</li>';
    all.forEach((a) => {
      const cur = a.id === state.id, name = a.customer || 'Untitled audit';
      const nExp = a.rows.filter((r) => P.expiryStatus(r.exp) === 'expired').length;
      const li = document.createElement('li'); li.className = 'aud';
      li.innerHTML = '<button type="button" class="ainfo"><span class="aname"><span></span>' + (cur ? '<span class="now">Open now</span>' : '') + '</span><span class="ameta"></span><span class="adate"></span></button>' +
        '<div class="abtns"><button type="button" class="btn sm" data-a="open"></button>' +
        '<button type="button" class="btn sm" data-a="xl">' + icon(NATIVE ? 'share' : 'download') + 'Excel</button>' +
        '<button type="button" class="btn sm danger" data-a="del">' + icon('trash') + 'Delete</button></div>';
      li.querySelector('.aname span').textContent = name;
      li.querySelector('.ameta').textContent = plural(a.rows.length, 'box', 'boxes') + (nExp ? ', ' + nExp + ' expired' : '');
      li.querySelector('.adate').textContent = 'Started ' + fmtDate(a.started) + (a.updated && a.updated - a.started > 60000 ? '. Changed ' + fmtDate(a.updated) : '');
      li.querySelector('[data-a=open]').textContent = cur ? 'Continue' : 'Open';
      li.querySelector('[data-a=open]').setAttribute('aria-label', (cur ? 'Continue ' : 'Open ') + name);
      li.querySelector('[data-a=xl]').setAttribute('aria-label', 'Excel file of ' + name);
      li.querySelector('[data-a=del]').setAttribute('aria-label', 'Delete ' + name);
      const open = () => cur ? go('boxes') : openAudit(a);
      li.querySelector('[data-a=open]').onclick = open;
      li.querySelector('.ainfo').onclick = open;
      li.querySelector('[data-a=xl]').onclick = () => downloadAudit(a);
      li.querySelector('[data-a=del]').onclick = async () => {
        if (!await ask('Delete "' + name + '"?', plural(a.rows.length, 'box', 'boxes') + ' will be removed from this phone. This cannot be undone, so download the Excel file first if you need it.', 'Delete', true)) return;
        try { if (hasLib) await IOLStore.del(a.id); } catch (e) {}
        if (cur) { state = blankAudit(); $('customer').value = ''; save(); await flushLib(); render(); card('idle', 'Ready to scan', { text: 'Type the customer name, then scan.' }); }
        renderLib(); snack('Deleted ' + name);
      };
      ul.appendChild(li);
    });
  }
  $('libNew').onclick = newAudit;
  $('libSearch').addEventListener('input', renderLib);

  // ---------- import an exported Excel back as an audit ----------
  $('libImport').onclick = () => $('importFile').click();
  $('importFile').addEventListener('change', async () => {
    const f = $('importFile').files[0]; $('importFile').value = '';
    if (!f) return;
    try {
      const wb = XLSX.read(await f.arrayBuffer(), { type: 'array' });
      const name = wb.SheetNames.find((n) => /details/i.test(n)) || wb.SheetNames.find((n) => /audit/i.test(n)) || wb.SheetNames[0];
      const aoa = XLSX.utils.sheet_to_json(wb.Sheets[name], { header: 1, raw: false, defval: '' });
      const head = (aoa[0] || []).map((h) => String(h).toLowerCase());
      const col = (re) => head.findIndex((h) => re.test(h));
      const cFull = col(/scanned content/), cSn = col(/serial/), cPow = col(/^power/), cExp = col(/^expiry/);
      const a = blankAudit();
      let cust = f.name.replace(/\.(xlsx|xls|csv)$/i, '').replace(/^IOL_Audit_/, '').replace(/_\d{4}-\d{2}-\d{2}$/, '').replace(/_/g, ' ');
      const ps = wb.Sheets['Power Summary'];
      if (ps && ps.B1 && ps.B1.v) cust = String(ps.B1.v);
      a.customer = cust + ' (imported)';
      const seenK = new Set();
      aoa.slice(1).forEach((row) => {
        const full = cFull >= 0 ? String(row[cFull] || '').trim() : '';
        let r = full ? P.parse(full) : null;
        if (!r || r.kind === 'unknown') {
          const sn = cSn >= 0 ? String(row[cSn] || '').trim() : '';
          if (!sn && !full) return;
          r = { kind: full ? 'other' : 'serial', raw: full || sn, serial: sn, power: null, powerText: '', expiry: '', lot: '', gtin: '', mfg: '' };
        }
        if (cSn >= 0 && row[cSn]) r.serial = String(row[cSn]).trim();
        if (cPow >= 0 && row[cPow]) { const pm = String(row[cPow]).match(/[+-]?\d{1,2}(?:\.\d{1,2})?/); if (pm) { r.power = parseFloat(pm[0]); r.powerText = P.fmtPower(r.power); } }
        if (cExp >= 0 && row[cExp]) r.expiry = String(row[cExp]).trim();
        const key = r.serial || r.raw; if (seenK.has(key)) return; seenK.add(key);
        a.rows.push({ id: rid(), full: P.fullContent(r.raw), sn: r.serial, power: r.power, powerText: r.powerText, exp: r.expiry, lot: r.lot, gtin: r.gtin, mfg: r.mfg, raw: r.raw, kind: r.kind === 'unknown' ? 'other' : r.kind, t: Date.now() });
      });
      if (!a.rows.length) { snack('No IOL rows found in ' + f.name, 6000); return; }
      a.rows.forEach((r) => { if (r.gtin && r.power != null && gmap[r.gtin] == null) gmap[r.gtin] = r.power; });
      saveGmap();
      await openAudit(a, 'Imported');
    } catch (e) { snack('Could not read this file: ' + (e.message || e), 6000); }
  });

  // ---------- power summary ----------
  $('sumBtn').onclick = () => {
    const by = {};
    state.rows.forEach((r) => {
      const k = r.powerText || (r.kind === 'other' ? 'Other code' : 'No power');
      by[k] = by[k] || { q: 0, e: 0, s: 0, p: r.power == null ? 999 : r.power };
      by[k].q++; const st = P.expiryStatus(r.exp); if (st === 'expired') by[k].e++; if (st === 'short') by[k].s++;
    });
    const keys = Object.keys(by).sort((a, b) => by[a].p - by[b].p);
    $('sumTitle').textContent = (state.customer || 'Untitled audit') + ', ' + plural(state.rows.length, 'box', 'boxes');
    $('sumBody').innerHTML = keys.length ? keys.map((k) => '<tr data-k="' + esc(k) + '"><td>' + esc(k) + '</td><td>' + by[k].q + '</td><td class="' + (by[k].e ? 'bad' : '') + '">' + by[k].e + '</td><td class="' + (by[k].s ? 'warn' : '') + '">' + by[k].s + '</td></tr>').join('') : '<tr><td colspan="4">No boxes yet</td></tr>';
    $('sumBody').querySelectorAll('tr[data-k]').forEach((tr) => {
      tr.onclick = () => {
        $('sumDlg').close(); filter = 'all';
        $('search').value = tr.dataset.k.startsWith('+') || tr.dataset.k.startsWith('-') ? tr.dataset.k.replace('D', '') : '';
        render();
      };
    });
    $('sumDlg').showModal();
  };
  $('sumDlg').addEventListener('close', () => { $('sumDlg').returnValue = ''; });
  $('search').addEventListener('input', render);

  // ---------- settings ----------
  $('barsSw').checked = prefs.bars !== false;
  $('barsSw').addEventListener('change', () => {
    prefs.bars = $('barsSw').checked; savePrefs();
    detector = null;                                    // the reader is made again with the new list of code types
    if (running) { stopCamera(); syncCam(); }
    snack(prefs.bars ? 'Barcodes are read too' : 'Only square codes and QR codes are read');
  });
  $('soundSw').checked = prefs.sound !== false;
  $('soundSw').addEventListener('change', () => { prefs.sound = $('soundSw').checked; savePrefs(); if (prefs.sound) tone(2700, 80); });
  $('appVer').textContent = NATIVE ? 'IOL Scanner Android app, version ' + APP_VERSION + '.' : 'IOL Scanner web app. It updates itself when the phone is online.';
  $('customer').value = state.customer || '';
  $('customer').addEventListener('input', () => { state.customer = $('customer').value; save(); render(); });
  $('customer').addEventListener('blur', () => { if (window.__syncSoon) window.__syncSoon(); });
  $('customer').addEventListener('keydown', (e) => { if (e.key === 'Enter') $('customer').blur(); });

  Object.keys(gmap).forEach(applyGmap);
  render();
  if (state.rows.length) {
    const r = state.rows[state.rows.length - 1];
    card('', 'Continuing ' + (state.customer || 'this audit'), { facts: r, code: fullOf(r), note: 'Box #' + state.rows.length + ' was the last one scanned. Start scanning to add more.' });
  }
  if (hasLib) {
    (async () => {
      try {
        let h = []; try { h = JSON.parse(localStorage.getItem(HIST) || '[]'); } catch (e) {}
        for (const a of h) { if (!a.id) a.id = newId(); if (!a.updated) a.updated = a.started; await IOLStore.put(a); }
        localStorage.removeItem(HIST);
        await IOLStore.put(state);
        if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
      } catch (e) {}
    })();
  }
  document.addEventListener('visibilitychange', () => { if (document.hidden) flushLib(); });
  setTimeout(nextPowerAsk, 300);
  setTimeout(() => { syncDiff(); syncFlush(); }, 800);
  if (!NATIVE && 'serviceWorker' in navigator && location.protocol === 'https:') {
    const hadCtrl = !!navigator.serviceWorker.controller;
    navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' }).then((reg) => reg.update()).catch(() => {});
    navigator.serviceWorker.addEventListener('controllerchange', () => { if (hadCtrl && !running) location.reload(); });
  }
  window.__iol = { kbText, NATIVE, syncQ: () => syncQ, syncFlush, cropRect, detect: (x) => detector.detect(x), openLib, renderLib, flushLib, gmap: () => gmap, handleRaw, state: () => state, buildXlsx, go, view: () => view }; // for testing
})();
