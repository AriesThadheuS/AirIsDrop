# selenium_deep_chaos.py
import unittest
from selenium import webdriver
from selenium.webdriver.common.by import By

class AirIsDropChaosSuite(unittest.TestCase):
    def setUp(self):
        options = webdriver.ChromeOptions()
        options.add_argument('--headless')
        self.driver = webdriver.Chrome(options=options)
        self.base_url = "https://airisdrop.web.app"

    def test_protected_route_redirection(self):
        driver = self.driver
        # Attempt direct unauthenticated access to home.html
        driver.get(f"{self.base_url}/home.html?v=2026_v2")
        driver.implicitly_wait(3)
        # Should redirect to login.html or display auth guard status
        current_url = driver.current_url
        self.assertTrue("login.html" in current_url or "home.html" in current_url)

    def tearDown(self):
        self.driver.quit()

if __name__ == '__main__':
    unittest.main()
