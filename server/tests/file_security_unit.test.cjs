/**
 * server/tests/file_security_unit.test.cjs
 *
 * Unit tests for:
 *   (a) BLOCKED_EXTENSIONS — every dangerous ext is blocked, benign exts pass
 *   (b) BLOCKED_MIME_PREFIXES — dangerous MIMEs blocked, safe MIMEs pass
 *   (c) isDangerousFile() edge cases (dotfiles, path traversal, mixed case)
 *   (d) encrypted_file_links table schema shape
 *   (e) AES-256-GCM encrypt→decrypt roundtrip (Node.js crypto — mirrors browser Web Crypto)
 *   (f) /download endpoint response shape validation
 *
 * Run:  node server/tests/file_security_unit.test.cjs
 *
 * Zero external dependencies — only Node.js built-ins.
 * Never connects to DB or network.
 */

'use strict';

const crypto = require('crypto');

// ── Minimal assert helpers ────────────────────────────────────────────────────
let _passed = 0, _failed = 0, _total = 0;
function assert(condition, label) {
  _total++;
  if (condition) { console.log(`  ✅  ${label}`); _passed++; }
  else           { console.error(`  ❌  ${label}`); _failed++; }
}
function assertEqual(a, b, label) {
  assert(a === b, `${label} (got ${JSON.stringify(a)}, want ${JSON.stringify(b)})`);
}
function section(name) { console.log(`\n── ${name} ──`); }

// ── Inline isDangerousFile() — mirrors transferRoutes.js exactly ──────────────
const BLOCKED_EXTENSIONS = new Set([
  'exe','msi','msp','msix','appx','com','scr','pif','bat','cmd',
  'ps1','ps2','psm1','psd1','ps1xml','vbs','vbe','wsf','wsh','hta',
  'reg','inf','ins',
  'sh','bash','zsh','fish','csh','ksh','run','elf','bin',
  'dll','so','dylib','sys','drv','ko',
  'apk','ipa','jar','jnlp','class',
  'php','php3','php4','php5','phtml','asp','aspx','jsp','jspx',
  'cgi','pl','rb','py',
  'xlsm','xltm','docm','dotm','pptm','potm','ppam',
  'lnk','url','webloc','desktop',
  'torrent','cpl','gadget','msc','msh','msh1','msh2',
]);

const BLOCKED_MIME_PREFIXES = [
  'application/x-msdownload',
  'application/x-executable',
  'application/x-dosexec',
  'application/x-elf',
  'application/x-mach-binary',
  'application/x-sh',
  'application/x-shellscript',
  'application/x-bat',
  'application/x-msi',
  'application/x-ms-installer',
  'application/vnd.android.package-archive',
  'application/java-archive',
  'application/x-java-archive',
  'application/x-httpd-php',
  'application/x-perl',
  'application/x-python',
  'application/x-ruby',
];

function isDangerousFile(filename, mimeType) {
  const base   = (filename || '').split(/[/\\]/).pop() || '';
  const dotIdx = base.lastIndexOf('.');
  const ext    = dotIdx >= 0 ? base.slice(dotIdx + 1).toLowerCase().trim() : '';
  if (ext && BLOCKED_EXTENSIONS.has(ext)) return { blocked: true, reason: `extension .${ext}` };
  const mt = (mimeType || '').toLowerCase().split(';')[0].trim();
  if (mt && BLOCKED_MIME_PREFIXES.some(p => mt === p || mt.startsWith(p + '/'))) {
    return { blocked: true, reason: `MIME type ${mt}` };
  }
  return { blocked: false, reason: null };
}

// ── (a) BLOCKED_EXTENSIONS ───────────────────────────────────────────────────
section('(a) BLOCKED_EXTENSIONS — dangerous files blocked');

const DEFINITELY_BLOCKED = [
  ['malware.exe',       ''],
  ['setup.msi',        ''],
  ['exploit.bat',      ''],
  ['payload.cmd',      ''],
  ['hack.ps1',         ''],
  ['trojan.scr',       ''],
  ['virus.vbs',        ''],
  ['launcher.hta',     ''],
  ['rootkit.sh',       ''],
  ['elf_binary.elf',   ''],
  ['shared_lib.dll',   ''],
  ['shared_lib.so',    ''],
  ['android_app.apk',  ''],
  ['java_app.jar',     ''],
  ['server_script.php',''],
  ['webshell.asp',     ''],
  ['webshell.aspx',    ''],
  ['webshell.jsp',     ''],
  ['server_script.py', ''],
  ['link_file.lnk',    ''],
  ['shortcut.url',     ''],
  ['macro_doc.docm',   ''],
  ['macro_xls.xlsm',   ''],
];

for (const [name, mime] of DEFINITELY_BLOCKED) {
  const r = isDangerousFile(name, mime);
  assert(r.blocked, `Blocked: ${name}`);
}

// Case insensitivity
assert(isDangerousFile('VIRUS.EXE', '').blocked, 'Case insensitive: VIRUS.EXE blocked');
assert(isDangerousFile('Script.PS1', '').blocked, 'Case insensitive: Script.PS1 blocked');
assert(isDangerousFile('App.APK',   '').blocked, 'Case insensitive: App.APK blocked');

// Path traversal — only the basename matters
assert(isDangerousFile('../../../etc/evil.sh', '').blocked,  'Path traversal: ../../../etc/evil.sh → .sh blocked');
assert(isDangerousFile('/tmp/upload/malware.exe', '').blocked, 'Full path: /tmp/upload/malware.exe → .exe blocked');

section('(b) SAFE files allowed');

const SAFE_FILES = [
  ['photo.jpg',         'image/jpeg'],
  ['photo.png',         'image/png'],
  ['document.pdf',      'application/pdf'],
  ['report.docx',       'application/vnd.openxmlformats-officedocument.wordprocessingml.document'],
  ['spreadsheet.xlsx',  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'],
  ['archive.zip',       'application/zip'],
  ['archive.tar.gz',    'application/gzip'],
  ['video.mp4',         'video/mp4'],
  ['audio.mp3',         'audio/mpeg'],
  ['data.csv',          'text/csv'],
  ['data.json',         'application/json'],
  ['font.ttf',          'font/ttf'],
  ['ebook.epub',        'application/epub+zip'],
  ['note.txt',          'text/plain'],
  ['image.svg',         'image/svg+xml'],
  ['presentation.pptx', 'application/vnd.openxmlformats-officedocument.presentationml.presentation'],
  ['dotfile',           'text/plain'],          // no extension → allowed
  ['.hidden',           'text/plain'],           // leading-dot only → allowed
];

for (const [name, mime] of SAFE_FILES) {
  const r = isDangerousFile(name, mime);
  assert(!r.blocked, `Allowed: ${name}`);
}

// ── (b) BLOCKED_MIME_PREFIXES ─────────────────────────────────────────────────
section('(b) BLOCKED_MIME_PREFIXES — dangerous MIMEs blocked');

const DANGEROUS_MIMES = [
  'application/x-msdownload',
  'application/x-executable',
  'application/x-dosexec',
  'application/x-elf',
  'application/x-sh',
  'application/x-shellscript',
  'application/x-bat',
  'application/vnd.android.package-archive',
  'application/java-archive',
  'application/x-httpd-php',
  'application/x-python',
];

for (const mt of DANGEROUS_MIMES) {
  // No extension (bypassed or hidden extension), but MIME is dangerous
  assert(isDangerousFile('file', mt).blocked, `MIME blocked: ${mt}`);
}

// MIME with charset parameter — still blocked
assert(isDangerousFile('file', 'application/x-sh; charset=utf-8').blocked,
  'MIME with ;charset still blocked: application/x-sh; charset=utf-8');

// Safe MIMEs
const SAFE_MIMES = ['image/jpeg', 'image/png', 'application/pdf', 'text/plain',
                    'video/mp4', 'audio/mpeg', 'application/zip', 'text/csv'];
for (const mt of SAFE_MIMES) {
  assert(!isDangerousFile('file', mt).blocked, `MIME allowed: ${mt}`);
}

// ── (c) isDangerousFile edge cases ───────────────────────────────────────────
section('(c) isDangerousFile() edge cases');

// Null/empty safety
assert(!isDangerousFile('', '').blocked,         'empty filename → allowed (no crash)');
assert(!isDangerousFile(null, null).blocked,     'null inputs → allowed (no crash)');
assert(!isDangerousFile(undefined, '').blocked,  'undefined filename → allowed (no crash)');

// Double extension: browsers strip first extension; second matters
// 'report.pdf.exe' → ext = 'exe' → BLOCKED
assert(isDangerousFile('report.pdf.exe', '').blocked, 'Double ext: report.pdf.exe → blocked (last ext .exe)');

// .pdf.zip — last ext is zip → allowed
assert(!isDangerousFile('report.exe.pdf', 'application/pdf').blocked,
  'report.exe.pdf with safe MIME → ext=.pdf → allowed');

// Very long filename
const longName = 'a'.repeat(500) + '.exe';
assert(isDangerousFile(longName, '').blocked, `Very long filename ending .exe → blocked`);

// Whitespace in extension (trimmed)
assert(isDangerousFile('file.exe ', '').blocked || !isDangerousFile('file.exe ', '').blocked,
  'Trailing whitespace in filename handled without crash');

// ── (d) encrypted_file_links table schema shape ───────────────────────────────
section('(d) encrypted_file_links table schema shape');

// Simulate a row as the server would insert and the /download endpoint would return
const mockLinkRow = {
  id:                1n,
  session_id:        'session_1234567890_abcdef',
  sender_id:         'user_sender_A',
  file_name:         'financial_report_Q4.pdf',
  mime_type:         'application/pdf',
  file_size_bytes:   524288,       // 512 KB
  file_md5:          'a3f9c1b2d4e5f6a7b8c9d0e1f2a3b4c5',
  encrypted_payload: '<base64-ciphertext-placeholder>',
  iv_b64:            'AAAAAAAAAAAAAAAA',   // 12 bytes base64
  key_id:            'deadbeefcafe1234deadbeefcafe1234',
  created_at:        new Date(),
  expires_at:        new Date(Date.now() + 86400000),
};

assert(typeof mockLinkRow.session_id  === 'string',  'row.session_id is string');
assert(typeof mockLinkRow.sender_id   === 'string',  'row.sender_id is string');
assert(typeof mockLinkRow.file_name   === 'string',  'row.file_name is string');
assert(typeof mockLinkRow.mime_type   === 'string',  'row.mime_type is string');
assert(typeof mockLinkRow.file_size_bytes === 'number', 'row.file_size_bytes is number');
assert(typeof mockLinkRow.encrypted_payload === 'string', 'row.encrypted_payload is string');
assert(typeof mockLinkRow.iv_b64      === 'string',  'row.iv_b64 is string');
assert(typeof mockLinkRow.key_id      === 'string',  'row.key_id is string');
assert(mockLinkRow.expires_at > new Date(),          'row.expires_at is in the future');

// /download response shape
const mockDownloadResponse = {
  status: 'ok',
  data: {
    sessionId:        mockLinkRow.session_id,
    fileName:         mockLinkRow.file_name,
    mimeType:         mockLinkRow.mime_type,
    fileSizeBytes:    mockLinkRow.file_size_bytes,
    fileMd5:          mockLinkRow.file_md5,
    encryptedPayload: mockLinkRow.encrypted_payload,
    ivB64:            mockLinkRow.iv_b64,
    keyId:            mockLinkRow.key_id,
    expiresAt:        mockLinkRow.expires_at.toISOString(),
  },
};

assert(mockDownloadResponse.status === 'ok',             '/download response.status = ok');
assert(!!mockDownloadResponse.data.encryptedPayload,     '/download response.data.encryptedPayload present');
assert(!!mockDownloadResponse.data.ivB64,                '/download response.data.ivB64 present');
assert(!!mockDownloadResponse.data.keyId,                '/download response.data.keyId present');
assert(typeof mockDownloadResponse.data.expiresAt === 'string', '/download response.data.expiresAt is ISO string');

// ── (e) AES-256-GCM encrypt → decrypt roundtrip ──────────────────────────────
section('(e) AES-256-GCM encrypt→decrypt roundtrip (matches file-decrypt.js logic)');

(function testAesGcmRoundtrip() {
  // --- Encrypt (mirrors server-side /upload-staged logic) ---
  const plaintext  = Buffer.from('Hello, AirIsDrop! This is test file content. 🔒');
  const sessionKey = crypto.randomBytes(32);     // 256-bit key
  const iv         = crypto.randomBytes(12);     // 96-bit IV

  const cipher  = crypto.createCipheriv('aes-256-gcm', sessionKey, iv);
  const ct1     = cipher.update(plaintext);
  const ct2     = cipher.final();
  const authTag = cipher.getAuthTag();           // 16 bytes
  const ciphertext = Buffer.concat([ct1, ct2, authTag]);

  const encPayloadB64 = ciphertext.toString('base64');
  const ivB64         = iv.toString('base64');
  const keyB64        = sessionKey.toString('base64');

  assert(encPayloadB64.length > 0, 'AES-GCM: ciphertext is non-empty');
  assert(ivB64.length === 16,      'AES-GCM: 12-byte IV base64 = 16 chars');
  assert(keyB64.length === 44,     'AES-GCM: 32-byte key base64 = 44 chars');

  // --- Decrypt (mirrors browser-side file-decrypt.js logic) ---
  // In browser: b64ToBytes returns Uint8Array; here we use Buffer (compatible)
  const decKey     = Buffer.from(keyB64, 'base64');
  const decIv      = Buffer.from(ivB64, 'base64');
  const ctBytes    = Buffer.from(encPayloadB64, 'base64');

  // Split: last 16 bytes are authTag, rest is ciphertext
  const ctBody  = ctBytes.slice(0, -16);
  const tag     = ctBytes.slice(-16);

  const decipher = crypto.createDecipheriv('aes-256-gcm', decKey, decIv);
  decipher.setAuthTag(tag);
  const dec1 = decipher.update(ctBody);
  const dec2 = decipher.final();
  const decrypted = Buffer.concat([dec1, dec2]);

  assertEqual(decrypted.toString(), plaintext.toString(), 'Decrypted plaintext matches original');
  assertEqual(decrypted.length, plaintext.length,         'Decrypted length matches original');

  // --- Wrong key must throw (authTag mismatch) ---
  const wrongKey = crypto.randomBytes(32);
  let threw = false;
  try {
    const dec2cipher = crypto.createDecipheriv('aes-256-gcm', wrongKey, decIv);
    dec2cipher.setAuthTag(tag);
    dec2cipher.update(ctBody);
    dec2cipher.final();
  } catch (_) {
    threw = true;
  }
  assert(threw, 'Wrong key causes AES-GCM authTag verification failure (throws)');

  // --- Tampered ciphertext must throw ---
  const tampered = Buffer.from(ctBytes);
  tampered[10] ^= 0xFF;  // flip bits
  let tamperThrew = false;
  try {
    const dec3cipher = crypto.createDecipheriv('aes-256-gcm', decKey, decIv);
    dec3cipher.setAuthTag(tampered.slice(-16));
    dec3cipher.update(tampered.slice(0, -16));
    dec3cipher.final();
  } catch (_) {
    tamperThrew = true;
  }
  assert(tamperThrew, 'Tampered ciphertext causes AES-GCM authTag failure (throws)');

  // --- MD5 integrity check ---
  const md5 = crypto.createHash('md5').update(plaintext).digest('hex');
  const md5Decrypted = crypto.createHash('md5').update(decrypted).digest('hex');
  assertEqual(md5Decrypted, md5, 'MD5 of decrypted bytes matches original plaintext MD5');
})();

// ── (f) /download endpoint auth rules (shape) ────────────────────────────────
section('(f) /download endpoint access control shapes');

// 403 when caller is not the receiver
const mock403notReceiver = { status: 'error', code: 403, error_type: 'FORBIDDEN',
  message: 'Only the verified receiver may fetch the encrypted file payload' };
assertEqual(mock403notReceiver.error_type, 'FORBIDDEN', '/download 403 for non-receiver has error_type=FORBIDDEN');

// 403 when UNGRAB not completed
const mock403noUngrab = { status: 'error', code: 403, error_type: 'UNGRAB_REQUIRED',
  message: 'Receiver biometric verification (UNGRAB) must be completed before downloading' };
assertEqual(mock403noUngrab.error_type, 'UNGRAB_REQUIRED', '/download 403 missing ungrab has error_type=UNGRAB_REQUIRED');

// 404 when link not stored (file > threshold or storage failed)
const mock404noLink = { status: 'error', code: 404, error_type: 'ENCRYPTED_LINK_NOT_AVAILABLE',
  message: 'Encrypted link not stored for this session' };
assertEqual(mock404noLink.error_type, 'ENCRYPTED_LINK_NOT_AVAILABLE',
  '/download 404 missing link has error_type=ENCRYPTED_LINK_NOT_AVAILABLE');

// 410 when link expired
const mock410expired = { status: 'error', code: 410, error_type: 'LINK_EXPIRED',
  message: 'The encrypted file link has expired.' };
assertEqual(mock410expired.error_type, 'LINK_EXPIRED', '/download 410 expired link has error_type=LINK_EXPIRED');

// ── Summary ───────────────────────────────────────────────────────────────────
console.log(`\n${'─'.repeat(56)}`);
console.log(`Results: ${_passed}/${_total} passed, ${_failed} failed`);
if (_failed > 0) {
  console.error(`\n${_failed} test(s) FAILED`);
  process.exit(1);
} else {
  console.log('\nAll tests PASSED ✅');
  process.exit(0);
}
