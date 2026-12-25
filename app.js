import {
  normalize, format, toNumber, eurToLak, lakToEur,
  lakString, eurString, rateString, createRates,
} from './core.js';

const $ = (id) => document.getElementById(id);
const fields = { eur: $('eur'), lak: $('lak') };

/* ---------- Convertisseur ---------- */

let source = 'eur';                    // dernier champ saisi : il fait foi
const typed = { eur: '', lak: '' };    // contenu de chaque champ, forme interne
let rate = null;

function fit(input) {
  // Réduit les chiffres seulement quand le nombre ne tient plus.
  const units = [...input.value].reduce((n, c) => n + (/\d/.test(c) ? 0.62 : 0.3), 0);
  const size = Math.min(52, Math.max(24, (input.clientWidth - 6) / Math.max(units, 1)));
  input.style.fontSize = Math.floor(size) + 'px';
}

function show(cur, text) {
  if (fields[cur].value !== text) fields[cur].value = text;
  fit(fields[cur]);
}

function convert() {
  const other = source === 'eur' ? 'lak' : 'eur';
  const n = toNumber(typed[source]);
  let text = '';
  if (n !== null && rate) {
    text = source === 'eur' ? lakString(eurToLak(n, rate)) : eurString(lakToEur(n, rate));
  }
  typed[other] = normalize(text, other) || '';
  show(other, text);
}

// Reformate un champ pendant la frappe sans faire sauter le curseur.
function edit(input, cur, previous, event) {
  const type = event.inputType || '';
  const significant = (s) => s.replace(/[^\d.,]/g, '').length;
  let raw = input.value;
  let caret = input.selectionStart ?? raw.length;

  // Effacer « à travers » une espace de milliers doit retirer le chiffre voisin.
  if (type === 'deleteContentBackward' && raw.replace(/[^\d.,]/g, '') === format(previous).replace(/[^\d.,]/g, '')) {
    const before = raw.slice(0, caret).replace(/[\d.,](?=[^\d.,]*$)/, '');
    raw = before + raw.slice(caret);
    caret = before.length;
  }

  const atEnd = caret >= raw.length;
  const next = normalize(raw, cur, type.startsWith('insertFrom'));
  if (next === null) {                 // trop long : on garde l'ancien nombre
    input.value = format(previous);
    return previous;
  }
  const text = format(next);
  const wanted = significant(raw.slice(0, caret));
  input.value = text;
  let pos = text.length;
  if (!atEnd) {
    pos = 0;
    for (let seen = 0; pos < text.length && seen < wanted; pos++) if (/[\d,]/.test(text[pos])) seen++;
  }
  input.setSelectionRange(pos, pos);
  return next;
}

for (const cur of ['eur', 'lak']) {
  const input = fields[cur];
  input.addEventListener('input', (e) => {
    typed[cur] = edit(input, cur, typed[cur], e);
    source = cur;
    fit(input);
    convert();
  });
  input.addEventListener('blur', () => {
    if (source !== cur || !typed[cur].includes('.')) return;
    // Les kips n'ont pas de décimales ; « 12, » redevient « 12 ».
    typed[cur] = cur === 'lak' ? String(Math.round(toNumber(typed[cur]))) : typed[cur].replace(/\.$/, '');
    show(cur, format(typed[cur]));
    convert();
  });
}

$('clear').addEventListener('click', () => {
  typed.eur = typed.lak = '';
  show('eur', ''); show('lak', '');
  fields[source].focus();
});

for (const b of document.querySelectorAll('[data-lak]')) {
  b.addEventListener('click', () => {
    source = 'lak';
    typed.lak = b.dataset.lak;
    show('lak', format(typed.lak));
    convert();
  });
}

/* ---------- Affichage du taux ---------- */

const day = new Intl.DateTimeFormat('fr-FR', {
  day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit',
});
const LABEL = {
  fresh: 'À jour', old: 'Taux ancien', manual: 'Taux manuel', loading: 'Actualisation…',
  pending: 'Taux enregistré', offline: 'Hors connexion', slow: 'Hors connexion', service: 'Non actualisé',
};
const NOTE = {
  offline: 'Pas de réseau : dernier taux enregistré.',
  slow: 'Réseau trop lent : dernier taux enregistré.',
  service: 'Service de taux indisponible : dernier taux enregistré.',
  old: 'Le service n’a pas publié de taux plus récent.',
};
const NONE = {
  offline: 'Pas de réseau, et aucun taux encore enregistré.',
  slow: 'Réseau trop lent, et aucun taux encore enregistré.',
  service: 'Service de taux indisponible, et aucun taux encore enregistré.',
};

let refreshAsked = false; // actualisation demandée au bouton en mode manuel

function render(s) {
  const manual = s.status === 'manual';
  const missing = s.rate === null;
  document.body.dataset.status = s.status;
  $('badge').textContent = LABEL[s.status];
  $('rate').textContent = missing ? 'Aucun taux disponible' : `1 EUR = ${rateString(s.rate)} LAK`;
  $('date').textContent = missing ? '' : `${manual ? 'Saisi le' : 'Taux du'} ${day.format(s.date)}`;

  let note = '';
  if (manual && refreshAsked && !s.busy) {
    note = s.check === 'ok'
      ? 'Taux automatique actualisé. Le taux manuel reste utilisé.'
      : 'Taux automatique non actualisé. Le taux manuel reste utilisé.';
  } else if (missing) {
    note = NONE[s.status]
      ? `${NONE[s.status]} Connecte-toi une première fois à Internet, ou saisis un taux manuel dans les réglages.`
      : 'Recherche du taux du jour…';
  } else if (!manual) note = NOTE[s.status] || '';
  $('note').textContent = note;
  $('note').hidden = !note;

  $('back-auto').hidden = $('settings-auto').hidden = !manual;
  $('refresh').disabled = s.busy;
  $('refresh').classList.toggle('busy', s.busy);
  $('auto-info').textContent = s.auto
    ? `Dernier taux automatique : 1 EUR = ${rateString(s.auto.rate)} LAK (${day.format(s.auto.updatedAt)}).`
    : 'Aucun taux automatique enregistré pour l’instant.';

  if (s.rate !== rate) { rate = s.rate; convert(); }
}

let storage = null;
try { storage = window.localStorage; } catch { /* accès refusé : l'app marche sans mémoire */ }

const rates = createRates({
  storage,
  fetchFn: (url, options) => fetch(url, options),
  isOnline: () => navigator.onLine !== false,
  onChange: render,
});

function backToAuto() {
  refreshAsked = false;
  rates.useAuto();
  rates.refresh();
}
$('refresh').addEventListener('click', () => { refreshAsked = true; rates.refresh({ force: true }); });
$('back-auto').addEventListener('click', backToAuto);

/* ---------- Réglages ---------- */

const settings = $('settings');
const manualInput = $('manual-rate');
let manualTyped = '';

$('open-settings').addEventListener('click', () => {
  const { manual } = rates.state();
  manualTyped = manual ? String(manual.rate) : '';
  manualInput.value = format(manualTyped);
  $('manual-error').hidden = true;
  settings.showModal();
});
$('close-settings').addEventListener('click', () => settings.close());
settings.addEventListener('click', (e) => { if (e.target === settings) settings.close(); });
manualInput.addEventListener('input', (e) => {
  manualTyped = edit(manualInput, 'lak', manualTyped, e);
  $('manual-error').hidden = true;
});
$('manual-form').addEventListener('submit', (e) => {
  e.preventDefault();
  refreshAsked = false;
  if (rates.setManual(toNumber(manualTyped))) {
    manualInput.blur();
    settings.close();
  } else {
    $('manual-error').hidden = false;
  }
});
$('settings-auto').addEventListener('click', () => { backToAuto(); settings.close(); });

/* ---------- Démarrage et retours ---------- */

render(rates.state());          // le taux enregistré s'affiche tout de suite…
fit(fields.eur); fit(fields.lak);
rates.refresh({ force: true }); // …puis on actualise en arrière-plan

let registration = null;
function cameBack() {
  if (document.visibilityState !== 'visible') return;
  rates.refresh();
  if (registration) registration.update().catch(() => {});
}
document.addEventListener('visibilitychange', cameBack);
window.addEventListener('pageshow', (e) => { if (e.persisted) cameBack(); });
window.addEventListener('online', () => rates.refresh({ force: true }));
window.addEventListener('offline', () => rates.wentOffline());
window.addEventListener('resize', () => { fit(fields.eur); fit(fields.lak); });

/* ---------- Hors connexion et nouvelles versions ---------- */

if ('serviceWorker' in navigator) {
  const hadController = !!navigator.serviceWorker.controller;
  let reloading = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    showVersion();
    if (hadController && !reloading) { reloading = true; location.reload(); }
  });

  const offer = (worker) => {
    $('update').hidden = false;
    $('update-now').onclick = () => worker.postMessage('activate');
  };
  navigator.serviceWorker.register('./sw.js', { scope: './', updateViaCache: 'none' }).then((reg) => {
    registration = reg;
    if (reg.waiting && navigator.serviceWorker.controller) offer(reg.waiting);
    reg.addEventListener('updatefound', () => {
      const worker = reg.installing;
      worker.addEventListener('statechange', () => {
        if (worker.state === 'installed' && navigator.serviceWorker.controller) offer(worker);
      });
    });
  }).catch(() => {});
  showVersion();
}

function showVersion() {
  const { controller } = navigator.serviceWorker;
  if (!controller) return;
  const channel = new MessageChannel();
  channel.port1.onmessage = (e) => { $('version').textContent = `Version ${e.data}, prête hors connexion.`; };
  controller.postMessage('version', [channel.port2]);
}
