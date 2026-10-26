/**
 * AirIsDrop - P2P WebRTC & Ultrasonic Acoustic FSK Signaling
 * Handles peer-to-peer file transfer, ultrasonic handshake, and signaling
 */

// P2P State
const P2PState = {
    localStream: null,
    peerConnection: null,
    dataChannel: null,
    signalingSocket: null,
    ultrasonicContext: null,
    ultrasonicAnalyser: null,
    isListening: false,
    currentSession: null,
    pendingChunks: new Map(),
    receivedChunks: new Map()
};

// WebRTC Configuration
const RTC_CONFIG = {
    iceServers: [
        { urls: 'stun:stun.l.google.com:19302' },
        { urls: 'stun:stun1.l.google.com:19302' },
        { urls: 'stun:stun2.l.google.com:19302' }
    ],
    iceCandidatePoolSize: 10
};

// Data Channel Configuration
const DATA_CHANNEL_OPTIONS = {
    ordered: true,
    maxRetransmits: 3
};

// Ultrasonic FSK Configuration
const ULTRASONIC_CONFIG = {
    sampleRate: 48000,
    fftSize: 4096,
    frequencyRange: { min: 18500, max: 20000 },
    symbolRate: 100, // symbols per second
    frequencies: {
        '0': 18500,
        '1': 18750,
        'start': 19000,
        'end': 19250,
        'ack': 19500,
        'nak': 19750
    }
};

// Initialize P2P module
async function initP2P() {
    console.log('Initializing P2P module...');
    
    // Request microphone permission for ultrasonic
    try {
        const stream = await navigator.mediaDevices.getUserMedia({
            audio: {
                echoCancellation: false,
                noiseSuppression: false,
                autoGainControl: false,
                sampleRate: ULTRASONIC_CONFIG.sampleRate
            }
        });
        
        setupUltrasonicAudio(stream);
        console.log('Microphone access granted for ultrasonic');
    } catch (error) {
        console.warn('Microphone access denied:', error);
    }
    
    // Connect to signaling server
    connectSignaling();
}

// Setup ultrasonic audio processing
function setupUltrasonicAudio(stream) {
    P2PState.ultrasonicContext = new (window.AudioContext || window.webkitAudioContext)({
        sampleRate: ULTRASONIC_CONFIG.sampleRate
    });
    
    const source = P2PState.ultrasonicContext.createMediaStreamSource(stream);
    P2PState.ultrasonicAnalyser = P2PState.ultrasonicContext.createAnalyser();
    P2PState.ultrasonicAnalyser.fftSize = ULTRASONIC_CONFIG.fftSize;
    P2PState.ultrasonicAnalyser.smoothingTimeConstant = 0.1;
    
    source.connect(P2PState.ultrasonicAnalyser);
    
    // Start listening loop
    startUltrasonicListening();
}

// Start ultrasonic FSK listening
function startUltrasonicListening() {
    if (P2PState.isListening) return;
    P2PState.isListening = true;
    
    const bufferLength = P2PState.ultrasonicAnalyser.frequencyBinCount;
    const dataArray = new Uint8Array(bufferLength);
    
    function analyze() {
        if (!P2PState.isListening) return;
        
        P2PState.ultrasonicAnalyser.getByteFrequencyData(dataArray);
        
        // Detect frequencies in ultrasonic range
        const detected = detectUltrasonicFrequencies(dataArray);
        
        if (detected.length > 0) {
            handleUltrasonicSignal(detected);
        }
        
        requestAnimationFrame(analyze);
    }
    
    analyze();
}

function detectUltrasonicFrequencies(dataArray) {
    const detected = [];
    const nyquist = ULTRASONIC_CONFIG.sampleRate / 2;
    const binWidth = nyquist / (ULTRASONIC_CONFIG.fftSize / 2);
    
    const minBin = Math.floor(ULTRASONIC_CONFIG.frequencyRange.min / binWidth);
    const maxBin = Math.floor(ULTRASONIC_CONFIG.frequencyRange.max / binWidth);
    
    for (let i = minBin; i <= maxBin; i++) {
        const magnitude = dataArray[i];
        const frequency = i * binWidth;
        
        // Threshold for detection (adjust based on noise floor)
        if (magnitude > 50) {
            detected.push({ frequency, magnitude });
        }
    }
    
    return detected;
}

function handleUltrasonicSignal(detected) {
    // Map detected frequencies to symbols
    for (const { frequency, magnitude } of detected) {
        const symbol = frequencyToSymbol(frequency);
        if (symbol) {
            console.log(`Ultrasonic symbol detected: ${symbol} (${frequency.toFixed(0)}Hz, mag: ${magnitude})`);
            processUltrasonicSymbol(symbol);
        }
    }
}

function frequencyToSymbol(frequency) {
    const freqs = ULTRASONIC_CONFIG.frequencies;
    const tolerance = 100; // Hz tolerance
    
    for (const [symbol, freq] of Object.entries(freqs)) {
        if (Math.abs(frequency - freq) < tolerance) {
            return symbol;
        }
    }
    return null;
}

function processUltrasonicSymbol(symbol) {
    // Handle different ultrasonic symbols
    switch (symbol) {
        case 'start':
            // Sender initiating handshake
            onUltrasonicHandshakeStart();
            break;
        case 'ack':
            // Receiver acknowledged
            onUltrasonicAck();
            break;
        case 'nak':
            // Receiver negative ack
            onUltrasonicNak();
            break;
        default:
            // Data bits (0/1) - part of PIN or session data
            onUltrasonicDataBit(symbol);
    }
}

function onUltrasonicHandshakeStart() {
    console.log('Ultrasonic handshake started by sender');
    // Show PIN modal or auto-accept if biometrics match
    showPinModal('Ultrasonic handshake detected');
}

function onUltrasonicAck() {
    console.log('Ultrasonic ACK received');
}

function onUltrasonicNak() {
    console.log('Ultrasonic NAK received');
}

function onUltrasonicDataBit(bit) {
    // Accumulate bits for PIN/session data
    if (!P2PState.ultrasonicBuffer) P2PState.ultrasonicBuffer = '';
    P2PState.ultrasonicBuffer += bit;
    
    if (P2PState.ultrasonicBuffer.length === 20) { // 6-digit PIN ~ 20 bits
        const pin = bitsToPin(P2PState.ultrasonicBuffer);
        console.log(`Ultrasonic PIN received: ${pin}`);
        P2PState.ultrasonicBuffer = '';
        onPinReceived(pin);
    }
}

function bitsToPin(bits) {
    // Simple conversion - in reality would use proper FSK decoding
    return bits.slice(0, 6).replace(/0/g, '1').replace(/1/g, '2'); // placeholder
}

function onPinReceived(pin) {
    // Auto-fill PIN and initiate WebRTC connection
    const pinInput = document.getElementById('pin-input');
    if (pinInput) {
        pinInput.value = pin;
    }
    initiateWebRTCConnection(pin);
}

// Transmit ultrasonic signal (sender side)
async function transmitUltrasonic(data) {
    if (!P2PState.ultrasonicContext) {
        const stream = await navigator.mediaDevices.getUserMedia({
            audio: { sampleRate: ULTRASONIC_CONFIG.sampleRate }
        });
        setupUltrasonicAudio(stream);
    }
    
    const oscillator = P2PState.ultrasonicContext.createOscillator();
    const gainNode = P2PState.ultrasonicContext.createGain();
    
    oscillator.connect(gainNode);
    gainNode.connect(P2PState.ultrasonicContext.destination);
    
    // Transmit start symbol
    oscillator.frequency.value = ULTRASONIC_CONFIG.frequencies.start;
    oscillator.start();
    await sleep(100);
    oscillator.stop();
    
    // Transmit data bits
    for (const bit of data) {
        const freq = ULTRASONIC_CONFIG.frequencies[bit] || ULTRASONIC_CONFIG.frequencies['0'];
        oscillator.frequency.value = freq;
        oscillator.start();
        await sleep(10); // 100 symbols/sec = 10ms per symbol
        oscillator.stop();
    }
    
    // Transmit end symbol
    oscillator.frequency.value = ULTRASONIC_CONFIG.frequencies.end;
    oscillator.start();
    await sleep(100);
    oscillator.stop();
}

function sleep(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
}

// Signaling server connection
function connectSignaling() {
    const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const wsUrl = `${protocol}//${window.location.host}/api/p2p/signaling`;
    
    try {
        P2PState.signalingSocket = new WebSocket(wsUrl);
        
        P2PState.signalingSocket.onopen = () => {
            console.log('Signaling server connected');
            // Register this peer
            P2PState.signalingSocket.send(JSON.stringify({
                type: 'register',
                peerId: generatePeerId(),
                userId: AppState.user?.uid
            }));
        };
        
        P2PState.signalingSocket.onmessage = (event) => {
            const message = JSON.parse(event.data);
            handleSignalingMessage(message);
        };
        
        P2PState.signalingSocket.onclose = () => {
            console.log('Signaling server disconnected, reconnecting...');
            setTimeout(connectSignaling, 5000);
        };
        
        P2PState.signalingSocket.onerror = (error) => {
            console.error('Signaling error:', error);
        };
    } catch (error) {
        console.error('Failed to connect to signaling:', error);
        // Fallback to HTTP polling
        startPollingSignaling();
    }
}

function startPollingSignaling() {
    // Fallback: poll REST endpoint for nearby sessions
    setInterval(async () => {
        try {
            const response = await fetch('/api/p2p/nearby-sessions', {
                headers: { 'Authorization': `Bearer ${Auth.getAuthToken?.() || ''}` }
            });
            const data = await response.json();
            if (data.sessions?.length > 0) {
                handleNearbySessions(data.sessions);
            }
        } catch (error) {
            console.debug('Polling failed:', error);
        }
    }, 3000);
}

function handleSignalingMessage(message) {
    switch (message.type) {
        case 'offer':
            handleOffer(message);
            break;
        case 'answer':
            handleAnswer(message);
            break;
        case 'ice-candidate':
            handleIceCandidate(message);
            break;
        case 'session-staged':
            onSessionStaged(message);
            break;
        case 'peer-connected':
            onPeerConnected(message);
            break;
    }
}

async function handleOffer(message) {
    const pc = createPeerConnection();
    
    await pc.setRemoteDescription(new RTCSessionDescription(message.offer));
    
    const answer = await pc.createAnswer();
    await pc.setLocalDescription(answer);
    
    sendSignaling({
        type: 'answer',
        targetId: message.from,
        answer
    });
}

async function handleAnswer(message) {
    if (P2PState.peerConnection) {
        await P2PState.peerConnection.setRemoteDescription(
            new RTCSessionDescription(message.answer)
        );
    }
}

async function handleIceCandidate(message) {
    if (P2PState.peerConnection && message.candidate) {
        await P2PState.peerConnection.addIceCandidate(
            new RTCIceCandidate(message.candidate)
        );
    }
}

function createPeerConnection() {
    const pc = new RTCPeerConnection(RTC_CONFIG);
    P2PState.peerConnection = pc;
    
    pc.onicecandidate = (event) => {
        if (event.candidate) {
            sendSignaling({
                type: 'ice-candidate',
                targetId: P2PState.currentSession?.peerId,
                candidate: event.candidate
            });
        }
    };
    
    pc.ondatachannel = (event) => {
        setupDataChannel(event.channel);
    };
    
    pc.onconnectionstatechange = () => {
        console.log('Connection state:', pc.connectionState);
        if (pc.connectionState === 'connected') {
            onP2PConnected();
        } else if (pc.connectionState === 'failed' || pc.connectionState === 'disconnected') {
            onP2PDisconnected();
        }
    };
    
    return pc;
}

function setupDataChannel(channel) {
    P2PState.dataChannel = channel;
    
    channel.onopen = () => {
        console.log('Data channel opened');
        onDataChannelOpen();
    };
    
    channel.onclose = () => {
        console.log('Data channel closed');
        onDataChannelClose();
    };
    
    channel.onerror = (error) => {
        console.error('Data channel error:', error);
    };
    
    channel.onmessage = (event) => {
        handleDataChannelMessage(event.data);
    };
}

function createDataChannel() {
    if (!P2PState.peerConnection) return;
    
    const channel = P2PState.peerConnection.createDataChannel('fileTransfer', DATA_CHANNEL_OPTIONS);
    setupDataChannel(channel);
    return channel;
}

function handleDataChannelMessage(data) {
    // Handle chunked file/text transfer
    if (data instanceof ArrayBuffer) {
        handleChunkedData(new Uint8Array(data));
    } else if (typeof data === 'string') {
        const message = JSON.parse(data);
        handleControlMessage(message);
    }
}

function handleChunkedData(chunk) {
    // Reassemble file from chunks
    const chunkIndex = chunk[0] | (chunk[1] << 8) | (chunk[2] << 16) | (chunk[3] << 24);
    const totalChunks = chunk[4] | (chunk[5] << 8) | (chunk[6] << 16) | (chunk[7] << 24);
    const chunkData = chunk.slice(8);
    
    P2PState.receivedChunks.set(chunkIndex, chunkData);
    
    // Update progress
    updateTransferProgress(P2PState.receivedChunks.size, totalChunks);
    
    // Check if complete
    if (P2PState.receivedChunks.size >= totalChunks) {
        reassembleFile();
    }
}

function reassembleFile() {
    const totalChunks = Array.from(P2PState.receivedChunks.keys()).reduce((a, b) => Math.max(a, b), 0) + 1;
    const chunks = [];
    
    for (let i = 0; i < totalChunks; i++) {
        chunks.push(P2PState.receivedChunks.get(i));
    }
    
    const fileData = new Uint8Array(chunks.reduce((sum, c) => sum + c.length, 0));
    let offset = 0;
    for (const chunk of chunks) {
        fileData.set(chunk, offset);
        offset += chunk.length;
    }
    
    // Trigger download
    const blob = new Blob([fileData]);
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = P2PState.currentSession?.fileName || 'received-file';
    a.click();
    URL.revokeObjectURL(url);
    
    console.log('File transfer complete');
    showError('Transfer complete! File downloaded.');
    
    // Cleanup
    P2PState.receivedChunks.clear();
}

function handleControlMessage(message) {
    switch (message.type) {
        case 'file-meta':
            P2PState.currentSession = { ...P2PState.currentSession, ...message };
            console.log('File metadata received:', message);
            break;
        case 'text-data':
            // Handle text transfer
            showReceivedText(message.content);
            break;
    }
}

// Stage a P2P session (sender)
async function stageSession(fileData, fileName, pin) {
    const token = Auth.getAuthToken?.();
    
    try {
        const response = await fetch('/api/p2p/stage', {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'Authorization': `Bearer ${token}`
            },
            body: JSON.stringify({
                fileName,
                fileSize: fileData.byteLength,
                pin,
                mimeType: 'application/octet-stream'
            })
        });
        
        const data = await response.json();
        
        if (data.success) {
            P2PState.currentSession = {
                sessionId: data.sessionId,
                fileName,
                fileSize: fileData.byteLength,
                pin
            };
            
            // Start WebRTC listener for incoming connections
            startWebRTCListener();
            
            // Transmit ultrasonic beacon
            await transmitUltrasonic(pinToBits(pin));
            
            return data;
        }
        
        throw new Error(data.message || 'Failed to stage session');
    } catch (error) {
        console.error('Stage session error:', error);
        throw error;
    }
}

function pinToBits(pin) {
    // Convert 6-digit PIN to bit string for ultrasonic transmission
    return pin.split('').map(d => parseInt(d).toString(2).padStart(4, '0')).join('');
}

async function startWebRTCListener() {
    // Create peer connection for incoming connections
    const pc = createPeerConnection();
    createDataChannel();
    
    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);
    
    // Send offer via signaling
    sendSignaling({
        type: 'offer',
        targetId: 'broadcast',
        offer
    });
}

function sendSignaling(message) {
    if (P2PState.signalingSocket?.readyState === WebSocket.OPEN) {
        P2PState.signalingSocket.send(JSON.stringify(message));
    }
}

// Send file via data channel
async function sendFile(file) {
    if (!P2PState.dataChannel || P2PState.dataChannel.readyState !== 'open') {
        throw new Error('Data channel not open');
    }
    
    // Send file metadata first
    P2PState.dataChannel.send(JSON.stringify({
        type: 'file-meta',
        fileName: file.name,
        fileSize: file.size,
        mimeType: file.type
    }));
    
    // Chunk and send file
    const chunkSize = 64 * 1024; // 64KB chunks
    const arrayBuffer = await file.arrayBuffer();
    const totalChunks = Math.ceil(arrayBuffer.byteLength / chunkSize);
    
    for (let i = 0; i < totalChunks; i++) {
        const start = i * chunkSize;
        const end = Math.min(start + chunkSize, arrayBuffer.byteLength);
        const chunk = new Uint8Array(arrayBuffer.slice(start, end));
        
        // Prepend chunk index and total chunks (8 bytes header)
        const header = new Uint8Array(8);
        header[0] = i & 0xFF;
        header[1] = (i >> 8) & 0xFF;
        header[2] = (i >> 16) & 0xFF;
        header[3] = (i >> 24) & 0xFF;
        header[4] = totalChunks & 0xFF;
        header[5] = (totalChunks >> 8) & 0xFF;
        header[6] = (totalChunks >> 16) & 0xFF;
        header[7] = (totalChunks >> 24) & 0xFF;
        
        const packet = new Uint8Array(header.length + chunk.length);
        packet.set(header);
        packet.set(chunk, header.length);
        
        P2PState.dataChannel.send(packet.buffer);
        
        // Small delay to prevent buffer overflow
        await sleep(1);
        
        updateTransferProgress(i + 1, totalChunks);
    }
    
    console.log('File sent complete');
}

// Send text via data channel
function sendText(text) {
    if (!P2PState.dataChannel || P2PState.dataChannel.readyState !== 'open') {
        throw new Error('Data channel not open');
    }
    
    P2PState.dataChannel.send(JSON.stringify({
        type: 'text-data',
        content: text
    }));
}

// UI callbacks (to be implemented by pages)
function showPinModal(message) {
    console.log('Show PIN modal:', message);
    // Dispatch event for UI to handle
    window.dispatchEvent(new CustomEvent('p2pPinDetected', { detail: { message } }));
}

function updateTransferProgress(current, total) {
    const percent = Math.round((current / total) * 100);
    window.dispatchEvent(new CustomEvent('p2pProgress', { detail: { current, total, percent } }));
}

function showReceivedText(text) {
    window.dispatchEvent(new CustomEvent('p2pTextReceived', { detail: { text } }));
}

function onP2PConnected() {
    window.dispatchEvent(new CustomEvent('p2pConnected'));
}

function onP2PDisconnected() {
    window.dispatchEvent(new CustomEvent('p2pDisconnected'));
}

function onDataChannelOpen() {
    window.dispatchEvent(new CustomEvent('p2pDataChannelOpen'));
}

function onDataChannelClose() {
    window.dispatchEvent(new CustomEvent('p2pDataChannelClose'));
}

function generatePeerId() {
    return 'peer_' + Math.random().toString(36).substr(2, 9);
}

function handleNearbySessions(sessions) {
    window.dispatchEvent(new CustomEvent('p2pNearbySessions', { detail: { sessions } }));
}

function onSessionStaged(message) {
    window.dispatchEvent(new CustomEvent('p2pSessionStaged', { detail: message }));
}

function onPeerConnected(message) {
    window.dispatchEvent(new CustomEvent('p2pPeerConnected', { detail: message }));
}

// Cleanup
function cleanupP2P() {
    P2PState.isListening = false;
    
    if (P2PState.dataChannel) {
        P2PState.dataChannel.close();
    }
    
    if (P2PState.peerConnection) {
        P2PState.peerConnection.close();
    }
    
    if (P2PState.signalingSocket) {
        P2PState.signalingSocket.close();
    }
    
    if (P2PState.ultrasonicContext) {
        P2PState.ultrasonicContext.close();
    }
    
    P2PState.peerConnection = null;
    P2PState.dataChannel = null;
    P2PState.signalingSocket = null;
    P2PState.currentSession = null;
}

// Export
window.P2P = {
    initP2P,
    stageSession,
    sendFile,
    sendText,
    startUltrasonicListening,
    transmitUltrasonic,
    cleanupP2P,
    getState: () => P2PState
};

// Auto-initialize
document.addEventListener('DOMContentLoaded', () => {
    initP2P();
});

// Cleanup on page unload
window.addEventListener('beforeunload', cleanupP2P);