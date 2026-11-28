// WebSocket connection with automatic reconnect (PARTS B.6: back within 3 s
// after the server restarts, without a page reload).

/**
 * createNet({url, onMessage, onStatus})
 *   onMessage(msg)   parsed JSON from the server
 *   onStatus(status) "connecting" | "open" | "closed"
 * Returns {send(obj), close(), get open}.
 */
export function createNet({ url, onMessage, onStatus = () => {}, WebSocketImpl = globalThis.WebSocket }) {
  let ws = null;
  let closed = false;
  let retry = 250;
  let timer = null;

  function connect() {
    onStatus("connecting");
    try {
      ws = new WebSocketImpl(url);
    } catch {
      schedule();
      return;
    }
    ws.onopen = () => {
      retry = 250;
      onStatus("open");
    };
    ws.onmessage = (ev) => {
      let msg;
      try {
        msg = JSON.parse(ev.data);
      } catch {
        return;
      }
      onMessage(msg);
    };
    ws.onclose = () => {
      onStatus("closed");
      schedule();
    };
    ws.onerror = () => {
      try {
        ws.close();
      } catch {}
    };
  }

  function schedule() {
    if (closed || timer) return;
    timer = setTimeout(() => {
      timer = null;
      connect();
    }, retry);
    retry = Math.min(retry * 2, 1000); // stays well under the 3 s budget
  }

  connect();
  return {
    send(obj) {
      if (ws && ws.readyState === 1) ws.send(JSON.stringify(obj));
    },
    close() {
      closed = true;
      clearTimeout(timer);
      ws?.close();
    },
    get open() {
      return !!ws && ws.readyState === 1;
    },
  };
}
