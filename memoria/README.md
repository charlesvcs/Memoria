# Memoria — cartes mémoire à répétition espacée (PWA)

Une app de type Anki, repensée pour la rétention : planification **FSRS-5**, entrelacement, réponse active, détection des cartes « sangsues », 100 % hors ligne et installable sur mobile et ordinateur.

Aucune dépendance, aucune étape de build : ce sont des fichiers statiques (HTML/CSS/JS modules).

## Déployer sur Vercel

**Option A, en ligne de commande :**

```bash
npm i -g vercel
cd memoria
vercel          # aperçu
vercel --prod   # production
```

**Option B, via GitHub :** poussez ce dossier dans un dépôt, puis sur vercel.com → *Add New Project* → importez le dépôt. Preset **Other**, sans commande de build, Output Directory = racine (`.`).

`vercel.json` règle déjà :
- l'absence de cache pour `sw.js` et `index.html` (les mises à jour arrivent tout de suite) ;
- le bon type MIME du manifeste ;
- des en-têtes de sécurité (CSP stricte, nosniff, etc.).

> ⚠️ La CSP autorise le petit script en ligne de `index.html` grâce à son empreinte SHA-256. Si vous modifiez ce script, recalculez l'empreinte (ou retirez `script-src` de la CSP).

À chaque nouvelle version, incrémentez `VERSION` dans `sw.js` : l'app affichera alors « Nouvelle version disponible ».

## Tester en local

```bash
cd memoria
python3 -m http.server 8080   # ou : npx serve .
```

Ouvrez http://localhost:8080. Le service worker fonctionne sur `localhost` comme en HTTPS.

## Ce qui est amélioré par rapport à Anki (par défaut)

| Principe | Dans Memoria |
|---|---|
| **Planification FSRS-5** | Modèle Difficulté / Stabilité / Récupérabilité. Selon les benchmarks de ses auteurs, il atteint la même rétention avec environ 20 à 30 % de révisions en moins que SM-2. Rétention cible réglable, avec l'estimation de la charge de travail. |
| **Les cartes les plus menacées d'abord** | Les révisions sont triées par probabilité de rappel croissante, pas par date. Un retard se rattrape donc là où c'est le plus utile. |
| **Entrelacement** | La séance « Tout réviser » mélange les paquets, et une nouvelle carte arrive toutes les N révisions au lieu d'être toutes regroupées. |
| **Rappel actif** | Type « Réponse à taper » avec comparaison caractère par caractère (accents et casse tolérés). La note suggérée est mise en évidence. |
| **Indices progressifs** | Le bouton Indice révèle les lettres petit à petit. S'il a servi, « Difficile » est suggéré. |
| **Principe d'information minimale** | L'éditeur avertit quand une réponse est trop longue ou contient une liste, et propose le texte à trous. |
| **Élaboration** | Un champ « Explication / exemple / moyen mnémotechnique » s'affiche au verso. |
| **Cartes sœurs séparées** | Deux cartes d'une même note ne sont jamais montrées le même jour. |
| **Sangsues** | Une carte oubliée N fois reçoit l'étiquette `sangsue` et est suspendue, avec une invitation à la reformuler. |
| **Fuzz** | Les intervalles sont légèrement aléatoires pour lisser la charge d'un jour à l'autre. |
| **Calibration** | Les stats comparent la rétention réelle (30 jours) à l'objectif et suggèrent quoi faire. Vous pouvez coller les paramètres FSRS optimisés par l'optimiseur d'Anki. |

## Fonctionnalités

- Paquets, 4 types de cartes : Recto→Verso, Recto↔Verso, Réponse à taper, Texte à trous (`{{c1::réponse::indice}}`)
- Markdown léger : `**gras**`, `*italique*`, `==surligné==`, `` `code` ``, listes `- `, images `![](https://…)`, liens
- Révision : raccourcis clavier (Espace, 1–4, Z annuler, E modifier, H indice), gestes sur mobile (toucher pour révéler, glisser ← « À revoir » / → « Correct »), intervalles affichés sur chaque bouton, annulation, report, suspension, lecture à voix haute
- Statistiques : série, calendrier d'activité, prévisions sur 30 jours, rétention jeunes/matures, distribution de la stabilité, « cartes en mémoire » (somme des probabilités de rappel)
- Import : sauvegarde JSON, export texte d'Anki (« Notes en texte brut »), CSV/TSV, saisie rapide `question :: réponse`
- Export : sauvegarde JSON complète (avec historique), export d'un paquet, historique de révisions en CSV (compatible avec l'optimiseur FSRS)
- Thème clair/sombre, mise en page adaptée au mobile (barre d'onglets) et au bureau (barre latérale)

## Structure

```
index.html            coquille de l'app
styles.css            thème clair/sombre
manifest.webmanifest  PWA
sw.js                 service worker (hors ligne)
vercel.json           en-têtes / cache
js/fsrs.js            algorithme FSRS-5 (sans dépendance)
js/db.js              IndexedDB + cache mémoire
js/model.js           notes → cartes, rendu, file d'étude, stats
js/io.js              import / export
js/app.js             interface (routeur par hash)
icons/                icônes (SVG + PNG + maskable)
```

## Données

Tout est stocké localement dans IndexedDB : rien ne part sur un serveur. L'app demande un stockage persistant au navigateur. Pensez à exporter une sauvegarde de temps en temps (Réglages → Données), surtout sur iOS, qui peut vider le stockage des sites peu utilisés.
