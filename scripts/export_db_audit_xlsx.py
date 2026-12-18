#!/usr/bin/env python3
"""
AirIsDrop — Safe Database & Role Audit Excel Exporter
----------------------------------------------------
Exports non-secret metadata from Aiven MySQL (defaultdb) into
exports/airisdrop_db_audit.xlsx using openpyxl.

STRICT SECURITY:
- NEVER selects or writes plaintext passwords, password_hash, salts,
  biometric_cipher_key, JWTs, or .env secret values.
- Converts credential columns to booleans (password_set, has_pin).
"""

import json
import os
import subprocess
import sys
from pathlib import Path
from openpyxl import Workbook
from openpyxl.styles import Font, PatternFill, Alignment

ROOT = Path(__file__).resolve().parent.parent
OUT_PATH = ROOT / "exports" / "airisdrop_db_audit.xlsx"
OUT_PATH.parent.mkdir(parents=True, exist_ok=True)

NODE_QUERY_SCRIPT = r"""
require('dotenv').config({ path: 'server/.env' });
const db = require('./server/config/db');

(async () => {
  const [tableMeta] = await db.query(
    `SELECT TABLE_NAME, TABLE_COLLATION, TABLE_ROWS
     FROM information_schema.TABLES
     WHERE TABLE_SCHEMA = DATABASE()
     ORDER BY TABLE_NAME`
  );

  const [colMeta] = await db.query(
    `SELECT TABLE_NAME, COLUMN_NAME, DATA_TYPE
     FROM information_schema.COLUMNS
     WHERE TABLE_SCHEMA = DATABASE()
     ORDER BY TABLE_NAME, ORDINAL_POSITION`
  );

  const [users] = await db.query(
    `SELECT id, firebase_uid, username, email, status, plan_tier, plan_expires_at,
            last_active_at, created_at,
            (password_hash IS NOT NULL AND password_hash != '') AS password_set
     FROM users
     ORDER BY id DESC`
  );

  const [encSessions] = await db.query(
    `SELECT session_id, sender_id, receiver_id, file_name, file_size_bytes,
            status, sender_plan_tier,
            (pin_hash IS NOT NULL AND pin_hash != '') AS has_pin,
            pin_edit_count, created_at, expires_at
     FROM encrypted_sessions
     ORDER BY created_at DESC
     LIMIT 500`
  );

  const [p2pSessions] = await db.query(
    `SELECT session_id, sender_uid, receiver_uid, status, signal_type,
            initiated_at, expires_at
     FROM p2p_sessions
     ORDER BY initiated_at DESC
     LIMIT 500`
  );

  const [bioRows] = await db.query(
    `SELECT id AS bio_id, user_id, gesture_type, landmark_vector, created_at, updated_at
     FROM hand_biometrics
     ORDER BY updated_at DESC`
  );

  const superEnabled = (process.env.SUPER_USER_ENABLED || '').toLowerCase() === 'true';
  const superEmails = (process.env.SUPER_USER_EMAILS || '')
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);

  const biometrics = bioRows.map((r) => {
    let vec = {};
    try {
      vec = typeof r.landmark_vector === 'string'
        ? JSON.parse(r.landmark_vector)
        : (r.landmark_vector || {});
    } catch (_) {}
    return {
      bio_id: r.bio_id,
      user_id: String(r.user_id),
      handedness: vec.handedness || 'unspecified',
      gesture_type: r.gesture_type,
      has_open_hand: Array.isArray(vec.openHand) && vec.openHand.length === 21,
      has_closed_fist: Array.isArray(vec.closedFist) && vec.closedFist.length === 21,
      created_at: r.created_at,
      updated_at: r.updated_at,
    };
  });

  const payload = {
    superEnabled,
    superEmailsCount: superEmails.length,
    superEmails,
    tableMeta,
    colMeta,
    users: users.map((u) => {
      const emailLower = String(u.email || '').toLowerCase();
      const isSuper = superEnabled && superEmails.includes(emailLower);
      return {
        id: u.id,
        firebase_uid: u.firebase_uid || '',
        username: u.username || '',
        email: u.email || '',
        role: isSuper ? 'SUPER_USER' : (String(u.status || '').toUpperCase() === 'SUPERVISOR' ? 'SUPERVISOR' : 'USER'),
        plan_tier: isSuper ? 'PRO (SUPER_USER)' : (u.plan_tier || 'FREE'),
        auth_status: u.status || 'ACTIVE',
        last_active_at: u.last_active_at || '',
        created_at: u.created_at || '',
        password_set: Boolean(u.password_set),
      };
    }),
    encSessions,
    p2pSessions,
    biometrics,
  };

  console.log('__AUDIT_JSON_START__');
  console.log(JSON.stringify(payload));
  console.log('__AUDIT_JSON_END__');
  process.exit(0);
})().catch((e) => {
  console.error(e.message);
  process.exit(1);
});
"""


def fetch_db_snapshot():
    res = subprocess.run(
        ["node", "-e", NODE_QUERY_SCRIPT],
        cwd=str(ROOT),
        capture_output=True,
        text=True,
        check=True,
    )
    out = res.stdout
    start = out.index("__AUDIT_JSON_START__") + len("__AUDIT_JSON_START__")
    end = out.index("__AUDIT_JSON_END__")
    return json.loads(out[start:end].strip())


def style_header(ws, row_idx=1):
    fill = PatternFill(start_color="0B1D2E", end_color="0B1D2E", fill_type="solid")
    font = Font(bold=True, color="00F0FF")
    for cell in ws[row_idx]:
        cell.fill = fill
        cell.font = font
        cell.alignment = Alignment(horizontal="left", vertical="center")


def autosize(ws):
    for col in ws.columns:
        max_len = 0
        col_letter = col[0].column_letter
        for cell in col:
            val = str(cell.value or "")
            if len(val) > max_len:
                max_len = len(val)
        ws.column_dimensions[col_letter].width = min(max(max_len + 3, 12), 48)


def main():
    data = fetch_db_snapshot()
    wb = Workbook()

    # 1. Role_Summary
    ws_role = wb.active
    ws_role.title = "Role_Summary"
    users = data["users"]
    super_users = [u for u in users if u["role"] == "SUPER_USER"]
    supervisors = [u for u in users if u["role"] == "SUPERVISOR"]
    regular_users = [u for u in users if u["role"] == "USER"]

    ws_role.append(["Role / Entitlement", "Count / Status", "Details (Non-Secret)"])
    style_header(ws_role, 1)
    ws_role.append([
        "Super User / Admin",
        len(super_users) if super_users else data["superEmailsCount"],
        f"SUPER_USER_ENABLED={data['superEnabled']}; configured_emails={data['superEmailsCount']}"
    ])
    ws_role.append(["Supervisors", len(supervisors), ", ".join(u["email"] for u in supervisors) or "None configured in DB"])
    ws_role.append(["Standard Users", len(regular_users), f"Total registered users in defaultdb.users: {len(users)}"])
    ws_role.append(["Biometric Templates", len(data["biometrics"]), "Saved rows in defaultdb.hand_biometrics (open + closed)"])
    ws_role.append(["Encrypted Transfer Sessions", len(data["encSessions"]), "Rows in defaultdb.encrypted_sessions"])
    ws_role.append(["P2P Signaling Sessions", len(data["p2pSessions"]), "Rows in defaultdb.p2p_sessions"])
    autosize(ws_role)

    # 2. Users_Logins (NO password_hash, NO secrets)
    ws_users = wb.create_sheet("Users_Logins")
    ws_users.append(["id", "firebase_uid", "username", "email", "role", "plan_tier", "auth_status", "last_active_at", "created_at", "password_set"])
    style_header(ws_users, 1)
    for u in users:
        ws_users.append([
            u["id"], u["firebase_uid"], u["username"], u["email"], u["role"],
            u["plan_tier"], u["auth_status"], str(u["last_active_at"]), str(u["created_at"]), bool(u["password_set"])
        ])
    autosize(ws_users)

    # 3. Transfers_Sessions
    ws_tx = wb.create_sheet("Transfers_Sessions")
    ws_tx.append(["source_table", "session_id", "sender_id", "receiver_id", "file_name", "file_size_bytes", "status", "has_pin", "pin_edit_count", "plan_or_signal", "created_at", "expires_at"])
    style_header(ws_tx, 1)
    for s in data["encSessions"]:
        ws_tx.append([
            "encrypted_sessions", s["session_id"], s["sender_id"], s["receiver_id"] or "",
            s["file_name"] or "", s["file_size_bytes"] or 0, s["status"] or "",
            bool(s["has_pin"]), s["pin_edit_count"] or 0, s["sender_plan_tier"] or "FREE",
            str(s["created_at"] or ""), str(s["expires_at"] or "")
        ])
    for p in data["p2pSessions"]:
        ws_tx.append([
            "p2p_sessions", p["session_id"], p["sender_uid"] or "", p["receiver_uid"] or "",
            "", 0, p["status"] or "", False, 0, p["signal_type"] or "",
            str(p["initiated_at"] or ""), str(p["expires_at"] or "")
        ])
    autosize(ws_tx)

    # 4. Hand_Biometrics (NO cipher_key / cipher_salt)
    ws_bio = wb.create_sheet("Hand_Biometrics")
    ws_bio.append(["bio_id", "user_id", "handedness", "gesture_type", "has_open_hand_21pt", "has_closed_fist_21pt", "created_at", "updated_at"])
    style_header(ws_bio, 1)
    for b in data["biometrics"]:
        ws_bio.append([
            b["bio_id"], b["user_id"], b["handedness"], b["gesture_type"],
            b["has_open_hand"], b["has_closed_fist"], str(b["created_at"] or ""), str(b["updated_at"] or "")
        ])
    autosize(ws_bio)

    # 5. Table_Inventory
    ws_inv = wb.create_sheet("Table_Inventory")
    ws_inv.append(["table_name", "collation", "approx_rows", "columns"])
    style_header(ws_inv, 1)
    cols_by_table = {}
    for c in data["colMeta"]:
        cols_by_table.setdefault(c["TABLE_NAME"], []).append(f"{c['COLUMN_NAME']} ({c['DATA_TYPE']})")
    for t in data["tableMeta"]:
        tname = t["TABLE_NAME"]
        ws_inv.append([tname, t["TABLE_COLLATION"], t["TABLE_ROWS"] or 0, ", ".join(cols_by_table.get(tname, []))])
    autosize(ws_inv)

    wb.save(OUT_PATH)
    print(f"Exported safe audit workbook: {OUT_PATH}")
    print(f"Sheets: {wb.sheetnames}")
    print(f"Counts -> Users: {len(users)}, Biometrics: {len(data['biometrics'])}, EncryptedSessions: {len(data['encSessions'])}, P2PSessions: {len(data['p2pSessions'])}, Tables: {len(data['tableMeta'])}")


if __name__ == "__main__":
    main()
