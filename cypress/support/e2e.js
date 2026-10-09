/**
 * AirIsDrop — Cypress Global Support File
 * Runs before every spec file.
 */
'use strict';

// Suppress known benign Cypress uncaught exceptions from Flutter/MediaPipe
Cypress.on('uncaught:exception', (err) => {
    const msg = err.message || '';
    // Flutter CanvasKit + MediaPipe WASM errors are non-fatal — never fail the test
    if (/v8BreakIterator|ResizeObserver|canvaskit|wasm|mediapipe/i.test(msg)) {
        return false; // suppress
    }
    // Firebase Installations background network failures
    if (/firebaseinstallations|network/i.test(msg)) {
        return false;
    }
    // Allow all other errors to fail the test
    return true;
});
