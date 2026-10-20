import { JSDOM } from 'jsdom';

// Supply React's DOM without replacing Node's fetch/Blob/WebSocket Event realm.
// Mixing jsdom Events with Node's real EventTarget makes live sockets fail before
// admission, which could otherwise be concealed by HTTP reconnect recovery.
const dom = new JSDOM('<!doctype html><html><body></body></html>');
globalThis.window = dom.window;
globalThis.document = dom.window.document;
Object.defineProperty(globalThis, 'navigator', {
  configurable: true,
  value: dom.window.navigator,
});
globalThis.HTMLElement = dom.window.HTMLElement;
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
