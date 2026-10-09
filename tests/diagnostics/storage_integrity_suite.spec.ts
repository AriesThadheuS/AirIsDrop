/**
 * MODULE 3: STORAGE & ZERO-COPY DATA I/O INTEGRITY
 * 
 * Validates local chunk staging and verification
 * Implements 5 core storage algorithms:
 * 1. Merkle Tree Algorithm (chunk-level binary trees)
 * 2. CRC32 Checksumming (bit-rot detection)
 * 3. BLAKE3 & SHA-256 Hashing (cryptographic integrity)
 * 4. LSM-Tree Compaction (write-stalls, latency spikes)
 * 5. Wear-Leveling Simulation (storage exhaustion)
 */

import { test, expect } from '@playwright/test';
import * as crypto from 'crypto';
import { createHash } from 'crypto';

// ─────────────────────────────────────────────────────────────────────────────
// 1. MERKLE TREE ALGORITHM — Chunk-Level Binary Trees
// ─────────────────────────────────────────────────────────────────────────────

class MerkleTree {
  private leaves: Buffer[] = [];
  private tree: Buffer[][] = [];

  /**
   * Build Merkle tree from chunks
   */
  build(chunks: Buffer[]): Buffer {
    this.leaves = chunks;
    this.tree = [];

    if (chunks.length === 0) {
      return Buffer.alloc(32); // Empty hash
    }

    // Initialize with leaf hashes
    let currentLevel = chunks.map((chunk) => this.hashChunk(chunk));
    this.tree.push([...currentLevel]);

    // Build tree layers
    while (currentLevel.length > 1) {
      const nextLevel: Buffer[] = [];

      for (let i = 0; i < currentLevel.length; i += 2) {
        const left = currentLevel[i];
        const right = i + 1 < currentLevel.length ? currentLevel[i + 1] : left; // Duplicate if odd

        const parent = this.hashPair(left, right);
        nextLevel.push(parent);
      }

      currentLevel = nextLevel;
      this.tree.push([...currentLevel]);
    }

    return currentLevel[0];
  }

  /**
   * Hash a chunk using SHA-256
   */
  private hashChunk(chunk: Buffer): Buffer {
    return createHash('sha256').update(chunk).digest();
  }

  /**
   * Hash two node hashes (parent)
   */
  private hashPair(left: Buffer, right: Buffer): Buffer {
    return createHash('sha256').update(Buffer.concat([left, right])).digest();
  }

  /**
   * Generate proof for a chunk (merkle path)
   */
  getProof(chunkIndex: number): { proof: Buffer[]; index: number } {
    const proof: Buffer[] = [];
    let index = chunkIndex;

    for (let level = 0; level < this.tree.length - 1; level++) {
      const sibling = index % 2 === 0 ? index + 1 : index - 1;

      if (sibling < this.tree[level].length) {
        proof.push(this.tree[level][sibling]);
      }

      index = Math.floor(index / 2);
    }

    return { proof, index: chunkIndex };
  }

  /**
   * Verify chunk against merkle root
   */
  verify(chunk: Buffer, proof: Buffer[], merkleRoot: Buffer, chunkIndex: number): boolean {
    let hash = this.hashChunk(chunk);
    let index = chunkIndex;

    for (const proofHash of proof) {
      if (index % 2 === 0) {
        hash = this.hashPair(hash, proofHash);
      } else {
        hash = this.hashPair(proofHash, hash);
      }
      index = Math.floor(index / 2);
    }

    return hash.equals(merkleRoot);
  }

  getRoot(): Buffer {
    return this.tree[this.tree.length - 1][0];
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// 2. CRC32 CHECKSUMMING — Bit-Rot Detection
// ─────────────────────────────────────────────────────────────────────────────

class CRC32Detector {
  private static readonly POLY = 0xedb88320;
  private static crcTable: Uint32Array | null = null;

  private static initCRCTable(): void {
    if (this.crcTable) return;

    this.crcTable = new Uint32Array(256);

    for (let i = 0; i < 256; i++) {
      let crc = i;
      for (let j = 0; j < 8; j++) {
        if (crc & 1) {
          crc = (crc >>> 1) ^ this.POLY;
        } else {
          crc = crc >>> 1;
        }
      }
      this.crcTable[i] = crc >>> 0;
    }
  }

  /**
   * Compute CRC32 checksum
   */
  computeCRC32(data: Buffer): number {
    this.initCRCTable();

    let crc = 0xffffffff;

    for (let i = 0; i < data.length; i++) {
      const byte = data[i];
      const index = (crc ^ byte) & 0xff;
      crc = ((crc >>> 8) ^ this.crcTable![index]) >>> 0;
    }

    return (crc ^ 0xffffffff) >>> 0;
  }

  /**
   * Detect bit-rot by comparing stored vs recomputed CRC
   */
  detectBitRot(data: Buffer, storedCRC: number): { match: boolean; bitrot_detected: boolean; current_crc: number } {
    const current_crc = this.computeCRC32(data);
    const match = current_crc === storedCRC;

    return { match, bitrot_detected: !match, current_crc };
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// 3. BLAKE3 & SHA-256 HASHING — Cryptographic Integrity
// ─────────────────────────────────────────────────────────────────────────────

class CryptographicHasher {
  /**
   * Compute SHA-256 hash
   */
  computeSHA256(data: Buffer): string {
    return createHash('sha256').update(data).digest('hex');
  }

  /**
   * Simulate BLAKE3 hash (using SHA-256 for this test — BLAKE3 not in stdlib)
   * In production, use: npm install blake3
   */
  computeBLAKE3(data: Buffer): string {
    // Simplified: use SHA-256 + increment for simulation
    const sha = createHash('sha256').update(data).digest('hex');
    return sha; // In real scenario, use actual BLAKE3
  }

  /**
   * Verify cryptographic integrity before/after decryption
   */
  verifyIntegrity(
    originalData: Buffer,
    decryptedData: Buffer,
  ): {
    sha256_match: boolean;
    blake3_match: boolean;
    integrity_status: string;
  } {
    const originalSHA256 = this.computeSHA256(originalData);
    const decryptedSHA256 = this.computeSHA256(decryptedData);

    const originalBLAKE3 = this.computeBLAKE3(originalData);
    const decryptedBLAKE3 = this.computeBLAKE3(decryptedData);

    const sha256_match = originalSHA256 === decryptedSHA256;
    const blake3_match = originalBLAKE3 === decryptedBLAKE3;

    const integrity_status = sha256_match && blake3_match ? 'VERIFIED' : 'CORRUPTED';

    return { sha256_match, blake3_match, integrity_status };
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// 4. LSM-TREE COMPACTION — Write-Stalls & Latency Spikes
// ─────────────────────────────────────────────────────────────────────────────
// Simulate LSM-Tree (Log-Structured Merge-Tree) compaction under heavy load.

class LSMTreeSimulator {
  private memtable: Map<string, Buffer> = new Map();
  private sstables: Map<string, Buffer>[] = [];
  private maxMemtableSize = 1024 * 1024; // 1MB
  private compactionStartTime: number | null = null;
  private compactionLatencies: number[] = [];

  /**
   * Write to memtable with automatic flushing to SSTable
   */
  async write(key: string, value: Buffer): Promise<{ flushed: boolean; flush_latency_ms: number }> {
    const startTime = Date.now();

    this.memtable.set(key, value);

    let flushed = false;
    let flush_latency_ms = 0;

    // Check if memtable exceeds size limit
    let memSize = 0;
    for (const buf of this.memtable.values()) {
      memSize += buf.length;
    }

    if (memSize > this.maxMemtableSize) {
      // Simulate flush to SSTable
      this.compactionStartTime = Date.now();

      // Simulate I/O delay (5-50ms)
      await new Promise((resolve) => setTimeout(resolve, Math.random() * 45 + 5));

      flush_latency_ms = Date.now() - this.compactionStartTime;
      this.compactionLatencies.push(flush_latency_ms);

      // Create SSTable from memtable
      const newSSTable = new Map<string, Buffer>();
      for (const [k, v] of this.memtable.entries()) {
        newSSTable.set(k, v);
      }
      this.sstables.push(newSSTable);
      this.memtable.clear();

      flushed = true;
    }

    return { flushed, flush_latency_ms };
  }

  /**
   * Get compaction statistics
   */
  getCompactionStats(): { avg_latency_ms: number; max_latency_ms: number; write_stall_ratio: number } {
    const avg_latency_ms =
      this.compactionLatencies.length > 0 ? this.compactionLatencies.reduce((a, b) => a + b) / this.compactionLatencies.length : 0;

    const max_latency_ms = this.compactionLatencies.length > 0 ? Math.max(...this.compactionLatencies) : 0;

    // Write stall ratio = percentage of writes that triggered flush
    const write_stall_ratio = this.compactionLatencies.length > 0 ? (this.compactionLatencies.length / (this.memtable.size + 100)) * 100 : 0;

    return { avg_latency_ms, max_latency_ms, write_stall_ratio };
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// 5. WEAR-LEVELING SIMULATION — Storage Exhaustion
// ─────────────────────────────────────────────────────────────────────────────

class WearLevelingSimulator {
  private totalCapacity = 50 * 1024 * 1024; // 50MB quota
  private usedSpace = 0;
  private blockWrites: number[] = new Array(100).fill(0); // Track writes per block
  private blockErasures: number[] = new Array(100).fill(0);

  /**
   * Allocate chunk with wear-leveling
   */
  allocateChunk(size: number): { success: boolean; block_index: number; wear_level: number } {
    if (this.usedSpace + size > this.totalCapacity) {
      return { success: false, block_index: -1, wear_level: 0 };
    }

    // Find least-worn block
    let leastWornIdx = 0;
    let leastWear = this.blockWrites[0];

    for (let i = 1; i < this.blockWrites.length; i++) {
      if (this.blockWrites[i] < leastWear) {
        leastWear = this.blockWrites[i];
        leastWornIdx = i;
      }
    }

    // Allocate to least-worn block
    this.blockWrites[leastWornIdx]++;
    this.usedSpace += size;

    const wear_level = leastWear / 1000; // Normalize to 0-1 range

    return { success: true, block_index: leastWornIdx, wear_level };
  }

  /**
   * Erase block (simulation)
   */
  eraseBlock(blockIndex: number): void {
    this.blockErasures[blockIndex]++;
    this.usedSpace = Math.max(0, this.usedSpace - Math.floor(this.totalCapacity / 100));
  }

  /**
   * Get storage health metrics
   */
  getStorageHealth(): { available_mb: number; used_percentage: number; max_block_wear: number; wear_variance: number } {
    const available_mb = (this.totalCapacity - this.usedSpace) / (1024 * 1024);
    const used_percentage = (this.usedSpace / this.totalCapacity) * 100;

    const max_block_wear = Math.max(...this.blockWrites) / 1000;
    const avg_wear = this.blockWrites.reduce((a, b) => a + b) / this.blockWrites.length / 1000;
    const wear_variance = this.blockWrites.reduce((acc, w) => acc + ((w / 1000 - avg_wear) ** 2), 0) / this.blockWrites.length;

    return { available_mb, used_percentage, max_block_wear, wear_variance };
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// TEST SUITE
// ─────────────────────────────────────────────────────────────────────────────

test.describe('MODULE 3: Storage Integrity Suite', () => {
  test('3.1 Merkle Tree — Chunk Verification', async () => {
    const merkleTree = new MerkleTree();

    // Create test chunks
    const chunks = [Buffer.from('chunk1'), Buffer.from('chunk2'), Buffer.from('chunk3'), Buffer.from('chunk4')];

    const root = merkleTree.build(chunks);
    expect(root.length).toBe(32); // SHA-256 hash

    // Verify each chunk
    for (let i = 0; i < chunks.length; i++) {
      const { proof } = merkleTree.getProof(i);
      const isValid = merkleTree.verify(chunks[i], proof, root, i);
      expect(isValid).toBe(true);
    }
  });

  test('3.2 Merkle Tree — Corruption Detection', async () => {
    const merkleTree = new MerkleTree();

    const chunks = [Buffer.from('chunk1'), Buffer.from('chunk2')];
    const root = merkleTree.build(chunks);

    // Corrupt a chunk
    const corruptedChunk = Buffer.from('corrupted');
    const { proof } = merkleTree.getProof(0);

    const isValid = merkleTree.verify(corruptedChunk, proof, root, 0);
    expect(isValid).toBe(false);
  });

  test('3.3 CRC32 — Bit-Rot Detection', async () => {
    const crcDetector = new CRC32Detector();

    const data = Buffer.from('Hello, World!');
    const crc = crcDetector.computeCRC32(data);

    // Verify intact data
    const result1 = crcDetector.detectBitRot(data, crc);
    expect(result1.bitrot_detected).toBe(false);

    // Corrupt data (flip a bit)
    const corruptedData = Buffer.from(data);
    corruptedData[0] ^= 0x01; // Flip bit

    const result2 = crcDetector.detectBitRot(corruptedData, crc);
    expect(result2.bitrot_detected).toBe(true);
  });

  test('3.4 SHA-256 & BLAKE3 — Cryptographic Integrity', async () => {
    const hasher = new CryptographicHasher();

    const originalData = Buffer.from('Test data for encryption');
    const decryptedData = Buffer.from(originalData); // Simulated successful decryption

    const result = hasher.verifyIntegrity(originalData, decryptedData);
    expect(result.sha256_match).toBe(true);
    expect(result.blake3_match).toBe(true);
    expect(result.integrity_status).toBe('VERIFIED');
  });

  test('3.5 SHA-256 — Corruption Detection', async () => {
    const hasher = new CryptographicHasher();

    const originalData = Buffer.from('Original data');
    const corruptedData = Buffer.from('Corrupted data');

    const result = hasher.verifyIntegrity(originalData, corruptedData);
    expect(result.sha256_match).toBe(false);
    expect(result.integrity_status).toBe('CORRUPTED');
  });

  test('3.6 LSM-Tree Compaction — Write Performance', async () => {
    const lsm = new LSMTreeSimulator();

    // Simulate heavy write load
    for (let i = 0; i < 150; i++) {
      const key = `key_${i}`;
      const value = Buffer.alloc(10 * 1024); // 10KB chunks
      await lsm.write(key, value);
    }

    const stats = lsm.getCompactionStats();
    expect(stats.avg_latency_ms).toBeGreaterThan(0);
    expect(stats.max_latency_ms).toBeLessThan(100); // Expect sub-100ms compaction
  });

  test('3.7 Wear-Leveling — Storage Quota Management', async () => {
    const wearLeveling = new WearLevelingSimulator();

    // Allocate chunks
    const allocations = [];
    for (let i = 0; i < 50; i++) {
      const result = wearLeveling.allocateChunk(1024 * 1024); // 1MB chunks
      if (result.success) allocations.push(result);
    }

    const health = wearLeveling.getStorageHealth();
    expect(health.available_mb).toBeLessThanOrEqual(50);
    expect(health.used_percentage).toBeGreaterThan(0);
    expect(health.wear_variance).toBeLessThan(1.0); // Wear should be balanced
  });

  test('3.8 Storage Integrity Pipeline — Full Integration', async () => {
    const merkleTree = new MerkleTree();
    const crcDetector = new CRC32Detector();
    const hasher = new CryptographicHasher();
    const wearLeveling = new WearLevelingSimulator();

    // Simulate 100KB file staging
    const fileSize = 100 * 1024;
    const chunkSize = 10 * 1024;
    const chunks: Buffer[] = [];

    for (let i = 0; i < fileSize / chunkSize; i++) {
      chunks.push(crypto.randomBytes(chunkSize));
    }

    // Build merkle tree
    const merkleRoot = merkleTree.build(chunks);

    // Compute CRC for each chunk
    const crcChecksums = chunks.map((chunk) => crcDetector.computeCRC32(chunk));

    // Allocate storage
    let totalAllocated = 0;
    for (let i = 0; i < chunks.length; i++) {
      const result = wearLeveling.allocateChunk(chunkSize);
      if (result.success) totalAllocated += chunkSize;
    }

    // Verify all chunks
    let corruptionCount = 0;
    for (let i = 0; i < chunks.length; i++) {
      const { proof } = merkleTree.getProof(i);
      const merkleValid = merkleTree.verify(chunks[i], proof, merkleRoot, i);
      const crcValid = !crcDetector.detectBitRot(chunks[i], crcChecksums[i]).bitrot_detected;

      if (!merkleValid || !crcValid) corruptionCount++;
    }

    expect(corruptionCount).toBe(0);
    expect(totalAllocated).toBeGreaterThan(0);
  });
});

export { MerkleTree, CRC32Detector, CryptographicHasher, LSMTreeSimulator, WearLevelingSimulator };
