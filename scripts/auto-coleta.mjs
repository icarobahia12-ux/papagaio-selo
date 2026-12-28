#!/usr/bin/env node
// Coletor Papagaio Store v219 (GitHub Actions, Node 20, sem dependências).
// ML: OAuth oficial (ML_CLIENT_ID/SECRET/REFRESH_TOKEN ou ACCESS_TOKEN),
// search termos demonstráveis sort=sold_quantity_desc limit=50 sem preço URL, depois
// /items + /reviews/item sequencial com Bearer. Sem secrets: log claro,
// ML desativado na rodada, exit 0. Sem DDG/scraping/login.
// Shopee: 1 GraphQL productOfferV2 listType2/sortType2/limit50/page1 via
// Worker autenticado (credencial nunca vai ao GitHub); erro/disjuntor
// desativa Shopee na rodada e ML preenche. Pré-filtro antes do POST.
// try/catch por item, defaults seguros, exit 0 sempre (nunca quebra selo).
const TIMEOUT_MS = 8000, META = 50, MAX = 15;
const DRY = process.argv.includes("--dry-run");
const WORKER_URL = String(process.env.WORKER_URL || "https://papagaio-store-api.icarobahia12.workers.dev").replace(/\/+$/, "");
let INGEST_TOKEN = String(process.env.INGEST_TOKEN || "");
const ML_CLIENT_ID = String(process.env.ML_CLIENT_ID || ""), ML_CLIENT_SECRET = String(process.env.ML_CLIENT_SECRET || "");
const ML_REFRESH_TOKEN = String(process.env.ML_REFRESH_TOKEN || "");
let ML_ACCESS_TOKEN = String(process.env.ML_ACCESS_TOKEN || "");
const txt = (v) => { const s = String(v == null ? "" : v).trim(); return s || null; };
const num = (v) => { if (v == null || v === "") return null; const n = Number(String(v).replace(/\./g, "").replace(",", ".")); return Number.isFinite(n) ? n : null; };
const dec = (s) => String(s || "").replace(/&amp;/g, "&").replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">");
const pausa = (ms) => new Promise((r) => setTimeout(r, ms));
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
const mlCab = () => ({ "User-Agent": "PapagaioStore/1.0", Accept: "application/json",
  ...(ML_ACCESS_TOKEN ? { Authorization: `Bearer ${ML_ACCESS_TOKEN}` } : {}) });
async function tokenMl() {
  try {
    if (ML_ACCESS_TOKEN) return true;
    if (!ML_CLIENT_ID || !ML_CLIENT_SECRET || !ML_REFRESH_TOKEN) {
      // Sem secrets no GitHub: token curto do Worker ja conectado ao ML,
      // so com a autenticacao do coletor. Nenhum segredo no repositorio.
      const rw = await fetchT(`${WORKER_URL}/api/ml-token-coletor`, { headers: cab() }).catch(() => null);
      const jw = rw ? await rw.json().catch(() => null) : null;
      if (rw?.ok && jw?.access_token) { ML_ACCESS_TOKEN = String(jw.access_token); console.log("[ml-oauth] access_token via Worker"); return true; }
      console.warn("[ml-oauth] configure ML_CLIENT_ID / ML_CLIENT_SECRET / ML_REFRESH_TOKEN (ou ML_ACCESS_TOKEN) nos Secrets do GitHub; ML desativado nesta rodada.");
      return false;
    }
    const r = await fetchT("https://api.mercadolibre.com/oauth/token", { method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
      body: new URLSearchParams({ grant_type: "refresh_token", client_id: ML_CLIENT_ID,
        client_secret: ML_CLIENT_SECRET, refresh_token: ML_REFRESH_TOKEN }) }).catch(() => null);
    const j = r ? await r.json().catch(() => null) : null;
    if (!r?.ok || !j?.access_token) { console.warn(`[ml-oauth] renovação falhou HTTP ${r?.status || "rede"}`); return false; }
    ML_ACCESS_TOKEN = String(j.access_token); console.log("[ml-oauth] access_token renovado"); return true;
  } catch (e) { console.warn(`[ml-oauth] ${e.message}`); return false; }
}

// Pré-filtro duro (espelho de preFiltroColetor no Worker).
function preFiltro(item) {
  try {
    const i = item || {}, motivos = [];
    if (!/^https?:\/\//i.test(String(i.foto || ""))) motivos.push("sem_foto_http");
    if (!(Number(i.preco) > 0)) motivos.push("sem_preco_positivo");
    if (!txt(i.nome || i.titulo)) motivos.push("sem_titulo");
    const prova = i.loja === "shopee" ? (i.vendidos != null && i.nota != null) : (i.reviews_total != null && i.nota != null);
    if (!prova) motivos.push("sem_prova_social");
    if (i.loja === "mercadolivre" && (i.preco < 79.9 || i.preco > 149.9 || i.nota < 4.7 || i.reviews_total < 35)) motivos.push("fora_filtro_ml");
    if (i.loja === "shopee" && (i.preco < 29.9 || i.preco > 119.9 || i.nota < 4.8 || i.vendidos < 150 || i.vendidos > 1500)) motivos.push("fora_filtro_shopee");
    // Ganho >= R$8: Shopee da comissão real; ML alíquota conservadora 12%.
    const ganho = i.ganho_estimado != null ? Number(i.ganho_estimado)
      : (i.loja === "mercadolivre" && Number(i.preco) > 0 ? Number(i.preco) * 0.12 : null);
    if (ganho == null || ganho < 8) motivos.push("ganho_abaixo_8");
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

// ---- ML: busca oficial OAuth ----
const ML_TERMOS = ["kit potes hermeticos", "organizador giratorio", "mini aspirador portatil",
  "luminaria sensor presenca", "moedor eletrico", "pistola massageadora", "umidificador difusor",
  "lixeira sensor automatico", "escova limpeza eletrica", "garrafa termica inox"];
const ML_FUNIL = { encontrados: 0, descartados_preco: 0, descartados_nota_reviews: 0,
  descartados_ganho: 0, enviados_worker: 0, aprovados_worker: 0 };
// Extrai IDs MLB (compatibilidade dry-run).
function parseCardsMl(html) {
  const ids = [], vistos = new Set();
  try {
    let texto = dec(String(html || ""));
    for (const m of texto.matchAll(/uddg=([^&"']+)/gi)) {
      try { texto += " " + decodeURIComponent(m[1]); } catch {}
    }
    for (const m of texto.matchAll(/produto\.mercadolivre\.com\.br\/MLB-?(\d{6,})/gi)) {
      const id = "MLB" + m[1];
      if (!vistos.has(id)) { vistos.add(id); ids.push(id); }
    }
    if (!ids.length) for (const m of texto.matchAll(/\bMLB-?(\d{9,})\b/g)) {
      const id = "MLB" + m[1];
      if (!vistos.has(id)) { vistos.add(id); ids.push(id); }
    }
  } catch {}
  return ids;
}
async function reviewsMl(item) {
  try {
    let atual = item;
    const r = await fetchT(`https://api.mercadolibre.com/reviews/item/${item.item_id_ml}`,
      { headers: mlCab() }).catch(() => null);
    if (r?.ok) {
      const j = await r.json().catch(() => null);
      const total = j?.paging?.total ?? j?.total ?? null;
      atual = { ...atual, nota: j?.rating_average != null ? Number(j.rating_average) : atual.nota,
        reviews_total: total != null ? Number(total) : atual.reviews_total };
    } else if (r) console.warn(`[ml-reviews] ${item.item_id_ml} HTTP ${r.status}`);
    // Catálogo: item com poucas reviews usa nota/total reais do produto.
    if ((atual.reviews_total == null || atual.reviews_total < 35) && txt(item.catalog_product_id)) {
      const rc = await fetchT(`https://api.mercadolibre.com/reviews/catalog_product/${item.catalog_product_id}`,
        { headers: mlCab() }).catch(() => null);
      if (rc?.ok) {
        const jc = await rc.json().catch(() => null);
        const totalC = jc?.paging?.total ?? jc?.total ?? null;
        if (jc?.rating_average != null) atual = { ...atual, nota: Number(jc.rating_average) };
        if (totalC != null) atual = { ...atual, reviews_total: Number(totalC) };
      } else if (rc) console.warn(`[ml-reviews-catalogo] ${item.catalog_product_id} HTTP ${rc.status}`);
    }
    return atual;
  } catch { return item; }
}
async function itemMlApi(id) {
  try {
    const numero = String(id || "").replace(/\D/g, "");
    if (!numero) return null;
    const headers = mlCab();
    const r = await fetchT(`https://api.mercadolibre.com/items/MLB${numero}`, { headers }).catch(() => null);
    if (!r || !r.ok) {
      if (r) console.warn(`[ml-items] MLB${numero} HTTP ${r.status}`);
      return null;
    }
    const x = await r.json().catch(() => null);
    if (!x?.title || x.price == null || !x.permalink) return null;
    const fotoBruta = txt(x.pictures?.[0]?.secure_url || x.pictures?.[0]?.url || x.thumbnail || "");
    let item = { fonte: "ml_items_api", loja: "mercadolivre", nome: x.title, titulo: x.title,
      foto: fotoBruta ? fotoBruta.replace(/^http:/i, "https:").replace(/-I\.jpg/i, "-O.jpg") : null,
      preco: Number(x.price), nota: null, reviews_total: null,
      vendidos: x.sold_quantity != null ? Number(x.sold_quantity) : null,
      ganho_estimado: Math.round(Number(x.price) * 0.12 * 100) / 100,
      link: x.permalink, produto_url: String(x.permalink).split("?")[0],
      item_id_ml: "MLB" + numero, catalog_product_id: txt(x.catalog_product_id), condicao_ml: x.condition || null,
      caracteristicas_reais: Array.isArray(x.attributes)
        ? x.attributes.map((a) => [a?.name, a?.value_name].filter(Boolean).join(": ")).filter((s) => s.length >= 8).slice(0, 6)
        : [x.title] };
    if (!item.caracteristicas_reais.length) item.caracteristicas_reais = [x.title];
    item = await reviewsMl(item);
    return item;
  } catch { return null; }
}
async function coletarMlListagem() {
  if (!(await tokenMl())) return [];
  const janela = Math.floor(Date.now() / 300000);
  const termos = [ML_TERMOS[janela % ML_TERMOS.length], ML_TERMOS[(janela + 5) % ML_TERMOS.length]];
  let ids = [];
  for (const termo of termos) {
    try {
      const q = new URLSearchParams({ q: termo, sort: "sold_quantity_desc", limit: "50" });
      const r = await fetchT(`https://api.mercadolibre.com/sites/MLB/search?${q}`, { headers: mlCab() }).catch(() => null);
      if (!r?.ok) { console.warn(`[ml-search] HTTP ${r?.status || "rede"} termo="${termo}"`); continue; }
      const j = await r.json().catch(() => null);
      const achados = (Array.isArray(j?.results) ? j.results : []).map((x) => String(x?.id || ""))
        .filter((id) => /^MLB\d+$/.test(id));
      ML_FUNIL.encontrados += achados.length; console.log(`[ml-search] termo="${termo}" ids=${achados.length}`);
      ids.push(...achados);
    } catch (e) { console.warn(`[ml-search] termo="${termo}": ${e.message}`); }
    if (ids.length >= 20) break;
    await pausa(1500);
  }
  ids = [...new Set(ids)].slice(0, 20);
  const out = [];
  for (const id of ids) {
    try {
      const item = await itemMlApi(id);
      if (item && preFiltro(item).ok) out.push(item);
      else if (item) {
        if (!(item.preco >= 79.9 && item.preco <= 149.9)) ML_FUNIL.descartados_preco++;
        else if (!(item.nota >= 4.7 && item.reviews_total >= 35)) ML_FUNIL.descartados_nota_reviews++;
        else if (!(Number(item.ganho_estimado) >= 8)) ML_FUNIL.descartados_ganho++;
        console.warn(`[ml] ${id} reprovado ${preFiltro(item).motivos.join(",")}`);
      }
    } catch { continue; }
    if (out.length >= MAX) break;
    await pausa(1500);
  }
  console.log(`[ml] candidatos=${ids.length} aprovados=${out.length}`);
  return out;
}
async function coletarMlBusca() { return []; } // busca/listagem ML diretas removidas (403)
// ---- Shopee: 1 GraphQL via Worker (sem HTML, sem credencial no GitHub) ----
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
    console.log("[dry-run] preFiltro", preFiltro(mock), "ids",
      parseCardsMl('produto.mercadolivre.com.br/MLB-123456789-x'));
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
  // Sequencial: Shopee (1 GraphQL) e depois ML; erro Shopee segue ML.
  const shopee = await coletarShopee().catch(() => []);
  const ml = await coletarMlListagem().catch(() => []);
  const finais = [];
  const a = dedupe(shopee), b = dedupe(ml);
  for (let i = 0; finais.length < MAX && (i < a.length || i < b.length); i++) {
    try { if (i < a.length && preFiltro(a[i]).ok) finais.push(a[i]); } catch {}
    try { if (finais.length < MAX && i < b.length && preFiltro(b[i]).ok) finais.push(b[i]); } catch {}
  }
  console.log(`[coleta] shopee=${a.length} ml=${b.length} enviando=${finais.length}`);
  ML_FUNIL.enviados_worker = finais.filter((i) => i.loja === "mercadolivre").length;
  if (!finais.length) { console.log(`[ML FUNIL] encontrados=${ML_FUNIL.encontrados} | descartados_preco=${ML_FUNIL.descartados_preco} | descartados_nota_reviews=${ML_FUNIL.descartados_nota_reviews} | descartados_ganho=${ML_FUNIL.descartados_ganho} | enviados_worker=0 | aprovados_worker=0`); return; }
  const r = await fetchT(`${WORKER_URL}/api/ingest-automatico`, { method: "POST", headers: cab({ "Content-Type": "application/json" }),
    body: JSON.stringify({ origem: "coletor-github-v219", coletado_em: new Date().toISOString(), itens: finais }) });
  const corpoIngest = await r.text().catch(() => "");
  console.log(`[ingest] HTTP ${r.status} ${corpoIngest.slice(0, 300)}`);
  try { const ji = JSON.parse(corpoIngest);
    ML_FUNIL.aprovados_worker = Number(ji?.aceitos_ml ?? ji?.aprovados_ml ?? ji?.ml_aceitos ?? 0) || 0;
  } catch {}
  console.log(`[ML FUNIL] encontrados=${ML_FUNIL.encontrados} | descartados_preco=${ML_FUNIL.descartados_preco} | descartados_nota_reviews=${ML_FUNIL.descartados_nota_reviews} | descartados_ganho=${ML_FUNIL.descartados_ganho} | enviados_worker=${ML_FUNIL.enviados_worker} | aprovados_worker=${ML_FUNIL.aprovados_worker}`);
}
main().then(() => process.exit(0)).catch((e) => { console.error(`[coleta] falha sem quebrar selo: ${e.message}`); process.exit(0); });
