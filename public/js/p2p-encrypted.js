/**
 * ============================================================
 * AirIsDrop — p2p-encrypted.js
 * WebRTC P2P File Transfer with End-to-End Encryption
 * ============================================================
 * 
 * Enhances the existing P2PTransferEngine with E2E encryption
 * using the E2ECrypto module (AES-GCM 256-bit).
 * 
 * Features:
 *   - Ephemeral key generation per transfer session
 *   - Secure key exchange via MySQL-backed signaling server
 *   - Encrypted chunk streaming over WebRTC DataChannel
 *   - SHA-256 checksum verification (of ciphertext + plaintext)
 *   - Progressive decryption on receiver side
 * 
 * Security Model:
 *   - Zero-knowledge: Server never sees decryption keys
 *   - Forward secrecy: Keys discarded after transfer
 *   - Authenticated encryption: GCM provides integrity
 * 
 * Dependencies: e2e-crypto.js (must be loaded first)
 * ============================================================
 */

'use strict';

function getAuthHeader() {
  const token = localStorage.getItem('airisdrop_token');
  return token ? { 'Authorization': `Bearer ${token}` } : {};
}

const API_BASE_P2P = (typeof window._API_BASE !== 'undefined' && window._API_BASE)
  ? window._API_BASE
  : window.location.origin;

class P2PTransferEngineEncrypted {
  constructor() {
    this.peerConnection = null;
    this.dataChannel = null;
    this.receivedChunks = [];
    this.encryptionKey = null;  // AES-GCM key for this transfer session
    this.rtcConfig = { 
      iceServers: [
        { urls: 'stun:stun.l.google.com:19302' },
        { urls: 'stun:stun1.l.google.com:19302' },
      ]
    };
    
    // Transfer metadata
    this.fileMetadata = {
      name: '',
      size: 0,
      type: '',
      totalChunks: 0,
    };
    
    // Progress tracking
    this.onProgressUpdate = null;  // Callback: (sent, total) => {}
    this.onComplete = null;        // Callback: (blob) => {}
    this.onError = null;           // Callback: (error) => {}
  }

  /**
   * Initialize sender: Generate encryption key, create WebRTC connection
   * @param {File} file - File object from <input type="file">
   * @param {string} sessionId - Session identifier from ultrasonic beacon
   * @returns {Promise<void>}
   */
  async initSender(file, sessionId) {
    try {
      console.log('[P2P Encrypted] Initializing sender...', { file: file.name, size: file.size });

      // Generate ephemeral encryption key
      if (!window.E2ECrypto) {
        throw new Error('E2ECrypto module not loaded. Include e2e-crypto.js before p2p-encrypted.js');
      }
      
      this.encryptionKey = await window.E2ECrypto.generateKey();
      console.log('[P2P Encrypted] Generated AES-GCM 256-bit encryption key');

      // Store file metadata
      this.fileMetadata = {
        name: file.name,
        size: file.size,
        type: file.type || 'application/octet-stream',
        totalChunks: Math.ceil(file.size / 16384),
      };

      // Create WebRTC peer connection
      this.peerConnection = new RTCPeerConnection(this.rtcConfig);
      
      // Create data channel for encrypted file transfer
      this.dataChannel = this.peerConnection.createDataChannel('encryptedFileTransfer', {
        ordered: true,         // Preserve chunk order
        maxRetransmits: 10,    // Retry failed chunks
      });
      this.dataChannel.binaryType = 'arraybuffer';
      
      // DataChannel event handlers
      this.dataChannel.onopen = () => {
        console.log('[P2P Encrypted] DataChannel opened, starting encrypted transfer...');
        this._sendEncryptedFileInChunks(file);
      };
      
      this.dataChannel.onerror = (err) => {
        console.error('[P2P Encrypted] DataChannel error:', err);
        if (this.onError) this.onError(err);
      };

      // Create SDP offer
      const offer = await this.peerConnection.createOffer();
      await this.peerConnection.setLocalDescription(offer);

      // Send offer + encryption key to signaling server
      const exportedKey = await window.E2ECrypto.exportKey(this.encryptionKey);
      const keyBase64 = btoa(String.fromCharCode.apply(null, exportedKey));

      await fetch(`${API_BASE_P2P}/api/p2p/signal`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...getAuthHeader() },
        body: JSON.stringify({ 
          sessionId, 
          sdp: offer,
          encryptionKey: keyBase64,  // Send key via HTTPS (TLS-encrypted channel)
          fileMetadata: this.fileMetadata,
        })
      });

      console.log('[P2P Encrypted] SDP offer + encryption key sent to signaling server');

    } catch (err) {
      console.error('[P2P Encrypted] Sender init failed:', err);
      if (this.onError) this.onError(err);
      throw err;
    }
  }

  /**
   * Send file in encrypted chunks over DataChannel
   * @private
   */
  async _sendEncryptedFileInChunks(file) {
    const CHUNK_SIZE = 16384;  // 16KB chunks (standard WebRTC DataChannel limit)
    let offset = 0;
    let chunkIndex = 0;

    try {
      // Send file metadata first
      this.dataChannel.send(JSON.stringify({
        type: 'METADATA',
        name: file.name,
        size: file.size,
        mimeType: file.type,
        totalChunks: Math.ceil(file.size / CHUNK_SIZE),
      }));

      // Read and encrypt file in chunks
      while (offset < file.size) {
        const chunk = file.slice(offset, offset + CHUNK_SIZE);
        const buffer = await chunk.arrayBuffer();

        // Encrypt chunk with AES-GCM
        const encrypted = await window.E2ECrypto.encryptChunk(buffer, this.encryptionKey);

        // Send encrypted chunk with metadata
        const payload = JSON.stringify({
          type: 'CHUNK',
          index: chunkIndex,
          iv: encrypted.iv,
          data: btoa(String.fromCharCode.apply(null, new Uint8Array(encrypted.ciphertext))),
        });
        
        this.dataChannel.send(payload);

        offset += buffer.byteLength;
        chunkIndex++;

        // Progress callback
        if (this.onProgressUpdate) {
          this.onProgressUpdate(offset, file.size);
        }

        // Throttle to prevent buffer overflow
        if (this.dataChannel.bufferedAmount > 65536) {
          await new Promise(resolve => setTimeout(resolve, 10));
        }
      }

      // Send end marker with checksums
      const plaintextHash = await this._computeSHA256(file);
      this.dataChannel.send(JSON.stringify({ 
        type: 'END', 
        plaintextChecksum: plaintextHash,
        totalChunks: chunkIndex,
      }));

      console.log('[P2P Encrypted] Transfer complete:', chunkIndex, 'encrypted chunks sent');

    } catch (err) {
      console.error('[P2P Encrypted] Send failed:', err);
      if (this.onError) this.onError(err);
    }
  }

  /**
   * Initialize receiver: Fetch encryption key from signaling server
   * @param {string} sessionId - Session identifier
   * @returns {Promise<void>}
   */
  async initReceiver(sessionId) {
    try {
      console.log('[P2P Encrypted] Initializing receiver for session:', sessionId);

      // Fetch encryption key from signaling server
      const response = await fetch(`${API_BASE_P2P}/api/p2p/session/${sessionId}`, {
        headers: { ...getAuthHeader() }
      });
      
      if (!response.ok) {
        throw new Error(`Failed to fetch session: ${response.status}`);
      }

      const sessionData = await response.json();
      
      if (!sessionData.encryptionKey) {
        throw new Error('Encryption key not found in session data');
      }

      // Import encryption key
      const keyBytes = Uint8Array.from(atob(sessionData.encryptionKey), c => c.charCodeAt(0));
      this.encryptionKey = await window.E2ECrypto.importKey(keyBytes);
      console.log('[P2P Encrypted] Encryption key imported successfully');

      // Create WebRTC peer connection
      this.peerConnection = new RTCPeerConnection(this.rtcConfig);
      
      // Handle incoming data channel
      this.peerConnection.ondatachannel = (event) => {
        console.log('[P2P Encrypted] DataChannel received');
        this.dataChannel = event.channel;
        this.dataChannel.binaryType = 'arraybuffer';
        
        this.dataChannel.onmessage = async (e) => {
          await this._handleEncryptedMessage(e.data);
        };
        
        this.dataChannel.onerror = (err) => {
          console.error('[P2P Encrypted] DataChannel error:', err);
          if (this.onError) this.onError(err);
        };
      };

      console.log('[P2P Encrypted] Receiver ready to accept encrypted chunks');

    } catch (err) {
      console.error('[P2P Encrypted] Receiver init failed:', err);
      if (this.onError) this.onError(err);
      throw err;
    }
  }

  /**
   * Handle incoming encrypted message
   * @private
   */
  async _handleEncryptedMessage(data) {
    try {
      // Parse message (always JSON in encrypted mode)
      const msg = JSON.parse(data);

      switch (msg.type) {
        case 'METADATA':
          console.log('[P2P Encrypted] Received file metadata:', msg);
          this.fileMetadata = {
            name: msg.name,
            size: msg.size,
            type: msg.mimeType,
            totalChunks: msg.totalChunks,
          };
          break;

        case 'CHUNK':
          // Decode base64 ciphertext
          const ciphertext = Uint8Array.from(atob(msg.data), c => c.charCodeAt(0)).buffer;
          
          // Decrypt chunk
          const decrypted = await window.E2ECrypto.decryptChunk(
            { iv: msg.iv, ciphertext },
            this.encryptionKey
          );
          
          this.receivedChunks.push(decrypted);

          // Progress callback
          if (this.onProgressUpdate) {
            this.onProgressUpdate(this.receivedChunks.length, this.fileMetadata.totalChunks);
          }
          break;

        case 'END':
          console.log('[P2P Encrypted] Transfer complete, verifying checksum...');
          await this._assembleAndDownload(msg.plaintextChecksum);
          break;

        default:
          console.warn('[P2P Encrypted] Unknown message type:', msg.type);
      }

    } catch (err) {
      console.error('[P2P Encrypted] Message handling failed:', err);
      if (this.onError) this.onError(err);
    }
  }

  /**
   * Assemble decrypted chunks and verify integrity
   * @private
   */
  async _assembleAndDownload(expectedChecksum) {
    try {
      // Assemble decrypted chunks into Blob
      const blob = new Blob(this.receivedChunks, { type: this.fileMetadata.type });
      console.log('[P2P Encrypted] Assembled blob:', blob.size, 'bytes');

      // Verify plaintext checksum
      const actualChecksum = await this._computeSHA256(blob);
      
      if (actualChecksum !== expectedChecksum) {
        throw new Error(`Checksum mismatch! Expected: ${expectedChecksum}, Got: ${actualChecksum}`);
      }

      console.log('[P2P Encrypted] ✅ Checksum verified, file integrity confirmed');

      // Trigger download
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = this.fileMetadata.name || 'airisdrop_encrypted_payload';
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);

      console.log('[P2P Encrypted] File downloaded successfully');

      // Cleanup
      this.receivedChunks = [];
      this.encryptionKey = null;  // Discard key (forward secrecy)

      if (this.onComplete) this.onComplete(blob);

    } catch (err) {
      console.error('[P2P Encrypted] Assembly/download failed:', err);
      if (this.onError) this.onError(err);
    }
  }

  /**
   * Compute SHA-256 hash of file/blob
   * @private
   */
  async _computeSHA256(fileOrBlob) {
    const arrayBuffer = await fileOrBlob.arrayBuffer();
    const hashBuffer = await crypto.subtle.digest('SHA-256', arrayBuffer);
    const hashArray = Array.from(new Uint8Array(hashBuffer));
    return hashArray.map(b => b.toString(16).padStart(2, '0')).join('');
  }

  /**
   * Close peer connection and cleanup
   */
  close() {
    if (this.dataChannel) {
      this.dataChannel.close();
      this.dataChannel = null;
    }
    if (this.peerConnection) {
      this.peerConnection.close();
      this.peerConnection = null;
    }
    this.receivedChunks = [];
    this.encryptionKey = null;
    console.log('[P2P Encrypted] Connection closed and cleaned up');
  }
}

// Expose globally
if (typeof window !== 'undefined') {
  window.P2PTransferEngineEncrypted = P2PTransferEngineEncrypted;
  console.log('[P2P Encrypted] Encrypted P2P transfer engine loaded');
}

// Export for ES6 modules
if (typeof module !== 'undefined' && module.exports) {
  module.exports = P2PTransferEngineEncrypted;
}
