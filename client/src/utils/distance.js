/**
 * Spatial Proximity & Distance Utilities
 */

export function calculateHaversine(lat1, lon1, lat2, lon2) {
    const R = 6371000; // Earth radius in metres
    const toR = (d) => (d * Math.PI) / 180;
    const dLat = toR(lat2 - lat1);
    const dLon = toR(lon2 - lon1);
    const a =
        Math.sin(dLat / 2) ** 2 +
        Math.cos(toR(lat1)) * Math.cos(toR(lat2)) * Math.sin(dLon / 2) ** 2;
    return 2 * R * Math.asin(Math.sqrt(a));
}

export function validateDistance(distanceMeters, senderName = 'aries') {
    const dist = parseFloat(distanceMeters);
    const MAX_RADIUS = 10.0;

    if (isNaN(dist) || dist < 0) {
        return {
            isValid: false,
            message: 'Invalid GPS/RTT telemetry',
            alertText: 'Please bring the device within 10 meters range',
        };
    }

    if (dist <= MAX_RADIUS) {
        return {
            isValid: true,
            message: `Device within valid radius (${dist.toFixed(1)}m <= 10m)`,
            alertText: `${senderName} send a data`,
        };
    } else {
        return {
            isValid: false,
            message: `Distance (${dist.toFixed(1)}m) exceeds 10m threshold`,
            alertText: 'Please bring the device within 10 meters range (Device ni 10 meter olage tanni)',
        };
    }
}
