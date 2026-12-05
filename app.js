/* IOL Stock Scanner — continuous camera scanning like a handheld scanner */
(function () {
  'use strict';
  const P = window.IOLParser;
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
    const f = $('frame'); f.className = 'hit-' + kind; clearTimeout(fb._t); fb._t = setTimeout(() => { f.className = ''; }, 450);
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
    if (r.kind === 'other') f.push('OTHER CODE');
    else if (!r.sn) f.push('NO SERIAL');
    else if (r.kind === 'udi' && !r.powerText) f.push('NO POWER');
    else if (incomplete(r)) f.push('INCOMPLETE');
    return f;
  }

  let lastRaw = '', lastRawAt = 0, lastUnknownAt = 0;
  const pendingSerial = new Map();

  function handleRaw(raw, source) {
    raw = String(raw || '');
    if (!raw.trim()) return;
    const now = Date.now();
    if (raw === lastRaw && now - lastRawAt < 2500) { lastRawAt = now; return; } // same code still in view
    const r = P.parse(raw);

    if (r.kind === 'unknown') {
      if (source === 'camera' && now - lastUnknownAt < 1500) return;
      lastUnknownAt = now;
      r.kind = 'other';                                               // not a UDI code: save its full content as is
    }

    // camera saw only the small "Serial Number" code: wait briefly in case the UDI code is read too
    if (r.kind === 'serial' && source === 'camera') {
      if (pendingSerial.has(r.serial)) return;
      pendingSerial.set(r.serial, setTimeout(() => { pendingSerial.delete(r.serial); commit(r, raw, 'camera-late'); }, 1000));
      return;
    }
    if (r.kind === 'udi' && pendingSerial.has(r.serial)) { clearTimeout(pendingSerial.get(r.serial)); pendingSerial.delete(r.serial); }
    commit(r, raw, source);
  }

  function commit(r, raw, source) {
    const now = Date.now();
    lastRaw = raw; lastRawAt = now;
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
      toastStatus('dup', 'DUPLICATE — ALREADY SCANNED AS #' + (idx + 1), content(ex) || ex.raw, 'Not added again. Keep this box aside.');
      return;
    }
    if (r.gtin && gmap[r.gtin] != null) { r.power = gmap[r.gtin]; r.powerText = P.fmtPower(r.power); }
    const row = { full: P.fullContent(r.raw), sn: r.serial, power: r.power, powerText: r.powerText, exp: r.expiry, lot: r.lot, gtin: r.gtin, mfg: r.mfg, raw: r.raw, kind: r.kind, t: now };
    state.rows.push(row);
    save(); render();
    announce(row, state.rows.length - 1, 'ADDED');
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
    let note = fullOf(row);
    if (f.includes('INCOMPLETE')) note = 'Only serial read — scan the big UDI code on this box to add power & expiry';
    if (f.includes('NO POWER')) note = 'Power is not in this code — tap ✎ and type it once for this lens type';
    if (f.includes('OTHER CODE')) note = 'Not a UDI code — full content saved as scanned';
    toastStatus(cls, '#' + (idx + 1) + ' ' + verb + (f.length ? ' · ' + f.join(' · ') : ' ✓'), content(row) || row.raw, note);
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
    const isInc = (f) => f.includes('INCOMPLETE') || f.includes('NO SERIAL') || f.includes('OTHER CODE') || f.includes('NO POWER');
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
      li.querySelector('.sn').textContent = r.sn || fullOf(r).slice(0, 40);
      li.querySelector('.meta').innerHTML = (r.kind === 'other' ? '' : esc([r.powerText || '?', r.exp ? 'Exp ' + r.exp : 'Exp ?'].join(' · '))) + tags;
      li.querySelector('.edit').onclick = () => openEdit(i);
      frag.appendChild(li);
    }
    ul.appendChild(frag);
    if (!shown) ul.innerHTML = '<li class="empty" style="display:block">' + (rows.length ? 'No boxes match this search / filter' : 'No boxes scanned yet') + '</li>';
    const chip = (f, cls, label) => '<button class="chip ' + cls + (filter === f ? ' sel' : '') + '" data-f="' + f + '">' + label + '</button>';
    const chips = [chip('all', '', 'All ' + rows.length)];
    if (nExp || filter === 'exp') chips.push(chip('exp', 'bad', 'Expired ' + nExp));
    if (nShort || filter === 'short') chips.push(chip('short', 'warn', '≤6 months ' + nShort));
    if (nInc || filter === 'inc') chips.push(chip('inc', '', 'Incomplete ' + nInc));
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

  // ---------- camera ----------
  let stream = null, track = null, detector = null, running = false, paused = false, holdUntil = 0, wakeLock = null;
  const canvas = document.createElement('canvas');
  const cctx = canvas.getContext('2d', { willReadFrequently: true });
  const video = $('video');

  async function makeDetector() {
    if ('BarcodeDetector' in window) {
      try {
        const sup = await window.BarcodeDetector.getSupportedFormats();
        if (sup.includes('data_matrix')) {
          const want = ['data_matrix', 'qr_code', 'code_128', 'ean_13'].filter((f) => sup.includes(f));
          $('engine').textContent = 'Fast mode';
          return new window.BarcodeDetector({ formats: want });
        }
      } catch (e) {}
    }
    await new Promise((res, rej) => { const s = document.createElement('script'); s.src = 'barcode-ponyfill.js'; s.onload = res; s.onerror = rej; document.head.appendChild(s); });
    const api = window.BarcodeDetectionAPI;
    api.setZXingModuleOverrides({ locateFile: (p, pre) => p.endsWith('.wasm') ? new URL('zxing_reader.wasm', location.href).href : pre + p });
    $('engine').textContent = 'Compatible mode';
    return new api.BarcodeDetector({ formats: ['data_matrix', 'qr_code', 'code_128'] });
  }

  async function startCamera() {
    audio();
    $('camMsg').innerHTML = '<p>Starting camera…</p>';
    try {
      if (!detector) detector = await makeDetector();
      stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1080 } } });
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
    loop();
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

  async function loop() {
    if (!running) return;
    const t0 = performance.now();
    if (!paused && !document.querySelector('dialog[open]') && Date.now() > holdUntil && video.readyState >= 2 && video.videoWidth) {
      try {
        const c = cropRect();
        if (canvas.width !== Math.round(c.w) || canvas.height !== Math.round(c.h)) { canvas.width = Math.round(c.w); canvas.height = Math.round(c.h); }
        cctx.drawImage(video, c.x, c.y, c.w, c.h, 0, 0, canvas.width, canvas.height);
        const codes = await detector.detect(canvas);
        if (codes && codes.length) pick(codes, canvas.width, canvas.height);
      } catch (e) { /* keep scanning */ }
    }
    const spent = performance.now() - t0;
    setTimeout(loop, Math.max(30, 90 - spent));
  }

  function pick(codes, w, h) {
    const cx = w / 2, cy = h / 2;
    const items = codes.map((c) => {
      const b = c.boundingBox || { x: 0, y: 0, width: 0, height: 0 };
      const d = Math.hypot(b.x + b.width / 2 - cx, b.y + b.height / 2 - cy);
      return { raw: c.rawValue, p: P.parse(c.rawValue), d };
    });
    const udi = items.filter((i) => i.p.kind === 'udi').sort((a, b) => a.d - b.d);
    const chosen = udi[0] || items.filter((i) => i.p.kind !== 'unknown').sort((a, b) => a.d - b.d)[0] || items[0];
    const before = state.rows.length;
    handleRaw(chosen.raw, 'camera');
    if (state.rows.length !== before) holdUntil = Date.now() + 500; // trigger-release pause after each box
  }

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
  function downloadAudit(au) {
    au = au || state;
    if (!au.rows.length) { alert('Nothing scanned yet.'); return; }
    const blob = new Blob([buildXlsx(au)], { type: XMIME });
    const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = fileName(au);
    document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  }
  async function shareAudit(au) {
    au = au || state;
    if (!au.rows.length) { alert('Nothing scanned yet.'); return; }
    const file = new File([buildXlsx(au)], fileName(au), { type: XMIME });
    if (navigator.canShare && navigator.canShare({ files: [file] })) {
      try { await navigator.share({ files: [file], title: fileName(au), text: 'IOL stock audit — ' + (au.customer || '') + ' — ' + au.rows.length + ' boxes' }); } catch (e) {}
    } else downloadAudit(au);
  }
  $('exportBtn').onclick = () => downloadAudit();
  $('shareBtn').onclick = () => shareAudit();

  // ---------- misc buttons ----------
  $('undoBtn').onclick = () => {
    const r = state.rows[state.rows.length - 1]; if (!r) return;
    if (confirm('Remove last scan #' + state.rows.length + ' (' + (r.sn || r.raw) + ')?')) { state.rows.pop(); save(); render(); toastStatus('', 'REMOVED', r.sn || r.raw, ''); }
  };
  async function openAudit(a, msg) {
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
        a.rows.push({ full: P.fullContent(r.raw), sn: r.serial, power: r.power, powerText: r.powerText, exp: r.expiry, lot: r.lot, gtin: r.gtin, mfg: r.mfg, raw: r.raw, kind: r.kind === 'unknown' ? 'other' : r.kind, t: Date.now() });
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
  if ('serviceWorker' in navigator && location.protocol === 'https:') {
    const hadCtrl = !!navigator.serviceWorker.controller;
    navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' }).then((reg) => reg.update()).catch(() => {});
    navigator.serviceWorker.addEventListener('controllerchange', () => { if (hadCtrl && !running) location.reload(); });
  }
  window.__iol = { openLib, renderLib, flushLib, gmap: () => gmap, handleRaw, state: () => state, buildXlsx }; // for testing
})();
