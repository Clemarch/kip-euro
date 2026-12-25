// Logique pure : lecture des nombres, conversion, gestion du taux.
// Aucun accès à la page ici, ce qui permet de tout tester (voir tests.js).

export const API_URL = 'https://open.er-api.com/v6/latest/EUR';
export const TIMEOUT_MS = 8000;

// Garde-fou contre une réponse absurde ou une faute de frappe (1 EUR vaut
// des dizaines de milliers de kips). À élargir si le kip changeait d'échelle.
export const RATE_MIN = 1000;
export const RATE_MAX = 1000000;

const PREFIX = 'kip-euro:'; // le stockage est partagé entre tous tes sites github.io
const MAX_INT = { eur: 9, lak: 12 };
const MINUTE = 60 * 1000;
const DAY = 24 * 60 * MINUTE;
const NBSP = '\u202f'; // espace fine insécable

/* ---------- Nombres ---------- */

// Transforme une saisie en forme interne : « 1 234,5 » -> « 1234.5 ».
// Renvoie '' si vide, null si le nombre est trop long (saisie à refuser).
export function normalize(raw, currency, pasted = false) {
  const s = raw.replace(/[^\d.,]/g, '');
  if (!s) return '';
  const seps = s.match(/[.,]/g) || [];
  let head = s, tail = null;

  if (seps.length) {
    const mixed = s.includes('.') && s.includes(',');
    const at = pasted && mixed
      ? Math.max(s.lastIndexOf('.'), s.lastIndexOf(','))
      : s.search(/[.,]/);
    head = s.slice(0, at).replace(/\D/g, '');
    tail = s.slice(at + 1).replace(/\D/g, '');
    const nonZero = /[1-9]/.test(head);
    // Étiquettes du type « 10.000 » ou « 10,000 » : ce sont des milliers.
    const lakThousands = currency === 'lak' && !(pasted && mixed) && nonZero && tail.length >= 3;
    const pastedThousands = pasted && !mixed && nonZero &&
      (seps.length > 1 || (tail.length === 3 && head.length <= 3));
    if (lakThousands || pastedThousands) { head += tail; tail = null; }
  }

  head = head.replace(/^0+(?=\d)/, '') || '0';
  if (head.length > MAX_INT[currency]) return null;
  return tail === null ? head : head + '.' + tail.slice(0, 2);
}

export function format(canon) {
  if (!canon) return '';
  const [int, dec] = canon.split('.');
  const grouped = int.replace(/\B(?=(\d{3})+(?!\d))/g, NBSP);
  return dec === undefined ? grouped : grouped + ',' + dec;
}

export const toNumber = (canon) => (canon ? parseFloat(canon) : null);

// Compense les imprécisions binaires (1,005 doit donner 1,01).
function round(value, decimals) {
  const f = 10 ** decimals;
  return Math.round(value * (1 + Number.EPSILON) * f) / f;
}

export const eurToLak = (eur, rate) => round(eur * rate, 0);
export const lakToEur = (lak, rate) => round(lak / rate, 2);
export const lakString = (n) => format(String(round(n, 0)));
export const eurString = (n) => format(round(n, 2).toFixed(2));
export const rateString = (n) => format(n.toFixed(2).replace(/\.00$/, ''));

/* ---------- Taux ---------- */

export const isValidRate = (r) =>
  typeof r === 'number' && Number.isFinite(r) && r >= RATE_MIN && r <= RATE_MAX;

const isTime = (t) => typeof t === 'number' && Number.isFinite(t) && t > 0;

// Renvoie { rate, updatedAt } ou null si la réponse n'est pas exploitable.
export function readResponse(data) {
  if (!data || data.result !== 'success' || data.base_code !== 'EUR') return null;
  const rate = data.rates && data.rates.LAK;
  const updatedAt = data.time_last_update_unix * 1000;
  return isValidRate(rate) && isTime(updatedAt) ? { rate, updatedAt } : null;
}

export function createRates({
  storage, fetchFn, now = Date.now, isOnline = () => true,
  timeoutMs = TIMEOUT_MS, onChange = () => {},
}) {
  const load = (key) => {
    try { return JSON.parse(storage.getItem(PREFIX + key)); } catch { return null; }
  };
  const save = (key, value) => {
    try { storage.setItem(PREFIX + key, JSON.stringify(value)); } catch { /* stockage plein ou bloqué */ }
  };

  let auto = load('auto');
  if (!auto || !isValidRate(auto.rate) || !isTime(auto.updatedAt)) auto = null;
  let manual = load('manual');
  if (!manual || !isValidRate(manual.rate) || !isTime(manual.savedAt)) manual = null;

  let check = 'pending';   // pending | ok | offline | slow | service
  let checkedAt = 0;       // dernière vérification réussie
  let pausedUntil = 0;     // le service demande 20 min de pause après un refus 429
  let current = null;      // requête en cours

  function state() {
    const isManual = !!(manual && manual.active);
    let status;
    if (isManual) status = 'manual';
    else if (current) status = 'loading';
    else if (check === 'ok') status = now() - auto.updatedAt > 3 * DAY ? 'old' : 'fresh';
    else status = check;
    return {
      status,
      busy: !!current,
      check,
      rate: isManual ? manual.rate : auto ? auto.rate : null,
      date: isManual ? manual.savedAt : auto ? auto.updatedAt : null,
      auto, manual,
    };
  }
  const changed = () => onChange(state());

  // force = true : demande explicite (bouton, démarrage, retour du réseau).
  async function refresh({ force = false } = {}) {
    if (current) {
      // iOS gèle l'app en arrière-plan : une vieille requête est abandonnée.
      if (now() - current.startedAt <= timeoutMs) return current.promise;
      current.abort.abort();
      current = null;
    }
    if (!isOnline()) { check = 'offline'; changed(); return; }
    if (!force && (now() < pausedUntil || (check === 'ok' && now() - checkedAt < MINUTE))) return;

    const job = { startedAt: now(), abort: new AbortController() };
    current = job;
    job.promise = run(job);
    changed();
    return job.promise;
  }

  async function run(job) {
    let outcome = 'offline', found = null, timedOut = false;
    const timer = setTimeout(() => { timedOut = true; job.abort.abort(); }, timeoutMs);
    try {
      const res = await fetchFn(API_URL, { signal: job.abort.signal, cache: 'no-store' });
      if (res.status === 429) pausedUntil = now() + 20 * MINUTE;
      outcome = 'service';
      if (res.ok) {
        const text = await res.text(); // le délai couvre aussi le téléchargement
        try { found = readResponse(JSON.parse(text)); } catch { /* pas du JSON */ }
      }
    } catch {
      outcome = timedOut ? 'slow' : 'offline';
    }
    clearTimeout(timer);
    if (current !== job) return; // remplacée entre-temps
    current = null;
    if (found) {
      outcome = 'ok';
      checkedAt = now();
      if (!auto || found.updatedAt >= auto.updatedAt) {
        auto = found;
        save('auto', auto);
      }
    }
    check = outcome;
    changed();
  }

  return {
    state, refresh,
    wentOffline() {
      if (current) { current.abort.abort(); current = null; }
      check = 'offline';
      changed();
    },
    setManual(rate) {
      if (!isValidRate(rate)) return false;
      manual = { rate, savedAt: now(), active: true };
      save('manual', manual);
      changed();
      return true;
    },
    useAuto() {
      if (manual) { manual = { ...manual, active: false }; save('manual', manual); }
      changed();
    },
  };
}
