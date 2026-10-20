import time
from selenium import webdriver
from selenium.webdriver.chrome.options import Options

def test_flutter_web_navigation():
    opts = Options()
    opts.add_argument("--headless=new")
    driver = webdriver.Chrome(options=opts)
    try:
        driver.get("http://localhost:8080/")
        time.sleep(3)
        driver.execute_script("window.localStorage.setItem('auth_token','test');")
        driver.get("http://localhost:8080/receiver")
        time.sleep(3)
        print("Selenium audit: URL =", driver.current_url)
    finally:
        driver.quit()

if __name__ == "__main__":
    test_flutter_web_navigation()
