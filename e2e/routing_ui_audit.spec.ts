test('Unauthenticated deep-link to /receiver redirects to /login', async ({ page }) => {
  await page.addInitScript(() => window.localStorage.clear());
  await page.goto('http://localhost:8080/receiver', { waitUntil: 'networkidle' });
  await page.waitForURL('**/login', { timeout: 10000 });
  expect(page.url()).toContain('/login');
});
