#!/usr/bin/env node
// Coletor Papagaio Store v227 (GitHub Actions, Node 20, sem dependências).
// ML: links reais dos canais públicos Telegram gatry/pelando/promobit;
// resolve /sec/ pelo redirect, catálogo /p/ via /products buy_box_winner,
// depois /items + /reviews autenticados OAuth, sequencial. Sem busca ML,
// sem Bing/DDG/scraping ML. OAuth client_credentials dos Secrets; se
// ausente/falhar, log ml_oauth_erro e fallback token curto do Worker
// (credencial ja no servidor, sem pedir caca a chave). Exit 0 sempre.
// Shopee: max 1 GraphQL productOfferV2 listType2/sortType2/limit50/page
// rotativa 1-10 assinada SHA256 se Secrets existirem; sem Secrets, rota
// autenticada do Worker com credencial existente. Rate limit nao repete
// nem chama fallback na mesma rodada: shopee_limite=1 e segue ML.
// try/catch por item, defaults seguros, exit 0 sempre (nunca quebra selo).
import { createHash } from "node:crypto";
const TIMEOUT_MS = 8000, META = 50, MAX = 15;
const DRY = process.argv.includes("--dry-run");
const WORKER_URL = String(process.env.WORKER_URL || "https://papagaio-store-api.icarobahia12.workers.dev").replace(/\/+$/, "");
let INGEST_TOKEN = String(process.env.INGEST_TOKEN || "");
let ML_CLIENT_ID = String(process.env.ML_CLIENT_ID || ""), ML_CLIENT_SECRET = String(process.env.ML_CLIENT_SECRET || "");
let ML_REFRESH_TOKEN = String(process.env.ML_REFRESH_TOKEN || "");
let SHOPEE_APP_ID = String(process.env.SHOPEE_APP_ID || "");
let SHOPEE_SECRET = String(process.env.SHOPEE_SECRET || process.env.SHOPEE_APP_SECRET || "");
let SHOPEE_APP_SECRET = SHOPEE_SECRET;
let ML_ACCESS_TOKEN = String(process.env.ML_ACCESS_TOKEN || "");
let ML_TOKEN_CACHE = null, ML_TOKEN_PROMISE = null, ML_OAUTH_ERRO = null, ML_OAUTH_FONTE = null;
let ML_AUTH_STATUS = null, ML_ITEM_ERR = null, SHOPEE_ERR = null;
const ENV_CHECK = { ml_id: !!process.env.ML_CLIENT_ID, ml_sec: !!process.env.ML_CLIENT_SECRET, ml_ref: !!process.env.ML_REFRESH_TOKEN, sh_id: !!process.env.SHOPEE_APP_ID, sh_sec: !!process.env.SHOPEE_SECRET };
console.log(`env_check: ml_id=${ENV_CHECK.ml_id} ml_sec=${ENV_CHECK.ml_sec} ml_ref=${ENV_CHECK.ml_ref} sh_id=${ENV_CHECK.sh_id} sh_sec=${ENV_CHECK.sh_sec}`);
const atualizarEnvCheck = () => { ENV_CHECK.ml_id = !!ML_CLIENT_ID; ENV_CHECK.ml_sec = !!ML_CLIENT_SECRET;
  ENV_CHECK.ml_ref = !!ML_REFRESH_TOKEN; ENV_CHECK.sh_id = !!SHOPEE_APP_ID;
  ENV_CHECK.sh_sec = !!(SHOPEE_SECRET || SHOPEE_APP_SECRET); return ENV_CHECK; };
const txt = (v) => { const s = String(v == null ? "" : v).trim(); return s || null; };
const num = (v) => { if (v == null || v === "") return null; const n = Number(String(v).replace(/\./g, "").replace(",", ".")); return Number.isFinite(n) ? n : null; };
const dec = (s) => String(s || "").replace(/&amp;/g, "&").replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">");
const pausa = (ms) => new Promise((r) => setTimeout(r, ms));
const erroCurto = (j, status) => String(j?.message || j?.error || j?.error_description || j?.cause?.[0]?.message || status || "rede").replace(/\s+/g, "_").slice(0, 120);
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
// v227: se env do runner vazio, busca config no Worker com o mesmo token
// do coletor (selo/ingest/OIDC). Valores nunca logados; so booleanos.
async function carregarCredenciaisWorker() {
  atualizarEnvCheck();
  if (ENV_CHECK.ml_id && ENV_CHECK.ml_sec && ENV_CHECK.ml_ref && ENV_CHECK.sh_id && ENV_CHECK.sh_sec) return;
  if (!INGEST_TOKEN || DRY) return;
  try {
    const r = await fetchT(`${WORKER_URL}/api/coletor/credenciais`, { headers: cab() });
    const j = r.ok ? await r.json().catch(() => null) : null;
    const c = (j && j.credenciais) || {};
    if (!ML_CLIENT_ID && c.ml_client_id) ML_CLIENT_ID = String(c.ml_client_id);
    if (!ML_CLIENT_SECRET && c.ml_client_secret) ML_CLIENT_SECRET = String(c.ml_client_secret);
    if (!ML_REFRESH_TOKEN && c.ml_refresh_token) ML_REFRESH_TOKEN = String(c.ml_refresh_token);
    if (!SHOPEE_APP_ID && c.shopee_app_id) SHOPEE_APP_ID = String(c.shopee_app_id);
    if (!SHOPEE_SECRET && c.shopee_secret) SHOPEE_SECRET = String(c.shopee_secret);
    if (!SHOPEE_APP_SECRET && SHOPEE_SECRET) SHOPEE_APP_SECRET = SHOPEE_SECRET;
    atualizarEnvCheck();
    console.log(`env_check_worker: ml_id=${ENV_CHECK.ml_id} ml_sec=${ENV_CHECK.ml_sec} ml_ref=${ENV_CHECK.ml_ref} sh_id=${ENV_CHECK.sh_id} sh_sec=${ENV_CHECK.sh_sec} status=${r.status}`);
  } catch (e) { console.warn(`[credenciais] worker_config_erro=${String(e?.message || e).slice(0, 60)}`); }
}
// mlFetch unico: TODA chamada a API ML passa aqui. Dominio travado em
// api.mercadolibre.com, Bearer com token renovado repassado, UA proprio.
// Sem scraping, sem pagina de login, sem fallback HTML.
async function mlFetch(caminho, op = {}) {
  const url = new URL(String(caminho || ""), "https://api.mercadolibre.com");
  if (url.hostname !== "api.mercadolibre.com") throw new Error("mlFetch dominio recusado");
  const headers = { "User-Agent": "PapagaioStoreBot/1.0 (+https://papagaiostore.com.br)",
    Accept: "application/json",
    ...((ML_TOKEN_CACHE || ML_ACCESS_TOKEN) ? { Authorization: `Bearer ${ML_TOKEN_CACHE || ML_ACCESS_TOKEN}` } : {}),
    ...(op.headers || {}) };
  return fetchT(url.toString(), { ...op, headers });
}
// OAuth obrigatorio antes de /items: refresh_token primeiro (se houver),
// senao client_credentials, com Secrets ML_*, cacheado em memoria.
// Ausencia/falha registra ml_oauth_erro=<motivo> e tenta o fallback ja
// existente (token curto do Worker conectado ao ML); so aborta a etapa
// ML se nenhum token vier. Nenhum segredo e impresso.
async function getMlAccessToken() {
  if (ML_TOKEN_CACHE) return ML_TOKEN_CACHE;
  if (ML_TOKEN_PROMISE) return ML_TOKEN_PROMISE;
  ML_TOKEN_PROMISE = (async () => {
    try {
      const grants = [];
      if (ML_CLIENT_ID && ML_CLIENT_SECRET && ML_REFRESH_TOKEN)
        grants.push({ tipo: "refresh_token", corpo: { grant_type: "refresh_token",
          client_id: ML_CLIENT_ID, client_secret: ML_CLIENT_SECRET, refresh_token: ML_REFRESH_TOKEN } });
      if (ML_CLIENT_ID && ML_CLIENT_SECRET)
        grants.push({ tipo: "client_credentials", corpo: { grant_type: "client_credentials",
          client_id: ML_CLIENT_ID, client_secret: ML_CLIENT_SECRET } });
      if (!grants.length) {
        ML_OAUTH_ERRO = "sem_env_client_credentials"; ML_AUTH_STATUS = "sem_env";
        console.warn(`[ml-oauth] ml_auth_status=${ML_AUTH_STATUS} ml_oauth_erro=${ML_OAUTH_ERRO}`);
      }
      for (const grant of grants) {
        const anterior = ML_ACCESS_TOKEN; ML_ACCESS_TOKEN = ""; ML_TOKEN_CACHE = null;
        const r = await mlFetch("/oauth/token", { method: "POST",
          headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
          body: new URLSearchParams(grant.corpo) }).catch(() => null);
        const j = r ? await r.json().catch(() => null) : null;
        ML_AUTH_STATUS = r?.status || "rede";
        if (r?.ok && j?.access_token) {
          ML_ACCESS_TOKEN = String(j.access_token); ML_TOKEN_CACHE = ML_ACCESS_TOKEN;
          ML_OAUTH_ERRO = null; ML_OAUTH_FONTE = grant.tipo;
          console.log(`[ml-oauth] ml_auth_status=${ML_AUTH_STATUS} access_token ${grant.tipo} ok`);
          return ML_TOKEN_CACHE;
        }
        ML_ACCESS_TOKEN = anterior;
        ML_OAUTH_ERRO = `${grant.tipo}_http_${r?.status || "rede"}`;
        console.warn(`[ml-oauth] ml_auth_status=${ML_AUTH_STATUS} ml_oauth_erro=${ML_OAUTH_ERRO} ml_auth_err=${erroCurto(j, ML_AUTH_STATUS)}`);
      }
      if (ML_ACCESS_TOKEN) { ML_TOKEN_CACHE = ML_ACCESS_TOKEN; ML_OAUTH_FONTE = "env_access_token"; return ML_TOKEN_CACHE; }
      // Fallback sem caca a chave: Worker ja conectado entrega token curto
      // so ao coletor autenticado. Motivo acima fica registrado no funil.
      const rw = await fetchT(`${WORKER_URL}/api/ml-token-coletor`, { headers: cab() }).catch(() => null);
      const jw = rw ? await rw.json().catch(() => null) : null;
      if (rw?.ok && jw?.access_token) {
        ML_ACCESS_TOKEN = String(jw.access_token); ML_TOKEN_CACHE = ML_ACCESS_TOKEN;
        ML_OAUTH_FONTE = "worker_fallback";
        console.log(`[ml-oauth] ml_auth_status=${ML_AUTH_STATUS || "sem_env"} access_token via Worker (fallback; ml_oauth_erro=${ML_OAUTH_ERRO})`);
        return ML_TOKEN_CACHE;
      }
      console.warn(`[ml-oauth] ml_auth_status=${ML_AUTH_STATUS || "sem_env"} sem token; etapa ML abortada nesta rodada, selo segue.`);
      return null;
    } catch (e) {
      ML_OAUTH_ERRO = ML_OAUTH_ERRO || "rede";
      console.warn(`[ml-oauth] ml_oauth_erro=${ML_OAUTH_ERRO} ${String(e?.message || e).slice(0, 80)}`);
      return null;
    } finally { ML_TOKEN_PROMISE = null; }
  })();
  return ML_TOKEN_PROMISE;
}
async function tokenMl() { return !!(await getMlAccessToken()); }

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
const ML_FUNIL = { env_check: ENV_CHECK, encontrados: 0, urls_tg: 0, ids_mlb: 0, ml_ok: 0, ml_403: 0,
  ml_oauth_erro: null, ml_oauth_fonte: null, ml_auth_status: null, ml_item_err: null, shopee_err: null, shopee_ok: 0, shopee_limite: 0, status_item: null,
  status_item_ok: 0, status_item_erro: 0, descartados_preco: 0, descartados_nota_reviews: 0,
  descartados_ganho: 0, enviados: 0, enviados_worker: 0, aprovados_worker: 0,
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
const fotoMl = (v) => { const f = txt(v || ""); return f ? f.replace(/^http:/i, "https:").replace(/-I\.jpg/i, "-O.jpg") : null; };
function itemMlDeDados(d) {
  const preco = d.preco != null ? Number(d.preco) : null;
  const caracteristicas = Array.isArray(d.caracteristicas) && d.caracteristicas.length
    ? d.caracteristicas : [d.titulo].filter(Boolean);
  return { fonte: d.fonte || "ml_telegram_items_api", loja: "mercadolivre",
    nome: d.titulo, titulo: d.titulo, foto: fotoMl(d.foto), preco,
    nota: d.nota != null ? Number(d.nota) : null,
    reviews_total: d.reviews_total != null ? Number(d.reviews_total) : null,
    vendidos: d.vendidos != null ? Number(d.vendidos) : null,
    ganho_estimado: preco != null && Number.isFinite(preco) ? Math.round(preco * 0.12 * 100) / 100 : null,
    link: d.permalink, produto_url: String(d.permalink || "").split("?")[0],
    item_id_ml: d.item_id_ml, catalog_product_id: txt(d.catalog_product_id),
    condicao_ml: d.condicao_ml || null, caracteristicas_reais: caracteristicas };
}
// Fallback de catalogo: /products/{id} (name, pictures[0], buy_box_winner)
// e, sem vencedor completo, /products/{id}/items (primeiro ativo c/ preco).
// Reviews pelo item vencedor e/ou catalogo, sempre Bearer via mlFetch.
async function produtoCatalogoMl(catalogId, op = {}) {
  try {
    const r = await mlFetch(`/products/${catalogId}`).catch(() => null);
    if (!r?.ok) {
      if (r?.status === 403 && op.contar403) ML_FUNIL.ml_403++;
      if (r) { const je = await r.json().catch(() => null); ML_ITEM_ERR = erroCurto(je, r.status); ML_FUNIL.ml_item_err = ML_ITEM_ERR; console.warn(`[ml-products] ${catalogId} ml_auth_status=${ML_AUTH_STATUS || "sem_env"} ml_item_status=${r.status} ml_item_err=${ML_ITEM_ERR}`); }
      return null;
    }
    const j = await r.json().catch(() => null);
    if (!j) return null;
    const vencedor = j.buy_box_winner && typeof j.buy_box_winner === "object" ? j.buy_box_winner : {};
    const idDe = (v) => { const m = String(v || "").match(/MLB-?(\d{8,12})/i); return m ? "MLB" + m[1] : null; };
    let itemId = idDe(vencedor.item_id || vencedor.id);
    let preco = vencedor.price != null ? Number(vencedor.price) : (j.price != null ? Number(j.price) : null);
    let permalink = txt(vencedor.permalink || j.permalink || "");
    let titulo = txt(j.name || j.title || vencedor.title || "");
    let foto = j.pictures?.[0]?.secure_url || j.pictures?.[0]?.url || vencedor.thumbnail || j.thumbnail || null;
    if (!itemId || preco == null || !permalink) {
      const ri = await mlFetch(`/products/${catalogId}/items`).catch(() => null);
      if (ri?.ok) {
        const ji = await ri.json().catch(() => null);
        const lista = Array.isArray(ji) ? ji : (Array.isArray(ji?.results) ? ji.results : (Array.isArray(ji?.items) ? ji.items : []));
        const ativo = lista.find((it) => it && (!it.status || it.status === "active")
          && (it.price != null) && idDe(it.item_id || it.id)) || null;
        if (ativo) {
          itemId = itemId || idDe(ativo.item_id || ativo.id);
          if (preco == null) preco = Number(ativo.price);
          permalink = permalink || txt(ativo.permalink || "");
          titulo = titulo || txt(ativo.title || "");
          foto = foto || ativo.thumbnail || ativo.pictures?.[0]?.secure_url || ativo.pictures?.[0]?.url || null;
        }
      } else if (ri) console.warn(`[ml-products-items] ${catalogId} HTTP ${ri.status}`);
    }
    if (!itemId) return null;
    if (!permalink) permalink = `https://www.mercadolivre.com.br/p/${catalogId}`;
    let item = itemMlDeDados({ fonte: "ml_telegram_catalogo_api", titulo, foto, preco,
      permalink, item_id_ml: itemId, catalog_product_id: catalogId,
      nota: j.rating_average ?? j.reviews?.rating_average ?? vencedor.rating_average ?? null,
      reviews_total: j.total_reviews ?? j.reviews?.total ?? j.reviews_total ?? null,
      vendidos: vencedor.sold_quantity ?? j.sold_quantity ?? null,
      caracteristicas: Array.isArray(j.attributes)
        ? j.attributes.map((x) => [x?.name, x?.value_name].filter(Boolean).join(": ")).filter((v) => v.length >= 8).slice(0, 6)
        : [titulo].filter(Boolean) });
    if (!op.soId) item = await reviewsMl(item);
    return item;
  } catch { return null; }
}
async function itemMlApi(id) {
  try {
    const numero = String(id || "").replace(/\D/g, "");
    if (!numero) return null;
    const r = await mlFetch(`/items/MLB${numero}`).catch(() => null);
    ML_FUNIL.status_item = r ? (r.ok ? "ok" : `http_${r.status}`) : "rede";
    if (r?.ok) ML_FUNIL.status_item_ok++; else ML_FUNIL.status_item_erro++;
    if (r?.status === 403) ML_FUNIL.ml_403++;
    if (!r || !r.ok) {
      const je = r ? await r.json().catch(() => null) : null;
      ML_ITEM_ERR = erroCurto(je, r?.status || "rede"); ML_FUNIL.ml_item_err = ML_ITEM_ERR;
      console.warn(`[ml-items] MLB${numero} ml_auth_status=${ML_AUTH_STATUS || "sem_env"} ml_item_status=${r?.status || "rede"} ml_item_err=${ML_ITEM_ERR}`);
      // 404 ou ID curto de catalogo: tenta /products/{id} autenticado.
      if (r?.status === 404 || numero.length <= 8) {
        const cat = await produtoCatalogoMl("MLB" + numero, { contar403: r?.status !== 403 });
        if (cat) { ML_FUNIL.ml_ok++; return cat; }
      }
      return null;
    }
    const x = await r.json().catch(() => null);
    if (!x?.title || x.price == null || !x.permalink || (x.status && x.status !== "active")) {
      const catalogo = txt(x?.catalog_product_id || "");
      if (catalogo) {
        const cat = await produtoCatalogoMl(catalogo);
        if (cat) { ML_FUNIL.ml_ok++; return cat; }
      }
      return null;
    }
    let item = itemMlDeDados({ titulo: x.title,
      foto: x.pictures?.[0]?.secure_url || x.pictures?.[0]?.url || x.thumbnail || null,
      preco: Number(x.price), permalink: x.permalink, item_id_ml: "MLB" + numero,
      catalog_product_id: txt(x.catalog_product_id), condicao_ml: x.condition || null,
      vendidos: x.sold_quantity != null ? Number(x.sold_quantity) : null,
      caracteristicas: Array.isArray(x.attributes)
        ? x.attributes.map((a) => [a?.name, a?.value_name].filter(Boolean).join(": ")).filter((v) => v.length >= 8).slice(0, 6)
        : [x.title] });
    item = await reviewsMl(item);
    ML_FUNIL.ml_ok++;
    return item;
  } catch { return null; }
}
const UA_NAVEGADOR = "Mozilla/5.0 (Linux; Android 13; SM-S918B) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Mobile Safari/537.36";
const ehHostMl = (h) => /(^|\.)mercadolivre\.com(\.br)?$/i.test(h)
  || /(^|\.)mercadolibre\.com(\.[a-z]{2})?$/i.test(h) || /(^|\.)meli\.la$/i.test(h);
// IDs de um texto/HTML: catalogo /p/ separado; item por padroes fortes
// (item_id, produto.../MLB-, shared_item/wid) e, por fim, MLB 9-12 digitos
// mais frequente (pagina /social/ traz o item repetido; catalogo tem 8).
function idsDeTexto(texto) {
  const t = dec(String(texto || ""));
  const itens = [], catalogos = [];
  const addI = (n) => { const id = "MLB" + n; if (!itens.includes(id)) itens.push(id); };
  for (const m of t.matchAll(/\/p\/(MLB\d{8,12})/gi)) { const c = m[1].toUpperCase(); if (!catalogos.includes(c)) catalogos.push(c); }
  for (const m of t.matchAll(/produto\.mercadolivre\.com\.br\/[^"'\s]*?MLB-?(\d{8,12})/gi)) addI(m[1]);
  for (const m of t.matchAll(/"item_id"\s*:\s*"?MLB-?(\d{8,12})/gi)) addI(m[1]);
  for (const m of t.matchAll(/[?&](?:shared_item|item_id|wid)=(?:MLB-?)?(\d{8,12})/gi)) addI(m[1]);
  if (!itens.length) {
    const freq = new Map();
    for (const m of t.matchAll(/MLB-?(\d{9,12})\b/gi)) freq.set(m[1], (freq.get(m[1]) || 0) + 1);
    for (const [n] of [...freq.entries()].sort((a, b) => b[1] - a[1])) addI(n);
  }
  return { itens: itens.slice(0, 4), catalogos: catalogos.slice(0, 2) };
}
async function resolverCatalogo(catalogId) {
  try {
    const item = await produtoCatalogoMl(catalogId, { soId: true });
    return item?.item_id_ml || null;
  } catch { return null; }
}
// Captura por post (ultimos 30/canal via paginacao ?before=): link ML/meli.la
// sempre; link de saida /ofertas/ /d/ /promocoes/ so em post que cita ML.
function urlsMlTelegram(html) {
  const bruto = dec(String(html || ""));
  const posts = bruto.split(/tgme_widget_message_wrap/).slice(1);
  const blocos = posts.length ? posts.slice(-30) : [bruto];
  const achadas = [];
  for (const bloco of blocos) {
    try {
      const textoPost = bloco.replace(/<[^>]+>/g, " ");
      const citaMl = /mercado\s*livre/i.test(textoPost) || /\bML\b/.test(textoPost);
      for (const m of bloco.matchAll(/href="(https?:\/\/[^"]+)"/gi)) {
        try {
          const u = new URL(m[1].replace(/[),.;]+$/g, ""));
          if (ehHostMl(u.hostname)) achadas.push(u.toString());
          else if (citaMl && /\/(ofertas|promocoes|d)\//i.test(u.pathname)) achadas.push(u.toString());
        } catch { continue; }
      }
      for (const m of bloco.matchAll(/https?:\/\/[^\s"'<>\\]+/gi)) {
        try { const u = new URL(m[0].replace(/[),.;]+$/g, "")); if (ehHostMl(u.hostname)) achadas.push(u.toString()); } catch { continue; }
      }
    } catch { continue; }
  }
  return [...new Set(achadas)];
}
const idsPostsTelegram = (html) => [...String(html || "").matchAll(/data-post="[^"/]+\/(\d+)"/g)].map((m) => Number(m[1]));
// Cadeia manual ate 6 saltos: Location de cada hop e HTML 200 intermediario
// (gatry/pelando/promobit, /sec/, /social/) sao varridos por item/catalogo.
async function idMlDeUrl(urlOriginal, debug = false) {
  let atual = String(urlOriginal || ""), final = atual, id = null;
  try {
    for (let hop = 0; hop <= 6 && atual; hop++) {
      const direto = idsDeTexto(atual);
      if (direto.itens.length) { id = direto.itens[0]; final = atual; break; }
      if (direto.catalogos.length) { id = await resolverCatalogo(direto.catalogos[0]); final = atual; if (id) break; }
      const r = await fetchT(atual, { method: "GET", redirect: "manual",
        headers: { "User-Agent": UA_NAVEGADOR, Accept: "text/html", "Accept-Language": "pt-BR,pt;q=0.9" } }).catch(() => null);
      if (!r) break;
      final = atual;
      const loc = r.headers.get("location");
      if (r.status >= 300 && r.status < 400 && loc) {
        try { await r.body?.cancel(); } catch {}
        atual = new URL(loc, atual).toString();
        continue;
      }
      if (r.ok) {
        const html = await r.text().catch(() => "");
        const achados = idsDeTexto(html);
        if (achados.itens.length) id = achados.itens[0];
        else if (achados.catalogos.length) id = await resolverCatalogo(achados.catalogos[0]);
        try { const uf = new URL(final);
          ML_FUNIL.resolucoes.push({ status: r.status, host: uf.hostname.slice(0, 60),
            caminho: uf.pathname.slice(0, 100), chaves_query: [...uf.searchParams.keys()].slice(0, 12).join(",").slice(0, 120),
            tem_mlb: !!id });
        } catch {}
      } else { try { await r.body?.cancel(); } catch {} }
      break;
    }
  } catch { /* item isolado */ }
  if (debug) console.log(`[TG_DEBUG] ${String(urlOriginal).slice(0, 120)} -> ${String(final).slice(0, 160)} -> ${id || "sem_id"}`);
  return id;
}
async function coletarMlListagem() {
  if (!(await tokenMl())) { ML_FUNIL.ml_oauth_erro = ML_OAUTH_ERRO; ML_FUNIL.ml_oauth_fonte = ML_OAUTH_FONTE; ML_FUNIL.erro = "ml_oauth_sem_token"; ML_FUNIL.status_busca = "sem_token"; ML_FUNIL.status_item = "sem_token"; return []; }
  ML_FUNIL.ml_oauth_erro = ML_OAUTH_ERRO; ML_FUNIL.ml_oauth_fonte = ML_OAUTH_FONTE;
  let urls = [];
  for (const canal of ML_CANAIS_TG) {
    try {
      let pagina = canal, postsVistos = 0, achadasCanal = [], statusCanal = null;
      for (let p = 0; p < 3 && postsVistos < 30; p++) {
        const r = await fetchT(pagina, { headers: { "User-Agent": UA_NAVEGADOR,
          Accept: "text/html", "Accept-Language": "pt-BR,pt;q=0.9" } }).catch(() => null);
        if (!r?.ok) { statusCanal = r?.status || "rede"; break; }
        statusCanal = r.status;
        const html = await r.text().catch(() => "");
        const ids = idsPostsTelegram(html);
        postsVistos += ids.length;
        achadasCanal.push(...urlsMlTelegram(html));
        if (!ids.length) break;
        pagina = `${canal}?before=${Math.min(...ids)}`;
        await pausa(400);
      }
      achadasCanal = [...new Set(achadasCanal)];
      if (statusCanal !== 200) { ML_FUNIL.erros_busca++; ML_FUNIL.erro = `telegram_http_${statusCanal}`;
        ML_FUNIL.status_busca = `http_${statusCanal}`;
        ML_FUNIL.buscas.push({ termo: canal, status: statusCanal, encontrados: 0, urls_tg: 0 });
        console.warn(`[ml-telegram] HTTP ${statusCanal} canal=${canal}`); continue; }
      ML_FUNIL.status_busca = "ok";
      ML_FUNIL.buscas.push({ termo: canal, status: 200, encontrados: achadasCanal.length, urls_tg: achadasCanal.length });
      console.log(`[ml-telegram] canal=${canal} posts=${postsVistos} urls_ml=${achadasCanal.length}`);
      urls.push(...achadasCanal);
    } catch (e) { ML_FUNIL.erros_busca++; console.warn(`[ml-telegram] canal=${canal}: ${e.message}`); }
    await pausa(400);
  }
  urls = [...new Set(urls)].slice(0, 30);
  ML_FUNIL.urls_tg = urls.length; ML_FUNIL.encontrados = urls.length;
  if (!urls.length && !ML_FUNIL.erro) ML_FUNIL.erro = "telegram_sem_urls_ml";
  const ids = [];
  for (const url of urls) {
    try {
      const id = await idMlDeUrl(url, ids.length < 4 && urls.indexOf(url) < 4);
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
// ---- Shopee: max 1 GraphQL assinada ou fallback Worker sem Secrets ----
function itemShopeeNode(n) {
  const preco = n?.priceMin != null ? Number(n.priceMin) : null;
  const fracao = n?.commissionRate ?? n?.sellerCommissionRate ?? n?.shopeeCommissionRate;
  let comissaoPct = fracao != null ? Number(fracao) : null;
  if (comissaoPct != null && comissaoPct <= 1) comissaoPct *= 100;
  if (comissaoPct != null && !(comissaoPct > 1 && comissaoPct <= 80)) comissaoPct = null;
  return { loja: "shopee", fonte: "shopee_open_api", nome: n?.productName || null,
    titulo: n?.productName || null, foto: n?.imageUrl || null, preco,
    nota: n?.ratingStar != null ? Number(n.ratingStar) : null,
    vendidos: n?.sales != null ? Number(n.sales) : null,
    commissionRate: n?.commissionRate != null ? Number(n.commissionRate) : null,
    comissao_pct: comissaoPct,
    ganho_estimado: preco != null && comissaoPct != null ? Math.round(preco * comissaoPct) / 100 : null,
    link: n?.offerLink || null, produto_url: n?.productLink || null,
    shop_id: n?.shopId != null ? String(n.shopId) : null,
    item_id: n?.itemId != null ? String(n.itemId) : null,
    caracteristicas_reais: n?.productName ? [String(n.productName)] : null };
}
async function coletarShopee() {
  try {
    let brutos = [];
    if (SHOPEE_APP_ID && SHOPEE_APP_SECRET) {
      const pagina = (new Date().getUTCHours() % 10) + 1;
      const query = `query { productOfferV2(listType: 2, sortType: 2, limit: 50, page: ${pagina}) { nodes { itemId shopId productName imageUrl priceMin priceMax productLink offerLink commissionRate sellerCommissionRate shopeeCommissionRate sales ratingStar } } }`;
      const payload = JSON.stringify({ query });
      const ts = Math.floor(Date.now() / 1000);
      const assinatura = createHash("sha256")
        .update(`${SHOPEE_APP_ID}${ts}${payload}${SHOPEE_APP_SECRET}`).digest("hex");
      const r = await fetchT("https://open-api.affiliate.shopee.com.br/graphql", { method: "POST",
        headers: { "Content-Type": "application/json",
          Authorization: `SHA256 Credential=${SHOPEE_APP_ID}, Timestamp=${ts}, Signature=${assinatura}` },
        body: payload }).catch(() => null);
      const j = r ? await r.json().catch(() => null) : null;
      const erro = JSON.stringify(j?.errors || "").slice(0, 300);
      if (!r?.ok || j?.errors?.length) {
        SHOPEE_ERR = String(j?.errors?.[0]?.message || j?.message || r?.status || "rede").replace(/\s+/g, "_").slice(0, 120);
        ML_FUNIL.shopee_err = SHOPEE_ERR;
        if (r?.status === 429 || /10000|system error|rate.?limit|too many/i.test(erro)) {
          ML_FUNIL.shopee_limite = 1;
          console.warn(`[shopee] shopee_limite=1 shopee_err=${SHOPEE_ERR} pagina=${pagina}; segue ML sem repetir`);
        } else console.warn(`[shopee] shopee_err=${SHOPEE_ERR} desativada nesta rodada: HTTP ${r?.status || "rede"}`);
        return [];
      }
      brutos = Array.isArray(j?.data?.productOfferV2?.nodes) ? j.data.productOfferV2.nodes : [];
      console.log(`[shopee] open-api direta pagina=${pagina} brutos=${brutos.length}`);
    } else {
      SHOPEE_ERR = "sem_secrets_fallback_worker"; ML_FUNIL.shopee_err = SHOPEE_ERR;
      console.warn(`[shopee] shopee_err=${SHOPEE_ERR}`);
      // Sem Secrets no GitHub: credencial existente fica no Worker; a rota
      // autenticada faz a unica GraphQL da rodada (disjuntor no servidor).
      const r = await fetchT(`${WORKER_URL}/api/shopee-ofertas-coletor`, { headers: cab() });
      const j = await r.json().catch(() => null);
      if (!r.ok || !j?.ok) {
        if (/disjuntor|quota|10000|limite/i.test(String(j?.motivo || ""))) ML_FUNIL.shopee_limite = 1;
        SHOPEE_ERR = String(j?.motivo || j?.message || r.status || "rede").replace(/\s+/g, "_").slice(0, 120);
        ML_FUNIL.shopee_err = SHOPEE_ERR;
        console.warn(`[shopee] shopee_err=${SHOPEE_ERR} desativada nesta rodada; segue ML`);
        return [];
      }
      brutos = Array.isArray(j.itens) ? j.itens : [];
    }
    const out = [];
    for (const raw of brutos) {
      try {
        const i = raw?.productName ? itemShopeeNode(raw) : { ...raw, fonte: "shopee_open_api" };
        if (preFiltro(i).ok) out.push(i);
      } catch { continue; }
    }
    ML_FUNIL.shopee_ok = out.length;
    console.log(`[shopee] open-api aprovados=${out.length}`);
    return out;
  } catch (e) { SHOPEE_ERR = String(e?.message || e).replace(/\s+/g, "_").slice(0, 120); ML_FUNIL.shopee_err = SHOPEE_ERR; console.warn(`[shopee] shopee_err=${SHOPEE_ERR}; segue ML`); return []; }
}
async function main() {
  if (DRY) {
    const mock = { loja: "mercadolivre", nome: "Pochete Perna Bolsos", foto: "https://http2.mlstatic.com/x.jpg", preco: 99.9, nota: 4.8, reviews_total: 120 };
    console.log("[dry-run] preFiltro", preFiltro(mock));
    return;
  }
  await tokenGithub().catch(() => "");
  if (!INGEST_TOKEN) { console.error("[coleta] sem autenticação; saindo sem quebrar selo."); return; }
  await carregarCredenciaisWorker();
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
  ML_FUNIL.ml_auth_status = ML_AUTH_STATUS; ML_FUNIL.ml_item_err = ML_ITEM_ERR; ML_FUNIL.shopee_err = SHOPEE_ERR;
  ML_FUNIL.enviados_worker = finais.filter((i) => i.loja === "mercadolivre").length;
  ML_FUNIL.enviados = ML_FUNIL.enviados_worker;
  // v220: POST sempre (mesmo 0 itens) p/ gravar [ML FUNIL] no diag /saude.
  const r = await fetchT(`${WORKER_URL}/api/ingest-automatico`, { method: "POST", headers: cab({ "Content-Type": "application/json" }),
    body: JSON.stringify({ origem: "coletor-github-v227", coletado_em: new Date().toISOString(), itens: finais, ml_funil: ML_FUNIL }) });
  const corpoIngest = await r.text().catch(() => "");
  console.log(`[ingest] HTTP ${r.status} ${corpoIngest.slice(0, 300)}`);
  try { const ji = JSON.parse(corpoIngest);
    ML_FUNIL.aprovados_worker = Number(ji?.ml_funil?.aprovados_worker ?? ji?.aceitos_ml ?? 0) || 0;
  } catch {}
  console.log(`[ML FUNIL] urls_tg=${ML_FUNIL.urls_tg} | ids_mlb=${ML_FUNIL.ids_mlb} | ml_ok=${ML_FUNIL.ml_ok} | ml_403=${ML_FUNIL.ml_403} | shopee_ok=${ML_FUNIL.shopee_ok} | enviados=${ML_FUNIL.enviados}`);
}
main().then(() => process.exit(0)).catch((e) => { console.error(`[coleta] falha sem quebrar selo: ${e.message}`); process.exit(0); });
