from selenium import webdriver
from selenium.webdriver.chrome.options import Options

def test_routing():
    opts = Options()
    opts.add_argument("--headless=new")
    driver = webdriver.Chrome(options=opts)
    try:
        driver.get("http://localhost:8080/")
        print("Selenium routing audit: loaded /")
    finally:
        driver.quit()

if __name__ == "__main__":
    test_routing()
