// FSRS-5 (Free Spaced Repetition Scheduler) — implémentation autonome.
// Modèle DSR : Difficulté, Stabilité, Récupérabilité (probabilité de rappel).
// Réf : https://github.com/open-spaced-repetition/fsrs4anki/wiki/The-Algorithm

export const State = { New: 0, Learning: 1, Review: 2, Relearning: 3 };
export const Rating = { Again: 1, Hard: 2, Good: 3, Easy: 4 };

export const DEFAULT_W = [
  0.40255, 1.18385, 3.173, 15.69105, 7.1949, 0.5345, 1.4604, 0.0046, 1.54575,
  0.1192, 1.01925, 1.9395, 0.11, 0.29605, 2.2698, 0.2315, 2.9898, 0.51655, 0.6621,
];

const DECAY = -0.5;
const FACTOR = 19 / 81; // R(S, S) = 0.9
export const MINUTE = 60_000;
export const DAY = 86_400_000;
const clamp = (x, a, b) => Math.min(b, Math.max(a, x));

/** Probabilité de rappel après t jours pour une stabilité S. */
export function forgettingCurve(t, S) {
  if (!S || S <= 0) return 0;
  return Math.pow(1 + (FACTOR * t) / S, DECAY);
}

/** Intervalle (jours) pour atteindre la rétention visée. */
export function intervalFor(S, retention) {
  return (S / FACTOR) * (Math.pow(retention, 1 / DECAY) - 1);
}

/** Début de « journée d'étude » (bascule à rolloverHour, comme Anki). */
export function dayStart(ts, rolloverHour = 4) {
  const d = new Date(ts - rolloverHour * 3600_000);
  d.setHours(0, 0, 0, 0);
  return d.getTime() + rolloverHour * 3600_000;
}

export function dayIndex(ts, rolloverHour = 4) {
  const d = new Date(dayStart(ts, rolloverHour) - rolloverHour * 3600_000);
  return Math.round(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / DAY);
}

// PRNG déterministe (mulberry32) : le fuzz affiché sur les boutons = celui appliqué.
function seeded(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function hashStr(s) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return h >>> 0;
}

export class FSRS {
  constructor(opts = {}) {
    this.w = opts.w && opts.w.length === 19 ? opts.w : DEFAULT_W;
    this.retention = clamp(opts.retention ?? 0.9, 0.7, 0.99);
    this.maxInterval = opts.maxInterval ?? 36500;
    this.learningSteps = (opts.learningSteps?.length ? opts.learningSteps : [1, 10]).map(Number);
    this.relearningSteps = (opts.relearningSteps?.length ? opts.relearningSteps : [10]).map(Number);
    this.fuzz = opts.fuzz ?? true;
    this.rollover = opts.rolloverHour ?? 4;
  }

  // --- Formules ---------------------------------------------------------
  initS(g) { return Math.max(this.w[g - 1], 0.1); }
  initD(g) { return clamp(this.w[4] - Math.exp(this.w[5] * (g - 1)) + 1, 1, 10); }
  nextD(D, g) {
    const delta = -this.w[6] * (g - 3);
    const dp = D + (delta * (10 - D)) / 9; // amortissement linéaire
    return clamp(this.w[7] * this.initD(4) + (1 - this.w[7]) * dp, 1, 10); // retour à la moyenne
  }
  recallS(D, S, R, g) {
    const hard = g === 2 ? this.w[15] : 1;
    const easy = g === 4 ? this.w[16] : 1;
    return S * (1 + Math.exp(this.w[8]) * (11 - D) * Math.pow(S, -this.w[9]) *
      (Math.exp(this.w[10] * (1 - R)) - 1) * hard * easy);
  }
  forgetS(D, S, R) {
    const sf = this.w[11] * Math.pow(D, -this.w[12]) * (Math.pow(S + 1, this.w[13]) - 1) *
      Math.exp(this.w[14] * (1 - R));
    return Math.min(sf, S);
  }
  shortTermS(S, g) { return S * Math.exp(this.w[17] * (g - 3 + this.w[18])); }

  // --- Intervalles ------------------------------------------------------
  rawIvl(S) {
    return clamp(Math.round(intervalFor(S, this.retention)), 1, this.maxInterval);
  }
  fuzzed(ivl, rnd) {
    if (!this.fuzz || ivl < 2.5) return ivl;
    const ranges = [[2.5, 7, 0.15], [7, 20, 0.1], [20, Infinity, 0.05]];
    let delta = 1;
    for (const [s, e, f] of ranges) delta += f * Math.max(Math.min(ivl, e) - s, 0);
    const lo = Math.max(2, Math.round(ivl - delta));
    const hi = Math.min(this.maxInterval, Math.round(ivl + delta));
    return Math.floor(rnd() * (hi - lo + 1) + lo);
  }

  retrievability(card, now = Date.now()) {
    if (card.state === State.New || !card.lastReview) return null;
    return forgettingCurve(Math.max(0, (now - card.lastReview) / DAY), card.stability);
  }

  /**
   * Calcule les 4 issues possibles d'une révision.
   * @returns {{1:{card,log,ivlMs},2:...,3:...,4:...}}
   */
  preview(card, now = Date.now()) {
    const out = {};
    for (const g of [1, 2, 3, 4]) out[g] = this.next(card, g, now);
    // Ordre garanti : Difficile ≤ Correct < Facile pour les cartes diplômées
    return out;
  }

  next(card, g, now = Date.now()) {
    const c = { ...card };
    const elapsed = c.lastReview ? Math.max(0, (now - c.lastReview) / DAY) : 0;
    const R = c.state === State.New ? 0 : forgettingCurve(elapsed, c.stability);
    const rnd = seeded(hashStr(c.id + ':' + c.reps));
    const prevState = c.state;
    const scheduledDays = c.scheduledDays || 0;

    const grad = (S, extraMin = 0) => {
      let ivl = this.rawIvl(S);
      ivl = Math.max(ivl, extraMin);
      return ivl;
    };
    const setReview = (ivl) => {
      ivl = this.fuzzed(ivl, rnd);
      c.state = State.Review;
      c.step = 0;
      c.scheduledDays = ivl;
      c.due = dayStart(now + ivl * DAY, this.rollover);
      return ivl;
    };
    const setStep = (state, minutes, step) => {
      c.state = state;
      c.step = step;
      c.scheduledDays = 0;
      c.due = now + Math.round(minutes * MINUTE);
    };

    if (c.state === State.New) {
      c.stability = this.initS(g);
      c.difficulty = this.initD(g);
      const st = this.learningSteps;
      if (g === 1) setStep(State.Learning, st[0], 0);
      else if (g === 2) setStep(State.Learning, st.length > 1 ? (st[0] + st[1]) / 2 : st[0] * 1.5, 0);
      else if (g === 3) {
        if (st.length > 1) setStep(State.Learning, st[1], 1);
        else setReview(grad(c.stability));
      } else {
        const good = grad(this.initS(3));
        setReview(grad(c.stability, good + 1));
      }
    } else if (c.state === State.Learning || c.state === State.Relearning) {
      const sameDay = elapsed < 1;
      if (sameDay) c.stability = this.shortTermS(c.stability, g);
      else c.stability = g === 1 ? this.forgetS(c.difficulty, c.stability, R) : this.recallS(c.difficulty, c.stability, R, g);
      c.difficulty = this.nextD(c.difficulty, g);
      const st = c.state === State.Learning ? this.learningSteps : this.relearningSteps;
      const step = Math.min(c.step || 0, st.length - 1);
      if (g === 1) setStep(c.state, st[0], 0);
      else if (g === 2) setStep(c.state, step === 0 && st.length > 1 ? (st[0] + st[1]) / 2 : st[step] * (st.length === 1 ? 1.5 : 1), step);
      else if (g === 3) {
        if (step + 1 < st.length) setStep(c.state, st[step + 1], step + 1);
        else setReview(grad(c.stability));
      } else {
        const goodS = sameDay ? this.shortTermS(card.stability, 3) : this.recallS(card.difficulty, card.stability, R, 3);
        setReview(grad(c.stability, grad(goodS) + 1));
      }
    } else {
      // Review
      const sameDay = elapsed < 1;
      const D0 = c.difficulty, S0 = c.stability;
      const sFor = (gg) => sameDay ? this.shortTermS(S0, gg) : (gg === 1 ? this.forgetS(D0, S0, R) : this.recallS(D0, S0, R, gg));
      c.difficulty = this.nextD(D0, g);
      c.stability = sFor(g);
      if (g === 1) {
        c.lapses = (c.lapses || 0) + 1;
        if (this.relearningSteps.length) setStep(State.Relearning, this.relearningSteps[0], 0);
        else setReview(grad(c.stability));
      } else {
        let h = grad(sFor(2)), gd = grad(sFor(3)), e = grad(sFor(4));
        h = Math.min(h, gd);
        gd = Math.max(gd, h + 1);
        e = Math.max(e, gd + 1);
        setReview(g === 2 ? h : g === 3 ? gd : e);
      }
    }

    c.reps = (c.reps || 0) + 1;
    c.lastReview = now;
    const log = {
      cardId: c.id,
      time: now,
      rating: g,
      state: prevState,
      elapsedDays: +elapsed.toFixed(3),
      scheduledDays,
      retrievability: prevState === State.New ? null : +R.toFixed(4),
      stability: +c.stability.toFixed(3),
      difficulty: +c.difficulty.toFixed(3),
    };
    return { card: c, log, ivlMs: c.state === State.Review ? c.scheduledDays * DAY : c.due - now };
  }
}

/** Libellé court d'un intervalle. */
export function fmtIvl(ms) {
  const m = ms / MINUTE;
  if (m < 1) return '<1 min';
  if (m < 60) return `${Math.round(m)} min`;
  const h = m / 60;
  if (h < 20) return `${Math.round(h)} h`;
  const d = ms / DAY;
  if (d < 30) return `${Math.max(1, Math.round(d))} j`;
  if (d < 365) return `${(d / 30.44).toFixed(1).replace('.', ',').replace(',0', '')} mois`;
  return `${(d / 365.25).toFixed(1).replace('.', ',').replace(',0', '')} an${d >= 730 ? 's' : ''}`;
}
