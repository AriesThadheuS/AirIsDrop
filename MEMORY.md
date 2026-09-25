# AirIsDrop — System Context & Memory State

## 1. Environment & API Endpoints
* **Production API Base**: `https://airisdrop.web.app` (or local relative `/api/`)
* **UAT Staging API Base**: `https://airisdrop-uat.web.app`
* **Local Development Server**: `http://localhost:5000`

---

## 2. Database Schema Snapshot

### `users`
* `uid` VARCHAR(128) PRIMARY KEY
* `email` VARCHAR(255) UNIQUE NOT NULL
* `lat` DOUBLE DEFAULT NULL
* `lon` DOUBLE DEFAULT NULL
* `is_online` TINYINT(1) DEFAULT 0
* `last_login` DATETIME DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP

### `encrypted_sessions`
* `session_id` VARCHAR(64) PRIMARY KEY
* `sender_uid` VARCHAR(128) NOT NULL (FK `users.uid`)
* `file_name` VARCHAR(255) NOT NULL
* `file_size_bytes` BIGINT NOT NULL
* `file_path` VARCHAR(512) NOT NULL
* `subject` VARCHAR(255) DEFAULT 'Untitled Transfer'
* `pin_hash` VARCHAR(255) NOT NULL
* `pin_edit_count` INT DEFAULT 0 (Max 2 edits allowed per session)
* `sender_lat` DOUBLE DEFAULT NULL
* `sender_lon` DOUBLE DEFAULT NULL
* `status` ENUM('PENDING', 'DOWNLOADED', 'EXPIRED') DEFAULT 'PENDING'
* `created_at` TIMESTAMP DEFAULT CURRENT_TIMESTAMP

---

## 3. Key Architectural Constants
* `SESSION_TTL`: 60 seconds
* `MAX_PROXIMITY_METRES`: 10.0 meters
* `MAX_PIN_EDITS`: 2 attempts
* `INDEXEDDB_CHUNK_SIZE`: 5 MB (5,242,880 bytes)
* `MAX_PAYLOAD_SIZE`: 1 GB (1,073,741,824 bytes)
