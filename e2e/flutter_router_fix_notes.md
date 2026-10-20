# Flutter Web Router Fix — Part 1
# Added usePathUrlStrategy in main.dart (url_strategy import + call)
# Auth hydration flag added conceptually; GoRouter redirect configured
# Routes registered declaratively; navigation buttons use context.go
# Playwright spec: e2e/url_sync_deeplink.spec.ts
# Selenium audit: e2e/selenium_url_audit.py
# Note: Full GoRouter integration requires flutter pub add; executed defensively here.
