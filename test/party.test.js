// Watch party room logic without sockets: fake connections record what they receive.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const party = require('../utils/party');

const fakeWs = () => ({ readyState: 1, sent: [], send(d) { this.sent.push(JSON.parse(d)); }, close() {} });
const room = () => {
  const r = party._createRoom({ video: { _id: 'v1', title: 'T', duration: 100, user: 'u1', visibility: 'public' }, host: { _id: 'host' }, position: 12 });
  const host = { id: 'host', name: 'Host', sockets: new Set([fakeWs()]) };
  const guest = { id: 'guest', name: 'Guest', sockets: new Set([fakeWs()]) };
  r.members.set('host', host);
  r.members.set('guest', guest);
  return { r, host, guest, hws: [...host.sockets][0], gws: [...guest.sockets][0] };
};
const msg = (o) => JSON.stringify(o);

test('party: the position is extrapolated from the reference state', () => {
  assert.equal(party.positionAt({ paused: true, position: 10, rate: 1, at: 0 }, 5000), 10);
  assert.equal(party.positionAt({ paused: false, position: 10, rate: 2, at: 0 }, 5000), 20);
});

test('party: client states are validated and clamped', () => {
  assert.equal(party.cleanState({ position: -1 }), null);
  assert.deepEqual(party.cleanState({ paused: 1, position: 500, rate: 9 }, 100), { paused: true, position: 100, rate: 1 });
});

test('party: the room starts paused at the position of the host', () => {
  const { r } = room();
  assert.equal(r.state.paused, true);
  assert.equal(r.state.position, 12);
});

test('party: only the host controls playback unless everyone may', () => {
  const { r, host, guest, hws, gws } = room();
  party._handleMessage(r, guest, gws, msg({ t: 'state', paused: false, position: 50, rate: 1 }));
  assert.equal(r.state.paused, true, 'guest change ignored');
  assert.equal(gws.sent.at(-1).denied, true);

  party._handleMessage(r, host, hws, msg({ t: 'state', paused: false, position: 30, rate: 1.5 }));
  assert.equal(r.state.paused, false);
  assert.equal(r.state.rate, 1.5);
  const got = gws.sent.at(-1);
  assert.equal(got.t, 'state');
  assert.equal(got.position, 30);
  assert.equal(got.action, 'resumed');
  assert.equal(hws.sent.filter((m) => m.t === 'state').length, 0, 'the sender does not get its own change back');

  party._handleMessage(r, host, hws, msg({ t: 'everyone', value: true }));
  party._handleMessage(r, guest, gws, msg({ t: 'state', paused: true, position: 31, rate: 1.5 }));
  assert.equal(r.state.paused, true);
  party._rooms.delete(r.id);
});

test('party: chat is trimmed, host can pass the role', () => {
  const { r, host, guest, hws, gws } = room();
  party._handleMessage(r, guest, gws, msg({ t: 'chat', text: '  hello   there  ' }));
  assert.equal(hws.sent.at(-1).text, 'hello there');
  party._handleMessage(r, guest, gws, msg({ t: 'host', user: 'guest' }));
  assert.equal(r.host, 'host', 'a guest cannot take the role');
  party._handleMessage(r, host, hws, msg({ t: 'host', user: 'guest' }));
  assert.equal(r.host, 'guest');
  party._rooms.delete(r.id);
});

test('party: the socket is accepted only from the same site', () => {
  assert.equal(party.sameOrigin({ headers: { origin: 'https://a.example', host: 'a.example' } }), true);
  assert.equal(party.sameOrigin({ headers: { origin: 'https://evil.example', host: 'a.example' } }), false);
  assert.equal(party.sameOrigin({ headers: { host: 'a.example' } }), false);
  assert.deepEqual(party.parseCookies('a=1; token=x%20y'), { a: '1', token: 'x y' });
});
