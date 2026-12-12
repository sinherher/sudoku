export class WsClient {
  constructor({ onStatus, onMessage, getHelloPayload }) {
    this.onStatus = onStatus;
    this.onMessage = onMessage;
    this.getHelloPayload = getHelloPayload;
    this.ws = null;
    this.backoffMs = 500;
    this.reconnectTimer = null;
    this.stopped = false;
  }

  connect() {
    this.stopped = false;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }

    const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const basePath = window.location.pathname.replace(/\/index\.html$/, '').replace(/\/+$/, '');
    const url = `${proto}//${window.location.host}${basePath}/ws`;
    this.onStatus('connecting');

    const socket = new WebSocket(url);
    this.ws = socket;

    socket.addEventListener('open', () => {
      this.backoffMs = 500;
      this.onStatus('online');
      const hello = this.getHelloPayload();
      this.send({ type: 'hello', ...hello });
    });

    socket.addEventListener('message', (event) => {
      let data;
      try {
        data = JSON.parse(event.data);
      } catch {
        return;
      }
      this.onMessage(data);
    });

    socket.addEventListener('close', () => {
      if (this.ws === socket) {
        this.ws = null;
      }
      this.onStatus('offline');
      if (!this.stopped) {
        const delay = this.backoffMs;
        this.backoffMs = Math.min(4000, Math.round(this.backoffMs * 1.5));
        this.reconnectTimer = setTimeout(() => this.connect(), delay);
      }
    });

    socket.addEventListener('error', () => {
      // close event handles reconnect
    });
  }

  send(payload) {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(payload));
      return true;
    }
    return false;
  }

  close() {
    this.stopped = true;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.ws) {
      this.ws.close();
      this.ws = null;
    }
  }
}
