'use strict';
(() => {

// ---------- Constantes & petits outils ----------
const C = window.CONFIG || {};
const LANG = 'fr-FR', REGION = 'FR';
const IMG = 'https://image.tmdb.org/t/p/';
const STATUTS = { vu: 'Vu', en_cours: 'En cours', a_jour: 'Nouvelle saison', a_voir: 'À voir', abandonne: 'Abandonné' };
const STATUTS_SERIE = ['en_cours', 'a_jour']; // n'existent que pour les séries
const SYMBOLES = { vu: '✓', en_cours: '▶', a_jour: '<b class="exclam">!</b>', a_voir: '<svg viewBox="0 0 24 24" width="12" height="12" aria-hidden="true"><path d="M6 3h12v18l-6-4.5L6 21z" fill="currentColor"/></svg>', abandonne: '✕' };
const NOTE_MAX = 3;
const PLATEFORMES = [8, 119, 350]; // Tendances : Netflix, Prime Video, Apple TV (identifiants TMDB)
// TMDB nomme différemment les genres des films et des séries : on les regroupe à l'affichage
// (les valeurs enregistrées ne changent pas)
const GENRES_REGROUPES = {
  'Science-Fiction': 'SF & Fantastique', 'Fantastique': 'SF & Fantastique', 'Science-Fiction & Fantastique': 'SF & Fantastique',
  'Action': 'Action & Aventure', 'Aventure': 'Action & Aventure', 'Action & Adventure': 'Action & Aventure',
  'Guerre': 'Guerre & Politique', 'War & Politics': 'Guerre & Politique',
  'Reality': 'Téléréalité', 'Kids': 'Enfants', 'News': 'Actualités', 'Soap': 'Feuilleton', 'Talk': 'Talk-show',
};
const genresDe = i => [...new Set((i.genres || []).map(g => GENRES_REGROUPES[g] || g))];
const TYPES = { movie: 'Film', tv: 'Série' };
const TRIS = { titre: 'Titre A → Z', modif: 'Modifié récemment', note: 'Mieux noté' };
// Date de dernière modification ; à défaut (avant migration_modifie_le.sql), la plus récente entre l'ajout et « vu le »
const modifieLe = i => i.modifie_le || [i.ajoute_le, i.date_vue].filter(Boolean).sort().pop() || '';

const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const norm = s => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
const vue = () => $('#vue');
const pluriel = (n, mot) => `${n} ${mot}${n > 1 ? 's' : ''}`;
const aujourdhui = () => new Date().toLocaleDateString('sv-SE'); // AAAA-MM-JJ en heure locale
const duree = min => !min ? '' : min < 60 ? `${min} min` : `${Math.floor(min / 60)} h ${String(min % 60).padStart(2, '0')}`;

function lire(k, def) { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) : def; } catch { return def; } }
function ecrire(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* stockage indisponible */ } }

function toast(msg, erreur = false) {
  const t = document.createElement('div');
  t.className = 'toast' + (erreur ? ' erreur' : '');
  t.textContent = msg;
  $('#toasts').append(t);
  setTimeout(() => t.remove(), erreur ? 6000 : 2500);
}

function debounce(fn, ms) { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; }

// ---------- État ----------
const MODE_LOCAL = !(C.SUPABASE_URL && C.SUPABASE_ANON_KEY);
const sb = MODE_LOCAL || !window.supabase ? null : window.supabase.createClient(C.SUPABASE_URL, C.SUPABASE_ANON_KEY);

const S = {
  user: null,
  items: [],
  recup: false, // écran « nouveau mot de passe » ouvert
  f: Object.assign({ statut: 'tous', type: 'tous', genre: '', note: 0, avec: '', cine: false, tri: 'titre', q: '' }, lire('vt_filtres', {}), { statut: 'tous', tri: 'titre', note: 0 }), // l'accueil s'ouvre toujours sur « Tout », de A à Z
  dec: { type: 'movie', source: 'tendances', page: 1, res: [], fini: false, q: '' },
  fournisseurs: {},
  jeton: null,
};
const trouver = (type, id) => S.items.find(i => i.type === type && i.tmdb_id === id);
const sauverFiltres = () => ecrire('vt_filtres', { ...S.f, q: '' });

// ---------- Base de données (Supabase, ou navigateur en mode local) ----------
const DB = {
  async charger() {
    if (MODE_LOCAL) return lire('vt_local', []);
    const tout = [];
    for (let de = 0; ; de += 1000) {
      const { data, error } = await sb.from('titres').select('*').order('ajoute_le', { ascending: false }).range(de, de + 999);
      if (error) throw error;
      tout.push(...data);
      if (data.length < 1000) break;
    }
    return tout;
  },
  async enregistrer(lignes) {
    if (MODE_LOCAL) {
      const items = lire('vt_local', []);
      const faits = lignes.map(l => {
        const i = items.findIndex(x => x.type === l.type && x.tmdb_id === l.tmdb_id);
        const row = { ...(i >= 0 ? items[i] : { id: crypto.randomUUID(), ajoute_le: new Date().toISOString(), genres: [], saisons_vues: [], vu_avec: [], coup_de_coeur: false, au_cine: false }), ...l };
        if (i >= 0) items[i] = row; else items.unshift(row);
        return row;
      });
      ecrire('vt_local', items);
      return faits;
    }
    const faits = [];
    for (let i = 0; i < lignes.length; i += 500) {
      // modifie_le n'est envoyé que si la base a la colonne (migration_modifie_le.sql)
      const sansModif = S.items.length && !S.items.some(x => 'modifie_le' in x);
      const lot = lignes.slice(i, i + 500).map(({ modifie_le, ...l }) => ({ ...l, ...(sansModif || !modifie_le ? {} : { modifie_le }), user_id: S.user.id }));
      const { data, error } = await sb.from('titres').upsert(lot, { onConflict: 'user_id,type,tmdb_id' }).select();
      if (error) throw error;
      faits.push(...data);
    }
    return faits;
  },
  async supprimer(id) {
    if (MODE_LOCAL) return ecrire('vt_local', lire('vt_local', []).filter(x => x.id !== id));
    const { error } = await sb.from('titres').delete().eq('id', id);
    if (error) throw error;
  },
};

function majItems(rows) {
  for (const r of rows) {
    const i = S.items.findIndex(x => x.id === r.id);
    if (i >= 0) S.items[i] = r; else S.items.unshift(r);
  }
  ecrire('vt_cache_' + S.user.id, S.items);
}

async function chargerListe() {
  S.items = lire('vt_cache_' + S.user.id, []); // affichage immédiat, même hors connexion
  try { S.items = await DB.charger(); ecrire('vt_cache_' + S.user.id, S.items); }
  catch (e) { toast('Liste hors connexion (dernière version enregistrée)', true); console.error(e); }
}

// ---------- TMDB ----------
const cacheTmdb = new Map();
function tmdb(chemin, params = {}) {
  const tok = (C.TMDB_TOKEN || '').trim();
  if (!tok) return Promise.reject(new Error('Clé TMDB manquante dans config.js'));
  const url = new URL('https://api.themoviedb.org/3' + chemin);
  for (const [k, v] of Object.entries({ language: LANG, ...params })) if (v != null && v !== '') url.searchParams.set(k, v);
  const headers = { accept: 'application/json' };
  if (tok.length > 40) headers.Authorization = 'Bearer ' + tok; else url.searchParams.set('api_key', tok);
  const cle = url.toString();
  if (!cacheTmdb.has(cle)) {
    const p = fetch(url, { headers }).then(r => { if (!r.ok) throw new Error('TMDB ' + r.status); return r.json(); });
    p.catch(() => cacheTmdb.delete(cle));
    cacheTmdb.set(cle, p);
  }
  return cacheTmdb.get(cle);
}

function ligneDepuisTmdb(type, d) {
  return {
    tmdb_id: d.id, type,
    titre: d.title || d.name,
    titre_original: d.original_title || d.original_name || null,
    annee: parseInt((d.release_date || d.first_air_date || '').slice(0, 4)) || null,
    affiche: d.poster_path || null,
    fond: d.backdrop_path || null,
    genres: (d.genres || []).map(g => g.name),
    duree: (type === 'movie' ? d.runtime : d.episode_run_time?.[0]) || null,
    nb_saisons: d.number_of_seasons || null,
    // Série terminée ou annulée : année de fin ; série en cours de diffusion : null
    annee_fin: type === 'tv' && ['Ended', 'Canceled'].includes(d.status) ? parseInt((d.last_air_date || '').slice(0, 4)) || null : null,
    resume: d.overview || null,
  };
}

// Résultat de recherche/tendance TMDB -> forme d'une carte
const depuisResultat = (r, type) => {
  const t = r.media_type || type;
  return { ...(trouver(t, r.id) || {}), type: t, tmdb_id: r.id, titre: r.title || r.name,
    annee: parseInt((r.release_date || r.first_air_date || '').slice(0, 4)) || null, affiche: r.poster_path };
};

// ---------- Cartes ----------
// « 2008–2013 » si la série est finie, « 2008 ▶ » si elle est toujours diffusée
const anneesSerie = i => !i.annee_fin ? `${i.annee} <span class="diffusee" title="Toujours diffusée">▶</span>` : i.annee_fin === i.annee ? String(i.annee) : `${i.annee}–${i.annee_fin}`;
// En cours : où j'en suis (S3 É13) ; sinon : dernière saison vue (S5)
function progression(i) {
  if (i.statut === 'en_cours' && i.saison) return `S${i.saison}${i.episode ? ` É${i.episode}` : ''}`;
  if (i.statut === 'a_voir') return '';
  const derniere = Math.max(0, ...(i.saisons_vues || []), i.saison || 0);
  return derniere ? `S${derniere}` : '';
}
// « Nouvelle saison » : bandeau avec la prochaine saison à regarder, à la place du rond « ! »
function bandeauCarte(i) {
  if (i.bandeau) return i.bandeau; // page Sorties
  if (i.statut !== 'a_jour') return '';
  const derniere = Math.max(0, ...(i.saisons_vues || []));
  return derniere ? `Saison ${derniere + 1}` : 'Nouvelle saison';
}
function carte(i) {
  const bandeau = bandeauCarte(i);
  return `<a class="carte" href="#/titre/${i.type}/${i.tmdb_id}">
    <div class="affiche">
      ${i.affiche ? `<img loading="lazy" src="${IMG}w342${i.affiche}" alt="">` : `<div class="sans-affiche">${esc(i.titre)}</div>`}
      <span class="badge-type ${i.type}">${TYPES[i.type]}</span>
      ${i.statut && i.statut !== 'a_jour' ? `<span class="pastille ${i.statut}">${SYMBOLES[i.statut]}<span class="sr">${STATUTS[i.statut]}</span></span>` : ''}
      ${i.coup_de_coeur ? '<span class="note-affiche coeur-affiche" title="Coup de cœur">♥</span>'
        : i.note ? `<span class="note-affiche etoiles-mini note-${i.note}" title="${i.note} sur ${NOTE_MAX}">${'★'.repeat(i.note)}</span>` : ''}
      ${bandeau ? `<span class="bandeau-saison">${i.statut === 'a_jour' ? '<span class="sr">Nouvelle saison : </span>' : ''}${esc(bandeau)}</span>` : ''}
    </div>
    <div class="carte-txt">
      <div class="carte-titre">${esc(i.titre)}</div>
      <div class="carte-sous">${[
        i.type === 'tv' && i.annee ? anneesSerie(i) : i.annee || '',
        i.type === 'tv' ? progression(i) : '',
      ].filter(Boolean).join(' · ')}</div>
    </div>
  </a>`;
}

// ---------- Vue : ma liste ----------
// Toutes les personnes déjà saisies dans « Vu avec », les plus fréquentes d'abord
function toutesPersonnes() {
  const n = new Map();
  S.items.forEach(i => (i.vu_avec || []).forEach(p => n.set(p, (n.get(p) || 0) + 1)));
  return [...n].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], 'fr')).map(x => x[0]);
}

function filtrer() {
  const f = S.f;
  const r = S.items.filter(i =>
    (f.statut === 'tous' || i.statut === f.statut) &&
    (f.type === 'tous' || i.type === f.type) &&
    (!f.genre || genresDe(i).includes(f.genre)) &&
    (!f.note || f.note === '0' || (f.note === 'coeur' ? i.coup_de_coeur : i.note === +f.note)) &&
    (!f.avec || (i.vu_avec || []).includes(f.avec)) &&
    (!f.cine || i.au_cine));
  const cmp = {
    modif: (a, b) => modifieLe(b).localeCompare(modifieLe(a)),
    titre: (a, b) => a.titre.localeCompare(b.titre, 'fr', { sensitivity: 'base' }),
    // Coups de cœur d'abord, puis 3, 2, 1 étoile, puis sans note ; à égalité, par titre
    note: (a, b) => (b.coup_de_coeur - a.coup_de_coeur) || ((b.note || 0) - (a.note || 0)) || a.titre.localeCompare(b.titre, 'fr', { sensitivity: 'base' }),
  }[f.tri] || (() => 0);
  return r.sort(cmp);
}

function vueListe() {
  const f = S.f;
  if (!S.items.length) {
    const pseudo = S.user?.user_metadata?.pseudo;
    vue().innerHTML = `<div class="vide-grand">
      <h1>Bienvenue${pseudo ? ' ' + esc(pseudo) : ''} !</h1>
      <p>KlapList, garde le fil de tes films et séries.</p>
      <ol class="etapes">
        <li>Appuie sur le bouton ci-dessous et cherche un film ou une série.</li>
        <li>Sélectionne « <b>Je l'ai vu</b> », « <b>À voir</b> » ou « <b>En cours</b> » (pour les séries).</li>
        <li>Si tu le souhaites, attribue une note de 1 à 3 étoiles ou un ♥ pour tes favoris.</li>
      </ol>
      <a class="btn primaire" href="#/ajouter">Ajoute ton premier film ou ta première série</a></div>
      <a class="fab" href="#/ajouter" aria-label="Ajouter un titre">+</a>`;
    return;
  }
  const genres = [...new Set(S.items.flatMap(genresDe))].sort((a, b) => a.localeCompare(b, 'fr'));
  const personnes = toutesPersonnes();
  if (f.genre && !genres.includes(f.genre)) f.genre = '';
  if (f.avec && !personnes.includes(f.avec)) f.avec = '';
  const auCine = S.items.some(i => i.au_cine); // « Vu au ciné » n'apparaît que si la personne s'en sert
  if (!auCine) f.cine = false;
  const compte = st => S.items.filter(i => st === 'tous' || i.statut === st).length;
  const onglets = ['tous', ...Object.keys(STATUTS)].filter(st => st === 'tous' || st === f.statut || compte(st));

  vue().innerHTML = `
    <div class="barre-liste">
      <div class="onglets">${onglets.map(st =>
        `<button data-statut="${st}" class="${f.statut === st ? 'actif' : ''}">${st === 'tous' ? '' : `<span class="pastille onglet ${st}">${SYMBOLES[st]}</span>`}${st === 'tous' ? 'Toute ma liste' : STATUTS[st]} <small>${compte(st)}</small></button>`).join('')}
        <div class="segment types">${['tous', 'movie', 'tv'].map(t =>
          `<button data-type="${t}" class="${f.type === t ? 'actif' : ''}">${t === 'tous' ? 'Films & séries' : TYPES[t] + 's'}</button>`).join('')}</div>
      </div>
    </div>
    <p class="compte" id="compte"></p>
    <div class="grille" id="grille"></div>
    <a class="fab" href="#/ajouter" aria-label="Ajouter un titre">+</a>`;

  // Les autres filtres vont dans l'en-tête, sur la ligne de la recherche.
  // Sur téléphone, ils sont rangés dans un panneau qu'ouvre le bouton « Filtres » (voir styles.css).
  const zoneFiltres = $('#entete-filtres');
  // Sur PC, le tri par défaut (A → Z) affiche « Trier par » ; sur téléphone, le panneau a déjà cette étiquette
  const triPc = !matchMedia('(max-width: 719px)').matches;
  zoneFiltres.innerHTML = `
    <button id="btn-filtres" class="btn-filtres" aria-label="Filtres" aria-expanded="false">
      <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 6h16M7 12h10M10 18h4"/></svg><b id="nb-filtres" hidden></b></button>
    <div class="voile-filtres"></div>
    <div class="panneau-filtres" role="dialog" aria-label="Filtres">
      <div class="panneau-tete"><b>Filtres</b><button class="fermer-filtres" aria-label="Fermer">✕</button></div>
      ${auCine ? `<button data-cine class="filtre-bouton ${f.cine ? 'actif' : ''}" aria-pressed="${f.cine}">🎬 Vu au ciné</button>` : ''}
      <label class="ligne-filtre"><span>Trier par</span><select id="tri" aria-label="Tri">${triPc ? `<option value="" hidden ${f.tri === 'titre' ? 'selected' : ''}>Trier par</option>` : ''}${Object.entries(TRIS).map(([k, v]) => `<option value="${k}" ${k === f.tri && !(triPc && k === 'titre') ? 'selected' : ''}>${v}</option>`).join('')}</select></label>
      ${personnes.length ? `<label class="ligne-filtre"><span>Vu avec</span><select id="avec" aria-label="Vu avec"><option value="">${triPc ? 'Vu avec' : 'Tout le monde'}</option>${personnes.map(p => `<option ${p === f.avec ? 'selected' : ''}>${esc(p)}</option>`).join('')}</select></label>` : ''}
      <label class="ligne-filtre"><span>Genre</span><select id="genre" aria-label="Genre"><option value="">Tous genres</option>${genres.map(g => `<option value="${esc(g)}" ${g === f.genre ? 'selected' : ''}>${esc(g)}</option>`).join('')}</select></label>
      <div class="panneau-pied"><button class="btn" id="effacer-filtres">Tout effacer</button><button class="btn primaire fermer-filtres" id="voir-filtres"></button></div>
    </div>`;
  const ouvrirFiltres = oui => { document.body.classList.toggle('filtres-ouverts', oui); $('#btn-filtres').setAttribute('aria-expanded', oui); };
  $('#btn-filtres').onclick = () => ouvrirFiltres(!document.body.classList.contains('filtres-ouverts'));
  $$('.fermer-filtres, .voile-filtres').forEach(x => x.onclick = () => ouvrirFiltres(false));
  $('#effacer-filtres').onclick = () => { Object.assign(f, { genre: '', avec: '', cine: false, tri: 'titre' }); ouvrirFiltres(false); vueListe(); };

  const maj = () => {
    const r = filtrer();
    $('#compte').textContent = pluriel(r.length, 'titre');
    $('#voir-filtres').textContent = 'Voir ' + pluriel(r.length, 'titre');
    const nb = [f.genre, f.avec, f.cine, f.tri !== 'titre'].filter(Boolean).length; // pastille sur le bouton Filtres
    $('#nb-filtres').hidden = !nb; $('#nb-filtres').textContent = nb;
    $('#grille').innerHTML = r.map(carte).join('') || '<p class="vide">Aucun titre ne correspond à ces filtres.</p>';
    sauverFiltres();
  };
  const cine = $('#entete-filtres [data-cine]');
  if (cine) cine.onclick = () => { f.cine = !f.cine; cine.classList.toggle('actif', f.cine); cine.setAttribute('aria-pressed', f.cine); maj(); };
  vue().onclick = e => {
    const b = e.target.closest('button[data-statut], button[data-type]');
    if (!b) return;
    if (b.dataset.statut) f.statut = b.dataset.statut; else f.type = b.dataset.type;
    $$(`button[data-${b.dataset.statut ? 'statut' : 'type'}]`).forEach(x => x.classList.toggle('actif', x === b));
    maj();
  };
  for (const id of ['genre', 'avec', 'tri']) if ($('#' + id)) $('#' + id).onchange = e => { f[id] = e.target.value || (id === 'tri' ? 'titre' : ''); maj(); };
  maj();
}

// ---------- Vue : découvrir / ajouter ----------
function manqueTmdb() {
  return C.TMDB_TOKEN ? '' : `<div class="alerte">La clé TMDB n'est pas encore renseignée dans <code>config.js</code> : la recherche et les affiches ne fonctionnent pas.</div>`;
}

function vueRecherche(focus) {
  const D = S.dec;
  vue().innerHTML = `${manqueTmdb()}<div id="zone-recherche"></div>`;
  // Résultats : 3 pages TMDB d'un coup (films + séries, les acteurs sont écartés), puis « Voir plus »
  let res = [], page = 0, total = Infinity, q = '';
  const afficher = () => {
    const zone = $('#zone-recherche');
    if (!zone) return;
    zone.innerHTML = res.length
      ? `<p class="compte">${pluriel(res.length, 'résultat')} pour « ${esc(q)} »</p><div class="grille" id="grille-recherche">${res.map(x => carte(depuisResultat(x))).join('')}</div>
         ${page < total ? '<div class="centre"><button class="btn" id="plus-recherche">Voir plus</button></div>' : ''}`
      : '<p class="vide">Aucun résultat.</p>';
    const plus = $('#plus-recherche');
    if (plus) plus.onclick = () => { plus.disabled = true; charger([page + 1, page + 2]); };
  };
  const charger = async pages => {
    const demande = q;
    try {
      const rs = await Promise.all(pages.filter(p => p <= total).map(p => tmdb('/search/multi', { query: demande, include_adult: 'false', page: p })));
      if (demande !== q || D.q.trim() !== q || !$('#zone-recherche')) return;
      for (const r of rs) {
        total = r.total_pages;
        res.push(...r.results.filter(x => (x.media_type === 'movie' || x.media_type === 'tv') && !res.some(y => y.id === x.id && y.media_type === x.media_type)));
      }
      page = Math.max(page, ...pages.filter(p => p <= total));
      afficher();
    } catch (e) { $('#zone-recherche').innerHTML = `<p class="vide">Recherche impossible : ${esc(e.message)}</p>`; }
  };
  const chercher = S.chercher = debounce(() => {
    const zone = $('#zone-recherche');
    if (!zone) return; // on a quitté la page entre-temps
    q = D.q.trim(); res = []; page = 0; total = Infinity;
    if (!q) { zone.innerHTML = '<p class="vide">Tape le titre d\'un film ou d\'une série dans la barre de recherche, en haut.</p>'; return; }
    charger([1, 2, 3]);
  }, 350);
  chercher();
  if (focus) $('#recherche').focus();
}

function vueTendances() {
  const D = S.dec;
  vue().innerHTML = `${manqueTmdb()}
    <div id="zone-dec">
      <div class="grille" id="grille-dec"></div>
      <div class="centre"><button class="btn" id="plus" hidden>Voir plus</button></div>
    </div>`;
  // Films/Séries et plateformes : dans l'en-tête, sur la ligne de la recherche
  $('#entete-filtres').innerHTML = `<div class="segment">${['movie', 'tv'].map(t => `<button data-dtype="${t}" class="${D.type === t ? 'actif' : ''}">${TYPES[t]}s</button>`).join('')}</div>
      <div class="fournisseurs" id="fournisseurs"></div>`;

  const afficher = () => {
    $('#grille-dec').innerHTML = D.res.map(x => carte(depuisResultat(x, D.type))).join('');
    $('#plus').hidden = D.fini || !D.res.length;
    restaurerDefilement();
    $$('#fournisseurs button').forEach(b => b.classList.toggle('actif', b.dataset.src === String(D.source)));
  };
  // Au premier affichage : 3 pages d'un coup (60 titres), puis 1 page par « Voir plus »
  const charger = async (reset) => {
    if (reset) { D.page = 0; D.res = []; D.fini = false; }
    const src = D.source, type = D.type;
    const pages = reset ? [1, 2, 3] : [D.page + 1];
    try {
      const rs = await Promise.all(pages.map(page => src === 'tendances'
        ? tmdb(`/trending/${type}/week`, { page })
        : tmdb(`/discover/${type}`, { watch_region: REGION, with_watch_providers: src, sort_by: 'popularity.desc', page })));
      if (src !== D.source || type !== D.type) return;
      for (const r of rs) D.res.push(...r.results.filter(x => !D.res.some(y => y.id === x.id)));
      D.page = pages[pages.length - 1];
      D.fini = D.page >= rs[rs.length - 1].total_pages;
      afficher();
    } catch (e) { $('#grille-dec').innerHTML = `<p class="vide">${esc(e.message)}</p>`; }
  };
  const chargerFournisseurs = async () => {
    const type = D.type;
    try {
      if (!S.fournisseurs[type]) {
        const r = await tmdb(`/watch/providers/${type}`, { watch_region: REGION });
        // Seulement mes plateformes, dans cet ordre
        S.fournisseurs[type] = PLATEFORMES.map(id => r.results.find(p => p.provider_id === id)).filter(Boolean);
      }
      if (type !== D.type) return;
      $('#fournisseurs').innerHTML = `<button data-src="tendances" title="Populaire sur toutes les plateformes">Partout</button>` + S.fournisseurs[type].map(p =>
        `<button data-src="${p.provider_id}" title="${esc(p.provider_name)}"><img src="${IMG}w92${p.logo_path}" alt="${esc(p.provider_name)}"></button>`).join('');
      afficher();
    } catch { $('#fournisseurs').innerHTML = `<button data-src="tendances" class="actif" title="Populaire sur toutes les plateformes">Partout</button>`; }
  };

  $('#zone-dec').onclick = $('#entete-filtres').onclick = e => {
    const t = e.target.closest('[data-dtype]'), s = e.target.closest('[data-src]');
    if (t && t.dataset.dtype !== D.type) {
      D.type = t.dataset.dtype; D.source = 'tendances';
      $$('[data-dtype]').forEach(x => x.classList.toggle('actif', x === t));
      chargerFournisseurs(); charger(true);
    } else if (s) {
      D.source = s.dataset.src; charger(true); afficher();
    } else if (e.target.id === 'plus') { charger(); }
  };

  chargerFournisseurs();
  if (D.res.length) afficher(); else charger(true);
}

// ---------- Vue : sorties du mois (calendrier) ----------
const MOIS_COURTS = ['janv.', 'févr.', 'mars', 'avr.', 'mai', 'juin', 'juil.', 'août', 'sept.', 'oct.', 'nov.', 'déc.'];
const MOIS = ['janvier', 'février', 'mars', 'avril', 'mai', 'juin', 'juillet', 'août', 'septembre', 'octobre', 'novembre', 'décembre'];
const isoLocal = d => d.toLocaleDateString('sv-SE');
const jourFr = iso => new Date(iso + 'T12:00:00').toLocaleDateString('fr-FR', { weekday: 'long', day: 'numeric', month: 'long' });
function bornesMois(decalage) {
  const n = new Date(), debut = new Date(n.getFullYear(), n.getMonth() + decalage, 1), fin = new Date(n.getFullYear(), n.getMonth() + decalage + 1, 0);
  return { debut: isoLocal(debut), fin: isoLocal(fin), nom: `${MOIS[debut.getMonth()]} ${debut.getFullYear()}`, court: `${MOIS_COURTS[debut.getMonth()]} ${debut.getFullYear()}` };
}

// Saison plus récente que la dernière cochée, sur une série vue : bandeau « Saison N » sur l'affiche (page Sorties)
function bandeauSaison(x) {
  const i = trouver('tv', x.tmdb_id);
  if (!i || !['vu', 'a_jour'].includes(i.statut) || !(i.saisons_vues || []).length) return '';
  return x.num_saison > Math.max(...i.saisons_vues) ? `Saison ${x.num_saison}` : '';
}

// Mes séries : prochain épisode annoncé (gardé en mémoire le temps de la session).
// terminees = true : seulement les séries vues notées « terminées » (elles peuvent revenir), cherchées après l'affichage.
async function prochainsEpisodes(terminees = false) {
  const cle = terminees ? 'prochainsTerminees' : 'prochains';
  if (S[cle]) return S[cle];
  const suivies = S.items.filter(i => i.type === 'tv' && (terminees ? i.annee_fin && ['vu', 'a_jour'].includes(i.statut) : !i.annee_fin && i.statut !== 'abandonne'));
  const res = [], file = [...suivies];
  const travail = async () => {
    for (let i; (i = file.shift());) {
      try {
        const d = await tmdb(`/tv/${i.tmdb_id}`);
        // Dernier épisode sorti + prochain annoncé (le calendrier garde ceux du mois affiché)
        for (const p of [d.last_episode_to_air, d.next_episode_to_air]) {
          if (p?.air_date) res.push({ ...i, num_saison: p.season_number, date: p.air_date, info: `S${p.season_number} É${p.episode_number}${p.episode_number === 1 ? ' · nouvelle saison' : ''}` });
        }
      } catch { /* série introuvable : on passe */ }
    }
  };
  await Promise.all(Array.from({ length: 6 }, travail));
  return (S[cle] = res);
}

function calendrier(liste) {
  const parJour = new Map();
  for (const x of liste.sort((a, b) => a.date.localeCompare(b.date))) {
    if (!parJour.has(x.date)) parJour.set(x.date, []);
    parJour.get(x.date).push(x);
  }
  return '<div class="jours">' + [...parJour].map(([j, xs]) => `<section class="jour"><h3>${jourFr(j)}</h3>
    <div class="grille">${xs.map(x => carte(x).replace('<div class="carte-sous">', `<div class="carte-sous">${x.info ? `<b class="info-sortie">${esc(x.info)}</b> · ` : ''}`)).join('')}</div></section>`).join('') + '</div>';
}

function vueSorties() {
  const O = S.sorties || (S.sorties = { mois: 0, type: 'movie', mode: 'streaming' });
  const m = bornesMois(O.mois);
  vue().innerHTML = `${manqueTmdb()}
    <div id="sorties"><div class="chargement">Chargement…</div></div>`;
  // Mois, films/séries et streaming/cinéma : dans l'en-tête, sur la ligne de la recherche
  const barre = $('#entete-filtres');
  barre.innerHTML = `
      <div class="segment">${[-1, 0, 1, 2].map(k => `<button data-mois="${k}" title="${bornesMois(k).nom}" class="${O.mois === k ? 'actif' : ''}">${bornesMois(k).court}</button>`).join('')}</div>
      <div class="segment">${['movie', 'tv'].map(t => `<button data-stype="${t}" class="${O.type === t ? 'actif' : ''}">${TYPES[t]}s</button>`).join('')}</div>
      ${O.type === 'movie' ? `<div class="segment">${[['streaming', '📺 Streaming'], ['cine', '🎬 Cinéma']].map(([k, v]) =>
        `<button data-mode="${k}" class="${O.mode === k ? 'actif' : ''}">${v}</button>`).join('')}</div>` : ''}`;
  barre.onclick = e => {
    const b = e.target.closest('[data-mois], [data-stype], [data-mode]');
    if (!b) return;
    if (b.dataset.mois) O.mois = +b.dataset.mois;
    if (b.dataset.stype) O.type = b.dataset.stype;
    if (b.dataset.mode) O.mode = b.dataset.mode;
    vueSorties();
  };

  const jeton = S.jeton = {};
  const zone = () => S.jeton === jeton && $('#sorties');
  (async () => {
    try {
      // 3 pages de résultats, les plus populaires
      const pages = async (chemin, params) => (await Promise.all([1, 2, 3].map(page => tmdb(chemin, { ...params, page }).catch(() => ({ results: [] }))))).flatMap(r => r.results);
      let html = '', suite = null;
      if (O.type === 'movie') {
        const films = await pages('/discover/movie', { region: REGION, 'release_date.gte': m.debut, 'release_date.lte': m.fin,
          with_release_type: O.mode === 'cine' ? '2|3' : '4', sort_by: 'popularity.desc' });
        // Date de sortie EN FRANCE (TMDB renvoie la date mondiale dans les résultats)
        const types = O.mode === 'cine' ? [2, 3] : [4];
        const vus = new Set(), uniques = films.filter(f => !vus.has(f.id) && vus.add(f.id));
        const liste = [], file = [...uniques];
        await Promise.all(Array.from({ length: 8 }, async () => {
          for (let f; (f = file.shift());) {
            try {
              const r = await tmdb(`/movie/${f.id}/release_dates`, { language: '' });
              const fr = r.results.find(x => x.iso_3166_1 === REGION)?.release_dates || [];
              const date = fr.filter(x => types.includes(x.type)).map(x => x.release_date.slice(0, 10)).filter(j => j >= m.debut && j <= m.fin).sort()[0];
              const ressortie = fr.some(x => types.includes(x.type) && x.release_date.slice(0, 10) < m.debut);
              if (date) liste.push({ ...depuisResultat(f, 'movie'), date, info: ressortie ? 'Ressortie' : '' });
            } catch { /* on passe */ }
          }
        }));
        html = liste.length ? calendrier(liste) : '<p class="vide">Aucune sortie trouvée pour ce mois.</p>';
      } else {
        const [miennes, nouvelles] = await Promise.all([
          prochainsEpisodes(),
          pages('/discover/tv', { 'first_air_date.gte': m.debut, 'first_air_date.lte': m.fin, sort_by: 'popularity.desc',
            watch_region: REGION, with_watch_monetization_types: 'flatrate|free|ads' }), // seulement les séries visibles en France
        ]);
        const duMois = xs => xs.filter(x => x.date >= m.debut && x.date <= m.fin).map(x => ({ ...x, bandeau: bandeauSaison(x) }));
        const vus = new Set();
        const nv = nouvelles.filter(s => !vus.has(s.id) && vus.add(s.id) && s.first_air_date && !trouver('tv', s.id))
          .map(s => ({ ...depuisResultat(s, 'tv'), date: s.first_air_date, info: 'Nouvelle série' }));
        const page = ce => `<h2 class="sous-titre">Mes séries <small>${pluriel(ce.length, 'reprise')}</small></h2>
          ${ce.length ? calendrier(ce) : '<p class="discret">Aucune de tes séries ne reprend ce mois-ci.</p>'}
          <h2 class="sous-titre">Nouvelles séries</h2>
          ${nv.length ? calendrier(nv) : '<p class="discret">Aucune nouvelle série trouvée.</p>'}`;
        html = page(duMois(miennes));
        suite = async () => {
          const revenues = duMois(await prochainsEpisodes(true));
          if (revenues.length && zone()) zone().innerHTML = page([...duMois(miennes), ...revenues]);
        };
      }
      if (zone()) { zone().innerHTML = html; restaurerDefilement(); }
      if (suite && zone()) await suite();
    } catch (e) { if (zone()) zone().innerHTML = `<p class="vide">${esc(e.message)}</p>`; }
  })();
}

// ---------- Vue : fiche d'un titre ----------
async function vueTitre(type, id) {
  if (!TYPES[type] || !id) { location.hash = '#/liste'; return; }
  const jeton = S.jeton = {};
  const mien = trouver(type, id);
  if (!mien) vue().innerHTML = '<div class="chargement">Chargement…</div>';
  else ficheTitre(type, id, null); // affichage immédiat avec nos données, complété ensuite
  let d = null;
  try { d = await tmdb(`/${type}/${id}`, { append_to_response: 'credits,videos', include_video_language: 'fr,en' }); }
  catch (e) {
    if (!mien && S.jeton === jeton) vue().innerHTML = `${manqueTmdb()}<p class="vide">Impossible de charger ce titre (${esc(e.message)}).</p>`;
    return;
  }
  if (S.jeton === jeton) ficheTitre(type, id, d);
}

function ficheTitre(type, id, d) {
  const mien = trouver(type, id);
  // Le titre de ma liste prime sur celui de TMDB (ex. un titre renommé)
  const b = d ? { ...ligneDepuisTmdb(type, d), ...(mien ? { titre: mien.titre } : {}) } : mien;
  const cast = d?.credits?.cast?.slice(0, 12) || [];
  const real = type === 'movie'
    ? (d?.credits?.crew || []).filter(c => c.job === 'Director').map(c => c.name)
    : (d?.created_by || []).map(c => c.name);
  const ba = (d?.videos?.results || []).find(v => v.site === 'YouTube' && v.type === 'Trailer');
  const infos = [b.annee, TYPES[type], type === 'movie' ? duree(b.duree) : b.nb_saisons && pluriel(b.nb_saisons, 'saison'),
    d?.vote_average ? `TMDB ${d.vote_average.toFixed(1).replace('.', ',')}/10` : ''].filter(Boolean);

  vue().innerHTML = `
    <div class="fiche">
      ${b.fond ? `<div class="fond" style="background-image:url('${IMG}w1280${b.fond}')"></div>` : ''}
      <button class="retour" onclick="history.length > 1 ? history.back() : location.hash = '#/liste'">‹ Retour</button>
      <div class="fiche-tete">
        <div class="fiche-affiche">${b.affiche ? `<img src="${IMG}w500${b.affiche}" alt="">` : `<div class="sans-affiche">${esc(b.titre)}</div>`}</div>
        <div class="fiche-infos">
          <h1>${esc(b.titre)}</h1>
          ${b.titre_original && b.titre_original !== b.titre ? `<p class="discret">${esc(b.titre_original)}</p>` : ''}
          <p class="meta">${infos.map(esc).join(' · ')}</p>
          ${b.genres?.length ? `<p class="genres">${genresDe(b).map(g => `<span>${esc(g)}</span>`).join('')}</p>` : ''}
          ${real.length ? `<p class="discret">${type === 'movie' ? 'Réalisation' : 'Création'} : ${real.map(esc).join(', ')}</p>` : ''}
          ${ba ? `<a class="btn petit" href="https://www.youtube.com/watch?v=${esc(ba.key)}" target="_blank" rel="noopener">▶ Bande-annonce</a>` : ''}
        </div>
        <section id="avis"></section>
      </div>
      <div class="fiche-corps">
        ${b.resume ? `<section><h2>Synopsis</h2><p class="resume">${esc(b.resume)}</p></section>` : ''}
        ${cast.length ? `<section class="pleine"><h2>Distribution</h2><div class="cast">${cast.map(p => `
          <div class="acteur">${p.profile_path ? `<img loading="lazy" src="${IMG}w185${p.profile_path}" alt="">` : '<div class="sans-photo"></div>'}
            <b>${esc(p.name)}</b><small>${esc(p.character || '')}</small></div>`).join('')}</div></section>` : ''}
      </div>
    </div>`;
  panneauAvis(type, id, d);
}

function panneauAvis(type, id, d) {
  const zone = $('#avis');
  const mien = trouver(type, id);
  const sauver = async modifs => {
    const tmdbInfos = d ? ligneDepuisTmdb(type, d) : {};
    const deja = trouver(type, id);
    if (deja) tmdbInfos.titre = deja.titre; // on garde le titre de ma liste (la base exige un titre)
    const ligne = { ...tmdbInfos, ...modifs, type, tmdb_id: id };
    ligne.modifie_le = new Date().toISOString();
    $('#etat-save') && ($('#etat-save').textContent = 'Enregistrement…');
    try {
      majItems(await DB.enregistrer([ligne]));
      if ($('#etat-save')) $('#etat-save').textContent = 'Enregistré ✓';
      return true;
    } catch (e) { toast('Enregistrement impossible : ' + (e.message || e), true); return false; }
  };

  if (!mien) {
    zone.className = 'avis';
    zone.innerHTML = `<h2>Ajouter à ma liste</h2>
      <div class="actions">
        <button class="btn primaire" data-ajout="vu">✓ Je l'ai vu</button>
        ${type === 'tv' ? '<button class="btn" data-ajout="en_cours">▶ En cours</button>' : ''}
        <button class="btn" data-ajout="a_voir"><svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true"><path d="M6 3h12v18l-6-4.5L6 21z" fill="currentColor"/></svg> À voir</button>
      </div>`;
    zone.onclick = async e => {
      const b = e.target.closest('[data-ajout]');
      if (!b || !d) return;
      b.disabled = true;
      const st = b.dataset.ajout;
      const ok = await sauver({ statut: st, date_vue: st === 'vu' ? aujourdhui() : null,
        saisons_vues: st === 'vu' && type === 'tv' ? saisonsDe(d).map(s => s.season_number) : [] });
      if (ok) { toast('Ajouté à ta liste'); panneauAvis(type, id, d); } else b.disabled = false;
    };
    return;
  }

  const saisons = type === 'tv' && d ? saisonsDe(d) : [];
  const avec = mien.vu_avec || [];
  // Maximums réels donnés par TMDB (sinon on laisse large)
  const vues = mien.saisons_vues || [];
  // Saison en cours : celle où j'en suis, tant qu'elle n'est pas cochée comme vue
  const courante = mien.saison && !vues.includes(mien.saison) ? mien.saison : null;
  const episodesDe = n => saisons.find(x => x.season_number === +n)?.episode_count || 0;
  const maxEpisode = n => episodesDe(n) || 999;
  const autres = toutesPersonnes().filter(p => !avec.includes(p));
  zone.className = 'avis actif';
  zone.innerHTML = `<div class="tete-avis"><h2>Ma fiche</h2><span id="etat-save" class="discret"></span>
    <div class="segment statuts">${Object.entries(STATUTS).filter(([k]) => type === 'tv' || !STATUTS_SERIE.includes(k)).map(([k, v]) =>
      `<button data-st="${k}" class="${mien.statut === k ? 'actif' : ''}">${v}</button>`).join('')}</div>
      <button class="corbeille" id="retirer" title="Retirer de ma liste" aria-label="Retirer de ma liste"><svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><path d="M9 3h6l1 2h4v2H4V5h4zM6 9h12l-1 12H7z" fill="currentColor"/></svg></button></div>
    <div class="ligne note-date"><span>Ma note</span>
      <div class="etoiles note-${mien.note || 0}" role="radiogroup" aria-label="Ma note">${[1, 2, 3].map(n =>
        `<button data-note="${n}" class="${(mien.note || 0) >= n ? 'on' : ''}" aria-label="${n} sur ${NOTE_MAX}">★</button>`).join('')}
        <button data-coeur class="coeur ${mien.coup_de_coeur ? 'on' : ''}" aria-pressed="${!!mien.coup_de_coeur}" title="Coup de cœur">♥</button></div>
      <div class="vu-le"><label for="date-vue">Vu le</label><input type="date" id="date-vue" class="champ" value="${mien.date_vue || ''}">
      ${type === 'movie' ? `<button data-cine class="filtre-bouton ${mien.au_cine ? 'actif' : ''}" aria-pressed="${!!mien.au_cine}" title="Vu au cinéma">🎬 Ciné</button>` : ''}</div></div>
    <div class="ligne haut"><span>Vu avec</span><div class="personnes">
      ${avec.map(p => `<button data-personne="${esc(p)}" class="on">${esc(p)} ✕</button>`).join('')}
      ${autres.map(p => `<button data-personne="${esc(p)}">+ ${esc(p)}</button>`).join('')}
      <form id="f-personne"><input class="champ" name="p" placeholder="Nouveau nom" autocomplete="off" maxlength="40"></form></div></div>
    ${saisons.length ? `<div class="ligne haut"><span>Saisons</span><div>
      <div class="saisons">${saisons.map(s => {
        const n = s.season_number, cls = n === courante ? 'cours' : vues.includes(n) ? 'on' : '';
        return `<button data-saison="${n}" class="${cls}" title="${esc(s.name)} · ${pluriel(s.episode_count, 'épisode')}${n === courante ? ' · en cours' : ''}">S${n}${s.episode_count ? `-E${s.episode_count}` : ''}${s.air_date ? `<small>${s.air_date.slice(0, 4)}</small>` : ''}</button>`;
      }).join('')}
      <button data-saison="tout" class="lien">tout</button><button data-saison="aucune" class="lien">aucune</button></div>
      ${courante ? `<div class="episode-cours"><span>S${courante} · épisode</span>
        <button data-ep="-1" class="pas" aria-label="Épisode précédent">−</button>
        <input type="number" id="episode" class="champ" min="1" max="${maxEpisode(courante)}" value="${mien.episode || 1}" aria-label="Épisode en cours">
        <button data-ep="1" class="pas" aria-label="Épisode suivant">+</button>
        ${episodesDe(courante) ? `<span class="discret">/ ${episodesDe(courante)}</span>` : ''}</div>`
        : '<p class="discret aide-saisons">Touche la saison que tu regardes pour indiquer l\'épisode.</p>'}
    </div></div>` : ''}
    <textarea id="commentaire" class="champ" rows="2" placeholder="Mon avis…">${esc(mien.commentaire || '')}</textarea>`;

  const rafraichir = async modifs => { if (await sauver(modifs)) panneauAvis(type, id, d); };
  zone.onclick = async e => {
    const st = e.target.closest('[data-st]'), no = e.target.closest('[data-note]'), sa = e.target.closest('[data-saison]');
    const pe = e.target.closest('[data-personne]');
    if (st) {
      const modifs = { statut: st.dataset.st };
      if (modifs.statut === 'vu' && !mien.date_vue) modifs.date_vue = aujourdhui();
      rafraichir(modifs);
    } else if (no) {
      const n = +no.dataset.note;
      rafraichir({ note: mien.note === n ? null : n });
    } else if (e.target.closest('[data-cine]')) {
      rafraichir({ au_cine: !mien.au_cine });
    } else if (e.target.closest('[data-coeur]')) {
      rafraichir({ coup_de_coeur: !mien.coup_de_coeur });
    } else if (pe) {
      const p = pe.dataset.personne;
      rafraichir({ vu_avec: avec.includes(p) ? avec.filter(x => x !== p) : [...avec, p] });
    } else if (sa) {
      // Saison non vue -> devient la saison en cours ; saison en cours -> vue en entier ; saison vue -> on y revient
      const toutes = saisons.map(s => s.season_number), k = sa.dataset.saison;
      let modifs;
      if (k === 'tout') modifs = { saisons_vues: toutes, saison: null, episode: null };
      else if (k === 'aucune') modifs = { saisons_vues: [], saison: null, episode: null };
      else if (+k === courante) modifs = { saisons_vues: [...new Set([...vues, +k])].sort((a, b) => a - b), saison: null, episode: null };
      else modifs = { saisons_vues: toutes.filter(x => x < +k), saison: +k, episode: 1 };
      if (modifs.saison) { if (mien.statut !== 'en_cours') modifs.statut = 'en_cours'; }
      else if (modifs.saisons_vues.length === toutes.length && ['en_cours', 'a_voir'].includes(mien.statut)) {
        modifs.statut = 'vu'; modifs.date_vue = mien.date_vue || aujourdhui();
      }
      rafraichir(modifs);
    } else if (e.target.closest('[data-ep]')) {
      const ep = $('#episode');
      ep.value = (parseInt(ep.value) || 0) + +e.target.closest('[data-ep]').dataset.ep;
      ep.dispatchEvent(new Event('change'));
    } else if (e.target.closest('#retirer')) {
      const b = e.target.closest('#retirer');
      if (!b.dataset.confirme) { b.dataset.confirme = '1'; b.classList.add('confirme'); b.insertAdjacentText('beforeend', ' Retirer ?'); setTimeout(() => { if (b.isConnected) { delete b.dataset.confirme; b.classList.remove('confirme'); b.innerHTML = '<svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><path d="M9 3h6l1 2h4v2H4V5h4zM6 9h12l-1 12H7z" fill="currentColor"/></svg>'; } }, 4000); return; }
      try {
        await DB.supprimer(mien.id);
        S.items = S.items.filter(x => x.id !== mien.id);
        ecrire('vt_cache_' + S.user.id, S.items);
        toast('Retiré de ta liste');
        panneauAvis(type, id, d);
      } catch (err) { toast('Suppression impossible : ' + err.message, true); }
    }
  };
  $('#f-personne').onsubmit = e => {
    e.preventDefault();
    const p = e.target.p.value.trim();
    if (p && !avec.includes(p)) rafraichir({ vu_avec: [...avec, p] });
  };
  $('#date-vue').onchange = e => sauver({ date_vue: e.target.value || null });
  if ($('#episode')) $('#episode').onchange = e => {
    const v = Math.min(Math.max(parseInt(e.target.value) || 1, 1), maxEpisode(courante));
    e.target.value = v;
    sauver({ episode: v });
  };
  const com = $('#commentaire');
  const sauverCom = debounce(() => sauver({ commentaire: com.value.trim() || null }), 900);
  com.oninput = () => { $('#etat-save').textContent = '…'; sauverCom(); };
}

const saisonsDe = d => (d.seasons || []).filter(s => s.season_number > 0 && s.episode_count > 0);

// ---------- Vue : statistiques ----------
function barres(paires, unite) {
  const max = Math.max(1, ...paires.map(p => p[1]));
  return `<div class="barres">${paires.map(([nom, n]) => `
    <div class="barre" title="${esc(nom)} : ${pluriel(n, unite)}">
      <span class="barre-nom">${esc(nom)}</span>
      <span class="barre-piste"><span class="barre-val" style="width:${(n / max) * 100}%"></span></span>
      <span class="barre-n">${n}</span>
    </div>`).join('')}</div>`;
}

function vueStats() {
  const I = S.items;
  const films = I.filter(i => i.type === 'movie' && i.statut === 'vu');
  const series = I.filter(i => i.type === 'tv' && ['vu', 'en_cours', 'a_jour'].includes(i.statut));
  const aVoir = I.filter(i => i.statut === 'a_voir').length;
  const minutes = films.reduce((s, i) => s + (i.duree || 0), 0);
  const saisons = series.reduce((s, i) => s + (i.saisons_vues || []).length, 0);
  const vus = I.filter(i => i.statut !== 'a_voir');
  const coeurs = I.filter(i => i.coup_de_coeur).length;
  const notes = vus.filter(i => i.note);
  const moy = notes.length ? (notes.reduce((s, i) => s + i.note, 0) / notes.length).toFixed(1).replace('.', ',') : '–';

  const compter = cles => { const m = new Map(); cles.forEach(k => m.set(k, (m.get(k) || 0) + 1)); return [...m]; };
  const genres = compter(vus.flatMap(genresDe)).sort((a, b) => b[1] - a[1]).slice(0, 10);
  const annees = compter(vus.filter(i => i.date_vue).map(i => i.date_vue.slice(0, 4))).sort((a, b) => b[0].localeCompare(a[0])).slice(0, 8);
  const avec = compter(vus.flatMap(i => i.vu_avec || [])).sort((a, b) => b[1] - a[1]).slice(0, 10);
  const repNotes = [3, 2, 1].map(n => ['★'.repeat(n), notes.filter(i => i.note === n).length]);

  vue().innerHTML = `<h1 class="titre-page">Mes statistiques</h1>
    <div class="tuiles">
      <div class="tuile"><b>${films.length}</b><span>films vus</span></div>
      <div class="tuile"><b>${series.length}</b><span>séries vues ou en cours</span></div>
      <div class="tuile"><b>${Math.round(minutes / 60)} h</b><span>de films</span></div>
      <div class="tuile"><b>${saisons}</b><span>saisons vues</span></div>
      <div class="tuile"><b>${moy}</b><span>note moyenne / ${NOTE_MAX}</span></div>
      <div class="tuile"><b>${coeurs}</b><span>coups de cœur</span></div>
      ${I.some(i => i.au_cine) ? `<div class="tuile"><b>${I.filter(i => i.au_cine).length}</b><span>vus au cinéma</span></div>` : ''}
      <div class="tuile"><b>${aVoir}</b><span>à voir</span></div>
    </div>
    ${genres.length ? `<section class="bloc"><h2>Genres les plus vus</h2>${barres(genres, 'titre')}</section>` : ''}
    ${annees.length ? `<section class="bloc"><h2>Titres vus par année</h2>${barres(annees, 'titre')}</section>` : ''}
    ${avec.length ? `<section class="bloc"><h2>Vu avec</h2>${barres(avec, 'titre')}</section>` : ''}
    ${notes.length ? `<section class="bloc"><h2>Mes notes</h2>${barres(repNotes, 'titre')}</section>` : ''}
    ${!vus.length ? '<p class="vide">Les statistiques apparaîtront dès que tu auras marqué des titres comme vus.</p>' : ''}`;
}

// ---------- Vue : profil ----------
const theme = () => document.documentElement.dataset.theme === 'clair' ? 'clair' : 'sombre';
function appliquerTheme(t) {
  if (t === 'clair') document.documentElement.dataset.theme = 'clair'; else delete document.documentElement.dataset.theme;
  try { localStorage.setItem('vt_theme', t); } catch { /* stockage indisponible */ }
  $('meta[name=theme-color]').content = t === 'clair' ? '#ffffff' : '#0b1220';
}
if (theme() === 'clair') appliquerTheme('clair');
let invitationInstall = null;
window.addEventListener('beforeinstallprompt', e => { e.preventDefault(); invitationInstall = e; });

function vueProfil() {
  const u = S.user;
  const ios = /iphone|ipad|ipod/i.test(navigator.userAgent);
  const installee = matchMedia('(display-mode: standalone)').matches || navigator.standalone;
  vue().innerHTML = `<h1 class="titre-page">Profil</h1>
    <section class="bloc">
      <p><b>${esc(u.user_metadata?.pseudo || 'Sans pseudo')}</b>${u.email ? `<br><span class="discret">${esc(u.email)}</span>` : ''}</p>
      <p class="discret">${pluriel(S.items.length, 'titre')} dans ta liste.${MODE_LOCAL ? ' Mode local : la liste est enregistrée dans ce navigateur uniquement.' : ''}</p>
      ${MODE_LOCAL ? '' : '<button class="btn" id="deconnexion">Se déconnecter</button>'}
    </section>
    ${installee ? '' : `<section class="bloc"><h2>Installer l'application</h2>
      ${ios ? '<p>Sur iPhone : touche le bouton <b>Partager</b> de Safari, puis <b>« Sur l\'écran d\'accueil »</b>.</p>'
            : `<p>Sur Android : menu ⋮ de Chrome, puis <b>« Ajouter à l'écran d'accueil »</b> ou <b>« Installer l'application »</b>.</p>
               <button class="btn primaire" id="installer" ${invitationInstall ? '' : 'hidden'}>Installer maintenant</button>`}</section>`}
    <section class="bloc"><h2>Apparence</h2>
      <div class="segment choix-theme">${[['sombre', '🌙 Sombre'], ['clair', '☀️ Clair']].map(([k, v]) =>
        `<button data-theme-choix="${k}" class="${theme() === k ? 'actif' : ''}">${v}</button>`).join('')}</div>
    </section>
    <section class="bloc"><h2>Sauvegarde</h2>
      <p class="discret">Exporte ta liste dans un fichier, ou importe un fichier : une sauvegarde KlapList (.json) ou un export MyfliX (.csv). Les titres déjà présents sont mis à jour, rien n'est supprimé.</p>
      <div class="actions"><button class="btn" id="exporter">Exporter (.json)</button>
      <label class="btn">Importer…<input type="file" id="importer" accept=".json,.csv,application/json,text/csv" hidden></label></div>
      <p id="etat-import" class="discret"></p>
    </section>
    <p class="discret centre">Données et affiches : <a href="https://www.themoviedb.org" target="_blank" rel="noopener">TMDB</a>. Cette application utilise l'API TMDB sans être approuvée ni certifiée par TMDB.</p>`;

  $('#deconnexion') && ($('#deconnexion').onclick = () => sb.auth.signOut());
  $('#installer') && ($('#installer').onclick = async () => { await invitationInstall.prompt(); invitationInstall = null; vueProfil(); });
  $$('[data-theme-choix]').forEach(btn => btn.onclick = () => { appliquerTheme(btn.dataset.themeChoix); vueProfil(); });
  $('#exporter').onclick = () => {
    const blob = new Blob([JSON.stringify(S.items.map(({ id, user_id, ...r }) => r), null, 1)], { type: 'application/json' });
    const a = Object.assign(document.createElement('a'), { href: URL.createObjectURL(blob), download: `klaplist_${aujourdhui()}.json` });
    a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  };
  $('#importer').onchange = async e => {
    const fichier = e.target.files[0];
    if (!fichier) return;
    const etat = $('#etat-import');
    e.target.disabled = true;
    try {
      const texte = await fichier.text();
      const lignes = /\.csv$/i.test(fichier.name)
        ? await lignesMyflix(texte, msg => { etat.textContent = msg; })
        : JSON.parse(texte).filter(r => r && TYPES[r.type] && Number.isInteger(r.tmdb_id) && r.titre).map(({ id, user_id, ...r }) => r);
      if (!lignes.length) throw new Error('aucun titre reconnu dans ce fichier');
      etat.textContent = 'Enregistrement…';
      majItems(await DB.enregistrer(lignes));
      toast(`${pluriel(lignes.length, 'titre')} importé${lignes.length > 1 ? 's' : ''}`);
      vueProfil();
    } catch (err) { etat.textContent = ''; toast('Import impossible : ' + err.message, true); }
    finally { e.target.disabled = false; }
  };
}

// ---------- Import d'un export MyfliX (.csv) ----------
function lireCsv(texte, sep = ';') {
  const lignes = []; let ligne = [], champ = '', guillemets = false;
  texte = texte.replace(/^﻿/, '');
  for (let i = 0; i < texte.length; i++) {
    const c = texte[i];
    if (guillemets) {
      if (c === '"') { if (texte[i + 1] === '"') { champ += '"'; i++; } else guillemets = false; }
      else champ += c;
    } else if (c === '"') guillemets = true;
    else if (c === sep) { ligne.push(champ); champ = ''; }
    else if (c === '\n') { ligne.push(champ.replace(/\r$/, '')); lignes.push(ligne); ligne = []; champ = ''; }
    else champ += c;
  }
  if (champ || ligne.length) { ligne.push(champ); lignes.push(ligne); }
  return lignes.filter(l => l.some(Boolean));
}

const dateFr = s => { const m = /^(\d{2})\/(\d{2})\/(\d{4})(?:\s+(\d{2}):(\d{2}))?/.exec(s || ''); return m ? { j: `${m[3]}-${m[2]}-${m[1]}`, h: m[4] ? `${m[4]}:${m[5]}` : '12:00' } : null; };

// Le champ « Notes » de MyfliX mélange « avec qui » (« Chouchou + Chloé ») et un commentaire libre.
function separerNotes(txt, frequents) {
  const lignes = (txt || '').split('\n').map(l => l.trim()).filter(Boolean);
  if (!lignes.length) return { vu_avec: [], commentaire: null };
  const m = /^([^:.]+?)\s*[:.]\s*(.*)$/.exec(lignes[0]);
  const tete = (m ? m[1] : lignes[0]).trim();
  const noms = tete.split(/\s*(?:\+|&|,|\bet\b)\s*/).filter(Boolean);
  const unMot = /^[A-ZÀ-Ý][\wÀ-ÿ'-]*$/;
  const sontDesNoms = noms.every(n => unMot.test(n)) && (noms.length > 1 || frequents.has(noms[0]));
  if (!sontDesNoms) return { vu_avec: [], commentaire: lignes.join('\n') };
  return { vu_avec: noms, commentaire: [m ? m[2] : '', ...lignes.slice(1)].filter(Boolean).join('\n') || null };
}

async function lignesMyflix(texte, progres) {
  const [entete, ...rows] = lireCsv(texte);
  const col = nom => entete.findIndex(h => norm(h).startsWith(norm(nom)));
  const C_ = { titre: col('Titre'), type: col('Type'), annee: col('Année'), statut: col('Statut'), note: col('Note'), coeur: col('Coup de'),
    saison: col('Saison'), episode: col('Épisode'), vu: col('Vu le'), genres: col('Genres'), notes: col('Notes'), ajout: col('Ajouté'), modif: col('Modifié'), tmdb: col('Fiche TMDB') };
  if (C_.tmdb < 0 || C_.statut < 0) throw new Error('ce fichier ne ressemble pas à un export MyfliX');
  const statuts = { 'vu': 'vu', 'en cours': 'en_cours', 'update': 'a_jour', 'a voir': 'a_voir', 'abandonne': 'abandonne' };

  // Un nom seul (« Chouchou ») n'est pris pour une personne que s'il revient souvent
  const compte = new Map();
  rows.forEach(r => { const t = (r[C_.notes] || '').split(/[\n:.]/)[0].trim(); if (t) compte.set(t, (compte.get(t) || 0) + 1); });
  const frequents = new Set([...compte].filter(([, n]) => n >= 3).map(([t]) => t));
  // On ne se met pas soi-même dans « Vu avec » (ex. le surnom du compte)
  const moi = [S.user?.user_metadata?.pseudo].filter(Boolean).map(norm);
  frequents.forEach(t => { if (moi.includes(norm(t))) frequents.delete(t); });

  const base = rows.map(r => {
    const m = /themoviedb\.org\/(movie|tv)\/(\d+)/.exec(r[C_.tmdb] || '');
    if (!m) return null;
    const type = m[1], saison = parseInt(r[C_.saison]) || null, statut = statuts[norm(r[C_.statut])] || 'vu';
    const note = parseInt(r[C_.note]);
    const vu = dateFr(r[C_.vu]), ajout = dateFr(r[C_.ajout]), modif = dateFr(r[C_.modif]);
    let saisons_vues = [];
    if (type === 'tv' && saison) {
      const jusqua = statut === 'en_cours' ? saison - 1 : statut === 'a_voir' ? 0 : saison;
      saisons_vues = Array.from({ length: Math.max(0, jusqua) }, (_, i) => i + 1);
    }
    return {
      type, tmdb_id: +m[2],
      titre: r[C_.titre], annee: parseInt(r[C_.annee]) || null,
      genres: (r[C_.genres] || '').split(',').map(g => g.trim()).filter(Boolean),
      statut, note: note >= 1 && note <= NOTE_MAX ? note : null,
      coup_de_coeur: norm(r[C_.coeur]) === 'oui',
      saison: type === 'tv' ? saison : null, episode: type === 'tv' ? parseInt(r[C_.episode]) || null : null,
      saisons_vues, date_vue: vu ? vu.j : null,
      ...(modif ? { modifie_le: new Date(`${modif.j}T${modif.h}:00`).toISOString() } : {}),
      ajoute_le: (ajout ? new Date(`${ajout.j}T${ajout.h}:00`) : new Date()).toISOString(),
      ...((o) => ({ ...o, vu_avec: o.vu_avec.filter(p => !moi.includes(norm(p))) }))(separerNotes(r[C_.notes], new Set([...frequents, ...[...compte.keys()].filter(t => moi.includes(norm(t)))]))),
    };
  }).filter(Boolean);

  // Doublons éventuels : on garde la dernière ligne
  const uniques = [...new Map(base.map(l => [l.type + l.tmdb_id, l])).values()];

  // Compléter avec TMDB (affiche, résumé, durée…) — quelques requêtes en parallèle
  let faits = 0;
  const file = [...uniques];
  const travailleur = async () => {
    for (let l; (l = file.shift());) {
      try { Object.assign(l, ligneDepuisTmdb(l.type, await tmdb(`/${l.type}/${l.tmdb_id}`))); }
      catch { /* on garde les infos du fichier */ }
      progres(`Récupération des affiches sur TMDB… ${++faits} / ${uniques.length}`);
    }
  };
  await Promise.all(Array.from({ length: 8 }, travailleur));
  return uniques.filter(l => l.titre);
}

// ---------- Connexion ----------
function ecranConnexion(mode = 'login') {
  document.body.classList.add('sans-nav');
  const titres = { login: 'Connexion', register: 'Créer un compte', forgot: 'Mot de passe oublié', reset: 'Nouveau mot de passe' };
  vue().innerHTML = `<div class="auth">
    <div class="logo-texte grand" aria-label="KlapList">Klap<i class="play" aria-hidden="true"></i><b>List</b></div>
    <p class="slogan">Garde le fil de tes films et séries</p>
    <h1>${titres[mode]}</h1>
    <form id="f-auth">
      ${mode === 'register' ? '<input class="champ" name="pseudo" placeholder="Pseudo" required autocomplete="nickname">' : ''}
      ${mode !== 'reset' ? '<input class="champ" name="email" type="email" placeholder="Adresse e-mail" required autocomplete="email">' : ''}
      ${mode !== 'forgot' ? `<input class="champ" name="mdp" type="password" placeholder="Mot de passe" required minlength="6" autocomplete="${mode === 'login' ? 'current-password' : 'new-password'}">` : ''}
      <button class="btn primaire" type="submit">${{ login: 'Se connecter', register: 'Créer mon compte', forgot: 'Recevoir un lien', reset: 'Enregistrer' }[mode]}</button>
    </form>
    <p class="liens">
      ${mode === 'login' ? '<a href="" data-mode="forgot">Mot de passe oublié ?</a><a href="" data-mode="register">Créer un compte</a>' : ''}
      ${mode === 'register' || mode === 'forgot' ? '<a href="" data-mode="login">J\'ai déjà un compte</a>' : ''}
    </p></div>`;
  $('.liens').onclick = e => { const a = e.target.closest('[data-mode]'); if (a) { e.preventDefault(); ecranConnexion(a.dataset.mode); } };
  $('#f-auth').onsubmit = async e => {
    e.preventDefault();
    const v = Object.fromEntries(new FormData(e.target));
    const bouton = e.target.querySelector('button');
    bouton.disabled = true;
    const retour = location.origin + location.pathname;
    try {
      let r;
      if (mode === 'login') r = await sb.auth.signInWithPassword({ email: v.email, password: v.mdp });
      if (mode === 'register') {
        r = await sb.auth.signUp({ email: v.email, password: v.mdp, options: { data: { pseudo: v.pseudo }, emailRedirectTo: retour } });
        if (!r.error && !r.data.session) toast('Compte créé : clique sur le lien reçu par e-mail pour l\'activer.');
      }
      if (mode === 'forgot') {
        r = await sb.auth.resetPasswordForEmail(v.email, { redirectTo: retour });
        if (!r.error) toast('Si ce compte existe, un lien vient d\'être envoyé par e-mail.');
      }
      if (mode === 'reset') {
        r = await sb.auth.updateUser({ password: v.mdp });
        if (!r.error) { S.recup = false; toast('Mot de passe modifié'); location.hash = '#/liste'; route(); }
      }
      if (r?.error) throw r.error;
    } catch (err) {
      const msg = { 'Invalid login credentials': 'E-mail ou mot de passe incorrect.', 'User already registered': 'Un compte existe déjà avec cet e-mail.',
        'Email not confirmed': 'Adresse pas encore confirmée : clique sur le lien reçu par e-mail.' }[err.message] || err.message;
      toast(msg, true);
    } finally { bouton.disabled = false; }
  };
}

// ---------- Update automatique ----------
// Une série « Vue » en entier dont une nouvelle saison a commencé à être diffusée passe en « Update »
// (une saison seulement annoncée ne compte pas) ; une série « Update » sans saison diffusée non vue repasse en « Vu ».
// Vérifié une fois par jour, en arrière-plan, sans message.
async function verifierNouvellesSaisons() {
  const cle = 'vt_verif_saisons3_' + S.user.id;
  if (lire(cle, '') === aujourdhui() || !C.TMDB_TOKEN) return;
  const candidates = S.items.filter(i => i.type === 'tv' && ['vu', 'a_jour'].includes(i.statut) && (i.saisons_vues || []).length);
  const aPasser = [], file = [...candidates];
  await Promise.all(Array.from({ length: 4 }, async () => {
    for (let i; (i = file.shift());) {
      try {
        const d = await tmdb(`/tv/${i.tmdb_id}`);
        const derniereVue = Math.max(...i.saisons_vues);
        const diffusee = d.last_episode_to_air?.season_number || 0;
        const statut = diffusee > derniereVue ? 'a_jour' : 'vu';
        if (statut !== i.statut) aPasser.push({ type: 'tv', tmdb_id: i.tmdb_id, titre: i.titre, statut, nb_saisons: d.number_of_seasons || null });
      } catch { /* série introuvable : on passe */ }
    }
  }));
  try {
    if (aPasser.length) {
      majItems(await DB.enregistrer(aPasser));
      if (!location.hash || location.hash.startsWith('#/liste')) route();
    }
    ecrire(cle, aujourdhui());
  } catch (e) { console.warn('Update automatique impossible', e); }
}

// ---------- Navigation ----------
// Remet la page à la position quittée ; rappelée par les pages qui se remplissent après coup
function restaurerDefilement() {
  if (S.aRestaurer == null) return;
  scrollTo(0, S.aRestaurer);
  if (Math.abs(scrollY - S.aRestaurer) < 2 || !S.aRestaurer) S.aRestaurer = null; // atteinte : terminé
}
if ('scrollRestoration' in history) history.scrollRestoration = 'manual';
const positions = {};
let hashCourant = '';
function route() {
  if (!S.user || S.recup) return;
  document.body.classList.remove('sans-nav');
  positions[hashCourant] = scrollY;
  hashCourant = location.hash || '#/liste';
  const [, page = 'liste', a, b] = hashCourant.split('/');
  $$('.nav a').forEach(x => x.classList.toggle('actif', x.dataset.page === page));
  vue().onclick = null;
  $('#entete-filtres').innerHTML = ''; // chaque page remet ses propres filtres
  $('#entete-filtres').onclick = null;
  document.body.classList.remove('filtres-ouverts');
  S.jeton = null;
  S.chercher = null;
  if (!['rechercher', 'ajouter', 'titre'].includes(page)) { S.dec.q = ''; $('#recherche').value = ''; }
  switch (page) {
    case 'rechercher': vueRecherche(); break;
    case 'ajouter': vueRecherche(true); break;
    case 'tendances': vueTendances(); break;
    case 'sorties': vueSorties(); break;
    case 'titre': vueTitre(a, +b); break;
    case 'stats': vueStats(); break;
    case 'profil': vueProfil(); break;
    default: vueListe();
  }
  S.aRestaurer = page === 'titre' ? 0 : positions[hashCourant] || 0;
  restaurerDefilement();
}

// Recherche vocale (reconnaissance vocale du navigateur : Chrome Android, Safari iPhone…)
function activerMicro(rech) {
  const Reco = window.SpeechRecognition || window.webkitSpeechRecognition;
  const btn = $('#btn-micro');
  if (!Reco) return;
  btn.hidden = false;
  btn.parentElement.classList.add('avec-micro');
  const indication = rech.placeholder;
  let reco = null;
  const fin = () => { reco = null; btn.classList.remove('ecoute'); rech.placeholder = indication; };
  btn.onclick = () => {
    if (reco) { reco.stop(); return; }
    reco = new Reco();
    reco.lang = 'fr-FR';
    reco.interimResults = true;
    reco.onresult = e => {
      rech.value = Array.from(e.results, r => r[0].transcript).join('').trim();
      rech.dispatchEvent(new Event('input'));
    };
    reco.onerror = e => {
      if (e.error === 'not-allowed' || e.error === 'service-not-allowed') toast('Autorise le micro pour KlapList dans les réglages du téléphone.', true);
      else if (e.error === 'no-speech') toast("Je n'ai rien entendu, réessaie.");
      else if (e.error !== 'aborted') toast('Recherche vocale impossible (' + e.error + ').', true);
    };
    reco.onend = fin;
    btn.classList.add('ecoute');
    rech.placeholder = "Je t'écoute…";
    try { reco.start(); } catch (e) { fin(); }
  };
}

async function demarrer() {
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
  window.addEventListener('hashchange', route);
  // Hauteur réelle de l'en-tête (pour les barres qui restent collées dessous)
  const entete = $('.entete');
  new ResizeObserver(() => document.documentElement.style.setProperty('--entete-h', entete.offsetHeight + 'px')).observe(entete);
  // Recherche TMDB directement dans l'en-tête
  const rech = $('#recherche');
  rech.addEventListener('input', () => {
    S.dec.q = rech.value;
    if (!location.hash.startsWith('#/rechercher')) location.hash = '#/rechercher'; else S.chercher?.();
  });
  activerMicro(rech);
  // Le logo ramène à l'accueil, onglet « Tout »
  $('.logo').addEventListener('click', () => {
    Object.assign(S.f, { statut: 'tous', type: 'tous', genre: '', note: 0, avec: '', cine: false, tri: 'titre' });
    sauverFiltres();
    if (location.hash === '#/liste') route();
  });
  if (MODE_LOCAL) {
    S.user = { id: 'local', user_metadata: { pseudo: 'Mode local' } };
    await chargerListe();
    route();
    return verifierNouvellesSaisons();
  }
  if (!sb) { vue().innerHTML = '<p class="vide">Connexion au serveur impossible. Vérifie ta connexion internet puis recharge la page.</p>'; return; }
  let pret = false;
  sb.auth.onAuthStateChange((ev, session) => {
    if (ev === 'PASSWORD_RECOVERY') { S.recup = true; S.user = session?.user || S.user; ecranConnexion('reset'); return; }
    const u = session?.user || null;
    if (pret && u?.id === S.user?.id) { if (u) S.user = u; return; }
    pret = true;
    S.user = u;
    // Pas d'appel Supabase directement dans ce rappel (recommandation de supabase-js)
    setTimeout(async () => { if (u) { await chargerListe(); route(); verifierNouvellesSaisons(); } else { S.items = []; ecranConnexion(); } });
  });
}

demarrer();
})();
