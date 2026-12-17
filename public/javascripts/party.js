// Watch party on the watch page: shared playback (play, pause, seeking, speed) and a chat.
// The page joins a party when its address contains ?party=<room>; "Watch together" creates one.
(function () {
  const player = document.querySelector('mv-player');
  const startBtn = document.getElementById('partyBtn');
  const roomId = new URLSearchParams(location.search).get('party');
  if (!player || (!roomId && !startBtn)) return;

  const $ = (s, root = document) => root.querySelector(s);
  const el = (tag, cls, text) => {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text !== undefined) e.textContent = text;
    return e;
  };
  const fmt = (s) => {
    s = Math.max(0, Math.floor(s));
    const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = String(s % 60).padStart(2, '0');
    return h ? `${h}:${String(m).padStart(2, '0')}:${sec}` : `${m}:${sec}`;
  };
  const toast = (text) => {
    let t = $('#socialToast');
    if (!t) {
      t = el('div', 'social-toast');
      t.id = 'socialToast';
      t.setAttribute('role', 'status');
      document.body.append(t);
    }
    t.textContent = text;
    t.hidden = false;
    clearTimeout(t._timer);
    t._timer = setTimeout(() => (t.hidden = true), 2600);
  };
  const inviteUrl = (id) => {
    const u = new URL(location.href);
    u.search = '';
    u.searchParams.set('party', id);
    return u.toString();
  };

  // ------------------------------------------------------------------ start a party
  if (startBtn) startBtn.addEventListener('click', async () => {
    if (roomId) return;
    startBtn.disabled = true;
    try {
      const r = await fetch('/api/party', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ video: player.dataset.videoId, position: player.media ? player.media.currentTime : 0 }),
      });
      if (r.status === 401) return (location.href = '/login?next=' + encodeURIComponent(location.pathname));
      const data = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(data.error || 'Could not start a watch party');
      const url = inviteUrl(data.id);
      try { await navigator.clipboard.writeText(url); } catch {}
      location.href = url; // the page reloads into the party (the host starts at the current position)
    } catch (err) {
      toast(err.message);
      startBtn.disabled = false;
    }
  });
  if (!roomId) return;

  // ------------------------------------------------------------------ panel
  const panel = el('section', 'party');
  panel.setAttribute('aria-label', 'Watch party');
  panel.innerHTML = `
    <div class="party-head">
      <h2><span class="party-dot" aria-hidden="true"></span>Watch party</h2>
      <div class="party-tools">
        <button type="button" class="party-btn" data-copy title="Copy the invite link">Invite</button>
        <button type="button" class="party-btn" data-leave>Leave</button>
      </div>
    </div>
    <p class="party-status" role="status">Connecting…</p>
    <ul class="party-members" aria-label="Viewers"></ul>
    <label class="party-everyone" hidden><input type="checkbox" /> Everyone can control playback</label>
    <ol class="party-chat" aria-label="Chat" aria-live="polite"></ol>
    <form class="party-form">
      <input type="text" maxlength="300" placeholder="Say something…" aria-label="Chat message" autocomplete="off" />
      <button type="submit" class="party-btn party-send">Send</button>
    </form>`;
  const status = $('.party-status', panel);
  const membersEl = $('.party-members', panel);
  const chatEl = $('.party-chat', panel);
  const form = $('.party-form', panel);
  const input = $('input', form);
  const everyone = $('.party-everyone', panel);

  // Next to the video on wide screens, right under it on narrow ones.
  const narrow = matchMedia('(max-width: 1100px)');
  const place = () => {
    const side = $('.watch-side');
    const main = $('.watch-main');
    if (!narrow.matches && side) side.prepend(panel);
    else if (main) (player.nextElementSibling ? main.insertBefore(panel, player.nextElementSibling) : main.append(panel));
  };
  place();
  narrow.addEventListener('change', place);
  if (startBtn) { startBtn.classList.add('is-on'); startBtn.querySelector('span').textContent = 'In a party'; }

  $('[data-copy]', panel).addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(inviteUrl(roomId));
      toast('Invite link copied');
    } catch {
      toast(inviteUrl(roomId));
    }
  });
  $('[data-leave]', panel).addEventListener('click', () => {
    if (me && host === me.id && members.length > 1 && confirm('End the watch party for everyone?')) send({ t: 'end' });
    leave();
  });
  everyone.querySelector('input').addEventListener('change', (e) => send({ t: 'everyone', value: e.target.checked }));

  // ------------------------------------------------------------------ state
  let ws = null;
  let me = null;
  let host = null;
  let everyoneControls = false;
  let members = [];
  let shared = null; // { paused, position, rate, at } in server time
  let offset = 0; // server clock − local clock, ms
  let applyingUntil = 0; // events caused by applying the shared state are not sent back
  let closed = false;
  let ready = false; // local events are ignored until the shared state has been applied once
  let retry = 0;
  const media = () => player.media;
  const canControl = () => Boolean(me) && (everyoneControls || host === me.id);
  const serverNow = () => Date.now() + offset;
  const expected = () => (shared.paused ? shared.position : shared.position + ((serverNow() - shared.at) / 1000) * shared.rate);
  const send = (msg) => { if (ws && ws.readyState === 1) ws.send(JSON.stringify(msg)); };

  function setStatus() {
    if (!me) return;
    const h = members.find((m) => m.id === host);
    status.textContent = canControl()
      ? (host === me.id ? 'You are the host: playback follows you.' : 'Everyone can control playback.')
      : `${h ? h.name : 'The host'} controls playback.`;
    everyone.hidden = host !== me.id;
    everyone.querySelector('input').checked = everyoneControls;
  }

  function renderMembers() {
    membersEl.replaceChildren(...members.map((m) => {
      const li = el('li', 'party-member' + (m.id === host ? ' is-host' : ''));
      const av = el('span', 'party-avatar');
      if (m.avatar) {
        const img = el('img');
        img.src = m.avatar;
        img.alt = '';
        av.append(img);
      } else av.textContent = (m.name || '?').charAt(0).toUpperCase();
      li.append(av, el('span', 'party-name', m.name + (me && m.id === me.id ? ' (you)' : '')));
      if (m.id === host) li.append(el('span', 'party-badge', 'host'));
      else if (me && host === me.id) {
        const b = el('button', 'party-link', 'Make host');
        b.type = 'button';
        b.addEventListener('click', () => send({ t: 'host', user: m.id }));
        li.append(b);
      }
      return li;
    }));
    setStatus();
  }

  function addChat(entry) {
    const li = el('li', entry.system ? 'party-sys' : 'party-msg');
    if (entry.system) li.textContent = entry.text;
    else {
      li.append(el('b', '', entry.from.name), document.createTextNode(' ' + entry.text));
      li.title = new Date(entry.at - offset).toLocaleTimeString();
    }
    const stick = chatEl.scrollTop + chatEl.clientHeight >= chatEl.scrollHeight - 30;
    chatEl.append(li);
    while (chatEl.children.length > 100) chatEl.firstChild.remove();
    if (stick) chatEl.scrollTop = chatEl.scrollHeight;
  }

  /** Brings the local video to the shared state. */
  function apply(force = false) {
    const v = media();
    if (!v || !shared) return;
    if (v.readyState < 1) {
      // Seeking needs the metadata; autoplay or the resume point must not override the party.
      if (!v._partyWait) {
        v._partyWait = true;
        v.addEventListener('loadedmetadata', () => { v._partyWait = false; apply(true); }, { once: true });
      }
      return;
    }
    applyingUntil = Date.now() + 700;
    if (!ready) setTimeout(() => { ready = true; }, 1000);
    if (v.playbackRate !== shared.rate) v.playbackRate = shared.rate;
    const target = expected();
    const drift = v.currentTime - target;
    if (force || Math.abs(drift) > (shared.paused ? 0.3 : 1.2)) player.core ? player.core.seek(target) : (v.currentTime = target);
    if (shared.paused && !v.paused) v.pause();
    if (!shared.paused && v.paused) {
      const p = v.play();
      if (p && p.catch) p.catch(() => askToPlay());
    }
  }

  // Browsers block playback with sound until the viewer interacts with the page.
  let gate = null;
  function askToPlay() {
    if (gate) return;
    gate = el('button', 'party-gate', '▶ Join the playback');
    gate.type = 'button';
    gate.addEventListener('click', () => {
      gate.remove();
      gate = null;
      apply(true);
    });
    panel.insertBefore(gate, membersEl);
  }

  // ------------------------------------------------------------------ local actions
  function onLocal() {
    if (!shared || !ready || Date.now() < applyingUntil) return;
    const v = media();
    if (!canControl()) {
      toast('Only the host controls playback in this party');
      apply(true);
      return;
    }
    shared = { paused: v.paused, position: v.currentTime, rate: v.playbackRate, at: serverNow() };
    send({ t: 'state', paused: v.paused, position: v.currentTime, rate: v.playbackRate });
  }
  const hook = () => {
    const v = media();
    if (!v) return setTimeout(hook, 100);
    ['play', 'pause', 'seeked', 'ratechange'].forEach((e) => v.addEventListener(e, onLocal));
  };
  hook();

  // Regular drift correction (a viewer whose network stalled catches up).
  setInterval(() => {
    const v = media();
    if (!shared || !v || !ready || v.readyState < 1) return;
    if (shared.paused !== v.paused && !gate && Date.now() > applyingUntil) return apply();
    if (shared.paused || v.paused || v.readyState < 3) return;
    if (Math.abs(v.currentTime - expected()) > 1.5) apply();
  }, 3000);

  // ------------------------------------------------------------------ connection
  async function connect() {
    if (closed) return;
    try {
      // Also refreshes the sign-in cookie if the access token has expired.
      const r = await fetch(`/api/party/${encodeURIComponent(roomId)}`, { headers: { Accept: 'application/json' } });
      if (r.status === 401) {
        status.innerHTML = '';
        const a = el('a', '', 'Sign in');
        a.href = '/login?next=' + encodeURIComponent(location.pathname + location.search);
        status.append(a, document.createTextNode(' to join this watch party.'));
        form.hidden = true;
        return;
      }
      if (r.status === 404) return end('This watch party has ended.');
      const room = await r.json();
      if (room.video && room.video.id !== player.dataset.videoId) {
        location.href = `/player/${room.video.id}?party=${encodeURIComponent(roomId)}`;
        return;
      }
    } catch {
      return reconnect();
    }
    ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws/party?room=${encodeURIComponent(roomId)}`);
    ws.onmessage = (ev) => onMessage(JSON.parse(ev.data));
    ws.onclose = (ev) => {
      ws = null;
      if (ev.code === 4000 || closed) return;
      status.textContent = 'Connection lost, reconnecting…';
      reconnect();
    };
  }
  function reconnect() {
    retry = Math.min(retry + 1, 6);
    setTimeout(connect, 500 * 2 ** retry);
  }
  function end(text) {
    closed = true;
    status.textContent = text;
    form.hidden = true;
    everyone.hidden = true;
    membersEl.replaceChildren();
  }
  function leave() {
    closed = true;
    if (ws) ws.close();
    const u = new URL(location.href);
    u.searchParams.delete('party');
    history.replaceState(null, '', u);
    panel.remove();
    if (startBtn) { startBtn.classList.remove('is-on'); startBtn.querySelector('span').textContent = 'Watch together'; }
  }

  const pingSent = new Map();
  function measureClock() {
    for (let i = 0; i < 3; i++) setTimeout(() => { const c = Date.now(); pingSent.set(c, true); send({ t: 'ping', c }); }, i * 300);
  }
  let bestRtt = Infinity;

  function onMessage(m) {
    switch (m.t) {
      case 'welcome': {
        retry = 0;
        me = m.you;
        offset = m.s - Date.now();
        host = m.room.host;
        everyoneControls = m.room.everyoneControls;
        members = m.members;
        chatEl.replaceChildren();
        m.chat.forEach(addChat);
        renderMembers();
        measureClock();
        shared = m.state;
        apply(true);
        break;
      }
      case 'pong': {
        const rtt = Date.now() - m.c;
        if (pingSent.delete(m.c) && rtt < bestRtt) {
          bestRtt = rtt;
          offset = m.s - (m.c + rtt / 2);
        }
        break;
      }
      case 'state': {
        shared = { paused: m.paused, position: m.position, rate: m.rate, at: m.at };
        apply(Boolean(m.denied));
        if (m.by && m.action) {
          const what = { paused: 'paused', resumed: 'resumed', seek: `jumped to ${fmt(m.position)}`, rate: `set speed ${m.rate}×` }[m.action];
          if (what) toast(`${m.by.name} ${what}`);
        }
        break;
      }
      case 'members':
        members = m.members;
        host = m.host;
        everyoneControls = m.everyoneControls;
        renderMembers();
        break;
      case 'chat':
        addChat(m);
        break;
      case 'error':
        toast(m.error);
        break;
      case 'closed':
        end(m.reason || 'The watch party has ended.');
        break;
      default:
    }
  }

  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const text = input.value.trim();
    if (!text) return;
    send({ t: 'chat', text });
    input.value = '';
  });
  // Keys typed into the chat must not control the player (space, arrows, F...).
  input.addEventListener('keydown', (e) => e.stopPropagation());

  connect();
})();
