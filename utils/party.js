// Watch party: several viewers watch the same video in sync (play, pause, seeking, speed) and chat.
// Rooms live in the memory of the server process; clients talk to it over a WebSocket (/ws/party).
// The server keeps the reference playback state { paused, position, rate, at } and extrapolates the
// position in time, so a viewer who joins or reconnects lands at the right moment of the video.
const crypto = require('crypto');
const { WebSocketServer } = require('ws');
const mongoose = require('mongoose');
const User = require('../schemas/userSchema');
const VideoMeta = require('../schemas/VideoMeta');
const { verifyAccess, ACCESS_COOKIE } = require('./auth');
const { canWatch } = require('./visibility');
const { isBanned } = require('./moderation');

const MAX_MEMBERS = 20;
const MAX_ROOMS_PER_USER = 5;
const CHAT_HISTORY = 50;
const CHAT_MAX = 300;
const EMPTY_TTL_MS = 10 * 60 * 1000; // a room without viewers is removed after 10 minutes
const HOST_GRACE_MS = 20 * 1000; // the host may reload the page without losing the role

/** id -> room */
const rooms = new Map();

const newId = () => crypto.randomBytes(6).toString('base64url'); // 8 characters, ~2^48 values

/** Position of the reference state at time `now` (ms). */
function positionAt(state, now = Date.now()) {
  if (state.paused) return state.position;
  return state.position + ((now - state.at) / 1000) * state.rate;
}

/** Clamps and normalizes a state sent by a client; returns null for invalid input. */
function cleanState(msg, duration) {
  const position = Number(msg.position);
  const rate = Number(msg.rate);
  if (!Number.isFinite(position) || position < 0) return null;
  return {
    paused: Boolean(msg.paused),
    position: duration ? Math.min(position, duration) : position,
    rate: Number.isFinite(rate) && rate >= 0.25 && rate <= 4 ? rate : 1,
  };
}

function createRoom({ video, host, position = 0 }) {
  const owned = [...rooms.values()].filter((r) => String(r.creator) === String(host._id));
  if (owned.length >= MAX_ROOMS_PER_USER) {
    // The oldest room of the user is closed: a user does not need many parties at once.
    owned.sort((a, b) => a.created - b.created);
    closeRoom(owned[0], 'The host started another watch party.');
  }
  let id;
  do id = newId(); while (rooms.has(id));
  const room = {
    id,
    video: { id: String(video._id), title: video.title || 'Untitled', duration: video.duration || 0, user: video.user, visibility: video.visibility },
    creator: String(host._id),
    host: String(host._id),
    everyoneControls: false,
    created: Date.now(),
    state: { paused: true, position: Math.max(0, Math.min(Number(position) || 0, video.duration || Infinity)), rate: 1, at: Date.now() },
    members: new Map(), // userId -> { id, name, avatar, sockets: Set }
    chat: [],
    emptySince: Date.now(),
    hostTimer: null,
  };
  rooms.set(id, room);
  return room;
}

function closeRoom(room, reason) {
  for (const m of room.members.values()) {
    for (const ws of m.sockets) {
      send(ws, { t: 'closed', reason });
      ws.close(4000, 'closed');
    }
  }
  clearTimeout(room.hostTimer);
  rooms.delete(room.id);
}

function send(ws, msg) {
  if (ws.readyState === 1) ws.send(JSON.stringify(msg));
}

function broadcast(room, msg, except = null) {
  const data = JSON.stringify(msg);
  for (const m of room.members.values()) for (const ws of m.sockets) if (ws !== except && ws.readyState === 1) ws.send(data);
}

const memberList = (room) => [...room.members.values()].map((m) => ({ id: m.id, name: m.name, avatar: m.avatar }));
const canControl = (room, userId) => room.everyoneControls || room.host === userId;

function publicRoom(room) {
  return { id: room.id, video: { id: room.video.id, title: room.video.title }, host: room.host, everyoneControls: room.everyoneControls };
}

function sendMembers(room) {
  broadcast(room, { t: 'members', members: memberList(room), host: room.host, everyoneControls: room.everyoneControls });
}

function pushChat(room, entry) {
  room.chat.push(entry);
  if (room.chat.length > CHAT_HISTORY) room.chat.shift();
  broadcast(room, { t: 'chat', ...entry });
}

const system = (room, text) => pushChat(room, { system: true, text, at: Date.now() });

/** Passes the host role to the member who joined first (when the host has left). */
function reassignHost(room) {
  if (room.members.has(room.host)) return;
  const next = room.members.values().next().value;
  if (!next) return;
  room.host = next.id;
  system(room, `${next.name} is now the host.`);
  sendMembers(room);
}

/** Removes empty rooms. */
function sweep(now = Date.now()) {
  for (const room of rooms.values()) {
    if (!room.members.size && now - room.emptySince > EMPTY_TTL_MS) rooms.delete(room.id);
  }
}
setInterval(sweep, 60 * 1000).unref();

/** Message rate limit: at most `max` messages per `windowMs` for one connection. */
function allow(ws, key, max, windowMs) {
  const now = Date.now();
  const b = (ws.buckets ||= {});
  const list = (b[key] ||= []).filter((t) => now - t < windowMs);
  b[key] = list;
  if (list.length >= max) return false;
  list.push(now);
  return true;
}

function handleMessage(room, member, ws, raw) {
  let msg;
  try {
    msg = JSON.parse(String(raw));
  } catch {
    return;
  }
  if (!msg || typeof msg !== 'object') return;
  if (!allow(ws, 'all', 40, 5000)) return send(ws, { t: 'error', error: 'Too many messages, slow down.' });

  switch (msg.t) {
    case 'ping':
      return send(ws, { t: 'pong', c: msg.c, s: Date.now() });
    case 'sync':
      return send(ws, { t: 'state', ...room.state, s: Date.now() });
    case 'state': {
      if (!canControl(room, member.id)) {
        // A viewer without control is put back to the shared state.
        return send(ws, { t: 'state', ...room.state, s: Date.now(), denied: true });
      }
      const st = cleanState(msg, room.video.duration);
      if (!st) return;
      const action = st.paused !== room.state.paused ? (st.paused ? 'paused' : 'resumed')
        : Math.abs(st.position - positionAt(room.state)) > 2 ? 'seek' : st.rate !== room.state.rate ? 'rate' : null;
      room.state = { ...st, at: Date.now() };
      broadcast(room, { t: 'state', ...room.state, s: Date.now(), by: { id: member.id, name: member.name }, action }, ws);
      return;
    }
    case 'chat': {
      const text = String(msg.text || '').replace(/\s+/g, ' ').trim().slice(0, CHAT_MAX);
      if (!text) return;
      if (!allow(ws, 'chat', 5, 5000)) return send(ws, { t: 'error', error: 'You are sending messages too fast.' });
      return pushChat(room, { from: { id: member.id, name: member.name }, text, at: Date.now() });
    }
    case 'everyone': {
      if (room.host !== member.id) return;
      room.everyoneControls = Boolean(msg.value);
      system(room, room.everyoneControls ? 'Everyone can control playback now.' : 'Only the host controls playback now.');
      return sendMembers(room);
    }
    case 'host': {
      if (room.host !== member.id) return;
      const target = room.members.get(String(msg.user));
      if (!target || target.id === member.id) return;
      room.host = target.id;
      system(room, `${member.name} made ${target.name} the host.`);
      return sendMembers(room);
    }
    case 'end': {
      if (room.host !== member.id) return;
      return closeRoom(room, `${member.name} ended the watch party.`);
    }
    default:
  }
}

function parseCookies(header) {
  const out = {};
  for (const part of String(header || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

/** Same-site check: a page of another site must not open the socket with the visitor's cookies. */
function sameOrigin(req) {
  const origin = req.headers.origin;
  if (!origin) return false;
  try {
    const host = new URL(origin).host;
    const forwarded = String(req.headers['x-forwarded-host'] || '').split(',')[0].trim();
    return host === req.headers.host || Boolean(forwarded && host === forwarded);
  } catch {
    return false;
  }
}

/** Attaches the WebSocket endpoint /ws/party?room=<id> to the HTTP server. */
function attach(server) {
  const wss = new WebSocketServer({ noServer: true, maxPayload: 4 * 1024 });

  server.on('upgrade', async (req, socket, head) => {
    const url = new URL(req.url, 'http://x');
    if (url.pathname !== '/ws/party') return; // not ours (other upgrade handlers may follow)
    const reject = (code, text) => {
      socket.write(`HTTP/1.1 ${code} ${text}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
      socket.destroy();
    };
    try {
      if (!sameOrigin(req)) return reject(403, 'Forbidden');
      const room = rooms.get(url.searchParams.get('room') || '');
      if (!room) return reject(404, 'Not Found');
      const userId = verifyAccess(parseCookies(req.headers.cookie)[ACCESS_COOKIE]);
      if (!userId) return reject(401, 'Unauthorized');
      const user = await User.findById(userId).select('username avatarUrl role bannedUntil sessionsRevokedAt').lean();
      if (!user || isBanned(user)) return reject(403, 'Forbidden');
      if (!canWatch(user, room.video)) return reject(403, 'Forbidden');
      if (!room.members.has(String(user._id)) && room.members.size >= MAX_MEMBERS) return reject(409, 'Conflict');
      wss.handleUpgrade(req, socket, head, (ws) => join(room, user, ws));
    } catch (err) {
      console.error('[party] upgrade failed:', err.message);
      reject(500, 'Internal Server Error');
    }
  });

  // Dead connections (closed laptops, lost networks) are dropped by a heartbeat.
  const beat = setInterval(() => {
    for (const ws of wss.clients) {
      if (ws.alive === false) { ws.terminate(); continue; }
      ws.alive = false;
      ws.ping();
    }
  }, 30 * 1000);
  beat.unref();
  return wss;
}

function join(room, user, ws) {
  const id = String(user._id);
  ws.alive = true;
  ws.on('pong', () => { ws.alive = true; });
  let member = room.members.get(id);
  const isNew = !member;
  if (!member) {
    member = { id, name: user.username, avatar: user.avatarUrl || null, sockets: new Set() };
    room.members.set(id, member);
  }
  member.sockets.add(ws);
  if (room.host === id) clearTimeout(room.hostTimer);

  send(ws, {
    t: 'welcome', you: { id, name: member.name }, room: publicRoom(room), state: room.state, s: Date.now(),
    members: memberList(room), chat: room.chat,
  });
  if (isNew) {
    system(room, `${member.name} joined.`);
    sendMembers(room);
  }

  ws.on('message', (raw) => handleMessage(room, member, ws, raw));
  ws.on('close', () => {
    member.sockets.delete(ws);
    if (member.sockets.size) return;
    room.members.delete(id);
    if (!rooms.has(room.id)) return;
    if (!room.members.size) {
      room.emptySince = Date.now();
      return;
    }
    system(room, `${member.name} left.`);
    sendMembers(room);
    if (room.host === id) {
      clearTimeout(room.hostTimer);
      room.hostTimer = setTimeout(() => reassignHost(room), HOST_GRACE_MS);
    }
  });
}

/** Creates a room for a video the user may watch; returns its public description. */
async function create(user, videoId, position = 0) {
  if (!mongoose.isValidObjectId(videoId)) return null;
  const video = await VideoMeta.findById(videoId).select('title duration user visibility hiddenAt status').lean();
  if (!video || video.hiddenAt || video.status !== 'ready' || !canWatch(user, video)) return null;
  return publicRoom(createRoom({ video, host: user, position }));
}

function get(id) {
  const room = rooms.get(String(id || ''));
  return room ? { ...publicRoom(room), members: room.members.size } : null;
}

module.exports = { attach, create, get, positionAt, cleanState, _rooms: rooms, _createRoom: createRoom, _handleMessage: handleMessage, sameOrigin, parseCookies };
