/**
 Extensions that read or write to web pages utilize a content script. The content script
 contains JavaScript that executes in the contexts of a page that has been loaded into
 the browser. Content scripts read and modify the DOM of web pages the browser visits.
 https://developer.chrome.com/docs/extensions/mv3/architecture-overview/#contentScripts
 */
import { DomEventName } from '@shared/inpage-types';
import { CONTENT_SCRIPT_PORT, MESSAGE_SOURCE } from '@shared/message-types';

// HACK -- Cat21: the notice on pages that talk to real Leather.
import { installLeatherNotice } from './leather-notice';

let backgroundPort: any;

// Connection to background script - fires onConnect event in background script
// and establishes two-way communication
function connect() {
  backgroundPort = chrome.runtime.connect({ name: CONTENT_SCRIPT_PORT });
  backgroundPort.onDisconnect.addListener(connect);
}

connect();

// HACK -- Cat21: the browser closes the port of a page it keeps for the way back, and the page
// hears nothing of it. Without a new one, no request of the page is heard once it is shown again.
// Only the browser's own event counts, not one of the page.
window.addEventListener('pageshow', event => {
  if (event.isTrusted && event.persisted) connect();
});

// Sends message to background script that an event has fired
function sendMessageToBackground(message: { source: typeof MESSAGE_SOURCE }) {
  backgroundPort.postMessage(message);
}

// Receives message from background script to execute in browser
chrome.runtime.onMessage.addListener((message: { jsonrpc?: string }) => {
  if (message.jsonrpc === '2.0') {
    window.postMessage(message, window.location.origin);
  }
});

document.addEventListener(DomEventName.request, (event: any) => {
  sendMessageToBackground({ source: MESSAGE_SOURCE, ...event.detail });
});

function addLeatherToPage() {
  const inpage = document.createElement('script');
  inpage.src = chrome.runtime.getURL('inpage.js');
  inpage.id = 'leather-provider';
  document.body.appendChild(inpage);
}

// Don't block thread to add Leather to page
requestAnimationFrame(() => addLeatherToPage());

/* HACK -- Cat21: a page asking real Leather gets a notice that the CAT-21
   wallet gives way to it (`leather-notice.ts`). The top frame only: the
   content script runs in every frame, the notice belongs to the page. */
if (window.top === window) installLeatherNotice(document, chrome.storage.local);
