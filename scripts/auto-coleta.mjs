#!/usr/bin/env node
// Coletor Papagaio Store v216 (GitHub Actions, Node 20, sem dependências).
// ML: cards de Mais Vendidos/Ofertas (headers mobile) + reviews API item.
// Shopee: só Open API productOfferV2 via Worker autenticado (credencial
// nunca vai ao GitHub); quota/erro desativa Shopee na rodada e ML preenche.
// Pré-filtro antes do POST: foto http, preço>0, título e prova social.
// try/catch por item, defaults seguros, exit 0 sempre (nunca quebra selo).
const TIMEOUT_MS = 8000, META = 50, MAX = 15;
const DRY = process.argv.includes("--dry-run");
const WORKER_URL = String(process.env.WORKER_URL || "https://papagaio-store-api.icarobahia12.workers.dev").replace(/\/+$/, "");
let INGEST_TOKEN = String(process.env.INGEST_TOKEN || "");
const txt = (v) => { const s = String(v == null ? "" : v).trim(); return s || null; };
const num = (v) => { if (v == null || v === "") return null; const n = Number(String(v).replace(/\./g, "").replace(",", ".")); return Number.isFinite(n) ? n : null; };
const dec = (s) => String(s || "").replace(/&amp;/g, "&").replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">");
async function fetchT(url, op = {}) {
  const c = new AbortController(); const t = setTimeout(() => c.abort(), TIMEOUT_MS);
  try { return await fetch(url, { ...op, signal: c.signal }); } finally { clearTimeout(t); }
}
async function tokenGithub() {
  if (INGEST_TOKEN || DRY) return INGEST_TOKEN;
  const url = process.env.ACTIONS_ID_TOKEN_REQUEST_URL || "", req = process.env.ACTIONS_ID_TOKEN_REQUEST_TOKEN || "";
  if (!url || !req) return "";
  const r = await fetchT(`${url}${url.includes("?") ? "&" : "?"}audience=papagaio-store-api`, { headers: { Authorization: `Bearer ${req}` } });
  if (!r.ok) throw new Error(`OIDC ${r.status}`);
  INGEST_TOKEN = String((await r.json().catch(() => ({}))).value || "");
  return INGEST_TOKEN;
}
const cab = (extra = {}) => ({ Authorization: `Bearer ${INGEST_TOKEN}`, ...extra });

// Pré-filtro duro (espelho de preFiltroColetor no Worker).
function preFiltro(item) {
  try {
    const i = item || {}, motivos = [];
    if (!/^https?:\/\//i.test(String(i.foto || ""))) motivos.push("sem_foto_http");
    if (!(Number(i.preco) > 0)) motivos.push("sem_preco_positivo");
    if (!txt(i.nome || i.titulo)) motivos.push("sem_titulo");
    const prova = i.loja === "shopee" ? (i.vendidos != null && i.nota != null) : (i.reviews_total != null && i.nota != null);
    if (!prova) motivos.push("sem_prova_social");
    // Faixas vigentes: não gasta slot do Worker com fora de faixa.
    if (i.loja === "mercadolivre" && (i.preco < 79.9 || i.preco > 149.9 || i.nota < 4.7 || i.reviews_total < 35)) motivos.push("fora_filtro_ml");
    if (i.loja === "shopee" && (i.preco < 29.9 || i.preco > 119.9 || i.nota < 4.7 || i.vendidos < 150 || i.vendidos > 1500)) motivos.push("fora_filtro_shopee");
    return { ok: !motivos.length, motivos };
  } catch { return { ok: false, motivos: ["erro_item"] }; }
}
function dedupe(itens) {
  const v = new Set(), out = [];
  for (const i of itens || []) {
    try {
      const k = String(i.item_id_ml || (i.shop_id && i.item_id ? `${i.shop_id}:${i.item_id}` : "") || i.produto_url || i.link || i.nome || "").toLowerCase();
      if (!k || v.has(k)) continue; v.add(k); out.push(i);
    } catch { continue; }
  }
  return out;
}

// ---- ML: cards de listagem (sem /p/ pesado) ----
const ML_HEADERS = {
  "User-Agent": "Mozilla/5.0 (Linux; Android 14; SM-S918B) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36",
  Accept: "text/html", "Accept-Language": "pt-BR,pt;q=0.9",
};
const ML_LISTAS = [
  "https://www.mercadolivre.com.br/mais-vendidos/MLB1574",
  "https://www.mercadolivre.com.br/ofertas",
  "https://www.mercadolivre.com.br/mais-vendidos/MLB1051",
  "https://www.mercadolivre.com.br/mais-vendidos/MLB1648",
];
function parseCardsMl(html) {
  const cards = [], vistos = new Set();
  const blocos = String(html || "").split(/<li[^>]*class="[^"]*(?:ui-search-layout__item|poly-card|andes-card)[^"]*"/i).slice(1);
  const fonte = blocos.length ? blocos : String(html || "").split(/(?=<a[^>]+href="[^"]*MLB-?\d{6,})/i).slice(1);
  for (const b of fonte.slice(0, 60)) {
    try {
      const href = dec((b.match(/href="([^"]*MLB-?\d{6,}[^"]*)"/i) || [])[1] || "");
      const idM = href.match(/MLB-?(\d{6,})/i);
      if (!idM || /\/p\/MLB/i.test(href)) continue; // catálogo pesado fora
      const id = "MLB" + idM[1];
      if (vistos.has(id)) continue; vistos.add(id);
      const titulo = txt(dec((b.match(/alt="([^"]{8,})"/i) || b.match(/title="([^"]{8,})"/i) || b.match(/class="[^"]*(?:poly-component__title|ui-search-item__title)[^"]*"[^>]*>([^<]{8,})</i) || [])[1] || ""));
      const foto = txt(dec((b.match(/data-src="([^"]+)"/i) || b.match(/<img[^>]+src="([^"]+)"/i) || [])[1] || "")).replace(/^http:/i, "https:") || null;
      const frac = (b.match(/andes-money-amount__fraction[^>]*>([\d.]+)</i) || b.match(/price-tag-fraction[^>]*>([\d.]+)</i) || [])[1];
      const cent = (b.match(/andes-money-amount__cents[^>]*>(\d{2})</i) || b.match(/price-tag-cents[^>]*>(\d{2})</i) || [])[1] || "00";
      const preco = frac ? num(`${frac},${cent}`) : null;
      const nota = num((b.match(/poly-reviews__rating[^>]*>([\d,]+)</i) || b.match(/ui-search-reviews__rating-number[^>]*>([\d,]+)</i) || [])[1] || null);
      const reviews = num((b.match(/poly-reviews__total[^>]*>\(?([\d.]+)\)?</i) || b.match(/ui-search-reviews__amount[^>]*>\(?([\d.]+)\)?</i) || [])[1] || null);
      if (!titulo || !foto || !(preco > 0)) continue;
      cards.push({ fonte: "ml_listagem_card", loja: "mercadolivre", nome: titulo, titulo, foto, preco, nota, reviews_total: reviews,
        link: href.split("#")[0], produto_url: href.split("#")[0].split("?")[0], item_id_ml: id,
        caracteristicas_reais: [titulo] });
    } catch { continue; }
  }
  return cards;
}
async function reviewsMl(item) {
  try {
    if (item.nota != null && item.reviews_total != null) return item;
    const r = await fetchT(`https://api.mercadolibre.com/reviews/item/${item.item_id_ml}`, { headers: { "User-Agent": "PapagaioStore/1.0", Accept: "application/json" } }).catch(() => null);
    if (!r || !r.ok) return item;
    const j = await r.json().catch(() => null);
    return { ...item, nota: item.nota ?? (j?.rating_average != null ? Number(j.rating_average) : null),
      reviews_total: item.reviews_total ?? (j?.paging?.total != null ? Number(j.paging.total) : null) };
  } catch { return item; }
}
async function coletarMlListagem() {
  const janela = Math.floor(Date.now() / 600000);
  const urls = [ML_LISTAS[janela % ML_LISTAS.length], ML_LISTAS[(janela + 1) % ML_LISTAS.length]];
  let cards = [];
  for (const url of urls) {
    try {
      const r = await fetchT(url, { headers: ML_HEADERS, redirect: "follow" });
      if (!r.ok) { console.warn(`[ml-lista] HTTP ${r.status} ${url}`); continue; }
      const achados = parseCardsMl((await r.text()).slice(0, 1500000));
      console.log(`[ml-lista] ${url} cards=${achados.length}`);
      cards.push(...achados);
    } catch (e) { console.warn(`[ml-lista] ${url}: ${e.message}`); }
  }
  cards = dedupe(cards).filter((c) => c.preco >= 79.9 && c.preco <= 149.9).slice(0, 24);
  const out = [];
  for (const c of cards) {
    try { const e = await reviewsMl(c); if (preFiltro(e).ok) out.push(e); } catch { continue; }
    if (out.length >= MAX) break;
  }
  return out;
}
// Reserva ML: busca API pública (runner), reviews item a item.
async function coletarMlBusca() {
  const termos = ["pochete perna impermeavel", "organizador pia cozinha", "suporte articulado celular", "luminaria led sensor", "mini seladora portatil", "kit organizador mala"];
  const termo = termos[Math.floor(Date.now() / 600000) % termos.length];
  const headers = { "User-Agent": "PapagaioStore/1.0", Accept: "application/json" };
  try {
    const r = await fetchT(`https://api.mercadolibre.com/sites/MLB/search?q=${encodeURIComponent(termo)}&price=80-149&condition=new&limit=30`, { headers });
    if (!r.ok) { console.warn(`[ml-busca] HTTP ${r.status}`); return []; }
    const dados = await r.json().catch(() => ({}));
    const out = [];
    for (const x of (Array.isArray(dados.results) ? dados.results : []).slice(0, 20)) {
      try {
        if (!x?.id || !x?.title || x.price == null || !x.permalink) continue;
        let item = { fonte: "ml_busca_api", loja: "mercadolivre", nome: x.title, titulo: x.title,
          foto: x.thumbnail ? String(x.thumbnail).replace(/^http:/i, "https:").replace(/-I\.jpg/i, "-O.jpg") : null,
          preco: Number(x.price), nota: null, reviews_total: null, vendidos: x.sold_quantity != null ? Number(x.sold_quantity) : null,
          link: x.permalink, produto_url: String(x.permalink).split("?")[0], item_id_ml: x.id, condicao_ml: x.condition || null,
          caracteristicas_reais: Array.isArray(x.attributes) ? x.attributes.map((a) => [a?.name, a?.value_name].filter(Boolean).join(": ")).filter((s) => s.length >= 8).slice(0, 6) : [x.title] };
        item = await reviewsMl(item);
        if (preFiltro(item).ok) out.push(item);
        if (out.length >= MAX) break;
      } catch { continue; }
    }
    console.log(`[ml-busca] termo="${termo}" aprovados=${out.length}`);
    return out;
  } catch (e) { console.warn(`[ml-busca] ${e.message}`); return []; }
}
// ---- Shopee: Open API via Worker (sem HTML, sem credencial no GitHub) ----
async function coletarShopee() {
  try {
    const r = await fetchT(`${WORKER_URL}/api/shopee-ofertas-coletor`, { headers: cab() });
    const j = await r.json().catch(() => null);
    if (!r.ok || !j?.ok) { console.warn(`[shopee] desativada nesta rodada: ${j?.motivo || r.status}`); return []; }
    const out = [];
    for (const raw of Array.isArray(j.itens) ? j.itens : []) {
      try { const i = { ...raw, fonte: "shopee_open_api" }; if (preFiltro(i).ok) out.push(i); } catch { continue; }
    }
    console.log(`[shopee] open-api aprovados=${out.length}`);
    return out;
  } catch (e) { console.warn(`[shopee] ${e.message}`); return []; }
}
async function main() {
  if (DRY) {
    const mock = { loja: "mercadolivre", nome: "Pochete Perna Bolsos", foto: "https://http2.mlstatic.com/x.jpg", preco: 99.9, nota: 4.8, reviews_total: 120 };
    console.log("[dry-run] preFiltro", preFiltro(mock), "cards", parseCardsMl('<li class="ui-search-layout__item"><a href="https://produto.mercadolivre.com.br/MLB-123456789-x"><img data-src="https://http2.mlstatic.com/f.jpg" alt="Organizador Dobravel Compartimentos"></a><span class="andes-money-amount__fraction">99</span><span class="andes-money-amount__cents">90</span><span class="poly-reviews__rating">4,8</span><span class="poly-reviews__total">(120)</span></li>'));
    return;
  }
  await tokenGithub().catch(() => "");
  if (!INGEST_TOKEN) { console.error("[coleta] sem autenticação; saindo sem quebrar selo."); return; }
  try {
    const r = await fetchT(`${WORKER_URL}/api/status-standby`, { headers: cab() });
    const j = r.ok ? await r.json().catch(() => null) : null;
    const prontos = Number(j?.standby?.prontos ?? j?.prontos);
    console.log(`[standby] prontos=${Number.isFinite(prontos) ? prontos : "?"}/${META}`);
    if (Number.isFinite(prontos) && prontos >= META) return;
  } catch (e) { console.warn(`[standby] ${e.message}`); }
  const [shopee, mlLista] = await Promise.all([coletarShopee(), coletarMlListagem()]);
  let ml = mlLista;
  if (shopee.length + ml.length < MAX) ml = dedupe([...ml, ...await coletarMlBusca()]);
  // Shopee erro/quota -> slots 100% ML. Intercala quando as duas rendem.
  const finais = [];
  const a = dedupe(shopee), b = dedupe(ml);
  for (let i = 0; finais.length < MAX && (i < a.length || i < b.length); i++) {
    try { if (i < a.length && preFiltro(a[i]).ok) finais.push(a[i]); } catch {}
    try { if (finais.length < MAX && i < b.length && preFiltro(b[i]).ok) finais.push(b[i]); } catch {}
  }
  console.log(`[coleta] shopee=${a.length} ml=${b.length} enviando=${finais.length}`);
  if (!finais.length) return;
  const r = await fetchT(`${WORKER_URL}/api/ingest-automatico`, { method: "POST", headers: cab({ "Content-Type": "application/json" }),
    body: JSON.stringify({ origem: "coletor-github-v216", coletado_em: new Date().toISOString(), itens: finais }) });
  console.log(`[ingest] HTTP ${r.status} ${(await r.text().catch(() => "")).slice(0, 300)}`);
}
main().catch((e) => { console.error(`[coleta] falha sem quebrar selo: ${e.message}`); process.exit(0); });
