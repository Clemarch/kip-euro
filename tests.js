// S'ouvre dans un navigateur (tests.html) ou se lance avec : node tests.js
import {
  normalize, format, toNumber, eurToLak, lakToEur, lakString, eurString,
  readResponse, createRates,
} from './core.js';

const tests = [];
const test = (name, fn) => tests.push([name, fn]);
const plain = (s) => s.replace(/\u202f/g, ' ');
function same(actual, expected) {
  const a = JSON.stringify(actual), e = JSON.stringify(expected);
  if (a !== e) throw new Error(`attendu ${e}, obtenu ${a}`);
}

const T0 = Date.UTC(2026, 11, 24, 0, 2);
const HOUR = 3600e3;
const answer = (LAK, at = T0, extra = {}) => ({
  result: 'success', base_code: 'EUR', time_last_update_unix: at / 1000, rates: { EUR: 1, LAK }, ...extra,
});
const reply = (body, status = 200) => async () => ({
  ok: status === 200, status, text: async () => (typeof body === 'string' ? body : JSON.stringify(body)),
});
const noNetwork = async () => { throw new TypeError('Load failed'); };
function memory(initial = {}) {
  const m = new Map(Object.entries(initial));
  return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, v) };
}
function setup(fetchFn, storage = memory(), options = {}) {
  const env = { fetchFn, time: T0 + HOUR, online: true, storage, calls: 0 };
  env.rates = createRates({
    storage, now: () => env.time, isOnline: () => env.online,
    fetchFn: (...a) => { env.calls++; return env.fetchFn(...a); }, ...options,
  });
  return env;
}

/* Conversion */
test('Conversion : EUR vers LAK, arrondi à l’unité', () => {
  same(eurToLak(1, 24038.892548), 24039);
  same(eurToLak(12.5, 24000), 300000);
});
test('Conversion : LAK vers EUR, 2 décimales', () => {
  same(lakToEur(10000, 24000), 0.42);
  same(lakToEur(500000, 25000), 20);
  same(lakToEur(1005, 1000), 1.01);
});
test('Affichage : milliers séparés, virgule décimale', () => {
  same(plain(lakString(1234567)), '1 234 567');
  same(plain(eurString(1234.5)), '1 234,50');
  same(plain(format('1000.')), '1 000,');
});
test('Saisie : virgule et point sont équivalents', () => {
  same(toNumber(normalize('12,5', 'eur')), 12.5);
  same(toNumber(normalize('12.5', 'eur')), 12.5);
  same(normalize(',5', 'eur'), '0.5');
  same(normalize('1,2,3', 'eur'), '1.23');
  same(normalize('1,239', 'eur'), '1.23');
  same(normalize('007', 'eur'), '7');
});
test('Saisie : « 10.000 » kips veut dire dix mille', () => {
  same(normalize('10.000', 'lak'), '10000');
  same(normalize('10,000', 'lak'), '10000');
  same(normalize('10000,5', 'lak'), '10000.5');
});
test('Saisie : nombres collés', () => {
  same(normalize('1.234,56', 'eur', true), '1234.56');
  same(normalize('1,234.56 €', 'eur', true), '1234.56');
  same(normalize('1.500.000', 'lak', true), '1500000');
  same(normalize('₭ 50,000', 'lak', true), '50000');
  same(normalize('1,234.50', 'lak', true), '1234.50');
});
test('Saisie : vide, lettres, nombre trop long', () => {
  same(normalize('', 'eur'), '');
  same(normalize('abc', 'eur'), '');
  same(normalize('1234567890', 'eur'), null);
  same(toNumber(''), null);
});

/* Taux automatique */
test('Réponse du service : seules les réponses valides passent', () => {
  same(readResponse(answer(24000)), { rate: 24000, updatedAt: T0 });
  for (const bad of [null, {}, answer('24000'), answer(0), answer(-5), answer(null), answer(1.07),
    answer(24000, NaN), answer(24000, T0, { result: 'error' }), answer(24000, T0, { base_code: 'USD' }),
    { result: 'success', base_code: 'EUR', time_last_update_unix: 1 }]) same(readResponse(bad), null);
});
test('Taux enregistré affiché aussitôt, puis actualisé', async () => {
  const storage = memory();
  await setup(reply(answer(23000)), storage).rates.refresh();
  const env = setup(reply(answer(24000, T0 + HOUR)), storage);
  same(env.rates.state().rate, 23000);
  const job = env.rates.refresh();
  same([env.rates.state().rate, env.rates.state().status], [23000, 'loading']);
  await job;
  same([env.rates.state().rate, env.rates.state().status, env.rates.state().date], [24000, 'fresh', T0 + HOUR]);
});
test('Réponse invalide : l’ancien taux est conservé', async () => {
  const env = setup(reply(answer(23000)));
  await env.rates.refresh();
  for (const bad of [reply(answer(0)), reply('<html>Portail Wi-Fi</html>'), reply('', 500)]) {
    env.fetchFn = bad;
    await env.rates.refresh({ force: true });
    same([env.rates.state().rate, env.rates.state().status], [23000, 'service']);
  }
});
test('Réseau lent : abandon après le délai', async () => {
  const slow = (url, { signal }) => new Promise((_, no) => signal.addEventListener('abort', () => no(new Error('abort'))));
  const env = setup(slow, memory(), { timeoutMs: 20 });
  await env.rates.refresh();
  same([env.rates.state().status, env.rates.state().rate], ['slow', null]);
});
test('Retours répétés dans l’app : pas de demandes en rafale', async () => {
  const env = setup(reply(answer(24000)));
  await env.rates.refresh();
  await env.rates.refresh();
  same(env.calls, 1);
  env.time += 2 * 60e3;
  await env.rates.refresh();
  same(env.calls, 2);
  await env.rates.refresh({ force: true });
  same(env.calls, 3);
});
test('Service saturé (429) : pause automatique de 20 minutes', async () => {
  const env = setup(reply('', 429));
  await env.rates.refresh();
  env.time += 5 * 60e3;
  await env.rates.refresh();
  same(env.calls, 1);
  env.time += 16 * 60e3;
  await env.rates.refresh();
  same(env.calls, 2);
});
test('Requête figée en arrière-plan : une nouvelle prend le relais', async () => {
  const env = setup(() => new Promise(() => {}));
  env.rates.refresh();
  env.time += HOUR;
  env.fetchFn = reply(answer(24000));
  await env.rates.refresh();
  same([env.rates.state().rate, env.rates.state().status], [24000, 'fresh']);
});
test('Taux de plus de 3 jours signalé comme ancien', async () => {
  const env = setup(reply(answer(24000)));
  env.time = T0 + 96 * HOUR;
  await env.rates.refresh();
  same(env.rates.state().status, 'old');
});

/* Hors connexion */
test('Hors connexion : dernier taux gardé et signalé', async () => {
  const storage = memory();
  await setup(reply(answer(24000)), storage).rates.refresh();
  const env = setup(noNetwork, storage);
  await env.rates.refresh();
  same([env.rates.state().rate, env.rates.state().status, env.rates.state().date], [24000, 'offline', T0]);
  env.online = false;
  await env.rates.refresh({ force: true });
  same(env.calls, 1);
  env.online = true;
  env.fetchFn = reply(answer(24100, T0 + HOUR));
  await env.rates.refresh({ force: true });
  same([env.rates.state().rate, env.rates.state().status], [24100, 'fresh']);
});
test('Premier lancement sans réseau : aucun taux inventé', async () => {
  const env = setup(noNetwork);
  await env.rates.refresh();
  same([env.rates.state().rate, env.rates.state().date, env.rates.state().status], [null, null, 'offline']);
});
test('Mémoire abîmée ou bloquée : pas de plantage', async () => {
  same(setup(noNetwork, memory({ 'kip-euro:auto': '{oups', 'kip-euro:manual': '{"rate":-1}' })).rates.state().rate, null);
  const env = setup(reply(answer(24000)), null);
  await env.rates.refresh();
  same(env.rates.state().rate, 24000);
});

/* Taux manuel */
test('Taux manuel : désactivé par défaut', () => {
  same(setup(noNetwork).rates.state().manual, null);
});
test('Taux manuel : une actualisation ne l’écrase pas', async () => {
  const env = setup(reply(answer(24000)));
  same(env.rates.setManual(25000), true);
  await env.rates.refresh({ force: true });
  same([env.rates.state().rate, env.rates.state().status], [25000, 'manual']);
  env.rates.useAuto();
  same([env.rates.state().rate, env.rates.state().status], [24000, 'fresh']);
});
test('Taux manuel : conservé après fermeture de l’app', () => {
  const storage = memory();
  setup(noNetwork, storage).rates.setManual(25000);
  const env = setup(noNetwork, storage);
  same([env.rates.state().rate, env.rates.state().status], [25000, 'manual']);
  env.rates.useAuto();
  same(setup(noNetwork, storage).rates.state().status, 'pending');
});
test('Taux manuel : valeurs absurdes refusées', () => {
  const env = setup(noNetwork);
  for (const bad of [null, 0, -1, NaN, 25, 1e9]) same(env.rates.setManual(bad), false);
  same(env.rates.state().rate, null);
});

/* Exécution */
const page = typeof document !== 'undefined';
let failed = 0;
for (const [name, fn] of tests) {
  let line = '✅ ' + name;
  try { await fn(); } catch (e) { failed++; line = `❌ ${name} : ${e.message}`; }
  if (page) document.getElementById('results').appendChild(document.createElement('li')).textContent = line;
  else console.log(line);
}
const summary = failed ? `${failed} test(s) en échec sur ${tests.length}` : `Les ${tests.length} tests sont réussis`;
if (page) document.querySelector('#summary strong').textContent = summary;
else { console.log(summary); if (failed) process.exitCode = 1; }
