from selenium import webdriver
from selenium.webdriver.chrome.options import Options
import time

options = Options()
options.add_argument('--window-size=390,844') # Mobile Safari/Chrome emulation
driver = webdriver.Chrome(options=options)

try:
    driver.get("https://airisdrop.web.app")
    time.sleep(3)
    driver.save_screenshot("selenium_live_ui_audit.png")
    print("Screenshot saved to selenium_live_ui_audit.png")
    print("Final URL:", driver.current_url)
    print("Page title:", driver.title)
finally:
    driver.quit()
