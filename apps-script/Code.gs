/**
 * Absensi Omah Kebon — Backend (Google Apps Script Web App)
 * Vendor: Ndalem AI Tech
 *
 * Endpoint karyawan (routing berbasis parameter "action"):
 *   GET  ?action=getKaryawan                 → daftar karyawan aktif untuk dropdown
 *   POST action=login   {id_karyawan, pin, buat_baru}  → verifikasi PIN / set PIN baru
 *   POST action=absen   {id_karyawan, lat, lng, tipe_absen} → catat absen
 *        tipe_absen: "MASUK", "PULANG", "MULAI_LEMBUR", atau "SELESAI_LEMBUR" SAJA.
 *        - Semua tipe ini wajib sertakan lat/lng (perlu verifikasi lokasi).
 *        - PULANG ditolak kalau belum ada MASUK di sesi yang berlaku (hari ini,
 *          atau kemarin utk shift lewat tengah malam — lihat cariSesiBerlaku).
 *        - SELESAI_LEMBUR ditolak kalau belum ada MULAI_LEMBUR (aturan sesi sama).
 *        - Ditolak kalau hari itu sudah ada Cuti/Sakit/Izin yang DISETUJUI
 *          (lihat fitur Pengajuan Izin di bawah — cuti/sakit/izin TIDAK BISA
 *          di-self-report langsung dari layar absen).
 *        - Absen MASUK dinilai terlambat/tidak (kolom status_waktu di tab Absensi,
 *          LIHAT hitungStatusWaktu) — HANYA info utk admin, TIDAK muncul di respons
 *          ke karyawan (layar karyawan sengaja tidak berubah).
 *   GET  ?action=riwayat&id_karyawan=..&bulan=YYYY-MM → data absen 1 bulan
 *   GET  ?action=statusAbsen&id_karyawan=..   → status 4 tombol layar Absen (sesi berlaku)
 *
 * id_karyawan = "OKT" + NIK (mis. OKT123456). Nama kolom/parameter tetap
 * id_karyawan di seluruh tab & API — cuma isinya yang berformat NIK.
 *
 * Endpoint admin dashboard:
 *   GET  ?action=getDaftarAdmin              → daftar semua akun admin
 *   POST action=adminLogin {id_admin, pin}   → verifikasi PIN admin / set PIN pertama kali
 *   POST action=adminGantiPin {id_admin, pin_lama, pin_baru} → ganti PIN sendiri
 *   POST action=adminSimpanAkun {actor_id_admin, mode, ...}  → KHUSUS OWNER: kelola akun admin
 *        mode: 'tambah' {nama, role} — role BEBAS teks (bukan lagi dropdown 3 pilihan
 *              tetap), akun baru default SEMUA izin OFF kecuali role persis 'OWNER'/
 *              'HR'/'REKAP' (kompatibel dgn default lama) — Owner tinggal centang
 *              manual dari tabel Kelola Akun setelah dibuat.
 *            | 'reset_pin' {target_id_admin} | 'nonaktifkan'/'aktifkan' {target_id_admin}
 *            | 'edit_izin' {target_id_admin, izin_approve_pengajuan?, izin_verifikasi_lembur?,
 *                            izin_lihat_rekap_gaji?, izin_lihat_pengajuan?}
 *   GET  ?action=getAntreanLembur&actor_id_admin=..         → sesi lembur belum diverifikasi
 *   POST action=verifikasiLembur {actor_id_admin, id_karyawan, tanggal}
 *   GET  ?action=getRekapGaji&actor_id_admin=..&bulan=YYYY-MM[&id_karyawan=..][&divisi=..][&tanggal_mulai=..&tanggal_selesai=..]
 *        → rekap per karyawan: divisi, hari_kerja, terlambat (jumlah absen MASUK
 *          berstatus TERLAMBAT), hari_izin (Sakit+Izin), hari_cuti,
 *          menit_lembur_terverifikasi. Filter: bulan (default) ATAU rentang custom
 *          (tanggal_mulai+tanggal_selesai, override bulan kalau keduanya diisi),
 *          plus id_karyawan dan/atau divisi opsional.
 *
 * Endpoint Pengajuan Izin (Cuti/Sakit/Izin):
 *   POST action=ajukanIzin {id_karyawan, tipe_izin, tanggal_mulai, tanggal_selesai, alasan,
 *                            lampiran_base64?, lampiran_mime?, lampiran_nama?}
 *        tipe_izin: CUTI/SAKIT/IZIN. CUTI dibatasi MAKS 2 HARI per pengajuan.
 *   GET  ?action=getPengajuanSaya&id_karyawan=..
 *   GET  ?action=getAntreanPengajuan&actor_id_admin=..  → daftar PENDING, tiap item CUTI
 *        disertai sisa_kuota_cuti (info bantu keputusan Owner).
 *   POST action=putuskanPengajuan {actor_id_admin, id_pengajuan, keputusan}
 *        → keputusan: DISETUJUI/DITOLAK. TANPA catatan admin (langsung eksekusi,
 *          tidak ada dialog isi catatan). Kalau DISETUJUI, tulis ke Absensi utk
 *          SETIAP tanggal dalam rentang (lihat tulisAbsenTidakHadir).
 *
 * Endpoint Kuota Cuti:
 *   GET  ?action=getKuotaCuti&actor_id_admin=..   → KHUSUS OWNER: daftar semua
 *        karyawan aktif + kuota (12 hari/thn setelah 1 thn kerja, tanpa pro-rata,
 *        tanpa carry-over, kecuali Owner override manual) + terpakai + sisa.
 *   POST action=setKuotaCutiOverride {actor_id_admin, id_karyawan, override}
 *        → KHUSUS OWNER: set/hapus (override='' utk hapus) jatah cuti manual
 *          per karyawan, menimpa perhitungan otomatis.
 *   GET  ?action=getKuotaCutiSaya&id_karyawan=..  → publik (karyawan cek jatah sendiri
 *        sebelum ajukan Cuti), sama filosofi dgn getKaryawan (trust berbasis device).
 *
 * Model izin admin: role OWNER selalu boleh semua aksi (bypass semua pengecekan izin).
 * Role lain diatur lewat kolom izin_* yang bisa diubah OWNER kapan saja lewat
 * adminSimpanAkun mode 'edit_izin'. Satu-satunya hal yang TETAP hardcode: hanya
 * role === 'OWNER' yang boleh memanggil adminSimpanAkun / getKuotaCuti / setKuotaCutiOverride.
 *
 * Script ini HARUS bound ke Google Sheet-nya (dibuat lewat menu
 * Extensions → Apps Script dari dalam Sheet).
 *
 * Setup awal / migrasi: jalankan fungsi setupSheet() dari editor Apps Script untuk
 * membuat/migrasi tab Karyawan, Absensi, Config, Admin, dan Pengajuan. AMAN
 * dijalankan ulang kapan saja (idempotent).
 */

var TIMEZONE = 'Asia/Jakarta';

var SHEET_KARYAWAN = 'Karyawan';
var SHEET_ABSENSI = 'Absensi';
var SHEET_CONFIG = 'Config';
var SHEET_ADMIN = 'Admin';
var SHEET_PENGAJUAN = 'Pengajuan';

// Nilai default tab Config (Fase A — build & testing)
var DEFAULT_CONFIG = {
  lokasi_kantor_lat: -7.3234422729931525,
  lokasi_kantor_lng: 110.19331425092193,
  radius_toleransi_m: 1000,
  toleransi_terlambat_menit: 15
};

// Posisi kolom (0-based) yang ditambahkan belakangan — dibaca lewat konstanta
// supaya jelas, dan aman kalau Sheet lama belum dimigrasi (nilai undefined
// diperlakukan sebagai kosong).
var KOL_KARYAWAN_DIVISI = 6;
var KOL_KARYAWAN_JAM_KERJA = 7;
var KOL_ABSENSI_STATUS_WAKTU = 14;

// ===================== ROUTING =====================

function doGet(e) {
  try {
    var action = (e.parameter.action || '').trim();
    if (action === 'getKaryawan') return jsonOut(handleGetKaryawan());
    if (action === 'riwayat') return jsonOut(handleRiwayat(e.parameter));
    if (action === 'statusAbsen') return jsonOut(handleStatusAbsen(e.parameter.id_karyawan));
    if (action === 'getDaftarAdmin') return jsonOut(handleGetDaftarAdmin());
    if (action === 'getAntreanLembur') return jsonOut(handleGetAntreanLembur(e.parameter.actor_id_admin));
    if (action === 'getRekapGaji') return jsonOut(handleGetRekapGaji(e.parameter.actor_id_admin, e.parameter));
    if (action === 'getPengajuanSaya') return jsonOut(handleGetPengajuanSaya(e.parameter.id_karyawan));
    if (action === 'getAntreanPengajuan') return jsonOut(handleGetAntreanPengajuan(e.parameter.actor_id_admin));
    if (action === 'getKuotaCuti') return jsonOut(handleGetKuotaCuti(e.parameter.actor_id_admin));
    if (action === 'getKuotaCutiSaya') return jsonOut(handleGetKuotaCutiSaya(e.parameter.id_karyawan));
    return jsonOut({ ok: false, error: 'Action tidak dikenal: ' + action });
  } catch (err) {
    return jsonOut({ ok: false, error: String(err) });
  }
}

function doPost(e) {
  try {
    var body = JSON.parse(e.postData.contents || '{}');
    var action = (body.action || '').trim();
    if (action === 'login') return jsonOut(handleLogin(body));
    if (action === 'absen') return jsonOut(handleAbsen(body));
    if (action === 'adminLogin') return jsonOut(handleAdminLogin(body));
    if (action === 'adminGantiPin') return jsonOut(handleAdminGantiPin(body));
    if (action === 'adminSimpanAkun') return jsonOut(handleAdminSimpanAkun(body));
    if (action === 'verifikasiLembur') return jsonOut(handleVerifikasiLembur(body));
    if (action === 'ajukanIzin') return jsonOut(handleAjukanIzin(body));
    if (action === 'putuskanPengajuan') return jsonOut(handlePutuskanPengajuan(body));
    if (action === 'setKuotaCutiOverride') return jsonOut(handleSetKuotaCutiOverride(body));
    return jsonOut({ ok: false, error: 'Action tidak dikenal: ' + action });
  } catch (err) {
    return jsonOut({ ok: false, error: String(err) });
  }
}

function jsonOut(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(
    ContentService.MimeType.JSON
  );
}

// ===================== ENDPOINT: getKaryawan =====================

function handleGetKaryawan() {
  var rows = getSheet(SHEET_KARYAWAN).getDataRange().getValues();
  var list = [];
  for (var i = 1; i < rows.length; i++) {
    var r = rows[i];
    if (!r[0]) continue; // baris kosong
    if (String(r[3]).trim().toLowerCase() !== 'aktif') continue;
    list.push({
      id_karyawan: String(r[0]).trim(),
      nama: String(r[1]).trim(),
      // pin_hash kosong → frontend tampilkan layar "Buat PIN Baru"
      perlu_pin_baru: String(r[2]).trim() === '',
      // Dipakai dashboard admin (filter divisi). Layar karyawan mengabaikannya.
      divisi: teksSel(r[KOL_KARYAWAN_DIVISI])
    });
  }
  return { ok: true, karyawan: list };
}

// ===================== ENDPOINT: login =====================

function handleLogin(body) {
  var id = String(body.id_karyawan || '').trim();
  var pin = String(body.pin || '').trim();
  if (!id || !/^\d{4}$/.test(pin)) {
    return { ok: false, error: 'PIN harus 4 angka.' };
  }

  var sheet = getSheet(SHEET_KARYAWAN);
  var rows = sheet.getDataRange().getValues();
  for (var i = 1; i < rows.length; i++) {
    if (String(rows[i][0]).trim() !== id) continue;
    if (String(rows[i][3]).trim().toLowerCase() !== 'aktif') {
      return { ok: false, error: 'Karyawan sudah tidak aktif. Hubungi admin.' };
    }
    var nama = String(rows[i][1]).trim();
    var storedHash = String(rows[i][2]).trim();

    if (storedHash === '') {
      // pin_hash kosong → PIN yang dikirim disimpan sebagai PIN baru
      sheet.getRange(i + 1, 3).setValue(hashPin(id, pin));
      return { ok: true, id_karyawan: id, nama: nama, pin_baru_dibuat: true };
    }

    if (hashPin(id, pin) === storedHash) {
      return { ok: true, id_karyawan: id, nama: nama, pin_baru_dibuat: false };
    }
    return { ok: false, error: 'PIN salah. Coba lagi.' };
  }
  return { ok: false, error: 'Karyawan tidak ditemukan.' };
}

function hashPin(idPemilik, pin) {
  // Salt dengan id pemilik (karyawan ATAU admin) supaya PIN sama tidak
  // menghasilkan hash sama antar akun.
  var digest = Utilities.computeDigest(
    Utilities.DigestAlgorithm.SHA_256,
    idPemilik + ':' + pin,
    Utilities.Charset.UTF_8
  );
  return digest
    .map(function (b) {
      var v = (b + 256) % 256;
      return (v < 16 ? '0' : '') + v.toString(16);
    })
    .join('');
}

// ===================== ENDPOINT: absen =====================

// action=absen HANYA menerima 4 tipe ini (kelompok Hadir + Lembur). Cuti/Sakit/
// Izin TIDAK BISA di-self-report langsung dari sini — semua lewat alur
// Pengajuan Izin (ajukanIzin → approval Owner → baru ditulis ke Absensi lewat
// tulisAbsenTidakHadir). Lihat komentar atas file.
var KELOMPOK_HADIR = ['MASUK', 'PULANG'];
var KELOMPOK_LEMBUR = ['MULAI_LEMBUR', 'SELESAI_LEMBUR'];
var TIPE_ABSEN_LANGSUNG = KELOMPOK_HADIR.concat(KELOMPOK_LEMBUR);
// Kelompok "tidak hadir" — 3 tipe (Cuti/Sakit/Izin — tipe OFF sudah dihapus,
// dulu terwakili sendiri, sekarang cukup lewat Izin). Semuanya datang dari
// Pengajuan Izin yang disetujui. Saling eksklusif satu sama lain DAN eksklusif
// terhadap Hadir+Lembur (lihat tulisAbsenTidakHadir).
var KELOMPOK_TIDAK_HADIR = ['CUTI', 'SAKIT', 'IZIN'];
var LABEL_TIPE = {
  MASUK: 'masuk',
  PULANG: 'pulang',
  MULAI_LEMBUR: 'mulai lembur',
  SELESAI_LEMBUR: 'selesai lembur',
  CUTI: 'cuti',
  SAKIT: 'sakit',
  IZIN: 'izin'
};

function handleAbsen(body) {
  var id = String(body.id_karyawan || '').trim();
  var tipe = String(body.tipe_absen || 'MASUK').trim().toUpperCase();
  if (!id) return { ok: false, error: 'id_karyawan wajib diisi.' };
  if (TIPE_ABSEN_LANGSUNG.indexOf(tipe) === -1) {
    if (KELOMPOK_TIDAK_HADIR.indexOf(tipe) !== -1) {
      return { ok: false, error: 'Cuti/Sakit/Izin sekarang lewat menu "Ajukan Izin", bukan absen langsung.' };
    }
    return { ok: false, error: 'tipe_absen tidak dikenal: ' + tipe };
  }

  var lat = parseFloat(body.lat);
  var lng = parseFloat(body.lng);
  if (isNaN(lat) || isNaN(lng)) {
    return { ok: false, error: 'Lokasi GPS tidak terbaca. Coba lagi.' };
  }

  var karyawan = findKaryawan(id);
  if (!karyawan) return { ok: false, error: 'Karyawan tidak ditemukan.' };
  if (karyawan.status.toLowerCase() !== 'aktif') {
    return { ok: false, error: 'Karyawan sudah tidak aktif. Hubungi admin.' };
  }

  // LockService: cegah double-submit menulis dua baris di waktu bersamaan
  var lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    var now = new Date();
    var tanggal = Utilities.formatDate(now, TIMEZONE, 'yyyy-MM-dd');
    var waktu = Utilities.formatDate(now, TIMEZONE, 'HH:mm:ss');

    // Pulang cuma masuk akal kalau sudah Masuk (sama: Selesai Lembur butuh
    // Mulai Lembur). Pasangannya dicari per SESI, bukan per tanggal, supaya
    // shift lewat tengah malam bisa ditutup keesokan harinya — lihat
    // cariSesiBerlaku. Baris penutup memakai tanggal sesi (tanggal Masuk).
    var tanggalSesi = tanggal;
    var catatan = '';
    if (PASANGAN_TUTUP[tipe]) {
      var sesi = cariSesiBerlaku(getSheet(SHEET_ABSENSI).getDataRange().getValues(), id, PASANGAN_TUTUP[tipe], tipe, now);
      if (!sesi) {
        return {
          ok: false,
          error: tipe === 'PULANG'
            ? 'Anda belum absen masuk hari ini. Absen masuk dulu.'
            : 'Anda belum mulai lembur hari ini. Mulai lembur dulu.'
        };
      }
      tanggalSesi = sesi.tanggal;
      if (sesi.kemarin) catatan = 'Lewat tengah malam, dicatat ' + tanggal + ' ' + waktu;
    }

    // Kalau tanggal itu sudah ada Cuti/Sakit/Izin yang DISETUJUI (ditulis lewat
    // tulisAbsenTidakHadir), tolak absen Hadir/Lembur hari itu.
    for (var i = 0; i < KELOMPOK_TIDAK_HADIR.length; i++) {
      var bentrok = cariAbsenHariIni(id, tanggalSesi, KELOMPOK_TIDAK_HADIR[i]);
      if (bentrok) {
        return {
          ok: false,
          error: 'Hari ini sudah ditandai ' + LABEL_TIPE[KELOMPOK_TIDAK_HADIR[i]].toUpperCase() + ', tidak bisa ' + LABEL_TIPE[tipe] + '.'
        };
      }
    }

    var sudah = cariAbsenHariIni(id, tanggalSesi, tipe);
    if (sudah) {
      return {
        ok: true,
        sudah_absen: true,
        tipe_absen: tipe,
        tanggal: tanggalSesi,
        waktu: sudah.waktu,
        pesan: 'Sudah tercatat ' + LABEL_TIPE[tipe] + ' hari ini jam ' + sudah.waktu.substring(0, 5)
      };
    }

    var config = getConfig();
    var jarak = Math.round(haversineMeter(lat, lng, config.lokasi_kantor_lat, config.lokasi_kantor_lng));
    var statusLokasi = jarak <= config.radius_toleransi_m ? 'DALAM_RADIUS' : 'DILUAR_RADIUS';
    var statusVerifikasi = KELOMPOK_LEMBUR.indexOf(tipe) !== -1 ? 'BELUM_DIVERIFIKASI' : 'TIDAK_BERLAKU';
    // Hanya MASUK yang dinilai terlambat. Jam diambil dari jam server (bukan HP).
    var statusWaktu = tipe === 'MASUK'
      ? hitungStatusWaktu(karyawan.jam_kerja, waktu, config.toleransi_terlambat_menit)
      : 'TIDAK_BERLAKU';

    var idAbsen = 'ABS-' + Utilities.formatDate(now, TIMEZONE, 'yyyyMMdd-HHmmss') + '-' + id;
    getSheet(SHEET_ABSENSI).appendRow([
      idAbsen,
      id,
      karyawan.nama,
      tanggalSesi, // = tanggal hari ini, KECUALI penutup shift lewat tengah malam
      waktu,
      tipe,
      lat,
      lng,
      jarak,
      statusLokasi,
      catatan, // diisi sistem utk penutup shift lewat tengah malam / baris pengajuan
      statusVerifikasi, // relevan khusus utk MULAI_LEMBUR/SELESAI_LEMBUR
      '', // diverifikasi_oleh
      '', // waktu_verifikasi
      statusWaktu // TEPAT_WAKTU / TERLAMBAT / TIDAK_BERLAKU — info admin saja
    ]);

    return {
      ok: true,
      sudah_absen: false,
      tipe_absen: tipe,
      tanggal: tanggalSesi,
      waktu: waktu,
      jarak_dari_kantor_m: jarak,
      status_lokasi: statusLokasi
    };
  } finally {
    lock.releaseLock();
  }
}

// Dipakai KHUSUS oleh alur approval Pengajuan Izin (handlePutuskanPengajuan)
// untuk menulis baris Cuti/Sakit/Izin ke Absensi — TIDAK dipanggil dari
// action=absen publik. Tidak butuh lokasi (statusLokasi TIDAK_BERLAKU).
// Melewati tanggal yang bentrok (skip, bukan gagal total) supaya approval
// rentang tanggal tetap jalan sebisa mungkin walau satu-dua hari di
// tengahnya sudah ada catatan lain.
function tulisAbsenTidakHadir(idKaryawan, nama, tanggal, tipe, catatan) {
  var kelompokHadirLembur = KELOMPOK_HADIR.concat(KELOMPOK_LEMBUR);
  for (var h = 0; h < kelompokHadirLembur.length; h++) {
    if (cariAbsenHariIni(idKaryawan, tanggal, kelompokHadirLembur[h])) {
      return { ok: false, alasan: 'sudah ada catatan ' + LABEL_TIPE[kelompokHadirLembur[h]] + ' hari itu' };
    }
  }
  for (var g = 0; g < KELOMPOK_TIDAK_HADIR.length; g++) {
    if (KELOMPOK_TIDAK_HADIR[g] === tipe) continue;
    if (cariAbsenHariIni(idKaryawan, tanggal, KELOMPOK_TIDAK_HADIR[g])) {
      return { ok: false, alasan: 'hari itu sudah ditandai ' + LABEL_TIPE[KELOMPOK_TIDAK_HADIR[g]] };
    }
  }
  var sudah = cariAbsenHariIni(idKaryawan, tanggal, tipe);
  if (sudah) return { ok: true, sudahAda: true };

  var idAbsen = 'ABS-' + tanggal.replace(/-/g, '') + '-IZIN-' + idKaryawan;
  getSheet(SHEET_ABSENSI).appendRow([
    idAbsen, idKaryawan, nama, tanggal, '00:00:00', tipe,
    '', '', '', 'TIDAK_BERLAKU', catatan || '', 'TIDAK_BERLAKU', '', '', 'TIDAK_BERLAKU'
  ]);
  return { ok: true };
}

// ---------- Jam kerja & status terlambat ----------

// Teks jam_kerja di tab Karyawan, mis. "08.00 - 16.00" atau (dua shift)
// "09.00 - 17.00 / 14.00 - 22.00". Pemisah jam boleh titik atau titik dua.
// Kembalikan daftar shift dlm menit sejak 00:00. Teks kosong / tidak terbaca
// → daftar kosong (= tidak ada jadwal, jangan pernah blokir absen).
function parseJamKerja(teks) {
  var hasil = [];
  var re = /(\d{1,2})[.:](\d{2})\s*-\s*(\d{1,2})[.:](\d{2})/g;
  var s = String(teks === undefined || teks === null ? '' : teks);
  var m;
  while ((m = re.exec(s)) !== null) {
    var h1 = parseInt(m[1], 10), m1 = parseInt(m[2], 10);
    var h2 = parseInt(m[3], 10), m2 = parseInt(m[4], 10);
    if (h1 > 23 || m1 > 59 || h2 > 23 || m2 > 59) continue;
    hasil.push({ mulai: h1 * 60 + m1, selesai: h2 * 60 + m2 });
  }
  return hasil;
}

// waktu = "HH:mm:ss" jam server. Terlambat kalau jam masuk (menit penuh, detik
// diabaikan) lewat dari jam mulai shift + toleransi. Kalau ada >1 shift, shift
// acuan = yang jam mulainya PALING DEKAT dgn jam absen (seri → shift pertama).
// Jarak dihitung melingkar 24 jam: Masuk 00.10 utk shift 23.00 = telat 70
// menit (bukan "dekat ke shift 07.00").
function hitungStatusWaktu(jamKerjaTeks, waktu, toleransiMenit) {
  var jadwal = parseJamKerja(jamKerjaTeks);
  if (jadwal.length === 0) return 'TIDAK_BERLAKU';
  var p = String(waktu).split(':');
  var menit = parseInt(p[0], 10) * 60 + parseInt(p[1], 10);
  if (isNaN(menit)) return 'TIDAK_BERLAKU';
  var selisihAcuan = selisihMenitMelingkar(menit, jadwal[0].mulai);
  for (var i = 1; i < jadwal.length; i++) {
    var selisih = selisihMenitMelingkar(menit, jadwal[i].mulai);
    if (Math.abs(selisih) < Math.abs(selisihAcuan)) selisihAcuan = selisih;
  }
  var toleransi = isNaN(toleransiMenit) ? DEFAULT_CONFIG.toleransi_terlambat_menit : toleransiMenit;
  return selisihAcuan <= toleransi ? 'TEPAT_WAKTU' : 'TERLAMBAT';
}

// Selisih jam absen terhadap jam mulai shift, -720..719 menit (negatif = lebih awal).
function selisihMenitMelingkar(menit, mulai) {
  var d = (((menit - mulai) % 1440) + 1440) % 1440;
  return d >= 720 ? d - 1440 : d;
}

// Sel Sheet bisa undefined (Sheet lama belum dimigrasi) atau bertipe angka.
function teksSel(nilai) {
  return nilai === undefined || nilai === null ? '' : String(nilai).trim();
}

// id_karyawan → divisi (sekali baca tab Karyawan), utk antrean Lembur/Pengajuan.
function petaDivisiKaryawan() {
  var rows = getSheet(SHEET_KARYAWAN).getDataRange().getValues();
  var peta = {};
  for (var i = 1; i < rows.length; i++) {
    var id = String(rows[i][0]).trim();
    if (id) peta[id] = teksSel(rows[i][KOL_KARYAWAN_DIVISI]);
  }
  return peta;
}

function cariAbsenHariIni(idKaryawan, tanggal, tipe) {
  var rows = getSheet(SHEET_ABSENSI).getDataRange().getValues();
  for (var i = rows.length - 1; i >= 1; i--) {
    if (
      String(rows[i][1]).trim() === idKaryawan &&
      normalisasiTanggal(rows[i][3]) === tanggal &&
      String(rows[i][5]).trim().toUpperCase() === tipe
    ) {
      return { waktu: normalisasiWaktu(rows[i][4]) };
    }
  }
  return null;
}

// ---------- Sesi kerja & shift lewat tengah malam ----------
//
// Guest House malam (23.00-07.00) & Satpam 24 jam (07.00-07.00) Pulang-nya
// jatuh di tanggal BERIKUTNYA. Karena itu Pulang/Selesai Lembur dipasangkan
// dgn SESI yang sedang berlaku, bukan dgn tanggal kalender:
//  1. Ada Masuk hari ini → itu sesinya (perilaku lama, shift biasa).
//  2. Belum Masuk hari ini → sesi KEMARIN, asal belum ditutup dan dibuka
//     paling lama MAKS_JAM_SESI jam lalu (atau baru saja ditutup hari ini,
//     supaya layar karyawan tetap menampilkan jam pulangnya).
// Penutup sesi kemarin ditulis dgn tanggal sesi (tanggal Masuk) → riwayat,
// rekap, & pasangan lembur tetap per tanggal; jam asli ada di catatan.
var MAKS_JAM_SESI = 30; // satpam 24 jam + kelonggaran pulang telat
var PASANGAN_TUTUP = { PULANG: 'MASUK', SELESAI_LEMBUR: 'MULAI_LEMBUR' };

function cariSesiBerlaku(rows, idKaryawan, tipeBuka, tipeTutup, now) {
  var hariIni = Utilities.formatDate(now, TIMEZONE, 'yyyy-MM-dd');
  var kemarin = Utilities.formatDate(new Date(now.getTime() - 86400000), TIMEZONE, 'yyyy-MM-dd');
  var buka = {}, tutup = {};
  for (var i = 1; i < rows.length; i++) {
    if (String(rows[i][1]).trim() !== idKaryawan) continue;
    var tgl = normalisasiTanggal(rows[i][3]);
    if (tgl !== hariIni && tgl !== kemarin) continue;
    var tipe = String(rows[i][5]).trim().toUpperCase();
    var data = { waktu: normalisasiWaktu(rows[i][4]), id_absen: String(rows[i][0]).trim() };
    if (tipe === tipeBuka && !buka[tgl]) buka[tgl] = data;
    if (tipe === tipeTutup && !tutup[tgl]) tutup[tgl] = data;
  }

  if (buka[hariIni]) {
    return { tanggal: hariIni, kemarin: false, buka: buka[hariIni].waktu, tutup: tutup[hariIni] ? tutup[hariIni].waktu : null };
  }
  var b = buka[kemarin];
  if (!b) return null;
  var t = tutup[kemarin];
  if (t) {
    // Ditutup kemarin juga = shift biasa yang sudah selesai. Ditutup hari ini
    // (lewat tengah malam) = masih ditampilkan sbg sesi berlaku hari ini.
    var m = /^ABS-(\d{4})(\d{2})(\d{2})-\d{6}-/.exec(t.id_absen);
    var tanggalTutup = m ? m[1] + '-' + m[2] + '-' + m[3] : kemarin;
    return tanggalTutup === hariIni ? { tanggal: kemarin, kemarin: true, buka: b.waktu, tutup: t.waktu } : null;
  }
  // Jam di Sheet = WIB (TIMEZONE Asia/Jakarta, UTC+7 tanpa DST).
  var jamBuka = new Date(kemarin + 'T' + b.waktu + '+07:00');
  var umurJam = (now.getTime() - jamBuka.getTime()) / 3600000;
  if (isNaN(umurJam) || umurJam > MAKS_JAM_SESI) return null;
  return { tanggal: kemarin, kemarin: true, buka: b.waktu, tutup: null };
}

// GET action=statusAbsen — status tombol layar Absen karyawan, dihitung di
// server dgn aturan sesi yang SAMA persis dgn handleAbsen.
function handleStatusAbsen(idKaryawan) {
  var id = String(idKaryawan || '').trim();
  if (!id) return { ok: false, error: 'id_karyawan wajib diisi.' };
  var now = new Date();
  var hariIni = Utilities.formatDate(now, TIMEZONE, 'yyyy-MM-dd');
  var rows = getSheet(SHEET_ABSENSI).getDataRange().getValues();
  var hadir = cariSesiBerlaku(rows, id, 'MASUK', 'PULANG', now);
  var lembur = cariSesiBerlaku(rows, id, 'MULAI_LEMBUR', 'SELESAI_LEMBUR', now);
  var tidakHadir = null;
  for (var i = 1; i < rows.length; i++) {
    if (String(rows[i][1]).trim() !== id || normalisasiTanggal(rows[i][3]) !== hariIni) continue;
    var tipe = String(rows[i][5]).trim().toUpperCase();
    if (KELOMPOK_TIDAK_HADIR.indexOf(tipe) !== -1) tidakHadir = tipe;
  }
  return {
    ok: true,
    tanggal: hariIni,
    masuk: hadir ? hadir.buka : null,
    pulang: hadir ? hadir.tutup : null,
    masuk_kemarin: !!(hadir && hadir.kemarin),
    mulai_lembur: lembur ? lembur.buka : null,
    selesai_lembur: lembur ? lembur.tutup : null,
    mulai_lembur_kemarin: !!(lembur && lembur.kemarin),
    tidak_hadir: tidakHadir
  };
}

function haversineMeter(lat1, lng1, lat2, lng2) {
  var R = 6371000; // radius bumi dalam meter
  var toRad = function (d) {
    return (d * Math.PI) / 180;
  };
  var dLat = toRad(lat2 - lat1);
  var dLng = toRad(lng2 - lng1);
  var a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRad(lat1)) *
      Math.cos(toRad(lat2)) *
      Math.sin(dLng / 2) *
      Math.sin(dLng / 2);
  return 2 * R * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

// ===================== ENDPOINT: riwayat =====================

function handleRiwayat(params) {
  var id = String(params.id_karyawan || '').trim();
  var bulan = String(params.bulan || '').trim(); // format YYYY-MM
  if (!id || !/^\d{4}-\d{2}$/.test(bulan)) {
    return { ok: false, error: 'Parameter id_karyawan dan bulan (YYYY-MM) wajib.' };
  }

  var rows = getSheet(SHEET_ABSENSI).getDataRange().getValues();
  var records = [];
  for (var i = 1; i < rows.length; i++) {
    if (String(rows[i][1]).trim() !== id) continue;
    var tanggal = normalisasiTanggal(rows[i][3]);
    if (tanggal.substring(0, 7) !== bulan) continue;
    records.push({
      tanggal: tanggal,
      waktu: normalisasiWaktu(rows[i][4]),
      tipe_absen: String(rows[i][5]).trim().toUpperCase(),
      status_lokasi: String(rows[i][9]).trim()
    });
  }
  return { ok: true, bulan: bulan, records: records };
}

// ===================== ADMIN: login & self-service PIN =====================

function adminProfilDariBaris(row) {
  return {
    id_admin: String(row[0]).trim(),
    nama: String(row[1]).trim(),
    role: String(row[2]).trim().toUpperCase(),
    perlu_pin_baru: String(row[3]).trim() === '',
    status: String(row[4]).trim(),
    izin_approve_pengajuan: castBool(row[5]),
    izin_verifikasi_lembur: castBool(row[6]),
    izin_lihat_rekap_gaji: castBool(row[7]),
    izin_lihat_pengajuan: castBool(row[9])
  };
}

function castBool(v) {
  return v === true || String(v).trim().toUpperCase() === 'TRUE';
}

function findAdmin(id) {
  var rows = getSheet(SHEET_ADMIN).getDataRange().getValues();
  for (var i = 1; i < rows.length; i++) {
    if (String(rows[i][0]).trim() === id) return adminProfilDariBaris(rows[i]);
  }
  return null;
}

// Owner selalu lolos semua pengecekan izin. Role lain butuh flag izin_* TRUE.
function requireIzin(idAdmin, izinKey) {
  var admin = findAdmin(idAdmin);
  if (!admin) return { ok: false, error: 'Akun admin tidak ditemukan.' };
  if (admin.status.toLowerCase() !== 'aktif') return { ok: false, error: 'Akun admin sudah tidak aktif.' };
  if (admin.role === 'OWNER') return { ok: true, admin: admin };
  if (izinKey && !admin[izinKey]) return { ok: false, error: 'Anda tidak punya izin untuk aksi ini.' };
  return { ok: true, admin: admin };
}

// Khusus aksi kelola akun admin & kuota cuti — SENGAJA hardcode role==='OWNER',
// bukan flag izin_* yang bisa diubah dari dashboard. Ini satu-satunya hal yang
// tidak bisa digeser siapa pun lewat UI, supaya kendali akun admin & kuota cuti
// selalu berawal dari Mas Abim.
function requireOwner(idAdmin) {
  var admin = findAdmin(idAdmin);
  if (!admin) return { ok: false, error: 'Akun admin tidak ditemukan.' };
  if (admin.status.toLowerCase() !== 'aktif') return { ok: false, error: 'Akun admin sudah tidak aktif.' };
  if (admin.role !== 'OWNER') return { ok: false, error: 'Hanya Owner yang bisa melakukan ini.' };
  return { ok: true, admin: admin };
}

function handleGetDaftarAdmin() {
  var rows = getSheet(SHEET_ADMIN).getDataRange().getValues();
  var list = [];
  for (var i = 1; i < rows.length; i++) {
    if (!rows[i][0]) continue;
    list.push(adminProfilDariBaris(rows[i]));
  }
  return { ok: true, admin: list };
}

function handleAdminLogin(body) {
  var id = String(body.id_admin || '').trim();
  var pin = String(body.pin || '').trim();
  if (!id || !/^\d{4}$/.test(pin)) {
    return { ok: false, error: 'PIN harus 4 angka.' };
  }

  var sheet = getSheet(SHEET_ADMIN);
  var rows = sheet.getDataRange().getValues();
  for (var i = 1; i < rows.length; i++) {
    if (String(rows[i][0]).trim() !== id) continue;
    if (String(rows[i][4]).trim().toLowerCase() !== 'aktif') {
      return { ok: false, error: 'Akun admin sudah tidak aktif. Hubungi Owner.' };
    }
    var storedHash = String(rows[i][3]).trim();

    if (storedHash === '') {
      sheet.getRange(i + 1, 4).setValue(hashPin(id, pin));
      var profilBaru = adminProfilDariBaris(sheet.getRange(i + 1, 1, 1, 10).getValues()[0]);
      profilBaru.ok = true;
      profilBaru.pin_baru_dibuat = true;
      return profilBaru;
    }

    if (hashPin(id, pin) === storedHash) {
      var profil = adminProfilDariBaris(rows[i]);
      profil.ok = true;
      profil.pin_baru_dibuat = false;
      return profil;
    }
    return { ok: false, error: 'PIN salah. Coba lagi.' };
  }
  return { ok: false, error: 'Akun admin tidak ditemukan.' };
}

function handleAdminGantiPin(body) {
  var id = String(body.id_admin || '').trim();
  var pinLama = String(body.pin_lama || '').trim();
  var pinBaru = String(body.pin_baru || '').trim();
  if (!/^\d{4}$/.test(pinBaru)) return { ok: false, error: 'PIN baru harus 4 angka.' };

  var lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    var sheet = getSheet(SHEET_ADMIN);
    var rows = sheet.getDataRange().getValues();
    for (var i = 1; i < rows.length; i++) {
      if (String(rows[i][0]).trim() !== id) continue;
      var storedHash = String(rows[i][3]).trim();
      if (storedHash !== '' && hashPin(id, pinLama) !== storedHash) {
        return { ok: false, error: 'PIN lama salah.' };
      }
      sheet.getRange(i + 1, 4).setValue(hashPin(id, pinBaru));
      return { ok: true };
    }
    return { ok: false, error: 'Akun admin tidak ditemukan.' };
  } finally {
    lock.releaseLock();
  }
}

// ===================== ADMIN: kelola akun (khusus Owner) =====================

function buatIdAdminBaru(rows) {
  var maxNum = 0;
  for (var i = 1; i < rows.length; i++) {
    var m = /^ADM(\d+)$/.exec(String(rows[i][0]).trim());
    if (m) maxNum = Math.max(maxNum, parseInt(m[1], 10));
  }
  var nomorBaru = maxNum + 1;
  var nomorStr = String(nomorBaru);
  while (nomorStr.length < 3) nomorStr = '0' + nomorStr;
  return 'ADM' + nomorStr;
}

function handleAdminSimpanAkun(body) {
  var actorId = String(body.actor_id_admin || '').trim();
  var cek = requireOwner(actorId);
  if (!cek.ok) return cek;

  var lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    var mode = String(body.mode || '').trim();
    var sheet = getSheet(SHEET_ADMIN);
    var rows = sheet.getDataRange().getValues();

    if (mode === 'tambah') {
      var nama = String(body.nama || '').trim();
      // Role SEKARANG BEBAS TEKS — Owner boleh ketik nama role apa saja
      // (mis. "SUPERVISOR"), bukan cuma pilih dari OWNER/HR/REKAP. Role yang
      // persis cocok dgn 3 nama lama tetap dapat default izin lama (kompatibel
      // ke belakang); role custom lain default SEMUA izin OFF — Owner tinggal
      // centang manual dari tabel Kelola Akun begitu akun ini dibuat.
      var role = String(body.role || '').trim().toUpperCase();
      if (!nama) return { ok: false, error: 'Nama wajib diisi.' };
      if (!role) return { ok: false, error: 'Role wajib diisi.' };
      var idBaru = buatIdAdminBaru(rows);
      var today = Utilities.formatDate(new Date(), TIMEZONE, 'yyyy-MM-dd');
      sheet.appendRow([
        idBaru,
        nama,
        role,
        '',
        'Aktif',
        role === 'OWNER',
        role === 'OWNER' || role === 'REKAP',
        role === 'OWNER' || role === 'REKAP',
        today,
        role === 'OWNER' || role === 'HR'
      ]);
      return { ok: true, id_admin: idBaru };
    }

    var targetId = String(body.target_id_admin || '').trim();
    var rowIdx = -1;
    for (var i = 1; i < rows.length; i++) {
      if (String(rows[i][0]).trim() === targetId) {
        rowIdx = i + 1;
        break;
      }
    }
    if (rowIdx === -1) return { ok: false, error: 'Akun admin target tidak ditemukan.' };

    if (mode === 'reset_pin') {
      sheet.getRange(rowIdx, 4).setValue('');
      return { ok: true };
    }
    if (mode === 'nonaktifkan') {
      if (targetId === actorId) return { ok: false, error: 'Tidak bisa menonaktifkan akun sendiri.' };
      sheet.getRange(rowIdx, 5).setValue('Nonaktif');
      return { ok: true };
    }
    if (mode === 'aktifkan') {
      sheet.getRange(rowIdx, 5).setValue('Aktif');
      return { ok: true };
    }
    if (mode === 'edit_izin') {
      if (body.izin_approve_pengajuan !== undefined) sheet.getRange(rowIdx, 6).setValue(!!body.izin_approve_pengajuan);
      if (body.izin_verifikasi_lembur !== undefined) sheet.getRange(rowIdx, 7).setValue(!!body.izin_verifikasi_lembur);
      if (body.izin_lihat_rekap_gaji !== undefined) sheet.getRange(rowIdx, 8).setValue(!!body.izin_lihat_rekap_gaji);
      if (body.izin_lihat_pengajuan !== undefined) sheet.getRange(rowIdx, 10).setValue(!!body.izin_lihat_pengajuan);
      return { ok: true };
    }
    return { ok: false, error: 'mode tidak dikenal: ' + mode };
  } finally {
    lock.releaseLock();
  }
}

// ===================== ADMIN: verifikasi Lembur =====================

function hitungDurasiMenit(waktuMulai, waktuSelesai) {
  var a = String(waktuMulai).split(':');
  var b = String(waktuSelesai).split(':');
  var menitMulai = parseInt(a[0], 10) * 60 + parseInt(a[1], 10);
  var menitSelesai = parseInt(b[0], 10) * 60 + parseInt(b[1], 10);
  var selisih = menitSelesai - menitMulai;
  if (selisih < 0) selisih += 24 * 60; // jaga-jaga kalau lembur lewat tengah malam
  return selisih;
}

function handleGetAntreanLembur(actorId) {
  var cek = requireIzin(String(actorId || '').trim(), 'izin_verifikasi_lembur');
  if (!cek.ok) return cek;

  var rows = getSheet(SHEET_ABSENSI).getDataRange().getValues();
  var sesi = {}; // key: id_karyawan + '|' + tanggal
  for (var i = 1; i < rows.length; i++) {
    var tipe = String(rows[i][5]).trim().toUpperCase();
    if (tipe !== 'MULAI_LEMBUR' && tipe !== 'SELESAI_LEMBUR') continue;
    var idK = String(rows[i][1]).trim();
    var tgl = normalisasiTanggal(rows[i][3]);
    var key = idK + '|' + tgl;
    if (!sesi[key]) sesi[key] = { id_karyawan: idK, nama: String(rows[i][2]).trim(), tanggal: tgl };
    if (tipe === 'MULAI_LEMBUR') {
      sesi[key].mulai = normalisasiWaktu(rows[i][4]);
      sesi[key].verifMulai = String(rows[i][11]).trim();
    } else {
      sesi[key].selesai = normalisasiWaktu(rows[i][4]);
      sesi[key].verifSelesai = String(rows[i][11]).trim();
    }
  }

  var peta = petaDivisiKaryawan();
  var hasil = [];
  for (var key2 in sesi) {
    var s = sesi[key2];
    if (!s.mulai || !s.selesai) continue; // sesi belum lengkap, jangan tampil dulu
    if (s.verifMulai === 'TERVERIFIKASI' && s.verifSelesai === 'TERVERIFIKASI') continue;
    hasil.push({
      id_karyawan: s.id_karyawan,
      nama: s.nama,
      divisi: peta[s.id_karyawan] || '',
      tanggal: s.tanggal,
      mulai: s.mulai,
      selesai: s.selesai,
      durasi_menit: hitungDurasiMenit(s.mulai, s.selesai)
    });
  }
  hasil.sort(function (a, b) {
    return a.tanggal < b.tanggal ? 1 : a.tanggal > b.tanggal ? -1 : 0;
  });
  return { ok: true, antrean: hasil };
}

function handleVerifikasiLembur(body) {
  var actorId = String(body.actor_id_admin || '').trim();
  var cek = requireIzin(actorId, 'izin_verifikasi_lembur');
  if (!cek.ok) return cek;

  var idK = String(body.id_karyawan || '').trim();
  var tanggal = String(body.tanggal || '').trim();
  if (!idK || !tanggal) return { ok: false, error: 'id_karyawan dan tanggal wajib diisi.' };

  var lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    var sheet = getSheet(SHEET_ABSENSI);
    var rows = sheet.getDataRange().getValues();
    var now = new Date();
    var waktuVerif = Utilities.formatDate(now, TIMEZONE, 'yyyy-MM-dd HH:mm:ss');
    var ditemukanMulai = false;
    var ditemukanSelesai = false;
    for (var i = 1; i < rows.length; i++) {
      if (String(rows[i][1]).trim() !== idK) continue;
      if (normalisasiTanggal(rows[i][3]) !== tanggal) continue;
      var tipe = String(rows[i][5]).trim().toUpperCase();
      if (tipe !== 'MULAI_LEMBUR' && tipe !== 'SELESAI_LEMBUR') continue;
      sheet.getRange(i + 1, 12).setValue('TERVERIFIKASI');
      sheet.getRange(i + 1, 13).setValue(cek.admin.nama);
      sheet.getRange(i + 1, 14).setValue(waktuVerif);
      if (tipe === 'MULAI_LEMBUR') ditemukanMulai = true;
      else ditemukanSelesai = true;
    }
    if (!ditemukanMulai || !ditemukanSelesai) {
      return { ok: false, error: 'Sesi lembur mulai/selesai untuk tanggal ini tidak lengkap.' };
    }
    return { ok: true };
  } finally {
    lock.releaseLock();
  }
}

// ===================== ADMIN: rekap =====================

function handleGetRekapGaji(actorId, params) {
  var cek = requireIzin(String(actorId || '').trim(), 'izin_lihat_rekap_gaji');
  if (!cek.ok) return cek;

  var bulan = String(params.bulan || '').trim();
  var tanggalMulaiFilter = String(params.tanggal_mulai || '').trim();
  var tanggalSelesaiFilter = String(params.tanggal_selesai || '').trim();
  var idKaryawanFilter = String(params.id_karyawan || '').trim();
  var divisiFilter = String(params.divisi || '').trim().toLowerCase();
  var pakaiRentangCustom = /^\d{4}-\d{2}-\d{2}$/.test(tanggalMulaiFilter) && /^\d{4}-\d{2}-\d{2}$/.test(tanggalSelesaiFilter);

  if (!pakaiRentangCustom && !/^\d{4}-\d{2}$/.test(bulan)) {
    return { ok: false, error: 'Parameter bulan (YYYY-MM), atau tanggal_mulai+tanggal_selesai, wajib.' };
  }

  var karyawanRows = getSheet(SHEET_KARYAWAN).getDataRange().getValues();
  var rekap = {};
  for (var i = 1; i < karyawanRows.length; i++) {
    var idK = String(karyawanRows[i][0]).trim();
    if (!idK) continue;
    if (idKaryawanFilter && idK !== idKaryawanFilter) continue;
    var divisiK = teksSel(karyawanRows[i][KOL_KARYAWAN_DIVISI]);
    if (divisiFilter && divisiK.toLowerCase() !== divisiFilter) continue;
    rekap[idK] = {
      id_karyawan: idK,
      nama: String(karyawanRows[i][1]).trim(),
      divisi: divisiK,
      hari_kerja: 0,
      terlambat: 0,
      hari_izin: 0,
      hari_cuti: 0,
      menit_lembur_terverifikasi: 0
    };
  }

  var rows = getSheet(SHEET_ABSENSI).getDataRange().getValues();
  var lemburPerHari = {};
  for (var j = 1; j < rows.length; j++) {
    var idKar = String(rows[j][1]).trim();
    if (!rekap[idKar]) continue;
    var tgl = normalisasiTanggal(rows[j][3]);
    var cocokRentang = pakaiRentangCustom
      ? (tgl >= tanggalMulaiFilter && tgl <= tanggalSelesaiFilter)
      : (tgl.substring(0, 7) === bulan);
    if (!cocokRentang) continue;
    var tipe = String(rows[j][5]).trim().toUpperCase();
    if (tipe === 'MASUK') {
      rekap[idKar].hari_kerja += 1;
      if (teksSel(rows[j][KOL_ABSENSI_STATUS_WAKTU]) === 'TERLAMBAT') rekap[idKar].terlambat += 1;
    }
    if (tipe === 'SAKIT' || tipe === 'IZIN') rekap[idKar].hari_izin += 1;
    if (tipe === 'CUTI') rekap[idKar].hari_cuti += 1;
    if (tipe === 'MULAI_LEMBUR' || tipe === 'SELESAI_LEMBUR') {
      var key = idKar + '|' + tgl;
      if (!lemburPerHari[key]) lemburPerHari[key] = { id_karyawan: idKar };
      if (tipe === 'MULAI_LEMBUR') {
        lemburPerHari[key].mulai = normalisasiWaktu(rows[j][4]);
        lemburPerHari[key].verifMulai = String(rows[j][11]).trim();
      } else {
        lemburPerHari[key].selesai = normalisasiWaktu(rows[j][4]);
        lemburPerHari[key].verifSelesai = String(rows[j][11]).trim();
      }
    }
  }
  for (var key2 in lemburPerHari) {
    var s = lemburPerHari[key2];
    if (!s.mulai || !s.selesai) continue;
    if (s.verifMulai !== 'TERVERIFIKASI' || s.verifSelesai !== 'TERVERIFIKASI') continue;
    if (!rekap[s.id_karyawan]) continue;
    rekap[s.id_karyawan].menit_lembur_terverifikasi += hitungDurasiMenit(s.mulai, s.selesai);
  }

  var hasil = [];
  for (var idK2 in rekap) hasil.push(rekap[idK2]);
  hasil.sort(function (a, b) {
    return a.nama < b.nama ? -1 : a.nama > b.nama ? 1 : 0;
  });
  return { ok: true, bulan: bulan, rekap: hasil };
}

// ===================== PENGAJUAN IZIN (Cuti/Sakit/Izin) =====================

var TIPE_IZIN_VALID = ['CUTI', 'SAKIT', 'IZIN'];
var MAKS_HARI_CUTI = 2; // dibatasi per pengajuan — Sakit/Izin tetap pakai batas umum 31 hari

function hitungJumlahHari(mulai, selesai) {
  var a = new Date(mulai + 'T00:00:00');
  var b = new Date(selesai + 'T00:00:00');
  return Math.round((b - a) / 86400000) + 1;
}

function daftarTanggalDalamRentang(mulai, selesai) {
  var hasil = [];
  var cur = new Date(mulai + 'T00:00:00');
  var akhir = new Date(selesai + 'T00:00:00');
  while (cur <= akhir) {
    hasil.push(Utilities.formatDate(cur, TIMEZONE, 'yyyy-MM-dd'));
    cur.setDate(cur.getDate() + 1);
  }
  return hasil;
}

function getOrCreateLampiranFolder() {
  var namaFolder = 'Lampiran Izin - Absensi Omah Kebon';
  var folders = DriveApp.getFoldersByName(namaFolder);
  if (folders.hasNext()) return folders.next();
  return DriveApp.createFolder(namaFolder);
}

function simpanLampiran(base64, mime, namaFile) {
  var folder = getOrCreateLampiranFolder();
  var bytes = Utilities.base64Decode(base64);
  var blob = Utilities.newBlob(bytes, mime || 'image/jpeg', namaFile);
  var file = folder.createFile(blob);
  file.setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW);
  return file.getUrl();
}

function pengajuanDariBaris(row) {
  return {
    id_pengajuan: String(row[0]).trim(),
    id_karyawan: String(row[1]).trim(),
    nama: String(row[2]).trim(),
    tipe_izin: String(row[3]).trim().toUpperCase(),
    tanggal_mulai: normalisasiTanggal(row[4]),
    tanggal_selesai: normalisasiTanggal(row[5]),
    jumlah_hari: Number(row[6]) || 0,
    alasan: String(row[7]).trim(),
    lampiran_url: String(row[8]).trim(),
    status: String(row[9]).trim(),
    diajukan_pada: String(row[10]).trim(),
    diputuskan_oleh: String(row[11]).trim(),
    diputuskan_pada: String(row[12]).trim(),
    catatan_admin: String(row[13]).trim()
  };
}

function handleAjukanIzin(body) {
  var id = String(body.id_karyawan || '').trim();
  var tipeIzin = String(body.tipe_izin || '').trim().toUpperCase();
  var tanggalMulai = String(body.tanggal_mulai || '').trim();
  var tanggalSelesai = String(body.tanggal_selesai || '').trim();
  var alasan = String(body.alasan || '').trim();

  if (!id) return { ok: false, error: 'id_karyawan wajib diisi.' };
  if (TIPE_IZIN_VALID.indexOf(tipeIzin) === -1) return { ok: false, error: 'Tipe izin tidak dikenal: ' + tipeIzin };
  if (!/^\d{4}-\d{2}-\d{2}$/.test(tanggalMulai) || !/^\d{4}-\d{2}-\d{2}$/.test(tanggalSelesai)) {
    return { ok: false, error: 'Tanggal mulai/selesai wajib diisi.' };
  }
  if (tanggalSelesai < tanggalMulai) return { ok: false, error: 'Tanggal selesai tidak boleh sebelum tanggal mulai.' };
  if (!alasan) return { ok: false, error: 'Alasan wajib diisi.' };

  var karyawan = findKaryawan(id);
  if (!karyawan) return { ok: false, error: 'Karyawan tidak ditemukan.' };
  if (karyawan.status.toLowerCase() !== 'aktif') return { ok: false, error: 'Karyawan sudah tidak aktif. Hubungi admin.' };

  var jumlahHari = hitungJumlahHari(tanggalMulai, tanggalSelesai);
  if (tipeIzin === 'CUTI' && jumlahHari > MAKS_HARI_CUTI) {
    return { ok: false, error: 'Cuti maksimal ' + MAKS_HARI_CUTI + ' hari per pengajuan.' };
  }
  if (jumlahHari > 31) return { ok: false, error: 'Rentang tanggal terlalu panjang (maks 31 hari per pengajuan).' };

  var lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    // Cegah pengajuan tumpang tindih tanggal dgn pengajuan lain milik
    // karyawan yang sama yang masih berjalan (PENDING atau sudah DISETUJUI).
    var sheet = getSheet(SHEET_PENGAJUAN);
    var rows = sheet.getDataRange().getValues();
    for (var i = 1; i < rows.length; i++) {
      if (String(rows[i][1]).trim() !== id) continue;
      var statusLain = String(rows[i][9]).trim();
      if (statusLain !== 'PENDING' && statusLain !== 'DISETUJUI') continue;
      var mLain = normalisasiTanggal(rows[i][4]);
      var sLain = normalisasiTanggal(rows[i][5]);
      if (tanggalMulai <= sLain && mLain <= tanggalSelesai) {
        return { ok: false, error: 'Anda sudah punya pengajuan lain yang tumpang tindih tanggal (' + mLain + ' s/d ' + sLain + ', status ' + statusLain + ').' };
      }
    }

    var lampiranUrl = '';
    if (body.lampiran_base64) {
      try {
        lampiranUrl = simpanLampiran(body.lampiran_base64, body.lampiran_mime, (body.lampiran_nama || 'lampiran') + '.jpg');
      } catch (errUpload) {
        return { ok: false, error: 'Gagal unggah lampiran: ' + String(errUpload) };
      }
    }

    var now = new Date();
    var idPengajuan = 'PJ-' + Utilities.formatDate(now, TIMEZONE, 'yyyyMMdd-HHmmss') + '-' + id;
    var diajukanPada = Utilities.formatDate(now, TIMEZONE, 'yyyy-MM-dd HH:mm:ss');
    sheet.appendRow([
      idPengajuan, id, karyawan.nama, tipeIzin, tanggalMulai, tanggalSelesai,
      jumlahHari, alasan, lampiranUrl, 'PENDING', diajukanPada, '', '', ''
    ]);
    return { ok: true, id_pengajuan: idPengajuan, jumlah_hari: jumlahHari };
  } finally {
    lock.releaseLock();
  }
}

function handleGetPengajuanSaya(idKaryawan) {
  var id = String(idKaryawan || '').trim();
  if (!id) return { ok: false, error: 'id_karyawan wajib diisi.' };
  var rows = getSheet(SHEET_PENGAJUAN).getDataRange().getValues();
  var hasil = [];
  for (var i = 1; i < rows.length; i++) {
    if (String(rows[i][1]).trim() !== id) continue;
    hasil.push(pengajuanDariBaris(rows[i]));
  }
  hasil.sort(function (a, b) { return a.diajukan_pada < b.diajukan_pada ? 1 : -1; });
  return { ok: true, pengajuan: hasil };
}

function handleGetAntreanPengajuan(actorId) {
  var cek = requireIzin(String(actorId || '').trim(), 'izin_lihat_pengajuan');
  if (!cek.ok) return cek;
  var rows = getSheet(SHEET_PENGAJUAN).getDataRange().getValues();
  var peta = petaDivisiKaryawan();
  var hasil = [];
  for (var i = 1; i < rows.length; i++) {
    var p = pengajuanDariBaris(rows[i]);
    if (p.status !== 'PENDING') continue;
    p.divisi = peta[p.id_karyawan] || '';
    if (p.tipe_izin === 'CUTI') p.sisa_kuota_cuti = hitungKuotaCutiKaryawan(p.id_karyawan).sisa;
    hasil.push(p);
  }
  hasil.sort(function (a, b) { return a.diajukan_pada < b.diajukan_pada ? -1 : 1; });
  return { ok: true, antrean: hasil, bisa_putuskan: cek.admin.role === 'OWNER' || !!cek.admin.izin_approve_pengajuan };
}

// TANPA catatan admin — Setujui/Tolak langsung eksekusi begitu diklik, tidak
// ada dialog isi catatan (keputusan Rama 2026-08-07, sederhanakan alur admin).
function handlePutuskanPengajuan(body) {
  var actorId = String(body.actor_id_admin || '').trim();
  var cek = requireIzin(actorId, 'izin_approve_pengajuan');
  if (!cek.ok) return cek;

  var idPengajuan = String(body.id_pengajuan || '').trim();
  var keputusan = String(body.keputusan || '').trim().toUpperCase();
  if (['DISETUJUI', 'DITOLAK'].indexOf(keputusan) === -1) return { ok: false, error: 'Keputusan harus DISETUJUI atau DITOLAK.' };

  var lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    var sheet = getSheet(SHEET_PENGAJUAN);
    var rows = sheet.getDataRange().getValues();
    var rowIdx = -1, data = null;
    for (var i = 1; i < rows.length; i++) {
      if (String(rows[i][0]).trim() === idPengajuan) { rowIdx = i + 1; data = rows[i]; break; }
    }
    if (rowIdx === -1) return { ok: false, error: 'Pengajuan tidak ditemukan.' };
    var statusSekarang = String(data[9]).trim();
    if (statusSekarang !== 'PENDING') return { ok: false, error: 'Pengajuan ini sudah diputuskan sebelumnya (' + statusSekarang + ').' };

    var now = new Date();
    var waktuKeputusan = Utilities.formatDate(now, TIMEZONE, 'yyyy-MM-dd HH:mm:ss');
    sheet.getRange(rowIdx, 10).setValue(keputusan);
    sheet.getRange(rowIdx, 12).setValue(cek.admin.nama);
    sheet.getRange(rowIdx, 13).setValue(waktuKeputusan);

    var tanggalDitulis = [];
    var tanggalDilewati = [];
    if (keputusan === 'DISETUJUI') {
      var idK = String(data[1]).trim();
      var nama = String(data[2]).trim();
      var tipeIzin = String(data[3]).trim().toUpperCase();
      var tanggalList = daftarTanggalDalamRentang(normalisasiTanggal(data[4]), normalisasiTanggal(data[5]));
      for (var t = 0; t < tanggalList.length; t++) {
        var r = tulisAbsenTidakHadir(idK, nama, tanggalList[t], tipeIzin, 'Disetujui via pengajuan ' + idPengajuan);
        if (r.ok && !r.sudahAda) tanggalDitulis.push(tanggalList[t]);
        else if (!r.ok) tanggalDilewati.push(tanggalList[t] + ' (' + r.alasan + ')');
      }
    }
    return { ok: true, status: keputusan, tanggal_ditulis: tanggalDitulis, tanggal_dilewati: tanggalDilewati };
  } finally {
    lock.releaseLock();
  }
}

// ===================== KUOTA CUTI =====================

var KUOTA_CUTI_TAHUNAN = 12; // hari/tahun begitu karyawan lewat 1 tahun kerja

// Otomatis: 0 hari kalau belum genap 1 tahun kerja (TIDAK pro-rata), 12 hari
// begitu sudah lewat 1 tahun. Sisa tahun lalu HANGUS (tidak carry-over) —
// makanya "terpakai" cuma dihitung dari pengajuan CUTI disetujui di TAHUN
// KALENDER berjalan, bukan akumulasi semua waktu.
function hitungKuotaOtomatis(tanggalDaftar) {
  if (!tanggalDaftar) return 0;
  var mulai = new Date(String(tanggalDaftar) + 'T00:00:00');
  var sekarang = new Date();
  var tahunKerja = (sekarang.getTime() - mulai.getTime()) / (365 * 86400000);
  return tahunKerja >= 1 ? KUOTA_CUTI_TAHUNAN : 0;
}

function hitungKuotaCutiKaryawan(idKaryawan) {
  var rows = getSheet(SHEET_KARYAWAN).getDataRange().getValues();
  var tanggalDaftar = '', override = '';
  for (var i = 1; i < rows.length; i++) {
    if (String(rows[i][0]).trim() !== idKaryawan) continue;
    // Sel tanggal_daftar sering bertipe Date di Sheet (kolom bertipe tanggal / hasil ketik manual) — normalisasi dulu
    tanggalDaftar = normalisasiTanggal(rows[i][4]);
    override = rows.length > i && rows[i].length > 5 ? String(rows[i][5]).trim() : '';
    break;
  }
  var kuotaOtomatis = hitungKuotaOtomatis(tanggalDaftar);
  var kuota = (override !== '' && !isNaN(Number(override))) ? Number(override) : kuotaOtomatis;

  var tahunIni = new Date().getFullYear();
  var terpakai = 0;
  var pengajuanRows = getSheet(SHEET_PENGAJUAN).getDataRange().getValues();
  for (var j = 1; j < pengajuanRows.length; j++) {
    if (String(pengajuanRows[j][1]).trim() !== idKaryawan) continue;
    if (String(pengajuanRows[j][3]).trim().toUpperCase() !== 'CUTI') continue;
    if (String(pengajuanRows[j][9]).trim() !== 'DISETUJUI') continue;
    var tglMulai = normalisasiTanggal(pengajuanRows[j][4]);
    if (new Date(tglMulai + 'T00:00:00').getFullYear() !== tahunIni) continue;
    terpakai += Number(pengajuanRows[j][6]) || 0;
  }

  return {
    kuota: kuota,
    kuota_otomatis: kuotaOtomatis,
    override: override,
    terpakai: terpakai,
    sisa: kuota - terpakai
  };
}

function handleGetKuotaCuti(actorId) {
  var cek = requireOwner(String(actorId || '').trim());
  if (!cek.ok) return cek;
  var rows = getSheet(SHEET_KARYAWAN).getDataRange().getValues();
  var hasil = [];
  for (var i = 1; i < rows.length; i++) {
    if (!rows[i][0]) continue;
    if (String(rows[i][3]).trim().toLowerCase() !== 'aktif') continue;
    var idK = String(rows[i][0]).trim();
    var info = hitungKuotaCutiKaryawan(idK);
    hasil.push({
      id_karyawan: idK,
      nama: String(rows[i][1]).trim(),
      divisi: teksSel(rows[i][KOL_KARYAWAN_DIVISI]),
      tanggal_daftar: normalisasiTanggal(rows[i][4]),
      kuota: info.kuota,
      kuota_otomatis: info.kuota_otomatis,
      override: info.override,
      terpakai: info.terpakai,
      sisa: info.sisa
    });
  }
  hasil.sort(function (a, b) { return a.nama < b.nama ? -1 : a.nama > b.nama ? 1 : 0; });
  return { ok: true, kuota: hasil };
}

function handleSetKuotaCutiOverride(body) {
  var actorId = String(body.actor_id_admin || '').trim();
  var cek = requireOwner(actorId);
  if (!cek.ok) return cek;
  var idKaryawan = String(body.id_karyawan || '').trim();
  var override = body.override === undefined || body.override === null ? '' : String(body.override).trim();
  if (override !== '' && isNaN(Number(override))) return { ok: false, error: 'Jatah cuti harus berupa angka (atau kosongkan utk pakai otomatis).' };

  var lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    var sheet = getSheet(SHEET_KARYAWAN);
    var rows = sheet.getDataRange().getValues();
    for (var i = 1; i < rows.length; i++) {
      if (String(rows[i][0]).trim() !== idKaryawan) continue;
      sheet.getRange(i + 1, 6).setValue(override);
      return { ok: true };
    }
    return { ok: false, error: 'Karyawan tidak ditemukan.' };
  } finally {
    lock.releaseLock();
  }
}

function handleGetKuotaCutiSaya(idKaryawan) {
  var id = String(idKaryawan || '').trim();
  if (!id) return { ok: false, error: 'id_karyawan wajib diisi.' };
  var karyawan = findKaryawan(id);
  if (!karyawan) return { ok: false, error: 'Karyawan tidak ditemukan.' };
  var info = hitungKuotaCutiKaryawan(id);
  return { ok: true, kuota: info.kuota, terpakai: info.terpakai, sisa: info.sisa };
}

// ===================== HELPER =====================

function getSheet(name) {
  var sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(name);
  if (!sheet) throw new Error('Tab "' + name + '" tidak ditemukan. Jalankan setupSheet() dulu.');
  return sheet;
}

function findKaryawan(id) {
  var rows = getSheet(SHEET_KARYAWAN).getDataRange().getValues();
  for (var i = 1; i < rows.length; i++) {
    if (String(rows[i][0]).trim() === id) {
      return {
        id_karyawan: id,
        nama: String(rows[i][1]).trim(),
        status: String(rows[i][3]).trim(),
        divisi: teksSel(rows[i][KOL_KARYAWAN_DIVISI]),
        jam_kerja: teksSel(rows[i][KOL_KARYAWAN_JAM_KERJA])
      };
    }
  }
  return null;
}

function getConfig() {
  var rows = getSheet(SHEET_CONFIG).getDataRange().getValues();
  var config = {};
  for (var i = 1; i < rows.length; i++) {
    var key = String(rows[i][0]).trim();
    if (key) config[key] = parseFloat(rows[i][1]);
  }
  // fallback ke default kalau ada nilai yang kosong/rusak
  for (var k in DEFAULT_CONFIG) {
    if (isNaN(config[k])) config[k] = DEFAULT_CONFIG[k];
  }
  return config;
}

// Sel tanggal/waktu di Sheet bisa berubah jadi objek Date kalau tersentuh
// format otomatis — normalisasi balik ke string supaya perbandingan konsisten
function normalisasiTanggal(nilai) {
  if (nilai instanceof Date) {
    return Utilities.formatDate(nilai, TIMEZONE, 'yyyy-MM-dd');
  }
  return String(nilai).trim();
}

function normalisasiWaktu(nilai) {
  if (nilai instanceof Date) {
    return Utilities.formatDate(nilai, TIMEZONE, 'HH:mm:ss');
  }
  return String(nilai).trim();
}

// ===================== SETUP SEKALI JALAN / MIGRASI =====================

/**
 * Jalankan dari editor Apps Script (pilih fungsi ini → Run) setiap kali ada
 * tab baru yang perlu dibuat ATAU kolom baru yang perlu dimigrasikan.
 * AMAN dijalankan ulang berkali-kali — tab yang sudah ada dan datanya tidak
 * ditimpa, cuma kolom header yang hilang yang ditambahkan (idempotent).
 */
function setupSheet() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();

  if (!ss.getSheetByName(SHEET_KARYAWAN)) {
    var k = ss.insertSheet(SHEET_KARYAWAN);
    k.getRange(1, 1, 1, 8)
      .setValues([['id_karyawan', 'nama', 'pin_hash', 'status', 'tanggal_daftar', 'kuota_cuti_override', 'divisi', 'jam_kerja']])
      .setFontWeight('bold');
    // Karyawan contoh untuk testing internal Fase A
    var today = Utilities.formatDate(new Date(), TIMEZONE, 'yyyy-MM-dd');
    k.getRange(2, 1, 2, 8).setValues([
      ['OKT001', 'Test Rama', '', 'Aktif', today, '', '', ''],
      ['OKT002', 'Test Karyawan', '', 'Aktif', today, '', '', '']
    ]);
    k.setFrozenRows(1);
  } else {
    // Migrasi: tab Karyawan lama belum punya kolom kuota_cuti_override /
    // divisi / jam_kerja — tambahkan tanpa menyentuh data yang ada. Kosong =
    // pakai perhitungan otomatis kuota cuti (12 hari/thn setelah 1 thn kerja)
    // dan tanpa jadwal (status_waktu = TIDAK_BERLAKU).
    var karyawanLama = ss.getSheetByName(SHEET_KARYAWAN);
    var headerKaryawanLama = karyawanLama.getRange(1, 1, 1, Math.max(karyawanLama.getLastColumn(), 1)).getValues()[0];
    if (headerKaryawanLama.indexOf('kuota_cuti_override') === -1) {
      karyawanLama.getRange(1, 6).setValue('kuota_cuti_override').setFontWeight('bold');
    }
    if (headerKaryawanLama.indexOf('divisi') === -1) {
      karyawanLama.getRange(1, 7).setValue('divisi').setFontWeight('bold');
    }
    if (headerKaryawanLama.indexOf('jam_kerja') === -1) {
      karyawanLama.getRange(1, 8).setValue('jam_kerja').setFontWeight('bold');
    }
  }
  // jam_kerja dipaksa format teks supaya "08.00 - 16.00" tidak diubah Sheet
  ss.getSheetByName(SHEET_KARYAWAN).getRange('H:H').setNumberFormat('@');

  if (!ss.getSheetByName(SHEET_ABSENSI)) {
    var a = ss.insertSheet(SHEET_ABSENSI);
    a.getRange(1, 1, 1, 15)
      .setValues([
        [
          'id_absen',
          'id_karyawan',
          'nama',
          'tanggal',
          'waktu',
          'tipe_absen',
          'latitude',
          'longitude',
          'jarak_dari_kantor_m',
          'status_lokasi',
          'catatan',
          'status_verifikasi',
          'diverifikasi_oleh',
          'waktu_verifikasi',
          'status_waktu'
        ]
      ])
      .setFontWeight('bold');
    // Kolom tanggal & waktu dipaksa format teks supaya tidak berubah jadi Date
    a.getRange('D:E').setNumberFormat('@');
    a.setFrozenRows(1);
  } else {
    // Migrasi: tab Absensi lama (sebelum fitur Lembur) belum punya 3 kolom
    // verifikasi ini — tambahkan headernya tanpa menyentuh baris data yang ada.
    var absensiLama = ss.getSheetByName(SHEET_ABSENSI);
    var headerLama = absensiLama.getRange(1, 1, 1, Math.max(absensiLama.getLastColumn(), 1)).getValues()[0];
    if (headerLama.indexOf('status_verifikasi') === -1) {
      absensiLama.getRange(1, 12, 1, 3)
        .setValues([['status_verifikasi', 'diverifikasi_oleh', 'waktu_verifikasi']])
        .setFontWeight('bold');
    }
    // Migrasi: kolom status_waktu (terlambat/tepat waktu) di ujung kanan.
    // Baris lama dibiarkan kosong = tidak dinilai.
    var headerAbsensiTerbaru = absensiLama.getRange(1, 1, 1, Math.max(absensiLama.getLastColumn(), 1)).getValues()[0];
    if (headerAbsensiTerbaru.indexOf('status_waktu') === -1) {
      absensiLama.getRange(1, 15).setValue('status_waktu').setFontWeight('bold');
    }
  }

  if (!ss.getSheetByName(SHEET_CONFIG)) {
    var c = ss.insertSheet(SHEET_CONFIG);
    c.getRange(1, 1, 1, 3)
      .setValues([['key', 'value', 'keterangan']])
      .setFontWeight('bold');
    c.getRange(2, 1, 4, 3).setValues([
      ['lokasi_kantor_lat', DEFAULT_CONFIG.lokasi_kantor_lat, 'Latitude titik pusat Omah Kebon'],
      ['lokasi_kantor_lng', DEFAULT_CONFIG.lokasi_kantor_lng, 'Longitude titik pusat Omah Kebon'],
      ['radius_toleransi_m', DEFAULT_CONFIG.radius_toleransi_m, 'Radius toleransi dalam meter (1km)'],
      ['toleransi_terlambat_menit', DEFAULT_CONFIG.toleransi_terlambat_menit, 'Toleransi terlambat absen masuk, dalam menit']
    ]);
    c.setFrozenRows(1);
  } else {
    // Migrasi: tab Config lama belum punya toleransi_terlambat_menit
    // Ditulis di baris kosong PERTAMA di bawah header (bukan appendRow) supaya
    // tetap benar walau di bawah tabel ada blok lain (mis. banner peringatan).
    var configLama = ss.getSheetByName(SHEET_CONFIG);
    var barisConfig = configLama.getDataRange().getValues();
    var adaToleransi = false;
    var barisKosongPertama = -1;
    for (var ci = 1; ci < barisConfig.length; ci++) {
      var kunciC = String(barisConfig[ci][0]).trim();
      if (kunciC === 'toleransi_terlambat_menit') adaToleransi = true;
      if (kunciC === '' && barisKosongPertama === -1) barisKosongPertama = ci + 1;
    }
    if (!adaToleransi) {
      try {
        var barisTulis = barisKosongPertama !== -1 ? barisKosongPertama : barisConfig.length + 1;
        configLama.getRange(barisTulis, 1, 1, 3).setValues([[
          'toleransi_terlambat_menit', DEFAULT_CONFIG.toleransi_terlambat_menit, 'Toleransi terlambat absen masuk, dalam menit'
        ]]);
      } catch (errConfig) {
        Logger.log('PERHATIAN: gagal menambah baris toleransi_terlambat_menit di tab Config (' + errConfig +
          '). Tambahkan manual: kolom A = toleransi_terlambat_menit, kolom B = 15. Tanpa baris ini sistem tetap memakai default 15 menit.');
      }
    }
  }

  if (!ss.getSheetByName(SHEET_ADMIN)) {
    var ad = ss.insertSheet(SHEET_ADMIN);
    ad.getRange(1, 1, 1, 10)
      .setValues([[
        'id_admin', 'nama', 'role', 'pin_hash', 'status',
        'izin_approve_pengajuan', 'izin_verifikasi_lembur', 'izin_lihat_rekap_gaji',
        'tanggal_daftar', 'izin_lihat_pengajuan'
      ]])
      .setFontWeight('bold');
    var todayAdmin = Utilities.formatDate(new Date(), TIMEZONE, 'yyyy-MM-dd');
    ad.getRange(2, 1, 3, 10).setValues([
      ['ADM001', 'Mas Abim', 'OWNER', '', 'Aktif', true, true, true, todayAdmin, true],
      ['ADM002', 'Mbak Tika', 'REKAP', '', 'Aktif', false, true, true, todayAdmin, false],
      ['ADM003', 'Bu Lis', 'HR', '', 'Aktif', false, false, false, todayAdmin, true]
    ]);
    ad.setFrozenRows(1);
  } else {
    var adminLama = ss.getSheetByName(SHEET_ADMIN);
    var headerAdminLama = adminLama.getRange(1, 1, 1, Math.max(adminLama.getLastColumn(), 1)).getValues()[0];
    if (headerAdminLama.indexOf('izin_lihat_pengajuan') === -1) {
      var kolomBaru = adminLama.getLastColumn() + 1;
      adminLama.getRange(1, kolomBaru).setValue('izin_lihat_pengajuan').setFontWeight('bold');
    }
  }

  if (!ss.getSheetByName(SHEET_PENGAJUAN)) {
    var p = ss.insertSheet(SHEET_PENGAJUAN);
    p.getRange(1, 1, 1, 14)
      .setValues([[
        'id_pengajuan', 'id_karyawan', 'nama', 'tipe_izin', 'tanggal_mulai', 'tanggal_selesai',
        'jumlah_hari', 'alasan', 'lampiran_url', 'status', 'diajukan_pada',
        'diputuskan_oleh', 'diputuskan_pada', 'catatan_admin'
      ]])
      .setFontWeight('bold');
    p.getRange('E:F').setNumberFormat('@'); // tanggal_mulai/selesai sbg teks
    var todayPengajuan = Utilities.formatDate(new Date(), TIMEZONE, 'yyyy-MM-dd HH:mm:ss');
    p.getRange(2, 1, 1, 14).setValues([[
      'PJ-CONTOH-001', 'OKT001', 'Test Rama', 'CUTI', '2026-08-05', '2026-08-06',
      2, 'Pulang kampung (contoh data uji)', '', 'PENDING', todayPengajuan, '', '', ''
    ]]);
    p.setFrozenRows(1);
  }

  // Hapus tab default "Sheet1" kalau masih ada dan kosong
  var sheet1 = ss.getSheetByName('Sheet1');
  if (sheet1 && sheet1.getLastRow() === 0 && ss.getSheets().length > 5) {
    ss.deleteSheet(sheet1);
  }

  Logger.log('Setup selesai. Tab Karyawan, Absensi, Config, Admin, Pengajuan siap dipakai.');
}
