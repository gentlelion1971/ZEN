// Unit tests for the UID-based inbox fetch (src/main/tools/email.ts).
// Regression test for v0.2.10: imapflow treats a fetch/search range as
// sequence numbers unless the options argument says { uid: true }, and the
// `uid: true` inside the fetch query object only asks for the UID in the
// response — it does NOT switch the range. fetchSummaries used to key its
// results by msg.uid while looking them up by the (sequence-number) page
// from search, so it only matched when uid == sequence number. In a
// long-lived mailbox (e.g. 16205 messages, UID >> sequence number) every
// lookup missed and listInbox/searchInbox returned [] with no error.
// Run: npm run build && npm run test:unit
// All code, comments, log messages and docs in this project are English only.

import test from 'node:test';
import assert from 'node:assert/strict';
import { fetchSummaries } from '../../dist/main/tools/email.js';

// Fake imapflow client: yields messages by the range it is given, exactly
// like the real client, and records every fetch call (range, query,
// options) so the test can assert { uid: true } was passed as options.
function fakeClient(messages) {
  const calls = [];
  return {
    calls,
    async *fetch(range, query, options) {
      calls.push({ range, query, options });
      const uids = Array.isArray(range) ? range : [range];
      for (const uid of uids) {
        const m = messages.get(uid);
        if (!m) continue;
        if (query.bodyParts) {
          const partId = query.bodyParts[0];
          yield { uid, bodyParts: new Map([[partId, Buffer.from(m.textBody ?? '')]]) };
        } else {
          yield { uid, envelope: m.envelope, flags: m.flags, bodyStructure: m.bodyStructure };
        }
      }
    },
  };
}

const TEXT_PART = { type: 'text', subtype: 'plain', part: '1', encoding: '7bit', parameters: { charset: 'utf-8' } };

function makeMessages() {
  return new Map([
    [16205, {
      envelope: {
        from: [{ name: 'FCA', address: 'fca@example.org' }],
        subject: 'FCA Holiday Meet',
        date: new Date('2026-11-27T10:00:00Z'),
      },
      flags: new Set(['\\Seen']),
      bodyStructure: TEXT_PART,
      textBody: 'Hello FCA families, the meet schedule is attached.',
    }],
    [16203, {
      envelope: {
        from: [{ name: 'School', address: 'school@example.org' }],
        subject: 'Practice moved',
        date: new Date('2026-11-26T09:00:00Z'),
      },
      flags: new Set(),
      bodyStructure: TEXT_PART,
      textBody: 'Saturday practice moves to Friends Central.',
    }],
  ]);
}

test('fetchSummaries: UIDs far above the sequence numbers still resolve', async () => {
  const client = fakeClient(makeMessages());
  // In this mailbox the two messages are sequence numbers 1 and 2, but
  // their UIDs are 16205 and 16203. A sequence-number lookup finds neither.
  const result = await fetchSummaries(client, [16203, 16205], 30);
  assert.equal(result.length, 2);
  assert.deepEqual(result.map((m) => m.uid), [16205, 16203]);
  assert.equal(result[0].subject, 'FCA Holiday Meet');
  assert.equal(result[0].from, 'FCA <fca@example.org>');
  assert.equal(result[0].seen, true);
  assert.equal(result[1].seen, false);
  assert.match(result[0].snippet, /Hello FCA families/);
});

test('fetchSummaries: every fetch passes { uid: true } as options', async () => {
  const client = fakeClient(makeMessages());
  await fetchSummaries(client, [16203, 16205], 30);
  assert.ok(client.calls.length >= 2, `expected envelope + snippet fetches, got ${client.calls.length}`);
  for (const call of client.calls) {
    assert.equal(call.options?.uid, true, `fetch range ${JSON.stringify(call.range)} was not UID-based`);
  }
});

test('fetchSummaries: limit keeps only the newest UIDs', async () => {
  const client = fakeClient(makeMessages());
  const result = await fetchSummaries(client, [16203, 16205], 1);
  assert.equal(result.length, 1);
  assert.equal(result[0].uid, 16205);
});

// Regression test for v0.2.12: searchInbox used to do ONE exact-phrase
// IMAP search (OR subject/from/body = the whole query), so "legacy
// tennis" never matched "Example Legacy Tennis Club" or the
// sender coach@sports.example.org — the user saw "no emails found" for a
// mailbox full of Legacy mail, and the model then filled the gap with
// unrelated recent mail. Search now splits the query into words, ANDs
// them (intersect per-word UID sets), and falls back to the union.
import { combineSearchResults, searchUidsByWords, splitSearchWords } from '../../dist/main/tools/email.js';

// Fake IMAP client whose search() matches one word at a time, like a
// real IMAP server: a word matches when it appears (case-insensitive)
// in the subject, the sender address, or the body.
function fakeSearchClient(messages) {
  return {
    async search(query) {
      const or = query.or ?? [];
      const word = (or[0]?.subject ?? or[0]?.from ?? or[0]?.body ?? '').toLowerCase();
      const found = [];
      for (const [uid, m] of messages) {
        const hay = `${m.subject} ${m.from} ${m.body}`.toLowerCase();
        if (word && hay.includes(word)) found.push(uid);
      }
      return found;
    },
  };
}

const LEGACY_MESSAGES = new Map([
  [16200, { subject: 'Example Legacy Tennis Club', from: 'coach@sports.example.org', body: 'A fictional Saturday practice announcement.' }],
  [16100, { subject: 'X Newsletter', from: 'news@example.net', body: 'Your weekly digest from X.' }],
  [16000, { subject: 'Substack post', from: 'noreply@example.net', body: 'A post about media companies.' }],
]);

test('searchUidsByWords: "legacy tennis" matches the Legacy mail only', async () => {
  const client = fakeSearchClient(LEGACY_MESSAGES);
  const uids = await searchUidsByWords(client, splitSearchWords('legacy tennis'));
  assert.deepEqual(uids, [16200]);
});

test('searchUidsByWords: a single word matches by sender domain', async () => {
  const client = fakeSearchClient(LEGACY_MESSAGES);
  const uids = await searchUidsByWords(client, splitSearchWords('sports.example.org'));
  assert.deepEqual(uids, [16200]);
});

test('combineSearchResults: empty intersection falls back to the union, not to unrelated mail', () => {
  // "legacy" matches 16200, "zzz" matches nothing: AND is empty, so the
  // union ([16200]) is returned — never the whole inbox.
  assert.deepEqual(combineSearchResults([[16200], []]), [16200]);
  assert.deepEqual(combineSearchResults([[16200, 16100], [16200]]), [16200]);
  assert.deepEqual(combineSearchResults([[], []]), []);
});

test('splitSearchWords: trims, splits on whitespace and dedupes', () => {
  assert.deepEqual(splitSearchWords('  legacy   tennis legacy '), ['legacy', 'tennis']);
  assert.deepEqual(splitSearchWords(''), []);
});

import { searchInboxUids } from '../../dist/main/tools/email.js';

// Fake client for the Gmail raw-search fallback: plain word searches
// find nothing, but a gmraw (Gmail tokenised) search finds the Legacy
// mail — exactly the "legacy tennis" case.
function fakeGmailClient() {
  const calls = [];
  return {
    calls,
    async search(query) {
      calls.push(query);
      if (query.gmraw) return [16200];
      return [];
    },
  };
}

test('searchInboxUids: Gmail gmraw fallback finds mail the word search missed', async () => {
  const client = fakeGmailClient();
  const uids = await searchInboxUids(client, 'legacy tennis', true);
  assert.deepEqual(uids, [16200]);
  assert.ok(client.calls.some((q) => q.gmraw === 'legacy tennis'), 'gmraw search was not tried');
});

test('searchInboxUids: gmraw is NOT tried when the word search already found mail', async () => {
  const client = fakeSearchClient(LEGACY_MESSAGES);
  const calls = [];
  const counting = { async search(query) { calls.push(query); return client.search(query); } };
  const uids = await searchInboxUids(counting, 'legacy tennis', true);
  assert.deepEqual(uids, [16200]);
  assert.ok(!calls.some((q) => q.gmraw), 'gmraw was tried even though the word search matched');
});

test('searchInboxUids: non-Gmail accounts never try gmraw', async () => {
  const client = fakeGmailClient();
  const uids = await searchInboxUids(client, 'legacy tennis', false);
  assert.deepEqual(uids, []);
  assert.ok(!client.calls.some((q) => q.gmraw), 'gmraw was tried for a non-Gmail account');
});

test('searchInboxUids: a failing gmraw search still returns an empty list, not an error', async () => {
  const client = {
    async search(query) {
      if (query.gmraw) throw new Error('X-GM-RAW not supported here');
      return [];
    },
  };
  assert.deepEqual(await searchInboxUids(client, 'legacy tennis', true), []);
});
