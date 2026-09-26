/**
 * AirIsDrop UAT (User Acceptance Testing) Build 100 Configuration
 */

module.exports = {
    environment: process.env.NODE_ENV || 'uat',
    version: '1.2.0+3',
    uat_release_tag: 'AIRISDROP-UAT-v1.2.0-BUILD100-FINAL',
    status: 'UAT_RELEASED_ACTIVE',
    android_abi_targets: ['arm64-v8a', 'armeabi-v7a', 'x86_64'],
    universal_apk_enabled: true,
    web_build_target: 'PWA_SPA_VITE_REACT',
    web_bundle_path: 'client/dist',
    features: {
        ultrasonic_chirp_18_20khz: true,
        pinhole_depth_distance_check: true,
        camera_background_sensor_webgl: true,
        out_of_frame_handover: true,
        otp_verification_challenge: true,
        time_extension_lag_handling: true,
        dexie_local_sql_download: true,
        mysql_audit_trail_sync: true,
        firebase_rtdb_zero_knowledge_cleanup: true,
        playwright_multi_context_e2e_testing: true,
        strix_security_vulnerability_audited: true,
    },
    database_status: 'CONNECTED',
    server_port: process.env.PORT || 5000,
    deployed_at: new Date().toISOString(),
};
