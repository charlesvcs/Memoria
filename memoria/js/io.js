// Import / export : sauvegarde JSON, CSV/TSV (dont export texte d'Anki), saisie rapide.
import { mem, commit, uid, getMeta } from './db.js';
import { saveNote, clozeOrds } from './model.js';

export function exportJSON(deckId = null) {
  const decks = [...mem.decks.values()].filter((d) => !deckId || d.id === deckId);
  const ids = new Set(decks.map((d) => d.id));
  const notes = [...mem.notes.values()].filter((n) => ids.has(n.deckId));
  const cards = [...mem.cards.values()].filter((c) => ids.has(c.deckId));
  const cardIds = new Set(cards.map((c) => c.id));
  const revlog = mem.revlog.filter((r) => cardIds.has(r.cardId)).map(({ id, ...r }) => r);
  return {
    app: 'memoria', version: 1, exported: new Date().toISOString(),
    settings: deckId ? undefined : getMeta('settings', {}),
    decks, notes, cards, revlog,
  };
}

export function download(name, text, type = 'application/json') {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], { type }));
  a.download = name;
  document.body.appendChild(a);
  a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
}

export async function importJSON(data) {
  if (data?.app !== 'memoria') throw new Error('Fichier non reconnu (sauvegarde Memoria attendue).');
  const ops = [];
  for (const d of data.decks || []) ops.push({ store: 'decks', put: d });
  for (const n of data.notes || []) ops.push({ store: 'notes', put: n });
  for (const c of data.cards || []) ops.push({ store: 'cards', put: c });
  // évite les doublons d'historique
  const seen = new Set(mem.revlog.map((r) => r.cardId + ':' + r.time));
  for (const r of data.revlog || []) if (!seen.has(r.cardId + ':' + r.time)) ops.push({ store: 'revlog', put: { ...r } });
  if (data.settings) ops.push({ store: 'meta', put: { key: 'settings', value: data.settings } });
  await commit(ops);
  return { decks: data.decks?.length || 0, notes: data.notes?.length || 0 };
}

function htmlToText(s) {
  if (!/[<&]/.test(s)) return s;
  const withBreaks = s.replace(/<br\s*\/?>/gi, '\n').replace(/<\/(div|p|li)>/gi, '\n')
    .replace(/<(b|strong)>/gi, '**').replace(/<\/(b|strong)>/gi, '**')
    .replace(/<(i|em)>/gi, '*').replace(/<\/(i|em)>/gi, '*')
    .replace(/<img[^>]*src="(https?:[^"]+)"[^>]*>/gi, '![]($1)');
  const doc = new DOMParser().parseFromString(withBreaks, 'text/html');
  return (doc.body.textContent || '').replace(/\n{3,}/g, '\n\n').trim();
}

function parseDelimited(text, sep) {
  const rows = [];
  let row = [], field = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (q) {
      if (ch === '"' && text[i + 1] === '"') { field += '"'; i++; }
      else if (ch === '"') q = false;
      else field += ch;
    } else if (ch === '"' && field === '') q = true;
    else if (ch === sep) { row.push(field); field = ''; }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      row.push(field); rows.push(row); row = []; field = '';
    } else field += ch;
  }
  if (field || row.length) { row.push(field); rows.push(row); }
  return rows;
}

/**
 * Importe du texte : TSV/CSV (recto, verso, [extra], [tags]) ou lignes « question :: réponse ».
 */
export async function importText(text, deckId, defaultType = 'basic') {
  text = text.replace(/^﻿/, '');
  let sepHeader = null;
  const lines = text.split(/\r?\n/);
  const body = [];
  for (const l of lines) {
    const m = l.match(/^#separator:(\w+)/i);
    if (m) sepHeader = { tab: '\t', comma: ',', semicolon: ';', pipe: '|' }[m[1].toLowerCase()] || null;
    else if (!l.startsWith('#')) body.push(l);
  }
  const src = body.join('\n');
  let rows;
  const SEP = /\s*::(?![^{]*\}\})\s*/; // « :: » hors d'un {{c1::…}}
  const firstLine = src.split('\n').find((l) => l.trim()) || '';
  if (!sepHeader && !firstLine.includes('\t') && (SEP.test(firstLine) || /\{\{c\d+::/.test(firstLine))) {
    rows = src.split('\n').filter((l) => l.trim()).map((l) => l.split(SEP));
  } else {
    const first = src.split('\n')[0] || '';
    const sep = sepHeader || (first.includes('\t') ? '\t' : (first.split(';').length > first.split(',').length ? ';' : ','));
    rows = parseDelimited(src, sep);
  }
  let count = 0;
  for (const r of rows) {
    const [f = '', b = '', extra = '', tags = ''] = r.map((x) => htmlToText(x.trim()));
    if (!f) continue;
    const isCloze = clozeOrds(f).length > 0;
    if (!isCloze && !b) continue;
    await saveNote({
      deckId, type: isCloze ? 'cloze' : defaultType, front: f, back: isCloze ? '' : b,
      extra: isCloze ? (b || extra) : extra, tags: tags.split(/[\s,]+/).filter(Boolean),
    });
    count++;
  }
  return count;
}

export async function createSampleDeck() {
  const deck = { id: uid(), name: 'Bien apprendre (exemple)', created: Date.now(), desc: 'Les principes scientifiques derrière Memoria.' };
  await commit([{ store: 'decks', put: deck }]);
  const notes = [
    ['basic', "Qu'est-ce que l'**effet de test** (*retrieval practice*) ?", "Se forcer à **récupérer** une information en mémoire la consolide bien plus que la relire.", 'Essayez toujours de répondre à voix haute ou mentalement avant de retourner la carte.'],
    ['cloze', "L'**espacement** des révisions exploite la {{c1::courbe de l'oubli}} décrite par {{c2::Ebbinghaus::psychologue allemand, 1885}}.", '', 'Réviser juste avant d’oublier maximise le gain de stabilité.'],
    ['basic', "Que signifient les trois variables du modèle **DSR** de FSRS ?", "- **D**ifficulté : à quel point la carte est dure\n- **S**tabilité : jours pour que le rappel tombe à 90 %\n- **R**écupérabilité : probabilité de rappel maintenant", ''],
    ['reverse', 'Entrelacement', "Mélanger des sujets différents dans une même séance pour mieux discriminer les concepts.", 'Bouton « Tout réviser » de l’accueil.'],
    ['type', 'Combien de cartes nouvelles par jour est un bon point de départ ?', '20', 'Chaque nouvelle carte génère ≈ 10 révisions le premier mois.'],
    ['cloze', "Principe d'information minimale : une carte = {{c1::une seule idée}}. Les réponses longues sont {{c2::oubliées plus vite}}.", '', 'Préférez plusieurs petites cartes ou des textes à trous.'],
    ['basic', 'Que faire d’une carte **sangsue** ?', 'La **reformuler** : ajouter du contexte, un exemple, un moyen mnémotechnique, ou la découper.', 'Une sangsue est une carte oubliée de nombreuses fois.'],
  ];
  for (const [type, front, back, extra] of notes) await saveNote({ deckId: deck.id, type, front, back, extra, tags: ['memoria'] });
  return deck;
}
