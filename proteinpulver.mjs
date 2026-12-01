// Skannar proteinpulver hos de stora nätbutikerna och räknar ut protein per krona.
// Körs i GitHub Actions (skanna.yml) och skriver data/proteinpulver.json.
// Proteinhalten (g/100 g) läses från näringstabellen på varje produktsida och cachas i
// data/proteinpulver-naring.json, så att varje produktsida bara behöver hämtas en gång.
import { readFileSync, writeFileSync, existsSync, appendFileSync } from "node:fs";

const UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36";
const MAX_NYA_SIDOR = 300;   // max antal produktsidor som hämtas per körning (resten tas nästa dag)
const PAUS_MS = 400;         // paus mellan sidhämtningar per butik

const lasJson = (f, d) => { try { return existsSync(f) ? JSON.parse(readFileSync(f, "utf8")) : d; } catch { return d; } };
const cache = lasJson("data/proteinpulver-naring.json", {});
let nyaSidor = 0;
const vila = ms => new Promise(r => setTimeout(r, ms));

async function hamta(url) {
  const r = await fetch(url, { headers: { "User-Agent": UA, "Accept-Language": "sv-SE,sv;q=0.9" }, redirect: "follow" });
  if (!r.ok) throw new Error(`${r.status} ${url}`);
  return r.text();
}
const avkoda = s => String(s ?? "").replace(/&amp;/g, "&").replace(/&quot;/g, '"').replace(/&#39;|&#039;/g, "'")
  .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&nbsp;/g, " ")
  .replace(/&([aAoO])uml;/g, (_, c) => ({ a: "ä", A: "Ä", o: "ö", O: "Ö" })[c]).replace(/&aring;/g, "å").replace(/&Aring;/g, "Å")
  .replace(/&eacute;/g, "é").replace(/&ndash;/g, "–").replace(/&reg;/g, "®").replace(/&#(\d+);/g, (_, n) => String.fromCharCode(+n));
const text = html => avkoda(html.replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/gi, " ").replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ");
const ldJson = html => [...html.matchAll(/<script[^>]*application\/ld\+json[^>]*>([\s\S]*?)<\/script>/gi)]
  .flatMap(m => { try { const d = JSON.parse(m[1]); return d["@graph"] || [d]; } catch { return []; } });
const tal = s => parseFloat(String(s).replace(",", "."));

// Proteinhalt per 100 g: alla "Protein NN g" i näringstabellen (flera smaker → median).
// Värden under 40 g är per portion och räknas inte.
function proteinPer100(html) {
  const v = [...text(html).matchAll(/Protein\s+(\d{2}(?:[,.]\d+)?)\s*g/g)].map(m => tal(m[1])).filter(x => x >= 40 && x <= 100).sort((a, b) => a - b);
  return v.length ? v[Math.floor(v.length / 2)] : null;
}
function kcalPer100(html) {
  const v = [...text(html).matchAll(/(\d{3})\s*kcal/g)].map(m => +m[1]).filter(x => x >= 300 && x <= 450).sort((a, b) => a - b);
  return v.length ? v[Math.floor(v.length / 2)] : null;
}
// Förpackningsvikt i gram ur namnet: "1 kg", "750 g", "2.52kg", "2 x Whey-80 1 kg", "4x1kg".
function vikt(namn) {
  const s = String(namn).replace(/(\d),(\d)/g, "$1.$2");
  const m = s.match(/(\d+(?:\.\d+)?)\s*(kg|g)\b/i);
  if (!m) return null;
  let g = tal(m[1]) * (m[2].toLowerCase() === "kg" ? 1000 : 1);
  const x = s.match(/(?:^|\s)(\d+)\s*x\s/i);
  if (x) g *= +x[1];
  return g >= 200 && g <= 10000 ? Math.round(g) : null;
}
// Paket med annat än proteinpulver (kreatin, shaker, bars …) och provpåsar räknas inte.
const INTE_PULVER = /\+|kreatin|shaker|bar\b|bars|paket|kit|gainer|pannkak|pudding|dryck|shot|ready|rtd|gröt|smaksätt|flavour ?drops|kollagen(?!.*protein)|collagen peptides|prov|sample|testpack|mix ?& ?match|bundle/i;

function typ(namn) {
  const n = namn.toLowerCase();
  if (/clear/.test(n)) return "clear";
  if (/vegan|växt|ärt|pea|soja|soy|ris|rice|hampa|hemp|havre|oat|plant|vego/.test(n)) return "vego";
  if (/kasein|casein|nattprotein|night/.test(n)) return "kasein";
  if (/isolat|isolate|iso\b|iso-|whey-100|whey 100|zero/.test(n)) return "isolat";
  if (/vassle|whey|mjölkprotein|milk/.test(n)) return "vassle";
  if (/ägg|egg|beef|nöt/.test(n)) return "annat";
  return "vassle";
}

// Hämtar proteinhalten för en produktsida (från cachen om den redan är läst).
async function naring(url) {
  if (cache[url]) return cache[url];
  if (nyaSidor >= MAX_NYA_SIDOR) return null;
  nyaSidor++;
  try {
    const html = await hamta(url);
    await vila(PAUS_MS);
    const p = proteinPer100(html), k = kcalPer100(html);
    const g = vikt(ldJson(html).find(d => d["@type"] === "Product")?.name || "") || viktISidan(html);
    if (p) cache[url] = [p, k, g];
    return cache[url] || null;
  } catch (e) { return null; }
}
// Tyngre m.fl.: vikten står i produkttexten ("Vikt: 900 g", "Nettovikt 1 kg").
function viktISidan(html) {
  const w = html.match(/"weight":(\d+(?:\.\d+)?),"weightUnit":"(kg|g)"/);
  if (w) return vikt(w[1] + " " + w[2]);
  const t = text(html);
  const m = t.match(/(?:netto)?vikt:?\s*(\d+(?:[,.]\d+)?)\s*(kg|g)\b/i) || t.match(/(?:påse|burk|förpackning) (?:om|på|med) (\d+(?:[,.]\d+)?)\s*(kg|g)\b/i);
  return m ? vikt(m[1] + " " + m[2]) : null;
}

// ---------- Butikerna ----------

// Gymgrossisten och Bodystore (samma plattform): kategorisidan listar alla pulver med namn och pris.
async function sfcc(butik, bas, kategori) {
  const html = await hamta(bas + kategori + "?sz=400");
  const varor = [], sedda = new Set();
  const block = html.split(/<div class="product-item /).slice(1);
  for (const b of block) {
    const t = b.match(/data-tracking-product-tile="([^"]+)"/);
    const href = b.match(/href="(\/[^"]+\.html)"/);
    if (!t || !href) continue;
    let d; try { d = JSON.parse(avkoda(t[1]))[0]; } catch { continue; }
    const url = bas + href[1];
    if (sedda.has(url)) continue; sedda.add(url);
    const namn = avkoda(d.name);
    if (INTE_PULVER.test(namn)) continue;
    const ord = b.match(/class="[^"]*(?:price-standard|strike-through|list)[^"]*"[^>]*>\s*(?:<[^>]+>\s*)*([\d\s]+[,.]\d{2})/);
    varor.push({ v: namn, m: d.brand || null, b: butik, p: tal(d.price), o: ord ? tal(ord[1].replace(/\s/g, "")) : null, g: vikt(namn), u: url });
  }
  return varor;
}

// MyProtein: kategorisidan har en lista med produkter, varje produktsida alla storlekar och smaker.
async function myprotein() {
  const bas = "https://www.myprotein.se";
  const html = await hamta(bas + "/c/nutrition/protein/");
  const lista = ldJson(html).find(d => d["@type"] === "ItemList")?.itemListElement || [];
  const urlar = [...new Set(lista.map(x => x["@id"] || x.url || x.item?.["@id"]).filter(Boolean))].map(u => u.startsWith("http") ? u : bas + u);
  const varor = [];
  for (const url of urlar) {
    let sida; try { sida = await hamta(url); } catch { continue; }
    await vila(PAUS_MS);
    const grupp = ldJson(sida).find(d => d["@type"] === "ProductGroup");
    if (!grupp || INTE_PULVER.test(grupp.name)) continue;
    const p100 = proteinPer100(sida), k100 = kcalPer100(sida);
    if (p100) cache[url] = [p100, k100, null];
    // Billigaste kilopriset per förpackningsstorlek
    const perStorlek = {};
    for (const v of grupp.hasVariant || []) {
      if (INTE_PULVER.test(v.name)) continue;
      const g = vikt(v.name), p = tal(v.offers?.price);
      if (!g || !p) continue;
      const o = (v.offers?.priceSpecification || []).find(s => /Strikethrough/.test(s.priceType))?.price;
      if (!perStorlek[g] || p < perStorlek[g].p) perStorlek[g] = { p, o: o ? tal(o) : null };
    }
    for (const [g, { p, o }] of Object.entries(perStorlek)) {
      varor.push({ v: `${grupp.name.replace(/^Myprotein\s+/i, "")} ${+g >= 1000 ? String(g / 1000).replace(".", ",") + " kg" : g + " g"}`,
        m: "Myprotein", b: "MyProtein", p, o: o && o > p ? o : null, g: +g, u: url });
    }
  }
  return varor;
}

// Bodylab och Tyngre: produktlänkar från kategorisidan, pris och namn från varje produktsida.
async function produktsidor(butik, bas, kategori, lankar) {
  const html = await hamta(bas + kategori);
  const urlar = [...new Set(lankar(html))].map(u => u.startsWith("http") ? u : bas + u);
  const varor = [];
  for (const url of urlar) {
    let sida; try { sida = await hamta(url); } catch { continue; }
    await vila(PAUS_MS);
    const d = ldJson(sida).find(x => x["@type"] === "Product");
    if (!d) continue;
    const namn = avkoda(d.name);
    if (INTE_PULVER.test(namn)) continue;
    const erb = Array.isArray(d.offers) ? d.offers[0] : d.offers;
    const p = tal(erb?.price ?? erb?.lowPrice);
    const o = (erb?.priceSpecification || []).find?.(s => /Strikethrough/.test(s.priceType))?.price;
    const p100 = proteinPer100(sida), k100 = kcalPer100(sida), g = vikt(namn) || viktISidan(sida);
    if (p100) cache[url] = [p100, k100, g];
    if (p) varor.push({ v: namn, m: d.brand?.name || butik, b: butik, p, o: o && tal(o) > p ? tal(o) : null, g, u: url });
  }
  return varor;
}

const KALLOR = {
  gymgrossisten: () => sfcc("Gymgrossisten", "https://www.gymgrossisten.com", "/kosttillskott/proteinpulver"),
  bodystore: () => sfcc("Bodystore", "https://www.bodystore.com", "/traning/proteinpulver"),
  myprotein,
  bodylab: () => produktsidor("Bodylab", "https://www.bodylab.se", "/muskeluppbyggnad/proteinpulver",
    h => (ldJson(h).find(d => d["@type"] === "ItemList")?.itemListElement || []).map(x => x.url).filter(Boolean)),
  tyngre: () => produktsidor("Tyngre", "https://tyngre.se", "/kosttillskott/proteinpulver",
    h => [...h.matchAll(/href="(\/kosttillskott\/proteinpulver\/(?:vassle|kasein|clear-whey|creamy|vegan)\/[^"#?]+)"/g)].map(m => m[1])),
};

const nu = new Date();
const ut = {
  datum: nu.toLocaleDateString("sv-SE", { timeZone: "Europe/Stockholm" }),
  tid: nu.toLocaleTimeString("sv-SE", { timeZone: "Europe/Stockholm", hour: "2-digit", minute: "2-digit" }),
  butiker: {}, varor: [], fel: [],
};
const gammal = lasJson("data/proteinpulver.json", null);
const rader = [];
for (const [id, fn] of Object.entries(KALLOR)) {
  let varor = [];
  try { varor = await fn(); } catch (e) { ut.fel.push(`${id}: ${e.message.split("\n")[0]}`); }
  // Komplettera med proteinhalt (och vikt) från produktsidan.
  for (const x of varor) {
    const n = await naring(x.u);
    if (!n) continue;
    x.pr = n[0]; x.kc = n[1] || null;
    if (!x.g && n[2]) x.g = n[2];
  }
  const klara = varor.filter(x => x.p > 0 && x.g && x.pr).map(x => ({ ...x, t: typ(x.v),
    gpk: Math.round(x.pr * x.g / 100 / x.p * 100) / 100, kg: Math.round(x.p / x.g * 1000 * 10) / 10 }));
  // Om en butik inte gav något i dag: behåll gårdagens varor så att sidan inte blir tom.
  if (!klara.length && gammal?.varor) {
    const forra = gammal.varor.filter(x => x.b === (varor[0]?.b || gammal.butiker?.[id]?.namn));
    if (forra.length) { klara.push(...forra.map(x => ({ ...x, gammal: gammal.datum }))); ut.fel.push(`${id}: ingen data i dag – visar ${gammal.datum}`); }
  }
  ut.butiker[id] = { namn: klara[0]?.b || id, antal: klara.length, listade: varor.length };
  ut.varor.push(...klara);
  rader.push(`| ${id} | ${varor.length} | ${klara.length} |`);
}
ut.varor.sort((a, b) => b.gpk - a.gpk);

const tabell = ["| Butik | Listade | Med protein + vikt |", "|---|---|---|", ...rader].join("\n");
console.log(tabell, `\nNya produktsidor: ${nyaSidor}`);
if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `## Proteinpulver ${ut.datum}\n\n${tabell}\n`);
writeFileSync("data/proteinpulver-naring.json", JSON.stringify(cache));
if (ut.varor.length) writeFileSync("data/proteinpulver.json", JSON.stringify(ut));
else { console.error("Inget proteinpulver hittades – proteinpulver.json lämnas orörd."); process.exit(1); }
