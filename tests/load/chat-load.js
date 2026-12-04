// Load and stress scenario for the critical Discordia paths, through Gateway only.
//
// Three scenarios share one run:
//   chat        One virtual user is a pair of accounts in their own server. It
//               registers both, creates the server, joins the second account by
//               invitation, opens one WebSocket per account and then sends,
//               receives and reads channel history until the stages end.
//   login       Virtual users that sign in with a password again and again, paced
//               under the Gateway limit of 10 logins per minute per client address.
//   edge_limit  One virtual user that signs in back to back until Gateway answers
//               429, so the run records the login limit instead of assuming it.
//
// Gateway limits requests per client address, so scripts/run-load-test.sh gives
// every virtual user its own source address (k6 --local-ips). The limits stay in
// force for each simulated client exactly as they are configured; a 429 on a
// paced request is counted in rate_limited_responses and fails the run.
//
// Cross-instance delivery: Kong balances WebSocket handshakes round-robin over the
// two Communications processes and runs one worker in the test stack. Each pair
// therefore opens its two sockets back to back in a private time slot, before any
// other request reaches that upstream, which places sender and receiver on
// different processes. The protocol does not tell a client which process serves
// it, so the runner proves the placement from RabbitMQ: a channel with exactly two
// subscribed sockets has two bindings only when they sit on different processes.
//
// Frames and routes follow docs/contracts/realtime-gateway-v1.md, the channel
// messaging walkthrough and the existing probes under scripts/support.

import { check, sleep } from 'k6';
import exec from 'k6/execution';
import http from 'k6/http';
import { Counter, Gauge, Rate, Trend } from 'k6/metrics';
import { WebSocket } from 'k6/websockets';

const HTTP_URL = __ENV.GATEWAY_HTTP_URL || 'http://gateway:8000';
const WS_URL = `${HTTP_URL.replace(/^http/, 'ws')}/ws`;
const PASSWORD = __ENV.LOAD_ACCOUNT_PASSWORD || 'Load test password 123';
const PAIRS = Number(__ENV.LOAD_PAIRS || 4);
const SOURCE_IPS = Number(__ENV.LOAD_SOURCE_IPS || 0);
const ABORT_ON_FAIL = __ENV.LOAD_ABORT_ON_FAIL === '1';

// "seconds:messages per second per pair:login virtual users", comma separated.
const STAGES = (__ENV.LOAD_STAGES || '20:1:2').split(',').map((text, index) => {
  const [seconds, rate, logins] = text.split(':').map(Number);
  return { name: `s${index + 1}`, ms: seconds * 1000, rate, logins };
});
const STAGES_MS = STAGES.reduce((total, stage) => total + stage.ms, 0);
const MAX_LOGIN_VUS = Math.max(...STAGES.map((stage) => stage.logins));

const PREP_STAGGER_MS = Number(__ENV.LOAD_PREP_STAGGER_MS || 250);
const PREP_WINDOW_MS = PAIRS * PREP_STAGGER_MS + Number(__ENV.LOAD_PREP_MARGIN_SECONDS || 15) * 1000;
const CONNECT_SLOT_MS = Number(__ENV.LOAD_CONNECT_SLOT_MS || 500);
// The margin lets the runner finish its broker check before the measured stages.
const MESSAGING_OFFSET_MS = PREP_WINDOW_MS + PAIRS * CONNECT_SLOT_MS + 10000;
const HISTORY_INTERVAL_MS = Number(__ENV.LOAD_HISTORY_INTERVAL_SECONDS || 2) * 1000;
const LOGIN_INTERVAL_MS = Number(__ENV.LOAD_LOGIN_INTERVAL_SECONDS || 10) * 1000;
const DELIVERY_TIMEOUT_MS = Number(__ENV.LOAD_DELIVERY_TIMEOUT_MS || 5000);
const EDGE_LIMIT_ATTEMPTS = 21; // Two full one-minute windows of 10 plus one.

const LIMITS = {
  loginP95: Number(__ENV.LOAD_LOGIN_P95_MS || 1500),
  historyP95: Number(__ENV.LOAD_HISTORY_P95_MS || 500),
  ackP95: Number(__ENV.LOAD_ACK_P95_MS || 500),
  deliveryP95: Number(__ENV.LOAD_DELIVERY_P95_MS || 500),
  errorRate: Number(__ENV.LOAD_ERROR_RATE || 0.01),
};

const wsConnect = new Trend('ws_connect_duration', true);
const wsAck = new Trend('ws_send_ack_duration', true);
const wsCross = new Trend('ws_delivery_cross_instance_duration', true);
const wsSame = new Trend('ws_delivery_same_instance_duration', true);
const wsSent = new Counter('ws_messages_sent');
const wsDelivered = new Counter('ws_messages_delivered');
const wsLost = new Rate('ws_delivery_lost');
const wsErrorFrames = new Counter('ws_error_frames');
const wsUnexpectedCloses = new Counter('ws_unexpected_closes');
const setupFailures = new Counter('chat_setup_failures');
const rateLimited = new Counter('rate_limited_responses');
const edgeAllowed = new Counter('edge_login_limit_allowed');
const edgeRejected = new Counter('edge_login_limit_rejected');
const edgeHeader = new Gauge('edge_login_limit_header');

// Per-stage thresholds make every stage a row in the exported summary and let a
// stress run stop at the first stage that breaks a limit. The first stage is the
// warm-up: its first requests pay for cold caches and lazy connections, so it
// and the whole-run figures that contain it are judged but never stop the run.
function buildThresholds() {
  let gate = (expression) => [expression];
  const thresholds = {
    chat_setup_failures: ['count==0'],
    // Reported, not gated: a rejected send is already a lost delivery below.
    ws_error_frames: ['count>=0'],
    ws_unexpected_closes: ['count==0'],
    rate_limited_responses: ['count==0'],
    edge_login_limit_rejected: ['count>0'],
    edge_login_limit_header: ['value==10'],
    ws_connect_duration: ['p(95)>=0'],
    ws_delivery_same_instance_duration: ['p(95)>=0'],
    'http_req_duration{endpoint:register}': ['p(95)>=0'],
    'http_req_failed{endpoint:register}': [`rate<${LIMITS.errorRate}`],
  };
  for (const scope of ['', ...STAGES.map((stage) => `stage:${stage.name}`)]) {
    const of = (endpoint) => `{${[`endpoint:${endpoint}`, scope].filter(Boolean).join(',')}}`;
    const ws = scope ? `{${scope}}` : '';
    if (ABORT_ON_FAIL && scope && scope !== `stage:${STAGES[0].name}`) {
      gate = (expression) => [{ threshold: expression, abortOnFail: true }];
    }
    thresholds[`http_req_duration${of('login')}`] = gate(`p(95)<${LIMITS.loginP95}`);
    thresholds[`http_req_failed${of('login')}`] = gate(`rate<${LIMITS.errorRate}`);
    thresholds[`http_reqs${of('login')}`] = ['count>=0'];
    thresholds[`http_req_duration${of('history')}`] = gate(`p(95)<${LIMITS.historyP95}`);
    thresholds[`http_req_failed${of('history')}`] = gate(`rate<${LIMITS.errorRate}`);
    thresholds[`http_reqs${of('history')}`] = ['count>=0'];
    thresholds[`ws_send_ack_duration${ws}`] = gate(`p(95)<${LIMITS.ackP95}`);
    thresholds[`ws_delivery_cross_instance_duration${ws}`] = gate(`p(95)<${LIMITS.deliveryP95}`);
    thresholds[`ws_delivery_lost${ws}`] = gate(`rate<${LIMITS.errorRate}`);
    thresholds[`ws_messages_sent${ws}`] = ['count>=0'];
    thresholds[`ws_messages_delivered${ws}`] = ['count>=0'];
  }
  return thresholds;
}

function loginStages() {
  // Step to each target, then hold it, so a stage measures one steady level.
  return STAGES.flatMap((stage) => [
    { duration: '1s', target: stage.logins },
    { duration: `${stage.ms / 1000 - 1}s`, target: stage.logins },
  ]);
}

export const options = {
  summaryTrendStats: ['count', 'avg', 'min', 'med', 'p(90)', 'p(95)', 'p(99)', 'max'],
  thresholds: buildThresholds(),
  scenarios: {
    chat: {
      executor: 'per-vu-iterations',
      exec: 'chat',
      vus: PAIRS,
      iterations: 1,
      maxDuration: `${Math.ceil((MESSAGING_OFFSET_MS + STAGES_MS + DELIVERY_TIMEOUT_MS) / 1000) + 30}s`,
    },
    login: {
      executor: 'ramping-vus',
      exec: 'login',
      startTime: `${MESSAGING_OFFSET_MS / 1000}s`,
      startVUs: 0,
      stages: loginStages(),
      gracefulRampDown: '5s',
      gracefulStop: '5s',
    },
    edge_limit: {
      executor: 'per-vu-iterations',
      exec: 'edgeLimit',
      startTime: `${(MESSAGING_OFFSET_MS + STAGES_MS) / 1000 + 2}s`,
      vus: 1,
      iterations: 1,
      maxDuration: '60s',
    },
  },
};

export function setup() {
  const needed = PAIRS + MAX_LOGIN_VUS;
  if (SOURCE_IPS > 0 && needed > SOURCE_IPS) {
    exec.test.abort(`${needed} virtual users need ${needed} source addresses, ${SOURCE_IPS} given`);
  }
  // Access tokens live 900 seconds and the chat accounts never renew theirs.
  if (MESSAGING_OFFSET_MS + STAGES_MS + DELIVERY_TIMEOUT_MS > 840000) {
    exec.test.abort('The run would outlive the 900-second access token; shorten the stages');
  }
  return { t0: Date.now(), run: Date.now().toString(36) };
}

function uuid() {
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (char) => {
    const value = Math.floor(Math.random() * 16);
    return (char === 'x' ? value : (value % 4) + 8).toString(16);
  });
}

function sleepUntil(timestamp) {
  const wait = timestamp - Date.now();
  if (wait > 0) sleep(wait / 1000);
}

function jitter(ms) {
  return ms * (0.75 + Math.random() * 0.5);
}

function stageAt(data) {
  let elapsed = Date.now() - (data.t0 + MESSAGING_OFFSET_MS);
  if (elapsed < 0) return null;
  for (const stage of STAGES) {
    if (elapsed < stage.ms) return stage;
    elapsed -= stage.ms;
  }
  return null;
}

// The probe provokes its 429 on purpose; every other 429 means the pacing failed.
function countLimited(response, endpoint) {
  if (response.status === 429 && endpoint !== 'login_limit_probe') {
    rateLimited.add(1, { endpoint });
  }
}

function request(method, path, body, token, tags, callback) {
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  const params = { headers, tags: { ...tags, name: tags.endpoint }, timeout: '15s' };
  if (callback) params.responseCallback = callback;
  const payload = body === null ? null : JSON.stringify(body);
  const response = http.request(method, HTTP_URL + path, payload, params);
  countLimited(response, tags.endpoint);
  return response;
}

function register(email) {
  const body = { email, password: PASSWORD, display_name: 'Load', refresh_token_delivery: 'body' };
  const response = request('POST', '/api/v1/users', body, null, { endpoint: 'register' });
  if (!check(response, { 'registered': (r) => r.status === 201 })) return null;
  return { email, token: response.json('access_token') };
}

function passwordLogin(email, tags, callback) {
  const body = { email, password: PASSWORD, refresh_token_delivery: 'body' };
  return request('POST', '/api/v1/users/sessions', body, null, tags, callback);
}

// Everything a pair needs before its sockets, through the public routes the
// clients use: two accounts, one server with its default text channel, one
// invitation and its redemption.
function preparePair(data, index) {
  const sender = register(`load-${data.run}-${index}-a@example.com`);
  const receiver = register(`load-${data.run}-${index}-b@example.com`);
  if (!sender || !receiver) return null;
  const tags = { endpoint: 'seed' };
  const created = request(
    'POST', '/api/v1/servers', { name: `Load ${index}`, request_id: uuid() }, sender.token, tags,
  );
  if (created.status !== 201) return null;
  const serverId = created.json('server.id');
  const channel = created.json('channels').find((item) => item.kind === 'text');
  const invitation = request('POST', `/api/v1/servers/${serverId}/invitations`, {}, sender.token, tags);
  if (invitation.status !== 201) return null;
  const token = decodeURIComponent(/[#&]token=([^&]+)/.exec(invitation.json('invite_url'))[1]);
  const joined = request('POST', '/api/v1/servers/invitations/redeem', { token }, receiver.token, tags);
  if (joined.status !== 201) return null;
  return { sender, receiver, serverId, channelId: channel.id };
}

function openSocket(session, account, onFrame) {
  const started = Date.now();
  const socket = new WebSocket(WS_URL, null, {
    headers: { Authorization: `Bearer ${account.token}` },
  });
  socket.onmessage = (event) => {
    const frame = JSON.parse(event.data);
    if (frame.type === 'connected') wsConnect.add(Date.now() - started);
    if (frame.type === 'error') {
      wsErrorFrames.add(1);
      // The code and server text name the failing step; identifiers are dropped.
      const text = String(frame.message).replace(/[0-9a-f]{8}-[0-9a-f-]{27}/g, '<id>');
      console.warn(`error frame: ${frame.code} (${text.slice(0, 100)})`);
    }
    onFrame(frame);
  };
  socket.onclose = () => {
    if (!session.closing) {
      wsUnexpectedCloses.add(1);
      finish(session);
    }
  };
  return socket;
}

function subscribe(socket, channelId) {
  socket.send(JSON.stringify({ type: 'subscribe', channel_id: channelId }));
}

function onSenderFrame(session, frame) {
  if (frame.type === 'connected') {
    // The receiver handshake follows the sender's immediately: see the header.
    session.receiver = openSocket(session, session.pair.receiver, (f) => onReceiverFrame(session, f));
  } else if (frame.type === 'subscribed') {
    session.subscribed += 1;
  } else if (frame.type === 'message_ack') {
    const sent = session.pending.get(frame.client_message_id);
    if (sent) wsAck.add(Date.now() - sent.at, { stage: sent.stage });
  } else if (frame.type === 'message_created') {
    const id = frame.message.client_message_id;
    const sent = session.pending.get(id);
    if (!sent) return;
    wsSame.add(Date.now() - sent.at, { stage: sent.stage });
    sent.echoed = true;
    if (sent.delivered) session.pending.delete(id);
  }
}

function onReceiverFrame(session, frame) {
  if (frame.type === 'connected') {
    subscribe(session.sender, session.pair.channelId);
    subscribe(session.receiver, session.pair.channelId);
  } else if (frame.type === 'subscribed') {
    session.subscribed += 1;
  } else if (frame.type === 'message_created') {
    const id = frame.message.client_message_id;
    const sent = session.pending.get(id);
    if (!sent || sent.delivered) return;
    sent.delivered = true;
    if (sent.echoed) session.pending.delete(id);
    wsCross.add(Date.now() - sent.at, { stage: sent.stage });
    wsDelivered.add(1, { stage: sent.stage });
    wsLost.add(false, { stage: sent.stage });
  }
}

function sendLoop(session, data) {
  const stage = stageAt(data);
  if (session.closing) return;
  if (!stage) {
    // Give the last messages their full delivery window before closing.
    setTimeout(() => finish(session), DELIVERY_TIMEOUT_MS + 500);
    return;
  }
  const id = uuid();
  session.pending.set(id, { at: Date.now(), stage: stage.name });
  session.sender.send(JSON.stringify({
    type: 'send_message',
    server_id: session.pair.serverId,
    channel_id: session.pair.channelId,
    client_message_id: id,
    content: `Load test message ${id} with the length of an ordinary chat line.`,
  }));
  wsSent.add(1, { stage: stage.name });
  setTimeout(() => sendLoop(session, data), jitter(1000 / stage.rate));
}

function historyLoop(session, data) {
  const stage = stageAt(data);
  if (session.closing || !stage) return;
  const tags = { endpoint: 'history', name: 'history', stage: stage.name };
  const headers = { Authorization: `Bearer ${session.pair.receiver.token}` };
  http.asyncRequest(
    'GET', `${HTTP_URL}/api/v1/messages/channels/${session.pair.channelId}?limit=50`, null,
    { headers, tags, timeout: '15s' },
  ).then((response) => {
    countLimited(response, 'history');
    check(response, { 'history read': (r) => r.status === 200 && Array.isArray(r.json('items')) });
  });
  setTimeout(() => historyLoop(session, data), jitter(HISTORY_INTERVAL_MS));
}

function sweepLost(session, everything) {
  const now = Date.now();
  for (const [id, sent] of session.pending) {
    if (everything || now - sent.at > DELIVERY_TIMEOUT_MS) {
      session.pending.delete(id);
      if (!sent.delivered) wsLost.add(true, { stage: sent.stage });
    }
  }
}

function finish(session) {
  if (session.closing) return;
  session.closing = true;
  clearInterval(session.sweeper);
  sweepLost(session, true);
  for (const socket of [session.sender, session.receiver]) {
    if (socket) socket.close();
  }
}

function runPair(pair, data) {
  const session = { pair, pending: new Map(), subscribed: 0, closing: false };
  session.sender = openSocket(session, pair.sender, (frame) => onSenderFrame(session, frame));
  session.sweeper = setInterval(() => sweepLost(session, false), 1000);
  setTimeout(() => {
    if (session.subscribed !== 2) {
      setupFailures.add(1);
      finish(session);
      return;
    }
    setTimeout(() => sendLoop(session, data), Math.random() * 1000);
    setTimeout(() => historyLoop(session, data), Math.random() * HISTORY_INTERVAL_MS);
  }, Math.max(0, data.t0 + MESSAGING_OFFSET_MS - Date.now()));
}

export function chat(data) {
  const index = exec.scenario.iterationInTest;
  sleepUntil(data.t0 + index * PREP_STAGGER_MS);
  const pair = preparePair(data, index);
  const slot = data.t0 + PREP_WINDOW_MS + index * CONNECT_SLOT_MS;
  // A pair that missed its slot would connect among other handshakes and could
  // land both sockets on one process, so it is counted as a failure instead.
  if (!pair || Date.now() > slot) {
    setupFailures.add(1);
    return;
  }
  sleepUntil(slot);
  runPair(pair, data);
}

let loginAccount = null;

export function login(data) {
  if (!loginAccount) {
    loginAccount = register(`load-${data.run}-login-${exec.vu.idInTest}@example.com`);
    if (!loginAccount) {
      sleep(5);
      return;
    }
  }
  const stage = stageAt(data);
  if (stage) {
    const response = passwordLogin(loginAccount.email, { endpoint: 'login', stage: stage.name });
    check(response, { 'signed in': (r) => r.status < 300 && Boolean(r.json('access_token')) });
  }
  sleep(jitter(LOGIN_INTERVAL_MS) / 1000);
}

export function edgeLimit(data) {
  const account = register(`load-${data.run}-edge@example.com`);
  if (!account) return;
  const expected = http.expectedStatuses({ min: 200, max: 299 }, 429);
  for (let attempt = 0; attempt < EDGE_LIMIT_ATTEMPTS; attempt += 1) {
    const response = passwordLogin(account.email, { endpoint: 'login_limit_probe' }, expected);
    if (response.status === 429) {
      edgeRejected.add(1);
    } else {
      edgeAllowed.add(1);
      edgeHeader.add(Number(response.headers['Ratelimit-Limit']));
    }
  }
}
