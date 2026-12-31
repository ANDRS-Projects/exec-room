'use strict';
// Exec Room client: Coen's thread in the main column, consulted peers as cards in the rail.
// Live events and replayed history (GET /api/room) go through the same handle(). A running job is
// followed via GET /api/stream, so reloading the page re-attaches instead of stopping Coen.

// Built-in agents; room-built ones (GET /api/agents) are added to these on load.
// Coen is the only built-in agent; room-built ones are added from /api/agents.
const NAMES = { coen: 'Coen' };
const MAKERS = new Set();
const BUILT_IN = new Set(Object.keys(NAMES));
// A room-built agent's colour tone, as a class (room.css .tone-1 … .tone-8); '' keeps the shared colours.
const toneOf = (who) => (CUSTOM.has(who) && CUSTOM.get(who).tone ? ` tone-${CUSTOM.get(who).tone}` : '');
const CUSTOM = new Map();  // key → agent, for agents added in the room
// A removed agent still shows up in older turns, under its key.
const nameOf = (who) => NAMES[who] || who;
const $ = (id) => document.getElementById(id);
const thread = $('thread');
const groupsEl = $('groups');
const layout = $('layout');
const input = $('input');
const sendBtn = $('send');
const stopBtn = $('stop');
const coenStatus = $('coen-status');
const narrow = window.matchMedia('(max-width: 719px)');

// ---- Markdown: sanitised, links open in a new tab, no images or inline styles.

DOMPurify.addHook('afterSanitizeAttributes', (node) => {
  if (node.tagName === 'A') {
    node.setAttribute('target', '_blank');
    node.setAttribute('rel', 'noopener noreferrer');
  }
});

function renderMd(raw) {
  return DOMPurify.sanitize(marked.parse(raw, { gfm: true, breaks: true }), {
    FORBID_TAGS: ['img', 'style', 'form', 'input', 'button'],
    FORBID_ATTR: ['style'],
  });
}

// Bubbles keep their raw text in JS and re-render at most once per animation frame.
const dirty = new Set();
function renderSoon(bubble) {
  dirty.add(bubble);
  if (dirty.size === 1) requestAnimationFrame(renderDirty);
}
function renderDirty() {
  const scrollers = [thread, groupsEl];
  const pinned = scrollers.map((el) => el.scrollHeight - el.scrollTop - el.clientHeight < 80);
  for (const b of dirty) {
    b.el.innerHTML = renderMd(b.stripRecs ? stripRecs(b.raw) : b.raw);
    // Nothing to copy from a message that is only a proposal block.
    if (b.copy) b.copy.hidden = !bubbleText(b);
    if (b.stripRecs) updateProposalHint(b);
  }
  dirty.clear();
  scrollers.forEach((el, i) => { if (pinned[i]) el.scrollTop = el.scrollHeight; });
}

// Coen's proposal blocks are shown as approval cards, so they're hidden from his message text
// (including a block that is still streaming in). As on the server, the closing fence must start a line:
// a ``` inside the JSON (e.g. a code block in a Notion page) sits in a string, where newlines are escaped.
function stripRecs(raw) {
  return raw.replace(/```recommendation[\s\S]*?(\n```|$)/g, '').trim();
}

// Coen writes his proposals last, and they only become cards once he has finished, which can take a while.
// Until then a line under his message (and the header status) says he's on it.
const proposalHint = el('div', 'proposal-hint');

function updateProposalHint(b) {
  // Only for the message being written right now (Coen's, or the focus agent's), not for replayed history.
  const live = (coenMsg && coenMsg.bubble === b) || (turn && [...turn.cards.values()].some((c) => c.inline && c.bubble === b && c.status === 'working'));
  if (!sendBtn.disabled || !live) return;
  const n = (b.raw.match(/```recommendation/g) || []).length;
  if (!n) return;
  proposalHint.textContent = n > 1 ? `${b.owner} is preparing ${n} proposals…` : `${b.owner} is preparing a proposal…`;
  if (thread.lastChild !== proposalHint) appendToThread(proposalHint);
  coenStatus.textContent = 'preparing a proposal…';
  proposalHint.dataset.owner = b.owner;
  markAgents();
}

function clearProposalHint() {
  proposalHint.remove();
  markAgents();
  coenStatus.textContent = 'thinking…';
}

// ---- Spoken updates. A screen reader hears nothing of a turn by itself: the thread redraws as text streams, so
// it is no live region. Instead one hidden line (#sr-announce) gets a short sentence at the few moments that
// matter; the sentences are built in announce.js. Only for what happens now: a saved chat drawn on load, and what
// a running job had already done when the page joined it, stay silent.
const srAnnounce = $('sr-announce');
let sayNow = false;  // true from the owner's first message or decision on this page, or once a joined job has caught up
let sayQueue = [];
function say(text) {
  if (!sayNow || !text) return;
  // What arrives together (two proposals and the end of the turn) is spoken as one update, and the line is emptied
  // first so that the same sentence twice in a row is spoken twice.
  if (!sayQueue.length) {
    srAnnounce.textContent = '';
    setTimeout(() => { srAnnounce.textContent = sayQueue.join(' '); sayQueue = []; }, 150);
  }
  sayQueue.push(text);
}

// ---- DOM helpers

function el(tag, cls, text) {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text != null) node.textContent = text;
  return node;
}

// Nothing has ever run in this install (firstStart from /api/room): only then does an empty chat offer the two
// questions to start with, so only the first empty chat after setup has them. Sending a message ends it here too.
let firstStart = false;

function appendToThread(node) {
  const empty = $('empty');
  if (empty) empty.remove();
  thread.appendChild(node);
  thread.scrollTop = thread.scrollHeight;
  return node;
}

// The tool lines that name the step their agent is on right now.
const liveTools = new Set();

// One collapsed line of tool calls per message, in plain words (see tool-step.js): the step the agent is on while
// it lasts, so a long step doesn't look idle, and what it did once it is over, so the trail stays readable.
function addTool(holder, name, detail) {
  if (!holder.tools) {
    const details = el('details', 'tools');
    details.append(el('summary'), el('ol'));
    holder.el.appendChild(details);
    holder.tools = { details, count: 0 };
  }
  holder.tools.count += 1;
  holder.tools.last = { name, detail };
  holder.tools.details.querySelector('summary').textContent = ToolStep.summary(holder.tools.count, ToolStep.doing(name, detail));
  liveTools.add(holder.tools);
  markAgents();
  holder.tools.details.querySelector('ol').appendChild(el('li', null, name + (detail ? ' · ' + detail : '')));
}

// The step is over (the agent wrote, moved on or finished): the line now says what was done.
function settleTools(tools) {
  if (!tools || !liveTools.delete(tools)) return;
  markAgents();
  tools.details.querySelector('summary').textContent = ToolStep.trail(tools.count, ToolStep.done(tools.last.name, tools.last.detail));
}

function settleAllTools() {
  for (const tools of [...liveTools]) settleTools(tools);
}

// What an agent has just started on ("Thinking…", "Writing a file…"): one line per agent, there until its words or
// its step arrive. Never part of the chat: the server sends it only to pages that are watching.
const activityLines = new Map(); // 'coen', or a card's cid → the line

function showActivity(ev) {
  const card = ev.who === 'coen' ? null : cardFor(ev);
  if (ev.who !== 'coen' && !card) return;
  const key = card ? card.cid : 'coen';
  // Whatever the agent was on before is over. A consulted agent's step line would otherwise keep saying
  // "Reading…" until its reply: nothing else tells the page that such a step has come back.
  settleTools(card ? card.tools : coenMsg && coenMsg.tools);
  let line = activityLines.get(key);
  if (!line) {
    line = el('div', 'doing');
    activityLines.set(key, line);
    if (card) card.el.appendChild(line); else appendToThread(line);
  }
  line.textContent = ToolStep.activity(ev.name, ev.inferred);
  markAgents();
}

function clearActivity(key) {
  const line = activityLines.get(key);
  if (!line) return;
  line.remove();
  activityLines.delete(key);
  markAgents();
}

function clearAllActivity() {
  for (const key of [...activityLines.keys()]) clearActivity(key);
}

function addText(holder, text) {
  settleTools(holder.tools);
  if (!holder.bubble) {
    if (!text.trim()) return;
    holder.bubble = { el: el('div', 'bubble md'), raw: '', stripRecs: Boolean(holder.isCoen || holder.inline), owner: holder.inline ? nameOf(holder.who) : 'Coen' };
    holder.bubble.copy = copyButton(holder.bubble);
    // A reply in the panel is in a narrow column; Coen's, and one given in the chat, only get the icon for a table.
    holder.bubble.holder = holder;
    holder.bubble.pane = !holder.isCoen && !holder.inline;
    holder.bubble.asked = holder.isCoen ? '' : holder.prompt || '';
    holder.bubble.name = holder.isCoen ? 'Coen' : nameOf(holder.who);
    holder.bubble.enlarge = enlargeButton(holder.bubble);
    unsettled.add(holder.bubble);
    // The bubble and its icons share a box as wide as the bubble, so the icons sit under its right edge.
    const reply = el('div', 'reply');
    const actions = el('div', 'reply-actions');
    actions.append(holder.bubble.enlarge, holder.bubble.copy);
    reply.append(holder.bubble.el, actions);
    holder.el.appendChild(reply);
    holder.tools = null;
  }
  holder.bubble.raw += holder.bubble.raw ? text : text.replace(/^\s+/, '');
  renderSoon(holder.bubble);
}

// What a reply says, as it was written (markdown), without the proposal blocks that are shown as cards.
const bubbleText = (b) => (b.stripRecs ? stripRecs(b.raw) : b.raw.trim());

// A reply in a large window: the panel is a narrow column, and a table needs more room than any column here has.
// The icon comes once the reply is finished (the window shows the reply as it is then): on every reply in the
// panel, and on one in the chat only when it has a table.
const ENLARGE_ICON = '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15 3h6v6"/><path d="M9 21H3v-6"/><path d="M21 3l-7 7"/><path d="M3 21l7-7"/></svg>';
const answerViewer = $('answer-viewer');
const unsettled = new Set(); // replies that may still grow

function enlargeButton(bubble) {
  const btn = el('button', 'copy-btn enlarge-btn');
  btn.type = 'button';
  btn.hidden = true;
  btn.title = 'Enlarge';
  btn.setAttribute('aria-label', `Enlarge this reply from ${bubble.name}`);
  btn.innerHTML = ENLARGE_ICON;
  btn.addEventListener('click', () => openAnswer(bubble));
  return btn;
}

function openAnswer(bubble) {
  $('answer-title').textContent = bubble.name;
  const body = $('answer-body');
  body.replaceChildren();
  if (bubble.asked) {
    const brief = el('details', 'brief');
    brief.append(el('summary', null, (MAKERS.has(bubble.holder.who) ? 'Brief: ' : 'Coen asks: ') + (bubble.asked.split('\n')[0] || '')), el('div', null, bubble.asked));
    body.appendChild(brief);
  }
  const text = el('div', 'md');
  text.innerHTML = renderMd(bubbleText(bubble));
  body.appendChild(text);
  answerViewer.showModal();
}

$('answer-close').addEventListener('click', () => answerViewer.close());

function settleEnlarge(bubble) {
  unsettled.delete(bubble);
  const text = bubbleText(bubble);
  bubble.enlarge.hidden = !(text && (bubble.pane || renderMd(text).includes('<table')));
}
const settleEnlargeOf = (holder) => { for (const b of [...unsettled]) if (b.holder === holder) settleEnlarge(b); };

// A small copy icon under each reply. The result is said in words next to it, since hover text is easy to miss.
const COPY_ICON = '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="9" width="12" height="12" rx="2"/><path d="M5 15V5a2 2 0 0 1 2-2h10"/></svg>';
function copyButton(bubble) {
  const btn = el('button', 'copy-btn');
  btn.type = 'button';
  btn.title = 'Copy';
  btn.setAttribute('aria-label', 'Copy this reply');
  btn.innerHTML = COPY_ICON;
  const said = el('span', 'copy-said');
  said.setAttribute('aria-live', 'polite');
  btn.appendChild(said);
  let timer = null;
  btn.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(bubbleText(bubble));
      said.textContent = 'Copied';
    } catch {
      said.textContent = "Couldn't copy: select the text instead";
    }
    clearTimeout(timer);
    timer = setTimeout(() => { said.textContent = ''; }, 2500);
  });
  return btn;
}

// ---- Turns, Coen's messages and consult cards

let turn = null;          // { n, marker, slot, group, cards: Map(cid → card) }
let coenMsg = null;       // current Coen message holder { el, bubble, tools }
let turnCount = 0;
const groups = [];        // every turn's group, oldest first, for re-placing on resize
// Counts the owner's own messages: a proposal asks for their attention until the next one. Approving a proposal starts
// a maker's turn, which is not a message, so another proposal beside it keeps asking.
let round = 0;

// ---- The ring and the mark on an agent's icon: what it is doing now (see agent-state.js). On Coen's icon and a focus
// agent's in the header, in the agent list and on the cards. Drawn once per batch of events, so a long chat loads fast.
let markPending = false;
function markAgents() {
  if (markPending) return;
  markPending = true;
  queueMicrotask(() => { markPending = false; drawStates(); });
}

function setState(node, state) {
  if (state) node.dataset.state = state;
  else delete node.dataset.state;
}

const plainLabels = new WeakMap(); // a button in the header or the list → its title and label without a state
function labelState(node, state) {
  setState(node, state);
  if (!plainLabels.has(node)) plainLabels.set(node, { title: node.title, label: node.getAttribute('aria-label') });
  const plain = plainLabels.get(node);
  node.title = AgentState.label(plain.title, state, ' · ');
  if (plain.label) node.setAttribute('aria-label', AgentState.label(plain.label, state));
}

function markCards(live) {
  if (turn) for (const c of turn.cards.values()) setState(c.pill.parentNode, AgentState.card(c.status, live));
}

function drawStates() {
  const live = Boolean(turn) && !turn.ended && following > 0;
  markCards(live);
  const states = AgentState.of(turn && { live, seen: turn.seen, status: turn.status, dispatch: turn.dispatch, lead: turn.lead, cards: [...turn.cards.values()] },
    [...recCards.values()].filter((e) => e.state === 'pending' && e.round === round).map((e) => e.rec.by || 'coen'));
  labelState($('coen-open'), states.coen);
  for (const chip of document.querySelectorAll('.chip[data-who], .chip.custom')) labelState(chip, states[chip.dataset.who || chip.dataset.key]);
  const lead = $('head-avatars').querySelector('.focus-lead');
  if (lead) labelState(lead, states[space && space.focus]);
  drawSpot(states);
}

// ---- The spotlight: while somebody works, or something waits for the owner, the bar shows that agent large with what
// it is doing, and the others small beside it. Who gets it, and for how long, is decided in agent-state.js.
let spot = null;
let spotTimer = 0;
const othersShown = () => (window.innerWidth <= 560 ? 2 : 4);

const waitingFrom = (who) => [...recCards.values()].filter((e) => e.state === 'pending' && e.round === round && (e.rec.by || 'coen') === who);
const lastCard = (who) => (turn ? [...turn.cards.values()].reverse().find((c) => c.who === who) : null);

// The words the agent's own line in the chat has now, so the two never disagree.
function stepOf(who) {
  const holder = who === 'coen' ? coenMsg : [...(turn ? turn.cards.values() : [])].reverse().find((c) => c.who === who && c.status === 'working');
  if (proposalHint.isConnected && proposalHint.dataset.owner === nameOf(who)) return 'Preparing a proposal…';
  const line = activityLines.get(who === 'coen' ? 'coen' : holder && holder.cid);
  if (line) return line.textContent;
  const tools = holder && holder.tools;
  if (tools && liveTools.has(tools)) return `${ToolStep.doing(tools.last.name, tools.last.detail)}…`;
  return who === 'coen' ? 'Thinking…' : '';
}

// The icon with its ring, in a wrapper that carries the colour and the state.
function spotIcon(who) {
  const icon = el('span', `spot-icon${toneOf(who)}`);
  icon.dataset.who = who;
  icon.append(avatarFor(who));
  return icon;
}

function drawSpot(states) {
  clearTimeout(spotTimer);
  const now = Date.now();
  spot = turn ? AgentState.star(states, { called: [...turn.cards.values()].map((c) => c.who), finished: turn.finished, ended: turn.endedAt }, spot, now) : null;
  if (spot && spot.until) spotTimer = setTimeout(markAgents, spot.until - now + 20);
  const head = document.querySelector('.coen-head');
  const button = $('spot-lead');
  const others = $('spot-others');
  const focused = head.contains(document.activeElement);
  head.classList.toggle('on-stage', Boolean(spot));
  if (!spot) {
    button.replaceChildren();
    delete button.dataset.who;
    others.replaceChildren();
    if (focused) $('coen-open').focus();
    return;
  }
  const { who } = spot;
  // Only a change of agent makes new nodes: they come in with a short movement, and a new line must not.
  if (button.dataset.who !== who) {
    button.className = `spot-lead${toneOf(who)}`;
    button.dataset.who = who;
    const bubble = el('span', 'spot-bubble');
    bubble.append(el('span', 'spot-name'), el('span', 'spot-line'));
    button.replaceChildren(spotIcon(who), bubble);
    button.title = `Show ${nameOf(who)}'s part in the chat`;
  }
  const state = states[who];
  setState(button.querySelector('.spot-icon'), state);
  button.dataset.now = state;
  button.querySelector('.spot-name').textContent = AgentState.label(nameOf(who), state, ' · ');
  const text = AgentState.line(state, { step: stepOf(who), waiting: waitingFrom(who).map((e) => e.rec.summary).filter(Boolean), maker: MAKERS.has(who) });
  const line = button.querySelector('.spot-line');
  if (line.textContent !== text) line.textContent = text;

  // In the order they were called in, so nobody changes places; when there are too many, those at work go first.
  const max = othersShown();
  const rank = ['working', 'needs', 'problem', 'done'];
  const rest = Object.keys(states).filter((w) => w !== who);
  const shown = [...rest].sort((a, b) => rank.indexOf(states[a]) - rank.indexOf(states[b])).slice(0, max);
  const have = new Map([...others.querySelectorAll('.spot-other')].map((n) => [n.dataset.who, n]));
  const nodes = rest.filter((w) => shown.includes(w)).map((w) => {
    let one = have.get(w);
    if (!one) {
      one = el('button', `spot-other${toneOf(w)}`);
      one.type = 'button';
      one.dataset.who = w;
      one.append(spotIcon(w), el('span', 'spot-other-name', nameOf(w)));
      one.addEventListener('click', () => showPart(w));
    }
    setState(one.querySelector('.spot-icon'), states[w]);
    one.title = AgentState.label(nameOf(w), states[w], ' · ');
    one.setAttribute('aria-label', AgentState.label(nameOf(w), states[w]));
    return one;
  });
  if (rest.length > max) nodes.push(el('span', 'spot-more', `+${rest.length - max}`));
  // Left alone when nothing changed: moving a node would start its ring again and drop the keyboard focus.
  const same = nodes.length === others.children.length && nodes.every((n, i) => n === others.children[i] || (!n.dataset.who && n.textContent === others.children[i].textContent));
  if (!same) others.replaceChildren(...nodes);
  if (focused && !(head.contains(document.activeElement) && document.activeElement.offsetParent)) button.focus();
}

// From an icon in the spotlight to that agent's part: its proposal that waits, else its card, else the latest words.
function showPart(who) {
  const [waiting] = waitingFrom(who);
  const card = lastCard(who);
  const target = waiting ? waiting.el : card ? card.el : null;
  if (!target) { thread.scrollTop = thread.scrollHeight; return; }
  if (!waiting && !card.inline) { setRail(true); turn.group.open = true; }
  target.tabIndex = -1;
  target.focus({ preventScroll: true });
  target.scrollIntoView({ block: 'nearest', behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
  target.classList.add('pointed');
  setTimeout(() => target.classList.remove('pointed'), 1200);
}
$('spot-lead').addEventListener('click', () => { if (spot) showPart(spot.who); });

function setRail(open) {
  layout.classList.toggle('rail-open', open);
}

function placeGroup(g) {
  (narrow.matches ? g.slot : groupsEl).appendChild(g.group);
}

// `auto`: a turn the room started itself (Coen's nudge after a maker finished), not a message from the owner.
function startTurn(text, auto = false, files = null) {
  const userMsg = el('div', auto ? 'msg room' : 'msg user');
  // `auto` is true for Coen's nudge and 'chain' for a chain's next maker.
  userMsg.appendChild(el('div', 'bubble', auto === 'chain' ? `Room: ${text}` : auto ? `Room → Coen: ${text}` : text));
  // Names and sizes only: the files themselves were deleted when that turn ended. Nothing for a message without
  // files, such as every message from before attachments existed (see attach-label.js).
  const attached = AttachLabel.line(files);
  if (attached) userMsg.appendChild(el('div', 'attached', attached));
  appendToThread(userMsg);
  settleAllTools();
  markCards(false);
  if (turn && turn.group) turn.group.open = false;
  turnCount += 1;
  if (!auto) round += 1;
  turn = { n: turnCount, text, marker: null, slot: null, group: null, cards: new Map(), finished: [], ended: false, own: !auto };
  coenMsg = null;
  setRail(false);
  markAgents();
}

function ensureCoenMsg() {
  if (!coenMsg) {
    // In a room with a focus agent, Coen's own messages start with his avatar and name, like the focus agent's
    // (the CSS shows it only there).
    const msg = appendToThread(el('div', 'msg coen'));
    const head = el('div', 'focus-head msg-name');
    head.append(avatarFor('coen'), el('span', 'name', 'Coen'));
    msg.appendChild(head);
    coenMsg = { el: msg, bubble: null, tools: null, isCoen: true };
  }
  return coenMsg;
}

function ensureTurn() {
  if (!turn) startTurn('(earlier message)');
  return turn;
}

function updateMarker(t) {
  if (!t.marker) return;
  const cards = [...t.cards.values()].filter((c) => !c.inline);
  const names = [...new Set(cards.map((c) => nameOf(c.who)))].join(', ');
  const replied = cards.filter((c) => c.status === 'replied').length;
  const verb = cards.every((c) => MAKERS.has(c.who)) ? 'Sent to' : 'Consulted';
  t.marker.textContent = `${verb} ${names} · ${replied}/${cards.length} ${verb === 'Sent to' ? 'done' : 'replied'}`;
}

function focusGroup(t) {
  setRail(true);
  t.group.open = true;
  t.group.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  t.group.classList.add('flash');
  setTimeout(() => t.group.classList.remove('flash'), 1200);
}

// `focus`: the room's focus agent, whose reply is the answer, so it goes in the main chat instead of the rail.
function addConsult(who, cid, prompt, focus = false) {
  const t = ensureTurn();
  // Only an approved proposal starts a maker: this turn is the maker's own, not a message.
  if (MAKERS.has(who) && !t.dispatch) {
    t.dispatch = true;
    if (t.own) round -= 1;
  }
  markAgents();
  if (focus) {
    t.lead = who;
    coenMsg = null;
    const msg = { who, cid, prompt, status: 'working', inline: true, el: appendToThread(el('div', `msg focus ${who}${BUILT_IN.has(who) ? '' : ' custom'}${toneOf(who)}`)), bubble: null, tools: null };
    const head = el('div', 'focus-head');
    msg.pill = el('span', 'pill working', 'working');
    head.append(avatarFor(who), el('span', 'name', nameOf(who)), el('span', 'via', 'via Coen'), msg.pill);
    msg.el.appendChild(head);
    t.cards.set(cid, msg);
    say(Announce.handOff(nameOf(who)));
    return;
  }
  if (!t.marker) {
    // Coen's next words come after the marker, in a new message.
    coenMsg = null;
    t.marker = appendToThread(el('button', 'marker'));
    t.marker.type = 'button';
    // The marker opens the panel on this turn's replies, and closes the panel when it is already showing them.
    t.marker.addEventListener('click', () => (layout.classList.contains('rail-open') && t.group.open ? setRail(false) : focusGroup(t)));
    t.slot = appendToThread(el('div', 'inline-slot'));
    t.group = el('details', 'group');
    t.group.open = true;
    t.group.appendChild(el('summary', null, `Turn ${t.n} · ${t.text}`));
    t.group.appendChild(el('div', 'cards'));
    groups.push(t);
    placeGroup(t);
  }
  const cls = `card ${who}${MAKERS.has(who) ? ' maker' : ''}${BUILT_IN.has(who) ? '' : ' custom'}${toneOf(who)}`;
  const card = { who, cid, prompt, status: 'working', el: el('div', cls), bubble: null, tools: null };
  const head = el('div', 'card-head');
  card.pill = el('span', 'pill working', 'working');
  head.append(avatarFor(who), el('span', 'name', nameOf(who)), card.pill);
  const brief = el('details', 'brief');
  brief.append(el('summary', null, (MAKERS.has(who) ? 'Brief: ' : 'Coen asks: ') + (prompt.split('\n')[0] || '')), el('div', null, prompt));
  card.el.append(head, brief);
  t.group.querySelector('.cards').appendChild(card.el);
  t.cards.set(cid, card);
  updateMarker(t);
  setRail(true);
}

function setCardStatus(card, status) {
  card.status = status;
  if (status === 'replied' && turn) turn.finished.push(card.who);
  if (status !== 'working') settleEnlargeOf(card);
  card.pill.className = `pill ${status}`;
  card.pill.textContent = MAKERS.has(card.who) && status === 'replied' ? 'done' : status;
  markAgents();
}

function cardFor(ev) {
  if (!turn) return null;
  return turn.cards.get(ev.cid) || [...turn.cards.values()].reverse().find((c) => c.who === ev.who) || null;
}

function endTurn(ev) {
  settleAllTools();
  for (const b of [...unsettled]) settleEnlarge(b);
  clearProposalHint();
  loadChats();
  if (turn && !turn.ended) {
    turn.ended = true;
    turn.status = ev.status;
    turn.seen = following > 0;
    markAgents();
    for (const card of turn.cards.values()) {
      if (card.status !== 'working') continue;
      if (ev.status === 'ok') setCardStatus(card, card.bubble ? 'replied' : 'failed');
      else setCardStatus(card, ev.status === 'error' ? 'failed' : ev.status);
    }
    turn.endedAt = Date.now();
    if (ev.status === 'ok' && !turn.lead) turn.finished.push('coen');
    if (turn.marker) updateMarker(turn);
    const cards = [...turn.cards.values()];
    const answered = cards.filter((c) => c.inline && c.status === 'replied').pop();
    say(Announce.turnEnd(ev.status, cards.filter((c) => !c.inline).map((c) => ({ name: nameOf(c.who), maker: MAKERS.has(c.who), replied: c.status === 'replied' })), answered ? nameOf(answered.who) : ''));
  }
  const parts = [];
  if (ev.turns) parts.push(`${ev.turns} turn${ev.turns === 1 ? '' : 's'}`);
  if (typeof ev.costUsd === 'number' && ev.costUsd > 0) {
    // A run on an API key is real spend, not what the plan's usage would have cost. A chat that only ever ran on
    // a key has a plain total; one with runs in both modes says which part of its total was spent.
    const keySpend = typeof ev.keyCostUsd === 'number' && ev.keyCostUsd > 0 ? ev.keyCostUsd : 0;
    const allSpend = keySpend > 0 && typeof ev.totalCostUsd === 'number' && Math.abs(ev.totalCostUsd - keySpend) < 0.005;
    const total = typeof ev.totalCostUsd !== 'number' ? ''
      : allSpend ? ` (chat total $${ev.totalCostUsd.toFixed(2)})`
        : ` (chat total ~$${ev.totalCostUsd.toFixed(2)}${keySpend ? `, of which $${keySpend.toFixed(2)} API spend` : ''})`;
    parts.push(ev.auth === 'api-key' ? `$${ev.costUsd.toFixed(3)} API spend${total}` : `~$${ev.costUsd.toFixed(3)} equiv.${total}`);
  }
  const label = { stopped: 'Stopped', interrupted: 'Interrupted (the room server stopped)', error: 'Ended with an error' }[ev.status];
  if (label) parts.unshift(label);
  if (parts.length) appendToThread(el('div', label ? 'meta warn' : 'meta', parts.join(' · ')));
  coenMsg = null;
}

function handle(ev) {
  if (ev.type === 'activity') { showActivity(ev); return; }
  if ((ev.type === 'decision' || ev.type === 'rec_result') && typeof ev.ts === 'number' && ev.ts > lastDecisionTs) lastDecisionTs = ev.ts;
  // Anything else from an agent means that what it had just started on has arrived, or is over.
  if (ev.type === 'user' || ev.type === 'end') clearAllActivity();
  else if (ev.who === 'coen' || ev.type === 'consult' || ev.type === 'recommendation') clearActivity('coen');
  else if (ev.who) { const card = cardFor(ev); if (card) clearActivity(card.cid); }
  if (ev.type === 'user') {
    startTurn(ev.text, ev.auto || false, ev.files);
  } else if (ev.type === 'break') {
    if (ev.who === 'coen') { settleTools(coenMsg && coenMsg.tools); coenMsg = null; }
    else { const card = cardFor(ev); if (card) { settleTools(card.tools); if (card.bubble) settleEnlarge(card.bubble); card.bubble = null; card.tools = null; } }
  } else if (ev.type === 'text') {
    if (ev.who === 'coen') addText(ensureCoenMsg(), ev.text);
    else { const card = cardFor(ev); if (card) addText(card, ev.text); }
  } else if (ev.type === 'tool') {
    if (ev.who === 'coen') addTool(ensureCoenMsg(), ev.name, ev.detail);
    else { const card = cardFor(ev); if (card) addTool(card, ev.name, ev.detail); }
  } else if (ev.type === 'recommendation') {
    clearProposalHint();
    settleTools(coenMsg && coenMsg.tools);
    coenMsg = null;
    addRecCard(ev.rec);
  } else if (ev.type === 'decision') {
    const entry = recCards.get(ev.recId);
    if (entry) {
      setRecState(entry, ev.decision);
      showDecided(entry, ev);
      if (ev.note) entry.status.replaceChildren(el('span', null, 'Your note to Coen: ' + ev.note));
      // A dismissal from before reasons existed, or one without a reason, has none and shows nothing.
      if (ev.decision === 'dismissed' && typeof ev.reason === 'string' && ev.reason) {
        entry.said.textContent = 'Your reason: ' + ev.reason;
        entry.said.hidden = false;
      }
      if (ev.decision === 'approved' && entry.rec.action === 'email_draft') {
        // Until when the room keeps the text; a decision from before texts were kept has none.
        if (typeof ev.keepUntil === 'string') entry.keepUntil = ev.keepUntil;
        showEmailLinks(entry);
      }
    }
  } else if (ev.type === 'rec_result') {
    showRecResult(ev);
  } else if (ev.type === 'draft') {
    const holder = ev.who === 'coen' ? ensureCoenMsg() : cardFor(ev);
    if (holder) addDraftChip(holder, ev.name);
  } else if (ev.type === 'consult') {
    settleTools(coenMsg && coenMsg.tools);
    addConsult(ev.who, ev.cid, ev.prompt || '', Boolean(ev.focus));
  } else if (ev.type === 'consult_done') {
    const card = cardFor(ev);
    if (card) { settleTools(card.tools); setCardStatus(card, ev.status || 'replied'); updateMarker(turn); }
  } else if (ev.type === 'notice') {
    appendToThread(el('div', 'notice', ev.text));
    say(ev.text);
  } else if (ev.type === 'error') {
    say(`Error: ${ev.error}`);
    const card = ev.who !== 'coen' && cardFor(ev);
    if (card) card.el.appendChild(el('div', 'bubble err', ev.error));
    else appendToThread(el('div', 'bubble err', ev.error));
  } else if (ev.type === 'end') {
    endTurn(ev);
  }
}

narrow.addEventListener('change', () => groups.forEach(placeGroup));

// The hint about Shift+Enter needs room: in a narrow message box it wrapped onto a second line that was cut off,
// so there the box only says what it is for. The full hint takes about 330px at the page's font size.
// Set once now and again whenever the box or the window changes size (a tab in the background runs no observers).
const INPUT_HINT = input.placeholder;
const fitInputHint = () => { input.placeholder = input.clientWidth < 345 ? 'Message the team…' : INPUT_HINT; };
fitInputHint();
new ResizeObserver(fitInputHint).observe(input);
window.addEventListener('resize', fitInputHint);

// ---- Proposal cards: Coen proposes, the owner approves or asks for a revision, the server acts.

const recCards = new Map();
// The owner's name, from /api/room: shown where a record saved before decisions carried an actor has none.
let ownerName = 'the owner';
const REC_STATES = {
  pending: 'waiting for you', approved: 'approved', running: 'in progress', done: 'done',
  failed: 'failed', stopped: 'stopped', revised: 'revision requested', dismissed: 'dismissed',
};

function recField(label, value) {
  const row = el('div', 'rec-field');
  row.append(el('span', 'rec-label', label), el('span', null, value));
  return row;
}

function recDetails(label, markdown) {
  const details = el('details', 'rec-details');
  const body = el('div', 'md');
  body.innerHTML = renderMd(markdown);
  details.append(el('summary', null, label), body);
  return details;
}

function addRecCard(rec) {
  const card = el('div', 'rec');
  const pill = el('span', 'pill');
  const head = el('div', 'rec-head');
  // Older Notion proposals had a single post in top-level fields.
  const posts = rec.action === 'notion_draft' ? (rec.posts || [{ channel: rec.channel, title: rec.title, content: rec.content, account: rec.account }]) : [];
  const makers = rec.action === 'dispatch' ? [rec.agent, rec.then].filter(Boolean).map(nameOf).join(' → ') : '';
  const title = rec.action === 'dispatch' ? `Proposal · send to ${makers}`
    : rec.action === 'create_agent' ? `Proposal · new ${rec.agent.role}`
    : rec.action === 'notion_draft' ? `Proposal · Notion draft${posts.length > 1 ? `s (${posts.length} posts)` : ''}`
    : rec.action === 'notion_row' ? `Proposal · Notion row${(rec.rows || []).length > 1 ? `s (${rec.rows.length})` : ''}`
    : rec.action === 'email_draft' ? 'Proposal · email draft'
    : rec.action === 'send_draft' ? `Proposal · send ${rec.kind === 'reply' ? 'a reply' : 'an email'}`
    : rec.action === 'write_draft' ? `Proposal · write ${rec.kind === 'reply' ? 'a reply' : 'an email'} as a draft`
    : rec.action === 'archive_thread' ? 'Proposal · archive a thread'
    : rec.action === 'notion_page' ? 'Proposal · Notion page'
    : rec.action === 'notion_page_update' ? 'Proposal · update a Notion page'
    : rec.action === 'save_file' ? 'Proposal · save a file'
    : rec.action === 'github_comment' ? 'Proposal · GitHub comment' : 'Proposal · GitHub issue';
  head.append(el('span', 'rec-kind', rec.by ? title.replace(/^Proposal/, `Proposal from ${nameOf(rec.by)}`) : title), pill);
  // Under the summary, for a dismissed card only: why it was dismissed (when the owner said), and a way to read
  // what was proposed again, as the card folds to its header and summary.
  const said = el('p', 'rec-said');
  said.hidden = true;
  const more = el('button', 'rec-more', 'Show what was proposed');
  more.type = 'button';
  more.hidden = true;
  more.setAttribute('aria-expanded', 'false');
  card.append(head, el('p', 'rec-summary', rec.summary), said, more);
  if (rec.action === 'dispatch') {
    card.append(recField(rec.then ? 'Chain' : 'Maker', `${makers} · writes into drafts/`), recDetails('Brief', rec.brief));
    if (rec.then) card.append(recField('Then', `${nameOf(rec.then)} works from ${nameOf(rec.agent)}'s draft automatically`));
    if (rec.then_brief) card.append(recDetails(`Context for ${nameOf(rec.then)}`, rec.then_brief));
  } else if (rec.action === 'create_agent') {
    const a = rec.agent;
    const nameField = recField('Name', '');
    if (a.avatar) {
      const img = el('img', 'rec-avatar');
      img.dataset.preset = a.avatar;
      img.src = presetSrc(inChosenPack(a.avatar));
      img.alt = '';
      img.width = 28;
      img.height = 28;
      nameField.lastChild.append(img);
    }
    nameField.lastChild.append(a.name);
    card.append(
      nameField,
      recField('Role', a.role === 'maker' ? 'Maker · works only after you approve a dispatch' : 'Advisor · Coen can consult it'),
      recField('Does', a.does),
      recField('Tools', a.tools.map((t) => toolLabel(t)).join(', ') || 'none'),
      recField('Model', modelLabel(a.model)),
      recDetails('Instructions, rules and script', a.instructions),
    );
  } else if (rec.action === 'notion_draft') {
    // Proposals from before the room's own databases carry no name or draft value: the key and Status = draft.
    card.append(recField('Database', rec.databaseName || rec.database), recField('Saved as', `${rec.draftLabel || 'Status = draft'} (you schedule it yourself)`));
    for (const post of posts) {
      const details = el('details', 'rec-details');
      const account = post.account ? ` · ${post.account}` : '';
      details.append(el('summary', null, `${post.channel}${account} · ${post.title}`), el('div', 'post-text', post.content));
      card.append(details);
    }
    if (rec.image_prompt) card.append(recDetails('Image prompt (on every row)', rec.image_prompt));
  } else if (rec.action === 'notion_row') {
    // Every value the agent proposed, per row; then what the Exec Room sets on every row besides (the draft value first).
    card.append(recField('Database', rec.databaseName || rec.database));
    (rec.rows || []).forEach((row, i) => {
      const details = el('details', 'rec-details');
      details.open = (rec.rows || []).length === 1;
      const values = Object.entries(row);
      const first = values.length ? String(values[0][1]) : `Row ${i + 1}`;
      details.append(el('summary', null, first.length > 80 ? `${first.slice(0, 77)}…` : first));
      for (const [col, v] of values) details.append(recField(col, Array.isArray(v) ? v.join(', ') : typeof v === 'boolean' ? (v ? 'yes' : 'no') : String(v)));
      card.append(details);
    });
    const fixed = (rec.fixed || []).map((f) => `${f.column} = ${Array.isArray(f.value) ? f.value.join(', ') : typeof f.value === 'boolean' ? (f.value ? 'yes' : 'no') : f.value}${f.draft ? ' (the draft value)' : ''}`);
    if (fixed.length) card.append(recField('Set by the room', fixed.join(' · ')));
    card.append(el('p', 'rec-note', 'Checked again against the database in Notion when you approve. Other columns stay empty.'));
  } else if (rec.action === 'email_draft') {
    // A preview only: approving records the decision, and the links to open the draft appear after that.
    // After a decision the server removes addresses and text from the transcript: a reload shows domains only.
    if (!rec.to && rec.domains) {
      card.append(recField('To', `${rec.domains.join(', ')} · addresses and text removed after your decision`), recField('Subject', rec.subject || ''));
    } else {
      // What leaves the card when the room gives up the draft (see showEmailLinks): the addresses and the text.
      const priv = [recField('Send from', rec.from || 'not set: add the consulting address in the room settings'), recField('To', (rec.to || []).join(', '))];
      if (rec.cc && rec.cc.length) priv.push(recField('Cc', rec.cc.join(', ')));
      const preview = el('details', 'rec-details');
      preview.open = true;
      preview.append(el('summary', null, 'Email text (plain text)'), el('div', 'post-text', rec.body || ''));
      [...priv, preview].forEach((n) => n.classList.add('email-private'));
      card.append(...priv, recField('Subject', rec.subject || ''), preview,
        el('p', 'rec-note', 'Nothing is sent from the room. Approving only records your decision; then you open the draft in Outlook or your mail app and send it yourself.'));
      // Said before approving, so it is no surprise after: a long draft can only be copied.
      let opens = true;
      try {
        const d = { to: rec.to || [], cc: rec.cc || [], subject: rec.subject || '', body: rec.body || '' };
        opens = EmailLinks.outlookFits(EmailLinks.outlookUrl(d)) || EmailLinks.mailtoFits(EmailLinks.mailtoUrl(d));
      } catch { opens = false; }
      if (!opens) card.append(el('p', 'rec-note email-long', 'This draft is too long to open in Outlook or a mail app directly: after approving, use Copy and paste it into a new email.'));
    }
  } else if (rec.action === 'send_draft') {
    // A draft already in a Resend inbox, as the server read it from Resend: exactly what approving sends.
    card.append(recField('Send from', rec.from || 'the Resend inbox'), recField('To', (rec.to || []).join(', ')));
    if (rec.cc && rec.cc.length) card.append(recField('Cc', rec.cc.join(', ')));
    if (rec.bcc && rec.bcc.length) card.append(recField('Bcc', rec.bcc.join(', ')));
    const text = el('details', 'rec-details');
    text.open = true;
    text.append(el('summary', null, rec.html ? 'Email text (its HTML version, shown as plain text)' : 'Email text'), el('div', 'post-text', rec.text || ''));
    card.append(recField('Subject', rec.subject || ''), text,
      el('p', 'rec-note', `${rec.kind === 'reply' ? 'A reply in its thread, only to people already in it. ' : ''}Approving sends it now from Resend, and a sent email can't be recalled. It is sent only if the draft in Resend is still exactly this; otherwise nothing goes out and this card says why.`));
  } else if (rec.action === 'write_draft') {
    // Coen's own text, saved as a draft in the Resend inbox when approved. Nothing is sent from this card.
    card.append(recField('Draft in', rec.from || 'the Resend inbox'), recField('To', (rec.to || []).join(', ')));
    if (rec.cc && rec.cc.length) card.append(recField('Cc', rec.cc.join(', ')));
    const text = el('details', 'rec-details');
    text.open = true;
    text.append(el('summary', null, 'Email text'), el('div', 'post-text', rec.body || ''));
    card.append(recField('Subject', rec.subject || rec.shownSubject || ''), text,
      el('p', 'rec-note', `${rec.kind === 'reply' ? 'A reply in its thread, only to people already in it. ' : ''}Approving saves this as a draft in the inbox in Resend. Nothing is sent: you can still change it there, and sending it is a card of its own.`));
  } else if (rec.action === 'archive_thread') {
    // A thread in a Resend inbox, as the server read it from Resend: what approving moves to the archive.
    const count = rec.emails ? `${rec.emails}${rec.moreEmails ? '+' : ''} email${rec.emails === 1 && !rec.moreEmails ? '' : 's'}` : '';
    card.append(recField('Inbox', rec.from || 'the Resend inbox'), recField('Thread', rec.subject || '(no subject)'));
    if (rec.senders && rec.senders.length) card.append(recField('From', rec.senders.join(', ')));
    if (count) card.append(recField('Emails', count));
    card.append(el('p', 'rec-note', 'Approving moves this thread to the archive in Resend. Nothing is deleted, and you can move it back to the inbox there.'));
  } else if (rec.action === 'notion_page') {
    // Link the parent so the destination can be checked before approving.
    const under = el('a', null, 'open the parent page');
    under.href = `https://www.notion.so/${rec.parent}`;
    under.target = '_blank';
    under.rel = 'noopener noreferrer';
    const where = recField('Under', '');
    where.lastChild.append(under, ' · a new page, nothing existing changes');
    card.append(where, recField('Title', rec.title), recDetails('Page content', rec.content));
  } else if (rec.action === 'notion_page_update') {
    // Link the page so what is there now can be read before approving.
    const page = el('a', null, 'open the page as it is now');
    page.href = `https://www.notion.so/${rec.page}`;
    page.target = '_blank';
    page.rel = 'noopener noreferrer';
    const where = recField('Page', '');
    where.lastChild.append(page, ' · a page this room created');
    card.append(where, recField('Title', rec.title), recDetails('New version', rec.content),
      el('p', 'rec-note', 'The new version goes on top of the page. What is there now is kept under it, as "Previous version".'));
  } else if (rec.action === 'save_file') {
    // From a link: the full link and its site, so the owner sees where it comes from before the server fetches it.
    // The link isn't clickable: opening it here would download it in the browser, outside the room's checks.
    if (rec.url) {
      let site = '';
      try { site = new URL(rec.url).hostname; } catch { /* the server only stores links it could parse */ }
      card.append(recField('From', site ? `${site} · ${rec.url}` : rec.url));
      card.append(el('p', 'rec-note', 'Downloaded when you approve. Saved only if it really is that kind of file and at most 25 MB.'));
    } else {
      const from = recField('From', '');
      addDraftChip({ el: from.lastChild }, rec.draft);
      card.append(from);
    }
    card.append(recField('Save as', rec.name), recField('In', rec.where || rec.folder));
    card.append(el('p', 'rec-note', rec.url ? 'If a file with that name is there already, this one gets “(2)” added; nothing is overwritten.'
      : rec.ext === 'docx' ? 'Made into a Word file with its headings, lists, links and tables; images become their description. The draft stays in drafts/. Nothing is overwritten.'
        : 'Copied as it is; the draft stays in drafts/. Nothing is overwritten.'));
  } else if (rec.action === 'github_comment') {
    // Link the issue so it can be checked before approving.
    const issue = el('a', null, `${rec.repo}#${rec.issue}`);
    issue.href = `https://github.com/${rec.repo}/issues/${rec.issue}`;
    issue.target = '_blank';
    issue.rel = 'noopener noreferrer';
    const on = recField('On issue', '');
    on.lastChild.append(issue, rec.public ? ' · public repo (checked when you approve)' : ' · repo must be private (checked when you approve)');
    if (rec.public) card.append(el('p', 'rec-warning', 'This comment will be public: anyone can read it. Check it for anything internal before approving.'));
    card.append(on, recDetails('Comment', rec.body));
  } else {
    const repo = rec.repo;
    if (rec.public) {
      card.append(el('p', 'rec-warning', 'This issue will be public: anyone can read it. Check the body for anything internal before approving.'));
      card.append(recField('Repository', `${repo} · public (checked when you approve)`));
    } else {
      card.append(recField('Repository', `${repo} · must be private (checked when you approve)`));
    }
    card.append(recField('Title', rec.title), recDetails('Issue body', rec.body));
  }

  const actions = el('div', 'rec-actions');
  const approveLabel = {
    dispatch: `Approve · send to ${makers}`,
    notion_draft: posts.length > 1 ? `Approve · save ${posts.length} Notion drafts` : 'Approve · save as Notion draft',
    notion_row: (rec.rows || []).length > 1 ? `Approve · save ${rec.rows.length} rows as drafts` : 'Approve · save the row as a draft',
    notion_page: 'Approve · create Notion page',
    notion_page_update: 'Approve · update the page, keep the old version',
    email_draft: 'Approve · nothing is sent',
    send_draft: 'Approve · send it now',
    write_draft: 'Approve · save as a draft, nothing is sent',
    archive_thread: 'Approve · archive the thread',
    github_issue: rec.public ? 'Approve · publish public issue' : 'Approve · create issue',
    github_comment: rec.public ? 'Approve · post public comment' : 'Approve · post comment',
    create_agent: rec.action === 'create_agent' ? `Approve · add ${rec.agent.name} to the room` : '',
    save_file: rec.url ? 'Approve · download and save' : 'Approve · save the file',
  };
  const approve = el('button', 'approve', approveLabel[rec.action]);
  const revise = el('button', 'ghost', 'Revise');
  const dismiss = el('button', 'ghost rec-dismiss', 'Dismiss');
  dismiss.title = 'Close this proposal without doing anything. This is final.';
  approve.type = 'button';
  revise.type = 'button';
  dismiss.type = 'button';
  // Coen can't change a draft in a Resend inbox, so a send card has no Revise: dismiss it, and ask for a new one.
  // An archive card names a thread and nothing else to revise: approve it, or dismiss it.
  actions.append(...(['send_draft', 'archive_thread'].includes(rec.action) ? [approve, dismiss] : [approve, revise, dismiss]));

  const form = el('form', 'rec-revise');
  form.hidden = true;
  const note = el('textarea');
  note.rows = 3;
  note.placeholder = `What should ${rec.by ? nameOf(rec.by) : 'Coen'} change?`;
  const sendNote = el('button', 'approve', 'Send to Coen');
  sendNote.type = 'submit';
  const formError = el('div', 'form-error');
  form.append(note, formError, sendNote);

  // Dismiss asks first, in a form like Revise: nothing is dismissed until "Dismiss for good", with or without a reason.
  const dismissForm = el('form', 'rec-revise rec-dismiss-form');
  dismissForm.hidden = true;
  const reason = el('textarea');
  reason.rows = 2;
  reason.placeholder = 'Why are you dismissing this? (optional)';
  reason.setAttribute('aria-label', 'Why are you dismissing this? (optional)');
  const dismissError = el('div', 'form-error');
  const dismissButtons = el('div', 'rec-form-buttons');
  const dismissGo = el('button', 'approve', 'Dismiss for good');
  dismissGo.type = 'submit';
  const dismissCancel = el('button', 'ghost', 'Cancel');
  dismissCancel.type = 'button';
  dismissButtons.append(dismissGo, dismissCancel);
  // Whoever proposed it is told with the next message in this chat, reason or not (the server adds a note for Coen).
  dismissForm.append(reason, el('p', 'rec-note', "This is final: the proposal is closed and can't be reopened."),
    el('p', 'rec-note', `${rec.by ? nameOf(rec.by) : 'Coen'} hears about this with your next message.`), dismissError, dismissButtons);

  const status = el('div', 'rec-status');
  card.append(actions, form, dismissForm, status);
  appendToThread(card);
  const entry = { rec, el: card, pill, actions, form, dismissForm, status, said, more, round };
  recCards.set(rec.recId, entry);
  setRecState(entry, rec.state || 'pending');
  if ((rec.state || 'pending') === 'pending') say(Announce.proposal(rec.by ? nameOf(rec.by) : 'Coen', title.replace(/^Proposal · /, '').replace(/ → /g, ' then '), rec.summary));

  approve.addEventListener('click', () => decide(entry, 'approve', {}));
  // One form at a time: opening one closes the other.
  dismiss.addEventListener('click', () => {
    dismissForm.hidden = !dismissForm.hidden;
    form.hidden = true;
    if (!dismissForm.hidden) reason.focus();
  });
  const closeDismiss = () => { dismissForm.hidden = true; dismissError.textContent = ''; dismiss.focus(); };
  dismissCancel.addEventListener('click', closeDismiss);
  dismissForm.addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.preventDefault(); closeDismiss(); } });
  reason.addEventListener('input', () => { dismissError.textContent = ''; });
  dismissForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    const why = reason.value.trim();
    if (why.length > 4000) { dismissError.textContent = 'That reason is too long (4000 characters max).'; return; }
    dismissGo.disabled = true;
    await decide(entry, 'dismiss', why ? { reason: why } : {});
    dismissGo.disabled = false;
  });
  more.addEventListener('click', () => {
    const open = card.classList.toggle('unfolded');
    more.textContent = open ? 'Hide what was proposed' : 'Show what was proposed';
    more.setAttribute('aria-expanded', String(open));
  });
  revise.addEventListener('click', () => { form.hidden = !form.hidden; dismissForm.hidden = true; if (!form.hidden) note.focus(); });
  note.addEventListener('input', () => { formError.textContent = ''; });
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    if (!note.value.trim()) { formError.textContent = 'Write what should change first.'; return; }
    decide(entry, 'revise', { note: note.value.trim() });
  });
}

function setRecState(entry, state) {
  entry.state = state;
  markAgents();
  entry.pill.className = `pill ${state}`;
  entry.pill.textContent = REC_STATES[state] || state;
  const open = state === 'pending';
  entry.actions.hidden = !open;
  if (!open) { entry.form.hidden = true; entry.dismissForm.hidden = true; }
  // A dismissed card folds to its header and summary, with a button to read the rest again; this runs live, on
  // replay and for a stored state.
  entry.el.classList.toggle('dismissed', state === 'dismissed');
  entry.more.hidden = state !== 'dismissed';
}

// The only addresses a result may become a link to: a Notion page, or an issue or comment on GitHub. One check for
// the card and for the Decisions tab in Room settings.
const isNotionUrl = (u) => /^https:\/\/(app\.notion\.com|www\.notion\.so)\//.test(u || '');
const isGithubUrl = (u) => /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/(issues\/\d+(#issuecomment-\d+)?|pull\/\d+#issuecomment-\d+)$/.test(u || '');

// A time as the page shows it: day, month, year, hour and minute, in this browser's own format ('' when there is none).
function whenText(t) {
  const d = t == null || t === '' ? null : new Date(t);
  return d && !Number.isNaN(d.getTime()) ? d.toLocaleString([], { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : '';
}

// Who decided and when, next to the pill, so a folded (dismissed) card shows it too. Live and on replay; a decision
// saved before the actor existed shows the owner.
function showDecided(entry, ev) {
  if (!entry.decided) entry.decided = entry.pill.parentNode.appendChild(el('span', 'rec-decided'));
  const when = whenText(ev.ts);
  entry.decided.textContent = `${ev.decision} by ${ev.actor || ownerName}${ev.via === 'slack' ? ' in Slack' : ''}${when ? `, ${when}` : ''}`;
}

function showRecResult(ev) {
  const entry = recCards.get(ev.recId);
  if (!entry) return;
  setRecState(entry, ev.state);
  entry.status.replaceChildren();
  const isNotion = isNotionUrl(ev.url);
  if (entry.rec.action === 'write_draft' && (ev.saved || ev.error)) {
    entry.status.append(ev.saved ? el('span', null, `Saved as a draft in ${entry.rec.from || 'the inbox'}. Nothing was sent.`) : el('span', 'err-text', `Not saved: ${ev.error}`));
  } else if (entry.rec.action === 'archive_thread' && (ev.archived || ev.error)) {
    entry.status.append(ev.archived ? el('span', null, 'Archived in Resend. Nothing was deleted.') : el('span', 'err-text', `Not archived: ${ev.error}`));
  } else if (entry.rec.action === 'send_draft' && (ev.sent || ev.error)) {
    entry.status.append(ev.sent ? el('span', null, `Sent from ${entry.rec.from || 'the inbox'}.`) : el('span', 'err-text', `Not sent: ${ev.error}`));
  } else if (entry.rec.action === 'create_agent' && ev.agent) {
    entry.status.append(el('span', null, `${ev.agent.name} is in the room now.`));
    refreshAgents();
  } else if ((entry.rec.action === 'notion_draft' || entry.rec.action === 'notion_row') && (ev.urls || ev.state === 'done')) {
    const urls = ev.urls || (ev.url ? [ev.url] : []);
    const saved = urls.length || (ev.state === 'done' ? 1 : 0);
    const what = entry.rec.action === 'notion_row' ? 'Notion row' : 'Notion draft';
    entry.status.append(el('span', null, saved || ev.state === 'done' ? `Saved ${saved} ${what}${saved === 1 ? '' : 's'}.` : ''));
    urls.filter(isNotionUrl).forEach((u, i) => {
      const link = el('a', null, urls.length > 1 ? `Open ${i + 1}` : 'Open in Notion');
      link.href = u;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      entry.status.append(link);
    });
    if (ev.error) entry.status.append(el('span', 'err-text', "Stopped at: " + ev.error));
  } else if (entry.rec.action === 'notion_page_update' && (isNotion || ev.state === 'done')) {
    // `kept`: where the previous version went. "above" means it could not be copied, so nothing was removed.
    const how = ev.error ? 'Page partly updated. '
      : ev.kept === 'above' ? "New version added below the old one: the old one holds things the room can't copy, so nothing was removed. "
        : ev.kept === 'none' ? 'Page updated. ' : 'Page updated; the previous version is kept at the bottom. ';
    entry.status.append(el('span', null, how));
    if (isNotion) {
      const link = el('a', null, 'Open in Notion');
      link.href = ev.url;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      entry.status.append(link);
    }
    if (ev.error) entry.status.append(el('span', 'err-text', ' ' + ev.error));
  } else if (entry.rec.action === 'notion_page' && (isNotion || ev.state === 'done')) {
    entry.status.append(el('span', null, ev.error ? 'Page created. ' : 'Saved as a Notion page. '));
    if (isNotion) {
      const link = el('a', null, 'Open in Notion');
      link.href = ev.url;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      entry.status.append(link);
    }
    if (ev.error) entry.status.append(el('span', 'err-text', ' ' + ev.error));
  } else if (entry.rec.action === 'save_file' && typeof ev.shown === 'string') {
    entry.status.append(el('span', null, `Saved as ${ev.shown}${typeof ev.size === 'number' ? ` (${fileSize(ev.size)})` : ''}.`));
  } else if (isNotion || isGithubUrl(ev.url)) {
    const comment = /#issuecomment-/.test(ev.url);
    const link = el('a', null, isNotion ? 'Open in Notion' : comment ? 'Open the comment on GitHub' : 'Open the issue on GitHub');
    link.href = ev.url;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    entry.status.append(el('span', null, isNotion ? 'Saved as a Notion draft. ' : comment ? 'Comment posted. ' : 'Issue created. '), link);
  } else if (ev.error) {
    entry.status.append(el('span', 'err-text', "Couldn't carry this out: " + ev.error));
  } else if (ev.drafts) {
    entry.status.append(el('span', null, ev.drafts.length ? 'Saved: ' : 'Finished without saving a draft.'));
    for (const name of ev.drafts) addDraftChip({ el: entry.status }, name);
  }
  // Spoken once the action is over (not while a maker is still at it): the pill's word and the line under it,
  // without the links' own labels.
  if (['done', 'failed', 'stopped'].includes(ev.state)) {
    say(Announce.result(REC_STATES[ev.state], [...entry.status.querySelectorAll('span')].map((s) => s.textContent.trim()).join(' ')));
  }
}

// Approved email draft: buttons to open it in Outlook web or the mail app, and Copy. Nothing is sent from the room.
// Each link only when its whole URL is short enough to be carried reliably; otherwise it's greyed out and Copy leads.
// The buttons for an email draft whose text the room still has: Outlook web, the mail app and Copy. Each link only
// when its whole URL is short enough to be carried reliably; otherwise it's greyed out, with the reason next to it,
// and Copy is the main button.
function emailButtons(draft) {
  const copy = el('button', 'ghost', 'Copy');
  copy.type = 'button';
  copy.title = 'Copies the subject and the text';
  copy.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(EmailLinks.copyText(draft));
      copy.textContent = 'Copied';
      sayNow = true;
      say('Copied the subject and the text.');
    } catch {
      copy.textContent = "Couldn't copy: select the text in the preview";
    }
  });
  const link = (label, href) => {
    const a = el('a', 'ghost', label);
    a.href = href;
    if (href.startsWith('https:')) { a.target = '_blank'; a.rel = 'noopener noreferrer'; }
    return a;
  };
  const tooLong = [];
  const openOr = (label, href, fits, why) => {
    if (fits) return link(label, href);
    const off = el('button', 'ghost', label);
    off.type = 'button';
    off.disabled = true;
    off.title = why;
    tooLong.push(el('span', 'rec-note', why));
    return off;
  };
  const buttons = el('div', 'rec-actions email-links');
  let outlook;
  let mailto;
  try {
    outlook = EmailLinks.outlookUrl(draft);
    mailto = EmailLinks.mailtoUrl(draft);
  } catch {
    // encodeURIComponent throws on broken characters; the server refuses those, and Copy still works.
    copy.className = 'approve';
    buttons.append(copy);
    return buttons;
  }
  const opens = [
    openOr('Open in Outlook web', outlook, EmailLinks.outlookFits(outlook), 'Too long for Outlook web, use Copy'),
    openOr('Open in mail app', mailto, EmailLinks.mailtoFits(mailto), 'Too long for mailto, use Copy'),
  ];
  // With no link left, Copy is the way to get the text out, and looks it.
  if (tooLong.length === opens.length) copy.className = 'approve';
  buttons.append(...(tooLong.length ? [copy, ...opens, ...tooLong] : [...opens, copy]));
  return buttons;
}

// "Sent, remove the text": the room gives up the addresses and the text of an approved draft now, not when its time
// is up. `after` runs with the recipients' domains once the server has done it.
function forgetButton(recId, after) {
  const forget = el('button', 'ghost', 'Sent, remove the text');
  forget.type = 'button';
  forget.title = "Removes the addresses and the text from the room now. This can't be undone.";
  forget.addEventListener('click', async () => {
    forget.disabled = true;
    try {
      const res = await fetch(`/api/recs/${encodeURIComponent(recId)}/forget`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
      after(Array.isArray(data.domains) ? data.domains : []);
    } catch (err) {
      forget.disabled = false;
      forget.textContent = `Couldn't remove it: ${err.message}`;
    }
  });
  return forget;
}
const keptNote = (until) => `The addresses and the text stay in the room${whenText(until) ? ` until ${whenText(until)}` : ' for a few days'}, so you can come back to them. Agents can't read them there.`;

// Approved email draft: buttons to open it in Outlook web or the mail app, and Copy. Nothing is sent from the room.
// The text stays for a while after approving (the server says until when), so this also draws on a reload; a draft
// whose text is gone, or one approved before texts were kept, says so.
function showEmailLinks(entry) {
  const r = entry.rec;
  if (!Array.isArray(r.to) || typeof r.body !== 'string') {
    entry.status.replaceChildren(el('span', null, 'Approved. Nothing was sent from the room. The addresses and the text have been removed from the room; to get the draft again, ask Coen for it.'));
    return;
  }
  entry.status.replaceChildren(el('span', null, `Approved. Nothing was sent: open the draft and send it yourself${r.from ? ` from ${r.from}` : ''}.`));
  const after = el('div', 'rec-actions email-kept');
  after.append(el('span', 'rec-note', keptNote(entry.keepUntil)), forgetButton(r.recId, (domains) => {
    for (const k of ['to', 'cc', 'body', 'from']) delete r[k];
    r.domains = domains;
    entry.el.querySelectorAll('.email-private').forEach((n) => n.remove());
    showEmailLinks(entry);
  }));
  entry.status.append(emailButtons({ to: r.to, cc: r.cc || [], subject: r.subject, body: r.body }), after);
}

async function decide(entry, kind, body) {
  entry.actions.querySelectorAll('button').forEach((b) => { b.disabled = true; });
  sayNow = true;
  try {
    const res = await fetch(`/api/recs/${encodeURIComponent(entry.rec.recId)}/${kind}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      entry.status.replaceChildren(el('span', 'err-text', data.error || `HTTP ${res.status}`));
      say(entry.status.textContent);
      return;
    }
    for (const ev of data.events) handle(ev);
    if (data.jobId) await attach();
  } catch (err) {
    entry.status.replaceChildren(el('span', 'err-text', err.message));
  } finally {
    entry.actions.querySelectorAll('button').forEach((b) => { b.disabled = false; });
  }
}

// ---- Draft chips and the read-only draft viewer

const viewer = $('draft-viewer');

function addDraftChip(holder, name) {
  const chip = el('button', 'draft-chip', 'Draft · ' + name);
  chip.type = 'button';
  chip.addEventListener('click', () => openDraft(name));
  holder.el.appendChild(chip);
  settleTools(holder.tools);
  holder.bubble = null;
  holder.tools = null;
}

async function openDraft(name) {
  $('draft-title').textContent = name;
  const body = $('draft-body');
  body.textContent = 'Loading…';
  viewer.showModal();
  try {
    const res = await fetch('/api/drafts/' + encodeURIComponent(name));
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
    body.innerHTML = renderMd(data.content);
  } catch (err) {
    body.textContent = `Couldn't open this draft: ${err.message}`;
  }
}

$('draft-close').addEventListener('click', () => viewer.close());

// ---- Composer: textarea grows to ~10 lines, Enter sends, Shift+Enter is a new line.

function setBusy(busy) {
  // A button that gets disabled drops the keyboard focus to the page: hand it to the message box first.
  if (busy && document.activeElement === sendBtn) input.focus();
  sendBtn.disabled = busy;
  attachBtn.disabled = busy;
  stopBtn.hidden = !busy;
  coenStatus.hidden = !busy;
  markAgents();
}

function growInput() {
  input.style.height = 'auto';
  input.style.height = Math.min(input.scrollHeight, 220) + 'px';
}

// ---- Attached files: they go with one message, agents can read them for that turn only, and the server deletes
// them when the turn ends. The limits come from the server (/api/room); these are the same values as a fallback.

const attachBtn = $('attach-btn');
const attachInput = $('attach-input');
const attachRow = $('attach-row');
const attachError = $('attach-error');
let attachLimits = { maxFiles: 3, maxBytes: 5 * 1024 * 1024, extensions: ['txt', 'md', 'csv', 'pdf', 'png', 'jpg', 'jpeg', 'gif', 'webp'] };
let picked = [];   // File objects waiting to go with the next message

const { fileSize } = AttachLabel;

function attachProblem(text) {
  attachError.textContent = text || '';
  attachError.hidden = !text;
}

function drawPicked() {
  $('attach-files').replaceChildren(...picked.map((file) => {
    const chip = el('span', 'file-chip');
    const remove = el('button', 'file-remove', '×');
    remove.type = 'button';
    remove.setAttribute('aria-label', `Remove ${file.name}`);
    remove.addEventListener('click', () => {
      picked = picked.filter((f) => f !== file);
      attachProblem('');
      drawPicked();
    });
    chip.append(el('span', 'file-name', file.name), el('span', 'file-size', fileSize(file.size)), remove);
    return chip;
  }));
  const many = picked.length > 1;
  $('attach-note').textContent = `Agents can read ${many ? 'these files' : 'this file'} for this message only. ${many ? 'They are' : 'It is'} deleted when the turn ends; what was read from ${many ? 'them' : 'it'} stays in the chat.`;
  attachRow.hidden = !picked.length;
}

function pickFiles(list) {
  const problems = [];
  for (const file of list) {
    const ext = file.name.includes('.') ? file.name.split('.').pop().toLowerCase() : '';
    if (!attachLimits.extensions.includes(ext)) problems.push(`"${file.name}" can't be attached: only ${attachLimits.extensions.map((e) => `.${e}`).join(', ')} files.`);
    else if (!file.size) problems.push(`"${file.name}" is empty.`);
    else if (file.size > attachLimits.maxBytes) problems.push(`"${file.name}" is larger than ${attachLimits.maxBytes / 1024 / 1024} MB.`);
    else if (picked.length >= attachLimits.maxFiles) problems.push(`At most ${attachLimits.maxFiles} files per message: "${file.name}" was left out.`);
    else picked.push(file);
  }
  attachProblem(problems.join(' '));
  drawPicked();
}

const asBase64 = (file) => new Promise((resolve, reject) => {
  const reader = new FileReader();
  reader.onload = () => resolve(String(reader.result).split(',')[1] || '');
  reader.onerror = () => reject(new Error(`Couldn't read "${file.name}".`));
  reader.readAsDataURL(file);
});

attachBtn.addEventListener('click', () => attachInput.click());
attachInput.addEventListener('change', () => {
  pickFiles([...attachInput.files]);
  attachInput.value = '';
});

async function send() {
  const text = input.value.trim();
  if (sendBtn.disabled) return;
  if (!text) {
    if (picked.length) attachProblem(`Write a question to go with the file${picked.length > 1 ? 's' : ''}.`);
    return;
  }
  input.value = '';
  growInput();
  setBusy(true);
  try {
    const files = await Promise.all(picked.map(async (file) => ({ name: file.name, data: await asBase64(file) })));
    const res = await fetch('/api/coen', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(files.length ? { text, files } : { text }),
    });
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      appendToThread(el('div', 'bubble err', data.error || `HTTP ${res.status}`));
      sayNow = true;
      say(`Not sent: ${data.error || `HTTP ${res.status}`}`);
      input.value = text;
      setBusy(false);
      return;
    }
    firstStart = false;
  } catch (err) {
    appendToThread(el('div', 'bubble err', err.message));
    sayNow = true;
    say(`Not sent: ${err.message}`);
    input.value = text;
    setBusy(false);
    return;
  }
  picked = [];
  attachProblem('');
  drawPicked();
  sayNow = true;
  say('Sent.');
  await attach();
}

// The chat this page shows, and what of it has been drawn, turn by turn: a turn loaded finished, or seen to its end,
// is complete; of a turn being followed, `streamed` counts the events drawn, so following it again (after a dropped
// connection, or from two places at once) draws only what is new.
let chatId = null;
const doneJobs = new Set();
let lastDecisionTs = 0;   // the latest decision or result this page has drawn (see handle)
const streamed = new Map();
let following = 0;
const chatQuery = () => (chatId ? `?room=${encodeURIComponent(chatId)}` : '');

// Follow the running job until it ends. The server replays everything the job has done so far.
async function attach() {
  setBusy(true);
  following += 1;
  let ended = false;
  let followup = false;
  const got = new Map();
  try {
    const res = await fetch('/api/stream' + chatQuery());
    if (res.status === 204) { ended = true; return; }
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buf = '';
    for (;;) {
      const asked = performance.now();
      const { value, done } = await reader.read();
      if (done) break;
      // A page that joins a running job (a reload, another room) is first sent, at once, what the job did so far,
      // and only then what happens now: the first read that had to wait is the first one worth speaking.
      if (performance.now() - asked > 250) sayNow = true;
      buf += decoder.decode(value, { stream: true });
      let nl;
      while ((nl = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, nl);
        buf = buf.slice(nl + 1);
        if (!line.trim()) continue;
        let ev;
        try { ev = JSON.parse(line); } catch { continue; }
        // A job that has ended is not followed at all, so its end always happens now.
        if (ev.type === 'end') { ended = true; sayNow = true; }
        if (ev.type === 'followup') followup = true;
        // What this page already drew of the turn (before a dropped connection, or in another attach) is skipped.
        if (typeof ev.jobId === 'string' && ev.type !== 'activity') {
          const n = (got.get(ev.jobId) || 0) + 1;
          got.set(ev.jobId, n);
          if (doneJobs.has(ev.jobId) || n <= (streamed.get(ev.jobId) || 0)) continue;
          streamed.set(ev.jobId, n);
          if (ev.type === 'end') { doneJobs.add(ev.jobId); streamed.delete(ev.jobId); }
        }
        handle(ev);
      }
    }
  } catch (err) {
    appendToThread(el('div', 'bubble err', err.message));
  } finally {
    following -= 1;
    if (!ended) {
      appendToThread(el('div', 'notice', 'Lost the connection to the room while Coen was working. Reconnecting…'));
      sayNow = true;
      say('Lost the connection to the room while Coen was working. Reconnecting…');
      setTimeout(catchUp, 2000);
    }
    setBusy(following > 0);
    input.focus();
  }
  // A maker just finished and the room started Coen's review turn: follow that too.
  if (followup && ended) await attach();
}

// Claude Code is signed out (the start-up check): a notice with a button that starts Claude Code's own sign-in, which
// opens Anthropic's sign-in page in the browser. The room never sees the login; it asks every few seconds whether
// Claude Code is signed in yet, and the notice says how it ended.
function claudeSignInNotice() {
  const box = el('div', 'notice');
  const text = el('span', null, "Heads-up: Claude Code isn't signed in to a Claude plan, so agents can't run. ");
  const button = el('button', 'ghost', 'Sign in to Claude');
  button.type = 'button';
  box.append(text, button);
  const show = (line, withButton) => {
    text.textContent = line;
    button.hidden = !withButton;
    sayNow = true;
    say(line);
  };
  const follow = async () => {
    for (;;) {
      await new Promise((resolve) => setTimeout(resolve, 2000));
      let state;
      try {
        const res = await fetch('/api/claude');
        if (!res.ok) continue;
        state = await res.json();
      } catch { continue; } // the room may be restarting: ask again
      if (state.signingIn) continue;
      if (state.problem === null) return show('Claude Code is signed in. Agents can run now.', false);
      return show("Signing in didn't finish, so agents still can't run. ", true);
    }
  };
  button.addEventListener('click', async () => {
    button.disabled = true;
    try {
      const res = await fetch('/api/claude/sign-in', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
      const state = await res.json().catch(() => ({}));
      if (res.status === 409 && state.problem === null) return show('Claude Code is signed in. Agents can run now.', false);
      if (!res.ok) return show(`${state.error || "The sign-in couldn't start."} `, true);
      show('A Claude sign-in page has opened in your browser. Sign in there; this note changes once you have.', false);
      await follow();
    } catch {
      show("The sign-in couldn't start: the room didn't answer. ", true);
    } finally {
      button.disabled = false;
    }
  });
  return box;
}

// The page checks on its own whether it missed something in its chat: a turn that ran while it wasn't following
// (a dropped connection, a sleeping Mac, a follow-up that started unseen), or one running now that it isn't
// following. What it missed is drawn in place, so what's typed in the message box stays.
let catching = false;
async function catchUp() {
  if (!chatId || following || catching || document.hidden) return;
  catching = true;
  try {
    const res = await fetch('/api/room/state' + chatQuery());
    if (!res.ok) return;
    const state = await res.json();
    if (state.lastJobId && !doneJobs.has(state.lastJobId)) {
      const full = await fetch('/api/room' + chatQuery());
      if (!full.ok) return;
      const room = await full.json();
      const missed = room.events.filter((ev) => typeof ev.jobId === 'string' && !doneJobs.has(ev.jobId));
      // A turn this page drew part of, and that ended unseen: the saved copy can't be lined up with what is on
      // the page, so the page reloads (only with nothing typed), or says to. Turns it missed whole are drawn anyway,
      // so a card from a follow-up turn always shows.
      const partial = new Set(missed.filter((ev) => streamed.has(ev.jobId)).map((ev) => ev.jobId));
      if (partial.size && !input.value.trim() && !picked.length && !document.querySelector('dialog[open]')) { location.reload(); return; }
      const whole = missed.filter((ev) => !partial.has(ev.jobId));
      if (whole.length) {
        sayNow = true;
        for (const ev of whole) handle(ev);
      }
      if (partial.size) appendToThread(el('div', 'notice', 'Coen finished a turn while the connection was lost. Reload to see all of it.'));
      for (const ev of missed) { doneJobs.add(ev.jobId); streamed.delete(ev.jobId); }
      if (missed.length) thread.scrollTop = thread.scrollHeight;
    }
    // A card decided elsewhere (in Slack, or in another tab), or its result: drawn on the card here. Decisions made
    // during a turn come with the turn; these are the ones outside any turn.
    if (typeof state.lastDecisionTs === 'number' && state.lastDecisionTs > lastDecisionTs) {
      const full = await fetch('/api/room' + chatQuery());
      if (!full.ok) return;
      const since = lastDecisionTs;
      const room = await full.json();
      for (const ev of room.events) {
        if ((ev.type === 'decision' || ev.type === 'rec_result') && !ev.jobId && typeof ev.ts === 'number' && ev.ts > since) handle(ev);
      }
      if (state.lastDecisionTs > lastDecisionTs) lastDecisionTs = state.lastDecisionTs;
    }
    if (state.runningJobId && !following) await attach();
  } catch { /* tried again at the next check */ } finally {
    catching = false;
  }
}
document.addEventListener('visibilitychange', () => { if (!document.hidden) catchUp(); });
window.addEventListener('online', () => catchUp());

$('composer').addEventListener('submit', (e) => { e.preventDefault(); send(); });
input.addEventListener('input', growInput);
input.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
    e.preventDefault();
    send();
  }
});

stopBtn.addEventListener('click', async () => {
  stopBtn.disabled = true;
  try {
    await fetch('/api/coen/stop', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
  } finally {
    stopBtn.disabled = false;
  }
});

// A built-in agent comes from a folder of agent files, which the room reads at start and never writes: its
// chip (and Coen's avatar) opens a read-only view of what the room runs it with, and says where it is changed.
const agentView = $('agent-view');
async function openAgentView(key) {
  $('agent-view-title').textContent = nameOf(key);
  const facts = $('agent-view-facts');
  const body = $('agent-view-instructions');
  facts.replaceChildren();
  $('agent-view-note').textContent = '';
  body.textContent = 'Loading…';
  agentView.showModal();
  try {
    const res = await fetch('/api/agents/built-in/' + encodeURIComponent(key));
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
    const a = data.agent;
    const role = { lead: 'Room lead · every message goes to him first', advisor: 'Advisor · Coen can consult it', maker: 'Maker · works only after you approve a dispatch' }[a.role] || a.role;
    facts.append(recField('Role', role), recField('What it does', a.does),
      recField('Model', a.model ? (models.find((m) => m.id === a.model) || {}).label || a.model : 'Account default'), recField('File', a.file));
    $('agent-view-note').textContent = `To change ${a.name}, edit that file. The room reads it when it starts, so a change shows here and reaches ${a.name} after the room's next restart. The room itself never writes to that folder.`;
    body.innerHTML = renderMd(a.instructions || '');
  } catch (err) {
    body.textContent = `Couldn't load ${nameOf(key)}: ${err.message}`;
  }
}
$('agent-view-close').addEventListener('click', () => agentView.close());
document.querySelectorAll('.chip[data-who]').forEach((chip) => {
  chip.addEventListener('click', () => openAgentView(chip.dataset.who));
});
$('coen-open').addEventListener('click', () => openAgentView('coen'));

async function newChat() {
  const res = await fetch('/api/coen/reset', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    appendToThread(el('div', 'bubble err', data.error || `HTTP ${res.status}`));
    return;
  }
  // The page shows the new chat from here on, without a reload: what it follows and checks goes with it.
  const fresh = await res.json().catch(() => ({}));
  chatId = typeof fresh.roomId === 'string' ? fresh.roomId : null;
  const empty = el('div', 'empty', 'Fresh chat. Coen starts without the previous conversation; it stays in the chat list.');
  empty.id = 'empty';
  empty.dataset.fresh = '1';
  thread.replaceChildren(empty);
  groupsEl.replaceChildren();
  groups.length = 0;
  recCards.clear();
  turn = null;
  coenMsg = null;
  turnCount = 0;
  setRail(false);
  markAgents();
  // What the room is for goes above it, as in an empty chat after a reload.
  if (space) applyMembership();
  loadChats();
}
$('reset').addEventListener('click', newChat);

// ---- Room-built agents: chips in the rail, and the editor to add, change or remove them.

let toolGroups = [];
let models = [];
let avatars = [];
// The icon pack the whole Exec Room shows (Exec Room settings), every pack there is, and the built-in agents' icons in it.
let iconPack = 'risograph';
let iconPacks = [];
let builtInAvatars = {};
let moods = {};
const toolLabel = (key) => (toolGroups.find((g) => g.key === key) || { label: key }).label;
const modelLabel = (id) => (models.find((m) => m.id === (id || '')) || { label: id }).label;

// The Risograph pack is lion.svg and so on; a later pack has its name in front and is a PNG (naturalist-lion.png, voyages-lion.png).
// Moods has faces instead of animals (moods-proud.png); the server says which animal each goes with.
const presetSrc = (id) => `avatars/presets/${id}.${id.includes('-') ? 'png' : 'svg'}`;
const presetSet = (id) => (id.includes('-') ? id.split('-')[0] : 'risograph');
const capital = (s) => s.charAt(0).toUpperCase() + s.slice(1);

const animalOf = (id) => {
  const name = id.split('-').pop();
  return (presetSet(id) === 'moods' && moods[name]) || name;
};

// The same animal in the chosen pack, for a proposed agent: that's how it will look once approved.
const inChosenPack = (id) => avatars.find((a) => animalOf(a) === animalOf(id)) || id;

// A built-in agent's own SVG, or its animal in a later pack.
const builtInSrc = (key) => (builtInAvatars[key] ? presetSrc(builtInAvatars[key]) : `avatars/${key}.svg`);

// Built-in agents have their own icon, room-built ones a preset; without one (or once removed) their initial.
function avatarFor(who) {
  const preset = CUSTOM.has(who) && CUSTOM.get(who).avatar;
  if (!BUILT_IN.has(who) && !preset) {
    return el('span', `initial${MAKERS.has(who) ? ' maker' : ''}${toneOf(who)}`, nameOf(who).charAt(0).toUpperCase());
  }
  const img = el('img');
  img.dataset.face = who;
  img.src = preset ? presetSrc(preset) : builtInSrc(who);
  img.alt = '';
  img.width = 28;
  img.height = 28;
  return img;
}

// Every agent icon already on the page (header, chips, messages, proposals) in the chosen pack.
function refreshFaces() {
  $('coen-open').querySelector('img').src = builtInSrc('coen');
  for (const chip of document.querySelectorAll('.chip[data-who]')) {
    const img = chip.querySelector('img');
    if (img) img.src = builtInSrc(chip.dataset.who);
  }
  for (const img of document.querySelectorAll('img[data-preset]')) img.src = presetSrc(inChosenPack(img.dataset.preset));
  for (const img of document.querySelectorAll('img[data-face]')) {
    const who = img.dataset.face;
    const preset = CUSTOM.has(who) && CUSTOM.get(who).avatar;
    if (preset) img.src = presetSrc(preset);
    else if (BUILT_IN.has(who)) img.src = builtInSrc(who);
  }
}

// After an agent changes: the server may also have added it to (or removed it from) rooms.
async function refreshAgents() {
  await loadAgentList();
  await loadSpaces();
}

async function loadAgentList() {
  try {
    const res = await fetch('/api/agents');
    if (!res.ok) return;
    const data = await res.json();
    toolGroups = data.toolGroups;
    models = data.models;
    avatars = data.avatars || [];
    iconPack = data.pack || 'risograph';
    iconPacks = data.packs || [];
    builtInAvatars = data.builtInAvatars || {};
    moods = data.moods || {};
    for (const key of CUSTOM.keys()) { MAKERS.delete(key); delete NAMES[key]; }
    CUSTOM.clear();
    for (const a of data.agents) {
      CUSTOM.set(a.key, a);
      NAMES[a.key] = a.name;
      if (a.role === 'maker') MAKERS.add(a.key);
    }
    renderCustomChips();
    refreshFaces();
  } catch { /* the room works without them */ }
}

function renderCustomChips() {
  const slots = { advisor: $('custom-advisors'), maker: $('custom-makers') };
  slots.advisor.replaceChildren();
  slots.maker.replaceChildren();
  for (const a of CUSTOM.values()) {
    if (!inRoom(a.key)) continue;
    const chip = el('button', `chip custom${toneOf(a.key)}`);
    chip.type = 'button';
    chip.dataset.key = a.key;
    chip.title = `${a.name} · ${a.does} (added in the room; click to edit)`;
    // What the agent does is in the hover text; a screen reader gets it in the button's label (hidden text inside
    // the name was left out by VoiceOver in Safari).
    if (a.does) chip.setAttribute('aria-label', `${a.name}, ${a.does}`);
    chip.append(avatarFor(a.key), el('span', null, a.name));
    chip.addEventListener('click', () => openAgentEditor(a));
    slots[a.role].appendChild(chip);
  }
  markAgents();
}

const editor = $('agent-editor');
const agentForm = $('agent-form');
const agentError = $('agent-error');
let editingKey = null;

function roleValue() {
  return agentForm.querySelector('input[name="agent-role"]:checked').value;
}

// Makers always write drafts (that's how their work reaches you), so that box is locked on for them.
function syncDraftsBox() {
  const box = agentForm.querySelector('input[data-tool="drafts"]');
  if (!box) return;
  const maker = roleValue() === 'maker';
  if (maker) box.checked = true;
  box.disabled = maker;
}

// fromSettings: opened from a room's settings, which may be another room than the one in view, so "Remove from this
// room" (which acts on the room in view) is left out there.
function openAgentEditor(agent = null, { fromSettings = false } = {}) {
  editingKey = agent ? agent.key : null;
  $('agent-editor-title').textContent = agent ? `Edit ${agent.name}` : 'Build a new agent';
  $('agent-save').textContent = agent ? 'Save changes' : 'Build and add to room';
  $('agent-remove').hidden = !agent;
  $('agent-leave').hidden = !agent || !space || fromSettings;
  $('agent-export').hidden = !agent;
  $('agent-ask-coen').hidden = Boolean(agent);
  $('agent-import-open').hidden = Boolean(agent);
  $('agent-editor-note').textContent = 'joins this room · no restart needed';
  $('agent-name').value = agent ? agent.name : '';
  $('agent-name').readOnly = false;
  $('agent-does').value = agent ? agent.does : '';
  $('agent-instructions').value = agent ? agent.instructions : '';
  $('agent-instructions').placeholder = '## Job\nWhat it works on and for whom.\n\n## Steps\n1. …\n2. …\n\n## Rules\n- Never …\n\n## Output\nWhat the answer or draft looks like.';
  agentForm.querySelector(`input[name="agent-role"][value="${agent ? agent.role : 'advisor'}"]`).checked = true;
  const tools = $('agent-tools');
  tools.replaceChildren();
  const chosen = new Set(agent ? agent.tools : ['files']);
  for (const g of toolGroups) {
    const label = el('label', 'choice');
    const box = el('input');
    box.type = 'checkbox';
    box.dataset.tool = g.key;
    box.checked = chosen.has(g.key);
    label.append(box, el('span', null, g.label));
    tools.appendChild(label);
  }
  const select = $('agent-model');
  select.replaceChildren(...models.map((m) => {
    const opt = el('option', null, m.label);
    opt.value = m.id;
    return opt;
  }));
  select.value = agent ? agent.model || '' : '';
  // New agents start on the first animal no other room agent has yet. Animals other agents have are marked in the
  // picker but stay selectable: sharing one is allowed, it just shouldn't happen by accident.
  const usedBy = new Map();
  for (const a of CUSTOM.values()) {
    if (a.avatar && (!agent || a.key !== agent.key)) usedBy.set(a.avatar, [...(usedBy.get(a.avatar) || []), a.name]);
  }
  preselectedAvatar = agent ? null : avatars.find((a) => !usedBy.has(a)) || '';
  renderAvatarPicker(agent ? agent.avatar || '' : preselectedAvatar, usedBy);
  syncDraftsBox();
  agentError.textContent = '';
  editor.showModal();
  // From a room's settings the question is which tools it gets: open on those, the first box focused.
  if (fromSettings) {
    $('agent-tools').scrollIntoView({ block: 'center' });
    $('agent-tools').querySelector('input').focus({ preventScroll: true });
  } else $('agent-name').focus();
}

// What the build form preselected for a new agent: only an avatar the owner changed is passed on to Coen as a choice already made.
let preselectedAvatar = null;

function renderAvatarPicker(selected, usedBy = new Map()) {
  const grid = $('agent-avatars');
  grid.replaceChildren();
  let set = '';
  // Only the chosen pack's animals. An agent whose animal isn't in it keeps that one until another is picked, so it's
  // offered too, under its own line.
  const own = selected && !avatars.includes(selected) ? [selected] : [];
  for (const id of [...avatars, ...own, '']) {
    // A line with the pack's name before its first animal, and one before the initial, which is in no pack.
    const here = own.includes(id) ? `Its icon now (${capital(presetSet(id))})` : id ? capital(presetSet(id)) : 'No picture';
    if (here !== set) grid.appendChild(el('span', 'avatar-set', here));
    set = here;
    const name = presetSet(id) === 'moods' ? id.split('-').pop() : id.replace('-', ' ');
    const users = usedBy.get(id);
    const label = el('label', `avatar-option${users ? ' in-use' : ''}`);
    label.title = id ? `${name}${users ? ` · used by ${users.join(', ')}` : ''}` : 'Initial only';
    const radio = el('input');
    radio.type = 'radio';
    radio.name = 'agent-avatar';
    radio.value = id;
    radio.checked = id === selected;
    const face = id ? el('img') : el('span', 'initial', ($('agent-name').value.trim() || '?').charAt(0).toUpperCase());
    if (id) { face.src = presetSrc(id); face.alt = name; face.width = 44; face.height = 44; }
    label.append(radio, face);
    grid.appendChild(label);
  }
  // The built-in agents' own animals get a line of their own under a label, each with its agent's name:
  // shown so it's clear they exist, but they can't be picked.
  // Two lines of explanation, so "dimmed, still pickable" and "reserved, not pickable" aren't mistaken for each other.
  if (usedBy.size) grid.appendChild(el('span', 'avatar-note', 'Dimmed: an agent you built already has it. You can still pick it; agents may share one.'));
  grid.appendChild(el('span', 'avatar-note', 'Reserved for the built-in agents. These are theirs alone and can\'t be picked.'));
  for (const key of BUILT_IN) {
    const taken = el('span', 'avatar-option taken');
    taken.title = `Used by ${NAMES[key]}`;
    const face = el('img');
    face.src = builtInSrc(key);
    face.alt = '';
    face.width = 44;
    face.height = 44;
    taken.append(face, el('span', 'avatar-taken-name', NAMES[key]));
    grid.appendChild(taken);
  }
}

function agentFromForm() {
  return {
    name: $('agent-name').value.trim(),
    role: roleValue(),
    does: $('agent-does').value.trim(),
    instructions: $('agent-instructions').value.trim(),
    tools: [...agentForm.querySelectorAll('input[data-tool]:checked')].map((b) => b.dataset.tool),
    model: $('agent-model').value,
    avatar: (agentForm.querySelector('input[name="agent-avatar"]:checked') || { value: '' }).value,
  };
}

async function agentRequest(url, body) {
  const res = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return data;
}

agentForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  const save = $('agent-save');
  save.disabled = true;
  try {
    const url = editingKey ? `/api/agents/${encodeURIComponent(editingKey)}` : '/api/agents';
    const { agent } = await agentRequest(url, agentFromForm());
    editor.close();
    await refreshAgents();
    // Opened from a room's settings: its lists of who isn't given a tool follow the change.
    if (spaceEditor.open) renderNotGiven();
    appendToThread(el('div', 'notice', editingKey ? `Updated ${agent.name}.` : `Added ${agent.name} to the room as ${agent.role === 'maker' ? 'a maker' : 'an advisor'}. Coen can use them from your next message.`));
  } catch (err) {
    agentError.textContent = err.message;
  } finally {
    save.disabled = false;
  }
});

// The quick path: Coen designs the agent from whatever is filled in and proposes it as a card to approve.
$('agent-ask-coen').addEventListener('click', () => {
  const a = agentFromForm();
  if (!a.name && !a.does && !a.instructions) { agentError.textContent = 'Write at least what the agent should do.'; return; }
  if (sendBtn.disabled) { agentError.textContent = 'This chat is still working. Try again once it has finished.'; return; }
  const lines = [`Please design a new ${a.role} for the room and propose it as a create_agent card.`];
  if (a.name) lines.push(`Name: ${a.name}`);
  if (a.does) lines.push(`What it should do: ${a.does}`);
  if (a.instructions) lines.push(`Rules, steps or notes from me:\n${a.instructions}`);
  lines.push(`Tools I had in mind: ${a.tools.map(toolLabel).join(', ') || 'none'} (drop or add what the job needs).`);
  // The form always preselects an animal, so only a changed one counts as a choice; otherwise Coen picks one that fits.
  if (a.avatar !== preselectedAvatar) lines.push(a.avatar ? `Avatar: "${a.avatar}" (my choice, keep it)` : 'Avatar: "" (its initial; my choice, keep it)');
  if (a.model) lines.push(`Model: "${a.model}" (my choice, keep it)`);
  editor.close();
  input.value = lines.join('\n');
  growInput();
  send();
});

// Asks in the page itself: the browser's own confirm() can be switched off (some embedded browsers answer Cancel
// without showing anything), which made these buttons look dead. Esc or Cancel is a no.
const confirmDialog = $('confirm-dialog');
function askConfirm(text, ok = 'OK') {
  $('confirm-text').textContent = text;
  $('confirm-ok').textContent = ok;
  confirmDialog.returnValue = '';
  confirmDialog.showModal();
  return new Promise((resolve) => confirmDialog.addEventListener('close', () => resolve(confirmDialog.returnValue === 'ok'), { once: true }));
}

$('agent-remove').addEventListener('click', async () => {
  const agent = CUSTOM.get(editingKey);
  if (!agent || !(await askConfirm(`Delete ${agent.name} from every room? Earlier messages stay; Coen can't use them any more. To take them out of this room only, use "Remove from this room".`, 'Delete'))) return;
  try {
    await agentRequest(`/api/agents/${encodeURIComponent(editingKey)}/remove`, {});
    editor.close();
    await refreshAgents();
    appendToThread(el('div', 'notice', `Deleted ${agent.name}.`));
  } catch (err) {
    agentError.textContent = err.message;
  }
});

// Saves the agent (as it is stored, not unsaved form edits) as an AGENT.md in drafts/, with the commands to
// put it into ~/.claude/agents. The room itself never writes there; the owner runs them.
$('agent-export').addEventListener('click', async () => {
  const agent = CUSTOM.get(editingKey);
  if (!agent) return;
  try {
    const data = await agentRequest(`/api/agents/${encodeURIComponent(editingKey)}/export`, {});
    editor.close();
    const note = el('div', 'notice export-note');
    note.append(el('p', null, `Saved ${agent.name} as an AGENT.md in drafts/. To add it to your Claude Code agents, run this in a terminal:`));
    if (data.exists) note.append(el('p', 'err-text', `~/.claude/agents/${data.folder.split('/')[1]} already exists: pick another folder name so you don't overwrite that agent.`));
    note.append(el('code', 'install', data.install));
    note.append(el('p', null, 'The room keeps using its own copy; the one in ~/.claude/agents is for Claude Code in the terminal. After editing the agent here, export it again so the two stay the same.'));
    appendToThread(note);
    addDraftChip({ el: note }, data.name);
  } catch (err) {
    agentError.textContent = err.message;
  }
});

$('agent-leave').addEventListener('click', async () => {
  const agent = CUSTOM.get(editingKey);
  if (!agent || !space) return;
  const members = (space.members || catalogue.map((a) => a.key)).filter((k) => k !== agent.key);
  try {
    await agentRequest(`/api/workspaces/${encodeURIComponent(space.id)}`, { name: space.name, members, focus: space.focus === agent.key ? null : space.focus });
    editor.close();
    await refreshAgents();
    appendToThread(el('div', 'notice', `${agent.name} is no longer in ${space.name}. They stay in your other rooms; Add agent brings them back.`));
  } catch (err) {
    agentError.textContent = err.message;
  }
});

agentForm.querySelectorAll('input[name="agent-role"]').forEach((r) => r.addEventListener('change', syncDraftsBox));
agentForm.addEventListener('input', () => { agentError.textContent = ''; });
// The "initial only" option shows the name's first letter as it is typed.
$('agent-name').addEventListener('input', () => {
  const initial = $('agent-avatars').querySelector('.initial');
  if (initial) initial.textContent = ($('agent-name').value.trim() || '?').charAt(0).toUpperCase();
});
$('agent-close').addEventListener('click', () => editor.close());
// Add agent: first the agents already built but not in this room (one click adds them, as Room settings → Members
// would), then building a new one. With nothing to add it goes straight to building.
const picker = $('agent-picker');
function notInRoom() {
  if (!space || space.members == null) return [];
  return catalogue.filter((a) => !space.members.includes(a.key));
}

function openAddAgent() {
  const others = notInRoom();
  if (!others.length) return openAgentEditor();
  $('agent-picker-title').textContent = `Add an agent to ${space.name}`;
  $('agent-picker-error').textContent = '';
  $('agent-picker-list').replaceChildren(...others.map((a) => {
    const item = el('button', `picker-item${toneOf(a.key)}`);
    item.type = 'button';
    const does = CUSTOM.has(a.key) ? CUSTOM.get(a.key).does : '';
    item.append(avatarFor(a.key), el('span', 'name', a.name), el('span', 'meta', [a.role, does].filter(Boolean).join(' · ')), el('span', 'add', 'Add'));
    item.addEventListener('click', () => addToRoom(a));
    return item;
  }));
  picker.showModal();
}

async function addToRoom(agent) {
  try {
    await agentRequest(`/api/workspaces/${encodeURIComponent(space.id)}`, { name: space.name, members: [...space.members, agent.key], focus: space.focus });
    picker.close();
    await refreshAgents();
    appendToThread(el('div', 'notice', `${agent.name} is in ${space.name} now.`));
  } catch (err) {
    $('agent-picker-error').textContent = err.message;
  }
}

// Import: a copy of an agent from ~/.claude/agents. Its name, description, model and instructions fill the build
// form; the owner chooses the role, tools and avatar there and saves it like any new agent.
const importer = $('agent-import');
async function openImport() {
  $('agent-import-error').textContent = '';
  $('agent-import-list').replaceChildren();
  importer.showModal();
  try {
    const res = await fetch('/api/agents/importable');
    const data = await res.json();
    if (!data.agents.length) { $('agent-import-error').textContent = 'No agents found in ~/.claude/agents (as <name>.md or <name>/AGENT.md).'; return; }
    $('agent-import-list').replaceChildren(...data.agents.map((a) => {
      const item = el('button', 'picker-item');
      item.type = 'button';
      item.append(el('span', 'name', a.name), el('span', 'meta', a.description), el('span', 'add', 'Import'));
      item.addEventListener('click', () => importAgent(a.id));
      return item;
    }));
  } catch (err) {
    $('agent-import-error').textContent = err.message;
  }
}

async function importAgent(id) {
  try {
    const res = await fetch(`/api/agents/importable/${encodeURIComponent(id)}`);
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
    const a = data.agent;
    importer.close();
    picker.close();
    if (!editor.open) openAgentEditor();
    // The room's names are short and plain (letters, digits, spaces, hyphens); the rest is the owner's to adjust.
    $('agent-name').value = a.name.replace(/[^A-Za-z0-9 -]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 24).trim();
    $('agent-name').dispatchEvent(new Event('input', { bubbles: true }));
    $('agent-does').value = a.description.slice(0, 200);
    $('agent-instructions').value = a.instructions;
    $('agent-model').value = a.model;
    $('agent-editor-title').textContent = 'Import an agent';
    $('agent-save').textContent = 'Import and add to room';
    $('agent-editor-note').textContent = `copied from ~/.claude/agents/${a.id} · choose its role and tools`;
  } catch (err) {
    $('agent-import-error').textContent = err.message;
  }
}

$('agent-import-close').addEventListener('click', () => importer.close());
$('agent-import-open').addEventListener('click', openImport);
$('agent-picker-import').addEventListener('click', openImport);
$('agent-picker-close').addEventListener('click', () => picker.close());
$('agent-picker-build').addEventListener('click', () => { picker.close(); openAgentEditor(); });
$('add-agent').addEventListener('click', openAddAgent);
$('add-agent-top').addEventListener('click', openAddAgent);

// ---- Rooms: the header pill switches between them; each room has its own members and chats.
// (The server calls them workspaces, since there a "room" is one chat.)

let space = null;       // the current room: { id, name, members (null = everyone), isDefault }
let spaceList = [];
let catalogue = [];     // every agent a room can have: { key, name, role, builtIn }
let notionCanAddColumns = false;   // whether "Add a Status column with Draft" can work (Notion's Connect sign-in)
// The notes under Notion as the page has them (Notion not connected).
const NOTION_VIA_NOTE = document.getElementById('access-notion-via').textContent;
const NOTION_KEY_NOTE = document.getElementById('access-notion-key').textContent;
let notionOn = false;   // whether saving to Notion works (Notion connected, or the Notion token)
let mcpServers = [];    // the Exec Room's own MCP servers a room can switch on: { id, name, statusText, usable }
const inRoom = (key) => !space || space.members == null || space.members.includes(key);
const spaceMenu = $('space-menu');
const spaceButton = $('brand-workspace');

async function loadSpaces() {
  try {
    const res = await fetch('/api/workspaces');
    if (!res.ok) return;
    const data = await res.json();
    spaceList = data.workspaces;
    catalogue = data.agents;
    notionCanAddColumns = Boolean(data.notionCanAddColumns);
    notionOn = Boolean(data.notion);
    mcpServers = data.mcpServers || [];
    // On an API key the connectors don't exist: the settings say so next to the two choices (which are kept).
    for (const id of ['access-notion-key', 'access-m365-key']) $(id).hidden = data.auth !== 'api-key';
    // Connected with Connect, agents read Notion through that sign-in on the plan and on a key alike; the API-key
    // note (links) only applies while it isn't connected.
    $('access-notion-via').textContent = data.notionConnection === 'on'
      ? "Agents read it through the Exec Room app's Notion sign-in (Exec Room settings, MCP servers). The claude.ai Notion connector isn't used."
      : data.notionConnection === 'off'
        ? "Agents read it through the Exec Room app's Notion sign-in, which is paused or needs signing in again: agents read no Notion until it works again."
        : NOTION_VIA_NOTE;
    $('access-notion-key').textContent = NOTION_KEY_NOTE;
    $('access-notion-what').textContent = data.notionLine ? `: ${data.notionLine}` : ' · read-only';
    if (data.notionConnection) $('access-notion-key').hidden = true;
    space = spaceList.find((w) => w.id === data.current) || null;
    if (space) spaceButton.textContent = space.name;
    markWorking();
    applyMembership();
  } catch { /* the room still works as a single room */ }
}

// Work carries on in other rooms while the owner is here: the pill gets a pulsing dot while another room is
// working, and the menu marks which ones. Checked every 10 seconds (and whenever the menu opens).
function markWorking() {
  const elsewhere = spaceList.filter((w) => w.working && (!space || w.id !== space.id));
  spaceButton.classList.toggle('bg-working', elsewhere.length > 0);
  spaceButton.title = elsewhere.length ? `Switch room · working now: ${elsewhere.map((w) => w.name).join(', ')}` : 'Switch room';
}

async function refreshWorking() {
  try {
    const res = await fetch('/api/workspaces');
    if (!res.ok) return;
    const data = await res.json();
    const working = new Map(data.workspaces.map((w) => [w.id, w.working]));
    for (const w of spaceList) w.working = Boolean(working.get(w.id));
    markWorking();
  } catch { /* try again next time */ }
}

setInterval(() => { if (!document.hidden) { refreshWorking(); loadChats(); catchUp(); } }, 10000);

// The rail and the empty-state line only show this room's members.
function applyMembership() {
  document.querySelectorAll('.chip[data-who]').forEach((chip) => { chip.hidden = !inRoom(chip.dataset.who); });
  renderCustomChips();
  const makersShown = [...document.querySelectorAll('.chip[data-who], .chip.custom')].some((c) => !c.hidden && MAKERS.has(c.dataset.who || c.dataset.key));
  document.querySelector('.chips-label').hidden = !makersShown;
  const focus = space && space.focus ? nameOf(space.focus) : null;
  document.querySelector('.coen-head .sub').textContent = focus ? `hands your requests to ${focus} · remembers this chat` : 'intake & triage · remembers this chat';
  // A focus agent is shown next to Coen: its avatar beside his, its name in the title, its colour on the header.
  const focusKey = space && space.focus;
  const head = document.querySelector('.coen-head');
  document.body.classList.toggle('room-has-focus', Boolean(focusKey));
  head.classList.remove('has-focus', 'focus-custom', ...[...head.classList].filter((c) => c.startsWith('tone-')));
  $('head-avatars').querySelectorAll('.focus-lead').forEach((n) => n.remove());
  if (focusKey) {
    head.classList.add('has-focus', 'focus-custom', ...toneOf(focusKey).split(' ').filter(Boolean));
    const face = avatarFor(focusKey);
    face.classList.add('focus-face');
    const lead = el('span', 'focus-lead');
    lead.title = `${focus} answers in this room`;
    lead.append(face);
    $('head-avatars').appendChild(lead);
    markAgents();
  }
  $('head-title').textContent = focusKey ? `Coen · COO › ${focus} · advisor` : 'Coen · COO';
  const empty = $('empty');
  if (empty && !empty.dataset.fresh && focus) {
    empty.textContent = `Message the team. It lands with Coen, who hands it to ${focus}; ${focus}'s answer and proposals come straight to you.`;
  } else if (empty && !empty.dataset.fresh) {
    const advisors = catalogue.filter((a) => a.role === 'advisor' && inRoom(a.key)).map((a) => a.name);
    const list = advisors.length > 1 ? `${advisors.slice(0, -1).join(', ')} or ${advisors.at(-1)}` : advisors[0];
    empty.textContent = `Message the team. It lands with Coen first${list ? `, and he brings in ${list} when he needs them` : ''}.`;
  }
  // An empty chat opens with what the room is for, and two questions to start with.
  if (empty) {
    empty.querySelectorAll('.empty-about').forEach((n) => n.remove());
    if (space && space.description) empty.prepend(el('span', 'empty-about', space.description));
    drawSuggestions();
  }
}

// The questions to start with, only in an install where nothing has run yet (see firstStart above).
function drawSuggestions() {
  const empty = $('empty');
  if (!empty) return;
  empty.querySelectorAll('.empty-suggest').forEach((n) => n.remove());
  if (firstStart) empty.appendChild(emptySuggestions());
}

// Two questions a first-time user can start with. A click puts the question in the message box and sends nothing:
// the user presses Enter, so no run (which may be paid) starts unasked. Text already in the box is kept, with the
// question on a new line under it. They go with the rest of the empty chat when the first message is shown.
function emptySuggestions() {
  const row = el('div', 'empty-suggest');
  row.setAttribute('role', 'group');
  row.setAttribute('aria-label', 'Questions to start with');
  for (const question of ['What can you do?', 'What agents should I add?']) {
    const b = el('button', 'ghost', question);
    b.type = 'button';
    b.addEventListener('click', () => {
      input.value = input.value.trim() ? `${input.value.replace(/\s+$/, '')}\n${question}` : question;
      growInput();
      input.focus();
      input.setSelectionRange(input.value.length, input.value.length);
    });
    row.appendChild(b);
  }
  return row;
}

function menuItem(label, onClick, cls = '') {
  const b = el('button', `space-item${cls}`, label);
  b.type = 'button';
  b.addEventListener('click', (e) => { e.stopPropagation(); onClick(); });
  spaceMenu.appendChild(b);
  return b;
}

// `moving`: the menu lists the other rooms to move this chat to, instead of rooms to switch to.
function renderSpaceMenu(moving = false) {
  spaceMenu.replaceChildren();
  if (moving) {
    spaceMenu.appendChild(el('p', 'space-menu-label', 'Move this chat to'));
    for (const w of spaceList.filter((x) => !space || x.id !== space.id)) menuItem(w.name, () => moveChat(w));
    spaceMenu.appendChild(el('hr'));
    menuItem('← Back', () => { renderSpaceMenu(); spaceMenu.querySelector('button').focus(); });
    return;
  }
  for (const w of spaceList) {
    const item = menuItem(w.name, () => switchSpace(w), `${space && w.id === space.id ? ' current' : ''}${w.working ? ' working' : ''}`);
    if (w.working) item.title = 'Working now';
    // What the room is for, under its name.
    if (w.description) {
      const text = el('span', 'space-item-text');
      text.append(el('span', null, w.name), el('small', 'space-item-desc', w.description));
      item.replaceChildren(text);
    }
  }
  spaceMenu.appendChild(el('hr'));
  if (spaceList.length > 1) menuItem('Move this chat to…', () => { renderSpaceMenu(true); spaceMenu.querySelector('button').focus(); });
  menuItem('Room settings…', () => { closeSpaceMenu(); openSpaceEditor(space); });
  menuItem('Exec Room settings…', () => { closeSpaceMenu(); openExecSettings(); });
  menuItem('+ New room', () => { closeSpaceMenu(); openSpaceEditor(null); });
}

// The chat goes with its history and proposals; the room follows it, so the page reloads there.
async function moveChat(w) {
  closeSpaceMenu();
  try {
    await agentRequest(`/api/workspaces/${encodeURIComponent(w.id)}/move-chat`, {});
    location.reload();
  } catch (err) {
    appendToThread(el('div', 'bubble err', err.message));
  }
}

function closeSpaceMenu() {
  spaceMenu.hidden = true;
  spaceButton.setAttribute('aria-expanded', 'false');
}

spaceButton.addEventListener('click', async () => {
  if (!spaceMenu.hidden) { closeSpaceMenu(); return; }
  await refreshWorking();
  renderSpaceMenu();
  spaceMenu.hidden = false;
  spaceButton.setAttribute('aria-expanded', 'true');
  const first = spaceMenu.querySelector('button');
  if (first) first.focus();
});
document.addEventListener('click', (e) => { if (!e.target.closest('.space-switch')) closeSpaceMenu(); });
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !spaceMenu.hidden) { closeSpaceMenu(); spaceButton.focus(); } });

// ---- Light or dark: a small menu in the header. The choice is this browser's, not a room's (see theme.js).
const themeMenu = $('theme-menu');
const themeToggle = $('theme-toggle');
// What is on the page now: after a choice in a private window nothing is remembered, and the page has still changed.
let themeNow = RoomTheme.current();
function closeThemeMenu() {
  themeMenu.hidden = true;
  themeToggle.setAttribute('aria-expanded', 'false');
}
function renderThemeMenu(focusOn = null) {
  themeMenu.replaceChildren();
  const group = (label, key, options, chosen) => {
    themeMenu.appendChild(el('p', 'space-menu-label', label));
    for (const [value, text] of options) {
      const b = el('button', `space-item${value === chosen ? ' current' : ''}`, text);
      b.type = 'button';
      b.dataset.value = value;
      b.setAttribute('aria-pressed', String(value === chosen));
      b.addEventListener('click', (e) => { e.stopPropagation(); themeNow = RoomTheme.choose(key, value); renderThemeMenu(value); });
      themeMenu.appendChild(b);
    }
  };
  group('Theme', 'room-theme', [['auto', 'Auto (follows your system)'], ['light', 'Light'], ['dark', 'Dark']], themeNow.theme);
  group('Dark style', 'room-dark-style', [['navy', 'Navy'], ['black', 'Black'], ['warm', 'Warm']], themeNow.style);
  const again = focusOn && themeMenu.querySelector(`[data-value="${focusOn}"]`);
  if (again) again.focus();
}
themeToggle.addEventListener('click', () => {
  if (!themeMenu.hidden) { closeThemeMenu(); return; }
  renderThemeMenu();
  themeMenu.hidden = false;
  themeToggle.setAttribute('aria-expanded', 'true');
  themeMenu.querySelector('.current').focus();
});
document.addEventListener('click', (e) => { if (!e.target.closest('.theme-switch')) closeThemeMenu(); });
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !themeMenu.hidden) { closeThemeMenu(); themeToggle.focus(); } });

// A different room means a different chat, history and rail: reloading draws it all from scratch.
async function switchSpace(w) {
  closeSpaceMenu();
  if (space && w.id === space.id) return;
  try {
    await agentRequest(`/api/workspaces/${encodeURIComponent(w.id)}/switch`, {});
    location.reload();
  } catch (err) {
    appendToThread(el('div', 'bubble err', err.message));
  }
}

// ---- The room's chats: a panel beside the chat on a wide window, a drawer over it otherwise. Every chat of the
// room is listed, the latest first; picking one goes back to it (the page reloads, as for another room).

const chatsWide = window.matchMedia('(min-width: 1100px)');
const chatList = $('chat-list');
const chatsNote = $('chats-note');
const chatsArchived = $('chats-archived');
const chatArchivedList = $('chat-archived-list');
let renamingChat = false;   // the list isn't redrawn under a name that is being typed
const ARCHIVE_ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="4" width="18" height="4" rx="1"/><path d="M5 8v11a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V8"/><path d="M10 12h4"/></svg>';
const PUT_BACK_ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 14 4 9l5-5"/><path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H11"/></svg>';
let chatKeepDays = 30;
const PENCIL = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z"/></svg>';

// Whether the panel is wanted on a wide window is remembered in this browser; a drawer always starts closed.
function chatsPref() {
  try { return localStorage.getItem('room-chats') !== 'closed'; } catch { return true; }
}
function setChats(open, remember = false) {
  document.body.classList.toggle('chats-open', open);
  $('chats-toggle').setAttribute('aria-expanded', String(open));
  if (remember && chatsWide.matches) { try { localStorage.setItem('room-chats', open ? 'open' : 'closed'); } catch { /* private window: not remembered */ } }
  if (open) loadChats();
}
const chatsOpen = () => document.body.classList.contains('chats-open');
// On a wide window the button disappears once the panel is open, so the focus moves into the panel.
$('chats-toggle').addEventListener('click', () => { setChats(!chatsOpen(), true); if (chatsOpen() && chatsWide.matches) $('chats-new').focus(); });
$('chats-close').addEventListener('click', () => { setChats(false, true); $('chats-toggle').focus(); });
$('chats-backdrop').addEventListener('click', () => setChats(false));
// When the open chat is already a new, empty one, the button is that chat's entry and only takes you to the message box.
$('chats-new').addEventListener('click', async () => {
  if (!chatsWide.matches) setChats(false);
  if ($('chats-new').classList.contains('current')) { input.focus(); return; }
  await newChat();
});
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && chatsOpen() && !chatsWide.matches && !renamingChat) { setChats(false); $('chats-toggle').focus(); }
});
chatsWide.addEventListener('change', () => setChats(chatsWide.matches && chatsPref()));

function chatWhen(iso) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const day = (x) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const days = Math.round((day(new Date()) - day(d)) / 86400000);
  if (days === 0) return `Today ${d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`;
  if (days === 1) return 'Yesterday';
  return d.toLocaleDateString([], { day: 'numeric', month: 'short', ...(d.getFullYear() !== new Date().getFullYear() && { year: 'numeric' }) });
}

async function openChat(id) {
  try {
    await agentRequest(`/api/chats/${encodeURIComponent(id)}/open`, {});
    location.reload();
  } catch (err) {
    chatsNote.textContent = err.message;
    chatsNote.hidden = false;
    appendToThread(el('div', 'bubble err', err.message));
  }
}

// Archiving takes a chat out of the list and puts it under "Archived", where it can be opened or put back; nothing
// of it is removed. The server refuses while someone works in it or a proposal waits there, and says so. When it
// was the chat that's open, the room has a new, empty chat: the page loads that.
async function setArchived(c, label, archived) {
  sayNow = true;   // the owner's own action on this page: its result is spoken
  try {
    const data = await agentRequest(`/api/chats/${encodeURIComponent(c.id)}/${archived ? 'archive' : 'unarchive'}`, {});
    if (data.wasOpen) { location.reload(); return; }
    chatsDrawn = '';
    await fetchChats();
    say(archived ? `Archived the chat “${label}”. It is under Archived, at the bottom of the chat list.` : `Put the chat “${label}” back in the chat list.`);
    // The row that had the focus is gone: on to where the chat went.
    if (archived) chatsArchived.querySelector('summary').focus();
    else { const row = [...chatList.children].find((li) => li.dataset.id === c.id); if (row) row.querySelector('.chat-open').focus(); }
  } catch (err) {
    chatsNote.textContent = err.message;
    chatsNote.hidden = false;
    say(err.message);
  }
}

function chatRow(c) {
  const row = el('li', `chat-row${c.current ? ' current' : ''}`);
  row.dataset.id = c.id;
  const label = c.title ? `${c.title}${c.cut ? '…' : ''}` : 'New chat';
  const open = el('button', 'chat-open');
  open.type = 'button';
  if (c.current) open.setAttribute('aria-current', 'true');
  const started = c.named && c.started ? `Started with: ${c.started}${c.startedCut ? '…' : ''}` : '';
  open.title = c.current ? `The chat that's open${started ? `. ${started}` : ''}` : started || 'Go back to this chat';
  const meta = el('span', 'chat-meta');
  if (c.working) meta.append(el('span', 'chat-flag working', 'working'));
  if (c.title) meta.append(el('span', null, chatWhen(c.updatedAt)));
  if (c.waiting) {
    const waiting = el('span', 'chat-flag waiting', `${c.waiting} waiting`);
    waiting.title = `${c.waiting} proposal${c.waiting > 1 ? 's' : ''} waiting for your decision`;
    meta.append(waiting);
  }
  if (c.historyOnly) {
    const flag = el('span', 'chat-flag', 'history only');
    flag.title = `Coen has probably forgotten this chat: his memory of a chat is kept for about ${chatKeepDays} days after its last message. You can still read it and carry on here; he starts fresh.`;
    meta.append(flag);
  }
  open.append(el('span', 'chat-title', label), meta);
  open.addEventListener('click', () => { if (c.current) { if (!chatsWide.matches) setChats(false); } else openChat(c.id); });
  row.append(open);
  if (c.title && !c.archived) {
    const rename = el('button', 'chat-rename');
    rename.type = 'button';
    rename.innerHTML = PENCIL;
    rename.title = 'Rename';
    rename.setAttribute('aria-label', `Rename the chat “${label}”`);
    rename.addEventListener('click', () => editChatName(row, c));
    row.append(rename);
  }
  if (c.title) {
    const archive = el('button', 'chat-rename chat-archive');
    archive.type = 'button';
    archive.innerHTML = c.archived ? PUT_BACK_ICON : ARCHIVE_ICON;
    archive.title = c.archived ? 'Put back in the chat list' : 'Archive';
    archive.setAttribute('aria-label', c.archived ? `Put the chat “${label}” back in the chat list` : `Archive the chat “${label}”`);
    archive.addEventListener('click', () => setArchived(c, label, !c.archived));
    row.append(archive);
  }
  return row;
}

// The row becomes a small form in place: Enter or Save stores the name, Esc or Cancel leaves it. An empty name goes
// back to how the chat started.
function editChatName(row, c) {
  renamingChat = true;
  const form = el('form', 'chat-edit');
  const input = el('input');
  input.maxLength = 80;
  input.value = c.named ? c.title : '';
  input.placeholder = c.named ? c.started || '' : c.title;
  input.setAttribute('aria-label', 'Name for this chat');
  input.autocomplete = 'off';
  const actions = el('div', 'chat-edit-actions');
  const save = el('button', 'save', 'Save');
  save.type = 'submit';
  const cancel = el('button', null, 'Cancel');
  cancel.type = 'button';
  actions.append(save, cancel, el('small', null, 'empty = first message'));
  const error = el('p', 'form-error');
  error.setAttribute('role', 'alert');
  error.hidden = true;
  form.append(input, actions, error);
  const done = () => { renamingChat = false; chatsDrawn = ''; loadChats(); };
  cancel.addEventListener('click', done);
  input.addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); done(); } });
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    save.disabled = true;
    try {
      await agentRequest(`/api/chats/${encodeURIComponent(c.id)}/rename`, { name: input.value });
      done();
    } catch (err) {
      error.textContent = err.message;
      error.hidden = false;
      save.disabled = false;
      input.focus();
    }
  });
  row.replaceChildren(form);
  row.classList.remove('current');
  input.focus();
  input.select();
}

// Asked for from several places (a finished turn, the timer, opening the panel), and once per old turn while a
// chat is replayed on load: the calls of one moment become one request.
let chatsTimer = null;
let chatsDrawn = '';
function loadChats() {
  clearTimeout(chatsTimer);
  chatsTimer = setTimeout(fetchChats, 120);
}

async function fetchChats() {
  if (!space || !chatsOpen() || renamingChat) return;
  try {
    const res = await fetch(`/api/workspaces/${encodeURIComponent(space.id)}/chats`);
    if (!res.ok) return;   // an older server has no chat list: the panel stays empty
    const data = await res.json();
    // Redrawn only when something changed, so the regular check doesn't take the focus out of the list.
    const drawn = JSON.stringify([space.id, data, new Date().toDateString()]);
    if (renamingChat || drawn === chatsDrawn) return;
    chatsDrawn = drawn;
    if (Number.isFinite(data.keepDays)) chatKeepDays = data.keepDays;
    $('chats-room').textContent = `· ${space.name}`;
    // An open chat without a message yet gets no row: "New chat" itself is highlighted for it.
    const fresh = (data.chats || []).some((c) => c.current && !c.title);
    $('chats-new').classList.toggle('current', fresh);
    $('chats-new').textContent = fresh ? 'New chat' : '+ New chat';
    if (fresh) $('chats-new').setAttribute('aria-current', 'true'); else $('chats-new').removeAttribute('aria-current');
    chatList.replaceChildren(...(data.chats || []).filter((c) => c.title || !c.current).map(chatRow));
    // Archived chats, when there are any (an older server sends none): closed until asked for, except when the
    // chat that's open is one of them.
    const archived = data.archived || [];
    chatsArchived.hidden = !archived.length;
    chatsArchived.querySelector('summary').textContent = `Archived (${data.archivedTotal || archived.length})`;
    chatArchivedList.replaceChildren(...archived.map(chatRow));
    if (archived.some((c) => c.current)) chatsArchived.open = true;
    const more = (data.total || 0) - (data.chats || []).length;
    chatsNote.textContent = more > 0 ? `Showing the latest ${data.chats.length} of ${data.total} chats.` : !(data.chats || []).some((c) => c.title) ? 'Chats in this room are kept here, so you can go back to one.' : '';
    chatsNote.hidden = !chatsNote.textContent;
  } catch { /* try again next time */ }
}

const spaceEditor = $('space-editor');
const spaceForm = $('space-form');
const spaceError = $('space-error');
let editingSpace = null;
let spaceSnapshot = null;   // the form as it was at open, to spot unsaved changes

function openSpaceEditor(w) {
  editingSpace = w;
  $('space-editor-title').textContent = w ? `${w.name} · settings` : 'New room';
  $('space-save').textContent = w ? 'Save' : 'Create room';
  $('space-remove').hidden = !w || w.isDefault;
  $('space-name').value = w ? w.name : '';
  $('space-description').value = w ? w.description || '' : '';
  // A room list from before briefs (an older server) has none.
  $('space-brief').value = w ? w.brief || '' : '';
  $('space-everyone').checked = Boolean(w && w.members == null);
  const list = $('space-members');
  list.replaceChildren();
  for (const [role, label] of [['advisor', 'Advisors'], ['maker', 'Makers · work only after your approval']]) {
    list.appendChild(el('p', 'member-group', label));
    const group = el('div', 'member-grid');
    for (const a of catalogue.filter((x) => x.role === role)) {
      const option = el('label', 'member-option');
      const box = el('input');
      box.type = 'checkbox';
      box.dataset.member = a.key;
      box.checked = Boolean(w && (w.members == null || w.members.includes(a.key)));
      option.append(box, avatarFor(a.key), el('span', null, a.name));
      group.appendChild(option);
    }
    list.appendChild(group);
  }
  const select = $('space-focus');
  select.replaceChildren(el('option', null, 'None · Coen answers himself'), ...catalogue.filter((a) => a.role === 'advisor').map((a) => {
    const opt = el('option', null, a.name);
    opt.value = a.key;
    return opt;
  }));
  select.firstChild.value = '';
  select.value = (w && w.focus) || '';
  // What the room can use; a new room starts with nothing beyond drafts/ (the server's default too).
  const access = (w && w.access) || { files: [], sites: [], webSearch: false, notion: false, m365: false };
  accessLists.files = [...access.files];
  accessLists.sites = [...access.sites];
  editingFolder = null;
  renderAccessList('files');
  renderAccessList('sites');
  $('access-websearch').checked = access.webSearch;
  $('access-notion').checked = access.notion;
  $('access-m365').checked = access.m365 === true;
  renderMcpChoices(access.mcp || {});
  // What the room can propose; a new room starts with nothing (the server's default too).
  const targets = (w && w.targets) || { repos: [], notionDatabases: [], notionPlaces: [] };
  // Public repos (e.g. open-source ones) are a separate list; the private list is the rest.
  accessLists.publicRepos = [...(targets.publicRepos || [])];
  accessLists.repos = targets.repos.filter((r) => !accessLists.publicRepos.includes(r));
  renderAccessList('repos');
  renderAccessList('publicRepos');
  accessLists.allowedRecipients = [...(targets.allowedRecipients || [])];
  renderAccessList('allowedRecipients');
  // Rooms saved before saving files existed have no save folders.
  accessLists.saveFolders = [...(targets.saveFolders || [])];
  renderAccessList('saveFolders');
  $('targets-send-from').value = targets.sendFrom || '';
  // A page from before the room's own databases has none to show; the server keeps the room's when it saves.
  roomDbs = (targets.notionDatabases || []).map((d) => ({ ...d }));
  renderRoomDbs();
  places = targets.notionPlaces.map((p) => ({ ...p }));
  editingPlace = null;
  renderPlaces();
  $('targets-notion').hidden = !notionOn;
  $('targets-notion-off').hidden = notionOn;
  syncEveryone();
  updateSpaceSummary();
  selectSpaceTab(spaceTabs[0], false);   // always opens on General
  // Text left in the add boxes from an earlier visit would otherwise block the save.
  for (const id of PENDING_INPUTS) $(id).value = '';
  clearSpaceErrors();
  spaceSnapshot = JSON.stringify(spaceBody());
  spaceEditor.showModal();
  $('space-name').focus();
  if (w && w.id && notionOn && roomDbs.some((d) => !d.columns || !d.draft)) refreshRoomDbs(w.id);
}

// Databases whose columns haven't been read yet (moved over from the old setup): read now, and their rows show what
// Notion said. Only what was read changes; names, purposes and draft choices made since opening stay.
async function refreshRoomDbs(roomId) {
  try {
    const res = await fetch(`/api/workspaces/${encodeURIComponent(roomId)}/notion-databases/refresh`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
    if (!res.ok) return;
    const fresh = ((await res.json()).workspace.targets.notionDatabases) || [];
    for (const d of roomDbs) {
      const f = fresh.find((x) => x.id === d.id);
      // A draft value Notion now suggests is taken when none was chosen yet.
      if (f) Object.assign(d, { columns: f.columns, cols: f.cols, draftChoices: f.draftChoices, postsReady: f.postsReady, readError: f.readError });
      const suggested = f && !d.draft && (f.draftChoices || []).find((c) => c.suggested);
      if (suggested) d.draft = { column: suggested.column, value: suggested.suggested };
    }
    if (spaceEditor.open) renderRoomDbs();
  } catch { /* the rows keep saying what they said */ }
}

// "Everyone" keeps the room open to agents added later, so the individual boxes don't apply.
function syncEveryone() {
  const all = $('space-everyone').checked;
  $('space-members').querySelectorAll('input').forEach((b) => { b.disabled = all; if (all) b.checked = true; });
  $('space-members').classList.toggle('disabled', all);
}

// Folders and sites as editable lists; the server checks them (real folders, not too broad; exact site names).
const accessLists = { files: [], sites: [], repos: [], publicRepos: [], allowedRecipients: [], saveFolders: [] };   // repos: the private ones
let places = [];   // Notion places: { id or url, name, for }
let roomDbs = [];   // { id, name, for, draft: { column, value } | null, columns (a count), draftChoices, postsReady, readError }
let editingPlace = null;   // index of the place open for editing in its row
let editingFolder = null;  // the same for "Folders it can read"
let dragPlace = null;      // index of the place being dragged
const ACCESS_UI = {
  files: { list: 'access-files', input: 'access-file-input', add: 'access-file-add', error: 'access-file-error', label: 'Folders it can read', empty: 'Only drafts/' },
  sites: { list: 'access-sites', input: 'access-site-input', add: 'access-site-add', error: 'access-site-error', label: 'Sites it can open', empty: 'None: opening web pages is off' },
  repos: { list: 'targets-repos', input: 'targets-repo-input', add: 'targets-repo-add', error: 'targets-repo-error', label: 'Private repos for issues', empty: 'None' },
  publicRepos: { list: 'targets-public-repos', input: 'targets-public-repo-input', add: 'targets-public-repo-add', error: 'targets-public-repo-error', label: 'Public repos for issues', empty: 'None: no public issues from this room' },
  allowedRecipients: { list: 'targets-recipients', input: 'targets-recipient-input', add: 'targets-recipient-add', error: 'targets-recipient-error', label: 'Email recipients for drafts', empty: 'None: no email drafts from this room' },
  saveFolders: { list: 'targets-save-folders', input: 'targets-save-folder-input', add: 'targets-save-folder-add', error: 'targets-save-folder-error', label: 'Folders for saved files', empty: 'None: no saving files from this room' },
};

// Error boxes per section, keyed like ACCESS_UI plus Notion places; and every add box that can hold unadded text.
const PLACE_INPUTS = ['targets-place-url', 'targets-place-name', 'targets-place-for'];
const DB_INPUTS = ['targets-db-url', 'targets-db-name', 'targets-db-for'];
const PENDING_INPUTS = [...Object.values(ACCESS_UI).map((ui) => ui.input), ...PLACE_INPUTS, ...DB_INPUTS];
const SECTION_ERRORS = { ...Object.fromEntries(Object.entries(ACCESS_UI).map(([kind, ui]) => [kind, ui.error])), places: 'targets-place-error', dbs: 'targets-db-error' };

function clearSpaceErrors() {
  spaceError.textContent = '';
  for (const id of Object.values(SECTION_ERRORS)) { $(id).textContent = ''; $(id).hidden = true; }
}

// Show an error in its section (or the general box when there's none, or it's hidden), switching to that section's tab and bringing it into view.
function showSpaceError(message, section) {
  const own = section ? $(SECTION_ERRORS[section]) : null;
  // The box itself starts hidden, so look from its parent up. #targets-notion is hidden when Notion is off; a tab panel is only hidden because another tab is showing, so it doesn't count.
  const box = own && !own.parentElement.closest('[hidden]:not([role="tabpanel"])') ? own : spaceError;
  box.textContent = message;
  box.hidden = false;
  const panel = box.closest('[role="tabpanel"]');
  if (panel && panel.hidden) selectSpaceTab($(panel.getAttribute('aria-labelledby')), false);
  // The box itself, not its section: a long section would leave the box under the sticky Save bar.
  box.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
}

// Text typed in an add box but never added; the save stops and names it rather than dropping it.
function unaddedValue() {
  const quote = (v) => (v.length > 60 ? `${v.slice(0, 57)}…` : v);
  // A folder left open for editing counts too: its box isn't in the form until Done.
  if (editingFolder !== null) return { section: 'files', input: 'access-file-edit', message: `“${quote(accessLists.files[editingFolder])}” under “${ACCESS_UI.files.label}” is still open for editing. Click Done or Cancel on it, then save.` };
  for (const [kind, ui] of Object.entries(ACCESS_UI)) {
    const value = $(ui.input).value.trim();
    if (value) return { section: kind, input: ui.input, message: `“${quote(value)}” under “${ui.label}” isn't added yet. Click ${$(ui.add).textContent}, or clear the box, then save.` };
  }
  if ($('targets-notion').hidden) return null;
  // A place left open for editing counts too: its boxes aren't in the form until Done.
  if (editingPlace !== null) return { section: 'places', input: 'targets-place-edit-name', message: `“${quote(places[editingPlace].name)}” under “Notion places for pages” is still open for editing. Click Done or Cancel on it, then save.` };
  const dbInput = DB_INPUTS.find((id) => $(id).value.trim());
  if (dbInput) return { section: 'dbs', input: dbInput, message: `“${quote($(dbInput).value.trim())}” under “Notion databases” isn't added yet. Click Add database, or clear the boxes, then save.` };
  const input = PLACE_INPUTS.find((id) => $(id).value.trim());
  if (!input) return null;
  return { section: 'places', input, message: `“${quote($(input).value.trim())}” under “Notion places for pages” isn't added yet. Click Add place, or clear the boxes, then save.` };
}

// Server errors go to the section whose current value they quote ("value"); failing that, to the one section they name.
function sectionForServerError(message) {
  const text = String(message || '');
  if (text.includes('for "Send from"')) return 'allowedRecipients';
  const quoted = (v) => Boolean(v) && text.includes(`"${v}"`);
  // An Output DB given as a place comes back unquoted, as "<name or id> is an Output DB…".
  const isPlace = (v) => quoted(v) || (Boolean(v) && text.startsWith(`${v} is `));
  const holders = Object.keys(ACCESS_UI).filter((kind) => accessLists[kind].some(quoted));
  if (places.some((p) => [p.url, p.id, p.name].some(isPlace))) holders.push('places');
  if (roomDbs.some((d) => [d.id, d.name].some(quoted))) holders.push('dbs');
  // Public repos are sent inside repos too, so a value in both lists belongs to Public repos.
  const sections = holders.includes('publicRepos') ? holders.filter((kind) => kind !== 'repos') : holders;
  const byKeyword = keywordSection(text);
  if (sections.length === 1) return sections[0];
  if (sections.length > 1) return sections.includes(byKeyword) ? byKeyword : null;
  return byKeyword;
}

// Fallback: the one section a message names by keyword (folder, site, repo, recipient, place), or null.
function keywordSection(text) {
  const named = (kind) => accessLists[kind].some((v) => text.includes(v));
  const found = [];
  if (/\bsave folders?\b/i.test(text)) found.push('saveFolders');
  else if (/\bfolders?\b/i.test(text)) found.push('files');
  if (/\bsites?\b/i.test(text)) found.push('sites');
  if (/\brepos?\b|\brepositor(?:y|ies)\b/i.test(text)) found.push(named('publicRepos') || (!named('repos') && /\bpublic\b/i.test(text)) ? 'publicRepos' : 'repos');
  if (/\brecipients?\b/i.test(text)) found.push('allowedRecipients');
  if (/\bplaces?\b/i.test(text)) found.push('places');
  return found.length === 1 ? found[0] : null;
}

function renderAccessList(kind) {
  const ui = ACCESS_UI[kind];
  const list = $(ui.list);
  list.replaceChildren();
  if (!accessLists[kind].length) list.appendChild(el('li', 'access-empty', ui.empty));
  accessLists[kind].forEach((value, i) => {
    const item = el('li');
    const remove = el('button', 'access-remove', '×');
    remove.type = 'button';
    remove.title = `Remove ${value}`;
    remove.setAttribute('aria-label', `Remove ${value}`);
    remove.addEventListener('click', () => {
      accessLists[kind].splice(i, 1);
      if (kind === 'files' && editingFolder !== null && i < editingFolder) editingFolder -= 1;
      renderAccessList(kind);
    });
    item.append(el('code', null, value));
    // Folders are long and easy to mistype, so they get a pencil; the other lists are quicker to remove and re-add.
    if (kind === 'files') {
      const edit = el('button', 'access-remove row-change', '✎');
      edit.type = 'button';
      edit.title = `Edit ${value}`;
      edit.setAttribute('aria-label', `Edit ${value}`);
      edit.addEventListener('click', () => {
        editingFolder = i;
        renderAccessList(kind);
        $('access-file-edit').focus();
      });
      item.append(edit);
    }
    item.append(remove);
    list.appendChild(kind === 'files' && i === editingFolder ? folderEditRow(value, i) : item);
  });
  updateSpaceSummary();
}

// A folder row opened into a box, like a place: Done applies it to the form, Cancel or Esc leaves it as it was.
function folderEditRow(value, i) {
  const item = el('li', 'row-edit');
  const input = el('input');
  input.id = 'access-file-edit';
  input.value = value;
  input.setAttribute('aria-label', 'Folder');
  input.autocomplete = 'off';
  const close = () => {
    editingFolder = null;
    renderAccessList('files');
    const row = $('access-files').children[Math.min(i, accessLists.files.length - 1)];
    if (row) row.querySelector('.row-change').focus();
  };
  const apply = () => {
    const folder = input.value.trim().replace(/\/+$/, '');
    if (!folder) { showSpaceError('A folder needs its path.', 'files'); return; }
    // Changed into one that's already listed: the two become one.
    if (accessLists.files.some((f, at) => f === folder && at !== i)) accessLists.files.splice(i, 1);
    else accessLists.files[i] = folder;
    clearSpaceErrors();
    close();
  };
  const done = el('button', 'ghost', 'Done');
  done.type = 'button';
  done.addEventListener('click', apply);
  const cancel = el('button', 'ghost', 'Cancel');
  cancel.type = 'button';
  cancel.addEventListener('click', close);
  item.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && e.target.tagName === 'INPUT') { e.preventDefault(); apply(); }
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); }
  });
  item.append(input, done, cancel);
  return item;
}

for (const kind of Object.keys(ACCESS_UI)) {
  const ui = ACCESS_UI[kind];
  const add = () => {
    let value = $(ui.input).value.trim().replace(/^https?:\/\//, '').replace(/\/+$/, '');
    if (kind === 'repos' || kind === 'publicRepos') {
      value = value.replace(/^github\.com\//, '');
      const other = kind === 'repos' ? 'publicRepos' : 'repos';
      accessLists[other] = accessLists[other].filter((r) => r !== value);
      renderAccessList(other);
    }
    if (!value) return;
    if (!accessLists[kind].includes(value)) accessLists[kind].push(value);
    $(ui.input).value = '';
    renderAccessList(kind);
  };
  $(ui.add).addEventListener('click', add);
  $(ui.input).addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); add(); } });
}

function renderPlaces() {
  const list = $('targets-places');
  list.replaceChildren();
  if (!places.length) list.appendChild(el('li', 'access-empty', 'None: no Notion pages from this room'));
  places.forEach((p, i) => list.appendChild(i === editingPlace ? placeEditRow(p, i) : placeRow(p, i)));
  updateSpaceSummary();
}

// A saved place only has its page id; shown as a link so the box holds something that can be pasted back.
const placeLink = (p) => p.url || `https://www.notion.so/${p.id}`;

function movePlace(from, to) {
  if (to < 0 || to >= places.length || to === from) return false;
  places.splice(to, 0, places.splice(from, 1)[0]);
  return true;
}

// A row: drag it (or use the arrow keys on its grip) to reorder, the pencil to change it, × to remove it.
function placeRow(p, i) {
  const item = el('li', 'place-row');
  // A span, not a button: Firefox won't start a drag from a button.
  const grip = el('span', 'place-grip', '⠿');
  grip.tabIndex = 0;
  grip.setAttribute('role', 'button');
  grip.title = 'Drag to reorder, or use the up and down arrow keys';
  grip.setAttribute('aria-label', `Move ${p.name}, ${i + 1} of ${places.length}: up and down arrow keys`);
  grip.addEventListener('keydown', (e) => {
    const to = { ArrowUp: i - 1, ArrowDown: i + 1 }[e.key];
    if (to === undefined) return;
    e.preventDefault();
    if (editingPlace !== null || !movePlace(i, to)) return;
    renderPlaces();
    $('targets-places').children[to].querySelector('.place-grip').focus();
  });
  const edit = el('button', 'access-remove row-change', '✎');
  edit.type = 'button';
  edit.title = `Edit ${p.name}`;
  edit.setAttribute('aria-label', `Edit ${p.name}`);
  edit.addEventListener('click', () => {
    editingPlace = i;
    renderPlaces();
    $('targets-place-edit-name').focus();
  });
  const remove = el('button', 'access-remove', '×');
  remove.type = 'button';
  remove.setAttribute('aria-label', `Remove ${p.name}`);
  remove.addEventListener('click', () => {
    places.splice(i, 1);
    if (editingPlace !== null && i < editingPlace) editingPlace -= 1;
    renderPlaces();
  });
  item.append(grip, el('span', 'place-text', p.for ? `${p.name} · ${p.for}` : p.name), edit, remove);
  // No dragging while a row is open for editing: its index would move under it.
  if (editingPlace !== null) return item;
  item.draggable = true;
  const clearMarks = () => $('targets-places').querySelectorAll('.drop-before, .drop-after').forEach((n) => n.classList.remove('drop-before', 'drop-after'));
  item.addEventListener('dragstart', (e) => {
    dragPlace = i;
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/plain', p.name);
    item.classList.add('dragging');
  });
  item.addEventListener('dragover', (e) => {
    if (dragPlace === null) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    const box = item.getBoundingClientRect();
    clearMarks();
    item.classList.add(e.clientY > box.top + box.height / 2 ? 'drop-after' : 'drop-before');
  });
  item.addEventListener('drop', (e) => {
    if (dragPlace === null) return;
    e.preventDefault();
    const to = item.classList.contains('drop-after') ? i + 1 : i;
    movePlace(dragPlace, dragPlace < to ? to - 1 : to);
  });
  // Fires on the dragged row after a drop or a cancelled drag; the list is redrawn here, not in drop, so this row is still there to get it.
  item.addEventListener('dragend', () => { dragPlace = null; renderPlaces(); });
  return item;
}

// The same row opened into boxes. Done applies it to the form (the room's Save stores it); Cancel or Esc leaves it as it was.
function placeEditRow(p, i) {
  const item = el('li', 'row-edit');
  const box = (value, label) => {
    const input = el('input');
    input.value = value;
    input.placeholder = label;
    input.setAttribute('aria-label', label);
    input.autocomplete = 'off';
    return input;
  };
  const link = box(placeLink(p), 'Notion page link');
  const name = box(p.name, 'Name');
  name.id = 'targets-place-edit-name';
  const what = box(p.for || '', "What it's for (optional)");
  const close = () => {
    editingPlace = null;
    renderPlaces();
    $('targets-places').children[i].querySelector('.row-change').focus();
  };
  const apply = () => {
    const url = link.value.trim();
    if (!url || !name.value.trim()) { showSpaceError('A place needs its Notion link and a name.', 'places'); return; }
    // An untouched link keeps the saved page id.
    places[i] = { ...(p.id && url === placeLink(p) ? { id: p.id } : { url }), name: name.value.trim(), for: what.value.trim() };
    clearSpaceErrors();
    close();
  };
  const done = el('button', 'ghost', 'Done');
  done.type = 'button';
  done.addEventListener('click', apply);
  const cancel = el('button', 'ghost', 'Cancel');
  cancel.type = 'button';
  cancel.addEventListener('click', close);
  // Enter would submit the whole form and Esc would close the dialog; here they belong to the row.
  item.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && e.target.tagName === 'INPUT') { e.preventDefault(); apply(); }
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); }
  });
  item.append(link, name, what, done, cancel);
  return item;
}

// The Exec Room's MCP servers in "Can use": one box each, with the server's state when agents can't use it now (the
// switch is kept either way). A server a room has on that isn't set up any more is kept, unseen, when saving.
function renderMcpChoices(on) {
  $('access-mcp-sec').hidden = !mcpServers.length;
  $('access-mcp-list').replaceChildren(...mcpServers.map((m) => {
    const label = el('label', 'choice');
    const box = el('input');
    box.type = 'checkbox';
    box.dataset.mcp = m.id;
    box.checked = on[m.id] === true;
    const text = el('span');
    // What switching it on means, from the catalog (a server added by hand: its ticked tools, which only read).
    text.append(el('b', null, m.name), m.roomLine ? `: ${m.roomLine}` : ' · read-only');
    if (!m.usable) text.append(' ', el('small', 'mcp-off', `(${m.statusText.toLowerCase()})`));
    label.append(box, text);
    return label;
  }));
  mcpKept = Object.fromEntries(Object.keys(on).filter((id) => on[id] === true && !mcpServers.some((m) => m.id === id)).map((id) => [id, true]));
}
let mcpKept = {};
const mcpChecked = () => [...$('access-mcp-list').querySelectorAll('input:checked')].map((b) => b.dataset.mcp);

// Live summary on top, a count per section and per tab, from the lists and boxes as they are now.
function updateSpaceSummary() {
  const len = (kind) => accessLists[kind].length;
  const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
  const setCount = (id, text, on) => { $(id).textContent = text; $(id).classList.toggle('on', on); };
  const everyone = $('space-everyone').checked;
  const members = $('space-members').querySelectorAll('input:checked').length;
  const webSearch = $('access-websearch').checked;
  const notionRead = $('access-notion').checked;
  const m365Read = $('access-m365').checked;
  const mcpOn = mcpChecked().length;
  const dbs = roomDbs.length;
  setCount('space-count-general', everyone ? 'all' : plural(members, 'member'), everyone || members > 0);
  setCount('access-file-count', String(len('files')), len('files') > 0);
  setCount('access-site-count', String(len('sites')), len('sites') > 0);
  setCount('access-websearch-count', webSearch ? 'on' : 'off', webSearch);
  setCount('access-notion-count', notionRead ? 'read' : 'off', notionRead);
  setCount('access-m365-count', m365Read ? 'read' : 'off', m365Read);
  setCount('access-mcp-count', mcpOn ? String(mcpOn) : 'off', mcpOn > 0);
  setCount('targets-repo-count', String(len('repos')), len('repos') > 0);
  setCount('targets-public-repo-count', String(len('publicRepos')), len('publicRepos') > 0);
  setCount('targets-recipient-count', len('allowedRecipients') ? String(len('allowedRecipients')) : 'off', len('allowedRecipients') > 0);
  setCount('targets-save-folder-count', len('saveFolders') ? String(len('saveFolders')) : 'off', len('saveFolders') > 0);
  setCount('targets-db-count', String(dbs), dbs > 0);
  setCount('targets-place-count', String(places.length), places.length > 0);
  // Tab labels: how many sections there are switched on, and an amber dot when something there reaches outside.
  const useOn = [len('files'), len('sites'), webSearch, notionRead, m365Read, mcpOn].filter(Boolean).length;
  const proposeOn = [len('repos'), len('publicRepos'), len('allowedRecipients'), len('saveFolders'), notionOn && dbs, notionOn && places.length].filter(Boolean).length;
  setCount('space-tab-use-count', String(useOn), useOn > 0);
  setCount('space-tab-propose-count', String(proposeOn), proposeOn > 0);
  $('space-tab-use-dot').hidden = !(webSearch || mcpOn);
  $('space-tab-propose-dot').hidden = !(len('publicRepos') || len('allowedRecipients'));
  // Each part is [text, reaches outside?]; the ones that reach outside get the amber mark.
  const reads = [[len('files') ? plural(len('files'), 'folder') : 'drafts/ only'], [len('sites') ? plural(len('sites'), 'site') : 'no sites']];
  if (webSearch) reads.push(['web search', true]);
  if (notionRead) reads.push(['Notion (read)']);
  if (m365Read) reads.push(['Microsoft 365 mail (read)']);
  if (mcpOn) reads.push([plural(mcpOn, 'MCP server'), true]);
  const proposes = [];
  if (len('repos')) proposes.push([plural(len('repos'), 'private repo')]);
  if (len('publicRepos')) proposes.push([plural(len('publicRepos'), 'public repo'), true]);
  if (notionOn && dbs) proposes.push([plural(dbs, 'Notion database')]);
  if (notionOn && places.length) proposes.push([plural(places.length, 'Notion place')]);
  if (len('saveFolders')) proposes.push([plural(len('saveFolders'), 'save folder')]);
  if (!proposes.length) proposes.push(['nothing']);
  proposes.push(len('allowedRecipients') ? [plural(len('allowedRecipients'), 'email recipient'), true] : ['email off']);
  const parts = (items) => items.flatMap(([text, out], i) => [...(i ? [' · '] : []), out ? el('span', 'out', text) : text]);
  $('space-summary').replaceChildren(el('b', null, 'Reads'), ' ', ...parts(reads), ' — ', el('b', null, 'Proposes'), ' ', ...parts(proposes));
  renderNotGiven();
}

// Agents built in the room get only the tools ticked on them, so a switch on here can still leave one of them out.
// Under each switch that is on: the room's own agents (members as ticked now) without that tool, with a button to
// their settings. Coen gets everything on here, so he is never listed.
const NOT_GIVEN = [
  ['access-file-missing', 'files', () => accessLists.files.length > 0],
  ['access-site-missing', 'web_fetch', () => accessLists.sites.length > 0],
  ['access-websearch-missing', 'web_search', () => $('access-websearch').checked],
  ['access-notion-missing', 'notion', () => $('access-notion').checked],
  ['access-m365-missing', 'm365', () => $('access-m365').checked],
  ['access-mcp-missing', 'mcp', () => mcpChecked().length > 0],
];
function renderNotGiven() {
  const everyone = $('space-everyone').checked;
  const ticked = new Set([...$('space-members').querySelectorAll('input:checked')].map((b) => b.dataset.member));
  const own = [...CUSTOM.values()].filter((a) => everyone || ticked.has(a.key));
  for (const [id, group, on] of NOT_GIVEN) {
    const box = $(id);
    const missing = on() ? own.filter((a) => !(a.tools || []).includes(group)) : [];
    box.hidden = !missing.length;
    if (!missing.length) { box.replaceChildren(); continue; }
    const names = missing.map((a) => a.name);
    const list = names.length === 1 ? names[0] : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
    const note = el('p', 'sec-note', `Not given to ${list}: agents you built get only the tools ticked in their own settings.`);
    const buttons = el('div', 'not-given-buttons');
    for (const a of missing) {
      const b = el('button', 'ghost', `${a.name}'s settings`);
      b.type = 'button';
      b.addEventListener('click', () => openAgentEditor(a, { fromSettings: true }));
      buttons.appendChild(b);
    }
    box.replaceChildren(note, buttons);
  }
}

// Folders, sites, public repos and recipients added since the dialog opened, and web search or Microsoft 365 mail
// switched on; each widens what the room reaches.
function spaceAdditions() {
  const before = JSON.parse(spaceSnapshot);
  const webSearch = $('access-websearch').checked && !before.access.webSearch ? ['web search'] : [];
  const m365 = $('access-m365').checked && !before.access.m365 ? ['Microsoft 365 mail (read-only)'] : [];
  const mcp = mcpChecked().filter((id) => !(before.access.mcp || {})[id]).map((id) => `MCP server ${mcpServers.find((m) => m.id === id).name}`);
  return [...webSearch, ...m365, ...mcp, ...[
    ['folder', accessLists.files, before.access.files],
    ['site', accessLists.sites, before.access.sites],
    ['public repo', accessLists.publicRepos, before.targets.publicRepos],
    ['email recipient', accessLists.allowedRecipients, before.targets.allowedRecipients],
    ['save folder', accessLists.saveFolders, before.targets.saveFolders || []],
  ].flatMap(([label, now, was]) => now.filter((v) => !was.includes(v)).map((v) => `${label} ${v}`))];
}

// Tabs: General / Can use / Can propose / Decisions. Roving tabindex; Left/Right (wrapping), Home and End move between them.
const spaceTabs = [...spaceEditor.querySelectorAll('[role="tab"]')];

function selectSpaceTab(tab, focus) {
  for (const t of spaceTabs) {
    const on = t === tab;
    t.setAttribute('aria-selected', String(on));
    t.tabIndex = on ? 0 : -1;
    $(t.getAttribute('aria-controls')).hidden = !on;
  }
  if (focus) tab.focus();
  // The Decisions tab is read fresh each time it is opened; the other tabs are the form.
  if (tab.id === 'space-tab-decisions') loadDecisions();
}

spaceTabs.forEach((tab, i) => {
  tab.addEventListener('click', () => selectSpaceTab(tab, true));
  tab.addEventListener('keydown', (e) => {
    const last = spaceTabs.length - 1;
    const to = { ArrowRight: i === last ? 0 : i + 1, ArrowLeft: i === 0 ? last : i - 1, Home: 0, End: last }[e.key];
    if (to === undefined || e.altKey || e.ctrlKey || e.metaKey) return;
    e.preventDefault();
    selectSpaceTab(spaceTabs[to], true);
  });
});

// ---- Exec Room settings: for the whole Exec Room, not one room. Its MCP servers: each with its state, a
// switch that pauses or resumes it in every room, and a gear for what it's set up with; and the icon pack. Servers are set up here (the
// Popular grid, or a custom one by its address) or by hand in room.config.json; this page never takes a command or
// a token.
const execSettings = $('exec-settings');
$('exec-settings-close').addEventListener('click', () => execSettings.close());

async function openExecSettings() {
  renderIconPacks();
  await renderMcpServers();
  execSettings.showModal();
}

// One option per icon pack, with a few of its animals. A choice is saved at once and every icon on the page follows.
function renderIconPacks() {
  $('icon-pack-status').textContent = '';
  $('icon-packs').replaceChildren(...iconPacks.map((p) => {
    const label = el('label', 'icon-pack');
    const radio = el('input');
    radio.type = 'radio';
    radio.name = 'icon-pack';
    radio.value = p.id;
    radio.checked = p.id === iconPack;
    radio.addEventListener('change', () => chooseIconPack(p.id));
    const faces = el('span', 'icon-pack-faces');
    for (const id of p.examples) {
      const img = el('img');
      img.src = presetSrc(id);
      img.alt = '';
      img.width = 36;
      img.height = 36;
      faces.append(img);
    }
    label.append(radio, el('span', 'icon-pack-name', capital(p.id)), faces);
    return label;
  }));
}

async function chooseIconPack(pack) {
  const status = $('icon-pack-status');
  status.classList.remove('form-error');
  try {
    await agentRequest('/api/settings/icon-pack', { pack });
    await refreshAgents();
    status.textContent = `${capital(pack)} is on, in every room.`;
  } catch (err) {
    status.classList.add('form-error');
    status.textContent = `Couldn't switch: ${err.message}`;
  }
  // What the server has now, also after two quick clicks or a failed one.
  for (const radio of $('icon-packs').querySelectorAll('input')) radio.checked = radio.value === iconPack;
}

async function renderMcpServers(focusId) {
  const list = $('mcp-list');
  let data;
  try {
    const res = await fetch('/api/mcp');
    if (!res.ok) throw new Error(`the server answered ${res.status}`);
    data = await res.json();
  } catch (err) {
    list.replaceChildren(el('p', 'form-error', `Couldn't load the MCP servers: ${err.message}`));
    return;
  }
  mcpLastSeen = JSON.stringify(data.servers.map((m) => [m.id, m.status]));
  $('mcp-count').textContent = String(data.servers.length);
  $('mcp-count').classList.toggle('on', data.servers.length > 0);
  list.replaceChildren(...(data.servers.length ? data.servers.map(mcpItem) : [el('p', 'sec-note', 'None set up yet: set one up below.')]));
  $('mcp-popular').replaceChildren(...(data.catalog.length ? data.catalog.map(mcpPopularCard) : [el('p', 'sec-note', 'The catalog is empty.')]));
  const custom = el('button', 'ghost', 'Add custom MCP');
  custom.type = 'button';
  custom.addEventListener('click', () => mcpSetupForm(null));
  $('mcp-custom').replaceChildren(el('p', 'sec-note', 'A server at a web address (https://…). A program on this computer can only be added by hand in the config file.'), custom);
  $('mcp-howto').textContent = `Servers can also be set up by hand in ${data.configFile}; those start when the Exec Room restarts, and win over one set up here with the same name. A change here applies from the next message on.`;
  if (focusId) {
    const sw = list.querySelector(`[data-mcp-switch="${CSS.escape(focusId)}"]`);
    if (sw) sw.focus();
  }
}

function mcpItem(m) {
  const item = el('div', 'mcp-item');
  const card = el('div', `mcp-card${m.usable ? '' : ' off'}`);
  const icon = el('div', 'mcp-icon', m.name.slice(0, 1).toUpperCase());
  icon.setAttribute('aria-hidden', 'true');
  const main = el('div', 'mcp-main');
  const status = el('div', 'mcp-status');
  const dot = el('span', `mcp-dot${m.usable ? ' ok' : m.paused || m.status === 'checking' || (m.status === 'ready' && !m.tools.length) ? '' : ' bad'}`);
  dot.setAttribute('aria-hidden', 'true');
  status.append(dot, m.statusText);
  // Since when a sign-in hasn't been accepted, so it can be put next to what happened then (in the service's settings).
  if (m.since) {
    const when = new Date(m.since);
    if (!Number.isNaN(when.getTime())) status.append(` · since ${when.toLocaleString(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}`);
  }
  main.append(el('div', 'mcp-name', m.name), status);
  const details = el('div', 'mcp-details');
  details.id = `mcp-details-${m.id}`;
  details.hidden = true;
  const gear = el('button', 'ghost mcp-gear', '⚙');
  gear.type = 'button';
  gear.setAttribute('aria-label', `Details for ${m.name}`);
  gear.setAttribute('aria-expanded', 'false');
  gear.setAttribute('aria-controls', details.id);
  gear.addEventListener('click', () => {
    details.hidden = !details.hidden;
    gear.setAttribute('aria-expanded', String(!details.hidden));
  });
  // Only a server that works can be paused or resumed; one that didn't start says why under the gear.
  const sw = el('button', 'mcp-switch');
  sw.type = 'button';
  sw.dataset.mcpSwitch = m.id;
  sw.setAttribute('role', 'switch');
  sw.setAttribute('aria-checked', String(m.status === 'ready' && !m.paused));
  sw.setAttribute('aria-label', `${m.name}, on in the rooms that use it`);
  sw.disabled = m.status !== 'ready';
  sw.addEventListener('click', async () => {
    sw.disabled = true;
    try {
      await agentRequest(`/api/mcp/${encodeURIComponent(m.id)}/pause`, { paused: !m.paused });
      await renderMcpServers(m.id);
      await loadSpaces();
    } catch (err) {
      sw.disabled = false;
      details.hidden = false;
      details.prepend(el('p', 'form-error', `Couldn't change it: ${err.message}`));
    }
  });
  card.append(icon, main, gear, sw);
  const row = (label, value) => {
    const p = el('p', 'mcp-row');
    p.append(el('b', null, `${label}: `), value);
    return p;
  };
  if (m.problem) details.append(el('p', `mcp-problem${m.usable ? '' : ' bad'}`, m.problem.charAt(0).toUpperCase() + m.problem.slice(1) + '.'));
  // What this service means in plain words (from the catalog): what agents can do, what the Exec Room does after you
  // approve a card, and what never happens. A server added by hand: agents get the tools ticked for it, nothing else.
  const ex = m.explain || {};
  details.append(
    row('Agents can', ex.agentsCan || (m.tools.length ? 'use the tools ticked below, which only read.' : 'nothing yet: tick the tools below.')),
    ...(ex.approved ? [row('After you approve a card, the Exec Room can', ex.approved)] : []),
    ...(ex.never ? [row('Never', ex.never)] : []),
  );
  // The tools themselves, folded: what agents call, and how many others the server offers (blocked for agents).
  const tools = el('details', 'mcp-tools-fold');
  tools.append(el('summary', null, `Tools agents use (${m.tools.length})${m.blocked ? ` · blocked (${m.blocked})` : ''}`));
  tools.append(
    ...(m.choices ? [] : [row(`Tools agents may use (${m.tools.length})`, m.tools.join(', '))]),
    // Blocked for agents only: the Exec Room's own saves go through the same sign-in, after approval.
    ...(m.blocked ? [row('Blocked for agents', `${m.blocked} other ${m.blocked === 1 ? 'tool' : 'tools'} the server offers.`)] : []),
  );
  details.append(tools);
  // What the Exec Room itself uses after you approve a card: where to and with which access (it can differ from this
  // card's: GitHub's issues go through gh with your own login). A server added by hand: nothing, it never writes there.
  if (ex.approved || m.origin !== 'catalog') {
    const uses = el('details', 'mcp-tools-fold');
    uses.append(el('summary', null, 'What the Exec Room uses after you approve'),
      el('p', 'sec-note', ex.roomUses || (m.origin === 'catalog' ? 'nothing is said about this service yet.' : 'nothing: the Exec Room never writes through a server you add yourself.')));
    details.append(uses);
  }
  if (m.description) details.append(el('p', 'sec-note', m.description));
  details.append(
    row('Token', m.via === 'connect' ? 'from signing in with Connect' : m.tokenSource ? `from 1Password, “${m.tokenSource.item}”, field “${m.tokenSource.field}”` : m.tokenFrom ? `from ${m.tokenFrom}` : 'none'),
    ...(m.address ? [row('Address', m.address)] : []),
    m.notion ? row('Rooms with Notion on', m.rooms.length ? m.rooms.map((r) => r.name).join(', ') : "none yet: switch Notion on in a room's settings, under Can use")
      : row('Rooms with it on', m.rooms.length ? m.rooms.map((r) => r.name).join(', ') : "none yet: switch it on in a room's settings, under Can use"),
    ...(m.notion ? [el('p', 'sec-note', `Agents in rooms with Notion on read Notion through this sign-in${m.notion.reading ? '' : ' (not right now: no Notion for agents until it works and is on again)'}; the claude.ai Notion connector is not used. They can propose saving to the places you allow per room; nothing is written without your approval.${m.notion.saving ? '' : ' Saving goes through this sign-in again once it works.'}`)] : []),
    el('p', 'sec-note', m.source === 'page' ? `Set up on this page${m.origin === 'catalog' && m.by ? `, from the catalog (by ${m.by})` : ''}.`
      : m.origin === 'catalog' ? `From the catalog${m.by ? `, by ${m.by}` : ''}, set up in room.config.json.` : 'Added by hand in room.config.json, not checked: you marked its tools as only reading.'),
  );
  if (m.choices) tools.append(mcpToolChoices(m, details));
  if (m.source === 'page') {
    const actions = el('div', 'mcp-actions');
    if (m.via === 'connect') {
      const again = el('button', m.status === 'signin-expired' ? 'approve' : 'ghost', 'Sign in again');
      again.type = 'button';
      again.addEventListener('click', async () => {
        again.disabled = true;
        try {
          mcpSignInStarted((await agentRequest(`/api/mcp/${encodeURIComponent(m.id)}/signin`, {})).signInUrl, m.name);
        } catch (err) {
          details.prepend(el('p', 'form-error', err.message));
        }
        again.disabled = false;
      });
      actions.append(again);
    }
    const remove = el('button', 'ghost danger', 'Disconnect');
    remove.type = 'button';
    remove.addEventListener('click', async () => {
      if (!(await askConfirm(`Disconnect ${m.name}? Agents lose its tools in every room, and the Exec Room forgets its ${m.via === 'connect' ? 'sign-in' : 'token reference'}. ${m.via === 'connect' ? `To end the sign-in on ${m.name}'s side too, remove "Exec Room" in its own settings.` : ''}`, 'Disconnect'))) return;
      try {
        await agentRequest(`/api/mcp/${encodeURIComponent(m.id)}/remove`, {});
        await renderMcpServers();
        await loadSpaces();
      } catch (err) {
        details.prepend(el('p', 'form-error', err.message));
      }
    });
    actions.append(remove);
    details.append(actions);
  }
  // A server set up a moment ago with no tools ticked yet opens on its tool list.
  if (m.choices && m.status === 'ready' && !m.tools.length) {
    details.hidden = false;
    tools.open = true;
    gear.setAttribute('aria-expanded', 'true');
  }
  item.append(card, details);
  return item;
}

// The tools agents get from a server set up on this page. A catalog service lists its read tools (all ticked when it
// was set up); a custom server lists everything it offers, none ticked: only you can say which of them only read.
function mcpToolChoices(m, details) {
  const box = el('fieldset', 'mcp-tools');
  box.append(el('legend', null, m.origin === 'catalog' ? `Tools agents may use (${m.tools.length} of ${m.choices.length})` : `Tools agents may use (${m.tools.length} ticked)`));
  if (m.origin !== 'catalog') {
    box.append(el('p', 'sec-note', m.choices.length
      ? 'Tick only tools that read. Agents can\'t write themselves (writing goes through your approval). "Says it only reads" is the server\'s own claim, not checked by the Exec Room.'
      : 'The server offers no tools right now.'));
  }
  const list = el('div', 'mcp-tool-list');
  for (const t of m.choices) {
    const label = el('label', 'mcp-tool');
    const box1 = document.createElement('input');
    box1.type = 'checkbox';
    box1.value = t;
    box1.checked = m.tools.includes(t);
    label.append(box1, el('span', 'mcp-tool-name', t));
    if (m.origin !== 'catalog' && m.readHint.includes(t)) label.append(el('span', 'mcp-hint', 'says it only reads'));
    // A catalog tool that does a little more than read (Resend's labels) says so; the rest only read.
    if (m.origin === 'catalog' && m.kinds && m.kinds[t] === 'labels') label.append(el('span', 'mcp-hint', 'labels threads'));
    list.append(label);
  }
  const save = el('button', 'approve', 'Save tools');
  save.type = 'button';
  save.disabled = !m.choices.length;
  save.addEventListener('click', async () => {
    save.disabled = true;
    try {
      await agentRequest(`/api/mcp/${encodeURIComponent(m.id)}/tools`, { tools: [...list.querySelectorAll('input:checked')].map((i) => i.value) });
      await renderMcpServers(m.id);
      await loadSpaces();
    } catch (err) {
      save.disabled = false;
      details.prepend(el('p', 'form-error', `Couldn't save the tools: ${err.message}`));
    }
  });
  box.append(list, save);
  return box;
}

// ---- Setting up a server from the page: a catalog service from the Popular grid, or a custom one by its address,
// with Connect (signing in with the service in a new tab) or an API token from 1Password (the item's id: the
// page never takes a token itself, and the server finds the field).
let mcpLastSeen = '';
let mcpWaitTimer = null;

function mcpPopularCard(c) {
  const card = el('div', 'mcp-pop');
  const icon = el('div', 'mcp-icon', c.name.slice(0, 1).toUpperCase());
  icon.setAttribute('aria-hidden', 'true');
  const text = el('div', 'mcp-main');
  text.append(el('div', 'mcp-name', c.name), el('p', 'sec-note', c.description));
  const btn = el('button', c.setUp ? 'ghost' : 'approve', c.setUp ? 'Set up ✓' : 'Set Up');
  btn.type = 'button';
  btn.disabled = c.setUp;
  btn.setAttribute('aria-label', c.setUp ? `${c.name} is set up` : `Set up ${c.name}`);
  btn.addEventListener('click', () => mcpSetupForm(c));
  card.append(icon, text, btn);
  return card;
}

// One form for both: `c` is a catalog service, or null for a custom server.
function mcpSetupForm(c) {
  const box = $('mcp-setup');
  const form = el('form', 'mcp-setup');
  form.noValidate = true;
  form.append(el('h3', null, c ? `Set up ${c.name}` : 'Add a custom MCP server'));
  const field = (labelText, input, note) => {
    const label = el('label', 'field');
    label.append(el('span', null, labelText), input);
    if (note) label.append(el('span', 'field-note', note));
    return label;
  };
  const input = (name, placeholder) => {
    const i = document.createElement('input');
    i.name = name;
    i.placeholder = placeholder;
    i.autocomplete = 'off';
    i.spellcheck = false;
    return i;
  };
  let nameIn, urlIn;
  if (!c) {
    nameIn = input('name', 'e.g. Our docs');
    urlIn = input('url', 'https://…');
    form.append(field('Name', nameIn), field('Web address', urlIn, 'Where the server answers. No token, query or other details in it.'));
  }
  const ways = [];
  if (!c || c.connect) ways.push(['connect', 'Connect', `Sign in with ${c ? c.name : 'the service'} in a new tab. The Exec Room keeps the sign-in and renews it.`]);
  if (!c || c.tokenWhere !== null) ways.push(['token', 'API token from 1Password', `Make a token${c && c.tokenWhere ? ` (${c.tokenWhere})` : ''}, keep it in 1Password and give the item's id here. 1Password asks you to approve each time the Exec Room starts.`]);
  const group = el('fieldset', 'mcp-ways');
  group.append(el('legend', null, 'How the Exec Room gets in'));
  for (const [value, label, note] of ways) {
    const l = el('label', 'mcp-way');
    const r = document.createElement('input');
    r.type = 'radio';
    r.name = 'via';
    r.value = value;
    r.checked = value === ways[0][0];
    l.append(r, el('b', null, ` ${label}`), el('span', 'field-note', note));
    group.append(l);
  }
  const refIn = input('tokenItem', '26 letters and digits');
  const refField = field('1Password item id', refIn, 'In 1Password: the item\'s ⋯ menu, Copy item UUID. The Exec Room finds the field that holds the token. Never paste the token itself.');
  // When the item has more than one filled-in secret field, the server asks which one holds the token.
  const pick = el('fieldset', 'mcp-ways');
  pick.hidden = true;
  let pickFor = '';
  refIn.addEventListener('input', () => { pick.hidden = true; pick.replaceChildren(); pickFor = ''; });
  form.append(group, refField, pick);
  const error = el('p', 'form-error');
  error.setAttribute('role', 'alert');
  const go = el('button', 'approve', 'Set up');
  go.type = 'submit';
  const cancel = el('button', 'ghost', 'Cancel');
  cancel.type = 'button';
  cancel.addEventListener('click', () => box.replaceChildren());
  const buttons = el('div', 'mcp-actions');
  buttons.append(go, cancel);
  form.append(error, buttons);
  const way = () => form.querySelector('input[name="via"]:checked').value;
  const sync = () => { refField.hidden = way() !== 'token'; pick.hidden = way() !== 'token' || !pickFor; };
  group.addEventListener('change', sync);
  sync();
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    error.textContent = '';
    const item = refIn.value.trim();
    if (way() === 'token' && !/^[a-z0-9]{26}$/.test(item)) {
      // Checked here too, so a pasted token or 1Password's JSON (which can hold the token) is never sent.
      error.textContent = /^[{[]/.test(item) || /\b(github_pat_|ghp_|sk-|ntn_|secret_|xox[abpe]-)/i.test(item) || item.length > 60
        ? "That looks like the token itself or 1Password's JSON. Paste only the item's id (in 1Password: the item's ⋯ menu, Copy item UUID)."
        : "Paste the 1Password item's id: 26 letters and digits (in 1Password: the item's ⋯ menu, Copy item UUID), not its name or a reference.";
      refIn.focus();
      return;
    }
    // Only for a token, and only once the server has asked which field: with Connect the id box is empty, and so is
    // pickFor before any question, which must not count as a question unanswered.
    const asked = way() === 'token' && pickFor !== '' && pickFor === item;
    const chosen = asked ? pick.querySelector('input[name="tokenField"]:checked') : null;
    if (asked && !chosen) { error.textContent = 'Choose the field that holds the token.'; return; }
    const body = { via: way(), ...(c ? { catalog: c.id } : { name: nameIn.value, url: urlIn.value.trim() }),
      ...(way() === 'token' ? { tokenItem: item, ...(chosen ? { tokenField: chosen.value } : {}) } : {}) };
    go.disabled = true;
    go.textContent = way() === 'token' ? 'Waiting for 1Password…' : 'Starting…';
    try {
      const r = await agentRequest('/api/mcp/add', body);
      if (r.chooseField) {
        pickFor = item;
        pick.replaceChildren(el('legend', null, `“${r.chooseField.item}” has more than one secret field. Which one holds the token?`));
        r.chooseField.fields.forEach((f) => {
          const l = el('label', 'mcp-way');
          const radio = document.createElement('input');
          radio.type = 'radio';
          radio.name = 'tokenField';
          radio.value = f.id;
          l.append(radio, el('b', null, ` ${f.label}`));
          pick.append(l);
        });
        pick.hidden = false;
        go.disabled = false;
        go.textContent = 'Set up';
        pick.querySelector('input').focus();
        return;
      }
      box.replaceChildren();
      if (r.signInUrl) mcpSignInStarted(r.signInUrl, c ? c.name : body.name);
      else { await renderMcpServers(r.server.id); await loadSpaces(); }
    } catch (err) {
      error.textContent = err.message;
      go.disabled = false;
      go.textContent = 'Set up';
    }
  });
  box.replaceChildren(form);
  (nameIn || form.querySelector('input[name="via"]')).focus();
}

// A sign-in was started: open it in a new tab, say what to do if an app takes the link over, and watch for the
// server to show up (or change) for up to 10 minutes.
function mcpSignInStarted(url, name) {
  window.open(url, '_blank', 'noopener');
  const note = $('mcp-signin');
  const copy = el('button', 'ghost', 'Copy the sign-in link');
  copy.type = 'button';
  copy.addEventListener('click', async () => {
    try { await navigator.clipboard.writeText(url); copy.textContent = 'Copied'; } catch { copy.textContent = "Couldn't copy"; }
  });
  note.replaceChildren(el('p', null, `Finish signing in with ${name} in the new tab; this list updates when it's done. If ${name}'s desktop app opened instead of your browser, or no tab opened, copy the link into your browser.`), copy);
  note.hidden = false;
  clearInterval(mcpWaitTimer);
  const until = Date.now() + 10 * 60 * 1000;
  mcpWaitTimer = setInterval(async () => {
    if (!execSettings.open || Date.now() > until) { clearInterval(mcpWaitTimer); note.hidden = true; return; }
    try {
      const data = await (await fetch('/api/mcp')).json();
      if (JSON.stringify(data.servers.map((m) => [m.id, m.status])) !== mcpLastSeen) {
        clearInterval(mcpWaitTimer);
        note.hidden = true;
        await renderMcpServers();
        await loadSpaces();
      }
    } catch { /* try again on the next tick */ }
  }, 2000);
}

// ---- Decisions tab (Room settings): read-only, the whole room across all its chats, one row per decided proposal.
// It is no part of the form: it has no fields, so Save, the tab counts and the summary line never see it.

const ACTION_LABELS = {
  dispatch: 'Dispatch to a maker', github_issue: 'GitHub issue', github_comment: 'GitHub comment', notion_draft: 'Notion draft', notion_row: 'Notion row',
  notion_page: 'Notion page', notion_page_update: 'Notion page update', email_draft: 'Email draft', send_draft: 'Send a draft', write_draft: 'Write a draft', archive_thread: 'Archive a thread', create_agent: 'New agent', save_file: 'Saved file',
};
const DECISION_WORDS = { approved: 'approved', revised: 'asked for a revision', dismissed: 'dismissed' };
const DECISIONS_ABOUT = 'Every proposal you approve, send back for a revision or dismiss in this room is listed here, across all its chats: who decided, what it was, when, and what came of it.';
const decisionsList = $('decisions-list');
const decisionsEmpty = $('decisions-empty');
let decisionsLoad = 0;   // only the latest request may fill the list
const decisionChatTones = new Map();   // chat id → one of the 8 tones, in the order the chats appear in the list

function decisionsMessage(text) {
  decisionsList.replaceChildren();
  decisionsEmpty.textContent = text;
  decisionsEmpty.hidden = !text;
}

function decisionRow(d) {
  const row = el('li', 'decision');
  const head = el('div', 'decision-head');
  head.append(el('b', null, d.actor || ownerName), el('span', null, `${DECISION_WORDS[d.decision] || d.decision || ''}${d.via === 'slack' ? ' in Slack' : ''}`),el('span', 'decision-kind', Object.hasOwn(ACTION_LABELS, d.action) ? ACTION_LABELS[d.action] : 'Proposal'), el('span', 'decision-when', whenText(d.at)));
  row.append(head, el('p', 'decision-summary', d.summary || ''));
  // Background, as tags: who proposed it, in that agent's own colour, and the chat it came up in. Each chat gets a
  // dot in one colour for this list, so rows from the same discussion are easy to spot. A row without them (an
  // older server, a proposal that is no longer stored) just has fewer tags.
  const tags = el('div', 'decision-tags');
  if (d.proposer && d.proposer.key) {
    const who = d.proposer.key;
    const kind = who === 'coen' ? 'coen' : 'custom';
    tags.append(el('span', `decision-tag by ${kind}${toneOf(who)}`, `Proposed by ${d.proposer.name || nameOf(who)}${who === 'coen' ? '' : ', via Coen'}`));
  }
  if (d.chat && d.chat.id) {
    if (!decisionChatTones.has(d.chat.id)) decisionChatTones.set(d.chat.id, (decisionChatTones.size % 8) + 1);
    // A button: it opens that chat. A chat the owner named shows its name, with how it started in the hover text.
    const chat = el('button', `decision-tag chat tone-${decisionChatTones.get(d.chat.id)}`);
    chat.type = 'button';
    const started = d.chat.named ? d.chat.started && `${d.chat.started}${d.chat.startedCut ? '…' : ''}` : d.chat.title;
    chat.title = `Open this chat. ${started ? `It started with: ${started}` : 'It has no first message on record.'}`;
    chat.append(el('span', null, d.chat.title ? `Chat · ${d.chat.title}${d.chat.cut ? '…' : ''}` : 'Chat · untitled'));
    chat.addEventListener('click', async () => {
      if (spaceDirty() && !(await askConfirm('Discard changes to this room?', 'Discard'))) return;
      openChat(d.chat.id);
    });
    tags.append(chat);
  }
  if (tags.children.length) row.append(tags);
  // An email draft has its subject and the recipients' domains. An approved one whose text the room still keeps can
  // be opened, copied and removed from here too; any other has no addresses or text left.
  if (d.action === 'send_draft' || d.action === 'write_draft') row.append(el('p', 'rec-note', `Subject: ${d.subject || ''} · to ${(d.domains || []).join(', ')} (domains only)`));
  if (d.action === 'archive_thread') row.append(el('p', 'rec-note', `Thread: ${d.subject || '(no subject)'}`));
  if (d.action === 'email_draft') {
    row.append(el('p', 'rec-note', `Subject: ${d.subject || ''} · to ${(d.domains || []).join(', ')} (domains only)`));
    if (d.draft && Array.isArray(d.draft.to) && typeof d.draft.body === 'string') {
      const kept = el('div', 'decision-email');
      const after = el('div', 'rec-actions email-kept');
      after.append(el('span', 'rec-note', keptNote(d.keepUntil)), forgetButton(d.recId, () => kept.replaceChildren(el('p', 'rec-note', 'The addresses and the text have been removed from the room.'))));
      kept.append(emailButtons({ to: d.draft.to, cc: d.draft.cc || [], subject: d.draft.subject || '', body: d.draft.body }), after);
      row.append(kept);
    }
  }
  const words = d.decision === 'dismissed' ? 'Closed, nothing was done.'
    : d.decision === 'revised' ? 'Sent back for a revision.'
    : d.action === 'email_draft' ? 'Nothing was sent from the room.'
    : d.action === 'send_draft' ? ({ done: 'Sent.', failed: 'Not sent.' }[d.state] || 'Not sent yet.')
    : d.action === 'write_draft' ? ({ done: 'Saved as a draft. Nothing was sent.', failed: 'Not saved. Nothing was sent.' }[d.state] || 'Nothing was sent.')
    : d.action === 'archive_thread' ? ({ done: 'Archived. Nothing was deleted.', failed: 'Not archived.' }[d.state] || 'Not archived yet.')
    : { done: 'Done.', failed: 'Failed.', stopped: 'Stopped.', running: 'In progress.' }[d.state] || 'No result logged.';
  const outcome = el('div', 'decision-outcome');
  outcome.append(el('span', null, words));
  // Only what the card itself would link to: the same checks as showRecResult.
  const urls = Array.isArray(d.urls) ? d.urls : [];
  urls.forEach((u, i) => {
    if (!isNotionUrl(u) && !isGithubUrl(u)) { outcome.append(el('span', 'rec-note', 'A link was left out: not a Notion page or a GitHub issue or comment.')); return; }
    const label = isNotionUrl(u) ? 'Open in Notion' : /#issuecomment-/.test(u) ? 'Open the comment on GitHub' : 'Open the issue on GitHub';
    const link = el('a', null, urls.length > 1 ? `${label} (${i + 1})` : label);
    link.href = u;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    outcome.append(link);
  });
  if (d.agent) outcome.append(el('span', null, `Added ${d.agent} to the room.`));
  if (d.saved) outcome.append(el('span', null, `Saved as ${d.saved}`));
  // A draft that is gone is said so in words; it gets no chip, as there is nothing to open. A patch or a mockup is
  // named without a chip too: the viewer opens .md drafts only.
  for (const f of Array.isArray(d.drafts) ? d.drafts : []) {
    if (f.exists && f.opens !== false) addDraftChip({ el: outcome }, f.name);
    else outcome.append(el('span', 'decision-missing', f.exists ? `${f.name} · in drafts/` : `${f.name} · no longer in drafts/`));
  }
  if (d.error) outcome.append(el('span', 'err-text', d.error));
  row.append(outcome);
  // What the owner wrote with the decision. For an email draft the server holds it back (it may quote the
  // draft) and the row only says so; a decision from before reasons existed has neither.
  const kind = d.decision === 'dismissed' ? 'reason' : d.decision === 'revised' ? 'note' : '';
  const wrote = kind && typeof d[kind] === 'string' && d[kind] ? `${kind === 'reason' ? 'Reason' : 'Note'}: ${d[kind]}`
    : kind && d.noteWithheld ? `A ${kind} was given. It is on the card in the chat.` : '';
  if (wrote) row.append(el('p', 'decision-said', wrote));
  return row;
}

async function loadDecisions() {
  const load = ++decisionsLoad;
  // A room that doesn't exist yet has nothing to ask the server for.
  if (!editingSpace) { decisionsMessage(`${DECISIONS_ABOUT} There is nothing yet: this room starts its list once you have created it.`); return; }
  decisionsMessage('Loading…');
  try {
    const res = await fetch(`/api/workspaces/${encodeURIComponent(editingSpace.id)}/decisions`);
    const data = await res.json().catch(() => ({}));
    if (load !== decisionsLoad) return;
    if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
    const rows = Array.isArray(data.decisions) ? data.decisions : [];
    if (!rows.length) { decisionsMessage(`Nothing has been decided in this room yet. ${DECISIONS_ABOUT}`); return; }
    decisionsMessage(data.total > rows.length ? `Showing the latest ${rows.length} of ${data.total}.` : '');
    decisionChatTones.clear();
    decisionsList.replaceChildren(...rows.map(decisionRow));
  } catch (err) {
    if (load === decisionsLoad) decisionsMessage(`Couldn't load the decisions: ${err.message}`);
  }
}

// ---- Notion databases (Room settings → Can propose). Each row: its name and purpose, how many columns Notion listed,
// and its draft column, which is chosen here once. A database without a status or select column can't take rows until
// one is added: with the Connect sign-in the button below adds "Status" with a "Draft" option, only when clicked.

function renderRoomDbs() {
  const list = $('targets-dbs');
  list.replaceChildren();
  if (!roomDbs.length) list.appendChild(el('li', 'access-empty', 'None: no Notion rows from this room'));
  roomDbs.forEach((d, i) => list.appendChild(roomDbRow(d, i)));
  updateSpaceSummary();
}

function roomDbRow(d, i) {
  const item = el('li', 'place-row db-row');
  const text = el('div', 'place-text');
  text.append(el('span', null, d.for ? `${d.name} · ${d.for}` : d.name));
  const info = el('div', 'db-info');
  const choices = Array.isArray(d.draftChoices) ? d.draftChoices : [];
  if (d.readError) info.append(el('span', 'err-text', `Couldn't read its columns: ${d.readError}`));
  else if (d.columns) info.append(`${d.columns} column${d.columns === 1 ? '' : 's'} · `);
  if (d.draft && !choices.length) {
    info.append(`drafts: ${d.draft.column} = ${d.draft.value}`);
  } else if (choices.length) {
    // One choice per option of every status or select column: "Status = Draft".
    const pick = el('select', 'db-draft');
    pick.setAttribute('aria-label', `Draft value for ${d.name}`);
    const none = el('option', null, 'Choose the draft value…');
    none.value = '';
    pick.append(none);
    for (const c of choices) for (const o of c.options) {
      const opt = el('option', null, `${c.column} = ${o}`);
      opt.value = JSON.stringify({ column: c.column, value: o });
      opt.selected = Boolean(d.draft && d.draft.column === c.column && d.draft.value === o);
      pick.append(opt);
    }
    pick.addEventListener('change', () => { d.draft = pick.value ? JSON.parse(pick.value) : null; updateSpaceSummary(); });
    info.append('drafts: ', pick);
  }
  // No column has a draft value yet (a database without status or select columns, or one whose options are all
  // something else): the room can add one, only when clicked.
  if (!d.readError && d.columns && !d.draft && !choices.some((c) => c.suggested)) {
    if (!choices.length) info.append(el('span', 'err-text', 'No draft column. '));
    if (notionCanAddColumns) {
      const add = el('button', 'ghost db-add-column', 'Add a Status column with Draft');
      add.type = 'button';
      add.addEventListener('click', () => addDbDraftColumn(d, add));
      info.append(add);
    } else {
      info.append('Add a Status column with a Draft option to it in Notion, then open Room settings again.');
    }
  }
  text.append(info);
  if ((d.cols || []).length) text.append(dbColumnsBlock(d));
  const remove = el('button', 'access-remove', '×');
  remove.type = 'button';
  remove.setAttribute('aria-label', `Remove ${d.name}`);
  remove.addEventListener('click', () => { roomDbs.splice(i, 1); renderRoomDbs(); });
  item.append(text, remove);
  return item;
}

// What the room does with each column of a database: "Agent fills" (the agent proposes a value, shown on the card),
// "Always this value" (the room sets it on every row) or "Leave empty". The draft column is always its draft value,
// the title always the agent's, and a status column never the agent's.
const RULE_LABELS = { agent: 'Agent fills', fixed: 'Always this value', empty: 'Leave empty' };
const TYPE_LABELS = { title: 'title', rich_text: 'text', url: 'link', email: 'email', phone_number: 'phone', number: 'number', checkbox: 'checkbox',
  select: 'select', multi_select: 'multi-select', status: 'status', date: 'date' };

// The rule a column has now: a column that was the draft column before the choice changed falls back to empty.
const ruleOf = (d, c) => (d.draft && c.name === d.draft.column ? { mode: 'fixed', value: d.draft.value, draft: true }
  : c.rule && c.rule.draft ? { mode: 'empty' } : c.rule || { mode: 'empty' });

function dbRules(d) {
  if (!(d.cols || []).length) return null;
  return Object.fromEntries(d.cols.filter((c) => !(d.draft && c.name === d.draft.column)).map((c) => {
    const r = ruleOf(d, c);
    return [c.name, r.mode === 'fixed' ? { mode: 'fixed', value: r.value } : { mode: r.mode }];
  }));
}

function dbColumnsBlock(d) {
  const block = el('details', 'db-columns');
  const agent = d.cols.filter((c) => ruleOf(d, c).mode === 'agent').length;
  block.append(el('summary', null, `Columns · ${agent} filled by agents`));
  const list = el('ul', 'db-col-list');
  for (const c of d.cols) {
    const row = el('li', 'db-col');
    row.append(el('span', 'db-col-name', c.name), el('span', 'db-col-type', TYPE_LABELS[c.type] || c.type.replace(/_/g, ' ')));
    const r = ruleOf(d, c);
    if (r.draft) row.append(el('span', 'db-col-fixed', `Always ${r.value} (draft column)`));
    else if (c.type === 'title') row.append(el('span', 'db-col-fixed', 'Agent fills (the title)'));
    else if (!c.canAgent && !c.canFix) row.append(el('span', 'db-col-fixed', "Left empty (the room can't fill this type)"));
    else {
      const pick = el('select', 'db-col-rule');
      pick.setAttribute('aria-label', `What happens to ${c.name} in ${d.name}`);
      for (const mode of ['agent', 'fixed', 'empty']) {
        if ((mode === 'agent' && !c.canAgent) || (mode === 'fixed' && !c.canFix)) continue;
        const opt = el('option', null, RULE_LABELS[mode]);
        opt.value = mode;
        opt.selected = r.mode === mode;
        pick.append(opt);
      }
      pick.addEventListener('change', () => {
        c.rule = pick.value === 'fixed' ? { mode: 'fixed', value: defaultFixed(c) } : { mode: pick.value };
        renderRoomDbs();
      });
      row.append(pick);
      if (r.mode === 'fixed') row.append(fixedInput(c, r));
    }
    list.append(row);
  }
  block.append(list);
  // Open again after a change redraws the list.
  block.open = Boolean(d.colsOpen);
  block.addEventListener('toggle', () => { d.colsOpen = block.open; });
  return block;
}

const defaultFixed = (c) => (c.type === 'checkbox' ? false : (c.type === 'select' || c.type === 'status') && (c.options || []).length ? c.options[0] : c.type === 'number' ? 0 : '');

function fixedInput(c, r) {
  let input;
  if (c.type === 'select' || c.type === 'status') {
    input = el('select', 'db-col-value');
    for (const o of c.options || []) {
      const opt = el('option', null, o);
      opt.value = o;
      opt.selected = r.value === o;
      input.append(opt);
    }
    input.addEventListener('change', () => { c.rule = { mode: 'fixed', value: input.value }; });
  } else if (c.type === 'checkbox') {
    input = el('input', 'db-col-value');
    input.type = 'checkbox';
    input.checked = r.value === true;
    input.addEventListener('change', () => { c.rule = { mode: 'fixed', value: input.checked }; });
  } else {
    input = el('input', 'db-col-value');
    input.type = c.type === 'number' ? 'number' : c.type === 'date' ? 'date' : 'text';
    input.value = r.value == null ? '' : String(r.value);
    input.addEventListener('input', () => { c.rule = { mode: 'fixed', value: c.type === 'number' && input.value !== '' ? Number(input.value) : input.value }; });
  }
  input.setAttribute('aria-label', `Value of ${c.name} on every row`);
  return input;
}

async function addDbDraftColumn(d, button) {
  button.disabled = true;
  button.textContent = 'Adding…';
  try {
    const res = await fetch('/api/notion/database/draft-column', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ link: d.id }) });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
    // The new column comes with its rule; the others keep what was chosen here.
    const kept = new Map((d.cols || []).map((c) => [c.name, c.rule]));
    Object.assign(d, { columns: data.columns.length, draftChoices: data.draftChoices, cols: data.cols.map((c) => (kept.has(c.name) ? { ...c, rule: kept.get(c.name) } : c)) });
    const added = data.draftChoices.find((c) => c.suggested);
    if (added) d.draft = { column: added.column, value: added.suggested };
    renderRoomDbs();
  } catch (err) {
    showSpaceError(`“${d.name}”: ${err.message}`, 'dbs');
    button.disabled = false;
    button.textContent = 'Add a Status column with Draft';
  }
}

$('targets-db-add').addEventListener('click', async () => {
  const link = $('targets-db-url').value.trim();
  if (!link) { showSpaceError('A database needs its Notion link.', 'dbs'); return; }
  const button = $('targets-db-add');
  button.disabled = true;
  button.textContent = 'Reading…';
  try {
    const res = await fetch('/api/notion/database', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ link }) });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
    if (roomDbs.some((x) => x.id === data.id)) throw new Error('that database is in this room already');
    const suggested = data.draftChoices.find((c) => c.suggested);
    const names = data.columns.map((c) => c.name);
    roomDbs.push({ id: data.id, name: $('targets-db-name').value.trim() || data.title || 'Notion database', for: $('targets-db-for').value.trim(),
      draft: suggested ? { column: suggested.column, value: suggested.suggested } : null, columns: data.columns.length, cols: data.cols, draftChoices: data.draftChoices,
      postsReady: names.includes('Channel') && names.includes('Post Content') });
    for (const id of DB_INPUTS) $(id).value = '';
    $('targets-db-error').hidden = true;
    renderRoomDbs();
  } catch (err) {
    showSpaceError(`That database couldn't be added: ${err.message}`, 'dbs');
  } finally {
    button.disabled = false;
    button.textContent = 'Add database';
  }
});

$('targets-place-add').addEventListener('click', () => {
  const url = $('targets-place-url').value.trim();
  const name = $('targets-place-name').value.trim();
  if (!url || !name) { showSpaceError('A place needs its Notion link and a name.', 'places'); return; }
  places.push({ url, name, for: $('targets-place-for').value.trim() });
  for (const id of PLACE_INPUTS) $(id).value = '';
  renderPlaces();
});

$('space-everyone').addEventListener('change', syncEveryone);
// The focus agent has to be in the room, so picking one ticks them.
$('space-focus').addEventListener('change', () => {
  const box = $('space-members').querySelector(`input[data-member="${$('space-focus').value}"]`);
  if (box) box.checked = true;
});
// Unsaved changes: anything differing from the snapshot at open, or text left in an add box.
function spaceDirty() {
  return JSON.stringify(spaceBody()) !== spaceSnapshot || Boolean(unaddedValue());
}

$('space-close').addEventListener('click', async () => {
  if (spaceDirty() && !(await askConfirm('Discard changes to this room?', 'Discard'))) return;
  spaceEditor.close();
});
// Esc fires 'cancel' before the dialog closes: with unsaved changes it's held open until the owner answers.
spaceEditor.addEventListener('cancel', async (e) => {
  if (!spaceDirty()) return;
  e.preventDefault();
  if (await askConfirm('Discard changes to this room?', 'Discard')) spaceEditor.close();
});
spaceForm.addEventListener('input', clearSpaceErrors);
// Ticking a box changes the summary and counts; list edits update them as they render.
spaceForm.addEventListener('change', updateSpaceSummary);

// The form as the server gets it; also what the snapshot at open is made of.
function spaceBody() {
  return {
    name: $('space-name').value.trim(),
    description: $('space-description').value.trim(),
    brief: $('space-brief').value.trim(),
    members: $('space-everyone').checked ? null : [...$('space-members').querySelectorAll('input:checked')].map((b) => b.dataset.member),
    focus: $('space-focus').value || null,
    access: { files: accessLists.files, sites: accessLists.sites, webSearch: $('access-websearch').checked, notion: $('access-notion').checked, m365: $('access-m365').checked,
      mcp: { ...mcpKept, ...Object.fromEntries(mcpChecked().map((id) => [id, true])) } },
    targets: {
      repos: [...accessLists.repos, ...accessLists.publicRepos],
      publicRepos: accessLists.publicRepos,
      notionDatabases: roomDbs.map((d) => ({ id: d.id, name: d.name, for: d.for || '', draft: d.draft || null, ...(dbRules(d) && { rules: dbRules(d) }) })),
      notionPlaces: places.map((p) => ({ ...(p.id ? { id: p.id } : { url: p.url }), name: p.name, for: p.for || '' })),
      allowedRecipients: accessLists.allowedRecipients,
      sendFrom: $('targets-send-from').value.trim(),
      saveFolders: accessLists.saveFolders,
    },
  };
}

spaceForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  clearSpaceErrors();
  const unadded = unaddedValue();
  if (unadded) {
    showSpaceError(unadded.message, unadded.section);
    $(unadded.input).focus({ preventScroll: true });
    return;
  }
  // Additions that widen what the room reaches get one explicit yes; Cancel sends nothing.
  const added = spaceAdditions();
  const listed = added.length > 8 ? [...added.slice(0, 8), `${added.length - 8} more`] : added;
  if (added.length && !(await askConfirm(`This adds: ${listed.join(', ')}. Save?`, 'Save'))) return;
  const body = spaceBody();
  const save = $('space-save');
  save.disabled = true;
  try {
    await agentRequest(editingSpace ? `/api/workspaces/${encodeURIComponent(editingSpace.id)}` : '/api/workspaces', body);
    spaceEditor.close();
    location.reload();
  } catch (err) {
    showSpaceError(err.message, sectionForServerError(err.message));
  } finally {
    save.disabled = false;
  }
});

$('space-remove').addEventListener('click', async () => {
  if (!editingSpace || !(await askConfirm(`Delete the room ${editingSpace.name}? Its agents stay in your other rooms, and its chats stay saved on this Mac, but you can't open them here any more.`, 'Delete room'))) return;
  try {
    await agentRequest(`/api/workspaces/${encodeURIComponent(editingSpace.id)}/remove`, {});
    spaceEditor.close();
    location.reload();
  } catch (err) {
    spaceError.textContent = err.message;
  }
});

// ---- Frame: theme.json names the product; the HTML defaults stay if it's missing.

(async function applyTheme() {
  try {
    const res = await fetch('theme.json');
    if (!res.ok) return;
    const theme = await res.json();
    const text = (id, v) => { if (typeof v === 'string' && v.trim()) $(id).textContent = v.trim(); };
    text('brand-name', theme.name);
    text('brand-byline', theme.byline);
    if (typeof theme.name === 'string' && theme.name.trim()) document.title = theme.name.trim();
    // Only a plain SVG file next to the page, never a URL.
    if (typeof theme.mark === 'string' && /^[\w-]+\.svg$/.test(theme.mark)) {
      $('brand-mark').src = theme.mark;
      $('brand-icon').href = theme.mark;
    }
  } catch { /* keep the defaults */ }
})();

// ---- Replay the saved conversation on load.

(async function restore() {
  // Names and roles of room-built agents are needed before their cards are replayed.
  await loadAgentList();
  await loadSpaces();
  try {
    const res = await fetch('/api/room');
    const room = await res.json();
    if (typeof room.owner === 'string' && room.owner) ownerName = room.owner;
    if (room.auth === 'api-key') {
      const caps = room.caps || {};
      const money = (n) => (typeof n === 'number' ? `$${n.toFixed(2)}` : 'a set amount');
      $('auth-badge').title = `Runs are paid with an Anthropic API key (pay-as-you-go): at most ${money(caps.run)} a run and ${money(caps.day)} a day. Agents can't search Notion or Outlook mail; Notion pages you link in a message are read for them. Start the room with "npm run room" to use your Claude plan.`;
      $('auth-badge').hidden = false;
    }
    if (room.attachments) {
      attachLimits = room.attachments;
      attachInput.accept = attachLimits.extensions.map((e) => `.${e}`).join(',');
    }
    setChats(chatsWide.matches && chatsPref());
    chatId = room.roomId;
    firstStart = room.firstStart === true;
    drawSuggestions();
    for (const ev of room.events) {
      handle(ev);
      if (typeof ev.jobId === 'string') doneJobs.add(ev.jobId);
    }
    // The room's start-up check found that agents are given files the room means to keep from them (see
    // contextCheck in room-server.js). Said on the page, as nobody watches the terminal the room runs in.
    if (Array.isArray(room.contextLeak) && room.contextLeak.length) {
      appendToThread(el('div', 'notice', `Heads-up: agents in every room are being given ${room.contextLeak.filter((x) => typeof x === 'string').join(' and ')} that were written for Claude Code, not for the room. The switch that keeps them out stopped working, probably after a Claude Code update. Ask Claude Code to look at the room's start-up check.`));
    }
    // The start-up check found that agents can't run at all (claudeCheck in room-server.js).
    const claudeNotes = {
      missing: "Heads-up: the Exec Room can't find Claude Code on this computer, so agents can't run. Install Claude Code, sign in, and restart the Exec Room. If it is installed somewhere unusual, set ROOM_CLAUDE_BIN to its full path.",
      broken: "Heads-up: Claude Code is installed but doesn't start, so agents can't run. Update or reinstall it, then restart the Exec Room.",
    };
    if (room.claudeProblem === 'signedOut') appendToThread(claudeSignInNotice());
    else if (Object.hasOwn(claudeNotes, room.claudeProblem)) appendToThread(el('div', 'notice', claudeNotes[room.claudeProblem]));
    // The room was set up with a Notion token and could not read it when it started (1Password asks for approval
    // when it is locked, and the room waits a minute). Notion drafts and pages can't be saved until a restart.
    if (room.notionTokenMissing === true) {
      appendToThread(el('div', 'notice', "Heads-up: the room started without its Notion token, because 1Password didn't hand it over in time. Notion drafts and pages can't be saved until the room is restarted and the 1Password prompt is approved. Everything else works."));
    }
    // Slack was set up and isn't connected (the terminal's line about it goes unread): cards aren't sent there.
    if (typeof room.slackProblem === 'string' && room.slackProblem) {
      appendToThread(el('div', 'notice', `Heads-up: Slack isn't connected: ${room.slackProblem}. New cards aren't sent to Slack until this is fixed and the Exec Room restarted. Approve them here; everything else works.`));
    }
    // A finished job with no end event was cut off (the server stopped mid-answer).
    if (turn && !turn.ended) endTurn({ type: 'end', status: 'interrupted' });
    thread.scrollTop = thread.scrollHeight;
    if (room.runningJobId) await attach();
  } catch (err) {
    appendToThread(el('div', 'bubble err', `Couldn't load the conversation: ${err.message}`));
  }
})();
