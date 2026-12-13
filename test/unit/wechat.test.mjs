// Unit tests for the WeChat gateway (v0.2.38):
// the iLink HTTP client (src/main/channels/wechat-ilink.ts), the adapter
// (src/main/channels/wechat.ts: QR login, monitor loop, dedup, reconnect,
// stale-token handling), the allowlist store tables (src/main/store.ts),
// the allowlist-first inbound router (src/main/channels/router.ts), and
// the wechat_send tool (src/main/tools/channels.ts).
// Run: npm run build && npm run test:unit
// All code, comments, log messages and docs in this project are English only.

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  ILINK_BASE_URL,
  buildBaseInfo,
  buildClientVersion,
  classifyFetchError,
  fetchQrCode,
  getUpdates,
  parseWeixinJson,
  pollQrStatus,
  randomWechatUin,
  sanitizeBotAgent,
  sendTextMessage,
} from '../../dist/main/channels/wechat-ilink.js';
import { WeChatAdapter, normalizeWeixinMessage } from '../../dist/main/channels/wechat.js';
import { createChannelRouter, CHANNEL_NON_TEXT_REPLY, CHANNEL_TURN_FAILED_REPLY } from '../../dist/main/channels/router.js';
import { createChannelTools } from '../../dist/main/tools/channels.js';
import {
  deleteChannelAccount,
  deleteChannelSender,
  getChannelAccount,
  getChannelSender,
  initDb,
  listChannelSenders,
  saveChannelAccount,
  setChannelSenderStatus,
  upsertChannelSender,
} from '../../dist/main/store.js';

// ---- Fake fetch -----------------------------------------------------------
// Resolves with {status, body}, throws an Error, or hangs until the
// request's AbortSignal fires (HANG) — a hanging long-poll that aborts
// cleanly, like a real fetch does.
const HANG = Symbol('hang');

function fakeFetch(responder) {
  return (url, init) =>
    new Promise((resolve, reject) => {
      const signal = init?.signal;
      if (signal?.aborted) {
        reject(Object.assign(new Error('aborted'), { name: 'AbortError' }));
        return;
      }
      const onAbort = () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' }));
      signal?.addEventListener('abort', onAbort, { once: true });
      Promise.resolve()
        .then(() => responder(String(url), init))
        .then((result) => {
          if (result === HANG) return; // stays pending until abort
          signal?.removeEventListener('abort', onAbort);
          if (result instanceof Error) throw result;
          resolve({
            ok: result.status >= 200 && result.status < 300,
            status: result.status,
            text: async () => JSON.stringify(result.body),
          });
        })
        .catch((e) => {
          signal?.removeEventListener('abort', onAbort);
          reject(e);
        });
    });
}

function jsonResponse(body, status = 200) {
  return { status, body };
}

/** One text message from a sender, in wire shape. */
function wireTextMessage(overrides = {}) {
  return {
    message_id: '1000000000000000001',
    from_user_id: 'sender-1',
    to_user_id: 'owner-1',
    create_time_ms: 1700000000000,
    message_type: 1,
    message_state: 2,
    item_list: [{ type: 1, text_item: { text: 'hello there' } }],
    ...overrides,
  };
}

/** Minimal adapter deps with in-memory token/account/sync-buf stores. */
function makeAdapterDeps(fetchFn, extra = {}) {
  const state = { token: null, account: null, syncBuf: '' };
  return {
    deps: {
      getToken: () => state.token,
      setToken: (t) => {
        state.token = t;
      },
      deleteToken: () => {
        state.token = null;
      },
      getAccount: () => state.account,
      saveAccount: (a) => {
        state.account = { ...a };
      },
      deleteAccount: () => {
        state.account = null;
      },
      getSyncBuf: () => state.syncBuf,
      saveSyncBuf: (b) => {
        state.syncBuf = b;
      },
      channelVersion: '0.2.38',
      fetchFn,
      now: () => 1_000_000,
      // Yield to the timer queue (setTimeout 0), never a bare microtask
      // resolve: the adapter's loops sleep between polls, and a
      // microtask-only sleep would spin forever without letting the
      // test's own timers (or a verify-code submit) run.
      sleep: async () => {
        await new Promise((r) => setTimeout(r, 0));
      },
      log: () => {},
      ...extra,
    },
    state,
  };
}

function waitFor(fn, label, timeoutMs = 5000) {
  const started = Date.now();
  return new Promise((resolve, reject) => {
    const tick = () => {
      let ok = false;
      try {
        ok = fn();
      } catch {
        ok = false;
      }
      if (ok) {
        resolve();
        return;
      }
      if (Date.now() - started > timeoutMs) {
        reject(new Error(`timed out waiting for: ${label}`));
        return;
      }
      setTimeout(tick, 5);
    };
    tick();
  });
}

// ---- iLink client ---------------------------------------------------------

test('buildClientVersion encodes 0x00MMNNPP', () => {
  assert.equal(buildClientVersion('0.2.38'), 0x00000226);
  assert.equal(buildClientVersion('2.0.38'), 0x00020026);
  assert.equal(buildClientVersion('1.0.0'), 0x00010000);
  assert.equal(buildClientVersion('0.0.0'), 0);
});

test('sanitizeBotAgent falls back to OpenBuddy and keeps valid tokens', () => {
  assert.equal(sanitizeBotAgent(undefined), 'OpenBuddy');
  assert.equal(sanitizeBotAgent(''), 'OpenBuddy');
  assert.equal(sanitizeBotAgent('OpenBuddy/0.2.38'), 'OpenBuddy/0.2.38');
  assert.equal(sanitizeBotAgent('not a token'), 'OpenBuddy');
});

test('buildBaseInfo carries the channel version and bot agent', () => {
  assert.deepEqual(buildBaseInfo('0.2.38'), { channel_version: '0.2.38', bot_agent: 'OpenBuddy' });
  assert.deepEqual(buildBaseInfo('0.2.38', 'MyApp/1.0'), { channel_version: '0.2.38', bot_agent: 'MyApp/1.0' });
});

test('randomWechatUin is deterministic with injected bytes', () => {
  const uin = randomWechatUin(() => Buffer.from([0x00, 0x00, 0x00, 0x2a]));
  assert.equal(uin, Buffer.from('42', 'utf-8').toString('base64'));
});

test('classifyFetchError names dns, tcp, tls and timeout', () => {
  assert.equal(classifyFetchError(Object.assign(new Error('x'), { name: 'AbortError' })).type, 'timeout');
  assert.equal(classifyFetchError(new Error('getaddrinfo ENOTFOUND ilinkai.weixin.qq.com')).type, 'dns');
  assert.equal(classifyFetchError(Object.assign(new Error('x'), { cause: { code: 'ENOTFOUND' } })).type, 'dns');
  assert.equal(classifyFetchError(Object.assign(new Error('x'), { cause: { code: 'ECONNREFUSED' } })).type, 'tcp');
  assert.equal(classifyFetchError(Object.assign(new Error('x'), { cause: { code: 'CERT_HAS_EXPIRED' } })).type, 'tls');
  assert.equal(classifyFetchError(new Error('boom')).type, 'unknown');
});

test('parseWeixinJson quotes uint64 ids without touching text', () => {
  const parsed = parseWeixinJson(
    '{"message_id": 1000000000000000001, "text": "id 1000000000000000001 inside text", "msg_id": 9007199254740993}',
  );
  assert.equal(parsed.message_id, '1000000000000000001');
  assert.equal(parsed.msg_id, '9007199254740993');
  assert.equal(parsed.text, 'id 1000000000000000001 inside text');
});

test('fetchQrCode posts bot_type=3 and local_token_list', async () => {
  const seen = [];
  const fetchFn = fakeFetch((url, init) => {
    seen.push({ url, init });
    return jsonResponse({ qrcode: 'qr-1', qrcode_img_content: 'https://example.invalid/login?x=1' });
  });
  const res = await fetchQrCode({ channelVersion: '0.2.38', fetchFn }, { localTokenList: ['tok-old'] });
  assert.equal(res.qrcode, 'qr-1');
  assert.equal(res.qrcode_img_content, 'https://example.invalid/login?x=1');
  assert.equal(seen.length, 1);
  assert.ok(seen[0].url.startsWith(`${ILINK_BASE_URL}/ilink/bot/get_bot_qrcode?bot_type=3`));
  assert.deepEqual(JSON.parse(seen[0].init.body), { local_token_list: ['tok-old'] });
  assert.equal(seen[0].init.headers['iLink-App-Id'], 'bot');
  assert.equal(seen[0].init.headers['iLink-App-ClientVersion'], String(0x00000226));
  assert.equal(seen[0].init.headers['Content-Type'], 'application/json');
});

test('pollQrStatus maps statuses and treats network errors as wait', async () => {
  const okFetch = fakeFetch(() => jsonResponse({ status: 'scaned' }));
  assert.deepEqual(await pollQrStatus({ channelVersion: '0.2.38', fetchFn: okFetch }, { qrcode: 'qr-1' }), {
    status: 'scaned',
  });
  const abortFetch = fakeFetch(() => {
    throw Object.assign(new Error('aborted'), { name: 'AbortError' });
  });
  assert.deepEqual(await pollQrStatus({ channelVersion: '0.2.38', fetchFn: abortFetch }, { qrcode: 'qr-1' }), {
    status: 'wait',
  });
  const downFetch = fakeFetch(() => {
    throw new Error('socket hang up');
  });
  assert.deepEqual(await pollQrStatus({ channelVersion: '0.2.38', fetchFn: downFetch }, { qrcode: 'qr-1' }), {
    status: 'wait',
  });
  const verifyFetch = fakeFetch((url) => {
    assert.ok(url.includes('verify_code=123456'));
    return jsonResponse({ status: 'confirmed', bot_token: 'tok', ilink_bot_id: 'bot-1' });
  });
  const confirmed = await pollQrStatus(
    { channelVersion: '0.2.38', fetchFn: verifyFetch },
    { qrcode: 'qr-1', verifyCode: '123456' },
  );
  assert.equal(confirmed.status, 'confirmed');
  assert.equal(confirmed.ilink_bot_id, 'bot-1');
});

test('getUpdates posts the sync buffer and base_info, returns messages', async () => {
  const seen = [];
  const fetchFn = fakeFetch((url, init) => {
    seen.push({ url, init });
    return jsonResponse({ ret: 0, msgs: [wireTextMessage()], get_updates_buf: 'buf-2' });
  });
  const resp = await getUpdates(
    { channelVersion: '0.2.38', fetchFn },
    { baseUrl: ILINK_BASE_URL, token: 'tok', getUpdatesBuf: 'buf-1' },
  );
  assert.equal(resp.ret, 0);
  assert.equal(resp.msgs.length, 1);
  assert.equal(resp.get_updates_buf, 'buf-2');
  assert.ok(seen[0].url.endsWith('/ilink/bot/getupdates'));
  const body = JSON.parse(seen[0].init.body);
  assert.equal(body.get_updates_buf, 'buf-1');
  assert.equal(body.base_info.channel_version, '0.2.38');
  assert.equal(seen[0].init.headers.Authorization, 'Bearer tok');
  assert.equal(seen[0].init.headers.AuthorizationType, 'ilink_bot_token');
});

test('getUpdates returns an empty response on AbortError', async () => {
  const fetchFn = fakeFetch(() => {
    throw Object.assign(new Error('aborted'), { name: 'AbortError' });
  });
  const resp = await getUpdates(
    { channelVersion: '0.2.38', fetchFn },
    { baseUrl: ILINK_BASE_URL, token: 'tok', getUpdatesBuf: '' },
  );
  assert.deepEqual(resp, { ret: 0, msgs: [], get_updates_buf: '' });
});

test('sendTextMessage posts the bot message shape', async () => {
  const seen = [];
  const fetchFn = fakeFetch((url, init) => {
    seen.push({ url, init });
    return jsonResponse({ message_id: '2000000000000000002', ret: 0 });
  });
  const res = await sendTextMessage(
    { channelVersion: '0.2.38', fetchFn },
    { baseUrl: ILINK_BASE_URL, token: 'tok', to: 'sender-1', text: 'hi there', contextToken: 'ctx-1' },
  );
  assert.equal(res.serverMessageId, '2000000000000000002');
  assert.ok(res.messageId.startsWith('openbuddy-weixin-'));
  assert.ok(seen[0].url.endsWith('/ilink/bot/sendmessage'));
  const body = JSON.parse(seen[0].init.body);
  assert.equal(body.msg.from_user_id, '');
  assert.equal(body.msg.to_user_id, 'sender-1');
  assert.equal(body.msg.message_type, 2);
  assert.equal(body.msg.message_state, 2);
  assert.deepEqual(body.msg.item_list, [{ type: 1, text_item: { text: 'hi there' } }]);
  assert.equal(body.msg.context_token, 'ctx-1');
});

// ---- normalizeWeixinMessage ------------------------------------------------

test('normalizeWeixinMessage joins text items and skips groups, own and bot messages', () => {
  const text = normalizeWeixinMessage(wireTextMessage(), 'owner-1');
  assert.ok(text);
  assert.equal(text.kind, 'text');
  assert.equal(text.text, 'hello there');
  assert.equal(text.fromId, 'sender-1');
  assert.equal(text.id, '1000000000000000001');
  // Group chat: ignored in v1.
  assert.equal(normalizeWeixinMessage(wireTextMessage({ group_id: 'g-1' }), 'owner-1'), null);
  // Bot's own message: ignored.
  assert.equal(normalizeWeixinMessage(wireTextMessage({ message_type: 2 }), 'owner-1'), null);
  // Owner's own id (sent from another device): ignored.
  assert.equal(normalizeWeixinMessage(wireTextMessage({ from_user_id: 'owner-1' }), 'owner-1'), null);
  // No content at all: ignored.
  assert.equal(normalizeWeixinMessage(wireTextMessage({ item_list: [] }), 'owner-1'), null);
  // Image only: kind image, no text.
  const image = normalizeWeixinMessage(
    wireTextMessage({ item_list: [{ type: 2, image_item: { url: 'https://example.invalid/x.jpg' } }] }),
    'owner-1',
  );
  assert.ok(image);
  assert.equal(image.kind, 'image');
  assert.equal(image.text, '');
  // Voice only: kind other.
  const voice = normalizeWeixinMessage(wireTextMessage({ item_list: [{ type: 3, voice_item: { text: 'hi' } }] }), 'owner-1');
  assert.ok(voice);
  assert.equal(voice.kind, 'other');
});

// ---- Adapter: login flow ----------------------------------------------------

test('adapter login: QR -> scanned -> confirmed saves token and account, then connects', async () => {
  const statuses = [];
  let pollCalls = 0;
  const fetchFn = fakeFetch((url) => {
    if (url.includes('get_bot_qrcode')) return jsonResponse({ qrcode: 'qr-1', qrcode_img_content: 'https://example.invalid/qr1' });
    if (url.includes('get_qrcode_status')) {
      pollCalls += 1;
      if (pollCalls === 1) return jsonResponse({ status: 'wait' });
      if (pollCalls === 2) return jsonResponse({ status: 'scaned' });
      return jsonResponse({
        status: 'confirmed',
        bot_token: 'tok-new',
        ilink_bot_id: 'bot-9',
        ilink_user_id: 'owner-9',
        baseurl: ILINK_BASE_URL,
      });
    }
    if (url.includes('notifystart')) return jsonResponse({});
    if (url.includes('getupdates')) return HANG;
    return jsonResponse({});
  });
  const { deps, state } = makeAdapterDeps(fetchFn);
  const adapter = new WeChatAdapter(deps);
  adapter.onStatus((s) => statuses.push(s.status));
  const login = await adapter.startLogin();
  assert.equal(login.qrUrl, 'https://example.invalid/qr1');
  assert.equal(adapter.getLoginState().phase, 'waiting');
  assert.equal(adapter.getStatus().status, 'qr-waiting');
  await waitFor(() => adapter.getLoginState().phase === 'connected', 'login reaches connected');
  assert.equal(state.token, 'tok-new');
  assert.equal(state.account.accountId, 'bot-9');
  assert.equal(state.account.userId, 'owner-9');
  assert.equal(adapter.getStatus().status, 'connected');
  assert.ok(statuses.includes('scanning'));
  await adapter.stop();
  assert.equal(adapter.getStatus().status, 'off');
});

test('adapter login: verify-code path waits for the code, then confirms', async () => {
  let pollCalls = 0;
  const fetchFn = fakeFetch((url) => {
    if (url.includes('get_bot_qrcode')) return jsonResponse({ qrcode: 'qr-1', qrcode_img_content: 'https://example.invalid/qr1' });
    if (url.includes('get_qrcode_status')) {
      pollCalls += 1;
      if (pollCalls === 1) return jsonResponse({ status: 'need_verifycode' });
      assert.ok(url.includes('verify_code=654321'));
      return jsonResponse({ status: 'confirmed', bot_token: 'tok-v', ilink_bot_id: 'bot-v', ilink_user_id: 'owner-v' });
    }
    if (url.includes('notifystart')) return jsonResponse({});
    if (url.includes('getupdates')) return HANG;
    return jsonResponse({});
  });
  const { deps, state } = makeAdapterDeps(fetchFn);
  const adapter = new WeChatAdapter(deps);
  await adapter.startLogin();
  await waitFor(() => adapter.getLoginState().phase === 'verify-needed', 'login asks for a verify code');
  assert.equal(adapter.submitVerifyCode(''), false);
  assert.equal(adapter.submitVerifyCode('654321'), true);
  await waitFor(() => adapter.getLoginState().phase === 'connected', 'login confirms after the code');
  assert.equal(state.token, 'tok-v');
  await adapter.stop();
});

test('adapter login: expired QR refreshes, then gives up after 3 refreshes', async () => {
  let qrCalls = 0;
  const fetchFn = fakeFetch((url) => {
    if (url.includes('get_bot_qrcode')) {
      qrCalls += 1;
      return jsonResponse({ qrcode: `qr-${qrCalls}`, qrcode_img_content: `https://example.invalid/qr${qrCalls}` });
    }
    if (url.includes('get_qrcode_status')) return jsonResponse({ status: 'expired' });
    return jsonResponse({});
  });
  const { deps } = makeAdapterDeps(fetchFn);
  const adapter = new WeChatAdapter(deps);
  await adapter.startLogin();
  await waitFor(() => adapter.getLoginState().phase === 'error', 'login errors after repeated expiry');
  assert.equal(qrCalls, 4); // initial QR + 3 refreshes
  assert.equal(adapter.getStatus().status, 'error');
  await adapter.stop();
});

test('adapter login: already connected returns early when connected', async () => {
  const fetchFn = fakeFetch((url) => {
    if (url.includes('notifystart')) return jsonResponse({});
    if (url.includes('getupdates')) return HANG;
    return jsonResponse({});
  });
  const { deps, state } = makeAdapterDeps(fetchFn);
  state.token = 'tok-old';
  state.account = { accountId: 'bot-1', userId: 'owner-1', baseUrl: ILINK_BASE_URL };
  const adapter = new WeChatAdapter(deps);
  await adapter.start();
  await waitFor(() => adapter.getStatus().status === 'connected', 'adapter connects with a saved login');
  const again = await adapter.startLogin();
  assert.equal(again.alreadyConnected, true);
  await adapter.stop();
});

// ---- Adapter: monitor loop --------------------------------------------------

test('adapter monitor delivers one text message and dedups the same id', async () => {
  const received = [];
  let updateCalls = 0;
  const fetchFn = fakeFetch((url) => {
    if (url.includes('notifystart')) return jsonResponse({});
    if (url.includes('getupdates')) {
      updateCalls += 1;
      if (updateCalls === 1) {
        return jsonResponse({ ret: 0, msgs: [wireTextMessage()], get_updates_buf: 'buf-2' });
      }
      if (updateCalls === 2) {
        // Same message id again: must not be delivered twice.
        return jsonResponse({ ret: 0, msgs: [wireTextMessage()], get_updates_buf: 'buf-3' });
      }
      return HANG;
    }
    return jsonResponse({});
  });
  const { deps, state } = makeAdapterDeps(fetchFn);
  state.token = 'tok';
  state.account = { accountId: 'bot-1', userId: 'owner-1', baseUrl: ILINK_BASE_URL };
  const adapter = new WeChatAdapter(deps);
  adapter.onMessage((m) => received.push(m));
  await adapter.start();
  await waitFor(() => received.length === 1, 'one message delivered');
  assert.equal(received[0].kind, 'text');
  assert.equal(received[0].text, 'hello there');
  assert.equal(received[0].accountId, 'bot-1');
  assert.equal(state.syncBuf, 'buf-3');
  // Let the loop run a little longer: the duplicate must stay undelivered.
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(received.length, 1);
  assert.ok(updateCalls >= 2);
  await adapter.stop();
});

test('adapter monitor: network failures reconnect, stale token errors out', async () => {
  const statuses = [];
  let updateCalls = 0;
  const fetchFn = fakeFetch((url) => {
    if (url.includes('notifystart')) return jsonResponse({});
    if (url.includes('getupdates')) {
      updateCalls += 1;
      if (updateCalls <= 3) throw new Error('socket hang up');
      if (updateCalls === 4) return jsonResponse({ ret: 0, msgs: [], get_updates_buf: 'buf-9' });
      return jsonResponse({ ret: -14, errcode: -14, errmsg: 'session expired' });
    }
    return jsonResponse({});
  });
  const { deps, state } = makeAdapterDeps(fetchFn);
  state.token = 'tok';
  state.account = { accountId: 'bot-1', userId: 'owner-1', baseUrl: ILINK_BASE_URL };
  const adapter = new WeChatAdapter(deps);
  adapter.onStatus((s) => statuses.push(s.status));
  await adapter.start();
  await waitFor(() => statuses.includes('reconnecting'), 'adapter reports reconnecting after 3 failures');
  await waitFor(() => adapter.getStatus().status === 'error', 'stale token ends in error');
  assert.ok(statuses.includes('connected'));
  await adapter.stop();
});

test('adapter sendText requires a connection and posts the message', async () => {
  const sent = [];
  const fetchFn = fakeFetch((url, init) => {
    if (url.includes('notifystart')) return jsonResponse({});
    if (url.includes('getupdates')) return HANG;
    if (url.includes('sendmessage')) {
      sent.push(JSON.parse(init.body));
      return jsonResponse({ message_id: '2000000000000000002', ret: 0 });
    }
    return jsonResponse({});
  });
  const { deps, state } = makeAdapterDeps(fetchFn);
  const adapter = new WeChatAdapter(deps);
  // Not connected: refused.
  assert.deepEqual(await adapter.sendText('sender-1', 'hi'), {
    ok: false,
    error: 'WeChat is not connected. Scan the QR code in Settings → WeChat first.',
  });
  state.token = 'tok';
  state.account = { accountId: 'bot-1', userId: 'owner-1', baseUrl: ILINK_BASE_URL };
  await adapter.start();
  await waitFor(() => adapter.getStatus().status === 'connected', 'adapter connects for sending');
  const res = await adapter.sendText('sender-1', 'hello back');
  assert.equal(res.ok, true);
  assert.equal(res.messageId, '2000000000000000002');
  assert.equal(sent.length, 1);
  assert.equal(sent[0].msg.to_user_id, 'sender-1');
  await adapter.stop();
  // After logout the login is gone: refused again.
  await adapter.logout();
  assert.equal(state.token, null);
  assert.equal(state.account, null);
  assert.equal((await adapter.sendText('sender-1', 'hi')).ok, false);
});

// ---- Allowlist store ---------------------------------------------------------

test('channel store: account and allowlist round-trip', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'openbuddy-wechat-test-'));
  initDb(dir);
  assert.equal(getChannelAccount('wechat'), undefined);
  const saved = saveChannelAccount({
    channel: 'wechat',
    accountId: 'bot-1',
    userId: 'owner-1',
    baseUrl: ILINK_BASE_URL,
    displayName: '',
    status: 'connected',
  });
  assert.equal(saved.accountId, 'bot-1');
  assert.equal(getChannelAccount('wechat')?.userId, 'owner-1');
  // Owner auto-approved on login (the saveAccount path in main.ts).
  const owner = upsertChannelSender('wechat', 'bot-1', 'owner-1', 'You (owner)', 'approved');
  assert.equal(owner.status, 'approved');
  // Unknown sender starts pending.
  const stranger = upsertChannelSender('wechat', 'bot-1', 'sender-9', 'Stranger');
  assert.equal(stranger.status, 'pending');
  // Re-upserting keeps the existing status.
  assert.equal(upsertChannelSender('wechat', 'bot-1', 'sender-9', 'Stranger').status, 'pending');
  assert.equal(listChannelSenders('wechat', 'bot-1').length, 2);
  setChannelSenderStatus('wechat', 'bot-1', 'sender-9', 'approved');
  assert.equal(getChannelSender('wechat', 'bot-1', 'sender-9')?.status, 'approved');
  setChannelSenderStatus('wechat', 'bot-1', 'sender-9', 'blocked');
  assert.equal(getChannelSender('wechat', 'bot-1', 'sender-9')?.status, 'blocked');
  deleteChannelSender('wechat', 'bot-1', 'sender-9');
  assert.equal(getChannelSender('wechat', 'bot-1', 'sender-9'), undefined);
  deleteChannelAccount('wechat', 'bot-1');
  assert.equal(getChannelAccount('wechat'), undefined);
  assert.deepEqual(listChannelSenders('wechat', 'bot-1'), []);
});

// ---- Router ------------------------------------------------------------------

function makeRouterDeps(overrides = {}) {
  const senders = new Map();
  const sent = [];
  const chats = new Map();
  const deps = {
    getAccount: () => ({ accountId: 'bot-1' }),
    getSenderStatus: (accountId, senderId) => senders.get(senderId),
    addPendingSender: (accountId, senderId, senderName) => {
      senders.set(senderId, 'pending');
    },
    notifyPendingSender: () => {},
    getOrCreateChatId: (senderId, senderName) => {
      if (!chats.has(senderId)) chats.set(senderId, `chat-${senderId}`);
      return chats.get(senderId);
    },
    runTurn: async () => {},
    getLatestAssistantReply: () => 'the answer',
    sendText: async (toId, text) => {
      sent.push({ toId, text });
      return { ok: true };
    },
    log: () => {},
    ...overrides,
  };
  return { deps, senders, sent, chats };
}

function channelMessage(overrides = {}) {
  return {
    id: 'm-1',
    channel: 'wechat',
    accountId: 'bot-1',
    fromId: 'sender-1',
    fromName: 'Sender One',
    text: 'what time is it?',
    kind: 'text',
    ts: 1700000000000,
    ...overrides,
  };
}

test('router: approved sender gets a turn and the reply goes back', async () => {
  const { deps, senders, sent } = makeRouterDeps();
  senders.set('sender-1', 'approved');
  const route = createChannelRouter(deps);
  await route(channelMessage());
  // Wait for the chained turn to finish.
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(sent.length, 1);
  assert.equal(sent[0].toId, 'sender-1');
  assert.equal(sent[0].text, 'the answer');
});

test('router: unknown sender is parked as pending and gets NO reply', async () => {
  let notified = 0;
  const { deps, senders, sent } = makeRouterDeps({
    notifyPendingSender: () => {
      notified += 1;
    },
  });
  const route = createChannelRouter(deps);
  await route(channelMessage());
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(senders.get('sender-1'), 'pending');
  assert.equal(notified, 1);
  assert.equal(sent.length, 0);
});

test('router: pending sender gets NO reply, blocked sender is ignored silently', async () => {
  let notified = 0;
  const { deps, senders, sent } = makeRouterDeps({
    notifyPendingSender: () => {
      notified += 1;
    },
  });
  senders.set('sender-1', 'pending');
  senders.set('sender-2', 'blocked');
  const route = createChannelRouter(deps);
  await route(channelMessage());
  await route(channelMessage({ fromId: 'sender-2', id: 'm-2' }));
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(sent.length, 0);
  assert.equal(notified, 1); // pending notifies again; blocked notifies never
});

test('router: image from an approved sender gets the text-only reply', async () => {
  const { deps, senders, sent } = makeRouterDeps();
  senders.set('sender-1', 'approved');
  const route = createChannelRouter(deps);
  await route(channelMessage({ kind: 'image', text: '' }));
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(sent.length, 1);
  assert.equal(sent[0].text, CHANNEL_NON_TEXT_REPLY);
});

test('router: a turn with no answer sends the fallback line', async () => {
  const { deps, senders, sent } = makeRouterDeps({ getLatestAssistantReply: () => '' });
  senders.set('sender-1', 'approved');
  const route = createChannelRouter(deps);
  await route(channelMessage());
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(sent.length, 1);
  assert.equal(sent[0].text, CHANNEL_TURN_FAILED_REPLY);
});

test('router: an inbound turn notifies the UI the chat changed (sidebar refresh)', async () => {
  const updated = [];
  const { deps, senders } = makeRouterDeps({ onChatUpdated: (chatId) => updated.push(chatId) });
  senders.set('sender-1', 'approved');
  const route = createChannelRouter(deps);
  await route(channelMessage());
  await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual(updated, ['chat-sender-1']);
});

test('router: two messages from one sender run in order, never in parallel', async () => {
  const order = [];
  const { deps, senders, sent } = makeRouterDeps({
    runTurn: async (chatId, text) => {
      order.push(`start:${text}`);
      await new Promise((r) => setTimeout(r, 15));
      order.push(`end:${text}`);
    },
    getLatestAssistantReply: () => 'ok',
  });
  senders.set('sender-1', 'approved');
  const route = createChannelRouter(deps);
  const p1 = route(channelMessage({ id: 'm-1', text: 'first' }));
  const p2 = route(channelMessage({ id: 'm-2', text: 'second' }));
  await Promise.all([p1, p2]);
  await new Promise((r) => setTimeout(r, 50));
  assert.deepEqual(order, ['start:first', 'end:first', 'start:second', 'end:second']);
  assert.equal(sent.length, 2);
});

test('router: no account means nothing happens', async () => {
  const { deps, sent } = makeRouterDeps({ getAccount: () => null });
  const route = createChannelRouter(deps);
  await route(channelMessage());
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(sent.length, 0);
});

// ---- wechat_send tool ---------------------------------------------------------

test('wechat_send: approved + connected sends; unknown or disconnected is refused', async () => {
  const sent = [];
  const tools = createChannelTools({
    isWeChatConnected: () => true,
    isWeChatSenderApproved: (id) => id === 'sender-1',
    sendWeChatText: async (toId, text) => {
      sent.push({ toId, text });
      return { ok: true };
    },
  });
  const tool = tools.find((t) => t.name === 'wechat_send');
  assert.ok(tool);
  assert.equal(tool.requiresConfirmation, true);
  const ok = await tool.handler({ to: 'sender-1', text: 'hello' });
  assert.equal(ok.ok, true);
  assert.equal(sent.length, 1);
  const stranger = await tool.handler({ to: 'sender-9', text: 'hello' });
  assert.equal(stranger.ok, false);
  assert.match(stranger.error, /not approved/);
  assert.equal(sent.length, 1);
  const empty = await tool.handler({ to: 'sender-1', text: '   ' });
  assert.equal(empty.ok, false);
  const offline = createChannelTools({
    isWeChatConnected: () => false,
    isWeChatSenderApproved: () => true,
    sendWeChatText: async () => ({ ok: true }),
  }).find((t) => t.name === 'wechat_send');
  const refused = await offline.handler({ to: 'sender-1', text: 'hello' });
  assert.equal(refused.ok, false);
  assert.match(refused.error, /not connected/);
});
