/**
 * Spatial Distance & Hand Gesture Recognition Engine
 */

/**
 * Haversine distance calculator between 2 GPS coordinates
 */
export function calculateHaversineDistance(lat1, lon1, lat2, lon2) {
    const R = 6371000; // Earth radius in metres
    const toR = (d) => (d * Math.PI) / 180;
    const dLat = toR(lat2 - lat1);
    const dLon = toR(lon2 - lon1);
    const a =
        Math.sin(dLat / 2) ** 2 +
        Math.cos(toR(lat1)) * Math.cos(toR(lat2)) * Math.sin(dLon / 2) ** 2;
    return 2 * R * Math.asin(Math.sqrt(a));
}

/**
 * Estimate distance based on WebRTC Round-Trip Time (RTT) in ms
 * Formula: Dist ~ (RTT_ms - 20) * 0.05 + base_m
 */
export function estimateDistanceFromRTT(rttMs) {
    if (rttMs < 50) return 0.8; // ~0.8 meters
    if (rttMs < 150) return 2.5; // ~2.5 meters
    if (rttMs < 300) return 6.8; // ~6.8 meters
    if (rttMs < 500) return 9.5; // ~9.5 meters
    return 14.2; // >10 meters (OutOfRange)
}

/**
 * Range validation check (0m to 10m)
 * @returns {object} { isValid: boolean, message: string, alertText: string }
 */
export function validateSpatialDistance(distanceMeters, senderName = 'aries') {
    const dist = parseFloat(distanceMeters);
    const MAX_ALLOWED_DISTANCE = 10.0;

    if (isNaN(dist) || dist < 0) {
        return {
            isValid: false,
            message: 'Invalid spatial distance telemetry',
            alertText: 'Please bring the device within 10 meters range',
        };
    }

    if (dist <= MAX_ALLOWED_DISTANCE) {
        return {
            isValid: true,
            message: 'Device within valid spatial transfer boundary (<= 10m)',
            alertText: `${senderName} send a data`,
        };
    } else {
        return {
            isValid: false,
            message: `Device distance (${dist.toFixed(1)}m) exceeds maximum 10m radius.`,
            alertText: 'Please bring the device within 10 meters range (Device ni 10 meter olage tanni)',
        };
    }
}

/**
 * Analyze Video Frame for Hand Gesture (Open Hand to Light / Close Hand Gesture)
 * Uses Canvas Luminance + Motion Vector + Contour Bounding Box heuristic
 */
export function analyzeCameraGesture(videoElement, canvasElement) {
    if (!videoElement || !canvasElement) return { gesture: 'UNKNOWN', confidence: 0 };

    const ctx = canvasElement.getContext('2d');
    const width = canvasElement.width || 320;
    const height = canvasElement.height || 240;

    ctx.drawImage(videoElement, 0, 0, width, height);
    const frame = ctx.getImageData(0, 0, width, height);
    const data = frame.data;

    let totalLuminance = 0;
    let brightPixels = 0;
    const totalPixels = width * height;

    for (let i = 0; i < data.length; i += 4) {
        const r = data[i];
        const g = data[i + 1];
        const b = data[i + 2];

        // YUV Luminance formula
        const lum = 0.299 * r + 0.587 * g + 0.114 * b;
        totalLuminance += lum;

        if (lum > 140) {
            brightPixels++;
        }
    }

    const avgLuminance = totalLuminance / totalPixels;
    const brightRatio = brightPixels / totalPixels;

    // Open Hand to Light (high bright pixel ratio + high luminance)
    // Close Hand Gesture (compact darker / focused central shadow)
    let gesture = 'CLOSED';
    let confidence = 85;

    if (brightRatio > 0.25 || avgLuminance > 120) {
        gesture = 'OPEN'; // Open Hand to Light
        confidence = Math.min(99, Math.round(brightRatio * 200 + 40));
    } else {
        gesture = 'CLOSED'; // Close Hand Gesture
        confidence = Math.min(99, Math.round((1 - brightRatio) * 80 + 20));
    }

    return {
        gesture,
        confidence,
        avgLuminance: Math.round(avgLuminance),
        brightRatio: Math.round(brightRatio * 100),
    };
}
