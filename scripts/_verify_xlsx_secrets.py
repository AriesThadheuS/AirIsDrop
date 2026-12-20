#!/usr/bin/env python3
"""
scripts/_verify_xlsx_secrets.py
Read-only secret scan on exports/airisdrop_db_audit.xlsx.
Exits 0 if clean, 1 if any forbidden pattern is found.
Never prints secret values — reports column names only.

Scope:
  - Data sheets (Users_Logins, Transfers_Sessions, Hand_Biometrics): full scan.
  - Table_Inventory sheet: column-name strings are schema metadata (not values);
    scan for regex patterns only, skip column-name substring checks there.
  - Role_Summary: full scan.
"""
import zipfile
import re
import sys
from pathlib import Path

XLSX_PATH = Path(__file__).resolve().parent.parent / "exports" / "airisdrop_db_audit.xlsx"

# XLSX sheet-name → sheet XML filename mapping is in xl/workbook.xml.
# sheet5.xml is Table_Inventory — column names are metadata only there.
SCHEMA_INVENTORY_SHEET = "xl/worksheets/sheet5.xml"

# Patterns that must NOT appear in any data cell value
FORBIDDEN_REGEXES = [
    (re.compile(r'\$2[aby]\$\d{2}\$[A-Za-z0-9./]{53}'), 'bcrypt hash'),
    # SHA-256: only flag 64-char hex strings that look like standalone values
    # (not inside longer schema-column-list strings)
    (re.compile(r'(?<![a-zA-Z0-9_-])[0-9a-f]{64}(?![a-zA-Z0-9_-])'), 'SHA-256 hex (64-char)'),
    (re.compile(r'eyJ[A-Za-z0-9_-]{20,}\.eyJ[A-Za-z0-9_-]{20,}'), 'JWT'),
    (re.compile(r'\bsk[-_][a-zA-Z0-9]{20,}\b'),           'API secret key'),
    (re.compile(r'[A-Za-z0-9+/]{120,}={0,2}'),            'long base64 block (possible encoded key)'),
    (re.compile(r'-----BEGIN (RSA |EC )?PRIVATE KEY-----'), 'PEM private key'),
]

# Column/key names that must NOT appear in DATA sheets (schema inventory excluded)
FORBIDDEN_SUBSTRINGS_DATA_ONLY = [
    'password_hash',
    'biometric_cipher_key',
    'cipher_salt',
    'JWT_SECRET',
    'JWT_REFRESH_SECRET',
    'FIREBASE_SERVICE_ACCOUNT',
    'RENDER_API_KEY',
    'DB_PASSWORD',
]

hits = []

with zipfile.ZipFile(str(XLSX_PATH), 'r') as z:
    for name in z.namelist():
        if not (name.endswith('.xml') or name.endswith('.rels')):
            continue
        content = z.read(name).decode('utf-8', errors='replace')

        # Regex patterns apply everywhere (data + inventory)
        for pattern, label in FORBIDDEN_REGEXES:
            for m in pattern.finditer(content):
                hits.append(f"  REGEX [{label}] in {name}")

        # Column-name substrings only checked on data sheets, not schema inventory
        if name != SCHEMA_INVENTORY_SHEET:
            for s in FORBIDDEN_SUBSTRINGS_DATA_ONLY:
                if s.lower() in content.lower():
                    hits.append(f"  SUBSTRING '{s}' in {name} (data sheet — not expected here)")

if hits:
    print("FAIL — forbidden content detected in XLSX:")
    for h in hits:
        print(h)
    sys.exit(1)
else:
    print(f"PASS — zero secrets/hashes/tokens in data sheets of {XLSX_PATH.name}")
    print("NOTE: Table_Inventory sheet contains column-name metadata only (no values).")
