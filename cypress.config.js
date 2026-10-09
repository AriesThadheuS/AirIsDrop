/**
 * ─────────────────────────────────────────────────────────────────────────────
 * AirIsDrop — Cypress Configuration  (Ecosystem 3)
 * Multi-Viewport Component Regression  |  12 viewports × 8 assertions = 96
 * ─────────────────────────────────────────────────────────────────────────────
 */
'use strict';

const { defineConfig } = require('cypress');

module.exports = defineConfig({
    e2e: {
        // ── App under test ────────────────────────────────────────────────────
        baseUrl: process.env.CYPRESS_BASE_URL || 'https://airisdrop.web.app',

        // ── Spec discovery ────────────────────────────────────────────────────
        specPattern: 'cypress/e2e/**/*.cy.{js,ts}',
        supportFile: 'cypress/support/e2e.js',

        // ── Timeouts ──────────────────────────────────────────────────────────
        pageLoadTimeout:    25_000,
        defaultCommandTimeout: 10_000,
        requestTimeout:     15_000,
        responseTimeout:    15_000,

        // ── Parallelism ───────────────────────────────────────────────────────
        // Enable record + parallel when running on Cypress Cloud:
        // npx cypress run --record --parallel --ci-build-id $GITHUB_RUN_ID
        numTestsKeptInMemory: 5,

        // ── Evidence collection ───────────────────────────────────────────────
        screenshotOnRunFailure: true,
        video:                  true,
        videosFolder:           'cypress/videos',
        screenshotsFolder:      'cypress/screenshots',

        // ── Reporters ─────────────────────────────────────────────────────────
        // Install mochawesome: npm install --save-dev mochawesome mochawesome-merge
        reporter: 'mochawesome',
        reporterOptions: {
            reportDir:       'cypress/results',
            overwrite:       false,
            html:            true,
            json:            true,
            reportFilename:  '[status]_[datetime]_viewport_regression',
        },

        // ── Experimental flags ────────────────────────────────────────────────
        experimentalModifyObstructiveThirdPartyCode: true,
        chromeWebSecurity: false,   // allow cross-origin fetch in VP5 (S3 mock)

        // ── Environment variables ─────────────────────────────────────────────
        env: {
            BASE_URL: process.env.CYPRESS_BASE_URL || 'https://airisdrop.web.app',
        },

        setupNodeEvents(on, config) {
            // Print viewport info in task log
            on('task', {
                log(message) { console.log(message); return null; },
            });
            return config;
        },
    },
});
