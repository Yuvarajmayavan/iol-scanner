/* IOL Stock Scanner — continuous camera scanning like a handheld scanner */
(function () {
  'use strict';
  const P = window.IOLParser;
  // Running inside the Android app (APK)?
  const NATIVE = !!(window.Capacitor && window.Capacitor.isNativePlatform && window.Capacitor.isNativePlatform());
  const NP = NATIVE ? (window.Capacitor.Plugins || {}) : {};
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
  let libTimer = null;
  function flushLib() {
    clearTimeout(libTimer); libTimer = null;
    if (hasLib) return IOLStore.put(state).catch(() => toastStatus('warn', 'COULD NOT SAVE TO LIBRARY', 'Export to Excel now', ''));
    return Promise.resolve();
  }
  function save() {
    state.updated = Date.now();
    try { localStorage.setItem(KEY, JSON.stringify(state)); } catch (e) { toastStatus('warn', 'STORAGE FULL', 'Export now — phone storage could not save', ''); }
    clearTimeout(libTimer); libTimer = setTimeout(flushLib, 400);
    if (window.__syncSoon) window.__syncSoon();
  }
  function savePrefs() { try { localStorage.setItem(PREF, JSON.stringify(prefs)); } catch (e) {} }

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
  function toastStatus(cls, status, big, sub) {
    const el = $('last'); el.className = cls;
    el.innerHTML = '<div class="status"></div><div class="big"></div><div class="sub"></div>';
    el.querySelector('.status').textContent = status;
    el.querySelector('.big').textContent = big;
    el.querySelector('.sub').textContent = sub;
  }

  // ---------- rows ----------
  const content = (r) => [r.sn, r.powerText, r.exp].filter(Boolean).join(', ');
  const fullOf = (r) => r.full || P.fullContent(r.raw);
  const incomplete = (r) => !r.powerText || !r.exp;
  function flagsOf(r) {
    const f = [], st = P.expiryStatus(r.exp);
    if (st === 'expired') f.push('EXPIRED'); else if (st === 'short') f.push('SHORT EXPIRY');
    if (r.kind === 'udi' && !r.sn) f.push('NO SERIAL');
    else if (r.kind === 'udi' && !r.powerText) f.push('NO POWER');
    return f;
  }

  let lastUnknownAt = 0;
  const seen = new Map();   // code -> last time the camera saw it (a code still in view is not re-added)
  const addTimes = [];      // for the scans/min counter
  const pendingSerial = new Map();

  function handleRaw(raw, source) {
    raw = String(raw || '');
    if (!raw.trim()) return;
    const now = Date.now();
    if (source === 'camera') {
      const ls = seen.get(raw); seen.set(raw, now);
      if (seen.size > 400) for (const [k, t] of seen) if (now - t > 5000) seen.delete(k);
      if (ls && now - ls < 2500) return;                              // same code still in view
    }
    const dm = raw.match(/[?&]desk=([A-HJ-NP-Z2-9]{8})\b/);
    if (dm) { pairDesk(dm[1]); return; }                              // the PC desk QR, not a lens box
    const r = P.parse(raw);
    if (r.kind === 'bad') {                                           // failed check digit / date: a misread
      if (source === 'camera') { seen.delete(raw); return; }          // ignore, next frame will read it right
      fb('dup'); toastStatus('dup', 'INVALID CODE — CHECK DIGIT FAILED', raw.slice(0, 60), 'Not added. Rescan or type the serial.');
      return;
    }

    if (r.kind === 'unknown') {
      if (source === 'camera' && now - lastUnknownAt < 1500) return;
      lastUnknownAt = now;
      r.kind = 'other';                                               // not a UDI code: save its full content as is
    }

    // camera saw only the small "Serial Number" code: wait briefly in case the UDI code is read too
    if (r.kind === 'serial' && source === 'camera') {
      if (pendingSerial.has(r.serial)) return;
      pendingSerial.set(r.serial, setTimeout(() => { pendingSerial.delete(r.serial); commit(r, raw, 'camera-late'); }, 600));
      return;
    }
    if (r.kind === 'udi' && pendingSerial.has(r.serial)) { clearTimeout(pendingSerial.get(r.serial)); pendingSerial.delete(r.serial); }
    commit(r, raw, source);
  }

  function commit(r, raw, source) {
    const now = Date.now();
    const key = r.serial || r.raw;
    const idx = state.rows.findIndex((x) => (x.sn || x.raw) === key);
    if (idx >= 0) {
      const ex = state.rows[idx];
      if (r.kind === 'udi' && ex.kind !== 'udi' && incomplete(ex)) {                       // upgrade serial-only row
        Object.assign(ex, { full: P.fullContent(r.raw), power: r.power, powerText: r.powerText, exp: r.expiry, lot: r.lot, gtin: r.gtin, mfg: r.mfg, raw: r.raw, kind: 'udi' });
        save(); render(); announce(ex, idx, 'UPDATED');
        return;
      }
      if (now - ex.t < 6000 && source !== 'manual') return;          // second code of the same box
      fb('dup');
      toastStatus('dup', 'DUPLICATE — ALREADY SCANNED AS #' + (idx + 1), fullOf(ex), 'Not added again. Keep this box aside.');
      return;
    }
    if (r.gtin && gmap[r.gtin] != null) { r.power = gmap[r.gtin]; r.powerText = P.fmtPower(r.power); }
    const row = { id: rid(), full: P.fullContent(r.raw), sn: r.serial, power: r.power, powerText: r.powerText, exp: r.expiry, lot: r.lot, gtin: r.gtin, mfg: r.mfg, raw: r.raw, kind: r.kind, t: now };
    state.rows.push(row);
    kbTypeRow(r.raw);
    addTimes.push(now); if (addTimes.length > 20) addTimes.shift();
    save(); render();
    announce(row, state.rows.length - 1, 'ADDED');
    if (syncOn() && !state.customer) toastStatus('warn', '#' + state.rows.length + ' ADDED · TYPE CUSTOMER NAME TO SEND TO PC', fullOf(row), 'Scans wait on the phone until the customer name is typed at the top');
    showRate();
    nextPowerAsk();
  }

  // ---------- ask power once per new lens type ----------
  const skipped = new Set();
  let askRow = null;
  function nextPowerAsk() {
    if (askRow || $('editDlg').open) return;
    const r = state.rows.find((x) => x.kind === 'udi' && x.gtin && gmap[x.gtin] == null && !skipped.has(x.gtin));
    if (!r) return;
    askRow = r; paused = true;
    $('pSn').textContent = 'SN ' + (r.sn || '—') + ' · LOT ' + (r.lot || '—') + ' · Exp ' + (r.exp || '—');
    $('pGtin').textContent = 'Lens type code (UDI-DI): ' + r.gtin;
    $('pPow').value = r.powerText ? r.powerText.replace('D', '') : '';
    $('powDlg').showModal();
    setTimeout(() => { $('pPow').focus(); $('pPow').select(); }, 50);
  }
  $('powDlg').addEventListener('close', () => {
    const r = askRow; askRow = null;
    if (r) {
      const pm = $('pPow').value.replace(/\s/g, '').match(/^([+-]?\d{1,2}(?:\.\d{1,2})?)/);
      if ($('powDlg').returnValue === 'save' && pm) {
        gmap[r.gtin] = parseFloat(pm[1]); saveGmap(); applyGmap(r.gtin); save(); render();
        toastStatus('ok', 'POWER SAVED FOR THIS LENS TYPE', P.fmtPower(gmap[r.gtin]), 'Every box with code ' + r.gtin + ' now gets this power automatically');
      } else skipped.add(r.gtin);
    }
    paused = false; holdUntil = Date.now() + 800;
    nextPowerAsk();
  });

  function announce(row, idx, verb) {
    const f = flagsOf(row);
    const cls = f.length ? 'warn' : 'ok';
    fb(cls);
    let note = [row.powerText, row.exp ? 'Exp ' + row.exp : ''].filter(Boolean).join(' · ');
    if (f.includes('NO POWER')) note = 'Power is not in this code — tap ✎ and type it once for this lens type';
    toastStatus(cls, '#' + (idx + 1) + ' ' + verb + (f.length ? ' · ' + f.join(' · ') : ' ✓'), fullOf(row), note);
  }

  // ---------- render ----------
  let filter = 'all';
  function render() {
    const rows = state.rows;
    $('total').textContent = rows.length;
    $('auditName').textContent = '📁 ' + (state.customer || 'Untitled audit') + '  ›  all audits';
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
      const tags = f.map((x) => '<span class="tag ' + (x === 'EXPIRED' ? 't-exp' : x === 'SHORT EXPIRY' ? 't-short' : 't-inc') + '">' + x + '</span>').join('');
      li.innerHTML = '<div class="n">' + (i + 1) + '</div><div><div class="sn"></div><div class="meta"></div></div><button class="edit" aria-label="Edit">✎</button>';
      li.querySelector('.sn').textContent = fullOf(r);
      li.querySelector('.meta').innerHTML = esc([r.powerText, r.exp ? 'Exp ' + r.exp : ''].filter(Boolean).join(' · ')) + tags;
      li.querySelector('.edit').onclick = () => openEdit(i);
      frag.appendChild(li);
    }
    ul.appendChild(frag);
    if (!shown) ul.innerHTML = '<li class="empty" style="display:block">' + (rows.length ? 'No boxes match this search / filter' : 'No boxes scanned yet') + '</li>';
    const chip = (f, cls, label) => '<button class="chip ' + cls + (filter === f ? ' sel' : '') + '" data-f="' + f + '">' + label + '</button>';
    const chips = [chip('all', '', 'All ' + rows.length)];
    if (nExp || filter === 'exp') chips.push(chip('exp', 'bad', 'Expired ' + nExp));
    if (nShort || filter === 'short') chips.push(chip('short', 'warn', '≤6 months ' + nShort));
    if (nInc || filter === 'inc') chips.push(chip('inc', '', 'No power ' + nInc));
    $('stats').innerHTML = chips.join('');
    $('stats').querySelectorAll('button').forEach((b) => { b.onclick = () => { filter = b.dataset.f; render(); }; });
  }
  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

  // ---------- edit ----------
  let editIdx = -1;
  function openEdit(i) {
    editIdx = i; const r = state.rows[i];
    $('editTitle').textContent = 'Edit #' + (i + 1);
    $('eSn').value = r.sn || ''; $('ePow').value = r.powerText || ''; $('eExp').value = r.exp || '';
    $('eRaw').textContent = r.raw ? 'Code: ' + r.raw.replace(/\x1d/g, '<GS>') : '';
    $('editDlg').showModal();
  }
  $('editDlg').addEventListener('close', () => {
    const v = $('editDlg').returnValue, r = state.rows[editIdx];
    if (!r) return;
    if (v === 'delete') {
      if (confirm('Delete #' + (editIdx + 1) + ' (' + (r.sn || r.raw) + ')?')) { state.rows.splice(editIdx, 1); save(); render(); }
    } else if (v === 'save') {
      r.sn = $('eSn').value.trim();
      const pm = $('ePow').value.replace(/\s/g, '').match(/^([+-]?\d{1,2}(?:\.\d{1,2})?)/);
      setPower(r, pm ? parseFloat(pm[1]) : null);
      if (r.gtin && r.power != null) { gmap[r.gtin] = r.power; saveGmap(); applyGmap(r.gtin); }
      const em = $('eExp').value.trim().match(/^(20\d{2})\s*[\/.-]\s*(\d{1,2})$/) || null;
      const em2 = em ? null : $('eExp').value.trim().match(/^(\d{1,2})\s*[\/.-]\s*(20\d{2})$/);
      r.exp = em ? em[1] + '/' + em[2].padStart(2, '0') : em2 ? em2[2] + '/' + em2[1].padStart(2, '0') : $('eExp').value.trim();
      save(); render();
    }
  });

  function showRate() {
    const recent = addTimes.filter((t) => Date.now() - t < 60000);
    const base = (detector && detector._native ? 'Fast mode' : 'Compatible mode') + (detMs ? ' · ' + Math.round(detMs) + ' ms' : '');
    if (recent.length < 3) { $('engine').textContent = base + (prefs.multi ? ' · multi-box' : ''); return; }
    const per = Math.round((recent.length - 1) / ((recent[recent.length - 1] - recent[0]) / 60000));
    $('engine').textContent = base + (prefs.multi ? ' · multi-box' : '') + ' · ' + per + '/min';
  }

  // ---------- camera ----------
  let stream = null, track = null, detector = null, running = false, paused = false, holdUntil = 0, wakeLock = null;
  const canvas = document.createElement('canvas');
  const cctx = canvas.getContext('2d', { willReadFrequently: true });
  const video = $('video');

  // Self-test: really decode a sample label code with the phone's built-in reader.
  // (On Android the reader can report "no DataMatrix" until Google Play finishes a download.)
  const SELFTEST = 'data:image/png;base64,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';
  async function nativeDetector() {
    if (!('BarcodeDetector' in window)) return null;
    const img = new Image(); img.src = SELFTEST;
    try { await img.decode(); } catch (e) { return null; }
    for (const opts of [{ formats: ['data_matrix', 'qr_code'] }, { formats: ['data_matrix'] }, undefined]) {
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
        toastStatus('ok', 'SWITCHED TO FAST MODE', '⚡', 'Phone\'s built-in reader is ready');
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
    return new api.BarcodeDetector({ formats: ['data_matrix', 'qr_code'] });
  }

  async function startCamera() {
    audio();
    $('camMsg').innerHTML = '<p>Starting camera…</p>';
    try {
      if (!detector) detector = await makeDetector();
      stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1080 }, frameRate: { ideal: 30 } } });
    } catch (e) {
      $('camMsg').innerHTML = '<p>Camera not available: ' + esc(e.message || e.name) + '.<br>Allow camera for this site in Chrome (🔒 icon → Permissions), then tap Start. You can still type serials below.</p><button class="btn primary" id="startBtn2">▶ Try again</button>';
      $('startBtn2').onclick = startCamera;
      return;
    }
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
    $('torchBtn').hidden = !caps.torch;
    $('camMsg').style.display = 'none';
    running = true; paused = false; $('pauseBtn').textContent = '⏸';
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
    if (!paused && !document.querySelector('dialog[open]') && Date.now() > holdUntil && video.readyState >= 2 && video.videoWidth) {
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

  function pick(codes, w, h) {
    const cx = w / 2, cy = h / 2;
    const items = codes.map((c) => {
      const b = c.boundingBox || { x: 0, y: 0, width: 0, height: 0 };
      const d = Math.hypot(b.x + b.width / 2 - cx, b.y + b.height / 2 - cy);
      return { raw: c.rawValue, p: P.parse(c.rawValue), d };
    });
    const udi = items.filter((i) => i.p.kind === 'udi').sort((a, b) => a.d - b.d);
    const before = state.rows.length;
    if (prefs.multi && udi.length) {
      const done = new Set();
      udi.forEach((i) => { if (!done.has(i.raw)) { done.add(i.raw); handleRaw(i.raw, 'camera'); } });
    } else {
      const ok = items.filter((i) => i.p.kind !== 'bad');
      const chosen = udi[0] || ok.filter((i) => i.p.kind !== 'unknown').sort((a, b) => a.d - b.d)[0] || ok[0];
      if (chosen) handleRaw(chosen.raw, 'camera');
    }
    const added = state.rows.length - before;
    if (added) holdUntil = Date.now() + (prefs.multi ? 0 : 250);    // short trigger-release after each box
    if (added > 1) {
      const fresh = state.rows.slice(before), warn = fresh.filter((r) => flagsOf(r).length);
      toastStatus(warn.length ? 'warn' : 'ok', '+' + added + ' BOXES ADDED (#' + (before + 1) + '–' + state.rows.length + ')' + (warn.length ? ' · ' + warn.length + ' NEED ATTENTION' : ' ✓'),
        fresh.map((r) => r.sn).join(', '), warn.length ? warn.map((r) => r.sn + ': ' + flagsOf(r).join(', ')).join(' · ') : 'All read correctly');
    }
  }

  function applyMulti() {
    $('multiBtn').classList.toggle('on', !!prefs.multi);
    $('frame').classList.toggle('wide', !!prefs.multi);
    showRate();
  }
  $('multiBtn').onclick = () => {
    prefs.multi = !prefs.multi; savePrefs(); applyMulti();
    toastStatus('', prefs.multi ? 'MULTI-BOX MODE ON' : 'SINGLE-BOX MODE', prefs.multi ? 'Every front-label code in the big frame is added' : 'Only the code nearest the centre is added',
      prefs.multi ? 'Line up 2–4 boxes, labels facing you — each new box beeps' : 'Aim one label at a time');
  };
  applyMulti();
  $('startBtn').onclick = startCamera;
  $('pauseBtn').onclick = () => {
    if (!running) { startCamera(); return; }
    paused = !paused; $('pauseBtn').textContent = paused ? '▶' : '⏸';
    $('laser').style.display = paused ? 'none' : '';
  };
  let torchOn = false;
  $('torchBtn').onclick = () => {
    if (!track) return; torchOn = !torchOn;
    track.applyConstraints({ advanced: [{ torch: torchOn }] }).catch(() => {});
    $('torchBtn').classList.toggle('on', torchOn);
  };
  let wasRunning = false;
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) { wasRunning = running; if (running) stopCamera(); }
    else if (wasRunning) { wasRunning = false; startCamera(); }
  });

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

    const a2 = [['S.No', 'Serial No', 'Power', 'Expiry', 'Status', 'LOT', 'UDI-DI (GTIN)', 'Mfg', 'Scan time', 'Scanned Content']];
    a.rows.forEach((r, i) => a2.push([i + 1, r.sn, r.powerText, r.exp, flagsOf(r).join(', ') || 'OK', r.lot, r.gtin, r.mfg, new Date(r.t).toLocaleString('en-IN'), fullOf(r)]));
    const s2 = X.utils.aoa_to_sheet(a2); s2['!cols'] = [6, 14, 9, 10, 18, 16, 17, 9, 22, 75].map((w) => ({ wch: w }));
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
    await NP.Share.share({ title: name, text: 'IOL stock audit — ' + (au.customer || '') + ' — ' + au.rows.length + ' boxes', files: [w.uri], dialogTitle: 'Save or send the Excel file' });
  }
  function downloadAudit(au) {
    au = au || state;
    if (!au.rows.length) { alert('Nothing scanned yet.'); return; }
    if (NATIVE && NP.Filesystem && NP.Share) { nativeShare(au).catch((e) => { if (!/cancel/i.test(String(e && e.message))) alert('Could not export: ' + (e.message || e)); }); return; }
    const blob = new Blob([buildXlsx(au)], { type: XMIME });
    const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = fileName(au);
    document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  }
  async function shareAudit(au) {
    au = au || state;
    if (!au.rows.length) { alert('Nothing scanned yet.'); return; }
    if (NATIVE && NP.Filesystem && NP.Share) { downloadAudit(au); return; }
    const file = new File([buildXlsx(au)], fileName(au), { type: XMIME });
    if (navigator.canShare && navigator.canShare({ files: [file] })) {
      try { await navigator.share({ files: [file], title: fileName(au), text: 'IOL stock audit — ' + (au.customer || '') + ' — ' + au.rows.length + ' boxes' }); } catch (e) {}
    } else downloadAudit(au);
  }
  $('exportBtn').onclick = () => downloadAudit();
  $('shareBtn').onclick = () => shareAudit();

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
    if (!state.customer || document.activeElement === $('customer')) { syncBadge(); return; }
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
      saveQ(); syncBadge(); syncFlush();
    }
  }
  window.__syncSoon = () => { clearTimeout(syncSoonT); syncSoonT = setTimeout(syncDiff, 250); };

  async function syncFlush() {
    if (syncBusy || !syncOn() || !syncQ.length || navigator.onLine === false) { syncBadge(); return; }
    syncBusy = true; syncBadge();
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
      syncErr = e.message === 'wrong key' ? 'Wrong key — check desktop sync settings' : e.message === 'bad desk code' ? 'Bad desk code — scan the desk QR again' : 'Not sent yet (' + (navigator.onLine === false ? 'offline' : (e.message || 'network')) + ') — will retry';
    }
    syncBusy = false; syncBadge();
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
    toastStatus('dup', 'DUPLICATE — ' + (r.by || 'another phone') + ' ALREADY SCANNED IT (#' + r.sno + ' on desktop)', fullOf(row), 'Removed from this phone. Keep this box aside.');
  }
  setInterval(() => { if (syncQ.length) syncFlush(); }, 5000);
  window.addEventListener('online', () => syncFlush());

  function syncBadge() {
    const b = $('syncBtn'); if (!b) return;
    b.className = 'hbtn sync ' + (!syncOn() ? 'off' : syncErr ? 'err' : syncQ.length ? 'wait' : 'ok');
    const needName = syncOn() && !state.customer && state.rows.length;
    if (needName) b.className = 'hbtn sync wait';
    $('customer').classList.toggle('needname', !!needName);
    $('customer').placeholder = needName ? 'Type customer name to send ⬅' : 'Customer / hospital name';
    b.textContent = !syncOn() ? '🖥' : needName ? '🖥 name?' : syncErr ? '🖥!' : syncQ.length ? '🖥' + syncQ.length : '🖥✓';
    if ($('syncDlg').open) {
      $('syncStatus').textContent = !syncOn() ? 'Desktop sync is off.' :
        !state.customer ? (state.rows.length ? '⚠ ' + state.rows.length + ' scan(s) waiting — type the CUSTOMER NAME at the top to send them.' : '✓ Connected. Type the customer name at the top, then scan.') :
        syncErr ? syncErr + (syncQ.length ? ' · ' + syncQ.length + ' waiting' : '') :
        syncQ.length ? 'Sending ' + syncQ.length + '…' : '✓ All scans are on the desktop' + (syncLast ? ' (last sent ' + new Date(syncLast).toLocaleTimeString('en-IN') + ')' : '');
      $('syncStatus').className = 'syncst ' + (!syncOn() ? '' : syncErr ? 'err' : syncQ.length ? 'wait' : 'ok');
    }
  }
  function pairDesk(c) {
    const same = prefs.desk === c && prefs.syncOn !== false;
    prefs.desk = c; prefs.syncOn = true; savePrefs();
    fb('ok');
    if (same) { toastStatus('ok', 'ALREADY CONNECTED TO DESK ' + deskLabel(c), '🖥', 'Scan boxes — they appear on the PC'); return; }
    if (!prefs.syncName) { const nm = prompt('Connected to desk ' + deskLabel(c) + '.\nYour name (shown on the PC as "Scanned by"):', ''); if (nm) { prefs.syncName = nm.trim(); savePrefs(); } }
    syncErr = ''; syncBadge();
    toastStatus('ok', 'CONNECTED TO DESK ' + deskLabel(c), '🖥 ✓', state.customer ? 'Scan boxes — they appear on the PC in a few seconds' : 'Type the customer name at the top, then scan boxes');
    if (!state.customer) $('customer').focus();
    setTimeout(() => { syncDiff(); syncFlush(); }, 300);
  }
  function openSync() {
    $('deskOn').hidden = !prefs.desk; $('deskOff').hidden = !!prefs.desk;
    if (prefs.desk) $('deskCode').textContent = deskLabel(prefs.desk);
    $('sUrl').value = prefs.syncUrl || ''; $('sKey').value = prefs.syncKey || ''; $('sName').value = prefs.syncName || ''; $('sName2').value = prefs.syncName || '';
    $('sOn').checked = prefs.syncOn !== false;
    $('sExcel').value = prefs.syncUrl && prefs.syncKey ? prefs.syncUrl + '?k=' + encodeURIComponent(prefs.syncKey) + '&csv=latest' : '';
    $('syncDlg').showModal(); syncBadge();
  }
  $('syncBtn').onclick = () => { if (syncOn() && !state.customer && state.rows.length) { $('customer').focus(); toastStatus('warn', 'TYPE THE CUSTOMER NAME', state.rows.length + ' scan(s) waiting', 'They go to the PC as soon as you type it and tap outside'); return; } openSync(); };
  $('deskDisc').onclick = () => { prefs.desk = ''; savePrefs(); openSync(); syncBadge(); };
  $('sName2').addEventListener('change', () => { prefs.syncName = $('sName2').value.trim(); savePrefs(); });
  $('sSave').onclick = async () => {
    const url = $('sUrl').value.trim(), key = $('sKey').value.trim();
    if (url && !/^https:\/\/script\.google(usercontent)?\.com\//.test(url)) { $('syncStatus').textContent = 'Link must start with https://script.google.com/'; return; }
    prefs.syncUrl = url; prefs.syncKey = key; prefs.syncName = $('sName2').value.trim(); prefs.syncOn = $('sOn').checked; savePrefs();
    syncErr = '';
    openSync();
    if (!syncOn() || !url) { syncBadge(); syncFlush(); return; }   // no sheet link entered: nothing to test
    $('syncStatus').textContent = 'Testing connection…';
    try {
      const j = await (await fetch(url + '?k=' + encodeURIComponent(key), { redirect: 'follow' })).json();
      if (!j.ok) throw new Error('wrong key');
      syncErr = ''; $('syncStatus').textContent = '✓ Connected to "' + j.sheet + '". Sending this audit…';
      syncDiff(); syncFlush();
    } catch (e) { syncErr = 'Could not connect: ' + (e.message === 'wrong key' ? 'wrong key' : 'check the link'); syncBadge(); }
  };
  $('sResend').onclick = () => { if (!syncOn()) return; state.syncKeys = {}; syncDiff(); toastStatus('', 'RESENDING THIS AUDIT', state.rows.length + ' boxes', 'The sheet skips boxes it already has'); };
  $('sCopyXl').onclick = async () => { try { await navigator.clipboard.writeText($('sExcel').value); $('sCopyXl').textContent = '✓ Copied'; } catch (e) { $('sExcel').select(); } };
  $('sShare').onclick = async () => {
    if (!prefs.syncUrl || !prefs.syncKey) { $('syncStatus').textContent = 'Save the link and key first'; return; }
    const link = location.origin + location.pathname + '?setup=' + encodeURIComponent(btoa(JSON.stringify({ u: prefs.syncUrl, k: prefs.syncKey })));
    const text = 'IOL Scanner — tap to connect your phone to our desktop sheet: ' + link;
    if (navigator.share) { try { await navigator.share({ title: 'IOL Scanner desktop sync', text }); return; } catch (e) {} }
    try { await navigator.clipboard.writeText(link); $('sShare').textContent = '✓ Link copied'; } catch (e) { prompt('Copy this link', link); }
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
    setTimeout(() => { openSync(); $('sName').focus(); $('syncStatus').textContent = 'Desktop link added. Type your name and tap Save & test.'; }, 400);
  })();
  syncBadge();
  setTimeout(() => { syncDiff(); syncFlush(); }, 800);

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
  const kbOn = () => !!(KB && prefs.kb && kbState.connected);
  function kbText(raw) { return String(raw || '').replace(/[\x00-\x1f\x7f]+/g, '').trim(); }   // exact code text; the invisible GS separator is not typed
  function kbTypeRow(raw) {
    if (!KB || !prefs.kb) return;
    if (!kbState.connected) { setTimeout(() => toastStatus('warn', 'NOT TYPED — PC NOT CONNECTED', kbText(raw), 'Tap ⌨ PC keyboard to reconnect. The box is still saved here.'), 50); return; }
    kbSend(kbText(raw)).catch((e) => toastStatus('warn', 'NOT TYPED ON PC', kbText(raw), e.message || String(e)));
  }
  function kbBadge() {
    const b = $('kbBtn'); if (!b) return;
    b.hidden = !KB;
    b.textContent = !prefs.kb ? '⌨ PC keyboard' : !kbState.connected ? '⌨ PC: not connected' :
      kbPending ? '⌨ Typing on PC… (' + kbPending + (kbPending > 1 ? ' scans' : ' scan') + ' left)' : '⌨ PC ✓ ' + (kbState.hostName || '');
    b.className = 'btn' + (prefs.kb ? (kbState.connected ? ' kbok' : ' kbwait') : '');
    if (!$('kbDlg').open) return;
    const on = !!prefs.kb;
    $('kbOff').hidden = on; $('kbOnBox').hidden = !on;
    $('kbStatus').className = 'syncst ' + (!on ? '' : kbState.connected ? 'ok' : 'wait');
    $('kbStatus').textContent = !on ? 'Keyboard mode is off.' :
      !kbState.bluetoothOn ? 'Turn on Bluetooth on this phone.' :
      !kbState.registered ? 'Starting…' :
      kbState.connected ? '✓ Connected to ' + (kbState.hostName || 'PC') + '. Put the cursor in Excel / billing software and scan.' : 'Waiting for a PC — pair or connect below.';
    $('kbConnected').hidden = !kbState.connected; $('kbPair').hidden = !!kbState.connected;
    $('kbPhone').textContent = kbState.phoneName || 'this phone';
    $('kbEnter').checked = prefs.kbEnter !== false;
    $('kbSpeed').value = prefs.kbSpeed || 'normal';
    const list = $('kbBonded'); list.innerHTML = '';
    (kbState.bonded || []).forEach((d) => {
      const b2 = document.createElement('button'); b2.type = 'button'; b2.className = 'btn sm';
      b2.textContent = (d.address === kbState.lastHost ? '★ ' : '') + 'Connect to ' + d.name;
      b2.onclick = async () => { $('kbStatus').textContent = 'Connecting to ' + d.name + '…'; try { await KB.connect({ address: d.address }); } catch (e) { $('kbStatus').textContent = e.message || String(e); } };
      list.appendChild(b2);
    });
    if (!(kbState.bonded || []).length) list.innerHTML = '<div class="help" style="padding:0">No paired PCs yet.</div>';
  }
  async function kbRefresh() { if (!KB) return; try { kbState = await KB.status(); } catch (e) {} kbBadge(); }
  async function kbStart() {
    try { kbState = await KB.start(); } catch (e) { $('kbStatus').textContent = e.message || String(e); }
    kbBadge();
  }
  if (KB) {
    KB.addListener('state', (st) => {
      const was = kbState.connected; kbState = st; kbBadge();
      if (st.connected && !was) { fb('ok'); toastStatus('ok', '⌨ CONNECTED TO ' + (st.hostName || 'PC'), 'Bluetooth keyboard', 'Put the cursor in Excel and scan — each new box is typed there'); }
      if (!st.connected && was && prefs.kb) toastStatus('warn', '⌨ PC DISCONNECTED', st.hostName || '', 'Scans are still saved on the phone. Tap ⌨ PC keyboard to reconnect.');
    });
    $('kbBtn').onclick = async () => { await kbRefresh(); $('kbDlg').showModal(); kbBadge(); };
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

  // ---------- misc buttons ----------
  $('undoBtn').onclick = () => {
    const r = state.rows[state.rows.length - 1]; if (!r) return;
    if (confirm('Remove last scan #' + state.rows.length + ' (' + (r.sn || r.raw) + ')?')) { state.rows.pop(); save(); render(); toastStatus('', 'REMOVED', r.sn || r.raw, ''); }
  };
  async function openAudit(a, msg) {
    syncDiff();
    await flushLib();
    state = a; filter = 'all'; $('search').value = '';
    $('customer').value = state.customer || '';
    save(); render(); closeLib();
    toastStatus('', msg || 'OPENED', state.customer || 'Untitled audit', state.rows.length + ' boxes · scan to add more boxes to this audit');
    setTimeout(nextPowerAsk, 300);
  }
  async function newAudit() {
    if (!state.rows.length && !state.customer) { closeLib(); $('customer').focus(); return; }
    await openAudit(blankAudit(), 'NEW AUDIT');
    toastStatus('', 'NEW AUDIT', '—', 'Enter the customer name and start scanning. Previous audit is saved in ☰ Audits.');
    $('customer').focus();
  }
  $('newBtn').onclick = newAudit;

  // ---------- saved audits library ----------
  function fmtDate(t) { return new Date(t).toLocaleString('en-IN', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }); }
  function closeLib() { if ($('libDlg').open) $('libDlg').close(); }
  async function openLib() {
    await flushLib();
    $('libSearch').value = '';
    $('libDlg').showModal();
    renderLib();
    try {
      const e = await navigator.storage.estimate();
      $('libInfo').textContent = 'Saved on this phone · works offline · ' + (e.usage / 1048576).toFixed(1) + ' MB used';
    } catch (err) { $('libInfo').textContent = 'Saved on this phone · works offline'; }
  }
  async function renderLib() {
    const ul = $('libList');
    let all = [];
    try { all = hasLib ? await IOLStore.all() : [state]; } catch (e) { all = [state]; }
    if (!all.some((a) => a.id === state.id)) all.push(state);
    const q = $('libSearch').value.trim().toLowerCase();
    all = all.filter((a) => a.rows.length || a.customer || a.id === state.id)
      .filter((a) => !q || (a.customer || 'untitled').toLowerCase().includes(q) || a.rows.some((r) => (r.sn || '').includes(q)))
      .sort((a, b) => (b.updated || b.started) - (a.updated || a.started));
    ul.innerHTML = all.length ? '' : '<li class="empty" style="display:block">No saved audits</li>';
    all.forEach((a) => {
      const cur = a.id === state.id;
      const nExp = a.rows.filter((r) => P.expiryStatus(r.exp) === 'expired').length;
      const li = document.createElement('li'); li.className = 'aud' + (cur ? ' cur' : '');
      li.innerHTML = '<div class="ainfo"><div class="aname"></div><div class="meta"></div></div>' +
        '<div class="abtns"><button class="btn sm" data-a="open"></button><button class="btn sm" data-a="xl">⬇ Excel</button><button class="btn sm" data-a="share">↗</button><button class="btn sm danger" data-a="del">🗑</button></div>';
      li.querySelector('.aname').textContent = (a.customer || 'Untitled audit') + (cur ? '  · open now' : '');
      li.querySelector('.meta').textContent = a.rows.length + (a.rows.length === 1 ? ' box' : ' boxes') + (nExp ? ' · ' + nExp + ' expired' : '') + ' · ' + fmtDate(a.started) + (a.updated && a.updated - a.started > 60000 ? ' · edited ' + fmtDate(a.updated) : '');
      li.querySelector('[data-a=open]').textContent = cur ? 'Continue' : 'Open';
      li.querySelector('[data-a=open]').onclick = () => cur ? closeLib() : openAudit(a);
      li.querySelector('.ainfo').onclick = () => cur ? closeLib() : openAudit(a);
      li.querySelector('[data-a=xl]').onclick = () => downloadAudit(a);
      li.querySelector('[data-a=share]').onclick = () => shareAudit(a);
      li.querySelector('[data-a=del]').onclick = async () => {
        if (!confirm('Delete "' + (a.customer || 'Untitled audit') + '" (' + a.rows.length + ' boxes) from this phone? This cannot be undone. Export it first if you need it.')) return;
        try { if (hasLib) await IOLStore.del(a.id); } catch (e) {}
        if (cur) { state = blankAudit(); $('customer').value = ''; save(); await flushLib(); render(); }
        renderLib();
      };
      ul.appendChild(li);
    });
  }
  $('libBtn').onclick = openLib;
  $('auditName').onclick = openLib;
  $('libClose').onclick = closeLib;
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
      const seen = new Set();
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
        const key = r.serial || r.raw; if (seen.has(key)) return; seen.add(key);
        a.rows.push({ id: rid(), full: P.fullContent(r.raw), sn: r.serial, power: r.power, powerText: r.powerText, exp: r.expiry, lot: r.lot, gtin: r.gtin, mfg: r.mfg, raw: r.raw, kind: r.kind === 'unknown' ? 'other' : r.kind, t: Date.now() });
      });
      if (!a.rows.length) { alert('No IOL rows found in ' + f.name); return; }
      a.rows.forEach((r) => { if (r.gtin && r.power != null && gmap[r.gtin] == null) gmap[r.gtin] = r.power; });
      saveGmap();
      await openAudit(a, 'IMPORTED');
    } catch (e) { alert('Could not read this file: ' + (e.message || e)); }
  });

  // ---------- in-app power summary ----------
  $('sumBtn').onclick = () => {
    const by = {};
    state.rows.forEach((r) => {
      const k = r.powerText || (r.kind === 'other' ? 'Other code' : 'No power');
      by[k] = by[k] || { q: 0, e: 0, s: 0, p: r.power == null ? 999 : r.power };
      by[k].q++; const st = P.expiryStatus(r.exp); if (st === 'expired') by[k].e++; if (st === 'short') by[k].s++;
    });
    const keys = Object.keys(by).sort((a, b) => by[a].p - by[b].p);
    $('sumTitle').textContent = (state.customer || 'Untitled audit') + ' · ' + state.rows.length + ' boxes';
    $('sumBody').innerHTML = keys.length ? keys.map((k) => '<tr data-k="' + esc(k) + '"><td>' + esc(k) + '</td><td>' + by[k].q + '</td><td class="' + (by[k].e ? 'bad' : '') + '">' + by[k].e + '</td><td class="' + (by[k].s ? 'warn' : '') + '">' + by[k].s + '</td></tr>').join('') : '<tr><td colspan="4">No boxes yet</td></tr>';
    $('sumBody').querySelectorAll('tr[data-k]').forEach((tr) => { tr.onclick = () => { $('sumDlg').close(); filter = 'all'; $('search').value = tr.dataset.k.startsWith('+') || tr.dataset.k.startsWith('-') ? tr.dataset.k.replace('D', '') : ''; render(); $('list').scrollIntoView({ behavior: 'smooth' }); }; });
    $('sumDlg').showModal();
  };
  $('search').addEventListener('input', render);
  $('soundBtn').onclick = () => { prefs.sound = !prefs.sound; savePrefs(); $('soundBtn').textContent = prefs.sound ? '🔊 Sound on' : '🔈 Sound off'; if (prefs.sound) tone(2700, 80); };
  $('soundBtn').textContent = prefs.sound ? '🔊 Sound on' : '🔈 Sound off';
  $('customer').value = state.customer || '';
  $('customer').addEventListener('input', () => { state.customer = $('customer').value; save(); });
  $('customer').addEventListener('blur', () => { if (window.__syncSoon) window.__syncSoon(); });
  $('customer').addEventListener('keydown', (e) => { if (e.key === 'Enter') $('customer').blur(); });

  Object.keys(gmap).forEach(applyGmap);
  render();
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
  if (!NATIVE && 'serviceWorker' in navigator && location.protocol === 'https:') {
    const hadCtrl = !!navigator.serviceWorker.controller;
    navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' }).then((reg) => reg.update()).catch(() => {});
    navigator.serviceWorker.addEventListener('controllerchange', () => { if (hadCtrl && !running) location.reload(); });
  }
  window.__iol = { kbText, NATIVE, syncQ: () => syncQ, syncFlush, cropRect, detect: (x) => detector.detect(x), openLib, renderLib, flushLib, gmap: () => gmap, handleRaw, state: () => state, buildXlsx }; // for testing
})();
