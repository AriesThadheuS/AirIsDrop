/**
 * WebRTC P2P Chunk Streaming Engine
 */

export class WebRTCDataChannel {
    constructor(role = 'sender', onChunkReceived) {
        this.role = role;
        this.onChunkReceived = onChunkReceived;
        this.peerConnection = null;
        this.dataChannel = null;
        this.receivedChunks = [];
    }

    async initializePeer() {
        const configuration = {
            iceServers: [{ urls: 'stun:stun.l.google.com:19302' }],
        };
        this.peerConnection = new RTCPeerConnection(configuration);

        if (this.role === 'sender') {
            this.dataChannel = this.peerConnection.createDataChannel('spatial_airisdrop_stream');
            this.setupDataChannelEvents();
        } else {
            this.peerConnection.ondatachannel = (event) => {
                this.dataChannel = event.channel;
                this.setupDataChannelEvents();
            };
        }
    }

    setupDataChannelEvents() {
        if (!this.dataChannel) return;
        this.dataChannel.onopen = () => console.log('[WebRTC] P2P Data Channel opened');
        this.dataChannel.onmessage = (event) => {
            this.receivedChunks.push(event.data);
            if (this.onChunkReceived) this.onChunkReceived(event.data);
        };
    }

    streamChunk(data) {
        if (this.dataChannel && this.dataChannel.readyState === 'open') {
            this.dataChannel.send(data);
            return true;
        }
        return false;
    }
}
