/* IOL label parser — GS1 UDI (DataMatrix / QR / GS1-128), EAN/UPC product barcodes, plain text fallback.
   Works in the browser (window.IOLParser) and in Node (module.exports) for tests. */
(function (root) {
  'use strict';
  const GS = '\x1d';
  const FIXED = { '00': 18, '01': 14, '02': 14, '11': 6, '12': 6, '13': 6, '15': 6, '16': 6, '17': 6, '20': 2 };
  const VAR3 = ['240', '241', '250', '251', '253', '254'];
  const VAR2 = ['10', '21', '22', '30', '37', '90', '91', '92', '93', '94', '95', '96', '97', '98', '99'];
  const LINEAR = ['code_128', 'code_39', 'code_93', 'codabar', 'ean_13', 'ean_8', 'upc_a', 'upc_e', 'itf'];   // 1D barcodes
  const PRODUCT = ['ean_13', 'ean_8', 'upc_a', 'upc_e', 'itf'];
  const LOT_RE = /^[A-Z]{2}\d{2}[A-Z]\d{8}$/;   // Biotech LOT, e.g. HC25G02382300

  function clean(raw) {
    return String(raw || '')
      .replace(/^\](d2|Q3|C1|e0|d1)/, '') // symbology identifiers
      .replace(/[è\u001d]/g, GS)       // some scanners send FNC1 as è
      .replace(/<GS>|\{GS\}|\[GS\]/gi, GS)
      .replace(/^\x1d+/, '')
      .replace(/[\r\n]+$/, '')
      .trim();
  }

  // Parse GS1 element string. Returns {ai: value} or null.
  // strict (1D barcodes): plain Code 128 serials can start with 10/21 too, so a barcode only
  // counts as GS1 when it has a GS separator, a GTIN at the start, brackets or a ]C1 prefix
  function parseGS1(raw, strict) {
    const s = clean(raw);
    if (!s) return null;
    if (strict && !/^\](C1|e0|d2|Q3)/.test(String(raw)) && s.indexOf(GS) < 0 && !/^(01|02|00)\d{14}/.test(s) && !/^\(\d{2,4}\)/.test(s)) return null;
    const out = {}; const order = [];
    Object.defineProperty(out, '_order', { value: order, enumerable: false });
    // Human-readable form: (01)0890...(11)250700(17)290600(10)HC..(21)123
    if (/^\(\d{2,4}\)/.test(s)) {
      const re = /\((\d{2,4})\)\s*([^(]*)/g;
      let m;
      while ((m = re.exec(s))) { out[m[1]] = m[2].replace(GS, '').trim(); order.push(m[1]); }
      return out['01'] || out['21'] || out['10'] ? out : null;
    }
    if (!/^(01|02|00)\d{14}/.test(s) && !/^(10|21|17|11)/.test(s)) return null;
    let i = 0;
    while (i < s.length) {
      if (s[i] === GS) { i++; continue; }
      const a2 = s.substr(i, 2), a3 = s.substr(i, 3);
      if (FIXED[a2]) {
        const v = s.substr(i + 2, FIXED[a2]);
        if (v.length !== FIXED[a2] || !/^\d+$/.test(v)) break;
        out[a2] = v; order.push(a2); i += 2 + FIXED[a2]; continue;
      }
      const ai = VAR3.includes(a3) ? a3 : (VAR2.includes(a2) ? a2 : null);
      if (!ai) break;
      let j = s.indexOf(GS, i + ai.length);
      if (j < 0) j = s.length;
      out[ai] = s.substring(i + ai.length, j); order.push(ai);
      i = j;
    }
    if (!out['01'] && !out['21']) return null;
    fixMissingSeparator(out);
    return out;
  }

  // If the reader dropped the GS separator, LOT(10) swallows SERIAL(21).
  function fixMissingSeparator(o) {
    if (!o['10'] || o['21']) return;
    const lot = o['10'];
    let m = lot.match(/^([A-Z]{2}\d{2}[A-Z]\d{8})21(\d{5,15})$/); // Biotech lot pattern
    if (!m && lot.length > 20) m = lot.match(/^(.{6,20}?)21(\d{6,12})$/);
    if (m) { o['10'] = m[1]; o['21'] = m[2]; if (o._order) { const k = o._order.indexOf('10'); o._order.splice(k + 1, 0, '21'); } }
  }

  function fmtPower(v) {
    if (v == null || isNaN(v)) return '';
    const sign = v < 0 ? '-' : '+';
    const a = Math.abs(v);
    const txt = (Math.round(a * 100) % 50 === 0) ? a.toFixed(1) : a.toFixed(2);
    return sign + txt + 'D';
  }

  // Biotech LOT: last 4 digits = power x 100  (HC25G02382300 -> +23.0D)
  function powerFromLot(lot) {
    const m = String(lot || '').match(/(\d{4})$/);
    if (!m) return null;
    const v = parseInt(m[1], 10) / 100;
    if (v < 0 || v > 40) return null;
    if (Math.round(v * 100) % 25 !== 0) return null; // IOL powers step 0.25/0.5
    return v;
  }

  function yymmddToExpiry(v) {
    if (!/^\d{6}$/.test(v || '')) return '';
    const yy = +v.substr(0, 2), mm = +v.substr(2, 2);
    if (mm < 1 || mm > 12) return '';
    return (2000 + yy) + '/' + String(mm).padStart(2, '0');
  }

  // Plain-text fallback (manual typing, or a QR with readable text)
  function parseText(raw) {
    const s = String(raw || '').trim();
    if (!s) return null;
    // Back-label QR: "SERIAL POWER LOT YYYY/MM", e.g. "122583798 14.0 HC24G09951400 2028/07"
    const b = s.match(/^(\d{6,15})\s+([+-]?\d{1,2}(?:\.\d{1,2})?)\s*D?\s+([A-Z]{1,4}\d{2}[A-Z]\d{4,})\s+(20\d{2})\s*[\/.-]\s*(\d{1,2})$/i);
    if (b && +b[5] >= 1 && +b[5] <= 12) return { serial: b[1], power: parseFloat(b[2]), lot: b[3].toUpperCase(), expiry: b[4] + '/' + b[5].padStart(2, '0') };
    const r = {};
    let rest = s;
    const p = s.match(/(?:power|diopter|se)?[^\d+-]{0,12}([+-]?\d{1,2}(?:\.\d{1,2}))\s*D\b/i);
    if (p) { r.power = parseFloat(p[1]); rest = rest.replace(p[0], ' '); }
    let e = rest.match(/\b(20\d{2})\s*[\/.-]\s*(0?[1-9]|1[0-2])\b/);
    if (e) { r.expiry = e[1] + '/' + e[2].padStart(2, '0'); rest = rest.replace(e[0], ' '); }
    else {
      e = rest.match(/\b(0?[1-9]|1[0-2])\s*[\/.-]\s*(20\d{2})\b/);
      if (e) { r.expiry = e[2] + '/' + e[1].padStart(2, '0'); rest = rest.replace(e[0], ' '); }
    }
    const sn = rest.match(/(?:S\/?N|serial(?:\s*no)?)\s*[:#-]?\s*([A-Z0-9]{5,20})/i) || rest.match(/\b(\d{6,15})\b/);
    if (sn) r.serial = sn[1];
    const lot = s.match(/\bLOT\s*[:#-]?\s*([A-Z0-9]{5,20})/i);
    if (lot) r.lot = lot[1];
    if (r.power == null && r.lot) { const pv = powerFromLot(r.lot); if (pv != null) r.power = pv; }
    return (r.serial || r.power != null || r.expiry) ? r : null;
  }

  // Full code content as text: GS1 codes in label form (01)...(11)...(17)...(10)...(21)...
  // other codes as scanned, minus control characters Excel cannot store
  function fullContent(raw, fmt) {
    const g = parseGS1(raw, LINEAR.includes(fmt));
    if (g) {
      const keys = (g._order && g._order.length) ? g._order : Object.keys(g);
      const seen = {};
      return keys.filter((k) => !seen[k] && (seen[k] = 1)).map((k) => '(' + k + ')' + g[k]).join('');
    }
    return String(raw || '').replace(/\x1d/g, ' ').replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, '').trim();
  }

  // GS1 mod-10 check digit — a misread digit fails this
  function gtinOk(g) {
    if (!/^\d{14}$/.test(g || '')) return false;
    let sum = 0;
    for (let i = 0; i < 13; i++) sum += (+g[i]) * (i % 2 === 0 ? 3 : 1);
    return (10 - (sum % 10)) % 10 === +g[13];
  }
  const dateOk = (v) => !v || (/^\d{6}$/.test(v) && +v.substr(2, 2) >= 1 && +v.substr(2, 2) <= 12);

  /* Main entry. Returns:
     {kind:'udi'|'product'|'serial'|'text'|'unknown'|'bad', serial, power(number|null), powerText, expiry, lot, gtin, mfg, raw}
     fmt: the code type the camera reported (code_128, ean_13, data_matrix...), or '' when typed */
  function parse(raw, fmt) {
    const base = { raw: String(raw || ''), serial: '', power: null, powerText: '', expiry: '', lot: '', gtin: '', mfg: '' };
    fmt = fmt || '';
    // EAN / UPC / ITF-14: a product code (GTIN), the same on every box of that product
    if (PRODUCT.includes(fmt)) {
      const d = clean(raw).replace(/\s+/g, '');
      const g14 = fmt === 'upc_e' ? '' : (/^(\d{8}|\d{12,14})$/.test(d) ? d.padStart(14, '0') : '');
      if (fmt === 'upc_e' ? !/^\d{6,8}$/.test(d) : !gtinOk(g14)) return Object.assign(base, { kind: 'bad' });
      if (fmt === 'itf' && d.length !== 14) return Object.assign(base, { kind: 'bad' });
      return Object.assign(base, { kind: 'product', gtin: g14 });
    }
    const g = parseGS1(raw, LINEAR.includes(fmt));
    if (g) {
      if ((g['01'] && !gtinOk(g['01'])) || !dateOk(g['17']) || !dateOk(g['11'])) return Object.assign(base, { kind: 'bad' });
      const r = Object.assign(base, {
        kind: 'udi', serial: g['21'] || '', lot: g['10'] || '', gtin: g['01'] || '',
        expiry: yymmddToExpiry(g['17']), mfg: yymmddToExpiry(g['11'])
      });
      r.power = powerFromLot(r.lot);
      r.powerText = fmtPower(r.power);
      return r;
    }
    const c = clean(raw);
    if (/^[A-Z0-9]{6,15}$/i.test(c) && /\d{5}/.test(c) && !LOT_RE.test(c)) {
      return Object.assign(base, { kind: 'serial', serial: c });
    }
    const t = parseText(raw);
    if (t) {
      return Object.assign(base, {
        kind: 'text', serial: t.serial || '', power: t.power != null ? t.power : null,
        powerText: fmtPower(t.power), expiry: t.expiry || '', lot: t.lot || ''
      });
    }
    return Object.assign(base, { kind: 'unknown' });
  }

  // 'expired' | 'short' (<=6 months left) | 'ok' | ''
  function expiryStatus(expiry, now) {
    const m = String(expiry || '').match(/^(\d{4})\/(\d{2})$/);
    if (!m) return '';
    now = now || new Date();
    const exp = (+m[1]) * 12 + (+m[2] - 1);           // valid till end of this month
    const cur = now.getFullYear() * 12 + now.getMonth();
    if (exp < cur) return 'expired';
    if (exp - cur <= 6) return 'short';
    return 'ok';
  }

  // Display name of a code type
  const NAMES = { data_matrix: 'DataMatrix', qr_code: 'QR code', code_128: 'Code 128', code_39: 'Code 39', code_93: 'Code 93', codabar: 'Codabar',
    ean_13: 'EAN-13', ean_8: 'EAN-8', upc_a: 'UPC-A', upc_e: 'UPC-E', itf: 'ITF-14', pdf417: 'PDF417', aztec: 'Aztec', typed: 'Typed or USB scanner' };
  function fmtName(fmt, kind) { return fmt === 'code_128' && kind === 'udi' ? 'GS1-128' : (NAMES[fmt] || ''); }

  const api = { gtinOk, parse, fullContent, parseGS1, powerFromLot, fmtPower, yymmddToExpiry, expiryStatus, fmtName, LINEAR, GS };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.IOLParser = api;
})(typeof window !== 'undefined' ? window : globalThis);
