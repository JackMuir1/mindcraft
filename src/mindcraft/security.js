import { timingSafeEqual } from 'node:crypto';
import { isIP } from 'node:net';

export function normalizeBindHost(host) {
    if (host == null || host === '') return null;
    if (typeof host !== 'string') {
        throw new Error('MindServer bind host must be a string.');
    }
    const normalized = host.trim();
    if (!normalized) return null;
    if (/[\r\n\0]/.test(normalized)) {
        throw new Error('MindServer bind host contains invalid control characters.');
    }
    return normalized;
}

export function resolveMindServerBindHost(hostPublic = false, bindHost = process.env.MINDCRAFT_BIND_HOST) {
    const configured = normalizeBindHost(bindHost);
    if (configured) return configured;
    return hostPublic ? '0.0.0.0' : '127.0.0.1';
}

export function isLoopbackBindHost(host) {
    const normalized = normalizeBindHost(host);
    if (!normalized) return false;

    const lower = normalized.toLowerCase();
    if (lower === 'localhost' || lower === '::1') return true;
    if (isIP(lower) === 4) return lower.startsWith('127.');
    return false;
}

export function normalizeControlToken(token) {
    if (token == null || token === '') return null;
    if (typeof token !== 'string') {
        throw new Error('MindServer control token must be a string.');
    }
    const normalized = token.trim();
    if (!normalized) return null;
    if (/[\r\n\0]/.test(normalized)) {
        throw new Error('MindServer control token contains invalid control characters.');
    }
    return normalized;
}

export function resolveControlToken(
    hostPublic,
    token = process.env.MINDCRAFT_CONTROL_TOKEN,
    bindHost = process.env.MINDCRAFT_BIND_HOST
) {
    const normalized = normalizeControlToken(token);
    const effectiveHost = resolveMindServerBindHost(hostPublic, bindHost);
    if (!isLoopbackBindHost(effectiveHost) && !normalized) {
        throw new Error('Non-loopback MindServer binding requires MINDCRAFT_CONTROL_TOKEN.');
    }
    return normalized;
}

export function isAuthorizedControlRequest(providedToken, expectedToken) {
    const expected = normalizeControlToken(expectedToken);
    if (!expected || typeof providedToken !== 'string') return false;

    let provided;
    try {
        provided = normalizeControlToken(providedToken);
    } catch {
        return false;
    }
    if (!provided) return false;

    const expectedBuffer = Buffer.from(expected);
    const providedBuffer = Buffer.from(provided);
    if (expectedBuffer.length !== providedBuffer.length) return false;
    return timingSafeEqual(expectedBuffer, providedBuffer);
}

// Splits a Host-style value ("name:port", "[::1]:port") into a lowercase hostname.
function hostnameOf(hostHeader) {
    const value = String(hostHeader).trim().toLowerCase();
    if (value.startsWith('[')) return value.slice(0, value.indexOf(']') + 1);
    return value.split(':')[0];
}

function isLoopbackHostname(hostname) {
    if (hostname === 'localhost' || hostname === '[::1]') return true;
    return isIP(hostname) === 4 && hostname.startsWith('127.');
}

export function parseAllowedHosts(value = process.env.MINDCRAFT_ALLOWED_HOSTS) {
    return String(value ?? '').split(',').map(h => h.trim().toLowerCase()).filter(Boolean);
}

/**
 * Blocks cross-site and DNS-rebinding requests from browsers. A request is allowed when its Origin
 * (sent by browsers on WebSocket and cross-origin requests) names the same host as its Host header,
 * and, on a loopback bind, the Host header names a loopback address. Clients that send no Origin,
 * such as agent processes, pass the Origin check. MINDCRAFT_ALLOWED_HOSTS lists extra host names
 * (e.g. a reverse proxy's) that are accepted in either header.
 */
export function isAllowedMindServerRequest(headers = {}, bindHost = resolveMindServerBindHost(), allowedHosts = parseAllowedHosts()) {
    const host = headers.host;
    if (typeof host !== 'string' || !host.trim()) return false;
    const hostname = hostnameOf(host);
    const allowed = new Set(allowedHosts.map(hostnameOf));
    if (isLoopbackBindHost(bindHost) && !isLoopbackHostname(hostname) && !allowed.has(hostname)) return false;

    const origin = headers.origin;
    if (origin === undefined) return true;
    let originHost;
    try {
        originHost = new URL(origin).host.toLowerCase();
    } catch {
        return false;
    }
    if (!originHost) return false;
    return originHost === host.trim().toLowerCase() || allowed.has(hostnameOf(originHost));
}

// Clients run alongside MindServer; wildcard binds need a concrete local address.
export function mindServerClientUrl(port, hostPublic = false, bindHost = process.env.MINDCRAFT_BIND_HOST) {
    let host = resolveMindServerBindHost(hostPublic, bindHost);
    if (host === '0.0.0.0') host = '127.0.0.1';
    if (host === '::') host = '::1';
    if (isIP(host) === 6) host = `[${host}]`;
    return `http://${host}:${port}`;
}
