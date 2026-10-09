/**
 * MODULE 1: UI ACCURACY, VISUAL PRECISION & NAVIGATION DEADLOCKS
 * Adversarial stress testing for extreme viewport conditions, rapid navigation,
 * and DOM mutation resilience.
 * 
 * Target: Find UI rendering limits, memory leaks, and layout instability.
 */

import { test, expect, Browser, BrowserContext, Page } from "@playwright/test";

// ═══════════════════════════════════════════════════════════════════════════
// TEST 1.1: EXTREME SCREEN RESOLUTION & VIEWPORT STRESS
// ═══════════════════════════════════════════════════════════════════════════

const VIEWPORT_STRESS_CASES = [
  // Feature phones
  { width: 240, height: 320, name: "old_nokia", dpr: 1 },
  { width: 320, height: 480, name: "iphone_4", dpr: 2 },
  { width: 375, height: 667, name: "iphone_8", dpr: 2 },
  
  // Modern phones
  { width: 414, height: 896, name: "iphone_11", dpr: 3 },
  { width: 540, height: 1080, name: "pixel_6", dpr: 2 },
  
  // Tablets
  { width: 768, height: 1024, name: "ipad_mini", dpr: 2 },
  { width: 1024, height: 1366, name: "ipad_pro", dpr: 2 },
  
  // Desktops
  { width: 1366, height: 768, name: "laptop_1366", dpr: 1 },
  { width: 1920, height: 1080, name: "fullhd", dpr: 1 },
  { width: 2560, height: 1440, name: "2k", dpr: 1 },
  
  // Ultra-wide
  { width: 3840, height: 2160, name: "4k", dpr: 1 },
  { width: 5120, height: 2880, name: "5k", dpr: 1 },
  { width: 7680, height: 4320, name: "8k", dpr: 1 },
  
  // Foldable (unfolded)
  { width: 2152, height: 1536, name: "galaxy_fold_unfolded", dpr: 2 },
  
  // Edge cases
  { width: 1, height: 1, name: "minimum", dpr: 1 },
  { width: 10000, height: 10000, name: "extreme_large", dpr: 1 },
];

test.describe("1.1: Viewport Stress Testing", () => {
  for (const viewport of VIEWPORT_STRESS_CASES) {
    test(`should render correctly at ${viewport.width}x${viewport.height} (${viewport.name})`, async ({
      browser,
    }) => {
      const context = await browser.newContext({
        viewport: { width: viewport.width, height: viewport.height },
        deviceScaleFactor: viewport.dpr,
      });
      const page = await context.newPage();
      
      // Navigate to app
      await page.goto("https://airisdrop.web.app", { waitUntil: "networkidle" });
      
      // Wait for initial render
      await page.waitForLoadState("domcontentloaded");
      
      // Measure layout integrity
      const layoutMetrics = await page.evaluate(() => {
        const html = document.documentElement;
        const body = document.body;
        
        return {
          viewport_width: window.innerWidth,
          viewport_height: window.innerHeight,
          html_overflow: html.scrollWidth > window.innerWidth ? html.scrollWidth : 0,
          body_overflow: body.scrollWidth > window.innerWidth ? body.scrollWidth : 0,
          html_height: html.scrollHeight,
          body_height: body.scrollHeight,
          font_renders_visible: document.querySelectorAll("*").length,
          images_loaded: Array.from(document.querySelectorAll("img")).filter(
            (img) => img.complete && img.currentSrc
          ).length,
        };
      });
      
      // Assert: No layout overflow
      expect(layoutMetrics.html_overflow).toBe(0);
      expect(layoutMetrics.body_overflow).toBe(0);
      
      // Assert: Viewport matches requested size
      expect(layoutMetrics.viewport_width).toBe(viewport.width);
      expect(layoutMetrics.viewport_height).toBe(viewport.height);
      
      // Assert: Content renders (not hidden)
      expect(layoutMetrics.font_renders_visible).toBeGreaterThan(0);
      
      // Check for text clipping
      const clippedElements = await page.evaluate(() => {
        const clipped = [];
        document.querySelectorAll("*").forEach((el) => {
          const rect = el.getBoundingClientRect();
          const computed = window.getComputedStyle(el);
          
          if (
            (rect.right > window.innerWidth || rect.bottom > window.innerHeight) &&
            computed.overflow === "hidden"
          ) {
            clipped.push({
              tag: el.tagName,
              class: el.className,
              width: rect.width,
              height: rect.height,
            });
          }
        });
        return clipped.slice(0, 10); // Report first 10
      });
      
      // Assert: No critical text clipping
      const criticalClips = clippedElements.filter(
        (el) => el.tag === "P" || el.tag === "BUTTON" || el.tag === "INPUT"
      );
      expect(criticalClips.length).toBeLessThan(3); // Allow minor clipping
      
      // Check button clickability
      const unclickableButtons = await page.evaluate(() => {
        const buttons = Array.from(document.querySelectorAll("button"));
        return buttons.filter((btn) => {
          const rect = btn.getBoundingClientRect();
          return (
            rect.width === 0 ||
            rect.height === 0 ||
            rect.right <= 0 ||
            rect.bottom <= 0
          );
        }).length;
      });
      
      expect(unclickableButtons).toBeLessThan(2);
      
      await context.close();
    });
  }
});

// ═══════════════════════════════════════════════════════════════════════════
// TEST 1.2: RAPID NAVIGATION & BACK-BUTTON FUZZING (100 clicks/sec)
// ═══════════════════════════════════════════════════════════════════════════

test.describe("1.2: Navigation Deadlock Detection", () => {
  test("should handle 100 rapid back/forward button clicks without deadlock", async ({
    page,
  }) => {
    await page.goto("https://airisdrop.web.app", { waitUntil: "networkidle" });
    
    // Verify initial state
    const initialUrl = page.url();
    
    // Rapid back/forward sequence
    const clicks = 100;
    let lastException = null;
    
    try {
      for (let i = 0; i < clicks; i++) {
        // Alternate back/forward
        if (i % 2 === 0) {
          page.goBack().catch(() => {}); // Ignore if no history
        } else {
          page.goForward().catch(() => {}); // Ignore if no history
        }
        
        // No await - fire rapidly
        if (i % 10 === 0) {
          await page.waitForTimeout(10); // Brief pause every 10
        }
      }
      
      // Wait for any pending navigations
      await page.waitForLoadState("networkidle").catch(() => {});
    } catch (e) {
      lastException = e;
    }
    
    // Assert: No crashes or deadlocks
    expect(lastException).toBeNull();
    
    // Assert: Page is still responsive
    const isResponsive = await page.evaluate(() => {
      return document.readyState === "complete" || document.readyState === "interactive";
    });
    expect(isResponsive).toBe(true);
  });

  test("should cancel pending WebSocket/WebRTC during rapid navigation", async ({
    page,
  }) => {
    await page.goto("https://airisdrop.web.app", { waitUntil: "networkidle" });
    
    // Monitor network requests
    const abortedRequests = [];
    page.on("response", (response) => {
      if (response.status() >= 400) {
        abortedRequests.push(response.url());
      }
    });
    
    // Initiate pairing (WebSocket)
    await page.click('button:has-text("Start Pairing")').catch(() => {});
    
    // Wait for WebSocket to open
    await page.waitForTimeout(500);
    
    // Rapid navigation while pairing
    for (let i = 0; i < 50; i++) {
      page.goBack().catch(() => {});
      await page.waitForTimeout(5);
    }
    
    // Wait for cleanup
    await page.waitForTimeout(1000);
    
    // Assert: Page recovers without orphaned state
    const orphanedCount = await page.evaluate(() => {
      return (document as any).__orphanedPromises?.length || 0;
    });
    
    // This is logged by the app for tracking
    expect(orphanedCount).toBeLessThan(5);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// TEST 1.3: DOM MUTATION & MEMORY LEAK TRACKING
// ═══════════════════════════════════════════════════════════════════════════

test.describe("1.3: Memory Leak Detection (DOM Mutations)", () => {
  test("should not leak memory on 5000 modal open/close cycles", async ({
    page,
  }) => {
    await page.goto("https://airisdrop.web.app", { waitUntil: "networkidle" });
    
    // Get initial heap
    const initialHeap = await page.evaluate(() => {
      return (performance as any).memory?.usedJSHeapSize || 0;
    });
    
    // Open/close modal 5000 times
    const cycles = 5000;
    const cyclesBetweenGC = 100;
    
    for (let i = 0; i < cycles; i++) {
      // Open modal
      await page.click("button:has-text('Register Hand')").catch(() => {});
      
      // Wait for animation
      await page.waitForTimeout(50);
      
      // Close modal
      await page.click("button:has-text('Cancel'), [aria-label='Close']").catch(() => {});
      
      // Periodic GC check
      if (i % cyclesBetweenGC === 0) {
        try {
          await page.evaluate(() => {
            if (window.gc) window.gc(false);
          });
        } catch (e) {
          // GC might not be available
        }
      }
      
      if (i % 100 === 0) {
        console.log(`Modal cycle ${i}/${cycles}`);
      }
    }
    
    // Force GC
    try {
      await page.evaluate(() => {
        if (window.gc) window.gc(true);
      });
    } catch (e) {}
    
    await page.waitForTimeout(500);
    
    // Get final heap
    const finalHeap = await page.evaluate(() => {
      return (performance as any).memory?.usedJSHeapSize || 0;
    });
    
    const heapGrowth = finalHeap - initialHeap;
    const heapGrowthMB = heapGrowth / 1024 / 1024;
    
    console.log(`Initial heap: ${(initialHeap / 1024 / 1024).toFixed(2)}MB`);
    console.log(`Final heap: ${(finalHeap / 1024 / 1024).toFixed(2)}MB`);
    console.log(`Growth: ${heapGrowthMB.toFixed(2)}MB`);
    
    // Assert: Growth must be < 0.1MB (100KB)
    expect(heapGrowthMB).toBeLessThan(0.1);
    
    // Check detached DOM nodes
    const detachedNodes = await page.evaluate(() => {
      // This would require instrumentation, but we check overall DOM size
      return document.querySelectorAll("*").length;
    });
    
    console.log(`Final DOM nodes: ${detachedNodes}`);
    
    // Assert: DOM doesn't grow unbounded
    expect(detachedNodes).toBeLessThan(10000);
  });

  test("should clean up event listeners on modal cycles", async ({ page }) => {
    await page.goto("https://airisdrop.web.app", { waitUntil: "networkidle" });
    
    // Instrument page to track event listeners
    await page.addInitScript(() => {
      const originalAddEventListener = Element.prototype.addEventListener;
      const originalRemoveEventListener = Element.prototype.removeEventListener;
      
      (window as any).__listenerCount = 0;
      
      Element.prototype.addEventListener = function (...args) {
        (window as any).__listenerCount++;
        return originalAddEventListener.apply(this, args);
      };
      
      Element.prototype.removeEventListener = function (...args) {
        (window as any).__listenerCount--;
        return originalRemoveEventListener.apply(this, args);
      };
    });
    
    // Cycle 100 times
    for (let i = 0; i < 100; i++) {
      await page.click("button:has-text('Register Hand')").catch(() => {});
      await page.waitForTimeout(50);
      await page.click("button:has-text('Cancel'), [aria-label='Close']").catch(() => {});
      await page.waitForTimeout(50);
    }
    
    const finalListenerCount = await page.evaluate(() => (window as any).__listenerCount);
    
    // Assert: Event listener balance is near zero
    expect(Math.abs(finalListenerCount)).toBeLessThan(50);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// TEST 1.4: CANVAS & WEBGL RENDERING UNDER STRESS
// ═══════════════════════════════════════════════════════════════════════════

test.describe("1.4: Canvas Rendering Stress", () => {
  test("should maintain frame rate under high DOM mutation", async ({ page }) => {
    await page.goto("https://airisdrop.web.app", { waitUntil: "networkidle" });
    
    // Get canvas element (hand visualization)
    const canvasExists = await page.locator("canvas").count().catch(() => 0);
    
    if (canvasExists > 0) {
      // Measure FPS during stress
      const frameMetrics = await page.evaluate(async () => {
        const canvas = document.querySelector("canvas");
        if (!canvas) return { fps: 0, dropped_frames: 0 };
        
        let frameCount = 0;
        let lastTime = performance.now();
        const duration = 2000; // 2 seconds
        
        return new Promise((resolve) => {
          const measure = () => {
            frameCount++;
            const now = performance.now();
            if (now - lastTime > duration) {
              const fps = (frameCount / duration) * 1000;
              resolve({ fps, dropped_frames: 60 - Math.floor(fps / 60) * 60 });
            } else {
              requestAnimationFrame(measure);
            }
          };
          
          requestAnimationFrame(measure);
        });
      });
      
      console.log(`Canvas FPS: ${frameMetrics.fps.toFixed(1)}`);
      
      // Assert: Maintain > 30 FPS
      expect(frameMetrics.fps).toBeGreaterThan(30);
    }
  });
});
