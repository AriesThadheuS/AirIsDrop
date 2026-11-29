/**
 * AirIsDrop — Playwright AWS Console Audit & Auto-Edit Script
 * -----------------------------------------------------------
 * Opens EC2 (i-033d6ae34106d8985), Subnet Route Table, and RDS (database-1)
 * in ap-southeast-2, waits for user sign-in if not already authenticated,
 * audits state/IP/ports/routes, and applies missing SG/PubliclyAccessible edits.
 */
import { chromium } from 'playwright';
import fs from 'fs';
import os from 'os';
import path from 'path';

const REGION = 'ap-southeast-2';
const EC2_INSTANCE_ID = 'i-033d6ae34106d8985';
const RDS_DB_ID = 'database-1';
const EC2_URL = `https://${REGION}.console.aws.amazon.com/ec2/home?region=${REGION}#InstanceDetails:instanceId=${EC2_INSTANCE_ID}`;
const RDS_URL = `https://${REGION}.console.aws.amazon.com/rds/home?region=${REGION}#database:id=${RDS_DB_ID};is-cluster=false`;

const PROFILE_DIR = path.join(os.tmpdir(), 'airisdrop-aws-pw-profile');

async function getConsoleFrame(page) {
  // AWS Console renders services either in main frame or an iframe
  for (const frame of page.frames()) {
    const url = frame.url();
    if (url.includes('ec2') || url.includes('rds') || url.includes('vpc')) {
      const text = await frame.evaluate(() => document.body?.innerText?.slice(0, 200) || '').catch(() => '');
      if (text.trim().length > 20) return frame;
    }
  }
  return page.mainFrame();
}

async function waitForAwsConsoleReady(page, timeoutMs = 600000) {
  const start = Date.now();
  let printedWait = false;
  let lastHeartbeat = 0;
  while (Date.now() - start < timeoutMs) {
    const url = page.url();
    const isAuthPage = url.includes('signin.') || url.includes('awsapps.com') || url.includes('oauth');
    if (isAuthPage) {
      const elapsed = Math.floor((Date.now() - start) / 1000);
      if (!printedWait) {
        console.log('[AWS-AUDIT] WAITING_FOR_LOGIN: Please sign in to AWS Console in the open browser window (waiting up to 600s)...');
        printedWait = true;
        lastHeartbeat = elapsed;
      } else if (elapsed - lastHeartbeat >= 30) {
        console.log(`[AWS-AUDIT] Still waiting for AWS Console sign-in (${elapsed}s / 600s)...`);
        lastHeartbeat = elapsed;
      }
      await page.waitForTimeout(2000);
      continue;
    }
    if (url.includes('console.aws.amazon.com')) {
      console.log('[AWS-AUDIT] Authenticated AWS Console detected! Resuming automation...');
      return true;
    }
    await page.waitForTimeout(1000);
  }
  throw new Error('Timed out waiting for AWS Console authentication (600s)');
}

async function main() {
  const result = {
    timestamp: new Date().toISOString(),
    ec2: {},
    routeTable: {},
    rds: {},
    editsAttempted: [],
    errors: [],
  };

  const context = await chromium.launchPersistentContext(PROFILE_DIR, {
    headless: false,
    viewport: { width: 1440, height: 900 },
    args: ['--disable-blink-features=AutomationControlled'],
  });

  const page = context.pages()[0] || await context.newPage();

  try {
    console.log(`[AWS-AUDIT] Navigating to EC2 Instance ${EC2_INSTANCE_ID}...`);
    await page.goto(EC2_URL, { waitUntil: 'domcontentloaded', timeout: 60000 });
    await waitForAwsConsoleReady(page, 600000);
    await page.waitForTimeout(5000);

    // ── 1. Audit EC2 Instance Details ────────────────────────────────────────
    const ec2Frame = await getConsoleFrame(page);
    const ec2Text = await ec2Frame.evaluate(() => document.body?.innerText || '').catch(() => '');
    const ipMatch = ec2Text.match(/Public IPv4 address\s*([^\n\r]+)/i);
    const stateMatch = ec2Text.match(/Instance state\s*([^\n\r]+)/i);
    const subnetMatch = ec2Text.match(/Subnet ID\s*(subnet-[a-z0-9]+)/i);
    const vpcMatch = ec2Text.match(/VPC ID\s*(vpc-[a-z0-9]+)/i);

    result.ec2 = {
      state: stateMatch ? stateMatch[1].trim() : 'unknown',
      publicIp: ipMatch ? ipMatch[1].trim() : 'unknown',
      subnetId: subnetMatch ? subnetMatch[1].trim() : 'unknown',
      vpcId: vpcMatch ? vpcMatch[1].trim() : 'unknown',
    };
    console.log('[AWS-AUDIT] EC2 Summary:', JSON.stringify(result.ec2));

    // Check Security tab
    const secTab = ec2Frame.locator('button:has-text("Security"), a:has-text("Security")').first();
    if (await secTab.isVisible().catch(() => false)) {
      await secTab.click();
      await page.waitForTimeout(2500);
      const secText = await ec2Frame.evaluate(() => document.body?.innerText || '').catch(() => '');
      const sgMatches = [...new Set(secText.match(/sg-[a-z0-9]+/gi) || [])];
      result.ec2.securityGroups = sgMatches;
      result.ec2.hasPort22 = /\b22\b/.test(secText);
      result.ec2.hasPort3000 = /\b3000\b/.test(secText);
      console.log('[AWS-AUDIT] EC2 Security tab:', JSON.stringify({ sgMatches, hasPort22: result.ec2.hasPort22, hasPort3000: result.ec2.hasPort3000 }));

      // If 22 or 3000 missing, open SG and edit inbound rules
      if ((!result.ec2.hasPort22 || !result.ec2.hasPort3000) && sgMatches.length > 0) {
        const sgId = sgMatches[0];
        const sgUrl = `https://${REGION}.console.aws.amazon.com/ec2/home?region=${REGION}#SecurityGroup:group-id=${sgId}`;
        console.log(`[AWS-AUDIT] Opening EC2 SG ${sgId} to add missing rules...`);
        await page.goto(sgUrl, { waitUntil: 'domcontentloaded', timeout: 60000 });
        await page.waitForTimeout(4000);
        const sgFrame = await getConsoleFrame(page);
        const editBtn = sgFrame.locator('button:has-text("Edit inbound rules")').first();
        if (await editBtn.isVisible().catch(() => false)) {
          await editBtn.click();
          await page.waitForTimeout(2500);
          if (!result.ec2.hasPort22) {
            await sgFrame.locator('button:has-text("Add rule")').first().click();
            await page.waitForTimeout(500);
            const rows = sgFrame.locator('table tbody tr');
            const lastRow = rows.last();
            await lastRow.locator('input').nth(1).fill('22').catch(() => {});
            await lastRow.locator('input').last().fill('0.0.0.0/0').catch(() => {});
            result.editsAttempted.push(`Added TCP 22 to ${sgId}`);
          }
          if (!result.ec2.hasPort3000) {
            await sgFrame.locator('button:has-text("Add rule")').first().click();
            await page.waitForTimeout(500);
            const rows = sgFrame.locator('table tbody tr');
            const lastRow = rows.last();
            await lastRow.locator('input').nth(1).fill('3000').catch(() => {});
            await lastRow.locator('input').last().fill('0.0.0.0/0').catch(() => {});
            result.editsAttempted.push(`Added TCP 3000 to ${sgId}`);
          }
          const saveBtn = sgFrame.locator('button:has-text("Save rules")').first();
          if (await saveBtn.isVisible().catch(() => false)) {
            await saveBtn.click();
            await page.waitForTimeout(3000);
          }
        }
      }
    }

    // ── 2. Audit Subnet Route Table ──────────────────────────────────────────
    if (result.ec2.subnetId && result.ec2.subnetId.startsWith('subnet-')) {
      const subnetUrl = `https://${REGION}.console.aws.amazon.com/vpcconsole/home?region=${REGION}#SubnetDetails:subnetId=${result.ec2.subnetId}`;
      await page.goto(subnetUrl, { waitUntil: 'domcontentloaded', timeout: 60000 });
      await page.waitForTimeout(4000);
      const vpcFrame = await getConsoleFrame(page);
      const rtTab = vpcFrame.locator('button:has-text("Route table"), a:has-text("Route table")').first();
      if (await rtTab.isVisible().catch(() => false)) {
        await rtTab.click();
        await page.waitForTimeout(2000);
      }
      const rtText = await vpcFrame.evaluate(() => document.body?.innerText || '').catch(() => '');
      const igwMatch = rtText.match(/igw-[a-z0-9]+/i);
      result.routeTable = {
        hasDefaultRoute: rtText.includes('0.0.0.0/0'),
        igwId: igwMatch ? igwMatch[0] : null,
      };
      console.log('[AWS-AUDIT] Route Table:', JSON.stringify(result.routeTable));
    }

    // ── 3. Audit & Edit RDS database-1 ───────────────────────────────────────
    console.log(`[AWS-AUDIT] Navigating to RDS ${RDS_DB_ID}...`);
    await page.goto(RDS_URL, { waitUntil: 'domcontentloaded', timeout: 60000 });
    await page.waitForTimeout(5000);
    const rdsFrame = await getConsoleFrame(page);
    const rdsText = await rdsFrame.evaluate(() => document.body?.innerText || '').catch(() => '');
    const pubMatch = rdsText.match(/Publicly accessible\s*([^\n\r]+)/i);
    const rdsStatusMatch = rdsText.match(/Status\s*([^\n\r]+)/i);
    const rdsSgMatches = [...new Set(rdsText.match(/sg-[a-z0-9]+/gi) || [])];
    result.rds = {
      status: rdsStatusMatch ? rdsStatusMatch[1].trim() : 'unknown',
      publiclyAccessible: pubMatch ? pubMatch[1].trim() : 'unknown',
      securityGroups: rdsSgMatches,
      hasPort3306: /\b3306\b/.test(rdsText),
    };
    console.log('[AWS-AUDIT] RDS Summary:', JSON.stringify(result.rds));

    if (result.rds.publiclyAccessible.toLowerCase() === 'no') {
      console.log('[AWS-AUDIT] Setting RDS Publicly accessible = Yes...');
      const modBtn = rdsFrame.locator('button:has-text("Modify")').first();
      if (await modBtn.isVisible().catch(() => false)) {
        await modBtn.click();
        await page.waitForTimeout(4000);
        const addCfg = rdsFrame.locator('button:has-text("Additional configuration"), span:has-text("Additional configuration")').first();
        if (await addCfg.isVisible().catch(() => false)) {
          await addCfg.click().catch(() => {});
          await page.waitForTimeout(1000);
        }
        const pubRadio = rdsFrame.locator('label:has-text("Publicly accessible"), input[type="radio"][value*="public" i]').first();
        if (await pubRadio.isVisible().catch(() => false)) {
          await pubRadio.click().catch(() => {});
          await page.waitForTimeout(500);
        }
        const contBtn = rdsFrame.locator('button:has-text("Continue")').first();
        if (await contBtn.isVisible().catch(() => false)) {
          await contBtn.click();
          await page.waitForTimeout(2500);
          const applyImm = rdsFrame.locator('label:has-text("Apply immediately")').first();
          if (await applyImm.isVisible().catch(() => false)) {
            await applyImm.click().catch(() => {});
          }
          const saveModBtn = rdsFrame.locator('button:has-text("Modify DB instance")').first();
          if (await saveModBtn.isVisible().catch(() => false)) {
            await saveModBtn.click();
            await page.waitForTimeout(3000);
            result.editsAttempted.push('Modified RDS database-1 Publicly accessible = Yes (Apply immediately)');
          }
        }
      }
    }

    if (!result.rds.hasPort3306 && rdsSgMatches.length > 0) {
      const rdsSgId = rdsSgMatches[0];
      const rdsSgUrl = `https://${REGION}.console.aws.amazon.com/ec2/home?region=${REGION}#SecurityGroup:group-id=${rdsSgId}`;
      console.log(`[AWS-AUDIT] Opening RDS SG ${rdsSgId} to add TCP 3306...`);
      await page.goto(rdsSgUrl, { waitUntil: 'domcontentloaded', timeout: 60000 });
      await page.waitForTimeout(4000);
      const sgFrame = await getConsoleFrame(page);
      const editBtn = sgFrame.locator('button:has-text("Edit inbound rules")').first();
      if (await editBtn.isVisible().catch(() => false)) {
        await editBtn.click();
        await page.waitForTimeout(2500);
        await sgFrame.locator('button:has-text("Add rule")').first().click();
        await page.waitForTimeout(500);
        const rows = sgFrame.locator('table tbody tr');
        const lastRow = rows.last();
        await lastRow.locator('input').nth(1).fill('3306').catch(() => {});
        await lastRow.locator('input').last().fill('0.0.0.0/0').catch(() => {});
        result.editsAttempted.push(`Added TCP 3306 to RDS SG ${rdsSgId}`);
        const saveBtn = sgFrame.locator('button:has-text("Save rules")').first();
        if (await saveBtn.isVisible().catch(() => false)) {
          await saveBtn.click();
          await page.waitForTimeout(3000);
        }
      }
    }

    console.log('[AWS-AUDIT] FINAL_RESULT=' + JSON.stringify(result));
  } catch (err) {
    console.error('[AWS-AUDIT] ERROR:', err.message);
    result.errors.push(err.message);
    console.log('[AWS-AUDIT] FINAL_RESULT=' + JSON.stringify(result));
    process.exitCode = 1;
  } finally {
    await context.close().catch(() => {});
  }
}

main();
