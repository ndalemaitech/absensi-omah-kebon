/**
 * gasHarness.js — menjalankan apps-script/Code.gs ASLI di Node (bukan port
 * seperti mockBackend.js). API Apps Script yang dipakai Code.gs (SpreadsheetApp,
 * Utilities, LockService, ContentService, DriveApp, Logger) diganti tiruan
 * kecil di bawah, Sheet = array baris di memori. Jam "sekarang" bisa diatur
 * (setNow) supaya skenario shift lewat tengah malam bisa diuji.
 *
 * Dipakai oleh e2e-shift.test.js: frontend asli (jsdom) → Code.gs asli.
 */
'use strict';

var fs = require('fs');
var path = require('path');
var vm = require('vm');
var crypto = require('crypto');

var KODE = fs.readFileSync(path.join(__dirname, '..', 'apps-script', 'Code.gs'), 'utf8');

function buatHarness() {
  var nowMs = Date.now();
  var RealDate = Date;

  class FakeDate extends RealDate {
    constructor() {
      if (arguments.length === 0) super(nowMs);
      else super(...arguments);
    }
    static now() { return nowMs; }
  }

  // ---- Utilities.formatDate (pola yang dipakai Code.gs saja) ----
  function bagian(d, tz) {
    var p = {};
    new Intl.DateTimeFormat('en-GB', {
      timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23'
    }).formatToParts(d).forEach(function (x) { p[x.type] = x.value; });
    return p;
  }
  function formatDate(d, tz, pola) {
    var p = bagian(d, tz);
    return pola
      .replace('yyyy', p.year).replace('MM', p.month).replace('dd', p.day)
      .replace('HH', p.hour).replace('mm', p.minute).replace('ss', p.second);
  }

  // ---- Sheet tiruan ----
  var sheets = {};

  function buatSheet(nama, rows) {
    var data = rows;
    function lebar() {
      return data.reduce(function (m, r) { return Math.max(m, r.length); }, 0);
    }
    function sel(r, c) { // 1-based
      while (data.length < r) data.push([]);
      var row = data[r - 1];
      while (row.length < c) row.push('');
      return { row: row, idx: c - 1 };
    }
    function range(r, c, nr, nc) {
      nr = nr || 1; nc = nc || 1;
      var obj = {
        getValues: function () {
          var out = [];
          for (var i = 0; i < nr; i++) {
            var baris = [];
            for (var j = 0; j < nc; j++) {
              var rr = data[r - 1 + i] || [];
              var v = rr[c - 1 + j];
              baris.push(v === undefined || v === null ? '' : v);
            }
            out.push(baris);
          }
          return out;
        },
        setValue: function (v) { var s = sel(r, c); s.row[s.idx] = v; return obj; },
        setValues: function (vals) {
          for (var i = 0; i < vals.length; i++) {
            for (var j = 0; j < vals[i].length; j++) {
              var s = sel(r + i, c + j); s.row[s.idx] = vals[i][j];
            }
          }
          return obj;
        },
        setNumberFormat: function () { return obj; },
        setFontWeight: function () { return obj; }
      };
      return obj;
    }
    return {
      _data: data,
      getDataRange: function () { return range(1, 1, Math.max(data.length, 1), Math.max(lebar(), 1)); },
      getRange: function (a, b, c, d) {
        if (typeof a === 'string') return range(1, 1, 1, 1); // 'H:H' dsb — cuma format
        return range(a, b, c, d);
      },
      appendRow: function (row) {
        var baru = row.slice();
        // Sheet live (format Table) mengubah teks tanggal di kolom D Absensi jadi
        // nilai Date — ditiru supaya normalisasiTanggal ikut teruji.
        if (nama === 'Absensi' && /^\d{4}-\d{2}-\d{2}$/.test(baru[3])) baru[3] = new FakeDate(baru[3] + 'T00:00:00+07:00');
        data.push(baru);
      },
      getLastColumn: function () { return lebar(); },
      getLastRow: function () { return data.length; },
      setFrozenRows: function () {}
    };
  }

  var ss = {
    getSheetByName: function (n) { return sheets[n] || null; },
    insertSheet: function (n) { sheets[n] = buatSheet(n, []); return sheets[n]; },
    getSheets: function () { return Object.keys(sheets).map(function (k) { return sheets[k]; }); },
    deleteSheet: function () {}
  };

  var context = {
    Date: FakeDate,
    Math: Math, JSON: JSON, String: String, Number: Number, parseInt: parseInt,
    parseFloat: parseFloat, isNaN: isNaN, Object: Object, Array: Array, RegExp: RegExp, Error: Error,
    SpreadsheetApp: { getActiveSpreadsheet: function () { return ss; } },
    Utilities: {
      formatDate: formatDate,
      DigestAlgorithm: { SHA_256: 'sha256' },
      Charset: { UTF_8: 'utf8' },
      computeDigest: function (alg, s) {
        return Array.prototype.map.call(crypto.createHash('sha256').update(s, 'utf8').digest(), function (b) {
          return b > 127 ? b - 256 : b; // Apps Script mengembalikan byte bertanda
        });
      },
      base64Decode: function (s) { return Buffer.from(s, 'base64'); },
      newBlob: function () { return {}; }
    },
    LockService: { getScriptLock: function () { return { waitLock: function () {}, releaseLock: function () {} }; } },
    ContentService: {
      MimeType: { JSON: 'json' },
      createTextOutput: function (s) { return { teks: s, setMimeType: function () { return this; } }; }
    },
    DriveApp: {
      Access: {}, Permission: {},
      getFoldersByName: function () { return { hasNext: function () { return false; } }; },
      createFolder: function () {
        return { createFile: function () { return { setSharing: function () {}, getUrl: function () { return 'https://drive.test/lampiran'; } }; } };
      }
    },
    Logger: { log: function () {} }
  };
  vm.createContext(context);
  vm.runInContext(KODE, context, { filename: 'Code.gs' });

  return {
    Date: FakeDate,
    // iso dgn offset, mis. '2026-10-19T22:58:00+07:00'
    setNow: function (iso) { nowMs = new RealDate(iso).getTime(); },
    isiSheet: function (nama, rows) { sheets[nama] = buatSheet(nama, rows); },
    data: function (nama) { return sheets[nama]._data; },
    setupSheet: function () { context.setupSheet(); },
    doGet: function (params) { return JSON.parse(context.doGet({ parameter: params }).teks); },
    doPost: function (body) { return JSON.parse(context.doPost({ postData: { contents: JSON.stringify(body) } }).teks); },
    fn: function (nama) { return context[nama]; }
  };
}

module.exports = { buatHarness: buatHarness };
