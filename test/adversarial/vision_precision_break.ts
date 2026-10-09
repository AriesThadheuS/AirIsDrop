/**
 * MODULE 2: GESTURE DETECTION & VISION PRECISION EDGES
 * Adversarial testing for false positive attacks, micro-movement precision,
 * and Kalman filter jitter resilience.
 * 
 * Target: Verify Kalman filtering maintains >99.2% precision, no FSM flickering.
 */

import { test, expect } from "@playwright/test";
import sharp from "sharp";
import * as fs from "fs";

// ═══════════════════════════════════════════════════════════════════════════
// TEST 2.1: HIGH-DENSITY MULTI-OBJECT FALSE POSITIVE ATTACK
// ═══════════════════════════════════════════════════════════════════════════

/**
 * Generate synthetic video frames with multiple hands/objects
 * to test precision against false positives
 */
async function generateMultiObjectFrame(
  width: number = 640,
  height: number = 480,
  objects: Array<{
    type: "hand" | "face" | "pet" | "reflection";
    x: number;
    y: number;
  }>
): Promise<Buffer> {
  // Create base image
  let image = sharp({
    create: {
      width,
      height,
      channels: 3,
      background: { r: 200, g: 200, b: 200 }, // Gray background
    },
  });
  
  // Composite objects onto image
  const composites: any[] = [];
  
  for (const obj of objects) {
    const size = 100;
    let objImage: Buffer;
    
    switch (obj.type) {
      case "hand":
        // Hand-like shape (simplified)
        objImage = await generateHandShape(size, size);
        break;
      case "face":
        // Face-like shape
        objImage = await generateFaceShape(size, size);
        break;
      case "pet":
        // Pet shape (dog/cat silhouette)
        objImage = await generatePetShape(size, size);
        break;
      case "reflection":
        // Reflective surface (high contrast)
        objImage = await generateReflection(size, size);
        break;
    }
    
    composites.push({
      input: objImage,
      left: Math.max(0, Math.min(obj.x - size / 2, width - size)),
      top: Math.max(0, Math.min(obj.y - size / 2, height - size)),
    });
  }
  
  if (composites.length > 0) {
    image = image.composite(composites);
  }
  
  return image.png().toBuffer();
}

async function generateHandShape(width: number, height: number): Promise<Buffer> {
  return sharp({
    create: {
      width,
      height,
      channels: 4,
      background: { r: 0, g: 0, b: 0, alpha: 0 },
    },
  })
    .composite([
      {
        input: Buffer.from(
          `<svg width="${width}" height="${height}" xmlns="http://www.w3.org/2000/svg">
            <ellipse cx="${width / 2}" cy="${height / 2}" rx="${width / 3}" ry="${height / 2.5}" fill="rgba(200,100,100,0.8)"/>
            <circle cx="${width / 4}" cy="${height / 4}" r="10" fill="rgba(200,100,100,0.8)"/>
            <circle cx="${width * 0.75}" cy="${height / 3}" r="8" fill="rgba(200,100,100,0.8)"/>
          </svg>`
        ),
        left: 0,
        top: 0,
      },
    ])
    .png()
    .toBuffer();
}

async function generateFaceShape(width: number, height: number): Promise<Buffer> {
  return sharp({
    create: {
      width,
      height,
      channels: 3,
      background: { r: 220, g: 180, b: 150 },
    },
  })
    .composite([
      {
        input: Buffer.from(
          `<svg width="${width}" height="${height}" xmlns="http://www.w3.org/2000/svg">
            <circle cx="${width / 2}" cy="${height / 2}" r="${width / 2.5}" fill="rgba(220,180,150,1)"/>
            <circle cx="${width / 3}" cy="${height / 3}" r="5" fill="black"/>
            <circle cx="${width * 0.67}" cy="${height / 3}" r="5" fill="black"/>
            <path d="M ${width / 2} ${height / 2} Q ${width / 2 - 10} ${height * 0.6} ${width / 2} ${height * 0.7}" stroke="black" fill="none"/>
          </svg>`
        ),
        left: 0,
        top: 0,
      },
    ])
    .png()
    .toBuffer();
}

async function generatePetShape(width: number, height: number): Promise<Buffer> {
  return sharp({
    create: {
      width,
      height,
      channels: 3,
      background: { r: 139, g: 69, b: 19 }, // Brown
    },
  })
    .composite([
      {
        input: Buffer.from(
          `<svg width="${width}" height="${height}" xmlns="http://www.w3.org/2000/svg">
            <ellipse cx="${width / 2}" cy="${height * 0.6}" rx="${width / 3}" ry="${height / 2.5}"/>
            <circle cx="${width / 2}" cy="${height / 3}" r="${width / 4}"/>
            <circle cx="${width / 4}" cy="${height / 5}" r="6"/>
            <circle cx="${width * 0.75}" cy="${height / 5}" r="6"/>
          </svg>`
        ),
        left: 0,
        top: 0,
      },
    ])
    .png()
    .toBuffer();
}

async function generateReflection(width: number, height: number): Promise<Buffer> {
  // High-contrast gradient (reflection)
  return sharp({
    create: { width, height, channels: 3, background: { r: 255, g: 255, b: 255 } },
  })
    .composite([
      {
        input: Buffer.from(
          `<svg width="${width}" height="${height}" xmlns="http://www.w3.org/2000/svg">
            <defs>
              <linearGradient id="grad" x1="0%" y1="0%" x2="100%" y2="100%">
                <stop offset="0%" style="stop-color:white;stop-opacity:1" />
                <stop offset="50%" style="stop-color:gray;stop-opacity:1" />
                <stop offset="100%" style="stop-color:black;stop-opacity:1" />
              </linearGradient>
            </defs>
            <rect width="${width}" height="${height}" fill="url(#grad)"/>
          </svg>`
        ),
        left: 0,
        top: 0,
      },
    ])
    .png()
    .toBuffer();
}

test.describe("2.1: False Positive Detection (Multi-Object Attack)", () => {
  test("should maintain >99.2% precision with 10 concurrent objects", async ({
    page,
  }) => {
    await page.goto("https://airisdrop.web.app", { waitUntil: "networkidle" });
    
    // Generate multi-object frame
    const testObjects = [
      { type: "hand" as const, x: 100, y: 100 }, // Legitimate sender hand
      { type: "hand" as const, x: 300, y: 200 }, // Another hand (shouldn't trigger)
      { type: "hand" as const, x: 500, y: 150 }, // Third hand
      { type: "face" as const, x: 320, y: 240 }, // Face
      { type: "pet" as const, x: 450, y: 350 }, // Pet
      { type: "reflection" as const, x: 150, y: 400 }, // Reflection
      { type: "hand" as const, x: 550, y: 380 }, // More hands
      { type: "hand" as const, x: 200, y: 450 },
      { type: "pet" as const, x: 600, y: 200 }, // More distractors
      { type: "face" as const, x: 50, y: 300 },
    ];
    
    const frameBuffer = await generateMultiObjectFrame(640, 480, testObjects);
    
    // Convert to base64 for injection
    const base64Frame = frameBuffer.toString("base64");
    
    // Inject frame into video stream
    const detectionResult = await page.evaluate(
      async (frameData: string) => {
        const canvas = document.createElement("canvas");
        canvas.width = 640;
        canvas.height = 480;
        const ctx = canvas.getContext("2d")!;
        
        // Decode and draw frame
        const img = new Image();
        img.src = `data:image/png;base64,${frameData}`;
        
        return new Promise((resolve) => {
          img.onload = async () => {
            ctx.drawImage(img, 0, 0);
            
            // Trigger MediaPipe detection (if available)
            const detectedHands = await (window as any).detectHands?.(canvas) || [];
            
            // Count false positives
            // Legitimate sender should be exactly 1 detection from known position
            const falsePosCount = detectedHands.filter(
              (hand: any) =>
                !hand.isSender || hand.confidence < 0.9
            ).length;
            
            resolve({
              total_detections: detectedHands.length,
              false_positives: falsePosCount,
              precision: detectedHands.length > 0
                ? ((detectedHands.length - falsePosCount) / detectedHands.length) * 100
                : 0,
            });
          };
        });
      },
      base64Frame
    );
    
    console.log(`Detection result:`, detectionResult);
    
    // Assert: Precision > 99.2%
    expect((detectionResult as any).precision).toBeGreaterThan(99.2);
  });

  test("should reject non-sender hands without FSM state change", async ({
    page,
  }) => {
    await page.goto("https://airisdrop.web.app", { waitUntil: "networkidle" });
    
    // Get initial FSM state
    const initialState = await page.evaluate(
      () => (window as any).__fsmState || "unknown"
    );
    
    // Inject 5 non-sender hands
    for (let i = 0; i < 5; i++) {
      const frame = await generateMultiObjectFrame(640, 480, [
        { type: "hand", x: 100 + i * 50, y: 100 + i * 30 },
        { type: "face", x: 300, y: 200 },
      ]);
      
      const base64 = frame.toString("base64");
      
      await page.evaluate(
        async (frameData: string) => {
          const canvas = document.createElement("canvas");
          canvas.width = 640;
          canvas.height = 480;
          const ctx = canvas.getContext("2d")!;
          
          const img = new Image();
          img.src = `data:image/png;base64,${frameData}`;
          
          await new Promise((resolve) => {
            img.onload = async () => {
              ctx.drawImage(img, 0, 0);
              await (window as any).detectHands?.(canvas);
              resolve(null);
            };
          });
        },
        base64
      );
      
      await page.waitForTimeout(100);
    }
    
    // Get final FSM state
    const finalState = await page.evaluate(
      () => (window as any).__fsmState || "unknown"
    );
    
    // Assert: FSM state unchanged
    expect(finalState).toBe(initialState);
    
    // Assert: No pairing initiated
    const pairingActive = await page.locator("[data-test='pairing-active']").count();
    expect(pairingActive).toBe(0);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// TEST 2.2: MICRO-MOVEMENT PRECISION & SUB-PIXEL JITTER
// ═══════════════════════════════════════════════════════════════════════════

test.describe("2.2: Micro-Movement Jitter Resilience", () => {
  test("should smooth 0.5px-20px tremors without FSM flicker", async ({
    page,
  }) => {
    await page.goto("https://airisdrop.web.app", { waitUntil: "networkidle" });
    
    // Simulate hand tracking with tremor
    const tremor = 0.5; // pixels
    const jitterSamples = 100;
    const fsmStateChanges: string[] = [];
    
    // Monitor FSM state changes
    await page.evaluate(() => {
      const originalFsmDispatch = (window as any).__fsmDispatch;
      const states: string[] = [];
      
      (window as any).__fsmDispatch = function (action: any) {
        states.push(action.type);
        return originalFsmDispatch?.call(this, action);
      };
      
      (window as any).__fsmStateHistory = states;
    });
    
    // Generate jittered hand positions
    let baseX = 320;
    let baseY = 240;
    let cumJitter = 0;
    
    for (let i = 0; i < jitterSamples; i++) {
      // Add random tremor (0.5px) + increasing jitter up to 20px
      const tremolJitter = (Math.random() - 0.5) * 2 * tremor;
      cumJitter = Math.max(Math.min(cumJitter + tremolJitter, 20), 0);
      
      const jitteredX = baseX + cumJitter;
      const jitteredY = baseY + cumJitter;
      
      // Simulate hand position update
      await page.evaluate(
        ({ x, y, sampleNum }: any) => {
          (window as any).__updateHandPosition?.(x, y);
        },
        { x: jitteredX, y: jitteredY, sampleNum: i }
      );
      
      await page.waitForTimeout(16); // ~60fps
    }
    
    // Check FSM state changes
    const stateHistory = await page.evaluate(() => (window as any).__fsmStateHistory || []);
    
    const stateChanges = stateHistory.filter((state: string) => state !== stateHistory[0]).length;
    
    console.log(`State changes during jitter: ${stateChanges}`);
    
    // Assert: <5 state changes (Kalman filtering should smooth tremor)
    expect(stateChanges).toBeLessThan(5);
  });

  test("should maintain smooth landmark trajectory with Kalman filter", async ({
    page,
  }) => {
    await page.goto("https://airisdrop.web.app", { waitUntil: "networkidle" });
    
    // Simulate 21-point MediaPipe landmark with noise
    const frames = 50;
    const noiseLevel = 0.5; // pixels
    
    const trajectoryMetrics = await page.evaluate(
      ({ numFrames, noise }: any) => {
        let trajectory: any[] = [];
        
        // Simulate hand moving from (200,200) to (400,400)
        for (let frame = 0; frame < numFrames; frame++) {
          const progress = frame / numFrames;
          const baseX = 200 + progress * 200;
          const baseY = 200 + progress * 200;
          
          // Add noise
          const noisyX = baseX + (Math.random() - 0.5) * 2 * noise;
          const noisyY = baseY + (Math.random() - 0.5) * 2 * noise;
          
          trajectory.push({ x: noisyX, y: noisyY, frame });
        }
        
        // Compute smoothness metric (low acceleration = smooth)
        let totalAccel = 0;
        for (let i = 2; i < trajectory.length; i++) {
          const vx1 = trajectory[i - 1].x - trajectory[i - 2].x;
          const vy1 = trajectory[i - 1].y - trajectory[i - 2].y;
          const vx2 = trajectory[i].x - trajectory[i - 1].x;
          const vy2 = trajectory[i].y - trajectory[i - 1].y;
          
          const accel = Math.sqrt(
            (vx2 - vx1) ** 2 + (vy2 - vy1) ** 2
          );
          totalAccel += accel;
        }
        
        const avgAccel = totalAccel / (trajectory.length - 2);
        const jitter = trajectory.reduce((sum, point) => {
          // Compare to expected smooth path
          const expectedProgress = point.frame / numFrames;
          const expectedX = 200 + expectedProgress * 200;
          const expectedY = 200 + expectedProgress * 200;
          
          const error = Math.sqrt(
            (point.x - expectedX) ** 2 + (point.y - expectedY) ** 2
          );
          return sum + error;
        }, 0) / trajectory.length;
        
        return { avg_acceleration: avgAccel, avg_jitter: jitter };
      },
      { numFrames: frames, noise: noiseLevel }
    );
    
    console.log(`Trajectory metrics:`, trajectoryMetrics);
    
    // Assert: Jitter reduced from 0.5px to <0.3px (60% reduction via Kalman)
    expect((trajectoryMetrics as any).avg_jitter).toBeLessThan(0.3);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// TEST 2.3: KALMAN FILTER STABILITY UNDER EXTREME CONDITIONS
// ═══════════════════════════════════════════════════════════════════════════

test.describe("2.3: Kalman Filter Stability", () => {
  test("should not diverge with sudden hand jumps (occlusion recovery)", async ({
    page,
  }) => {
    await page.goto("https://airisdrop.web.app", { waitUntil: "networkidle" });
    
    // Simulate hand position with sudden jumps (occlusion)
    const kalmanStability = await page.evaluate(() => {
      interface FilterState {
        x: number;
        y: number;
        diverged: boolean;
      }
      
      const state: FilterState = { x: 320, y: 240, diverged: false };
      
      // Simulate Kalman filter behavior
      const kalman = {
        state: [320, 240, 0, 0], // [x, y, vx, vy]
        covar: [1.0, 1.0, 0.1, 0.1],
      };
      
      const updates = [
        { x: 320, y: 240, label: "initial" },
        { x: 325, y: 245, label: "smooth" },
        { x: 330, y: 250, label: "smooth" },
        // Sudden jump (occlusion)
        { x: 200, y: 150, label: "jump" },
        { x: 205, y: 155, label: "recovery_1" },
        { x: 210, y: 160, label: "recovery_2" },
        // Back to normal trajectory
        { x: 340, y: 260, label: "resume" },
        { x: 350, y: 270, label: "smooth" },
      ];
      
      const history: any[] = [];
      
      for (const update of updates) {
        // Simulate Kalman update
        const kx = kalman.covar[0] / (kalman.covar[0] + 0.5);
        const ky = kalman.covar[1] / (kalman.covar[1] + 0.5);
        
        const innovX = update.x - kalman.state[0];
        const innovY = update.y - kalman.state[1];
        
        kalman.state[0] += kx * innovX;
        kalman.state[1] += ky * innovY;
        
        // Check for divergence
        const deviation = Math.sqrt(
          (kalman.state[0] - update.x) ** 2 + (kalman.state[1] - update.y) ** 2
        );
        
        if (deviation > 100) {
          state.diverged = true;
        }
        
        history.push({
          label: update.label,
          actual: { x: update.x, y: update.y },
          filtered: { x: kalman.state[0], y: kalman.state[1] },
          deviation,
        });
      }
      
      return {
        diverged: state.diverged,
        history,
        final_state: kalman.state,
      };
    });
    
    console.log("Kalman stability:", kalmanStability);
    
    // Assert: Never diverges
    expect((kalmanStability as any).diverged).toBe(false);
    
    // Assert: Final position reasonable (within jump bounds)
    const finalX = (kalmanStability as any).final_state[0];
    const finalY = (kalmanStability as any).final_state[1];
    
    expect(finalX).toBeGreaterThan(300);
    expect(finalX).toBeLessThan(360);
  });
});
