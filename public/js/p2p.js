function getAuthHeader() {
  const token = localStorage.getItem('airisdrop_token');
  return token ? { 'Authorization': `Bearer ${token}` } : {};
}
const API_BASE_P2P = (typeof window._API_BASE !== 'undefined' && window._API_BASE)
  ? window._API_BASE
  : window.location.origin;
class P2PTransferEngine {
  constructor() {
    this.peerConnection = null;
    this.dataChannel = null;
    this.receivedChunks = [];
    this.rtcConfig = { iceServers: [{ urls: 'stun:stun.l.google.com:19302' }] };
  }
  async initSender(file, sessionId) {
    this.peerConnection = new RTCPeerConnection(this.rtcConfig);
    this.dataChannel = this.peerConnection.createDataChannel('fileTransfer');
    this.dataChannel.binaryType = 'arraybuffer';
    this.dataChannel.onopen = () => this.sendFileInChunks(file);
    const offer = await this.peerConnection.createOffer();
    await this.peerConnection.setLocalDescription(offer);
    await fetch(`${window.location.origin}/api/p2p/signal`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...getAuthHeader() },
      body: JSON.stringify({ sessionId, sdp: offer })
    });
  }
  async sendFileInChunks(file) {
    const CHUNK_SIZE = 16384;
    const reader = new FileReader();
    let offset = 0;
    reader.onload = async (e) => {
      this.dataChannel.send(e.target.result);
      offset += e.target.result.byteLength;
      if (offset < file.size) {
        const slice = file.slice(offset, offset + CHUNK_SIZE);
        reader.readAsArrayBuffer(slice);
      } else {
        const arrayBuffer = await file.arrayBuffer();
        const hashBuffer = await crypto.subtle.digest('SHA-256', arrayBuffer);
        const hashHex = Array.from(new Uint8Array(hashBuffer)).map(b => b.toString(16).padStart(2, '0')).join('');
        this.dataChannel.send(JSON.stringify({ type: 'END', checksum: hashHex }));
      }
    };
    const slice = file.slice(offset, offset + CHUNK_SIZE);
    reader.readAsArrayBuffer(slice);
  }
  async initReceiver(sessionId) {
    this.peerConnection = new RTCPeerConnection(this.rtcConfig);
    this.peerConnection.ondatachannel = (event) => {
      this.dataChannel = event.channel; this.dataChannel.binaryType = 'arraybuffer';
      this.dataChannel.onmessage = (e) => {
        if (typeof e.data === 'string') {
          const meta = JSON.parse(e.data);
          if (meta.type === 'END') this.assembleAndDownload(meta.checksum);
        } else { this.receivedChunks.push(e.data); }
      };
    };
  }
  async assembleAndDownload(expectedChecksum) {
    const blob = new Blob(this.receivedChunks);
    const arrayBuffer = await blob.arrayBuffer();
    const hashBuffer = await crypto.subtle.digest('SHA-256', arrayBuffer);
    const actualChecksum = Array.from(new Uint8Array(hashBuffer)).map(b => b.toString(16).padStart(2, '0')).join('');
    if (actualChecksum !== expectedChecksum) { alert('SHA-256 mismatch'); return; }
    const url = URL.createObjectURL(blob); const a = document.createElement('a');
    a.href = url; a.download = 'airisdrop_received_payload'; document.body.appendChild(a); a.click(); a.remove();
  }
}
