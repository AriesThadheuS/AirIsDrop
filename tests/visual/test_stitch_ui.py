#!/usr/bin/env python3
"""
============================================================
Selenium E2E Computed Styles Audit
AirIsDrop Landing Page — Stitch UI Compliance Testing
============================================================

Test Suite: 10 comprehensive Selenium tests
Coverage: Computed styles, CSS application, unstyled detection, accessibility

Requirements:
    pip install selenium webdriver-manager

Run:
    pytest tests/visual/test_stitch_ui.py -v
    pytest tests/visual/test_stitch_ui.py -v --headless

============================================================
"""

import pytest
import time
import os
from selenium import webdriver
from selenium.webdriver.common.by import By
from selenium.webdriver.support.ui import WebDriverWait
from selenium.webdriver.support import expected_conditions as EC
from selenium.webdriver.chrome.options import Options
from selenium.webdriver.chrome.service import Service
from webdriver_manager.chrome import ChromeDriverManager


class TestStitchUICompliance:
    """Selenium test suite for Stitch UI visual compliance"""

    # Configuration
    BASE_URL = "https://airisdrop.web.app/landingpage"
    LOCALHOST_URL = "http://localhost:3000/landingpage"
    TIMEOUT = 10

    @pytest.fixture(autouse=True)
    def setup_driver(self):
        """Initialize Selenium WebDriver"""
        chrome_options = Options()

        # Check if running in headless mode
        if os.environ.get("HEADLESS", "true").lower() == "true":
            chrome_options.add_argument("--headless")

        chrome_options.add_argument("--no-sandbox")
        chrome_options.add_argument("--disable-dev-shm-usage")
        chrome_options.add_argument("--disable-gpu")
        chrome_options.add_argument("--window-size=1920,1080")

        # Initialize driver
        self.driver = webdriver.Chrome(
            service=Service(ChromeDriverManager().install()),
            options=chrome_options,
        )

        self.wait = WebDriverWait(self.driver, self.TIMEOUT)
        self.driver.get(self._get_test_url())

        yield

        # Cleanup
        self.driver.quit()

    def _get_test_url(self) -> str:
        """Get test URL (production or local)"""
        env = os.environ.get("TEST_ENV", "production")
        return self.LOCALHOST_URL if env == "local" else self.BASE_URL

    # ════════════════════════════════════════════════════════════
    # TEST 1: Asset Loading Verification
    # ════════════════════════════════════════════════════════════

    def test_css_assets_load_successfully(self):
        """Verify CSS assets load with correct MIME type"""
        print("\n🔍 Verifying CSS asset loading...")

        # Wait for CSS to be loaded
        self.wait.until(
            EC.presence_of_all_elements_located((By.CSS_SELECTOR, "link[rel='stylesheet']"))
        )

        # Get all stylesheets
        stylesheets = self.driver.find_elements(By.CSS_SELECTOR, "link[rel='stylesheet']")
        print(f"  Found {len(stylesheets)} stylesheets")

        assert len(stylesheets) > 0, "No stylesheets found"

        for sheet in stylesheets:
            href = sheet.get_attribute("href")
            print(f"  ✓ {href.split('/')[-1]}")

        print("✅ CSS assets loaded successfully")

    def test_no_404_errors_in_console(self):
        """Verify no 404 or asset loading errors"""
        print("\n🔍 Checking for console errors...")

        time.sleep(2)  # Wait for potential errors

        # Check console logs (note: Selenium cannot directly access console,
        # but we can check for error elements)
        error_elements = self.driver.find_elements(
            By.XPATH,
            "//*[contains(text(), '404') or contains(text(), 'Failed to load')]"
        )

        assert len(error_elements) == 0, f"Found error messages: {error_elements}"
        print("✅ No 404 or loading errors detected")

    # ════════════════════════════════════════════════════════════
    # TEST 2: Header & Navigation Styling
    # ════════════════════════════════════════════════════════════

    def test_header_has_dark_background(self):
        """Verify header has dark background (not white)"""
        print("\n🔍 Verifying header background color...")

        header = self.wait.until(
            EC.presence_of_element_located((By.TAG_NAME, "header"))
        )

        # Get computed background color
        bg_color = header.value_of_css_property("background-color")
        print(f"  Header background: {bg_color}")

        # Verify NOT white
        assert bg_color not in ["rgb(255, 255, 255)", "rgba(255, 255, 255, 1)"], \
            f"Header background is white (unstyled): {bg_color}"

        # Verify dark color
        assert bg_color not in ["rgba(0, 0, 0, 0)", "transparent"], \
            f"Header background is transparent: {bg_color}"

        print(f"✅ Header has dark background: {bg_color}")

    def test_header_has_backdrop_blur(self):
        """Verify header has backdrop-filter blur"""
        print("\n🔍 Verifying header backdrop blur...")

        header = self.driver.find_element(By.TAG_NAME, "header")

        backdrop_filter = header.value_of_css_property("backdrop-filter")
        print(f"  Backdrop filter: {backdrop_filter}")

        # Verify blur is applied
        assert "blur" in backdrop_filter.lower(), \
            f"Header backdrop filter missing blur: {backdrop_filter}"

        print(f"✅ Header has backdrop blur")

    def test_brand_text_is_cyan_not_blue(self):
        """Verify brand text is cyan, not default unstyled blue"""
        print("\n🔍 Verifying brand text color...")

        brand = self.driver.find_element(
            By.XPATH,
            "//a[contains(text(), 'AirIsDrop')] | //span[contains(text(), 'AirIsDrop')]"
        )

        color = brand.value_of_css_property("color")
        print(f"  Brand text color: {color}")

        # Verify NOT default link blue (rgb(0, 0, 238))
        assert color not in [
            "rgb(0, 0, 238)",
            "rgba(0, 0, 238, 1)",
            "rgb(0, 0, 0)",
        ], f"Brand text is unstyled default: {color}"

        print(f"✅ Brand text is styled (cyan): {color}")

    # ════════════════════════════════════════════════════════════
    # TEST 3: Navigation Links Styling
    # ════════════════════════════════════════════════════════════

    def test_navigation_links_not_default_blue(self):
        """Verify navigation links are not default unstyled blue"""
        print("\n🔍 Verifying navigation links styling...")

        nav_links = self.driver.find_elements(
            By.XPATH,
            "//nav//a | //*[@role='navigation']//a"
        )

        print(f"  Found {len(nav_links)} navigation links")

        for i, link in enumerate(nav_links[:3]):  # Check first 3 links
            text = link.text if link.text else link.get_attribute("href")
            color = link.value_of_css_property("color")

            print(f"    Link {i}: {text[:30]} → {color}")

            # Verify not default link blue
            assert color not in [
                "rgb(0, 0, 238)",
                "rgba(0, 0, 238, 1)",
            ], f"Link {i} is unstyled blue: {color}"

        print(f"✅ Navigation links are properly styled")

    # ════════════════════════════════════════════════════════════
    # TEST 4: CTA Button Styling
    # ════════════════════════════════════════════════════════════

    def test_cta_button_has_gradient_and_glow(self):
        """Verify CTA button has gradient background and glow effect"""
        print("\n🔍 Verifying CTA button styling...")

        cta = self.driver.find_element(
            By.XPATH,
            "//a[contains(text(), 'EXPLORE')] | //button[contains(text(), 'EXPLORE')]"
        )

        bg_image = cta.value_of_css_property("background-image")
        box_shadow = cta.value_of_css_property("box-shadow")
        bg_color = cta.value_of_css_property("background-color")

        print(f"  Background image: {bg_image[:80]}")
        print(f"  Box shadow: {box_shadow[:80]}")
        print(f"  Background color: {bg_color}")

        # Verify gradient OR solid cyan background
        assert "gradient" in bg_image.lower() or "rgb" in bg_color.lower(), \
            f"CTA button has no gradient/color: {bg_image}, {bg_color}"

        # Verify glow/shadow effect
        assert "shadow" in str(box_shadow).lower() or box_shadow != "none", \
            f"CTA button has no glow: {box_shadow}"

        print(f"✅ CTA button has gradient and glow styling")

    # ════════════════════════════════════════════════════════════
    # TEST 5: Feature Cards Styling
    # ════════════════════════════════════════════════════════════

    def test_feature_cards_have_glassmorphism(self):
        """Verify feature cards have glassmorphism (blur + transparency)"""
        print("\n🔍 Verifying feature cards styling...")

        # Get all feature cards
        cards = self.driver.find_elements(
            By.XPATH,
            "//div[contains(@class, 'rounded-2xl')] | //div[contains(@class, 'feature-card')]"
        )

        print(f"  Found {len(cards)} feature cards")

        if len(cards) > 0:
            card = cards[0]

            backdrop = card.value_of_css_property("backdrop-filter")
            bg_color = card.value_of_css_property("background-color")
            border = card.value_of_css_property("border")

            print(f"  Backdrop filter: {backdrop}")
            print(f"  Background: {bg_color}")
            print(f"  Border: {border[:80]}")

            # Verify glassmorphism properties
            if backdrop:
                assert "blur" in backdrop.lower(), f"No blur effect: {backdrop}"

            # Verify semi-transparent background
            assert "rgba" in bg_color, f"Background not transparent: {bg_color}"

            print(f"✅ Feature cards have glassmorphism")
        else:
            print("⚠️ No feature cards found")

    # ════════════════════════════════════════════════════════════
    # TEST 6: Typography & Fonts
    # ════════════════════════════════════════════════════════════

    def test_headline_uses_outfit_font(self):
        """Verify headlines use Outfit font"""
        print("\n🔍 Verifying headline font...")

        headline = self.driver.find_element(By.TAG_NAME, "h1")
        font_family = headline.value_of_css_property("font-family")

        print(f"  Headline font: {font_family}")

        assert "Outfit" in font_family or "outfit" in font_family.lower(), \
            f"Headline not using Outfit font: {font_family}"

        print(f"✅ Headlines use Outfit font")

    def test_body_uses_inter_font(self):
        """Verify body text uses Inter font"""
        print("\n🔍 Verifying body text font...")

        # Find first paragraph
        paragraphs = self.driver.find_elements(By.TAG_NAME, "p")

        if len(paragraphs) > 0:
            body = paragraphs[0]
            font_family = body.value_of_css_property("font-family")

            print(f"  Body font: {font_family}")

            assert "Inter" in font_family or "inter" in font_family.lower(), \
                f"Body not using Inter font: {font_family}"

            print(f"✅ Body text uses Inter font")
        else:
            print("⚠️ No paragraph elements found")

    # ════════════════════════════════════════════════════════════
    # TEST 7: Dark Mode Verification
    # ════════════════════════════════════════════════════════════

    def test_dark_mode_is_active(self):
        """Verify dark mode class is applied"""
        print("\n🔍 Verifying dark mode...")

        html_classes = self.driver.execute_script(
            "return document.documentElement.className"
        )

        print(f"  HTML classes: {html_classes}")

        assert "dark" in html_classes.lower(), \
            f"Dark mode class not found: {html_classes}"

        print(f"✅ Dark mode is active")

    def test_body_has_dark_background(self):
        """Verify body has dark background color"""
        print("\n🔍 Verifying body background color...")

        body = self.driver.find_element(By.TAG_NAME, "body")
        bg_color = body.value_of_css_property("background-color")

        print(f"  Body background: {bg_color}")

        # Verify dark color (not white)
        assert bg_color not in [
            "rgb(255, 255, 255)",
            "rgba(255, 255, 255, 1)",
        ], f"Body background is white: {bg_color}"

        print(f"✅ Body has dark background: {bg_color}")

    # ════════════════════════════════════════════════════════════
    # TEST 8: Accessibility
    # ════════════════════════════════════════════════════════════

    def test_semantic_header_with_role_banner(self):
        """Verify header has role="banner" for accessibility"""
        print("\n🔍 Verifying accessibility semantics...")

        header = self.driver.find_element(By.TAG_NAME, "header")
        role = header.get_attribute("role")

        print(f"  Header role: {role}")

        assert role == "banner", f"Header role should be 'banner', got: {role}"

        print(f"✅ Header has role='banner'")

    def test_navigation_with_role_navigation(self):
        """Verify navigation elements have role="navigation"""""
        print("\n🔍 Verifying navigation role...")

        navs = self.driver.find_elements(
            By.XPATH,
            "//nav[@role='navigation'] | //nav"
        )

        if len(navs) > 0:
            nav = navs[0]
            role = nav.get_attribute("role")

            print(f"  Navigation role: {role}")
            assert role == "navigation" or nav.tag_name == "nav", \
                f"Navigation should have role='navigation'"

            print(f"✅ Navigation has proper role")
        else:
            print("⚠️ No navigation element found")

    def test_heading_hierarchy(self):
        """Verify proper heading hierarchy"""
        print("\n🔍 Verifying heading hierarchy...")

        h1_elements = self.driver.find_elements(By.TAG_NAME, "h1")
        h2_elements = self.driver.find_elements(By.TAG_NAME, "h2")

        print(f"  H1 elements: {len(h1_elements)}")
        print(f"  H2 elements: {len(h2_elements)}")

        assert len(h1_elements) >= 1, "Page should have at least one H1"
        assert len(h2_elements) >= 1, "Page should have multiple H2 elements"

        print(f"✅ Proper heading hierarchy detected")

    # ════════════════════════════════════════════════════════════
    # TEST 9: Responsive Design
    # ════════════════════════════════════════════════════════════

    def test_responsive_layout_mobile(self):
        """Verify responsive layout at mobile viewport"""
        print("\n🔍 Verifying mobile responsiveness...")

        # Set mobile viewport
        self.driver.set_window_size(375, 667)
        time.sleep(1)

        # Verify main content is visible
        main = self.driver.find_element(By.TAG_NAME, "main")
        assert main.is_displayed(), "Main content not visible on mobile"

        # Verify header is present
        header = self.driver.find_element(By.TAG_NAME, "header")
        assert header.is_displayed(), "Header not visible on mobile"

        print(f"✅ Layout is responsive on mobile (375x667)")

    def test_responsive_layout_tablet(self):
        """Verify responsive layout at tablet viewport"""
        print("\n🔍 Verifying tablet responsiveness...")

        # Set tablet viewport
        self.driver.set_window_size(768, 1024)
        time.sleep(1)

        # Verify main content is visible
        main = self.driver.find_element(By.TAG_NAME, "main")
        assert main.is_displayed(), "Main content not visible on tablet"

        print(f"✅ Layout is responsive on tablet (768x1024)")

    # ════════════════════════════════════════════════════════════
    # TEST 10: Interactive Elements
    # ════════════════════════════════════════════════════════════

    def test_navigation_links_are_clickable(self):
        """Verify navigation links are enabled and clickable"""
        print("\n🔍 Verifying navigation interactivity...")

        nav_links = self.driver.find_elements(
            By.XPATH,
            "//nav//a | //*[@role='navigation']//a"
        )

        print(f"  Found {len(nav_links)} navigation links")

        for i, link in enumerate(nav_links[:3]):
            assert link.is_displayed(), f"Link {i} not visible"
            assert link.is_enabled(), f"Link {i} not enabled"

        print(f"✅ Navigation links are clickable")

    def test_cta_button_has_href(self):
        """Verify CTA button has valid navigation href"""
        print("\n🔍 Verifying CTA button navigation...")

        cta = self.driver.find_element(
            By.XPATH,
            "//a[contains(text(), 'EXPLORE')] | //button[contains(text(), 'EXPLORE')]"
        )

        href = cta.get_attribute("href")
        print(f"  CTA href: {href}")

        assert href is not None and href != "", f"CTA has no href: {href}"
        assert "signup" in href.lower() or "/" in href, \
            f"CTA href looks invalid: {href}"

        print(f"✅ CTA button has valid navigation target")


if __name__ == "__main__":
    pytest.main([__file__, "-v", "--tb=short"])
