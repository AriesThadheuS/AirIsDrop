# AirIsDrop — System Architecture Specification

## 1. High-Level System Architecture

```
┌────────────────────────────────────────────────────────────────────────┐
│                        FLUTTER WEB FRONTEND                            │
│  ┌────────────────────────┐  ┌──────────────────────────────────────┐  │
│  │ MediaPipe Vision FSM   │  │ Client-Side AES-256 (SHA-256 PIN)    │  │
│  │  - Open Palm / Grab    │  │ Chunked IndexedDB (5 MB ArrayBuffer)│  │
│  └───────────┬────────────┘  └──────────────────┬───────────────────┘  │
└──────────────┼──────────────────────────────────┼──────────────────────┘
               │                                  │
         HTTPS / REST API                   Multipart HTTP Stream
               │                                  │
┌──────────────▼──────────────────────────────────▼──────────────────────┐
│                        NODE.JS EXPRESS BACKEND                         │
│  ┌────────────────────────┐  ┌──────────────────────────────────────┐  │
│  │ Firebase Admin Auth    │  │ 10m Haversine Proximity Filter       │  │
│  │ Bearer Token Verifier  │  │ Atomic Stream & Disk Purge Watchdog  │  │
│  └───────────┬────────────┘  └──────────────────┬───────────────────┘  │
└──────────────┼──────────────────────────────────┼──────────────────────┘
               │                                  │
         SQL Connection Pool                 Storage Engine
               │                                  │
┌──────────────▼──────────────────────────────────▼──────────────────────┐
│                          MYSQL DATABASE                                │
│  - users (uid, email, lat, lon, is_online)                             │
│  - encrypted_sessions (session_id, pin_hash, pin_edit_count, TTL)      │
│  - Scheduled Purge Event (ev_cleanup_expired_sessions every 10s)       │
└────────────────────────────────────────────────────────────────────────┘
```

---

## 2. MediaPipe Vision Mathematical Pipeline

Hand state is evaluated using relative coordinate normalization anchored to Landmark 0 (Wrist):

### 2.1 Reference Distance Calculation
$$D_{\text{base}} = \Vert P_9 - P_0 \Vert = \sqrt{(x_9 - x_0)^2 + (y_9 - y_0)^2 + (z_9 - z_0)^2}$$

### 2.2 Curl Ratio Formula
$$R_{\text{curl}} = \frac{1}{4} \sum_{i \in \{8,12,16,20\}} \frac{\Vert P_i - P_0 \Vert}{D_{\text{base}}}$$

### 2.3 State Machine Thresholds
* **Open Palm**: $R_{\text{curl}} > 1.35$
* **Partial Close (Grab)**: $1.15 \le R_{\text{curl}} \le 1.30$
* **Fist Closed**: $R_{\text{curl}} < 1.15$

---

## 3. Spatial Geofencing Mathematics (3D Haversine)

The physical distance $d$ between Sender $(lat_1, lon_1)$ and Receiver $(lat_2, lon_2)$ is computed in meters:

$$\Delta lat = \frac{\pi}{180} (lat_2 - lat_1), \quad \Delta lon = \frac{\pi}{180} (lon_2 - lon_1)$$

$$a = \sin^2\left(\frac{\Delta lat}{2}\right) + \cos\left(\frac{\pi \cdot lat_1}{180}\right) \cos\left(\frac{\pi \cdot lat_2}{180}\right) \sin^2\left(\frac{\Delta lon}{2}\right)$$

$$c = 2 \cdot \text{atan2}\left(\sqrt{a}, \sqrt{1 - a}\right)$$

$$d = R \cdot c \quad \text{where } R = 6,371,000\text{ meters}$$

Discovery Constraint: $0 \le d \le 10\text{ meters}$.

---

## 4. Zero-Heap Storage Pipeline
1. **Client Encryption**: Payload converted to Uint8List and XOR/AES-encrypted using SHA-256 derived PIN key.
2. **Chunked Staging**: Payload written to disk (`./uploads/AIR-*.enc`) via Express Multer stream with 1 GB capacity limit.
3. **Atomic Consumption**: On `/api/download-with-pin`, backend streams binary data to Receiver. Upon stream `end` event, `fs.unlinkSync` and MySQL `DELETE` are triggered synchronously.
4. **Client Persistence**: Receiver stores payload in 5 MB `ArrayBuffer` chunks inside IndexedDB via `LocalSQLService`.
