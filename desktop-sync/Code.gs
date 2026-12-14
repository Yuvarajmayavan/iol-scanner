/**
 * IOL Stock Scanner — desktop sync receiver (Google Apps Script, bound to a Google Sheet)
 * Phones send every scan here; each audit gets its own tab. Rows appear on the desktop in 1-2 s.
 * Deploy: Deploy > New deployment > Web app > Execute as: Me, Who has access: Anyone.
 */
const KEY = 'CHANGE_ME';                 // shared secret; the phone app sends it with every request
const HEAD = ['S.No', 'Scanned Content', 'Serial No', 'Power', 'Expiry', 'Status', 'LOT', 'UDI-DI (GTIN)', 'Scan time', 'Scanned by', 'Device'];
const DESK_RE = /^[A-HJ-NP-Z2-9]{8}$/;   // desk codes: 8 characters, no 0/O/1/I
const C = { SNO: 1, FULL: 2, SN: 3, POW: 4, EXP: 5, STATUS: 6, LOT: 7, GTIN: 8, TIME: 9, BY: 10, DEV: 11 };

function doPost(e) {
  let body;
  try { body = JSON.parse(e.postData.contents); } catch (err) { return out({ ok: false, error: 'bad json' }); }
  const desk = body.desk ? String(body.desk) : '';
  if (desk) {
    // Desk mode: a PC page shows a random 8-character desk code as a QR; phones that scan it send here.
    if (!DESK_RE.test(desk)) return out({ ok: false, error: 'bad desk code' });
    (body.ops || []).forEach(function (op) {
      op.audit = op.audit || {};
      op.audit.name = (op.audit.name || 'Untitled audit') + ' #' + desk;
      op.audit.id = desk + ':' + op.audit.id;
    });
  } else if (body.k !== KEY) return out({ ok: false, error: 'wrong key' });
  const lock = LockService.getScriptLock();
  lock.waitLock(25000);
  try {
    const results = (body.ops || []).map(function (op) {
      try { return applyOp(op); } catch (err) { return { ok: false, error: String(err) }; }
    });
    SpreadsheetApp.flush();
    if (desk) CacheService.getScriptCache().put('v_' + desk, String(Date.now()), 21600);
    return out({ ok: true, results: results });
  } finally { lock.releaseLock(); }
}

// GET ?k=KEY                 -> status check
// GET ?k=KEY&csv=latest      -> CSV of the most recently changed audit (for Excel: Data > From Web)
// GET ?k=KEY&csv=<tab name>  -> CSV of that audit
function doGet(e) {
  const p = e.parameter || {};
  if (p.desk) return deskGet_(p);
  if (p.k !== KEY) return ContentService.createTextOutput('wrong key');
  if (!p.csv) return out({ ok: true, sheet: SpreadsheetApp.getActive().getName() });
  const ss = SpreadsheetApp.getActive();
  const sh = p.csv === 'latest' ? latestTab_() : ss.getSheetByName(p.csv);
  if (!sh) return ContentService.createTextOutput(HEAD.join(',')).setMimeType(ContentService.MimeType.CSV);
  const v = sh.getDataRange().getDisplayValues().map(function (r) { return r.slice(0, C.BY); });
  const csv = v.map(function (r) { return r.map(function (c) { return /[",\n]/.test(c) ? '"' + c.replace(/"/g, '""') + '"' : c; }).join(','); }).join('\r\n');
  return ContentService.createTextOutput(csv).setMimeType(ContentService.MimeType.CSV);
}

// GET ?desk=CODE[&v=lastVersion]  -> that desk's audits as JSON ({same:true} if nothing changed)
// GET ?desk=CODE&csv=1             -> CSV of that desk's latest audit (Excel: Data > From Web)
function deskGet_(p) {
  if (!DESK_RE.test(p.desk)) return out({ ok: false, error: 'bad desk code' });
  const cache = CacheService.getScriptCache();
  let v = cache.get('v_' + p.desk);
  if (!v) { v = String(Date.now()); cache.put('v_' + p.desk, v, 21600); }
  if (p.v && p.v === v && !p.csv) return out({ ok: true, same: true, v: v });
  const tabs = deskTabs_(p.desk);
  const rowsOf = function (sh) { return sh.getDataRange().getDisplayValues().map(function (r) { return r.slice(0, C.BY); }); };
  if (p.csv) {
    const v2 = tabs.length ? rowsOf(tabs[0]) : [HEAD.slice(0, C.BY)];
    return ContentService.createTextOutput(v2.map(function (r) { return r.map(function (c) { return /[",\n]/.test(c) ? '"' + c.replace(/"/g, '""') + '"' : c; }).join(','); }).join('\r\n')).setMimeType(ContentService.MimeType.CSV);
  }
  return out({ ok: true, v: v, tabs: tabs.map(function (sh) { return { name: sh.getName().replace(' #' + p.desk, ''), rows: rowsOf(sh) }; }) });
}
function deskTabs_(desk) {
  const ix = indexSheet_(), ss = SpreadsheetApp.getActive(), tag = ' #' + desk + ' ·';
  if (ix.getLastRow() < 2) return [];
  const seen = {}, res = [];
  ix.getRange(2, 1, ix.getLastRow() - 1, 3).getValues()
    .filter(function (r) { return String(r[1]).indexOf(tag) >= 0; })
    .sort(function (a, b) { return b[2] - a[2]; })
    .forEach(function (r) { if (!seen[r[1]]) { seen[r[1]] = 1; const sh = ss.getSheetByName(r[1]); if (sh) res.push(sh); } });
  return res;
}

function out(o) { return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON); }

// ---- audit tabs ----
function indexSheet_() {
  const ss = SpreadsheetApp.getActive();
  let ix = ss.getSheetByName('_index');
  if (!ix) { ix = ss.insertSheet('_index'); ix.appendRow(['Audit id', 'Tab', 'Last change']); ix.hideSheet(); }
  return ix;
}
function tabFor_(audit) {
  // Same customer name + same day = same tab, so every phone in the room fills one list
  const ss = SpreadsheetApp.getActive(), ix = indexSheet_(), tz = Session.getScriptTimeZone();
  const clean = String(audit.name || 'Untitled audit').replace(/[\[\]\*\?\/\\:]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 60) || 'Untitled audit';
  const want = clean + ' · ' + Utilities.formatDate(new Date(audit.started || Date.now()), tz, 'dd MMM');
  const norm = function (x) { return String(x).toLowerCase().replace(/\s+/g, ' ').trim(); };
  const ids = ix.getRange(1, 1, ix.getLastRow(), 2).getValues();
  for (let i = 1; i < ids.length; i++) {
    if (ids[i][0] !== audit.id) continue;
    ix.getRange(i + 1, 3).setValue(new Date());
    let sh = ss.getSheetByName(ids[i][1]);
    if (sh && norm(ids[i][1]) !== norm(want)) {                 // customer name corrected on the phone
      const other = ss.getSheetByName(want);
      if (!other) { sh.setName(want); renameIndex_(ix, ids[i][1], want); }
    }
    if (sh) return sh;
  }
  // another phone already started this customer today?
  const existing = ss.getSheets().filter(function (x) { return norm(x.getName()) === norm(want); })[0];
  if (existing) { ix.appendRow([audit.id, existing.getName(), new Date()]); return existing; }
  const sh = ss.insertSheet(want, 0);
  sh.appendRow(HEAD);
  sh.getRange(1, 1, 1, HEAD.length).setFontWeight('bold').setBackground('#0b3d2e').setFontColor('#ffffff');
  sh.setFrozenRows(1);
  sh.setColumnWidth(C.FULL, 470); sh.setColumnWidth(C.SNO, 50); sh.setColumnWidth(C.TIME, 150);
  sh.getRange('A:K').setNumberFormat('@');           // keep serials / GTINs as text
  sh.hideColumns(C.DEV);
  if (sh.getMaxColumns() > HEAD.length) sh.deleteColumns(HEAD.length + 1, sh.getMaxColumns() - HEAD.length);   // keep the file small
  ix.appendRow([audit.id, want, new Date()]);
  cleanupOldDesks_(ix);
  return sh;
}
// Desk-code tabs untouched for 30 days are removed, so the sheet does not fill up
function cleanupOldDesks_(ix) {
  const ss = SpreadsheetApp.getActive(), cutoff = Date.now() - 30 * 864e5;
  const v = ix.getRange(1, 1, ix.getLastRow(), 3).getValues();
  const latest = {};
  for (let i = 1; i < v.length; i++) if (String(v[i][1]).indexOf(' #') >= 0) latest[v[i][1]] = Math.max(latest[v[i][1]] || 0, new Date(v[i][2]).getTime());
  Object.keys(latest).forEach(function (name) {
    if (latest[name] < cutoff) { const sh = ss.getSheetByName(name); if (sh && ss.getSheets().length > 1) ss.deleteSheet(sh); }
  });
}
function renameIndex_(ix, from, to) {
  const v = ix.getRange(1, 2, ix.getLastRow(), 1).getValues();
  for (let i = 1; i < v.length; i++) if (v[i][0] === from) ix.getRange(i + 1, 2).setValue(to);
}
function latestTab_() {
  const ix = indexSheet_();
  if (ix.getLastRow() < 2) return null;
  const v = ix.getRange(2, 1, ix.getLastRow() - 1, 3).getValues().sort(function (a, b) { return b[2] - a[2]; });
  return SpreadsheetApp.getActive().getSheetByName(v[0][1]);
}
function findRow_(sh, key) {
  if (!key || sh.getLastRow() < 2) return -1;
  const n = sh.getLastRow() - 1;
  const sn = sh.getRange(2, C.SN, n, 1).getValues(), full = sh.getRange(2, C.FULL, n, 1).getValues();
  for (let i = 0; i < n; i++) if (String(sn[i][0]) === key || (!sn[i][0] && String(full[i][0]) === key)) return i + 2;
  return -1;
}
function renumber_(sh) {
  const n = sh.getLastRow() - 1;
  if (n > 0) sh.getRange(2, 1, n, 1).setValues(Array.from({ length: n }, function (_, i) { return [String(i + 1)]; }));
}
// write a row as plain text, so "+23.0D" and GTINs with a leading 0 are kept exactly
function putRow_(sh, at, vals) { sh.getRange(at, 1, 1, vals.length).setNumberFormat('@').setValues([vals]); }
function rowValues_(sno, r, op) {
  return [String(sno), r.full || '', r.sn || '', r.power || '', r.exp || '', r.status || 'OK', r.lot || '', r.gtin || '',
    Utilities.formatDate(new Date(r.t || Date.now()), Session.getScriptTimeZone(), 'dd-MM-yyyy HH:mm:ss'), op.by || '', op.dev || ''];
}

function applyOp(op) {
  const sh = tabFor_(op.audit), r = op.row || {};
  const key = r.sn || r.full;
  if (op.type === 'add') {
    const at = findRow_(sh, key);
    if (at > 0) {
      const ex = sh.getRange(at, 1, 1, HEAD.length).getValues()[0];
      if (String(ex[C.DEV - 1]) === op.dev) return { ok: true, already: true, sno: Number(ex[0]) };   // this phone sent it before
      return { ok: true, dup: true, sno: Number(ex[0]), by: ex[C.BY - 1] || 'another phone' };
    }
    const sno = sh.getLastRow();   // header is row 1
    putRow_(sh, sno + 1, rowValues_(sno, r, op));
    return { ok: true, sno: sno };
  }
  if (op.type === 'update') {
    const at = findRow_(sh, op.oldKey || key);
    if (at < 0) { const sno = sh.getLastRow(); putRow_(sh, sno + 1, rowValues_(sno, r, op)); return { ok: true, sno: sno }; }
    const sno = sh.getRange(at, 1).getValue();
    putRow_(sh, at, rowValues_(sno, r, op));
    return { ok: true, sno: Number(sno) };
  }
  if (op.type === 'delete') {
    const at = findRow_(sh, op.oldKey || key);
    if (at > 0) { sh.deleteRow(at); renumber_(sh); }
    return { ok: true };
  }
  return { ok: false, error: 'unknown op' };
}
