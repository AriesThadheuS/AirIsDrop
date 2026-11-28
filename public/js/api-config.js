/**
 * AirIsDrop - Runtime API Base Configuration
 * ------------------------------------------
 * When frontend is served from Firebase Hosting (airisdrop.web.app) and the
 * backend runs on AWS EC2, set window.__AIRISDROP_API_BASE here BEFORE any
 * other script loads.
 *
 * HOW TO USE:
 *   1. After you have your EC2 Public IP (e.g. 13.x.x.x), uncomment the line below.
 *   2. Replace <EC2_PUBLIC_IP> with the real IP.
 *   3. Run:  firebase deploy --only hosting
 *
 * Priority chain (highest → lowest):
 *   window.__AIRISDROP_API_BASE  ← this file
 *   localStorage.getItem('airisdrop_api_base')
 *   <meta name="airisdrop-api-base" content="...">
 *   window.location.origin  (same-origin / local dev fallback)
 */

// window.__AIRISDROP_API_BASE = 'http://<EC2_PUBLIC_IP>:3000';
