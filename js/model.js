// Logique métier : notes → cartes, rendu, file d'étude, statistiques.
import { mem, commit, uid, getMeta } from './db.js';
import { FSRS, State, DAY, dayStart, dayIndex, forgettingCurve } from './fsrs.js';

export const DEFAULT_SETTINGS = {
  retention: 0.9,
  newPerDay: 20,
  reviewsPerDay: 200,
  learningSteps: [1, 10],
  relearningSteps: [10],
  maxInterval: 36500,
  leechThreshold: 8,
  leechAction: 'suspend', // 'suspend' | 'tag'
  burySiblings: true,
  newSpread: 4, // 1 nouvelle carte toutes les N révisions (entrelacement)
  rolloverHour: 4,
  theme: 'auto',
  tts: false,
  ttsLang: 'fr-FR',
  weights: null,
};

export function settings() {
  return { ...DEFAULT_SETTINGS, ...(getMeta('settings', {}) || {}) };
}

export function scheduler(s = settings()) {
  return new FSRS({
    w: s.weights, retention: s.retention, maxInterval: s.maxInterval,
    learningSteps: s.learningSteps, relearningSteps: s.relearningSteps, rolloverHour: s.rolloverHour,
  });
}

export const NOTE_TYPES = {
  basic: 'Recto → Verso',
  reverse: 'Recto ↔ Verso (2 cartes)',
  type: 'Réponse à taper',
  cloze: 'Texte à trous',
};

// --- Texte à trous ------------------------------------------------------
const CLOZE_RE = /\{\{c(\d+)::([\s\S]*?)(?:::([\s\S]*?))?\}\}/g;
export function clozeOrds(text) {
  const s = new Set();
  for (const m of text.matchAll(CLOZE_RE)) s.add(parseInt(m[1], 10));
  return [...s].sort((a, b) => a - b);
}

export function cardOrds(note) {
  if (note.type === 'cloze') return clozeOrds(note.front).map((n) => n - 1);
  if (note.type === 'reverse') return [0, 1];
  return [0];
}

function newCard(note, ord, now) {
  return {
    id: uid(), noteId: note.id, deckId: note.deckId, ord,
    state: State.New, due: now, stability: 0, difficulty: 0,
    reps: 0, lapses: 0, step: 0, scheduledDays: 0, lastReview: null,
    suspended: false, buriedUntil: 0, created: now + ord,
  };
}

/** Crée ou met à jour une note et synchronise ses cartes. */
export async function saveNote(note) {
  const now = Date.now();
  const isNew = !note.id;
  if (isNew) { note.id = uid(); note.created = now; }
  note.updated = now;
  note.tags = (note.tags || []).filter(Boolean);
  const ops = [{ store: 'notes', put: note }];
  const existing = [...mem.cards.values()].filter((c) => c.noteId === note.id);
  const ords = cardOrds(note);
  for (const ord of ords) {
    const c = existing.find((x) => x.ord === ord);
    if (!c) ops.push({ store: 'cards', put: newCard(note, ord, now) });
    else if (c.deckId !== note.deckId) ops.push({ store: 'cards', put: { ...c, deckId: note.deckId } });
  }
  for (const c of existing) if (!ords.includes(c.ord)) ops.push({ store: 'cards', del: c.id });
  await commit(ops);
  return note;
}

export async function deleteNote(noteId) {
  const ops = [{ store: 'notes', del: noteId }];
  for (const c of mem.cards.values()) if (c.noteId === noteId) ops.push({ store: 'cards', del: c.id });
  await commit(ops);
}

export async function deleteDeck(deckId) {
  const ops = [{ store: 'decks', del: deckId }];
  for (const n of mem.notes.values()) if (n.deckId === deckId) ops.push({ store: 'notes', del: n.id });
  for (const c of mem.cards.values()) if (c.deckId === deckId) ops.push({ store: 'cards', del: c.id });
  await commit(ops);
}

// --- Rendu (markdown léger, sûr) ----------------------------------------
export function esc(s = '') {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

export function md(src = '') {
  const codes = [];
  let s = esc(src).replace(/`([^`]+)`/g, (_, c) => { codes.push(c); return `\u0000${codes.length - 1}\u0000`; });
  s = s
    .replace(/!\[([^\]]*)\]\((https?:\/\/[^\s)]+|data:image\/[^\s)]+)\)/g, '<img alt="$1" src="$2" loading="lazy">')
    .replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, '<a href="$2" target="_blank" rel="noopener">$1</a>')
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/(^|[^*])\*([^*\n]+)\*/g, '$1<em>$2</em>')
    .replace(/==([^=]+)==/g, '<mark>$1</mark>')
    .replace(/~~([^~]+)~~/g, '<del>$1</del>');
  // listes
  const lines = s.split('\n');
  const out = [];
  let inList = false;
  for (const l of lines) {
    const m = l.match(/^\s*[-•]\s+(.*)$/);
    if (m) { if (!inList) { out.push('<ul>'); inList = true; } out.push(`<li>${m[1]}</li>`); continue; }
    if (inList) { out.push('</ul>'); inList = false; }
    out.push(l + '\n');
  }
  if (inList) out.push('</ul>');
  s = out.join('').replace(/\n+$/, '').replace(/\n/g, '<br>');
  return s.replace(/\u0000(\d+)\u0000/g, (_, i) => `<code>${codes[i]}</code>`);
}

function renderCloze(text, ord, reveal) {
  const target = ord + 1;
  // On remplace les trous par des jetons avant le markdown pour garder l'échappement sûr.
  const parts = [];
  const tokenized = text.replace(CLOZE_RE, (_, n, ans, hint) => {
    parts.push({ n: +n, ans, hint });
    return `\u0001${parts.length - 1}\u0001`;
  });
  return md(tokenized).replace(/\u0001(\d+)\u0001/g, (_, i) => {
    const p = parts[i];
    if (p.n !== target) return md(p.ans);
    if (reveal) return `<span class="cloze reveal">${md(p.ans)}</span>`;
    return `<span class="cloze">[${p.hint ? esc(p.hint) : '…'}]</span>`;
  });
}

export function clozeAnswer(text, ord) {
  const out = [];
  for (const m of text.matchAll(CLOZE_RE)) if (+m[1] === ord + 1) out.push(m[2]);
  return out.join(' / ');
}

/** Retourne {front, back, answer (texte attendu si saisie)} */
export function renderCard(card) {
  return renderNoteCard(mem.notes.get(card.noteId), card.ord);
}

export function renderNoteCard(note, ord) {
  const card = { ord };
  if (!note) return { front: '', back: '', answer: '' };
  const extra = note.extra ? `<div class="extra">${md(note.extra)}</div>` : '';
  if (note.type === 'cloze') {
    return {
      front: renderCloze(note.front, card.ord, false),
      back: renderCloze(note.front, card.ord, true) + extra,
      answer: clozeAnswer(note.front, card.ord),
      typed: !!note.typeCloze,
    };
  }
  const [q, a] = card.ord === 1 ? [note.back, note.front] : [note.front, note.back];
  return { front: md(q), back: md(a) + extra, answer: a, typed: note.type === 'type' };
}

export function plain(s = '') {
  return s.replace(CLOZE_RE, '$2').replace(/[*=`~#>\[\]()!]/g, '').replace(/\s+/g, ' ').trim();
}

// --- Comparaison de réponse tapée ---------------------------------------
export function normalize(s) {
  return plain(s).toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^\p{L}\p{N} ]/gu, '').trim();
}
function lev(a, b) {
  const dp = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    let prev = dp[0]; dp[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const t = dp[j];
      dp[j] = Math.min(dp[j] + 1, dp[j - 1] + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1));
      prev = t;
    }
  }
  return dp[b.length];
}
/** Score 0..1 de similarité + diff caractère par caractère (HTML). */
export function compareAnswer(typed, expected) {
  const a = normalize(typed), b = normalize(expected);
  if (!b) return { score: 1, html: '' };
  const score = 1 - lev(a, b) / Math.max(a.length, b.length, 1);
  // diff LCS simple pour l'affichage
  const x = typed.trim(), y = plain(expected);
  const m = x.length, n = y.length;
  if (m * n > 40000) return { score, html: `<span class="ok">${esc(y)}</span>` };
  const L = Array.from({ length: m + 1 }, () => new Uint16Array(n + 1));
  const eq = (p, q) => p.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '') === q.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
  for (let i = m - 1; i >= 0; i--) for (let j = n - 1; j >= 0; j--)
    L[i][j] = eq(x[i], y[j]) ? L[i + 1][j + 1] + 1 : Math.max(L[i + 1][j], L[i][j + 1]);
  let i = 0, j = 0, html = '';
  while (i < m && j < n) {
    if (eq(x[i], y[j])) { html += `<span class="ok">${esc(y[j])}</span>`; i++; j++; }
    else if (L[i + 1][j] >= L[i][j + 1]) { html += `<span class="bad">${esc(x[i])}</span>`; i++; }
    else { html += `<span class="miss">${esc(y[j])}</span>`; j++; }
  }
  while (i < m) html += `<span class="bad">${esc(x[i++])}</span>`;
  while (j < n) html += `<span class="miss">${esc(y[j++])}</span>`;
  return { score, html };
}

// --- Compteurs et file d'étude ------------------------------------------
export function deckLimits(deck, s = settings()) {
  return {
    newPerDay: deck?.newPerDay ?? s.newPerDay,
    reviewsPerDay: deck?.reviewsPerDay ?? s.reviewsPerDay,
  };
}

function doneToday(deckId, s) {
  const start = dayStart(Date.now(), s.rolloverHour);
  let news = 0, revs = 0;
  for (let k = mem.revlog.length - 1; k >= 0; k--) {
    const r = mem.revlog[k];
    if (r.time < start) break;
    const c = mem.cards.get(r.cardId);
    if (!c || c.deckId !== deckId) continue;
    if (r.state === State.New) news++;
    else if (r.state === State.Review) revs++;
  }
  return { news, revs };
}

const active = (c, now) => !c.suspended && !(c.buriedUntil > now);

export function deckCounts(deckId, s = settings()) {
  const now = Date.now();
  const learnAhead = now + 20 * 60_000;
  const endOfDay = dayStart(now, s.rolloverHour) + DAY;
  const deck = mem.decks.get(deckId);
  const lim = deckLimits(deck, s);
  const done = doneToday(deckId, s);
  let nw = 0, lrn = 0, rev = 0, total = 0;
  const newNotes = new Set(); // comme Session : une seule carte sœur nouvelle par note et par jour
  for (const c of mem.cards.values()) {
    if (c.deckId !== deckId) continue;
    total++;
    if (!active(c, now)) continue;
    if (c.state === State.New) { if (!s.burySiblings || !newNotes.has(c.noteId)) { newNotes.add(c.noteId); nw++; } }
    else if (c.state === State.Review) { if (c.due < endOfDay && c.due <= now) rev++; }
    else if (c.due <= learnAhead) lrn++;
  }
  return {
    new: Math.max(0, Math.min(nw, lim.newPerDay - done.news)),
    learn: lrn,
    review: Math.max(0, Math.min(rev, lim.reviewsPerDay - done.revs)),
    total,
  };
}

/** Session d'étude sur un ou plusieurs paquets, entrelacée. */
export class Session {
  constructor(deckIds, opts = {}) {
    this.s = settings();
    this.fsrs = scheduler(this.s);
    this.deckIds = new Set(deckIds);
    this.cram = !!opts.cram;
    this.history = [];
    this.reviewedNotes = new Set();
    this.build();
  }

  build() {
    const now = Date.now();
    const reviews = [], news = [];
    const perDeck = new Map();
    for (const id of this.deckIds) perDeck.set(id, { ...deckLimits(mem.decks.get(id), this.s) , done: doneToday(id, this.s) });
    const byDeckRev = new Map(), byDeckNew = new Map();
    for (const c of mem.cards.values()) {
      if (!this.deckIds.has(c.deckId) || !active(c, now)) continue;
      if (c.state === State.Review && c.due <= now) (byDeckRev.get(c.deckId) || byDeckRev.set(c.deckId, []).get(c.deckId)).push(c.id);
      else if (c.state === State.New) (byDeckNew.get(c.deckId) || byDeckNew.set(c.deckId, []).get(c.deckId)).push(c.id);
    }
    const R = (id) => { const c = mem.cards.get(id); return forgettingCurve((now - c.lastReview) / DAY, c.stability); };
    for (const [d, ids] of byDeckRev) {
      const lim = perDeck.get(d);
      // Les cartes les plus en danger d'oubli d'abord
      ids.sort((a, b) => R(a) - R(b));
      reviews.push(...ids.slice(0, Math.max(0, lim.reviewsPerDay - lim.done.revs)));
    }
    for (const [d, ids] of byDeckNew) {
      const lim = perDeck.get(d);
      ids.sort((a, b) => mem.cards.get(a).created - mem.cards.get(b).created);
      const seen = new Set();
      const picked = [];
      for (const id of ids) {
        if (picked.length >= Math.max(0, lim.newPerDay - lim.done.news)) break;
        const n = mem.cards.get(id).noteId;
        if (this.s.burySiblings && seen.has(n)) continue; // une seule carte sœur par jour
        seen.add(n); picked.push(id);
      }
      news.push(...picked);
    }
    reviews.sort((a, b) => R(a) - R(b));
    // Entrelacement des paquets pour les nouvelles cartes
    if (this.deckIds.size > 1) news.sort((a, b) => (mem.cards.get(a).created % 997) - (mem.cards.get(b).created % 997));
    this.reviews = reviews;
    this.news = news;
    this.sinceNew = 0;
  }

  learningDue(ahead = 0) {
    const t = Date.now() + ahead;
    let best = null;
    for (const c of mem.cards.values()) {
      if (!this.deckIds.has(c.deckId) || c.suspended) continue;
      if ((c.state === State.Learning || c.state === State.Relearning) && c.due <= t && (!best || c.due < best.due)) best = c;
    }
    return best;
  }

  counts() {
    const now = Date.now();
    let lrn = 0;
    for (const c of mem.cards.values())
      if (this.deckIds.has(c.deckId) && !c.suspended && (c.state === 1 || c.state === 3) && c.due <= now + 20 * 60_000) lrn++;
    const valid = (id, st) => { const c = mem.cards.get(id); return c && c.state === st && active(c, now); };
    return { new: this.news.filter((id) => valid(id, State.New)).length, learn: lrn, review: this.reviews.filter((id) => valid(id, State.Review)).length };
  }

  /** Prochaine carte ou null (+ wait ms si des cartes d'apprentissage arrivent bientôt). */
  next() {
    const now = Date.now();
    const l = this.learningDue(0);
    if (l) return { card: l };
    const ok = (id, st) => { const c = mem.cards.get(id); return c && c.state === st && active(c, now); };
    this.reviews = this.reviews.filter((id) => ok(id, State.Review));
    this.news = this.news.filter((id) => ok(id, State.New));
    const takeNew = this.news.length && (!this.reviews.length || this.sinceNew >= this.s.newSpread);
    if (takeNew) { this.sinceNew = 0; return { card: mem.cards.get(this.news[0]) }; }
    if (this.reviews.length) { this.sinceNew++; return { card: mem.cards.get(this.reviews[0]) }; }
    const ahead = this.learningDue(20 * 60_000);
    if (ahead) return { card: ahead, early: true };
    return { card: null };
  }

  preview(card) { return this.fsrs.preview(card, Date.now()); }

  async answer(card, rating, durationMs) {
    const res = this.fsrs.next(card, rating, Date.now());
    const updated = res.card;
    const log = { ...res.log, durationMs: Math.min(durationMs, 120_000) };
    const ops = [{ store: 'cards', put: updated }, { store: 'revlog', put: log }];
    const before = { card, buried: [] };
    let leech = false;
    // Sangsues
    if (card.state === State.Review && rating === 1) {
      const t = this.s.leechThreshold;
      if (t > 0 && updated.lapses >= t && (updated.lapses - t) % Math.max(1, Math.ceil(t / 2)) === 0) {
        leech = true;
        const note = mem.notes.get(card.noteId);
        if (note && !note.tags.includes('sangsue')) {
          before.note = { ...note, tags: [...note.tags] };
          ops.push({ store: 'notes', put: { ...note, tags: [...note.tags, 'sangsue'] } });
        }
        if (this.s.leechAction === 'suspend') updated.suspended = true;
      }
    }
    // Enterrer les cartes sœurs jusqu'à demain
    if (this.s.burySiblings) {
      const until = dayStart(Date.now(), this.s.rolloverHour) + DAY;
      for (const c of mem.cards.values()) {
        if (c.noteId === card.noteId && c.id !== card.id && (c.state === State.New || c.state === State.Review) && !(c.buriedUntil > Date.now())) {
          before.buried.push(c);
          ops.push({ store: 'cards', put: { ...c, buriedUntil: until } });
        }
      }
    }
    this.reviews = this.reviews.filter((id) => id !== card.id);
    this.news = this.news.filter((id) => id !== card.id);
    await commit(ops);
    before.log = log;
    this.history.push(before);
    return { leech, card: updated };
  }

  async undo() {
    const h = this.history.pop();
    if (!h) return null;
    const ops = [{ store: 'cards', put: h.card }, ...h.buried.map((c) => ({ store: 'cards', put: c }))];
    if (h.log?.id) ops.push({ store: 'revlog', del: h.log.id });
    if (h.note) ops.push({ store: 'notes', put: h.note });
    await commit(ops);
    if (h.card.state === State.New) this.news.unshift(h.card.id);
    else if (h.card.state === State.Review) this.reviews.unshift(h.card.id);
    return mem.cards.get(h.card.id);
  }
}

// --- Statistiques -------------------------------------------------------
export function stats(deckId = null) {
  const s = settings();
  const now = Date.now();
  const inDeck = (c) => c && (!deckId || c.deckId === deckId);
  const byDay = new Map();
  let today = 0, todayMs = 0, todayAgain = 0;
  const todayIdx = dayIndex(now, s.rolloverHour);
  let recall30 = 0, total30 = 0, young = [0, 0], mature = [0, 0];
  const since30 = now - 30 * DAY;
  for (const r of mem.revlog) {
    const c = mem.cards.get(r.cardId);
    if (deckId && !inDeck(c)) continue;
    const d = dayIndex(r.time, s.rolloverHour);
    byDay.set(d, (byDay.get(d) || 0) + 1);
    if (d === todayIdx) { today++; todayMs += r.durationMs || 0; if (r.rating === 1) todayAgain++; }
    if (r.time >= since30 && r.state === State.Review) {
      total30++; if (r.rating > 1) recall30++;
      const bucket = r.scheduledDays >= 21 ? mature : young;
      bucket[1]++; if (r.rating > 1) bucket[0]++;
    }
  }
  // Série
  let streak = 0;
  for (let d = byDay.has(todayIdx) ? todayIdx : todayIdx - 1; byDay.has(d); d--) streak++;
  let longest = 0, run = 0, prev = null;
  for (const d of [...byDay.keys()].sort((a, b) => a - b)) { run = prev !== null && d === prev + 1 ? run + 1 : 1; longest = Math.max(longest, run); prev = d; }

  const counts = { new: 0, learning: 0, young: 0, mature: 0, suspended: 0 };
  const forecast = new Array(31).fill(0);
  let sumR = 0, nR = 0;
  const startToday = dayStart(now, s.rolloverHour);
  const stabBuckets = [0, 0, 0, 0, 0, 0];
  const stabEdges = [1, 7, 30, 90, 365, Infinity];
  for (const c of mem.cards.values()) {
    if (!inDeck(c)) continue;
    if (c.suspended) { counts.suspended++; continue; }
    if (c.state === State.New) { counts.new++; continue; }
    if (c.state !== State.Review) counts.learning++;
    else if (c.scheduledDays >= 21) counts.mature++;
    else counts.young++;
    const r = forgettingCurve((now - c.lastReview) / DAY, c.stability);
    sumR += r; nR++;
    const di = Math.max(0, Math.floor((c.due - startToday) / DAY));
    if (di <= 30) forecast[di]++;
    stabBuckets[stabEdges.findIndex((e) => c.stability < e)]++;
  }
  return {
    byDay, today, todayMs, todayAgain, streak, longest, counts, forecast,
    retention30: total30 ? recall30 / total30 : null, total30,
    youngRet: young[1] ? young[0] / young[1] : null, matureRet: mature[1] ? mature[0] / mature[1] : null,
    avgR: nR ? sumR / nR : null, remembered: Math.round(sumR), stabBuckets,
    target: s.retention, todayIdx,
  };
}
