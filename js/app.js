import { openDB, mem, commit, uid, setMeta, clearAll } from './db.js';
import { State, DAY, MINUTE, fmtIvl, DEFAULT_W, dayStart } from './fsrs.js';
import {
  settings, NOTE_TYPES, saveNote, deleteNote, deleteDeck, renderCard, renderNoteCard,
  deckCounts, Session, stats, esc, plain, compareAnswer, clozeOrds, cardOrds, scheduler,
} from './model.js';
import { exportJSON, importJSON, importText, download, createSampleDeck } from './io.js';

const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const view = $('#view');
const STATE_LABEL = ['Nouvelle', 'Apprentissage', 'Révision', 'Réapprentissage'];
const pct = (x) => (x == null ? '—' : `${Math.round(x * 100)} %`);
let cleanup = [];
let installEvt = null;

// ---------------------------------------------------------------- UI utils
function setTop({ title = 'Memoria', back = null, actions = '', tab = null, study = false } = {}) {
  $('#title').textContent = title;
  document.title = title === 'Memoria' ? 'Memoria — répétition espacée' : `${title} · Memoria`;
  const b = $('#back');
  b.hidden = !back;
  b.onclick = back ? () => (typeof back === 'function' ? back() : (location.hash = back)) : null;
  $('#top-actions').innerHTML = actions;
  document.body.classList.toggle('studying', study);
  $$('#tabbar a[data-tab]').forEach((a) => a.classList.toggle('active', a.dataset.tab === tab));
}

let toastTimer, toastAt = 0;
export function toast(msg, action) {
  const t = $('#toast');
  toastAt = Date.now();
  t.innerHTML = `<span>${esc(msg)}</span>${action ? `<button>${esc(action.label)}</button>` : ''}`;
  if (action) t.querySelector('button').onclick = () => { action.run(); t.classList.remove('show'); };
  t.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('show'), action ? 6000 : 2400);
}

function modal(html, onMount) {
  const d = $('#modal');
  d.innerHTML = `<form method="dialog" class="modal-body">${html}</form>`;
  return new Promise((resolve) => {
    d.onclose = () => resolve(d.returnValue);
    onMount?.(d);
    d.showModal();
    const first = d.querySelector('input,textarea,select');
    if (first) setTimeout(() => first.focus(), 50);
  });
}
async function confirmBox(msg, ok = 'Confirmer', danger = false) {
  const r = await modal(`<p>${msg}</p><div class="row end"><button value="no" class="btn ghost">Annuler</button><button value="yes" class="btn ${danger ? 'danger' : 'primary'}">${ok}</button></div>`);
  return r === 'yes';
}
async function promptBox(label, value = '', ok = 'OK') {
  let v = null;
  const r = await modal(`<label class="field"><span>${label}</span><input name="v" value="${esc(value)}" required autocomplete="off"></label>
    <div class="row end"><button value="no" class="btn ghost" formnovalidate>Annuler</button><button value="yes" class="btn primary">${ok}</button></div>`,
  (d) => d.querySelector('form').addEventListener('submit', () => (v = d.querySelector('[name=v]').value.trim())));
  return r === 'yes' ? v : null;
}

function relDue(c) {
  if (c.state === State.New) return 'nouvelle';
  const d = c.due - Date.now();
  if (Math.abs(d) < MINUTE) return 'maintenant';
  return d > 0 ? `dans ${fmtIvl(d)}` : `en retard de ${fmtIvl(-d)}`;
}

function on(target, ev, fn, opts) { target.addEventListener(ev, fn, opts); cleanup.push(() => target.removeEventListener(ev, fn, opts)); }

const decksSorted = () => [...mem.decks.values()].sort((a, b) => a.name.localeCompare(b.name, 'fr'));
const deckName = (id) => mem.decks.get(id)?.name ?? '—';

async function newDeck() {
  const name = await promptBox('Nom du paquet', '', 'Créer');
  if (!name) return null;
  const d = { id: uid(), name, created: Date.now() };
  await commit([{ store: 'decks', put: d }]);
  return d;
}

// ---------------------------------------------------------------- Router
const routes = {
  '': home, deck: deckView, add: editor, edit: editor, study, browse, stats: statsView, settings: settingsView, import: importView,
};

async function route() {
  cleanup.forEach((f) => f()); cleanup = [];
  // Un message affiché juste avant la navigation (« Note enregistrée ») reste ; un ancien message disparaît.
  if (Date.now() - toastAt > 800) $('#toast').classList.remove('show');
  const [path, qs] = location.hash.replace(/^#\/?/, '').split('?');
  const [name, arg] = path.split('/');
  const q = Object.fromEntries(new URLSearchParams(qs || ''));
  const fn = routes[name] || home;
  view.className = '';
  window.scrollTo(0, 0);
  try { await fn(arg ? decodeURIComponent(arg) : undefined, q, name); }
  catch (e) { console.error(e); view.innerHTML = `<div class="empty"><p>Erreur : ${esc(e.message)}</p><a class="btn" href="#/">Accueil</a></div>`; }
}

// ---------------------------------------------------------------- Accueil
function countsHTML(c, big = false) {
  return `<span class="counts ${big ? 'big' : ''}"><b class="c-new" title="Nouvelles">${c.new}<span class="sr"> nouvelles,</span></b><b class="c-learn" title="En apprentissage">${c.learn}<span class="sr"> en apprentissage,</span></b><b class="c-rev" title="À réviser">${c.review}<span class="sr"> à réviser</span></b></span>`;
}

function home() {
  setTop({ tab: 'home' });
  const decks = decksSorted();
  if (!decks.length) {
    view.innerHTML = `
      <section class="welcome">
        <img class="logo-big" src="/icons/icon.svg" alt="" width="84" height="84">
        <h2>Retenez durablement, en révisant moins.</h2>
        <p>Memoria planifie chaque carte avec <b>FSRS</b>, un algorithme qui prédit le moment où vous allez oublier — et vous la montre juste avant.</p>
        <div class="stack">
          <button class="btn primary lg" id="sample">Découvrir avec un paquet d’exemple</button>
          <button class="btn lg" id="create">Créer mon premier paquet</button>
          <a class="btn ghost" href="#/import">Importer (Anki, CSV, sauvegarde)</a>
        </div>
      </section>`;
    $('#sample').onclick = async () => { await createSampleDeck(); route(); };
    $('#create').onclick = async () => { const d = await newDeck(); if (d) location.hash = `#/add?deck=${d.id}`; };
    return;
  }
  const s = settings();
  const st = stats();
  const tot = { new: 0, learn: 0, review: 0 };
  const rows = decks.map((d) => {
    const c = deckCounts(d.id, s);
    tot.new += c.new; tot.learn += c.learn; tot.review += c.review;
    return `<a class="deck-row" href="#/deck/${d.id}"><span class="deck-name">${esc(d.name)}<small>${c.total} carte${c.total > 1 ? 's' : ''}</small></span>${countsHTML(c)}</a>`;
  }).join('');
  const due = tot.new + tot.learn + tot.review;
  const ios = /iphone|ipad|ipod/i.test(navigator.userAgent) && !navigator.standalone;
  const installHint = (installEvt || ios) && !matchMedia('(display-mode: standalone)').matches && !localStorage.getItem('memoria-install-dismissed');
  view.innerHTML = `
    ${installHint ? `<div class="banner"><span>${installEvt ? 'Installez Memoria pour l’utiliser hors ligne.' : 'Pour installer : <b>Partager</b> → <b>Sur l’écran d’accueil</b>.'}</span>${installEvt ? '<button class="btn sm primary" id="inst">Installer</button>' : ''}<button class="icon-btn" id="inst-x" aria-label="Fermer">✕</button></div>` : ''}
    <section class="today">
      <div class="today-top">
        <div>
          <p class="eyebrow">Aujourd’hui</p>
          <h2>${due ? `${due} carte${due > 1 ? 's' : ''} à étudier` : 'Tout est à jour ✓'}</h2>
        </div>
        <div class="streak ${st.streak ? 'on' : ''}" title="Série de jours consécutifs"><span>${st.streak}</span>jour${st.streak > 1 ? 's' : ''}</div>
      </div>
      <div class="today-legend">${countsHTML(tot, true)}<span class="legend-txt"><i class="c-new">nouvelles</i> · <i class="c-learn">apprentissage</i> · <i class="c-rev">révisions</i></span></div>
      <a class="btn primary lg block ${due ? '' : 'disabled'}" href="${due ? '#/study/all' : '#/'}" ${due ? '' : 'aria-disabled="true" tabindex="-1"'}>${due ? 'Tout réviser — séance entrelacée' : 'Rien à réviser pour l’instant'}</a>
      <div class="mini-stats">
        <div><b>${st.today}</b><span>révisées aujourd’hui</span></div>
        <div><b>${pct(st.retention30)}</b><span>rétention réelle (30 j)</span></div>
        <div><b>${st.remembered}</b><span>cartes en mémoire</span></div>
      </div>
    </section>
    <div class="section-head"><h3>Paquets</h3><button class="btn sm ghost" id="nd">+ Paquet</button></div>
    <section class="deck-list">${rows}</section>`;
  $('#nd').onclick = async () => { const d = await newDeck(); if (d) route(); };
  $('#inst')?.addEventListener('click', async () => { installEvt.prompt(); await installEvt.userChoice; installEvt = null; route(); });
  $('#inst-x')?.addEventListener('click', () => { localStorage.setItem('memoria-install-dismissed', '1'); route(); });
}

// ---------------------------------------------------------------- Paquet
function deckView(id) {
  const d = mem.decks.get(id);
  if (!d) return (location.hash = '#/');
  setTop({ title: d.name, back: '#/', actions: `<button class="icon-btn" id="opts" aria-label="Options du paquet"><svg viewBox="0 0 24 24"><circle cx="5" cy="12" r="1.6"/><circle cx="12" cy="12" r="1.6"/><circle cx="19" cy="12" r="1.6"/></svg></button>` });
  const c = deckCounts(id);
  const st = stats(id);
  const due = c.new + c.learn + c.review;
  view.innerHTML = `
    ${d.desc ? `<p class="muted center">${esc(d.desc)}</p>` : ''}
    <section class="deck-hero">
      <div class="hero-counts">
        <div><b class="c-new">${c.new}</b><span>Nouvelles</span></div>
        <div><b class="c-learn">${c.learn}</b><span>Apprentissage</span></div>
        <div><b class="c-rev">${c.review}</b><span>À réviser</span></div>
      </div>
      <a class="btn primary lg block ${due ? '' : 'disabled'}" href="${due ? `#/study/${id}` : `#/deck/${id}`}" ${due ? '' : 'aria-disabled="true" tabindex="-1"'}>${due ? 'Étudier' : 'Félicitations, terminé pour aujourd’hui'}</a>
    </section>
    <section class="grid2">
      <a class="tile-link" href="#/add?deck=${id}"><b>＋</b>Ajouter des cartes</a>
      <a class="tile-link" href="#/browse?deck=${id}"><b>☰</b>Parcourir (${c.total})</a>
      <a class="tile-link" href="#/import?deck=${id}"><b>⇣</b>Importer</a>
      <a class="tile-link" href="#/stats?deck=${id}"><b>▮</b>Statistiques</a>
    </section>
    <section class="card-box kv">
      <div><span>Rétention moyenne prédite</span><b>${pct(st.avgR)}</b></div>
      <div><span>Rétention réelle (30 j)</span><b>${pct(st.retention30)}</b></div>
      <div><span>Cartes matures (≥ 21 j)</span><b>${st.counts.mature}</b></div>
      <div><span>Suspendues</span><b>${st.counts.suspended}</b></div>
    </section>`;
  $('#opts').onclick = () => deckOptions(d);
}

async function deckOptions(d) {
  const s = settings();
  let data = null;
  const r = await modal(`
    <h3>Options du paquet</h3>
    <label class="field"><span>Nom</span><input name="name" value="${esc(d.name)}" required></label>
    <label class="field"><span>Description</span><input name="desc" value="${esc(d.desc || '')}"></label>
    <div class="row">
      <label class="field"><span>Nouvelles / jour</span><input name="newPerDay" type="number" min="0" max="9999" placeholder="${s.newPerDay} (global)" value="${d.newPerDay ?? ''}"></label>
      <label class="field"><span>Révisions / jour</span><input name="reviewsPerDay" type="number" min="0" max="99999" placeholder="${s.reviewsPerDay} (global)" value="${d.reviewsPerDay ?? ''}"></label>
    </div>
    <div class="row wrap">
      <button value="export" class="btn ghost" formnovalidate>Exporter le paquet</button>
      <button value="delete" class="btn ghost danger-text" formnovalidate>Supprimer…</button>
    </div>
    <div class="row end"><button value="no" class="btn ghost" formnovalidate>Fermer</button><button value="save" class="btn primary">Enregistrer</button></div>`,
  (dlg) => dlg.querySelector('form').addEventListener('submit', () => { data = Object.fromEntries(new FormData(dlg.querySelector('form'))); }));
  if (r === 'save' && data) {
    const num = (v) => (v === '' ? undefined : Math.max(0, parseInt(v, 10)));
    await commit([{ store: 'decks', put: { ...d, name: data.name.trim() || d.name, desc: data.desc.trim(), newPerDay: num(data.newPerDay), reviewsPerDay: num(data.reviewsPerDay) } }]);
    toast('Paquet enregistré'); route();
  } else if (r === 'export') {
    download(`memoria-${d.name.replace(/\W+/g, '-').toLowerCase()}.json`, JSON.stringify(exportJSON(d.id)));
  } else if (r === 'delete') {
    const n = [...mem.cards.values()].filter((c) => c.deckId === d.id).length;
    if (await confirmBox(`Supprimer « ${esc(d.name)} » et ses ${n} cartes ? Cette action est définitive (exportez avant si besoin).`, 'Supprimer', true)) {
      await deleteDeck(d.id); toast('Paquet supprimé'); location.hash = '#/';
    }
  }
}

// ---------------------------------------------------------------- Éditeur
function editor(noteId, q, mode) {
  const editing = mode === 'edit' ? mem.notes.get(noteId) : null;
  if (mode === 'edit' && !editing) return (location.hash = '#/browse');
  const decks = decksSorted();
  const ret = q.ret ? `#/${q.ret}` : null;
  if (!decks.length) {
    setTop({ title: 'Ajouter', back: '#/', tab: null });
    view.innerHTML = `<div class="empty"><p>Créez d’abord un paquet.</p><button class="btn primary" id="nd">Créer un paquet</button></div>`;
    $('#nd').onclick = async () => { const d = await newDeck(); if (d) location.hash = `#/add?deck=${d.id}`; };
    return;
  }
  const last = JSON.parse(localStorage.getItem('memoria-last-add') || '{}');
  const note = editing ? { ...editing, tags: [...(editing.tags || [])] } : {
    deckId: q.deck && mem.decks.has(q.deck) ? q.deck : (mem.decks.has(last.deckId) ? last.deckId : decks[0].id),
    type: last.type || 'basic', front: '', back: '', extra: '', tags: last.tags || [],
  };
  setTop({ title: editing ? 'Modifier la note' : 'Nouvelle carte', back: ret || (editing ? '#/browse' : `#/deck/${note.deckId}`) });
  view.className = 'editor-view';
  view.innerHTML = `
    <form id="ed" class="editor" autocomplete="off" novalidate>
      <div class="row">
        <label class="field grow"><span>Paquet</span><select name="deckId">${decks.map((d) => `<option value="${d.id}" ${d.id === note.deckId ? 'selected' : ''}>${esc(d.name)}</option>`).join('')}</select></label>
      </div>
      <div class="seg" role="radiogroup" aria-label="Type de carte">
        ${Object.entries(NOTE_TYPES).map(([k, v]) => `<label><input type="radio" name="type" value="${k}" ${note.type === k ? 'checked' : ''}><span>${v}</span></label>`).join('')}
      </div>
      <div class="toolbar" role="toolbar">
        <button type="button" data-fmt="**" title="Gras (Ctrl+B)" aria-label="Gras"><b>G</b></button>
        <button type="button" data-fmt="*" title="Italique" aria-label="Italique"><i>I</i></button>
        <button type="button" data-fmt="==" title="Surligner" aria-label="Surligner"><mark>S</mark></button>
        <button type="button" data-fmt="\`" title="Code" aria-label="Code">&lt;/&gt;</button>
        <button type="button" id="cloze-btn" title="Créer un trou (Ctrl+Maj+C)">[…] Trou</button>
      </div>
      <label class="field"><span id="front-label">Recto</span><textarea name="front" rows="3" placeholder="Question" aria-describedby="err-front">${esc(note.front)}</textarea><small class="err" id="err-front" hidden></small></label>
      <label class="field" id="back-field"><span>Verso</span><textarea name="back" rows="3" placeholder="Réponse" aria-describedby="err-back">${esc(note.back)}</textarea><small class="err" id="err-back" hidden></small></label>
      <label class="field"><span>Explication, exemple ou moyen mnémotechnique <small>(facultatif — affiché au verso)</small></span><textarea name="extra" rows="2" placeholder="Pourquoi ? Un exemple ? Une image mentale ?">${esc(note.extra || '')}</textarea></label>
      <label class="field"><span>Étiquettes</span><input name="tags" value="${esc((note.tags || []).join(' '))}" placeholder="séparées par des espaces"></label>
      <p class="tip" id="tip" hidden></p>
      <div class="row end sticky-actions">
        ${editing ? '<button type="button" class="btn ghost danger-text" id="del">Supprimer</button><span class="grow"></span>' : ''}
        <button class="btn primary" type="submit">${editing ? 'Enregistrer' : 'Ajouter'} <kbd>Ctrl ↵</kbd></button>
      </div>
      <h4 class="sub">Aperçu</h4>
      <div id="preview" class="preview"></div>
      ${editing ? `<h4 class="sub">Cartes</h4><div id="cardinfo"></div>` : ''}
    </form>`;
  const form = $('#ed');
  const F = (n) => form.elements[n];
  const read = () => ({
    ...note, deckId: F('deckId').value, type: form.querySelector('[name=type]:checked').value,
    front: F('front').value, back: F('back').value, extra: F('extra').value,
    tags: F('tags').value.split(/[\s,]+/).filter(Boolean),
  });
  let lastFocused = F('front');
  ['front', 'back', 'extra'].forEach((n) => F(n).addEventListener('focus', () => (lastFocused = F(n))));

  const refresh = () => {
    const n = read();
    const isCloze = n.type === 'cloze';
    $('#back-field').hidden = isCloze;
    $('#cloze-btn').hidden = !isCloze;
    $('#front-label').textContent = isCloze ? 'Texte (utilisez {{c1::réponse}} pour créer un trou)' : 'Recto';
    F('front').placeholder = isCloze ? 'La capitale de l’Australie est {{c1::Canberra}}.' : 'Question';
    const ords = cardOrds(n);
    $('#preview').innerHTML = ords.length
      ? ords.map((o) => { const r = renderNoteCard(n, o); return `<div class="pv-card"><div class="pv-q">${r.front || '<span class="muted">…</span>'}</div><div class="pv-a">${r.back || '<span class="muted">…</span>'}</div></div>`; }).join('')
      : `<p class="muted">${isCloze ? 'Ajoutez au moins un trou {{c1::…}}.' : ''}</p>`;
    // Conseils de formulation (principe d'information minimale)
    const tips = [];
    const ans = isCloze ? '' : plain(n.back);
    if (ans.length > 140) tips.push('Réponse longue : découpez-la en plusieurs cartes ou passez en texte à trous. Les réponses courtes sont mieux retenues.');
    if (!isCloze && /^\s*[-•]/m.test(n.back) && n.back.split('\n').filter((l) => /^\s*[-•]/.test(l)).length > 3) tips.push('Liste de plus de 3 éléments : préférez un texte à trous (un trou par élément).');
    if (isCloze && ords.length > 6) tips.push('Beaucoup de trous : vérifiez que chaque carte reste compréhensible seule.');
    if (!n.extra && plain(n.front).length > 0 && tips.length === 0 && n.type !== 'cloze' && ans.length > 0 && ans.length < 3) tips.push('Astuce : ajoutez un exemple ou une explication pour créer plus d’indices de récupération.');
    const tip = $('#tip'); tip.hidden = !tips.length; tip.textContent = tips.join(' ');
  };
  const fieldError = (name, msg) => {
    const el = F(name), err = $(`#err-${name}`);
    err.textContent = msg || ''; err.hidden = !msg;
    if (msg) { el.setAttribute('aria-invalid', 'true'); el.focus({ preventScroll: true }); err.scrollIntoView({ block: 'center' }); } else el.removeAttribute('aria-invalid');
  };
  form.addEventListener('input', (e) => { if (e.target.name === 'front' || e.target.name === 'back') fieldError(e.target.name, ''); refresh(); });
  refresh();

  const wrap = (el, pre, post = pre) => {
    const { selectionStart: a, selectionEnd: b, value } = el;
    el.value = value.slice(0, a) + pre + value.slice(a, b) + post + value.slice(b);
    el.focus();
    el.setSelectionRange(a + pre.length, b + pre.length);
    refresh();
  };
  const addCloze = (same = false) => {
    const el = F('front');
    const nums = clozeOrds(el.value);
    const n = nums.length ? (same ? Math.max(...nums) : Math.max(...nums) + 1) : 1;
    wrap(el, `{{c${n}::`, '}}');
  };
  $$('[data-fmt]', form).forEach((b) => b.addEventListener('click', () => wrap(lastFocused, b.dataset.fmt)));
  $('#cloze-btn').onclick = () => addCloze();
  form.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') { e.preventDefault(); form.requestSubmit(); }
    if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === 'c') { e.preventDefault(); if (read().type !== 'cloze') { form.querySelector('[value=cloze]').checked = true; } addCloze(e.altKey); }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'b') { e.preventDefault(); wrap(lastFocused, '**'); }
  });
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const n = read();
    fieldError('front', ''); fieldError('back', '');
    if (!n.front.trim()) return fieldError('front', n.type === 'cloze' ? 'Écrivez le texte, avec au moins un trou {{c1::…}}.' : 'Écrivez la question.');
    if (n.type === 'cloze' && !clozeOrds(n.front).length) return fieldError('front', 'Ajoutez au moins un trou : sélectionnez un mot puis « […] Trou », ou tapez {{c1::…}}.');
    if (n.type !== 'cloze' && !n.back.trim()) return fieldError('back', 'Écrivez la réponse.');
    if (n.type === 'cloze') n.back = '';
    await saveNote(n);
    if (editing) { toast('Note enregistrée'); location.hash = ret || '#/browse'; return; }
    localStorage.setItem('memoria-last-add', JSON.stringify({ deckId: n.deckId, type: n.type, tags: n.tags }));
    toast(`Ajoutée à « ${deckName(n.deckId)} »`);
    F('front').value = ''; F('back').value = ''; F('extra').value = '';
    F('front').focus(); refresh();
  });
  if (editing) {
    $('#del').onclick = async () => {
      if (await confirmBox('Supprimer cette note et ses cartes (et leur historique de planification) ?', 'Supprimer', true)) {
        await deleteNote(editing.id); toast('Note supprimée'); location.hash = ret || '#/browse';
      }
    };
    renderCardInfo(editing.id);
  }
}

function renderCardInfo(noteId) {
  const box = $('#cardinfo');
  if (!box) return;
  const fsrs = scheduler();
  const cards = [...mem.cards.values()].filter((c) => c.noteId === noteId).sort((a, b) => a.ord - b.ord);
  box.innerHTML = cards.map((c) => {
    const R = fsrs.retrievability(c);
    return `<div class="card-box info">
      <div class="info-head"><b>Carte ${c.ord + 1}</b><span class="badge s${c.state}">${STATE_LABEL[c.state]}</span>${c.suspended ? '<span class="badge sus">Suspendue</span>' : ''}</div>
      <div class="kv small">
        <div><span>Échéance</span><b>${relDue(c)}</b></div>
        <div><span>Rappel actuel (R)</span><b>${R == null ? '—' : pct(R)}</b></div>
        <div><span>Stabilité (S)</span><b>${c.state ? fmtIvl(c.stability * DAY) : '—'}</b></div>
        <div><span>Difficulté (D)</span><b>${c.state ? c.difficulty.toFixed(1) + ' / 10' : '—'}</b></div>
        <div><span>Révisions · oublis</span><b>${c.reps} · ${c.lapses}</b></div>
      </div>
      <div class="row">
        <button type="button" class="btn sm" data-sus="${c.id}">${c.suspended ? 'Réactiver' : 'Suspendre'}</button>
        <button type="button" class="btn sm ghost" data-reset="${c.id}">Oublier (remettre à zéro)</button>
      </div></div>`;
  }).join('');
  box.onclick = async (e) => {
    const sus = e.target.closest('[data-sus]'), rst = e.target.closest('[data-reset]');
    if (sus) { const c = mem.cards.get(sus.dataset.sus); await commit([{ store: 'cards', put: { ...c, suspended: !c.suspended } }]); renderCardInfo(noteId); }
    if (rst && await confirmBox('Remettre cette carte à l’état « nouvelle » ? (l’historique est conservé)')) {
      const c = mem.cards.get(rst.dataset.reset);
      await commit([{ store: 'cards', put: { ...c, state: State.New, due: Date.now(), stability: 0, difficulty: 0, step: 0, scheduledDays: 0, lastReview: null, reps: 0, lapses: 0 } }]);
      renderCardInfo(noteId);
    }
  };
}

// ---------------------------------------------------------------- Étude
function study(target) {
  const ids = target === 'all' ? [...mem.decks.keys()] : [target];
  if (!ids.length || (target !== 'all' && !mem.decks.has(target))) return (location.hash = '#/');
  const back = target === 'all' ? '#/' : `#/deck/${target}`;
  const s = settings();
  const sess = new Session(ids);
  setTop({ study: true });
  view.className = 'study-view';
  view.innerHTML = `
    <div class="study-head">
      <button class="icon-btn" id="quit" aria-label="Quitter"><svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6L6 18"/></svg></button>
      <div class="study-counts" id="sc"></div>
      <div class="study-tools">
        <button class="icon-btn" id="undo" aria-label="Annuler (Z)" title="Annuler (Z)" disabled><svg viewBox="0 0 24 24"><path d="M9 14L4 9l5-5"/><path d="M4 9h10a6 6 0 010 12h-3"/></svg></button>
        <button class="icon-btn" id="more" aria-label="Plus d'actions"><svg viewBox="0 0 24 24"><circle cx="5" cy="12" r="1.6"/><circle cx="12" cy="12" r="1.6"/><circle cx="19" cy="12" r="1.6"/></svg></button>
      </div>
    </div>
    <div class="progress"><i id="prog"></i></div>
    <div class="stage" id="stage"><article class="flashcard" id="fc" tabindex="0"></article></div>
    <div class="answer-bar" id="bar"></div>`;
  const fc = $('#fc'), bar = $('#bar'), stage = $('#stage');
  let card = null, shown = false, t0 = 0, pv = null, typedEl = null, suggested = 0, hint = 0, busy = false, waitTimer = null;
  const sum = { n: 0, ok: 0, t: Date.now(), again: 0 };
  const initial = (() => { const c = sess.counts(); return c.new + c.review + c.learn; })();

  const speak = (html) => {
    if (!('speechSynthesis' in window)) return;
    const d = document.createElement('div'); d.innerHTML = html;
    d.querySelectorAll('.extra').forEach((x) => x.remove());
    speechSynthesis.cancel();
    const u = new SpeechSynthesisUtterance(d.textContent.replace(/\[…\]/g, 'blanc'));
    u.lang = s.ttsLang || 'fr-FR'; speechSynthesis.speak(u);
  };

  const updateCounts = () => {
    const c = sess.counts();
    const cur = card ? (card.state === State.New ? 'new' : card.state === State.Review ? 'rev' : 'learn') : '';
    $('#sc').innerHTML = `<b class="c-new ${cur === 'new' ? 'cur' : ''}">${c.new}<span class="sr"> nouvelles,</span></b><b class="c-learn ${cur === 'learn' ? 'cur' : ''}">${c.learn}<span class="sr"> en apprentissage,</span></b><b class="c-rev ${cur === 'rev' ? 'cur' : ''}">${c.review}<span class="sr"> à réviser</span></b>`;
    const left = c.new + c.learn + c.review;
    $('#prog').style.width = `${Math.min(100, (sum.n / Math.max(1, sum.n + left, initial)) * 100)}%`;
    $('#undo').disabled = !sess.history.length;
  };

  const showFront = () => {
    clearTimeout(waitTimer);
    const nx = sess.next();
    card = nx.card;
    if (!card) return finish();
    const r = renderCard(card);
    shown = false; hint = 0; suggested = 0; t0 = performance.now();
    pv = sess.preview(card);
    fc.className = 'flashcard enter' + (r.typed ? ' typed' : '');
    fc.style.transform = '';
    fc.innerHTML = `
      <div class="card-meta">${target === 'all' ? `<span>${esc(deckName(card.deckId))}</span>` : '<span></span>'}${nx.early ? '<span class="early">en avance</span>' : ''}${card.state === State.Relearning ? '<span class="lapse">à réapprendre</span>' : ''}</div>
      <div class="fc-body">
      <div class="q">${r.front}</div>
      ${r.typed ? `<input class="type-in" id="typed" placeholder="Tapez votre réponse…" aria-label="Votre réponse" autocomplete="off" autocapitalize="off" spellcheck="false">` : ''}
      <div class="hint" id="hint" hidden></div>
      </div>
      ${s.tts ? '<button class="icon-btn speak" id="speak" aria-label="Lire à voix haute">🔊</button>' : ''}`;
    fc.scrollTop = 0;
    requestAnimationFrame(() => fc.classList.remove('enter'));
    typedEl = $('#typed');
    if (typedEl) setTimeout(() => typedEl.focus({ preventScroll: true }), 30);
    else fc.focus({ preventScroll: true });
    bar.innerHTML = `
      ${r.answer ? '<button class="btn ghost hint-btn" id="hint-btn" title="Indice (H)">Indice</button>' : ''}
      <button class="btn primary lg show-btn" id="show">Afficher la réponse <kbd>Espace</kbd></button>`;
    $('#show').onclick = reveal;
    $('#hint-btn')?.addEventListener('click', giveHint);
    $('#speak')?.addEventListener('click', (e) => { e.stopPropagation(); speak(shown ? renderCard(card).back : r.front); });
    if (s.tts) speak(r.front);
    updateCounts();
  };

  const giveHint = () => {
    const ans = plain(renderCard(card).answer);
    hint++;
    const words = ans.split(/(\s+)/);
    const out = words.map((w) => (/\s/.test(w) ? w : w.slice(0, hint) + w.slice(hint).replace(/[\p{L}\p{N}]/gu, '_'))).join('');
    const h = $('#hint'); h.hidden = false; h.textContent = out;
  };

  const reveal = () => {
    if (shown || !card) return;
    shown = true;
    const r = renderCard(card);
    const note = mem.notes.get(card.noteId);
    let diff = '';
    if (r.typed) {
      const typed = typedEl?.value || '';
      const cmp = compareAnswer(typed, r.answer);
      suggested = !typed.trim() ? 1 : cmp.score >= 0.999 ? (hint ? 2 : 3) : cmp.score >= 0.8 ? 2 : 1;
      diff = `<div class="diff ${cmp.score >= 0.999 ? 'good' : cmp.score >= 0.8 ? 'close' : 'wrong'}"><span>${typed.trim() ? cmp.html : '<span class="muted">(aucune réponse)</span>'}</span><small>${typed.trim() ? `${Math.round(cmp.score * 100)} % de correspondance` : ''}</small></div>`;
    } else if (hint) suggested = 2;
    const isCloze = note?.type === 'cloze';
    fc.innerHTML = `
      <div class="card-meta">${target === 'all' ? `<span>${esc(deckName(card.deckId))}</span>` : '<span></span>'}</div>
      <div class="fc-body">
      ${isCloze ? `<div class="q">${r.back}</div>` : `<div class="q dim">${r.front}</div><hr class="sep"><div class="a">${r.back}</div>`}
      ${diff}
      </div>
      ${s.tts ? '<button class="icon-btn speak" id="speak" aria-label="Lire à voix haute">🔊</button>' : ''}`;
    fc.classList.add('revealed');
    fc.scrollTop = 0;
    $('#speak')?.addEventListener('click', (e) => { e.stopPropagation(); speak(r.back); });
    if (s.tts) speak(isCloze ? r.back : r.back);
    const labels = { 1: 'À revoir', 2: 'Difficile', 3: 'Correct', 4: 'Facile' };
    bar.innerHTML = `<div class="rate">${[1, 2, 3, 4].map((g) => `
      <button class="rate-btn r${g} ${suggested === g ? 'suggested' : ''}" data-g="${g}">
        <small>${fmtIvl(pv[g].ivlMs)}</small><span>${labels[g]}</span><kbd>${g}</kbd>
      </button>`).join('')}</div>`;
    $$('.rate-btn', bar).forEach((b) => (b.onclick = () => rate(+b.dataset.g)));
    if (document.activeElement === typedEl) fc.focus({ preventScroll: true });
  };

  const rate = async (g) => {
    if (!shown || busy || !card) return;
    busy = true;
    const dur = performance.now() - t0;
    fc.classList.add(g === 1 ? 'out-left' : 'out-right');
    try {
      const res = await sess.answer(card, g, dur);
      sum.n++; if (g > 1) sum.ok++; else sum.again++;
      if (res.leech) toast(s.leechAction === 'suspend' ? 'Carte « sangsue » suspendue : reformulez-la (étiquette sangsue).' : 'Carte « sangsue » : pensez à la reformuler.', { label: 'Modifier', run: () => (location.hash = `#/edit/${card.noteId}?ret=study/${target}`) });
      if (navigator.vibrate && g === 1) navigator.vibrate(12);
    } finally {
      busy = false;
      setTimeout(showFront, 140);
    }
  };

  const undo = async () => {
    if (busy) return;
    const c = await sess.undo();
    if (!c) return;
    sum.n = Math.max(0, sum.n - 1);
    toast('Révision annulée');
    showSpecific(c);
  };

  const showSpecific = (c) => {
    const origNext = sess.next.bind(sess);
    sess.next = () => { sess.next = origNext; return { card: c }; };
    showFront();
  };

  const finish = () => {
    const ahead = (() => {
      let best = null;
      for (const c of mem.cards.values()) if (sess.deckIds.has(c.deckId) && !c.suspended && (c.state === 1 || c.state === 3) && (!best || c.due < best.due)) best = c;
      return best;
    })();
    const mins = Math.max(1, Math.round((Date.now() - sum.t) / 60000));
    const soon = ahead && ahead.due - Date.now() < 6 * 3600_000;
    fc.className = 'flashcard done';
    fc.innerHTML = `
      <div class="done-icon">✓</div>
      <h2>${sum.n ? 'Séance terminée' : 'Rien à réviser'}</h2>
      ${sum.n ? `<div class="kv"><div><span>Cartes révisées</span><b>${sum.n}</b></div><div><span>Réussite</span><b>${pct(sum.ok / sum.n)}</b></div><div><span>Durée</span><b>${mins} min</b></div></div>` : ''}
      ${soon ? `<p class="muted">Encore des cartes en apprentissage : prochaine dans <b id="cd">${fmtIvl(ahead.due - Date.now())}</b>. Restez sur cet écran, elle s’affichera automatiquement.</p>` : '<p class="muted">Revenez demain : vos cartes seront prêtes juste avant que vous ne les oubliiez.</p>'}`;
    bar.innerHTML = `<a class="btn primary lg block" href="${back}">Terminer</a>`;
    card = null; updateCounts();
    if (soon) {
      const tick = () => {
        const left = ahead.due - Date.now();
        if (left <= 0) return showFront();
        const cd = $('#cd'); if (cd) cd.textContent = fmtIvl(left);
        waitTimer = setTimeout(tick, Math.min(15000, left + 50));
      };
      tick();
    }
  };

  const more = async () => {
    if (!card) return;
    const c = card;
    const r = await modal(`<h3>Carte</h3>
      <div class="stack">
        <button value="edit" class="btn">Modifier la note <kbd>E</kbd></button>
        <button value="bury" class="btn">Reporter à demain</button>
        <button value="suspend" class="btn">Suspendre la carte</button>
        <button value="info" class="btn ghost">Infos (S, D, R)</button>
      </div>
      <div class="row end"><button value="no" class="btn ghost">Fermer</button></div>`);
    if (r === 'edit') location.hash = `#/edit/${c.noteId}?ret=study/${target}`;
    if (r === 'bury' || r === 'suspend') {
      const s2 = settings();
      const upd = r === 'bury' ? { ...c, buriedUntil: dayStart(Date.now(), s2.rolloverHour) + DAY } : { ...c, suspended: true };
      await commit([{ store: 'cards', put: upd }]);
      toast(r === 'bury' ? 'Reportée à demain' : 'Carte suspendue');
      showFront();
    }
    if (r === 'info') {
      const fs = scheduler(); const R = fs.retrievability(c);
      await modal(`<h3>Mémoire de cette carte</h3><div class="kv">
        <div><span>État</span><b>${STATE_LABEL[c.state]}</b></div>
        <div><span>Probabilité de rappel (R)</span><b>${R == null ? '—' : pct(R)}</b></div>
        <div><span>Stabilité (S)</span><b>${c.state ? fmtIvl(c.stability * DAY) : '—'}</b></div>
        <div><span>Difficulté (D)</span><b>${c.state ? c.difficulty.toFixed(1) : '—'} / 10</b></div>
        <div><span>Révisions · oublis</span><b>${c.reps} · ${c.lapses}</b></div></div>
        <p class="muted small">S = nombre de jours avant que la probabilité de rappel ne tombe à 90 %.</p>
        <div class="row end"><button class="btn primary">OK</button></div>`);
    }
  };

  // Gestes : toucher pour révéler, glisser ← « À revoir » / → « Correct »
  let sx = null, sy = null, dx = 0;
  on(stage, 'pointerdown', (e) => { if (e.target.closest('input,button,a')) return; sx = e.clientX; sy = e.clientY; dx = 0; });
  on(stage, 'pointermove', (e) => {
    if (sx == null || !shown) return;
    dx = e.clientX - sx;
    if (Math.abs(dx) > 10 && Math.abs(dx) > Math.abs(e.clientY - sy)) {
      fc.style.transform = `translateX(${dx}px) rotate(${dx / 30}deg)`;
      fc.dataset.swipe = dx > 60 ? 'good' : dx < -60 ? 'again' : '';
    }
  });
  on(stage, 'pointerup', (e) => {
    if (sx == null) return;
    const moved = Math.abs(dx) > 10;
    sx = null;
    fc.dataset.swipe = '';
    if (!shown && !moved && !e.target.closest('input,button,a')) return reveal();
    if (shown && dx > 90) return rate(3);
    if (shown && dx < -90) return rate(1);
    fc.style.transform = '';
  });
  on(stage, 'pointercancel', () => { sx = null; fc.style.transform = ''; fc.dataset.swipe = ''; });

  on(document, 'keydown', (e) => {
    if ($('#modal').open || e.ctrlKey || e.metaKey || e.altKey) return;
    const inInput = e.target === typedEl;
    if (inInput && e.key === 'Enter') { e.preventDefault(); return reveal(); }
    if (inInput) return;
    const k = e.key.toLowerCase();
    if (k === ' ' || k === 'enter') { e.preventDefault(); shown ? rate(suggested || 3) : reveal(); }
    else if (shown && ['1', '2', '3', '4'].includes(k)) rate(+k);
    else if (k === 'z') undo();
    else if (k === 'h' && !shown) $('#hint-btn')?.click();
    else if (k === 'e' && card) location.hash = `#/edit/${card.noteId}?ret=study/${target}`;
    else if (k === 'escape') location.hash = back;
  });
  cleanup.push(() => { clearTimeout(waitTimer); if ('speechSynthesis' in window) speechSynthesis.cancel(); });

  $('#quit').onclick = () => (location.hash = back);
  $('#undo').onclick = undo;
  $('#more').onclick = more;
  showFront();
}

// ---------------------------------------------------------------- Parcourir
function browse(_, q) {
  setTop({ title: 'Cartes', tab: 'browse' });
  const deck = q.deck || '';
  let filter = q.f || 'all';
  let query = q.q || '';
  let limit = 100;
  // Retour depuis l'éditeur : on retrouve la même longueur de liste et la même position.
  let restore = null;
  try { restore = JSON.parse(sessionStorage.getItem('memoria-browse') || 'null'); } catch {}
  sessionStorage.removeItem('memoria-browse');
  if (restore?.hash !== location.hash) restore = null;
  if (restore) limit = restore.limit || limit;
  view.innerHTML = `
    <div class="search-bar">
      <input type="search" id="q" placeholder="Rechercher…" aria-label="Rechercher une carte" value="${esc(query)}">
      <select id="dk" aria-label="Paquet"><option value="">Tous les paquets</option>${decksSorted().map((d) => `<option value="${d.id}" ${d.id === deck ? 'selected' : ''}>${esc(d.name)}</option>`).join('')}</select>
    </div>
    <div class="chips" id="chips">
      ${[['all', 'Toutes'], ['new', 'Nouvelles'], ['due', 'À réviser'], ['learn', 'Apprentissage'], ['sus', 'Suspendues'], ['leech', 'Sangsues'], ['hard', 'Difficiles']].map(([k, l]) => `<button data-f="${k}" class="chip ${filter === k ? 'on' : ''}">${l}</button>`).join('')}
    </div>
    <div id="list" class="note-list"></div>`;
  const browseQS = (dk) => new URLSearchParams(Object.entries({ f: filter === 'all' ? '' : filter, deck: dk, q: query.trim() }).filter(([, v]) => v)).toString();
  const draw = () => {
    const dk = $('#dk').value;
    const qs = browseQS(dk);
    history.replaceState(null, '', `#/browse${qs ? `?${qs}` : ''}`);
    const norm = (x) => x.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
    const qn = norm(query.trim());
    const now = Date.now();
    const cardsBy = new Map();
    for (const c of mem.cards.values()) (cardsBy.get(c.noteId) || cardsBy.set(c.noteId, []).get(c.noteId)).push(c);
    const res = [];
    for (const n of mem.notes.values()) {
      if (dk && n.deckId !== dk) continue;
      if (qn && !norm(`${n.front} ${n.back} ${n.extra || ''} ${(n.tags || []).join(' ')}`).includes(qn)) continue;
      const cs = cardsBy.get(n.id) || [];
      const ok = {
        all: true, new: cs.some((c) => c.state === 0), due: cs.some((c) => c.state === 2 && c.due <= now),
        learn: cs.some((c) => c.state === 1 || c.state === 3), sus: cs.some((c) => c.suspended),
        leech: (n.tags || []).includes('sangsue'), hard: cs.some((c) => c.state && c.difficulty >= 8),
      }[filter];
      if (!ok) continue;
      res.push({ n, cs });
    }
    res.sort((a, b) => b.n.updated - a.n.updated);
    $('#list').innerHTML = res.length ? res.slice(0, limit).map(({ n, cs }) => {
      const c = cs[0];
      return `<a class="note-row" href="#/edit/${n.id}?ret=${encodeURIComponent(`browse${qs ? `?${qs}` : ''}`)}">
        <span class="nr-main">${esc(plain(n.front).slice(0, 140)) || '<i>(vide)</i>'}<small>${esc(n.type === 'cloze' ? `${cs.length} trou${cs.length > 1 ? 's' : ''}` : plain(n.back).slice(0, 80))}</small></span>
        <span class="nr-side"><span class="badge s${c?.state ?? 0} ${c?.suspended ? 'sus' : ''}">${c?.suspended ? 'Suspendue' : STATE_LABEL[c?.state ?? 0]}</span><small>${c ? relDue(c) : ''}</small>${!dk ? `<small class="muted">${esc(deckName(n.deckId))}</small>` : ''}</span>
      </a>`;
    }).join('') + (res.length > limit ? `<button class="btn ghost block" id="more-n">Afficher plus (${res.length - limit})</button>` : '')
      : `<div class="empty"><p>Aucune carte.</p><a class="btn primary" href="#/add${dk ? `?deck=${dk}` : ''}">Ajouter une carte</a></div>`;
    $('#more-n')?.addEventListener('click', () => { limit += 200; draw(); });
  };
  let deb;
  $('#q').addEventListener('input', (e) => { query = e.target.value; clearTimeout(deb); deb = setTimeout(draw, 120); });
  $('#dk').addEventListener('change', draw);
  $('#list').addEventListener('click', (e) => {
    if (e.target.closest('.note-row')) sessionStorage.setItem('memoria-browse', JSON.stringify({ limit, y: window.scrollY, hash: location.hash }));
  });
  $('#chips').addEventListener('click', (e) => {
    const b = e.target.closest('[data-f]'); if (!b) return;
    filter = b.dataset.f; $$('.chip').forEach((x) => x.classList.toggle('on', x === b)); draw();
  });
  draw();
  if (restore?.y) requestAnimationFrame(() => window.scrollTo(0, restore.y));
}

// ---------------------------------------------------------------- Statistiques
function heatmapSVG(st, weeks = 53) {
  const cell = 12, gap = 3;
  const todayRow = (new Date(st.todayIdx * DAY).getUTCDay() + 6) % 7;
  const start = st.todayIdx - todayRow - 7 * (weeks - 1);
  const vals = [...st.byDay.values()];
  const max = Math.max(1, ...vals);
  const lvl = (v) => (!v ? 0 : v < max * 0.25 ? 1 : v < max * 0.5 ? 2 : v < max * 0.75 ? 3 : 4);
  let rects = '', months = '';
  let lastM = -1;
  const MONTHS = ['janv', 'févr', 'mars', 'avr', 'mai', 'juin', 'juil', 'août', 'sept', 'oct', 'nov', 'déc'];
  for (let w = 0; w < weeks; w++) {
    const m = new Date((start + w * 7) * DAY).getUTCMonth();
    if (m !== lastM) { if (w > 0 && w < weeks - 1) months += `<text x="${w * (cell + gap)}" y="9">${MONTHS[m]}</text>`; lastM = m; }
    for (let r = 0; r < 7; r++) {
      const di = start + w * 7 + r;
      if (di > st.todayIdx) continue;
      const v = st.byDay.get(di) || 0;
      const date = new Date(di * DAY).toLocaleDateString('fr-FR', { day: 'numeric', month: 'short', timeZone: 'UTC' });
      rects += `<rect class="h${lvl(v)}" x="${w * (cell + gap)}" y="${14 + r * (cell + gap)}" width="${cell}" height="${cell}" rx="3"><title>${date} : ${v} révision${v > 1 ? 's' : ''}</title></rect>`;
    }
  }
  const W = weeks * (cell + gap), H = 14 + 7 * (cell + gap);
  return `<svg class="heatmap" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" role="img" aria-label="Calendrier des révisions">${months}${rects}</svg>`;
}

function barsSVG(values, labels, { h = 120, cls = 'bar', unit = '' } = {}) {
  const max = Math.max(1, ...values);
  const n = values.length, W = 320, bw = W / n;
  const bars = values.map((v, i) => {
    const bh = (v / max) * (h - 18);
    return `<g><rect class="${cls}" x="${i * bw + 1}" y="${h - 14 - bh}" width="${Math.max(1, bw - 2)}" height="${bh}" rx="2"><title>${labels[i]} : ${v}${unit}</title></rect></g>`;
  }).join('');
  const ticks = labels.map((l, i) => (l && (n < 12 || i % Math.ceil(n / 8) === 0) ? `<text x="${i === 0 ? 0 : i * bw + bw / 2}" y="${h - 2}" text-anchor="${i === 0 ? 'start' : 'middle'}">${l}</text>` : '')).join('');
  return `<svg class="bars" viewBox="0 0 ${W} ${h}" role="img">${bars}${ticks}<text x="0" y="9" class="max">${max}</text></svg>`;
}

function statsView(_, q) {
  const deck = q.deck && mem.decks.has(q.deck) ? q.deck : '';
  setTop({ title: 'Statistiques', tab: 'stats', back: deck ? `#/deck/${deck}` : null });
  const st = stats(deck || null);
  const tot = st.counts.new + st.counts.learning + st.counts.young + st.counts.mature + st.counts.suspended;
  const seg = (k, cls, label) => (st.counts[k] ? `<i class="${cls}" style="flex:${st.counts[k]}" title="${label} : ${st.counts[k]}"></i>` : '');
  let insight = '';
  if (st.total30 >= 50 && st.retention30 != null) {
    const d = st.retention30 - st.target;
    insight = Math.abs(d) < 0.03
      ? `Votre rétention réelle (${pct(st.retention30)}) est alignée avec l’objectif (${pct(st.target)}) : l’algorithme est bien calibré pour vous.`
      : d < 0
        ? `Rétention réelle (${pct(st.retention30)}) sous l’objectif (${pct(st.target)}). Vérifiez vos cartes difficiles (filtre « Difficiles ») et reformulez-les ; si cela persiste, importez des paramètres FSRS optimisés dans Réglages.`
        : `Rétention réelle (${pct(st.retention30)}) au-dessus de l’objectif : vous pourriez réduire légèrement la rétention cible pour réviser moins.`;
  } else insight = `Après ~50 révisions, Memoria comparera votre rétention réelle à l’objectif de ${pct(st.target)}.`;
  view.innerHTML = `
    <div class="search-bar"><select id="dk" aria-label="Paquet"><option value="">Tous les paquets</option>${decksSorted().map((d) => `<option value="${d.id}" ${d.id === deck ? 'selected' : ''}>${esc(d.name)}</option>`).join('')}</select></div>
    <section class="tiles">
      <div class="tile"><b>${st.streak}</b><span>jours de série</span><small>record ${st.longest}</small></div>
      <div class="tile"><b>${st.today}</b><span>révisions aujourd’hui</span><small>${Math.round(st.todayMs / 60000)} min · ${st.today ? pct((st.today - st.todayAgain) / st.today) : '—'} réussies</small></div>
      <div class="tile"><b>${pct(st.retention30)}</b><span>rétention réelle 30 j</span><small>objectif ${pct(st.target)}</small></div>
      <div class="tile"><b>${st.remembered}</b><span>cartes en mémoire</span><small>rappel moyen ${pct(st.avgR)}</small></div>
    </section>
    <p class="insight">${insight}</p>
    <section class="card-box"><h4>Activité</h4><div class="scroll-x" id="hm">${heatmapSVG(st)}</div>
      <div class="hm-legend"><span>moins</span><i class="h0"></i><i class="h1"></i><i class="h2"></i><i class="h3"></i><i class="h4"></i><span>plus</span></div></section>
    <section class="card-box"><h4>Prévisions (30 jours)</h4>${barsSVG(st.forecast, st.forecast.map((_, i) => (i === 0 ? 'auj.' : i % 5 === 0 ? `+${i}` : '')))}
      <p class="muted small">Cartes déjà vues qui arriveront à échéance chaque jour (hors nouvelles).</p></section>
    <section class="card-box"><h4>Cartes (${tot})</h4>
      <div class="stackbar">${seg('new', 'c-new-bg', 'Nouvelles')}${seg('learning', 'c-learn-bg', 'Apprentissage')}${seg('young', 'c-young-bg', 'Jeunes')}${seg('mature', 'c-rev-bg', 'Matures')}${seg('suspended', 'c-sus-bg', 'Suspendues')}</div>
      <div class="legend"><span><i class="c-new-bg"></i>Nouvelles ${st.counts.new}</span><span><i class="c-learn-bg"></i>Apprentissage ${st.counts.learning}</span><span><i class="c-young-bg"></i>Jeunes ${st.counts.young}</span><span><i class="c-rev-bg"></i>Matures ${st.counts.mature}</span><span><i class="c-sus-bg"></i>Suspendues ${st.counts.suspended}</span></div>
      <div class="kv small"><div><span>Rétention jeunes (&lt; 21 j)</span><b>${pct(st.youngRet)}</b></div><div><span>Rétention matures</span><b>${pct(st.matureRet)}</b></div></div>
    </section>
    <section class="card-box"><h4>Stabilité de la mémoire</h4>${barsSVG(st.stabBuckets, ['< 1 j', '1–7 j', '7–30 j', '1–3 mois', '3–12 mois', '> 1 an'], { cls: 'bar alt' })}
      <p class="muted small">Durée avant que la probabilité de rappel ne descende à 90 %. Plus c’est à droite, plus c’est ancré.</p></section>`;
  $('#dk').onchange = (e) => (location.hash = e.target.value ? `#/stats?deck=${e.target.value}` : '#/stats');
  const hm = $('#hm'); hm.scrollLeft = hm.scrollWidth;
}

// ---------------------------------------------------------------- Réglages
function settingsView() {
  setTop({ title: 'Réglages', tab: 'settings' });
  const s = settings();
  const workload = (r) => (Math.pow(0.9, -2) - 1) / (Math.pow(r, -2) - 1);
  const ios = /iphone|ipad|ipod/i.test(navigator.userAgent);
  view.innerHTML = `
    <form id="sf" class="settings">
      <section class="card-box">
        <h4>Rétention cible</h4>
        <div class="slider-row"><input type="range" name="retention" min="0.80" max="0.97" step="0.01" value="${s.retention}"><output id="ret-out"></output></div>
        <p class="muted small" id="ret-help"></p>
      </section>
      <section class="card-box">
        <h4>Limites quotidiennes</h4>
        <div class="row">
          <label class="field"><span>Nouvelles cartes / jour</span><input type="number" name="newPerDay" min="0" max="9999" value="${s.newPerDay}"></label>
          <label class="field"><span>Révisions max / jour</span><input type="number" name="reviewsPerDay" min="0" max="99999" value="${s.reviewsPerDay}"></label>
        </div>
        <label class="field"><span>Entrelacement : 1 nouvelle carte toutes les N révisions</span><input type="number" name="newSpread" min="0" max="50" value="${s.newSpread}"></label>
        <label class="field"><span>Début de la journée d’étude (heure)</span><input type="number" name="rolloverHour" min="0" max="23" value="${s.rolloverHour}"></label>
      </section>
      <section class="card-box">
        <h4>Apprentissage</h4>
        <label class="field"><span>Étapes d’apprentissage (minutes)</span><input name="learningSteps" value="${s.learningSteps.join(' ')}" pattern="[0-9. ]+"></label>
        <label class="field"><span>Étapes de réapprentissage (minutes)</span><input name="relearningSteps" value="${s.relearningSteps.join(' ')}" pattern="[0-9. ]*"></label>
        <label class="field"><span>Intervalle maximum (jours)</span><input type="number" name="maxInterval" min="1" max="36500" value="${s.maxInterval}"></label>
        <label class="switch"><input type="checkbox" name="burySiblings" ${s.burySiblings ? 'checked' : ''}><span>Séparer les cartes sœurs (pas deux cartes d’une même note le même jour)</span></label>
      </section>
      <section class="card-box">
        <h4>Cartes sangsues</h4>
        <div class="row">
          <label class="field"><span>Seuil d’oublis</span><input type="number" name="leechThreshold" min="0" max="99" value="${s.leechThreshold}"></label>
          <label class="field"><span>Action</span><select name="leechAction"><option value="suspend" ${s.leechAction === 'suspend' ? 'selected' : ''}>Suspendre + étiqueter</option><option value="tag" ${s.leechAction === 'tag' ? 'selected' : ''}>Étiqueter seulement</option></select></label>
        </div>
      </section>
      <section class="card-box">
        <h4>Apparence et son</h4>
        <label class="field"><span>Thème</span><select name="theme"><option value="auto">Automatique</option><option value="light">Clair</option><option value="dark">Sombre</option></select></label>
        <label class="switch"><input type="checkbox" name="tts" ${s.tts ? 'checked' : ''}><span>Lecture à voix haute des cartes</span></label>
        <label class="field"><span>Langue de la voix</span><input name="ttsLang" value="${esc(s.ttsLang)}" placeholder="fr-FR, en-US, es-ES…"></label>
      </section>
      <details class="card-box">
        <summary><h4>Paramètres FSRS (avancé)</h4></summary>
        <p class="muted small">Collez ici les 19 paramètres optimisés pour votre mémoire (par ex. générés par l’optimiseur FSRS d’Anki à partir de votre historique). Laissez vide pour les valeurs par défaut.</p>
        <textarea name="weights" rows="3" aria-label="Paramètres FSRS (19 valeurs)" placeholder="${DEFAULT_W.join(', ')}">${s.weights ? s.weights.join(', ') : ''}</textarea>
      </details>
    </form>
    <section class="card-box">
      <h4>Données</h4>
      <p class="muted small">Tout est stocké sur cet appareil, hors ligne. Exportez régulièrement une sauvegarde.</p>
      <div class="stack">
        <button class="btn" id="exp">Exporter une sauvegarde (.json)</button>
        <a class="btn" href="#/import">Importer…</a>
        <button class="btn ghost" id="exp-rev">Exporter l’historique de révisions (.csv)</button>
        <button class="btn ghost danger-text" id="wipe">Tout effacer…</button>
      </div>
    </section>
    <section class="card-box">
      <h4>Application</h4>
      <div class="stack">
        ${installEvt ? '<button class="btn primary" id="inst">Installer l’application</button>' : ios ? '<p class="muted small">Pour installer sur iPhone/iPad : bouton <b>Partager</b> puis <b>Sur l’écran d’accueil</b>.</p>' : ''}
        <p class="muted small">Raccourcis en révision : <kbd>Espace</kbd> révéler / Correct · <kbd>1</kbd>–<kbd>4</kbd> noter · <kbd>Z</kbd> annuler · <kbd>E</kbd> modifier · <kbd>H</kbd> indice · glisser ← / → sur mobile.</p>
        <p class="muted small">Memoria · algorithme FSRS-5 · v1.0</p>
      </div>
    </section>`;
  const f = $('#sf');
  f.elements.theme.value = s.theme;
  const retUI = () => {
    const r = +f.elements.retention.value;
    $('#ret-out').textContent = pct(r);
    const w = workload(r);
    $('#ret-help').innerHTML = `Probabilité visée de vous souvenir d’une carte au moment de la réviser. Charge de travail ≈ <b>×${w.toFixed(2).replace('.', ',')}</b> par rapport à 90 %. ${r > 0.95 ? 'Au-delà de 95 %, le coût augmente très vite pour un gain faible.' : r < 0.85 ? 'En dessous de 85 %, vous oublierez plus souvent.' : 'La zone 85–92 % est le meilleur compromis.'}`;
  };
  retUI();
  let deb;
  const save = async () => {
    const fd = new FormData(f);
    const steps = (v) => String(v || '').split(/[\s,]+/).map(Number).filter((x) => x > 0);
    let weights = null;
    const wt = String(fd.get('weights') || '').trim();
    if (wt) {
      const arr = wt.split(/[\s,;]+/).map(Number).filter((x) => !Number.isNaN(x));
      if (arr.length === 19) weights = arr; else if (arr.length) { toast(`19 paramètres attendus (${arr.length} reçus)`); return; }
    }
    const int = (k, d) => { const v = parseInt(fd.get(k), 10); return Number.isFinite(v) ? v : d; };
    const ns = {
      ...s, retention: +fd.get('retention'), newPerDay: int('newPerDay', 20), reviewsPerDay: int('reviewsPerDay', 200),
      newSpread: int('newSpread', 4), rolloverHour: Math.min(23, Math.max(0, int('rolloverHour', 4))),
      learningSteps: steps(fd.get('learningSteps')).length ? steps(fd.get('learningSteps')) : [1, 10],
      relearningSteps: steps(fd.get('relearningSteps')), maxInterval: int('maxInterval', 36500),
      burySiblings: !!fd.get('burySiblings'), leechThreshold: int('leechThreshold', 8), leechAction: fd.get('leechAction'),
      theme: fd.get('theme'), tts: !!fd.get('tts'), ttsLang: String(fd.get('ttsLang') || 'fr-FR'), weights,
    };
    await setMeta('settings', ns);
    Object.assign(s, ns);
    applyTheme(ns.theme);
    toast('Réglages enregistrés');
  };
  f.addEventListener('input', (e) => { if (e.target.name === 'retention') retUI(); clearTimeout(deb); deb = setTimeout(save, 500); });
  f.addEventListener('submit', (e) => e.preventDefault());
  $('#exp').onclick = () => download(`memoria-sauvegarde-${new Date().toISOString().slice(0, 10)}.json`, JSON.stringify(exportJSON()));
  $('#exp-rev').onclick = () => {
    const rows = ['card_id,review_time,review_rating,review_state,review_duration'];
    for (const r of mem.revlog) rows.push([r.cardId, r.time, r.rating, r.state, Math.round(r.durationMs || 0)].join(','));
    download('memoria-revlog.csv', rows.join('\n'), 'text/csv');
  };
  $('#wipe').onclick = async () => {
    if (await confirmBox('Effacer <b>tous</b> les paquets, cartes, historique et réglages de cet appareil ? Irréversible.', 'Tout effacer', true)) {
      await clearAll(); toast('Données effacées'); location.hash = '#/';
    }
  };
  $('#inst')?.addEventListener('click', async () => { installEvt.prompt(); await installEvt.userChoice; installEvt = null; route(); });
}

function applyTheme(t) {
  if (t === 'auto') delete document.documentElement.dataset.theme;
  else document.documentElement.dataset.theme = t;
  try { localStorage.setItem('memoria-theme', JSON.stringify(t)); } catch {}
}

// ---------------------------------------------------------------- Import
function importView(_, q) {
  const decks = decksSorted();
  setTop({ title: 'Importer', back: q.deck ? `#/deck/${q.deck}` : '#/settings' });
  view.innerHTML = `
    <section class="card-box">
      <h4>Depuis un fichier</h4>
      <p class="muted small">Sauvegarde Memoria (.json), export texte d’Anki (« Notes en texte brut », .txt), CSV ou TSV. Colonnes : recto, verso, [explication], [étiquettes].</p>
      <input type="file" id="file" aria-label="Fichier à importer" accept=".json,.txt,.csv,.tsv,text/*,application/json">
    </section>
    <section class="card-box">
      <h4 id="paste-h">Saisie rapide</h4>
      <p class="muted small">Une carte par ligne : <code>question :: réponse</code>. Les lignes contenant <code>{{c1::…}}</code> deviennent des textes à trous.</p>
      <textarea id="paste" rows="7" aria-labelledby="paste-h" placeholder="Capitale du Japon :: Tokyo&#10;L’eau bout à {{c1::100 °C}} au niveau de la mer."></textarea>
    </section>
    <section class="card-box">
      <div class="row">
        <label class="field grow"><span>Paquet de destination</span><select id="dest">${decks.map((d) => `<option value="${d.id}" ${d.id === q.deck ? 'selected' : ''}>${esc(d.name)}</option>`).join('')}<option value="__new">+ Nouveau paquet…</option></select></label>
        <label class="field"><span>Type</span><select id="typ"><option value="basic">Recto → Verso</option><option value="reverse">Recto ↔ Verso</option><option value="type">Réponse à taper</option></select></label>
      </div>
      <button class="btn primary block" id="go">Importer</button>
    </section>`;
  if (!decks.length) $('#dest').value = '__new';
  $('#go').onclick = async () => {
    const file = $('#file').files[0];
    const text = file ? await file.text() : $('#paste').value;
    if (!text.trim()) return toast('Choisissez un fichier ou collez du texte');
    try {
      if (file && (file.name.endsWith('.json') || text.trim().startsWith('{'))) {
        const r = await importJSON(JSON.parse(text));
        const s = settings(); applyTheme(s.theme);
        toast(`${r.decks} paquet(s), ${r.notes} note(s) importés`); location.hash = '#/'; return;
      }
      let deckId = $('#dest').value;
      if (deckId === '__new') {
        const d = await newDeck(); if (!d) return; deckId = d.id;
      }
      const n = await importText(text, deckId, $('#typ').value);
      toast(`${n} note(s) importée(s)`);
      location.hash = `#/deck/${deckId}`;
    } catch (e) { console.error(e); toast(`Import impossible : ${e.message}`); }
  };
}

// ---------------------------------------------------------------- Démarrage
window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); installEvt = e; if (!location.hash || location.hash === '#/') route(); });
window.addEventListener('hashchange', route);

async function boot() {
  try { await openDB(); }
  catch (e) { view.innerHTML = `<div class="empty"><p>Stockage local indisponible (navigation privée ?).<br>${esc(e.message)}</p></div>`; return; }
  applyTheme(settings().theme);
  route();
  if ('serviceWorker' in navigator && location.protocol !== 'file:') {
    try {
      const hadController = !!navigator.serviceWorker.controller;
      const reg = await navigator.serviceWorker.register('/sw.js');
      reg.addEventListener('updatefound', () => {
        const w = reg.installing;
        w?.addEventListener('statechange', () => {
          if (w.state === 'installed' && navigator.serviceWorker.controller)
            toast('Nouvelle version disponible', { label: 'Mettre à jour', run: () => { w.postMessage('skip'); } });
        });
      });
      let reloaded = false;
      navigator.serviceWorker.addEventListener('controllerchange', () => { if (hadController && !reloaded) { reloaded = true; location.reload(); } });
    } catch (e) { console.warn('SW', e); }
  }
}
boot();
