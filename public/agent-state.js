'use strict';
// Which state each agent is in: working, needs (your answer), done or problem. An agent that isn't in the answer is
// resting. The page draws it as a ring and a mark on the agent's icon (room.js, room.css) and says it in words.
// Loaded by room.html before room.js; tests/room_suite.py runs this same file in node's vm.
globalThis.AgentState = (() => {
  const WORDS = { working: 'working', needs: 'needs you', done: 'done', problem: 'problem' };
  // An agent called in twice in one turn shows the state that matters most.
  const ORDER = ['done', 'problem', 'needs', 'working'];

  // One card. `status` as its pill says it; `live`: the page is following the turn. A card left "working" by a turn
  // nobody follows is not at work, and an agent that was stopped on purpose is resting, not in trouble.
  const card = (status, live) => (status === 'working' ? (live ? 'working' : '')
    : status === 'replied' ? 'done' : status === 'failed' || status === 'interrupted' ? 'problem' : '');

  // `turn`: the latest one, or null in an empty chat: { live, seen, status, dispatch, lead, cards: [{ who, status }] }.
  // `seen`: it ended while the page was watching; an old chat that is opened again shows no ticks. `dispatch`: a
  // maker's own turn, in which Coen has no part. `lead`: the room's focus agent, once Coen has handed it the message: its reply is the
  // answer, so Coen is only at work until then (or again after it), and the tick is the focus agent's. `waiting`: who proposed what still waits for a decision.
  const of = (turn, waiting = []) => {
    const states = {};
    const put = (who, state) => { if (state && ORDER.indexOf(state) > ORDER.indexOf(states[who])) states[who] = state; };
    if (turn) {
      const shown = (state) => (state === 'done' && !turn.live && !turn.seen ? '' : state);
      for (const c of turn.cards) put(c.who, shown(card(c.status, turn.live)));
      const handed = Boolean(turn.lead) && turn.cards.some((c) => c.who === turn.lead && c.status === 'working');
      if (!turn.dispatch) {
        put('coen', turn.live ? (handed ? '' : 'working')
          : shown({ ok: turn.lead ? '' : 'done', error: 'problem', interrupted: 'problem' }[turn.status]));
      }
    }
    for (const who of waiting) put(who, 'needs');
    return states;
  };

  // The hover text and the label a screen reader reads, with the state in words.
  const label = (text, state, sep = ', ') => (WORDS[state] ? `${text}${sep}${WORDS[state]}` : text);

  // The spotlight: the one agent the bar above the chat shows large, or null when it goes back to rest.
  // `states`: what `of` returned. `turn`: { called: who was called in, oldest first; finished: who replied, oldest
  // first; ended: when it ended }. `prev`: what this returned last time, or null.
  // Somebody at work: an agent that ran into a problem, else the one called in last, else Coen. Nobody at work: who
  // needs an answer, else a problem, else the last to finish, for a moment.
  // `until`: when to ask again without anything having happened.
  const HOLD = 3000;   // an agent shown at work stays at least this long, or quick ones only flicker by
  const LINGER = 5000; // how long the last to finish stays
  const star = (states, { called = [], finished = [], ended = 0 } = {}, prev = null, now = 0) => {
    const last = (list, state) => [...list].reverse().find((who) => states[who] === state) || '';
    const all = [...Object.keys(states).filter((who) => !called.includes(who)), ...called];
    const problem = last(all, 'problem');
    const want = Object.values(states).includes('working') ? problem || last(all, 'working') : last(all, 'needs') || problem;
    const show = (who, until) => {
      const same = prev && prev.who === who;
      return { who, since: same ? prev.since : now, worked: Boolean(same && prev.worked) || states[who] === 'working', until };
    };
    if (prev && prev.worked && want !== prev.who && ['working', 'done'].includes(states[prev.who]) && now < prev.since + HOLD) return show(prev.who, prev.since + HOLD);
    if (want) return show(want, 0);
    const who = last(finished, 'done');
    if (!who || (!prev && now >= ended + LINGER)) return null;
    const until = Math.max(ended, prev && prev.who === who ? prev.since : now) + LINGER;
    return now < until ? show(who, until) : null;
  };

  // What the spotlight says next to the agent. `step`: the words its line in the chat has now; `waiting`: the
  // summaries of its proposals that wait for a decision.
  const line = (state, { step = '', waiting = [], maker = false } = {}) => {
    if (state === 'working') return step || 'Working on it…';
    if (state === 'needs') return waiting.length > 1 ? `${waiting.length} proposals wait for your decision` : `Waiting for your decision${waiting[0] ? `: ${waiting[0]}` : ''}`;
    if (state === 'problem') return 'Something went wrong.';
    return state === 'done' ? (maker ? 'Finished.' : 'Replied.') : '';
  };
  return { of, card, label, star, line };
})();
