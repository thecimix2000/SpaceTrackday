// Trackday VL – versione Italia (prova): raccoglie le giornate di prove libere da più organizzatori
// e scrive italia.json. Ogni fonte ha il suo lettore; se una fonte non risponde si tengono i suoi dati precedenti.
// Uso: node scripts/italia.mjs            (legge dal web e scrive italia.json)
//      node scripts/italia.mjs --dir DIR  (legge le pagine salvate in DIR, per prova)
import { readFile, writeFile } from 'node:fs/promises';

const UA = 'Mozilla/5.0 (compatible; TrackdayVL/1.0; riepilogo non ufficiale dei turni)';
const MESI = { gennaio: 1, febbraio: 2, marzo: 3, aprile: 4, maggio: 5, giugno: 6, luglio: 7, agosto: 8, settembre: 9, ottobre: 10, novembre: 11, dicembre: 12 };
const MESI3 = { gen: 1, feb: 2, mar: 3, apr: 4, mag: 5, giu: 6, lug: 7, ago: 8, set: 9, ott: 10, nov: 11, dic: 12 };

// Circuiti italiani riconosciuti: [nome mostrato, regione, parole chiave]
const CIRCUITI = [
  ['Vallelunga', 'Lazio', ['vallelunga']],
  ['Lainate', 'Lombardia', ['lainate']],
  ['Magione', 'Umbria', ['magione', "autodromo dell'umbria"]],
  ['Mugello', 'Toscana', ['mugello']],
  ['Misano', 'Emilia-Romagna', ['misano']],
  ['Imola', 'Emilia-Romagna', ['imola', 'enzo e dino ferrari']],
  ['Monza', 'Lombardia', ['monza']],
  ['Cremona', 'Lombardia', ['cremona']],
  ['Varano', 'Emilia-Romagna', ['varano', 'paletti']],
  ['Modena', 'Emilia-Romagna', ['modena circuit', 'autodromo di modena', 'marzaglia']],
  ['Franciacorta', 'Lombardia', ['franciacorta']],
  ['Tazio Nuvolari (Cervesina)', 'Lombardia', ['cervesina', 'tazio nuvolari']],
  ['Adria', 'Veneto', ['adria']],
  ['Binetto', 'Puglia', ['binetto']],
  ['Racalmuto', 'Sicilia', ['racalmuto', 'valle dei templi']],
  ['Pergusa', 'Sicilia', ['pergusa']],
  ['Vairano', 'Lombardia', ['vairano']],
  ['Castelletto', 'Lombardia', ['castelletto']],
];
function circuitOf(text) {
  const t = String(text).toLowerCase();
  for (const [name, region, keys] of CIRCUITI) if (keys.some((k) => t.includes(k))) return { circuit: name, region };
  return null;
}
const pad = (n) => String(n).padStart(2, '0');
const ymd = (y, m, d) => `${y}-${pad(m)}-${pad(d)}`;
const strip = (s) => decodeEntities(String(s).replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();
function decodeEntities(s) {
  return s.replace(/&#(\d+);/g, (_, n) => String.fromCharCode(+n)).replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCharCode(parseInt(n, 16)))
    .replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#039;|&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&nbsp;/g, ' ');
}
function euros(s) { const m = String(s).match(/(\d{1,4}(?:[.,]\d{2})?)\s*€|€\s*(\d{1,4}(?:[.,]\d{2})?)/); return m ? Math.round(parseFloat((m[1] || m[2]).replace(',', '.'))) : null; }
// Anno per date senza anno: la prima data futura (o di oggi) con quel giorno e mese.
function guessYear(m, d, today) {
  const y = +today.slice(0, 4);
  return ymd(y, m, d) >= ymd(y, +today.slice(5, 7), 1) ? y : y + 1;
}

// ---------- Fonti ----------
const SOURCES = {
  vallelunga: { org: 'ACI Vallelunga', url: 'https://motorsport.vallelunga.it/shop/' },
  magione: { org: "Autodromo dell'Umbria", url: 'https://www.autodromomagione.com/shop/' },
  promo: { org: 'Promo Racing', url: 'https://www.promoracing.it/' },
  plm: { org: 'ProveLibereMoto', url: 'https://www.proveliberemoto.it/it/12-eventi' },
  trackdays: { org: 'Track-days.it', url: 'https://track-days.it/calendario/' },
};

// Vallelunga e Lainate: stesso sistema, turni con posti (una riga per giornata, con i turni dentro).
function parseVallelunga(json, sede, kind) {
  const byDay = {};
  for (const e of json.fullDay || []) {
    const date = String(e.data || '').slice(0, 10); if (!date) continue;
    const label = String(e.htmlTitle || '').split('<br>')[0].replace(/^\d+\s*/, '').trim();
    (byDay[date] ||= []).push({ label, start: String(e.ora_inizio), end: String(e.ora_fine), price: e.prezzo, free: e.posti_liberi });
  }
  return Object.entries(byDay).map(([date, slots]) => {
    const free = slots.reduce((a, s) => a + Math.max(0, s.free), 0);
    const best = Math.max(...slots.map((s) => s.free));
    return {
      date, kind, ...circuitOf(sede), org: 'ACI Vallelunga', title: [...new Set(slots.map((s) => s.label))].map((x) => x.charAt(0) + x.slice(1).toLowerCase()).join(', '),
      price: Math.min(...slots.map((s) => s.price).filter((p) => p > 0)) || null,
      status: best <= 0 ? 'soldout' : best <= 5 ? 'few' : 'available', statusText: best <= 0 ? 'Esaurito' : `${slots.length} turni, fino a ${best} posti`,
      slots: slots.length, url: SOURCES.vallelunga.url, src: 'vallelunga',
    };
  });
}

// Magione: negozio WooCommerce, un prodotto per giornata ("13/12/2026- Prove libere ...").
function parseMagione(products) {
  const out = [];
  for (const p of products) {
    const name = decodeEntities(p.name || '');
    const m = name.match(/(\d{1,2})\/(\d{1,2})\/(\d{4})/); if (!m) continue;
    const cats = (p.categories || []).map((c) => c.name.toLowerCase());
    const both = /auto e moto/i.test(name) || (cats.includes('auto') && cats.includes('moto') && !/auto\b(?! e moto)/i.test(name.replace(/auto a turni/i, '')));
    const kinds = /\bmoto\b/i.test(name) && !/\bauto\b/i.test(name) ? ['moto'] : /auto e moto/i.test(name) ? ['auto', 'moto'] : ['auto'];
    const minor = +(p.prices?.price_range?.min_amount ?? p.prices?.price ?? 0) / 100;
    for (const kind of kinds) out.push({
      date: ymd(m[3], m[2], m[1]), kind, circuit: 'Magione', region: 'Umbria', org: SOURCES.magione.org,
      title: name.replace(/^\s*\d{1,2}\/\d{1,2}\/\d{4}\s*-\s*/, '').trim(), price: minor > 0 ? Math.round(minor) : null,
      status: p.is_in_stock === false ? 'soldout' : 'available', statusText: p.is_in_stock === false ? 'Esaurito' : 'In vendita',
      url: p.permalink, src: 'magione', note: both ? null : null,
    });
  }
  return out;
}

// Promo Racing: calendario auto e moto, una scheda per giornata con stato "Disponibile".
function parsePromo(html, kind) {
  const out = [];
  const re = /<a href="([^"]+)" class="event__item([^"]*)"[\s\S]*?<\/a>/g; let m;
  while ((m = re.exec(html))) {
    const block = m[0], cls = m[2];
    const ym = cls.match(/mnt(\d{4})(\d{2})/); const day = block.match(/event__date">\s*(\d{1,2})/);
    if (!ym || !day) continue;
    const place = strip((block.match(/class="event__place">([\s\S]*?)<\/p>/) || [])[1] || '');
    const where = strip((block.match(/class="event__type">([\s\S]*?)<\/p>/) || [])[1] || '');
    const c = circuitOf(where); if (!c) continue; // solo circuiti italiani
    const avail = strip((block.match(/class="event__available">([\s\S]*?)<\/p>/) || [])[1] || '');
    const tbc = /confermare/i.test(block);
    const st = (cls.match(/event--([a-z-]+)/) || [])[1] || '';
    const status = /sold|full|esaurit/i.test(st + avail) ? 'soldout' : /few|last|ultimi/i.test(st + avail) ? 'few' : tbc ? 'tbc' : 'available';
    out.push({
      date: ymd(ym[1], ym[2], day[1]), kind, ...c, org: SOURCES.promo.org,
      title: sentence(place.replace(/\s*DA CONFERMARE\s*/i, '').replace(/\s*▻\s*/g, ' – ').trim()), price: null,
      status, statusText: tbc ? 'Da confermare' : avail || 'Disponibile', url: promoUrl(m[1]), src: 'promo',
    });
  }
  return out;
}

// ProveLibereMoto: negozio con un prodotto per evento, la data è nel titolo ("20 MARZO 2027 MAGIONE ...").
function parsePlm(html, today) {
  const out = [];
  const arts = html.match(/<article\s+class="product-miniature[\s\S]*?<\/article>/g) || [];
  for (const a of arts) {
    const title = decodeEntities((a.match(/Anteprima rapida ([^"]+)"/) || [])[1] || '');
    const href = (a.match(/href="(https:\/\/www\.proveliberemoto\.it\/[^"#]+)/) || [])[1];
    const c = circuitOf(title); if (!c || !href) continue;
    const d = title.match(/^((?:\d{1,2}[-–\s]+)*\d{1,2})\s+([A-Za-z]+)(?:\s+(\d{4}))?/);
    if (!d || !MESI[d[2].toLowerCase()]) continue;
    const days = d[1].split(/[-–\s]+/).filter(Boolean).map(Number), mon = MESI[d[2].toLowerCase()];
    const y = d[3] ? +d[3] : guessYear(mon, days[0], today);
    const priceBlock = (a.match(/product-miniature__prices[\s\S]*?<\/div>\s*<\/div>/) || [''])[0];
    const prices = (strip(priceBlock).match(/\d{1,4},\d{2}\s*€/g) || []).map(euros);
    const org = (title.match(/MOTO\s+(.+?)\s+TRACK DAYS?/i) || [])[1];
    const soldout = /esaurit|sold.?out|non disponibile/i.test(strip(a));
    out.push({
      date: ymd(y, mon, days[0]), endDate: days.length > 1 ? ymd(y, mon, days[days.length - 1]) : undefined,
      kind: 'moto', ...c, org: org ? `${titleCase(org)} (via ProveLibereMoto)` : SOURCES.plm.org,
      title: days.length > 1 ? `${days.length} giornate` : 'Giornata in pista', price: prices.length ? Math.min(...prices) : null,
      status: soldout ? 'soldout' : 'available', statusText: soldout ? 'Esaurito' : 'In vendita', url: href, src: 'plm',
    });
  }
  return out;
}
function promoUrl(h) { const m = h.match(/\/it\/calendario\/(?:auto|moto)\.\d+\/[a-z0-9-]*/i); return 'https://www.promoracing.it' + (m ? m[0] : '/it/calendario/'); }
function sentence(s) { const t = s.toLowerCase().replace(/\bgt\b/g, 'GT').replace(/\btur\b/g, 'TUR').replace(/\bproto\b/g, 'Proto'); return t.charAt(0).toUpperCase() + t.slice(1); }
function titleCase(s) { return s.toLowerCase().replace(/(^|[\s&-])([a-zà-ù])/g, (x, a, b) => a + b.toUpperCase()).replace(/\bMes\b/, 'MES').replace(/\bR&b\b/i, 'R&B'); }
function plmPages(html) { return Math.max(1, ...((html.match(/[?&]page=(\d+)/g) || []).map((x) => +x.split('=')[1]))); }

// Track-days.it: elenco per mese ("DICEMBRE 2026" poi "sabato 19" + titolo con link).
function parseTrackdays(html) {
  const out = [];
  const i = html.indexOf('CALENDARIO PROVE LIBERE'); const s = i > 0 ? html.slice(i) : html;
  const tokens = s.split(/(?=<div class="e-add-accordion-title"|<li class="e-add-item)/);
  let y = null, mon = null;
  for (const t of tokens) {
    const txt = strip(t);
    const mh = txt.match(/^(gennaio|febbraio|marzo|aprile|maggio|giugno|luglio|agosto|settembre|ottobre|novembre|dicembre)\s+(\d{4})/i);
    if (mh) { mon = MESI[mh[1].toLowerCase()]; y = +mh[2]; continue; }
    const dm = t.match(/e-add-meta-date">\s*[a-zì]+\s+(\d{1,2})/i);
    const link = t.match(/href="(https:\/\/track-days\.it\/negozio\/[^"]+)"[^>]*>([\s\S]*?)<\/a>/);
    if (!dm || !link || !mon) continue;
    const title = strip(link[2]); const c = circuitOf(title); if (!c) continue;
    out.push({ date: ymd(y, mon, dm[1]), kind: /moto/i.test(title) ? 'moto' : 'auto', ...c, org: SOURCES.trackdays.org, title: title.replace(/ all'.*$/, ''), price: null, status: 'available', statusText: 'In vendita', url: link[1], src: 'trackdays' });
  }
  return out;
}

// ---------- Lettura ----------
async function get(url, opts = {}) {
  const res = await fetch(url, { ...opts, headers: { 'User-Agent': UA, ...(opts.headers || {}) }, signal: AbortSignal.timeout(40000) });
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
  return res;
}
async function vlJson(sede) {
  const day = 864e5, iso = (d) => d.toISOString().slice(0, 10) + 'T00:00:00+01:00';
  const res = await get('https://motorsport.vallelunga.it/wp-admin/admin-ajax.php', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ action: 'motorsportCalendar', sede_id: String(sede), start: iso(new Date(Date.now() - 2 * day)), end: iso(new Date(Date.now() + 425 * day)) }) });
  return res.json();
}

async function collect(today, dir) {
  const file = (n) => readFile(`${dir}/${n}`, 'utf8');
  const html = async (n, url) => dir ? file(n) : (await get(url)).text();
  const tasks = {
    vallelunga: async () => dir ? [] : [...parseVallelunga(await vlJson(4), 'vallelunga', 'auto'), ...parseVallelunga(await vlJson(3), 'vallelunga', 'moto')],
    lainate: async () => parseVallelunga(dir ? JSON.parse(await file('lainate.json')) : await vlJson(5), 'lainate', 'auto'),
    magione: async () => parseMagione(JSON.parse(await html('magione_store.json', 'https://www.autodromomagione.com/wp-json/wc/store/v1/products?per_page=100'))),
    promo: async () => [...parsePromo(await html('promo_auto.html', 'https://www.promoracing.it/it/calendario/auto'), 'auto'), ...parsePromo(await html('promo_moto.html', 'https://www.promoracing.it/it/calendario/moto'), 'moto')],
    plm: async () => {
      const first = await html('plm_eventi.html', 'https://www.proveliberemoto.it/it/12-eventi');
      const pages = [first];
      for (let p = 2; p <= Math.min(plmPages(first), 8); p++) pages.push(await html(`plm_eventi_p${p}.html`, `https://www.proveliberemoto.it/it/12-eventi?page=${p}`).catch(() => ''));
      return pages.flatMap((h) => parsePlm(h, today));
    },
    trackdays: async () => parseTrackdays(await html('trackdays.html', 'https://track-days.it/calendario/')),
  };
  const results = {}, errors = {};
  await Promise.all(Object.entries(tasks).map(async ([k, fn]) => { try { results[k] = await fn(); } catch (e) { errors[k] = String(e.message || e); } }));
  return { results, errors };
}

const args = process.argv.slice(2);
const dir = args.includes('--dir') ? args[args.indexOf('--dir') + 1] : null;
const outFile = args.includes('--out') ? args[args.indexOf('--out') + 1] : 'italia.json';
const today = new Date().toISOString().slice(0, 10);
const { results, errors } = await collect(today, dir);
let prev = {}; try { prev = JSON.parse(await readFile(outFile, 'utf8')); } catch {}
const bySrc = {};
for (const k of Object.keys({ ...results, ...errors })) {
  bySrc[k] = results[k] ?? (prev.events || []).filter((e) => (e.src === k || (k === 'lainate' && e.circuit === 'Lainate'))); // fonte giù: tieni i dati precedenti
}
const seen = new Set();
const events = Object.values(bySrc).flat()
  .filter((e) => (e.endDate || e.date) >= today)
  .filter((e) => { const k = [e.date, e.kind, e.circuit, e.org, e.title].join('|'); if (seen.has(k)) return false; seen.add(k); return true; })
  .sort((a, b) => a.date.localeCompare(b.date) || a.circuit.localeCompare(b.circuit));
const sources = Object.fromEntries(Object.keys(bySrc).map((k) => [k, { ok: !errors[k], count: bySrc[k].filter((e) => (e.endDate || e.date) >= today).length, error: errors[k] || undefined }]));
await writeFile(outFile, JSON.stringify({ updated: new Date().toISOString(), sources, events }, null, 0) + '\n');
console.log(Object.entries(sources).map(([k, v]) => `${k}: ${v.ok ? v.count : 'ERRORE ' + v.error}`).join('\n'));
