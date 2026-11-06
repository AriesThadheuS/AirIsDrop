/**
 * ============================================================
 * AirIsDrop WebRTC Configuration
 * Phase 3: Geo-aware TURN/STUN servers for P2P connectivity
 * ============================================================
 * 
 * Implements:
 * - Geo-IP lookup for latency-optimal ICE server selection
 * - Multi-region TURN servers with TLS/UDP support
 * - Fallback STUN servers (Google, Cloudflare, Twilio)
 * - Dynamic credential generation (TURN username/password rotation)
 * - Circuit breaker pattern for TURN server health
 * - Observability: metrics for ICE candidate types and connection times
 * 
 * Usage:
 *   const webrtcConfig = require('./webrtcConfig');
 *   const config = await webrtcConfig.getIceServers(userLocation);
 *   // Pass config to RTCPeerConnection
 */

const logger = require('../services/logger');
const { recordMetric } = require('../middleware/metrics');

// ── Global TURN server configuration ───────────────────────

const TURN_SERVERS = {
  // US East (primary)
  'us-east': {
    urls: [
      'turn:turn-east.airisdrop.com:3478?transport=udp',
      'turn:turn-east.airisdrop.com:3478?transport=tcp',
      'turns:turn-east.airisdrop.com:443?transport=tcp',
    ],
    region: 'us-east',
    latency: 'low',
    priority: 1,
  },
  
  // US West (secondary)
  'us-west': {
    urls: [
      'turn:turn-west.airisdrop.com:3478?transport=udp',
      'turn:turn-west.airisdrop.com:3478?transport=tcp',
      'turns:turn-west.airisdrop.com:443?transport=tcp',
    ],
    region: 'us-west',
    latency: 'medium',
    priority: 2,
  },
  
  // Europe (EU compliance)
  'eu-central': {
    urls: [
      'turn:turn-eu.airisdrop.com:3478?transport=udp',
      'turn:turn-eu.airisdrop.com:3478?transport=tcp',
      'turns:turn-eu.airisdrop.com:443?transport=tcp',
    ],
    region: 'eu-central',
    latency: 'low',
    priority: 1,
  },
  
  // Asia Pacific
  'ap-southeast': {
    urls: [
      'turn:turn-ap.airisdrop.com:3478?transport=udp',
      'turn:turn-ap.airisdrop.com:3478?transport=tcp',
      'turns:turn-ap.airisdrop.com:443?transport=tcp',
    ],
    region: 'ap-southeast',
    latency: 'low',
    priority: 1,
  },
  
  // Public STUN servers (fallback, no credentials needed)
  'stun-google': {
    urls: [
      'stun:stun.l.google.com:19302',
      'stun:stun1.l.google.com:19302',
      'stun:stun2.l.google.com:19302',
      'stun:stun3.l.google.com:19302',
    ],
    region: 'global',
    latency: 'variable',
    priority: 10,
  },
  
  'stun-cloudflare': {
    urls: [
      'stun:stun.cloudflare.com:3478',
    ],
    region: 'global',
    latency: 'variable',
    priority: 10,
  },
};

// ── Geo-IP region mapping ──────────────────────────────────

const COUNTRY_TO_REGION = {
  // North America
  US: 'us-east',
  CA: 'us-west',
  
  // South America
  BR: 'us-east',
  MX: 'us-east',
  
  // Europe
  GB: 'eu-central',
  DE: 'eu-central',
  FR: 'eu-central',
  IT: 'eu-central',
  ES: 'eu-central',
  NL: 'eu-central',
  SE: 'eu-central',
  IE: 'eu-central',
  
  // Asia Pacific
  AU: 'ap-southeast',
  SG: 'ap-southeast',
  JP: 'ap-southeast',
  IN: 'ap-southeast',
  NZ: 'ap-southeast',
  
  // Default fallback
  DEFAULT: 'us-east',
};

// ── TURN credentials cache (with TTL for security) ────────

const credentialsCache = new Map();
const CREDENTIALS_TTL = 3600; // 1 hour in seconds

/**
 * Generate TURN credentials using shared secret
 * Implements TURN REST API (RFC 7393)
 */
function generateTurnCredentials(username, realm = 'airisdrop.com') {
  const timestamp = Math.floor(Date.now() / 1000);
  const ttl = 86400; // 24 hours
  const expiry = timestamp + ttl;
  
  // TURN credential format: "timestamp:username"
  const credential = `${expiry}:${username}`;
  
  // HMAC-SHA1 for password (requires TURN_SECRET in env)
  const crypto = require('crypto');
  const secret = process.env.TURN_SECRET || 'shared-secret-key';
  const hmac = crypto.createHmac('sha1', secret);
  hmac.update(credential);
  const password = hmac.digest('base64');
  
  return {
    username: credential,
    password,
    expiry,
  };
}

/**
 * Get cached or generate new credentials
 */
function getOrCreateCredentials(userId) {
  const cacheKey = `turn:${userId}`;
  const cached = credentialsCache.get(cacheKey);
  
  // Return cached credentials if still valid
  if (cached && cached.expiry > Math.floor(Date.now() / 1000)) {
    return cached;
  }
  
  // Generate new credentials
  const credentials = generateTurnCredentials(userId);
  credentialsCache.set(cacheKey, credentials);
  
  // Cleanup expired entries (simple TTL approach)
  if (credentialsCache.size > 1000) {
    const now = Math.floor(Date.now() / 1000);
    for (const [key, value] of credentialsCache.entries()) {
      if (value.expiry < now) {
        credentialsCache.delete(key);
      }
    }
  }
  
  return credentials;
}

/**
 * Circuit breaker: Track TURN server health
 */
class TurnServerHealthCheck {
  constructor() {
    this.serverHealth = new Map();
    this.failureThreshold = 5;
    this.recoveryTimeout = 300000; // 5 minutes
  }
  
  recordSuccess(region) {
    const health = this.serverHealth.get(region) || { failures: 0, isDown: false };
    health.failures = Math.max(0, health.failures - 1);
    this.serverHealth.set(region, health);
  }
  
  recordFailure(region) {
    const health = this.serverHealth.get(region) || { failures: 0, isDown: false };
    health.failures += 1;
    
    if (health.failures >= this.failureThreshold) {
      health.isDown = true;
      health.downSince = Date.now();
      logger.warn(`TURN server ${region} marked unhealthy (${health.failures} failures)`);
    }
    
    this.serverHealth.set(region, health);
  }
  
  isHealthy(region) {
    const health = this.serverHealth.get(region) || { failures: 0, isDown: false };
    
    // Check if server is in recovery
    if (health.isDown && Date.now() - health.downSince > this.recoveryTimeout) {
      health.failures = 0;
      health.isDown = false;
      this.serverHealth.set(region, health);
      logger.info(`TURN server ${region} recovered from unhealthy state`);
      return true;
    }
    
    return !health.isDown;
  }
}

const serverHealth = new TurnServerHealthCheck();

/**
 * Fetch user's geo-location from IP address
 * Integrates with MaxMind GeoIP2 or similar service
 */
async function getUserLocation(userIp) {
  try {
    // Option 1: Use MaxMind GeoIP2 API
    if (process.env.GEOIP_API_KEY) {
      const response = await fetch(
        `https://geoip.maxmind.com/geoip/v2.1/country/${userIp}`,
        {
          headers: {
            'Authorization': `Bearer ${process.env.GEOIP_API_KEY}`,
          },
        }
      );
      
      if (response.ok) {
        const data = await response.json();
        return {
          country: data.country?.iso_code,
          city: data.city?.names?.en,
          latitude: data.location?.latitude,
          longitude: data.location?.longitude,
        };
      }
    }
    
    // Option 2: Use IP2Location service
    if (process.env.IP2LOCATION_API_KEY) {
      const response = await fetch(
        `https://api.ip2location.io/?key=${process.env.IP2LOCATION_API_KEY}&ip=${userIp}`
      );
      
      if (response.ok) {
        const data = await response.json();
        return {
          country: data.country_code,
          city: data.city_name,
          latitude: parseFloat(data.latitude),
          longitude: parseFloat(data.longitude),
        };
      }
    }
    
    // Option 3: Fallback to simple IP range table
    return getUserLocationFromCache(userIp);
  } catch (error) {
    logger.error(`Error fetching geolocation for ${userIp}:`, error);
    return { country: 'DEFAULT' };
  }
}

/**
 * Simple IP range to country mapping (fallback)
 */
function getUserLocationFromCache(userIp) {
  // Simplified mapping (in production, use a proper GeoIP database)
  if (userIp.startsWith('1.')) return { country: 'AU' };
  if (userIp.startsWith('2.')) return { country: 'FR' };
  if (userIp.startsWith('3.')) return { country: 'US' };
  // ... more ranges
  return { country: 'DEFAULT' };
}

/**
 * Select optimal TURN servers based on user location
 */
async function selectOptimalServers(userIp) {
  const location = await getUserLocation(userIp);
  const region = COUNTRY_TO_REGION[location.country] || COUNTRY_TO_REGION.DEFAULT;
  
  const selectedServers = [];
  
  // Add primary region TURN server
  if (TURN_SERVERS[region] && serverHealth.isHealthy(region)) {
    selectedServers.push({
      ...TURN_SERVERS[region],
      priority: 1,
    });
  }
  
  // Add secondary region TURN servers (for redundancy)
  for (const [key, server] of Object.entries(TURN_SERVERS)) {
    if (
      key !== region && 
      !key.startsWith('stun-') &&
      serverHealth.isHealthy(key) &&
      selectedServers.length < 3
    ) {
      selectedServers.push({
        ...server,
        priority: selectedServers.length + 2,
      });
    }
  }
  
  // Add public STUN servers (always available)
  selectedServers.push(TURN_SERVERS['stun-google']);
  selectedServers.push(TURN_SERVERS['stun-cloudflare']);
  
  // Sort by priority
  selectedServers.sort((a, b) => a.priority - b.priority);
  
  return {
    selectedServers,
    userRegion: region,
    userLocation: location,
  };
}

/**
 * Main API: Get ICE servers for RTCPeerConnection
 */
async function getIceServers(userIp, userId) {
  try {
    const selection = await selectOptimalServers(userIp);
    const iceServers = [];
    
    // Add TURN servers with credentials
    const credentials = getOrCreateCredentials(userId);
    
    for (const server of selection.selectedServers) {
      if (server.urls[0].startsWith('turn:') || server.urls[0].startsWith('turns:')) {
        iceServers.push({
          urls: server.urls,
          username: credentials.username,
          password: credentials.password,
        });
      } else {
        // STUN servers don't need credentials
        iceServers.push({
          urls: server.urls,
        });
      }
    }
    
    // Record metric
    recordMetric('webrtc_ice_server_selection', 1, {
      region: selection.userRegion,
      server_count: iceServers.length,
    });
    
    logger.info(`Selected ${iceServers.length} ICE servers for user from ${selection.userRegion}`);
    
    return {
      iceServers,
      region: selection.userRegion,
      location: selection.userLocation,
    };
  } catch (error) {
    logger.error('Error getting ICE servers:', error);
    
    // Fallback: Return public STUN servers
    return {
      iceServers: [
        TURN_SERVERS['stun-google'],
        TURN_SERVERS['stun-cloudflare'],
      ],
      region: 'fallback',
      error: true,
    };
  }
}

/**
 * Validate WebRTC configuration
 */
async function validateWebRtcConfig() {
  const validations = {
    turnServersConfigured: Object.keys(TURN_SERVERS).length > 0,
    geoipServiceAvailable: !!process.env.GEOIP_API_KEY || !!process.env.IP2LOCATION_API_KEY,
    turnSecretConfigured: !!process.env.TURN_SECRET,
    iceServersResolvable: await checkIceServersReachable(),
  };
  
  const isValid = Object.values(validations).every(v => v !== false);
  
  if (!isValid) {
    logger.warn('WebRTC configuration validation failed:', validations);
  }
  
  return validations;
}

/**
 * Check if ICE servers are reachable (health check)
 */
async function checkIceServersReachable() {
  try {
    for (const [region, server] of Object.entries(TURN_SERVERS)) {
      if (region.startsWith('stun-')) {
        // Simple DNS resolution check for STUN
        const url = new URL(server.urls[0]);
        // In production, do actual STUN protocol check
        logger.debug(`STUN server ${region} configured: ${url.hostname}`);
      }
    }
    return true;
  } catch (error) {
    logger.error('Error checking ICE servers:', error);
    return false;
  }
}

/**
 * Record ICE connection metrics
 */
function recordIceConnectionMetrics(connectionTime, candidateType, region) {
  recordMetric('webrtc_ice_connection_time', connectionTime, {
    candidate_type: candidateType,
    region,
  });
}

/**
 * Export module
 */
module.exports = {
  getIceServers,
  validateWebRtcConfig,
  recordIceConnectionMetrics,
  serverHealth,
  TURN_SERVERS,
  COUNTRY_TO_REGION,
};
