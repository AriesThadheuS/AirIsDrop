/**
 * AirIsDrop - Runtime API Base Configuration
 * ------------------------------------------
 * Frontend is served from Firebase Hosting (https://airisdrop.web.app).
 * Backend runs on Render (https://airisdrop-api.onrender.com).
 *
 * This file is loaded BEFORE any other script so all fetch/XHR calls
 * resolve through window.__AIRISDROP_API_BASE — zero Mixed Content errors
 * because both Firebase (HTTPS) and Render (HTTPS) are on TLS.
 *
 * Priority chain (highest → lowest):
 *   window.__AIRISDROP_API_BASE  ← this file
 *   localStorage.getItem('airisdrop_api_base')
 *   <meta name="airisdrop-api-base" content="...">
 *   window.location.origin  (same-origin / local dev fallback)
 *
 * To switch backends (e.g., back to EC2):
 *   Change the URL below, then run: firebase deploy --only hosting
 */

window.__AIRISDROP_API_BASE = 'https://airisdrop-api.onrender.com';
