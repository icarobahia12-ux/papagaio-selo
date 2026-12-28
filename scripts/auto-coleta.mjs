#!/usr/bin/env node
// Coletor Papagaio Store v222 (GitHub Actions, Node 20, sem dependências).
// ML: links reais dos canais públicos Telegram gatry/pelando/promobit;
// resolve /sec/ pelo redirect, catálogo /p/ via /products buy_box_winner,
// depois /items + /reviews autenticados OAuth, sequencial. Sem busca ML,
// sem Bing/DDG/scraping ML. Sem secrets: log claro, exit 0.
// Shopee: 1 GraphQL productOfferV2 listType2/sortType2/limit50/page rotativa via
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
// mlFetch unico: TODA chamada a API ML passa aqui. Dominio travado em
// api.mercadolibre.com, Bearer com token renovado repassado, UA proprio.
// Sem scraping, sem pagina de login, sem fallback HTML.
async function mlFetch(caminho, op = {}) {
  const url = new URL(String(caminho || ""), "https://api.mercadolibre.com");
  if (url.hostname !== "api.mercadolibre.com") throw new Error("mlFetch dominio recusado");
  const headers = { "User-Agent": "PapagaioStoreBot/1.0 (+https://papagaiostore.com.br)",
    Accept: "application/json",
    ...(ML_ACCESS_TOKEN ? { Authorization: `Bearer ${ML_ACCESS_TOKEN}` } : {}),
    ...(op.headers || {}) };
  return fetchT(url.toString(), { ...op, headers });
}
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
    const r = await mlFetch("/oauth/token", { method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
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

// ---- ML: descoberta Telegram público + API oficial autenticada ----
const ML_CANAIS_TG = ["https://t.me/s/gatry", "https://t.me/s/pelando", "https://t.me/s/promobit"];
const ML_FUNIL = { encontrados: 0, urls_tg: 0, ids_mlb: 0, status_item: null,
  status_item_ok: 0, status_item_erro: 0, descartados_preco: 0, descartados_nota_reviews: 0,
  descartados_ganho: 0, enviados_worker: 0, aprovados_worker: 0,
  avaliados: 0, descartados_sem_dados: 0, descartados_outros: 0, erros_busca: 0, erro: null,
  status_busca: null, buscas: [], resolucoes: [] };
async function reviewsMl(item) {
  try {
    let atual = item;
    const r = await mlFetch(`/reviews/item/${item.item_id_ml}`).catch(() => null);
    if (r?.ok) {
      const j = await r.json().catch(() => null);
      const total = j?.paging?.total ?? j?.total ?? null;
      atual = { ...atual, nota: j?.rating_average != null ? Number(j.rating_average) : atual.nota,
        reviews_total: total != null ? Number(total) : atual.reviews_total };
    } else if (r) console.warn(`[ml-reviews] ${item.item_id_ml} HTTP ${r.status}`);
    if ((atual.reviews_total == null || atual.reviews_total < 35) && txt(item.catalog_product_id)) {
      const rc = await mlFetch(`/reviews/catalog_product/${item.catalog_product_id}`).catch(() => null);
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
    const r = await mlFetch(`/items/MLB${numero}`).catch(() => null);
    ML_FUNIL.status_item = r ? (r.ok ? "ok" : `http_${r.status}`) : "rede";
    if (r?.ok) ML_FUNIL.status_item_ok++; else ML_FUNIL.status_item_erro++;
    if (!r || !r.ok) {
      if (r) console.warn(`[ml-items] MLB${numero} HTTP ${r.status}`);
      return null;
    }
    const x = await r.json().catch(() => null);
    if (!x?.title || x.price == null || !x.permalink || (x.status && x.status !== "active")) return null;
    const fotoBruta = txt(x.pictures?.[0]?.secure_url || x.pictures?.[0]?.url || x.thumbnail || "");
    let item = { fonte: "ml_telegram_items_api", loja: "mercadolivre", nome: x.title, titulo: x.title,
      foto: fotoBruta ? fotoBruta.replace(/^http:/i, "https:").replace(/-I\.jpg/i, "-O.jpg") : null,
      preco: Number(x.price), nota: null, reviews_total: null,
      vendidos: x.sold_quantity != null ? Number(x.sold_quantity) : null,
      ganho_estimado: Math.round(Number(x.price) * 0.12 * 100) / 100,
      link: x.permalink, produto_url: String(x.permalink).split("?")[0],
      item_id_ml: "MLB" + numero, catalog_product_id: txt(x.catalog_product_id), condicao_ml: x.condition || null,
      caracteristicas_reais: Array.isArray(x.attributes)
        ? x.attributes.map((a) => [a?.name, a?.value_name].filter(Boolean).join(": ")).filter((v) => v.length >= 8).slice(0, 6)
        : [x.title] };
    if (!item.caracteristicas_reais.length) item.caracteristicas_reais = [x.title];
    item = await reviewsMl(item);
    return item;
  } catch { return null; }
}
function urlsMlTelegram(html) {
  const bruto = dec(String(html || ""));
  const achadas = [];
  for (const m of bruto.matchAll(/https?:\/\/[^\s"'<>\\]+/gi)) {
    try {
      const limpa = m[0].replace(/[),.;]+$/g, "");
      const u = new URL(limpa);
      if (!/(^|\.)mercadolivre\.com(\.br)?$/i.test(u.hostname)
        && !/(^|\.)mercadolibre\.com(\.[a-z]{2})?$/i.test(u.hostname)
        && !/(^|\.)meli\.la$/i.test(u.hostname)) continue;
      achadas.push(u.toString());
    } catch { continue; }
  }
  return [...new Set(achadas)];
}
async function idMlDeUrl(urlOriginal) {
  try {
    let final = String(urlOriginal || "");
    const u0 = new URL(final);
    if (/\/sec\//i.test(u0.pathname) || /(^|\.)meli\.la$/i.test(u0.hostname)) {
      const r = await fetchT(final, { method: "GET", redirect: "follow",
        headers: { "User-Agent": "Mozilla/5.0" } }).catch(() => null);
      if (!r) return null;
      final = String(r.url || final);
      try { const uf = new URL(final);
        ML_FUNIL.resolucoes.push({ status: r.status, host: uf.hostname.slice(0, 60),
          caminho: uf.pathname.slice(0, 100), tem_mlb: /MLB-?\d{8,12}/i.test(final) });
      } catch {}
      try { await r.body?.cancel(); } catch {}
    }
    const catalogo = final.match(/\/p\/(MLB\d{8,12})/i);
    if (catalogo) {
      const catalogId = catalogo[1].toUpperCase();
      const r = await mlFetch(`/products/${catalogId}`).catch(() => null);
      if (!r?.ok) { if (r) console.warn(`[ml-products] ${catalogId} HTTP ${r.status}`); return null; }
      const j = await r.json().catch(() => null);
      const vencedor = txt(j?.buy_box_winner?.item_id || j?.buy_box_winner?.id || "");
      const m = vencedor && vencedor.match(/MLB-?(\d{8,12})/i);
      return m ? "MLB" + m[1] : null;
    }
    const m = final.match(/MLB-?(\d{8,12})/i);
    if (m) return "MLB" + m[1];
    try { const uf = new URL(final);
      const bruto = uf.searchParams.get("shared_item") || uf.searchParams.get("item_id") || uf.searchParams.get("wid") || "";
      const mn = String(bruto).match(/^(?:MLB-?)?(\d{8,12})$/i);
      if (mn) return "MLB" + mn[1];
    } catch {}
    return null;
  } catch { return null; }
}
async function coletarMlListagem() {
  if (!(await tokenMl())) { ML_FUNIL.erro = "ml_oauth_sem_token"; ML_FUNIL.status_busca = "sem_token"; ML_FUNIL.status_item = "sem_token"; return []; }
  let urls = [];
  for (const canal of ML_CANAIS_TG) {
    try {
      const r = await fetchT(canal, { headers: { "User-Agent": "Mozilla/5.0",
        Accept: "text/html", "Accept-Language": "pt-BR,pt;q=0.9" } }).catch(() => null);
      if (!r?.ok) { ML_FUNIL.erros_busca++; ML_FUNIL.erro = `telegram_http_${r?.status || "rede"}`;
        ML_FUNIL.status_busca = `http_${r?.status || "rede"}`;
        ML_FUNIL.buscas.push({ termo: canal, status: r?.status || "rede", encontrados: 0, urls_tg: 0 });
        console.warn(`[ml-telegram] HTTP ${r?.status || "rede"} canal=${canal}`); continue; }
      const achadas = urlsMlTelegram(await r.text().catch(() => ""));
      ML_FUNIL.status_busca = "ok";
      ML_FUNIL.buscas.push({ termo: canal, status: r.status, encontrados: achadas.length, urls_tg: achadas.length });
      console.log(`[ml-telegram] canal=${canal} urls_ml=${achadas.length}`);
      urls.push(...achadas);
    } catch (e) { ML_FUNIL.erros_busca++; console.warn(`[ml-telegram] canal=${canal}: ${e.message}`); }
    await pausa(400);
  }
  urls = [...new Set(urls)].slice(0, 30);
  ML_FUNIL.urls_tg = urls.length; ML_FUNIL.encontrados = urls.length;
  if (!urls.length && !ML_FUNIL.erro) ML_FUNIL.erro = "telegram_sem_urls_ml";
  const ids = [];
  for (const url of urls) {
    try {
      const id = await idMlDeUrl(url);
      if (id && !ids.includes(id)) ids.push(id);
    } catch { continue; }
    await pausa(400);
  }
  ML_FUNIL.ids_mlb = ids.length;
  if (urls.length && !ids.length && !ML_FUNIL.erro) ML_FUNIL.erro = "telegram_sem_ids_mlb";
  const out = [];
  for (const id of ids) {
    try {
      ML_FUNIL.avaliados++;
      const item = await itemMlApi(id);
      if (item && preFiltro(item).ok) out.push(item);
      else if (!item) { ML_FUNIL.descartados_sem_dados++; console.warn(`[ml] ${id} sem dados (items/reviews)`); }
      else {
        if (!(item.preco >= 79.9 && item.preco <= 149.9)) ML_FUNIL.descartados_preco++;
        else if (!(item.nota >= 4.7 && item.reviews_total >= 35)) ML_FUNIL.descartados_nota_reviews++;
        else if (!(Number(item.ganho_estimado) >= 8)) ML_FUNIL.descartados_ganho++;
        else ML_FUNIL.descartados_outros++;
        console.warn(`[ml] ${id} reprovado ${preFiltro(item).motivos.join(",")}`);
      }
    } catch { continue; }
    if (out.length >= MAX) break;
    await pausa(400);
  }
  console.log(`[ml] urls_tg=${urls.length} ids_mlb=${ids.length} aprovados=${out.length}`);
  return out;
}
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
    console.log("[dry-run] preFiltro", preFiltro(mock));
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
  // v220: POST sempre (mesmo 0 itens) p/ gravar [ML FUNIL] no diag /saude.
  const r = await fetchT(`${WORKER_URL}/api/ingest-automatico`, { method: "POST", headers: cab({ "Content-Type": "application/json" }),
    body: JSON.stringify({ origem: "coletor-github-v222", coletado_em: new Date().toISOString(), itens: finais, ml_funil: ML_FUNIL }) });
  const corpoIngest = await r.text().catch(() => "");
  console.log(`[ingest] HTTP ${r.status} ${corpoIngest.slice(0, 300)}`);
  try { const ji = JSON.parse(corpoIngest);
    ML_FUNIL.aprovados_worker = Number(ji?.ml_funil?.aprovados_worker ?? ji?.aceitos_ml ?? 0) || 0;
  } catch {}
  console.log(`[ML FUNIL] urls_tg=${ML_FUNIL.urls_tg} | ids_mlb=${ML_FUNIL.ids_mlb} | descartados_preco=${ML_FUNIL.descartados_preco} | descartados_nota_reviews=${ML_FUNIL.descartados_nota_reviews} | descartados_ganho=${ML_FUNIL.descartados_ganho} | enviados_worker=${ML_FUNIL.enviados_worker} | aprovados_worker=${ML_FUNIL.aprovados_worker}`);
}
main().then(() => process.exit(0)).catch((e) => { console.error(`[coleta] falha sem quebrar selo: ${e.message}`); process.exit(0); });
