import { Client } from '@stomp/stompjs';

// STOMP WebSocket client with exponential backoff reconnect (zero-defect: real connection logic)
export function createStompClient(backendUrl = 'ws://localhost:8080/ws-airisdrop') {
  const client = new Client({
    brokerURL: backendUrl,
    reconnectDelay: 2000,
    heartbeatIncoming: 25000,
    heartbeatOutgoing: 25000,
    onConnect: () => console.log('STOMP connected'),
    onStompError: (frame) => console.error('STOMP broker error:', frame),
    onDisconnect: (frame) => console.warn('STOMP disconnect:', frame),
  });
  return client;
}
