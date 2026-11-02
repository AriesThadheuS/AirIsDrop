/**
 * ─────────────────────────────────────────────────────────────────────────────
 * AirIsDrop — HTTP API Client Wrapper
 * ─────────────────────────────────────────────────────────────────────────────
 *
 * Provides:
 *   • Automatic Bearer token injection (from sessionStorage)
 *   • Base URL configuration (API_BASE_URL env var or auto-detect)
 *   • JSON request/response handling
 *   • Request timeouts (5000ms default)
 *   • Error mapping (400/401/403/409/429/5xx → readable messages)
 *   • X-Trace-Id forwarding (if present in response headers)
 *   • Automatic logout on 401 (token expired)
 *
 * Usage:
 *   const res = await api.post('/api/auth/login', { email, password });
 *   if (res.ok) { ... res.data ... } else { ... res.error ... }
 *
 * ─────────────────────────────────────────────────────────────────────────────
 */

window.api = (function () {
    'use strict';

    // Configuration
    const DEFAULT_TIMEOUT = 5000;
    const DEFAULT_BASE_URL = `${window.location.protocol}//${window.location.host}`;
    const MCP_API_KEY = (typeof window._MCP_KEY !== 'undefined' ? window._MCP_KEY : null);

    let baseUrl = window.API_BASE_URL || DEFAULT_BASE_URL;
    let lastTraceId = '';

    /**
     * Make an HTTP request.
     * @param {string} method - HTTP method (GET, POST, PUT, DELETE, etc.)
     * @param {string} path - API path (e.g., '/api/auth/login')
     * @param {object} [body] - Request body (for POST/PUT). Auto-JSON-stringified.
     * @param {object} [options] - { timeout, headers, responseType }
     * @returns {Promise<{ok, status, data, error, errorType, traceId}>}
     */
    async function request(method, path, body = null, options = {}) {
        const timeout = options.timeout || DEFAULT_TIMEOUT;
        const headers = {
            'Content-Type': 'application/json',
            ...(MCP_API_KEY ? {'X-MCP-API-Key': MCP_API_KEY} : {}), // MCP key from runtime config
            ...options.headers,
        };

        // Inject Bearer token from sessionStorage
        const token = sessionStorage.getItem('airisdrop_jwt');
        if (token) {
            headers['Authorization'] = `Bearer ${token}`;
        }

        const url = baseUrl + path;

        try {
            // AbortController for timeout
            const controller = new AbortController();
            const timeoutId = setTimeout(() => controller.abort(), timeout);

            const fetchOptions = {
                method,
                headers,
                signal: controller.signal,
            };

            if (body) {
                fetchOptions.body = JSON.stringify(body);
            }

            const response = await fetch(url, fetchOptions);
            clearTimeout(timeoutId);

            // Capture trace ID from response headers
            lastTraceId = response.headers.get('X-Trace-Id') || response.headers.get('x-trace-id') || '';

            let data = null;
            const contentType = response.headers.get('content-type') || '';

            if (contentType.includes('application/json')) {
                try {
                    data = await response.json();
                } catch (e) {
                    data = {};
                }
            } else {
                data = await response.text();
            }

            // Success (2xx)
            if (response.ok) {
                return {
                    ok: true,
                    status: response.status,
                    data,
                    error: null,
                    errorType: null,
                    traceId: lastTraceId,
                };
            }

            // Error (non-2xx)
            const errorMessage = mapErrorMessage(response.status, data);
            const errorType = mapErrorType(response.status, data);

            // Auto-logout on 401 (token expired)
            if (response.status === 401) {
                sessionStorage.removeItem('airisdrop_jwt');
                sessionStorage.removeItem('airisdrop_user');
                if (window.dispatchEvent) {
                    window.dispatchEvent(new CustomEvent('airisdrop_auth_expired'));
                }
            }

            return {
                ok: false,
                status: response.status,
                data,
                error: errorMessage,
                errorType,
                traceId: lastTraceId,
            };

        } catch (err) {
            if (err.name === 'AbortError') {
                return {
                    ok: false,
                    status: 0,
                    data: null,
                    error: `Request timeout (${timeout}ms)`,
                    errorType: 'TIMEOUT',
                    traceId: lastTraceId,
                };
            }

            return {
                ok: false,
                status: 0,
                data: null,
                error: err.message || 'Network error',
                errorType: 'NETWORK_ERROR',
                traceId: lastTraceId,
            };
        }
    }

    /**
     * Map HTTP status code + response data to a readable error message.
     */
    function mapErrorMessage(status, data = {}) {
        if (typeof data === 'string') return data;

        const message = data?.message || data?.error || data?.error_message || '';

        switch (status) {
            case 400:
                return message || 'Invalid request. Please check your input.';
            case 401:
                return message || 'Unauthorized. Please log in again.';
            case 403:
                return message || 'Forbidden. You don\'t have permission.';
            case 404:
                return message || 'Not found.';
            case 409:
                return message || 'Conflict. The resource already exists.';
            case 429:
                return message || 'Too many requests. Please try again later.';
            case 500:
                return message || 'Server error. Please try again.';
            case 502:
            case 503:
            case 504:
                return message || 'Service unavailable. Please try again later.';
            default:
                return message || `Error (${status}). Please try again.`;
        }
    }

    /**
     * Map HTTP status code to an error type constant.
     */
    function mapErrorType(status, data = {}) {
        switch (status) {
            case 400:
                return data?.code || 'VALIDATION_ERROR';
            case 401:
                return 'UNAUTHORIZED';
            case 403:
                return 'FORBIDDEN';
            case 404:
                return 'NOT_FOUND';
            case 409:
                return data?.code || 'CONFLICT';
            case 429:
                return 'RATE_LIMITED';
            case 500:
            case 502:
            case 503:
            case 504:
                return 'SERVER_ERROR';
            default:
                return 'UNKNOWN_ERROR';
        }
    }

    // Public API
    return {
        setBaseUrl(url) {
            baseUrl = url;
        },

        getBaseUrl() {
            return baseUrl;
        },

        getLastTraceId() {
            return lastTraceId;
        },

        getMcpApiKey() {
            return MCP_API_KEY;
        },

        async get(path, options = {}) {
            return request('GET', path, null, options);
        },

        async post(path, body, options = {}) {
            return request('POST', path, body, options);
        },

        async put(path, body, options = {}) {
            return request('PUT', path, body, options);
        },

        async delete(path, options = {}) {
            return request('DELETE', path, null, options);
        },

        async patch(path, body, options = {}) {
            return request('PATCH', path, body, options);
        },
    };
})();

console.log('[AirIsDrop] ✅ API client initialized');
