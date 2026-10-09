# ─────────────────────────────────────────────────────────────────────────────
# AirIsDrop — Sprint 4 pubspec.yaml additions for Flutter Native Mobile
# ─────────────────────────────────────────────────────────────────────────────
# INSTRUCTIONS: Merge these additions into pubspec.yaml
# ─────────────────────────────────────────────────────────────────────────────
#
# Add the following to pubspec.yaml dependencies section:
#
# # ── Sprint 4: Offline Transport (BLE + Wi-Fi Direct) ─────────────────────
# flutter_reactive_ble: ^5.3.2      # BLE discovery & GATT communication
# nearby_connections: ^4.1.0         # Wi-Fi Direct / Nearby Connections (Android)
# permission_handler: ^11.1.0       # Unified permission requests
#
# # ── Sprint 4: Sentry Flutter SDK ─────────────────────────────────────────
# sentry_flutter: ^7.16.0            # Flutter Sentry SDK for crash reporting
#
# ── Android permissions (android/app/src/main/AndroidManifest.xml) ───────────
# Add inside <manifest> before <application>:
#
# <!-- BLE Permissions -->
# <uses-permission android:name="android.permission.BLUETOOTH" android:maxSdkVersion="30" />
# <uses-permission android:name="android.permission.BLUETOOTH_ADMIN" android:maxSdkVersion="30" />
# <uses-permission android:name="android.permission.BLUETOOTH_SCAN" android:usesPermissionFlags="neverForLocation" tools:targetApi="s" />
# <uses-permission android:name="android.permission.BLUETOOTH_CONNECT" />
# <uses-permission android:name="android.permission.BLUETOOTH_ADVERTISE" />
#
# <!-- Wi-Fi Direct Permissions -->
# <uses-permission android:name="android.permission.ACCESS_WIFI_STATE" />
# <uses-permission android:name="android.permission.CHANGE_WIFI_STATE" />
# <uses-permission android:name="android.permission.ACCESS_FINE_LOCATION" />
# <uses-permission android:name="android.permission.NEARBY_WIFI_DEVICES" tools:targetApi="tiramisu" />
#
# <!-- Nearby Connections -->
# <uses-permission android:name="android.permission.CHANGE_NETWORK_STATE" />
# <uses-permission android:name="android.permission.ACCESS_NETWORK_STATE" />
#
# ── iOS permissions (ios/Runner/Info.plist) ───────────────────────────────────
# Add inside <dict>:
#
# <key>NSBluetoothAlwaysUsageDescription</key>
# <string>AirIsDrop uses Bluetooth to discover nearby devices for offline file transfers.</string>
# <key>NSBluetoothPeripheralUsageDescription</key>
# <string>AirIsDrop needs Bluetooth to connect to nearby AirIsDrop devices when offline.</string>
# <key>NSLocalNetworkUsageDescription</key>
# <string>AirIsDrop uses your local network to find nearby devices for Wi-Fi Direct transfers.</string>
# <key>NSBonjourServices</key>
# <array>
#   <string>_airisdrop._tcp</string>
#   <string>_airisdrop._udp</string>
# </array>

# ── Android native Wi-Fi Direct receiver (android/app/src/main/AndroidManifest.xml) ─
# Add inside <application>:
#
# <receiver
#     android:name="io.flutter.plugins.nearby_connections.WifiDirectReceiver"
#     android:exported="true">
#     <intent-filter>
#         <action android:name="android.net.wifi.p2p.STATE_CHANGED" />
#         <action android:name="android.net.wifi.p2p.PEERS_CHANGED" />
#         <action android:name="android.net.wifi.p2p.CONNECTION_STATE_CHANGE" />
#         <action android:name="android.net.wifi.p2p.THIS_DEVICE_CHANGED" />
#     </intent-filter>
# </receiver>

# ── Android build.gradle (android/app/build.gradle) ─────────────────────────
# Ensure minSdkVersion is 21 (BLE requires Android 5.0+):
# android { defaultConfig { minSdkVersion 21 } }

# ── iOS Podfile (ios/Podfile) ────────────────────────────────────────────────
# Ensure platform is iOS 13.0+ (Nearby Connections requires iOS 13):
# platform :ios, '13.0'
