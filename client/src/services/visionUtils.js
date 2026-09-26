/**
 * AirIsDrop Vision & Distance Utilities
 * - Pinhole Camera Depth Estimation (0m - 10m)
 * - Moving Average Smoothing Filter
 * - Region-of-Interest (ROI) Luminance / Lux Light Calculator
 * - Hand Gesture Classification (Open Hand vs Closed Fist)
 */

// Pinhole Model Calibration Constants
const REAL_PALM_WIDTH_METERS = 0.085; // Average adult human palm width ~8.5cm
const FOCAL_LENGTH_PIXELS_DEFAULT = 650; // Standard 720p/1080p web camera focal length reference

/**
 * Exponential Moving Average Filter for Telemetry Smoothing
 */
export class TelemetrySmoother {
    constructor(alpha = 0.25) {
        this.alpha = alpha;
        this.smoothedValue = null;
    }

    filter(newValue) {
        if (this.smoothedValue === null) {
            this.smoothedValue = newValue;
        } else {
            this.smoothedValue = this.alpha * newValue + (1 - this.alpha) * this.smoothedValue;
        }
        return this.smoothedValue;
    }

    reset() {
        this.smoothedValue = null;
    }
}

/**
 * Pinhole Camera Distance Calculation (0m - 10m)
 * Distance = (Real Palm Width * Focal Length) / Measured Pixel Width
 */
export function calculatePinholeDistance(pixelWidth, frameWidth = 640) {
    if (!pixelWidth || pixelWidth <= 0) return 999;

    // Scale focal length according to resolution frame width
    const focalLength = (frameWidth / 640) * FOCAL_LENGTH_PIXELS_DEFAULT;
    const rawDistance = (REAL_PALM_WIDTH_METERS * focalLength) / pixelWidth;

    // Clamp bounded output between 0.2m and 15m
    return Math.min(15.0, Math.max(0.2, rawDistance));
}

/**
 * Calculate Average Pixel Luminance (YUV/RGB Light Level) in ROI
 * Formula: Y = 0.299R + 0.587G + 0.114B
 */
export function calculateRoiLuminance(ctx, x, y, width, height) {
    try {
        if (width <= 0 || height <= 0) return 128;
        const imageData = ctx.getImageData(Math.max(0, x), Math.max(0, y), Math.max(1, width), Math.max(1, height));
        const data = imageData.data;
        let sumLuminance = 0;
        const totalPixels = data.length / 4;

        for (let i = 0; i < data.length; i += 4) {
            const r = data[i];
            const g = data[i + 1];
            const b = data[i + 2];
            // ITU-R BT.601 perceived luminance formula
            const luma = 0.299 * r + 0.587 * g + 0.114 * b;
            sumLuminance += luma;
        }

        return totalPixels > 0 ? sumLuminance / totalPixels : 128;
    } catch (err) {
        // Canvas Security/CORS fallback
        return 128;
    }
}

/**
 * Classify Hand Gesture (Open Hand facing light vs Closed Fist)
 */
export function classifyHandGesture(landmarks, luminance) {
    if (!landmarks || landmarks.length === 0) {
        return { gesture: 'NONE', confidence: 0, isIlluminated: false };
    }

    // Check light intensity threshold (Y < 35 is low light / dark)
    const isIlluminated = luminance >= 35;

    // Simplified landmark geometry check (Wrist to Finger Tip distances)
    // Distance from wrist (0) to index tip (8) vs wrist to index MCP (5)
    const wrist = landmarks[0] || { x: 0.5, y: 0.8 };
    const indexTip = landmarks[8] || { x: 0.5, y: 0.3 };
    const indexMcp = landmarks[5] || { x: 0.5, y: 0.6 };

    const tipDist = Math.hypot(indexTip.x - wrist.x, indexTip.y - wrist.y);
    const mcpDist = Math.hypot(indexMcp.x - wrist.x, indexMcp.y - wrist.y);

    const isExtended = tipDist > mcpDist * 1.35;
    const gesture = isExtended ? 'OPEN' : 'CLOSED';

    return {
        gesture,
        confidence: 0.92,
        isIlluminated,
        lowLightAlert: !isIlluminated ? 'Insufficient light for hand tracking' : null,
    };
}
