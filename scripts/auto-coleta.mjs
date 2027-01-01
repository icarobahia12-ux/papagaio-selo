#!/usr/bin/env node
// Coletor Papagaio Store v362-shopee-rodizio (todos metodos em rodizio entre janelas, teto provado 4 aliases/155; base v344-shopee-todos) (v343 todos metodos sem reduzir + fail-closed cursor/timeouts/prova lane no erro) (base v307-shopee-1h-aliases): OUTROS metodos Shopee AO LADO dos atuais, mesma UMA GraphQL/janela 1h e filtros intactos: lote de ate 6 candidatos Telegram/WhatsApp com prova por item + lanes novas d AMS sem keyword, e padrao vencedor (corpo/bolsos), f preco desc, g key seller; fontes TG/WPP rodam ANTES da Shopee (corrige corrida: Shopee lia candidatos vazios). (base v264-fontes): Telegram Shopee verificado + WhatsApp processo6 (3+3) + RSS tendencias; base v263-ml-html: prova ML pelo runner (HTML canonico
// /p/{catalogId} so p/ campo nulo, teto 10/rodada, diag html_*) + rotacao
// Shopee demonstrável padrao pochete intercalada (cursor termo+pagina).
// Base v231 diagnostico descarte (GitHub Actions, Node 20, sem dependências).
// ML: posts dos canais públicos Telegram promonoalvo_achadinhos/GrupoPromoZilla/promobit com texto,
// preço anunciado e link; redirect até catálogo/item, validação só pela
// API oficial de catálogo + HTML canônico leve (JSON-LD/meta). Nunca chama
// as rotas de anúncio/reviews que retornam 403 no runner. OAuth dos
// Secrets; se
// ausente/falhar, log ml_oauth_erro e fallback token curto do Worker
// (credencial ja no servidor, sem pedir caca a chave). Exit 0 sempre.
// Shopee: max 1 GraphQL productOfferV2 listType2/sortType2/limit50/page
// rotativa 1-10 assinada SHA256 se Secrets existirem; sem Secrets, rota
// autenticada do Worker com credencial existente. Rate limit nao repete
// nem chama fallback na mesma rodada: shopee_limite=1 e segue ML.
// try/catch por item, defaults seguros, exit 0 sempre (nunca quebra selo).
import { createHash } from "node:crypto";
const TIMEOUT_MS = 8000, META = 50, MAX = 10;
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
const dec = (s) => String(s || "").replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
  .replace(/&amp;/g, "&").replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">");
const pausa = (ms) => new Promise((r) => setTimeout(r, ms));
const erroCurto = (j, status) => String(j?.message || j?.error || j?.error_description || j?.cause?.[0]?.message || status || "rede").replace(/\s+/g, "_").slice(0, 120);
async function fetchT(url, op = {}) {
  const { timeoutMs, ...resto } = op || {};
  const c = new AbortController(); const t = setTimeout(() => c.abort(), timeoutMs || TIMEOUT_MS);
  try { return await fetch(url, { ...resto, signal: c.signal }); } finally { clearTimeout(t); }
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
let ML_ULTIMA_CHAMADA = 0;
async function mlFetch(caminho, op = {}, tentativa = 0) {
  const url = new URL(String(caminho || ""), "https://api.mercadolibre.com");
  if (url.hostname !== "api.mercadolibre.com") throw new Error("mlFetch dominio recusado");
  // Catalogo tem limite local: ritmo sequencial + 1 retry curto no 429.
  if (url.pathname.startsWith("/products")) {
    const espera = 1200 - (Date.now() - ML_ULTIMA_CHAMADA);
    if (espera > 0) await pausa(espera);
    ML_ULTIMA_CHAMADA = Date.now();
  }
  const headers = { "User-Agent": "PapagaioStoreBot/1.0 (+https://papagaiostore.com.br)",
    Accept: "application/json",
    ...((ML_TOKEN_CACHE || ML_ACCESS_TOKEN) ? { Authorization: `Bearer ${ML_TOKEN_CACHE || ML_ACCESS_TOKEN}` } : {}),
    ...(op.headers || {}) };
  const r = await fetchT(url.toString(), { ...op, headers });
  if (r?.status === 429 && tentativa < 1 && url.pathname.startsWith("/products")) {
    try { await r.body?.cancel(); } catch {}
    console.warn("[ml-catalogo] local_rate_limited; nova tentativa em 6s");
    await pausa(6000);
    return mlFetch(caminho, op, tentativa + 1);
  }
  return r;
}
// OAuth obrigatorio antes do catalogo: refresh_token primeiro (se houver),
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

// v232 calibracao ML: faixa 29,90-249,90; ganho proporcional.
const ML_PRECO_MIN=19.9, ML_PRECO_MAX=2000; // v233
const ganhoMinMl=()=>1.5;
// Pré-filtro duro (espelho de preFiltroColetor no Worker).
function preFiltro(item) {
  try {
    const i = item || {}, motivos = [];
    if (!/^https?:\/\//i.test(String(i.foto || ""))) motivos.push("sem_foto_http");
    if (!(Number(i.preco) > 0)) motivos.push("sem_preco_positivo");
    if (!txt(i.nome || i.titulo)) motivos.push("sem_titulo");
    const prova = i.loja === "shopee" ? ((i.vendidos != null && i.nota != null) || i.revisao_curadoria_shopee === true)
      : ((i.reviews_total != null && i.nota != null) || i.revisao_curadoria_ml === true || i.quarentena_ml === true);
    if (!prova) motivos.push("sem_prova_social");
    if (i.loja === "mercadolivre" && (i.preco < ML_PRECO_MIN || i.preco > ML_PRECO_MAX
      || (i.nota != null && i.nota < 4.5) || (i.reviews_total != null && i.reviews_total < 10)
      || (!(i.revisao_curadoria_ml || i.quarentena_ml) && (i.nota == null || i.reviews_total == null)))) motivos.push("fora_filtro_ml");
    if (i.loja === "shopee" && !i.revisao_curadoria_shopee && (i.preco < 29.9 || i.preco > 1499.9 || i.nota < 4.8 || i.vendidos < 150 || i.vendidos > 1500)) motivos.push("fora_filtro_shopee");
    if (i.loja === "shopee" && i.revisao_curadoria_shopee && (i.preco < 29.9 || i.preco > 1499.9 || !(i.shop_id && i.item_id))) motivos.push("fora_filtro_shopee_revisao");
    // Ganho: Shopee >=R$8; ML proporcional 3,50/8, aliquota 12%.
    const ganho = i.ganho_estimado != null ? Number(i.ganho_estimado)
      : (i.loja === "mercadolivre" && Number(i.preco) > 0 ? Number(i.preco) * 0.12 : null);
    const ganhoMin = i.loja === "mercadolivre" ? ganhoMinMl() : 8;
    if (!i.revisao_curadoria_shopee && (ganho == null || ganho < ganhoMin)) motivos.push("ganho_abaixo_minimo");
    return { ok: !motivos.length, motivos };
  } catch { return { ok: false, motivos: ["erro_item"] }; }
}
function dedupe(itens) {
  const v = new Set(), out = [];
  for (const i of itens || []) {
    try {
      const k = String(i.catalog_product_id || i.item_id_ml || (i.shop_id && i.item_id ? `${i.shop_id}:${i.item_id}` : "") || i.produto_url || i.link || i.nome || "").toLowerCase();
      if (!k || v.has(k)) continue; v.add(k); out.push(i);
    } catch { continue; }
  }
  return out;
}

// ---- ML: descoberta Telegram público + API oficial autenticada ----
const ML_CANAIS_TG = ["https://t.me/s/promonoalvo_achadinhos", "https://t.me/s/GrupoPromoZilla", "https://t.me/s/promobit"];
// v264 canais publicos verificados 29/12/2026 (sem login). Link de
// terceiro so extrai anuncio/titulo/preco; final e reconvertido nosso.
const SHOPEE_TG_CANAIS = ["achadinhospatotinhas", "achadinhosmamamiseller",
  "achadinhos_divulga", "acheipracasa_ofertas"]; // verificados 29/12: patotinhas 17/17 Shopee, mamamiseller 20/20, divulga volume, acheipracasa condicional href
let ML_SEEN = new Set(), ML_CONSULTAS = 0, ML_WPP_ACK = [];
let CANDIDATOS_SHOPEE = [], CANDIDATOS_SHOPEE_ACK = [], TENDENCIAS = [];
let SHOPEE_CANDIDATO_TOP = null, WPP_ML_OFERTAS = [], SHOPEE_SEEN = new Set();
let SHOPEE_CURSOR = { keyword_idx: 0, page: 1, keyword: "papa bolinhas eletrico", devido: false }; // v344 fail-closed: sem cursor do Worker nao chama GraphQL (cursor 0 repetia termos e martelava fora da janela)
// v263: atuais intercalados com demonstráveis padrao pochete (TERMOS_RADAR);
// idx0 segue "organizador" p/ nao pular/repetir o cursor vigente (0:3).
// Espelho obrigatorio em __SHOPEE_KEYWORDS_V230 no Worker.
const SHOPEE_KEYWORDS = ["papa bolinhas eletrico", "escova eletrica limpeza", "mop spray", "removedor de pelos", "mini ferro vaporizador portatil", "luminaria sensor movimento", "umidificador chama", "luminaria touch led", "projetor astronauta", "ventilador portatil", "massageador cervical", "escova secadora alisadora", "aparador de pelos", "balanca bioimpedancia", "irrigador oral", "escova vapor pet", "fonte bebedouro gato", "brinquedo interativo pet", "luva tira pelos pet", "parafusadeira eletrica portatil", "chave catraca multifuncional", "nivel a laser", "fita nano dupla face", "pistola massageadora", "roda abdominal retorno automatico", "corda pular digital", "faixa elastica resistencia", "suporte celular magnetico carro", "aspirador portatil carro", "carregador inducao", "mini impressora termica", "balanca digital bagagem", "robo aspirador", "projetor portatil", "cadeira ergonomica", "monitor portatil"]; // v271 36 termos piramide
// v343 padrao vencedor Joao 26/12 (Pochete de perna 176 views): produto
// no corpo, bolsos visiveis, utilidade na hora. Lane e rotativa ao lado
// dos 36 termos; nao substitui keyword/cursor do Worker.
const TERMOS_PADRAO_VENCEDOR = ["pochete perna bolsos", "bolsa transversal bolsos", "colete utilitario bolsos", "mochila antirroubo bolsos", "bolsa cintura ajustavel bolsos", "pochete peitoral bolsos", "bolsa tiracolo compartimentos", "cinto utilitario bolsos ajustavel"];
const ML_DESCARTADOS = {}, SHP_DESCARTADOS = {}, TG_SHP_DESCARTADOS = {};
const contarDescarte = (mapa, motivo, n = 1) => { mapa[motivo] = (mapa[motivo] || 0) + n; };
// Diagnostico detalhado (so console/funil; nao altera filtro nem regra).
const DIAG_ML = { dup: 0, sem_id: 0, http: 0, sem_preco: 0, faixa_preco: 0, review: 0, comissao: 0, outros: 0 };
const DIAG_SHP = { dup: 0, preco: 0, comissao: 0, vendas: 0, nota: 0, outros: 0 };
const DIAG_AMOSTRAS = { ml_faixa_preco: 0, ml_review: 0, shp: 0 };
let ML_DIAG_CONTADO = false;
function diagMl(campo, amostra) {
  try {
    if (Object.prototype.hasOwnProperty.call(DIAG_ML, campo)) DIAG_ML[campo]++;
    ML_DIAG_CONTADO = true;
    if (campo === "faixa_preco" && DIAG_AMOSTRAS.ml_faixa_preco < 3) {
      DIAG_AMOSTRAS.ml_faixa_preco++;
      console.log(`[ML_DIAG_FAIXA_PRECO] id=${amostra?.id || "?"} preco_lido=${amostra?.preco ?? "null"} titulo=${String(amostra?.titulo || "").slice(0, 35)}`);
    }
    if (campo === "review" && DIAG_AMOSTRAS.ml_review < 3) {
      DIAG_AMOSTRAS.ml_review++;
      console.log(`[ML_DIAG_REVIEW] id=${amostra?.id || "?"} nota=${amostra?.nota ?? "null"} reviews=${amostra?.reviews_total ?? "null"} titulo=${String(amostra?.titulo || "").slice(0, 35)}`);
    }
  } catch {}
}
function diagShp(campo) {
  try { if (Object.prototype.hasOwnProperty.call(DIAG_SHP, campo)) DIAG_SHP[campo]++; } catch {}
}
function imprimirDiag() {
  console.log(`DIAG_ML: dup=${DIAG_ML.dup} sem_id=${DIAG_ML.sem_id} http=${DIAG_ML.http} sem_preco=${DIAG_ML.sem_preco} faixa_preco=${DIAG_ML.faixa_preco} review=${DIAG_ML.review} comissao=${DIAG_ML.comissao} outros=${DIAG_ML.outros}`);
  console.log(`DIAG_SHP: dup=${DIAG_SHP.dup} preco=${DIAG_SHP.preco} comissao=${DIAG_SHP.comissao} vendas=${DIAG_SHP.vendas} nota=${DIAG_SHP.nota} outros=${DIAG_SHP.outros}`);
}
const ML_FUNIL = { env_check: ENV_CHECK, encontrados: 0, urls_tg: 0, ids_mlb: 0, cat_api_200: 0, html_200: 0, html_tentados: 0, html_ok: 0, html_com_prova: 0, html_bloqueado: 0, html_teto: 0, ml_ok: 0, ml_403: 0,
  ml_oauth_erro: null, ml_oauth_fonte: null, ml_auth_status: null, ml_item_err: null, shopee_err: null, shopee_ok: 0, shopee_limite: 0, status_item: null,
  status_item_ok: 0, status_item_erro: 0, descartados_preco: 0, descartados_nota_reviews: 0,
  descartados_ganho: 0, enviados: 0, enviados_worker: 0, aprovados_worker: 0,
  avaliados: 0, descartados_sem_dados: 0, descartados_outros: 0, erros_busca: 0, erro: null,
  status_busca: null, buscas: [], resolucoes: [], duracao_ms: 0, ml_tg: 0, ml_wpp: 0, ml_consultados: 0, ml_standby: 0, ml_quarentena: 0, ml_descartados: ML_DESCARTADOS, shopee_cursor: null, shopee_keyword: null, shopee_brutos: 0, shopee_oficial: 0, shopee_sombra: 0, shopee_tentativa: false, shopee_descartados: SHP_DESCARTADOS, diag_ml: DIAG_ML, diag_shp: DIAG_SHP,
  tg_shopee_canais: SHOPEE_TG_CANAIS.length, tg_shopee_canais_ok: 0, tg_shopee_posts: 0,
  tg_shopee_links: 0, tg_shopee_preco_faixa: 0, tg_shopee_enfileirados: 0,
  tg_shopee_descartados: TG_SHP_DESCARTADOS, wpp_fila_total: 0,
  wpp_processo_shopee: 0, wpp_processo_ml: 0, wpp_shopee_enfileirados: 0,
  candidatos_shopee_enviados: 0, shopee_candidato_tentativa: false, shopee_candidato_ok: 0, shopee_candidatos_lote: 0, shopee_lanes: {}, coletor_versao: "v362-shopee-rodizio", shopee_hibrida: { tg_brutos: 0, wa_brutos: 0, api_brutos: 0, breaker_api: "OFF", descartados_preco: 0, descartados_palavra: 0, descartados_dup_ou_excluido: 0, cota_caros: 0, shopee_ok: 0 },
  yt_rss_fontes: 2, yt_rss_ok: 0, pin_rss_fontes: 1, pin_rss_ok: 0, tendencias_termos: 0,
  ml_reviews_tentados: 0, ml_reviews_ok: 0, ml_reviews_com_prova: 0, ml_reviews_bloqueado: 0, ml_reviews_status: null };
const fotoMl = (v) => { const f = txt(v || ""); return f ? f.replace(/^http:/i, "https:").replace(/-I\.jpg/i, "-O.jpg") : null; };
function itemMlDeDados(d) {
  const preco = d.preco != null ? Number(d.preco) : null;
  const caracteristicas = Array.isArray(d.caracteristicas) && d.caracteristicas.length
    ? d.caracteristicas : [d.titulo].filter(Boolean);
  return { fonte: d.fonte || "ml_telegram_catalogo_api", loja: "mercadolivre",
    nome: d.titulo, titulo: d.titulo, foto: fotoMl(d.foto), preco,
    nota: d.nota != null ? Number(d.nota) : null,
    reviews_total: d.reviews_total != null ? Number(d.reviews_total) : null,
    vendidos: d.vendidos != null ? Number(d.vendidos) : null,
    ganho_estimado: preco != null && Number.isFinite(preco) ? Math.round(preco * 0.12 * 100) / 100 : null,
    link: d.permalink, produto_url: String(d.permalink || "").split("?")[0],
    item_id_ml: d.item_id_ml, catalog_product_id: txt(d.catalog_product_id),
    categoria_ml: txt(d.categoria_ml), origem_validacao: txt(d.origem_validacao),
    preco_fonte: txt(d.preco_fonte), prova_fonte: txt(d.prova_fonte),
    condicao_ml: d.condicao_ml || null, caracteristicas_reais: caracteristicas };
}
const UA_DESKTOP = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36";
const numeroMl = (v) => {
  if (v == null || v === "") return null;
  if (typeof v === "object") return numeroMl(v.amount ?? v.value ?? v.price ?? null);
  const s = String(v).trim().replace(/^R\$\s*/i, "").replace(/\s/g, "");
  const n = Number(s.includes(",") ? s.replace(/\./g, "").replace(",", ".") : s);
  return Number.isFinite(n) ? n : null;
};
const primeiroNumeroMl = (...vals) => {
  for (const v of vals) { const n = numeroMl(v); if (n != null) return n; }
  return null;
};
// Preco ML: virgula = milhar brasileiro; sem virgula, Number direto.
// Zero/NaN nunca vira preco: cai para a proxima fonte do fallback.
const parsePrecoMl = (val) => {
  if (val == null || val === "") return null;
  if (typeof val === "object") return parsePrecoMl(val.amount ?? val.value ?? val.price ?? null);
  const bruto = String(val).trim().replace(/^R\$\s*/i, "").replace(/\s/g, "");
  const n = bruto.includes(",") ? Number(bruto.replace(/\./g, "").replace(",", ".")) : Number(bruto);
  return Number.isFinite(n) && n > 0 ? n : null;
};
function fotoCatalogoMl(pictures) {
  const lista = Array.isArray(pictures) ? pictures : [];
  let melhor = null, melhorArea = -1;
  for (const f of lista) {
    try {
      const url = txt(f?.secure_url || f?.url || f?.thumbnail || (typeof f === "string" ? f : ""));
      if (!url) continue;
      const dims = [f?.max_size, f?.size].map((x) => {
        const m = String(x || "").match(/(\d+)\s*x\s*(\d+)/i);
        return m ? Number(m[1]) * Number(m[2]) : 0;
      });
      const area = Math.max(...dims, 0);
      if (area > melhorArea) { melhor = url; melhorArea = area; }
    } catch { continue; }
  }
  return fotoMl(melhor);
}
async function lerTextoLimitado(r, maxBytes = 1500000) {
  try {
    const buf = await r.arrayBuffer();
    return new TextDecoder("utf-8").decode(buf.slice(0, maxBytes));
  } catch { return ""; }
}
function dadosJsonLdMl(html) {
  const out = { preco: null, nota: null, reviews_total: null };
  const visitar = (v) => {
    if (!v || typeof v !== "object") return;
    if (Array.isArray(v)) { v.forEach(visitar); return; }
    const ofertas = Array.isArray(v.offers) ? v.offers : (v.offers ? [v.offers] : []);
    for (const o of ofertas) {
      if (out.preco == null) out.preco = parsePrecoMl(o?.price ?? o?.lowPrice ?? o?.priceSpecification?.price);
    }
    const agg = v.aggregateRating || v.aggregate_rating || null;
    if (agg && typeof agg === "object") {
      if (out.nota == null) out.nota = primeiroNumeroMl(agg.ratingValue, agg.rating_value);
      if (out.reviews_total == null) out.reviews_total = primeiroNumeroMl(agg.reviewCount, agg.review_count, agg.ratingCount);
    }
    Object.values(v).forEach(visitar);
  };
  for (const m of String(html || "").matchAll(/<script[^>]+type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)) {
    try { visitar(JSON.parse(dec(m[1]).trim())); } catch { continue; }
  }
  const h = String(html || "");
  if (out.preco == null) {
    const meta = h.match(/<meta[^>]+(?:property|name)=["'](?:product:price:amount|og:price:amount)["'][^>]+content=["']([^"']+)["']/i)
      || h.match(/<meta[^>]+content=["']([^"']+)["'][^>]+(?:property|name)=["'](?:product:price:amount|og:price:amount)["']/i);
    if (meta) out.preco = parsePrecoMl(meta[1]);
  }
  // Meta literal de prova (itemprop), so se JSON-LD nao trouxe.
  const metaNum = (nome) => {
    const m = h.match(new RegExp(`<meta[^>]+itemprop=["']${nome}["'][^>]+content=["']([^"']+)["']`, "i"))
      || h.match(new RegExp(`<meta[^>]+content=["']([^"']+)["'][^>]+itemprop=["']${nome}["']`, "i"));
    return m ? primeiroNumeroMl(m[1]) : null;
  };
  if (out.nota == null) out.nota = metaNum("ratingValue");
  if (out.reviews_total == null) out.reviews_total = metaNum("reviewCount") ?? metaNum("ratingCount");
  return out;
}
// v263 prova ML pelo runner: HTML canonico /p/{catalogId} buscado do IP do
// GitHub (diferente do Worker, que cai em gz/account-verification).
// So p/ preencher campo nulo do catalogo; teto 10 fetches/rodada,
// sequencial (fluxo ja e 1 a 1), timeout 8s. Nunca /items,
// /products/{id}/items, /reviews/item. Bloqueio nao inventa prova:
// diag html_tentados/html_ok/html_com_prova/html_bloqueado (+html_teto).
const HTML_ML_TETO = 10;
let HTML_ML_TENTADOS = 0;
// Classificacao pura (dry-run testa): bloqueado = account-verification,
// outro catalogo, 403/429; ok = 200 sem bloqueio; com_prova = nota E
// reviews literais (aggregateRating/meta) na pagina.
function classificarHtmlMl(status, urlFinal, html, catalogId) {
  const dados = dadosJsonLdMl(html || "");
  const final = String(urlFinal || "");
  const outro = final.match(/\/p\/(MLB\d{8,12})/i);
  const bloqueado = /account-verification|\/gz\//i.test(final)
    || status === 403 || status === 429
    || !!(outro && outro[1].toUpperCase() !== String(catalogId || "").toUpperCase());
  const ok = status === 200 && !bloqueado;
  const comProva = ok && dados.nota != null && dados.reviews_total != null;
  return { bloqueado, ok, com_prova: comProva, dados: ok ? dados : { preco: null, nota: null, reviews_total: null } };
}
async function htmlCanonicoMl(catalogId) {
  const vazio = { preco: null, nota: null, reviews_total: null };
  if (HTML_ML_TENTADOS >= HTML_ML_TETO) {
    ML_FUNIL.html_teto++;
    console.log(`[ml-html] ${catalogId} teto=${HTML_ML_TETO} sem fetch`);
    return { status: "teto", ...vazio };
  }
  HTML_ML_TENTADOS++; ML_FUNIL.html_tentados = HTML_ML_TENTADOS;
  const url = `https://www.mercadolivre.com.br/p/${catalogId}`;
  try {
    const r = await fetchT(url, { method: "GET", redirect: "follow", timeoutMs: 8000,
      headers: { "User-Agent": UA_DESKTOP, Accept: "text/html", "Accept-Language": "pt-BR,pt;q=0.9" } }).catch(() => null);
    if (!r) { ML_FUNIL.html_bloqueado++;
      console.log(`[ml-html] ${catalogId} status=rede bloqueado=1 tentados=${ML_FUNIL.html_tentados}`);
      return { status: "rede", ...vazio }; }
    const html = r.ok ? await lerTextoLimitado(r) : "";
    if (!r.ok) { try { await r.body?.cancel(); } catch {} }
    const c = classificarHtmlMl(r.status, String(r.url || url), html, catalogId);
    if (c.ok) { ML_FUNIL.html_ok++; ML_FUNIL.html_200 = ML_FUNIL.html_ok; }
    if (c.com_prova) ML_FUNIL.html_com_prova++;
    if (c.bloqueado || !c.ok) ML_FUNIL.html_bloqueado++;
    console.log(`[ml-html] ${catalogId} status=${r.status} ok=${c.ok ? 1 : 0} com_prova=${c.com_prova ? 1 : 0} bloqueado=${c.bloqueado || !c.ok ? 1 : 0} tentados=${ML_FUNIL.html_tentados}/${HTML_ML_TETO}`);
    return { status: r.status, bloqueado: c.bloqueado, ...c.dados };
  } catch { ML_FUNIL.html_bloqueado++; return { status: "rede", ...vazio }; }
}
// Preenche SO campo nulo: catalogo manda, HTML completa, postagem por ultimo.
function mesclarProvaMl(catalogo, html, precoTg) {
  const preco = catalogo.preco ?? html.preco ?? precoTg ?? null;
  const nota = catalogo.nota ?? html.nota ?? null;
  const reviews = catalogo.reviews_total ?? html.reviews_total ?? null;
  const htmlUsado = (catalogo.preco == null && html.preco != null)
    || (catalogo.nota == null && html.nota != null)
    || (catalogo.reviews_total == null && html.reviews_total != null);
  const precoFonte = catalogo.preco != null ? "catalogo_api"
    : (html.preco != null ? "html_canonico" : (precoTg != null ? "oferta_verificada" : null));
  const provaFonte = (catalogo.nota != null && catalogo.reviews_total != null) ? "catalogo_api"
    : (htmlUsado && (nota != null || reviews != null) ? "catalogo_api+html_canonico"
      : ((catalogo.nota != null || catalogo.reviews_total != null) ? "catalogo_api" : null));
  return { preco, nota, reviews_total: reviews, preco_fonte: precoFonte, prova_fonte: provaFonte,
    origem_validacao: precoFonte === "oferta_verificada" ? "catalogo_api+oferta_verificada"
      : (htmlUsado ? "catalogo_api+html_canonico" : "catalogo_api") };
}
function caracteristicasCatalogoMl(j, titulo) {
  const attrs = Array.isArray(j?.attributes)
    ? j.attributes.map((x) => [x?.name, x?.value_name || x?.value].filter(Boolean).join(": "))
      .filter((v) => v.length >= 8).slice(0, 6) : [];
  return attrs.length ? attrs : [titulo].filter(Boolean);
}
// Validacao oficial sem rotas bloqueadas: /products/{catalogo} + HTML
// canonico. Preco: buy_box_winner.price ?? data.price ?? jsonLdPrice
// (parsePrecoMl descarta 0/NaN) e, por ultimo, postagem verificada.
// Nota/reviews: HTML > campos literais do catalogo; ausente reprova.
// v265 engenheiro: endpoint oficial de reviews do catalogo ML.
// So preenche nota/reviews ausentes; teto 10/rodada, disjuntor da
// rodada em 403/429, sem inventar prova. Calibracao Joao intacta.
let ML_REVIEWS_TENTADOS = 0, ML_REVIEWS_BREAKER = false;
async function reviewsProdutoMl(catalogId) {
  const vazio = { nota: null, reviews_total: null };
  if (ML_REVIEWS_BREAKER || ML_REVIEWS_TENTADOS >= 10 || ML_CONSULTAS >= 20) return vazio;
  ML_REVIEWS_TENTADOS++; ML_FUNIL.ml_reviews_tentados = ML_REVIEWS_TENTADOS;
  ML_CONSULTAS++; ML_FUNIL.ml_consultados = ML_CONSULTAS;
  const r = await mlFetch(`/reviews/product/${catalogId}`).catch(() => null);
  ML_FUNIL.ml_reviews_status = r ? r.status : "rede";
  if (!r?.ok) {
    if (r?.status === 403 || r?.status === 429) { ML_REVIEWS_BREAKER = true; ML_FUNIL.ml_reviews_bloqueado++; if (r.status === 403) ML_FUNIL.ml_403++; }
    console.log(`[ml-reviews] ${catalogId} status=${r?.status || "rede"} breaker=${ML_REVIEWS_BREAKER ? 1 : 0}`);
    return vazio;
  }
  const j = await r.json().catch(() => null);
  const nota = primeiroNumeroMl(j?.rating_average, j?.rating?.average, j?.average, j?.reviews?.rating_average);
  const reviews = primeiroNumeroMl(j?.total, j?.paging?.total, j?.total_reviews, j?.reviews_total, j?.rating?.total, j?.rating?.count);
  ML_FUNIL.ml_reviews_ok++;
  if (nota != null && reviews != null) ML_FUNIL.ml_reviews_com_prova++;
  console.log(`[ml-reviews] ${catalogId} status=200 nota=${nota ?? "null"} reviews=${reviews ?? "null"}`);
  return { nota, reviews_total: reviews };
}
async function produtoCatalogoMl(catalogId, oferta = {}) {
  try {
    const id = String(catalogId || "").toUpperCase();
    if (!/^MLB\d{8,12}$/.test(id)) { diagMl("sem_id"); return null; }
    if (ML_CONSULTAS >= 20) { contarDescarte(ML_DESCARTADOS, "teto_consultas"); diagMl("outros"); return null; }
    ML_CONSULTAS++; ML_FUNIL.ml_consultados = ML_CONSULTAS;
    const r = await mlFetch(`/products/${id}`).catch(() => null);
    if (!r?.ok) {
      if (r?.status === 403) ML_FUNIL.ml_403++;
      ML_FUNIL.status_item = r ? `http_${r.status}` : "rede"; ML_FUNIL.status_item_erro++;
      const je = r ? await r.json().catch(() => null) : null;
      ML_ITEM_ERR = erroCurto(je, r?.status || "rede"); ML_FUNIL.ml_item_err = ML_ITEM_ERR;
      console.warn(`[ml-catalogo] ${id} status=${r?.status || "rede"} erro=${ML_ITEM_ERR}`);
      diagMl("http");
      return null;
    }
    const j = await r.json().catch(() => null);
    if (!j || typeof j !== "object") { diagMl("outros"); return null; }
    ML_FUNIL.cat_api_200++; ML_FUNIL.status_item_ok = ML_FUNIL.cat_api_200; ML_FUNIL.status_item = "ok";
    const vencedor = j.buy_box_winner && typeof j.buy_box_winner === "object" ? j.buy_box_winner : {};
    const idDe = (v) => { const m = String(v || "").match(/MLB-?(\d{8,12})/i); return m ? "MLB" + m[1] : null; };
    const titulo = txt(j.name || j.title || vencedor.title || "");
    const foto = fotoCatalogoMl(j.pictures) || fotoMl(vencedor.thumbnail || j.thumbnail || null);
    const precoBuyBox = parsePrecoMl(j.buy_box_winner?.price);
    const precoData = parsePrecoMl(j.price);
    const notaCatalogo = primeiroNumeroMl(j.rating_average, j.reviews?.rating_average, j.rating?.average,
      j.rating?.rating_average, vencedor.rating_average);
    const reviewsCatalogo = primeiroNumeroMl(j.total_reviews, j.reviews_total, j.reviews?.total,
      j.reviews?.paging?.total, j.rating?.count, j.rating?.total, j.review_count);
    // v263: HTML do runner so se faltar preco/nota/reviews no catalogo,
    // preenchendo so o nulo (catalogo nao e sobrescrito pela pagina).
    const precoCatalogo = precoBuyBox ?? precoData;
    const reviewsApi = (notaCatalogo == null || reviewsCatalogo == null)
      ? await reviewsProdutoMl(id) : { nota: null, reviews_total: null };
    const notaBase = notaCatalogo ?? reviewsApi.nota;
    const reviewsBase = reviewsCatalogo ?? reviewsApi.reviews_total;
    const precisaHtml = precoCatalogo == null || notaBase == null || reviewsBase == null;
    const htmlBruto = precisaHtml ? await htmlCanonicoMl(id)
      : { status: "sem_necessidade", preco: null, nota: null, reviews_total: null };
    const html = { preco: parsePrecoMl(htmlBruto.preco), nota: htmlBruto.nota, reviews_total: htmlBruto.reviews_total };
    const mescla = mesclarProvaMl(
      { preco: precoCatalogo, nota: notaBase, reviews_total: reviewsBase },
      html, parsePrecoMl(oferta?.preco_tg));
    const preco = mescla.preco, nota = mescla.nota, reviews = mescla.reviews_total;
    const precoFonte = mescla.preco_fonte, provaFonte = mescla.prova_fonte;
    const origemValidacao = mescla.origem_validacao;
    const produtoUrl = `https://www.mercadolivre.com.br/p/${id}`;
    const item = itemMlDeDados({ fonte: "ml_telegram_catalogo_api", titulo, foto, preco,
      permalink: produtoUrl, item_id_ml: idDe(vencedor.item_id || vencedor.id) || oferta?.item_id || id,
      catalog_product_id: id, categoria_ml: txt(j.domain_id || j.category_id || vencedor.category_id),
      origem_validacao: origemValidacao, preco_fonte: precoFonte, prova_fonte: provaFonte,
      nota, reviews_total: reviews,
      vendidos: primeiroNumeroMl(vencedor.sold_quantity, j.sold_quantity),
      caracteristicas: caracteristicasCatalogoMl(j, titulo) });
    item.link = `${produtoUrl}?matt_word=saic5767404`;
    item.produto_url = produtoUrl;
    ML_FUNIL.ml_ok++;
    return item;
  } catch (e) {
    ML_ITEM_ERR = `catalogo_excecao_${String(e?.message || e).replace(/\s+/g, "_").slice(0, 80)}`;
    ML_FUNIL.ml_item_err = ML_ITEM_ERR;
    console.warn(`[ml-catalogo] ${catalogId} ${ML_ITEM_ERR}`);
    diagMl("outros");
    return null;
  }
}
const tokensTituloMl = (t) => new Set(String(t || "").toLowerCase().normalize("NFD")
  .replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9 ]/g, " ").split(/\s+/)
  .filter((x) => x.length > 2 && !["para", "com", "sem", "mercado", "livre", "oferta", "promocao"].includes(x)));
function tituloCombinaMl(consulta, resultado) {
  const a = tokensTituloMl(consulta), b = tokensTituloMl(resultado);
  if (!a.size || !b.size) return false;
  let comuns = 0; for (const x of a) if (b.has(x)) comuns++;
  return comuns >= 2 && comuns / Math.min(a.size, b.size) >= 0.34;
}
// Anuncio comum sem /p/: busca o catalogo oficial pelo titulo limpo e
// so aceita resultado com foto/id e titulo compativel (identidade).
async function buscarCatalogoMl(tituloLimpo, oferta = {}) {
  try {
    const titulo = txt(tituloLimpo);
    if (!titulo || titulo.length < 8) { diagMl("sem_id"); return null; }
    if (ML_CONSULTAS >= 20) { contarDescarte(ML_DESCARTADOS, "teto_consultas"); diagMl("outros"); return null; }
    ML_CONSULTAS++; ML_FUNIL.ml_consultados = ML_CONSULTAS;
    const r = await mlFetch(`/products/search?status=active&site_id=MLB&q=${encodeURIComponent(titulo)}&limit=3`).catch(() => null);
    if (!r?.ok) {
      if (r?.status === 403) ML_FUNIL.ml_403++;
      ML_FUNIL.status_item = r ? `http_${r.status}` : "rede"; ML_FUNIL.status_item_erro++;
      const je = r ? await r.json().catch(() => null) : null;
      ML_ITEM_ERR = erroCurto(je, r?.status || "rede"); ML_FUNIL.ml_item_err = ML_ITEM_ERR;
      console.warn(`[ml-catalogo-busca] status=${r?.status || "rede"} erro=${ML_ITEM_ERR}`);
      diagMl("http");
      return null;
    }
    ML_FUNIL.cat_api_200++; ML_FUNIL.status_item_ok = ML_FUNIL.cat_api_200; ML_FUNIL.status_item = "ok";
    const j = await r.json().catch(() => null);
    const lista = Array.isArray(j?.results) ? j.results : (Array.isArray(j) ? j : []);
    const escolhido = lista.find((x) => x && /^MLB\d{8,12}$/i.test(String(x.id || ""))
      && Array.isArray(x.pictures) && x.pictures.length
      && tituloCombinaMl(titulo, x.name || x.title || "")) || null;
    if (!escolhido) {
      ML_ITEM_ERR = `catalogo_busca_sem_compativel_${lista.length}`;
      ML_FUNIL.ml_item_err = ML_ITEM_ERR;
      console.warn(`[ml-catalogo-busca] ${ML_ITEM_ERR}`);
      diagMl("sem_id");
      return null;
    }
    return produtoCatalogoMl(String(escolhido.id).toUpperCase(), oferta);
  } catch (e) {
    ML_ITEM_ERR = `catalogo_busca_excecao_${String(e?.message || e).replace(/\s+/g, "_").slice(0, 80)}`;
    ML_FUNIL.ml_item_err = ML_ITEM_ERR;
    console.warn(`[ml-catalogo-busca] ${ML_ITEM_ERR}`);
    diagMl("outros");
    return null;
  }
}
const UA_NAVEGADOR = "Mozilla/5.0 (Linux; Android 13; SM-S918B) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Mobile Safari/537.36";
const ehHostMl = (h) => /(^|\.)mercadolivre\.com(\.br)?$/i.test(h)
  || /(^|\.)mercadolibre\.com(\.[a-z]{2})?$/i.test(h) || /(^|\.)meli\.la$/i.test(h);
// IDs de um texto/URL: catalogo /p/ separado; item por pdp_filters,
// produto.../MLB-, item_id/shared_item/wid e MLB 9-12 mais frequente.
function idsDeTexto(texto) {
  const t = dec(String(texto || ""));
  const itens = [], catalogos = [];
  const addI = (n) => { const id = "MLB" + n; if (!itens.includes(id)) itens.push(id); };
  for (const m of t.matchAll(/\/p\/(MLB\d{8,12})/gi)) { const c = m[1].toUpperCase(); if (!catalogos.includes(c)) catalogos.push(c); }
  for (const m of t.matchAll(/pdp_filters=item_id%3A\(?(MLB-?\d{8,12})\)?/gi)) addI(m[1].replace(/\D/g, ""));
  for (const m of t.matchAll(/pdp_filters=item_id:\(?(MLB-?\d{8,12})\)?/gi)) addI(m[1].replace(/\D/g, ""));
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
const textoHtmlTelegram = (html) => dec(String(html || "")
  .replace(/<br\s*\/?>/gi, "\n").replace(/<\/p>/gi, "\n")
  .replace(/<[^>]+>/g, " ")).replace(/[ \t]+/g, " ")
  .replace(/\n\s*\n+/g, "\n").trim();
function precoTelegram(texto) {
  const t = String(texto || "");
  const valor = (s) => numeroMl(s);
  const final = t.match(/\b(?:por|à vista|a vista|no pix|pix)\s*:?\s*R\$\s*([\d.]+(?:,\d{2})?)/i);
  if (final) return valor(final[1]);
  const valores = [];
  for (const m of t.matchAll(/R\$\s*([\d.]+(?:,\d{2})?)/gi)) {
    const antes = t.slice(Math.max(0, m.index - 32), m.index).toLowerCase();
    const depois = t.slice(m.index, m.index + 48).toLowerCase();
    if (/\d+\s*x\s*$/.test(antes) || /parcela|parcelado/.test(antes + depois)) continue;
    if (/\bde\s*$/.test(antes) || /cupom|desconto de|frete/.test(antes)) continue;
    const v = valor(m[1]);
    if (v != null && v >= 5 && v <= 5000) valores.push(v);
  }
  return valores.length === 1 ? valores[0] : null;
}
function tituloTelegram(texto) {
  const linhas = String(texto || "").split(/\n+/)
    .map((x) => x.replace(/https?:\/\/\S+/gi, " ")
      .replace(/R\$\s*[\d.]+(?:,\d{2})?/gi, " ")
      .replace(/\b(cupom|codigo|frete gratis|mercado livre|promocao|oferta)\b.*$/i, " ")
      .replace(/^[^\p{L}\p{N}]+/u, "").replace(/\s+/g, " ").trim())
    .filter((x) => x.length >= 12 && x.length <= 220 && /[a-zà-ÿ]{3}/i.test(x)
      && !/mais grupos|grupos de ofertas|cupons:/i.test(x));
  return linhas[0] || null;
}
function tituloSlugMl(url) {
  try {
    const u = new URL(String(url || ""));
    const partes = u.pathname.split("/").map((x) => {
      try { return decodeURIComponent(x); } catch { return x; }
    }).filter(Boolean);
    const slug = partes.find((x) => x.includes("-") && !/^(MLB-?\d+|social|sec|p)$/i.test(x)
      && !/^MLB-?\d+/i.test(x)) || "";
    const titulo = slug.replace(/-MLB-?\d+.*$/i, "").replace(/_JM$/i, "")
      .replace(/[-_]+/g, " ").replace(/\s+/g, " ").trim();
    return titulo.split(/\s+/).length >= 3 ? titulo : null;
  } catch { return null; }
}
// Captura enriquecida por post (ultimos 50/canal via ?before=): texto
// .tgme_widget_message_text + preco/titulo + links ML/meli.la; saida
// /ofertas/ /d/ /promocoes/ so em post que cita Mercado Livre/ML.
function ofertasMlTelegram(html, limitePosts = 50) {
  const bruto = String(html || "");
  const posts = bruto.split(/tgme_widget_message_wrap/).slice(1);
  const blocos = posts.length ? posts.slice(-Math.max(0, limitePosts)) : [bruto];
  const achadas = [];
  for (const bloco of blocos) {
    try {
      const ini = bloco.indexOf("tgme_widget_message_text");
      let trecho = bloco;
      if (ini >= 0) {
        const abertura = bloco.indexOf(">", ini);
        const resto = abertura >= 0 ? bloco.slice(abertura + 1) : bloco.slice(ini);
        const fim = resto.search(/tgme_widget_message_(footer|views|date|info|reactions|reply)/i);
        trecho = fim > 0 ? resto.slice(0, fim) : resto;
      }
      const texto = textoHtmlTelegram(trecho);
      const citaMl = /mercado\s*livre/i.test(texto) || /\bML\b/.test(texto);
      const ofertaBase = { texto_post: texto.slice(0, 1200), preco_tg: precoTelegram(texto),
        titulo_tg: tituloTelegram(texto) };
      const urlsBloco = [];
      for (const m of dec(bloco).matchAll(/href="(https?:\/\/[^"]+)"/gi)) urlsBloco.push(m[1]);
      for (const m of dec(bloco).matchAll(/https?:\/\/[^\s"'<>\\]+/gi)) urlsBloco.push(m[0]);
      for (const bruta of urlsBloco) {
        try {
          const u = new URL(bruta.replace(/[),.;]+$/g, ""));
          if (ehHostMl(u.hostname) || (citaMl && /\/(ofertas|promocoes|d)\//i.test(u.pathname)))
            achadas.push({ ...ofertaBase, url: u.toString() });
        } catch { continue; }
      }
    } catch { continue; }
  }
  const porUrl = new Map();
  for (const o of achadas) {
    const antiga = porUrl.get(o.url);
    if (!antiga || (o.texto_post || "").length > (antiga.texto_post || "").length) porUrl.set(o.url, o);
  }
  return [...porUrl.values()];
}

const normFonte = (t) => String(t || "").toLowerCase().normalize("NFD")
  .replace(/[\u0300-\u036f]/g, "").replace(/\s+/g, " ").trim();
const SATURADO_SHOPEE_FONTE = /\b(potes?|hermeticos?|escorredor|ralador|fatiador|descascador|forma de gelo|mini processador|porta tempero|suporte detergente|tabua de corte|peneira|espremedor|garrafa termica|copo termico|stanley|organizador(?:a|es|as)?|caixa organizadora|sapateira|cabide|cesto|prateleira|necessaire|capinha|pelicula|ring light|anel de luz|fitas? (de )?led)\b/;
const PASSIVO_FONTE = /\b(camiseta|camisa social|blusa|vestido|calca jeans|legging|bermuda|saia|jaqueta|moletom|tenis|sapato|sandalia|chinelo|bota|relogio|smartwatch|joia|semijoia|bijuteria|colar|brinco|anel|capinha|capa de celular|serum|perfume|creme|maquiagem|batom|suplemento|ebook|curso|livro|sofa|guarda roupa|armario|estante|colchao)\b/;
function tituloBloqueadoFonte(titulo) {
  const n = normFonte(titulo);
  if (!n) return true;
  const contextoDemo = /\b(organizador|suporte|sapateira|dispenser|porta)\b/.test(n);
  if (SATURADO_SHOPEE_FONTE.test(n)) return true; // v270 anti-saturados Shopee
  if (PASSIVO_FONTE.test(n) && !contextoDemo) return true;
  return false;
}
function scoreFonte(titulo, preco) {
  const n = normFonte(titulo);
  let score = 0;
  if (/pochete|bolsa transversal|bolsa tiracolo|mochila antirroubo|colete|carteira porta|bolsa organizadora|bolsos|compartimento|divisoria|antirroubo|de perna|de cintura|peitoral/.test(n)) score += 45;
  if (/giratorio|dobravel|magnetico|retratil|portatil|sem fio|dispenser|automatico|eletric|recarregavel|sensor|ajustavel|multifuncional|aspirador|vaporizador|massageador|suporte|sanduicheira|ventilador/.test(n)) score += 35;
  if (preco != null && preco >= 29.9 && preco <= 1499.9) score += 20;
  return score;
}
function ofertasShopeeTelegram(html, canal = "", limitePosts = 25) {
  const bruto = String(html || "");
  const posts = bruto.split(/tgme_widget_message_wrap/).slice(1);
  const blocos = posts.length ? posts.slice(-Math.max(0, limitePosts)) : [bruto];
  const achadas = [];
  for (const bloco of blocos) {
    try {
      const ini = bloco.indexOf("tgme_widget_message_text");
      let trecho = bloco;
      if (ini >= 0) {
        const abertura = bloco.indexOf(">", ini);
        const resto = abertura >= 0 ? bloco.slice(abertura + 1) : bloco.slice(ini);
        const fim = resto.search(/tgme_widget_message_(footer|views|date|info|reactions|reply)/i);
        trecho = fim > 0 ? resto.slice(0, fim) : resto;
      }
      const textoTodo = textoHtmlTelegram(trecho);
      const anchors = [...dec(trecho).matchAll(/href="(https?:\/\/[^"]+)"/gi)];
      const urls = anchors.map((m) => ({ url: m[1], indice: m.index || 0 }));
      for (const m of dec(trecho).matchAll(/https?:\/\/[^\s"'<>\\]+/gi))
        if (!urls.some((x) => x.url === m[0])) urls.push({ url: m[0], indice: m.index || 0 });
      for (const itemUrl of urls) {
        let u;
        try { u = new URL(itemUrl.url.replace(/[),.;]+$/g, "")); } catch { continue; }
        const host = u.hostname.toLowerCase();
        if (!["s.shopee.com.br", "shopee.com.br", "www.shopee.com.br", "shopee.achados.me"].includes(host)) continue;
        if (host.includes("shopee.com.br") && host !== "s.shopee.com.br"
          && !/\/(product\/\d+\/\d+|[^?#]*-i\.\d+\.\d+)/i.test(u.pathname)) continue;
        const antesHtml = trecho.slice(Math.max(0, itemUrl.indice - 1400), itemUrl.indice);
        const textoAntes = textoHtmlTelegram(antesHtml);
        const titulo = tituloTelegram(textoAntes) || tituloTelegram(textoTodo);
        const preco = precoTelegram(textoAntes) ?? (urls.length === 1 ? precoTelegram(textoTodo) : null);
        const fotoM = dec(bloco).match(/tgme_widget_message_photo_wrap[^>]*background-image:\s*url\(['"]?(https:\/\/[^'")]+)/i)
          || dec(bloco).match(/<img[^>]+src="(https:\/\/cdn[^"]*telesco\.pe[^"]+)"/i);
        achadas.push({ link: u.toString(), titulo, preco_anunciado: preco,
          foto: fotoM ? fotoM[1] : null,
          fonte: "telegram_shopee", canal, score: scoreFonte(titulo, preco),
          texto_post: textoTodo.slice(0, 800) });
      }
    } catch { continue; }
  }
  const porChave = new Map();
  for (const o of achadas) {
    const chave = o.link.toLowerCase();
    const antiga = porChave.get(chave);
    if (!antiga || (o.score || 0) > (antiga.score || 0)) porChave.set(chave, o);
  }
  return [...porChave.values()];
}
async function coletarTelegramShopee() {
  const todos = [];
  for (const canal of SHOPEE_TG_CANAIS) {
    try {
      const r = await fetchT(`https://t.me/s/${canal}`, { timeoutMs: 8000,
        headers: { "User-Agent": UA_NAVEGADOR, Accept: "text/html", "Accept-Language": "pt-BR,pt;q=0.9" } }).catch(() => null);
      if (!r?.ok) { contarDescarte(TG_SHP_DESCARTADOS, `http_${r?.status || "rede"}`); continue; }
      const html = await r.text().catch(() => "");
      const posts = Math.min(25, idsPostsTelegram(html).length);
      const ofertas = ofertasShopeeTelegram(html, canal, 25);
      ML_FUNIL.tg_shopee_canais_ok++; ML_FUNIL.tg_shopee_posts += posts;
      ML_FUNIL.tg_shopee_links += ofertas.length;
      let aceitas = 0;
      for (const o of ofertas) {
        if (!o.titulo || o.titulo.length < 8) { contarDescarte(TG_SHP_DESCARTADOS, "sem_titulo"); continue; }
        if (tituloBloqueadoFonte(o.titulo)) { contarDescarte(TG_SHP_DESCARTADOS, "categoria_bloqueada_passiva"); continue; }
        if (o.preco_anunciado != null && (o.preco_anunciado < 29.9 || o.preco_anunciado > 1499.9)) {
          contarDescarte(TG_SHP_DESCARTADOS, "preco_fora_faixa"); continue;
        }
        if (o.preco_anunciado != null) ML_FUNIL.tg_shopee_preco_faixa++;
        todos.push(o); aceitas++;
      }
      console.log(`[tg-shopee] canal=${canal} posts=${posts} links=${ofertas.length} aceitas=${aceitas}`);
    } catch (e) { contarDescarte(TG_SHP_DESCARTADOS, "erro_canal"); }
    await pausa(250);
  }
  const mapa = new Map();
  for (const o of todos.sort((a, b) => (b.score || 0) - (a.score || 0))) {
    const chave = normFonte(o.titulo).slice(0, 120);
    if (mapa.has(o.link) || mapa.has(chave)) { contarDescarte(TG_SHP_DESCARTADOS, "duplicado"); continue; }
    mapa.set(o.link, o); mapa.set(chave, o);
  }
  const unicos = [...new Set(mapa.values())].slice(0, 9);
  CANDIDATOS_SHOPEE.push(...unicos);
  ML_FUNIL.tg_shopee_enfileirados = unicos.length;
  return unicos;
}
const TERMOS_TENDENCIA = SHOPEE_KEYWORDS;
function termosTendenciaDeTitulos(titulos, fonte) {
  const mapa = new Map();
  for (const titulo of titulos || []) {
    const n = normFonte(titulo);
    if (tituloBloqueadoFonte(titulo)) continue;
    for (const termo of TERMOS_TENDENCIA) {
      if (!n.includes(termo)) continue;
      const atual = mapa.get(termo) || { termo, fonte, score: 0 };
      atual.score = Math.min(30, atual.score + 10);
      mapa.set(termo, atual);
    }
  }
  return [...mapa.values()];
}
function titulosRss(xml) {
  return [...String(xml || "").matchAll(/<(?:media:)?title[^>]*>(?:<!\[CDATA\[)?([\s\S]*?)(?:\]\]>)?<\/(?:media:)?title>/gi)]
    .map((m) => dec(m[1].replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ").trim())
    .filter((t) => t.length >= 8 && !/^(youtube|pinterest|shopee)$/i.test(t)).slice(0, 40);
}
async function coletarTendenciasRss() {
  const termos = [];
  for (const handle of ["oachadosdodia", "achadinhosdapiaoficial"]) {
    try {
      const pagina = await fetchT(`https://www.youtube.com/@${handle}`, { timeoutMs: 8000,
        headers: { "User-Agent": UA_NAVEGADOR, Accept: "text/html", "Accept-Language": "pt-BR,pt;q=0.9" } }).catch(() => null);
      const html = pagina?.ok ? await pagina.text().catch(() => "") : "";
      const channelId = (html.match(/"channelId":"(UC[A-Za-z0-9_-]{20,})"/)
        || html.match(/"externalId":"(UC[A-Za-z0-9_-]{20,})"/)
        || html.match(/youtube\.com\/channel\/(UC[A-Za-z0-9_-]{20,})/) || [])[1];
      if (!channelId) continue;
      const rss = await fetchT(`https://www.youtube.com/feeds/videos.xml?channel_id=${encodeURIComponent(channelId)}`,
        { timeoutMs: 8000, headers: { "User-Agent": UA_NAVEGADOR, Accept: "application/atom+xml,text/xml" } }).catch(() => null);
      if (!rss?.ok) continue;
      const xml = await rss.text().catch(() => "");
      ML_FUNIL.yt_rss_ok++;
      termos.push(...termosTendenciaDeTitulos(titulosRss(xml), `youtube_rss_${handle}`));
    } catch {}
    await pausa(250);
  }
  try {
    const rss = await fetchT("https://www.pinterest.com/mofdomingues0239/shopee.rss",
      { timeoutMs: 8000, headers: { "User-Agent": UA_NAVEGADOR, Accept: "application/rss+xml,text/xml" } }).catch(() => null);
    if (rss?.ok) {
      const xml = await rss.text().catch(() => "");
      const titulos = titulosRss(xml);
      if (titulos.length) ML_FUNIL.pin_rss_ok++;
      termos.push(...termosTendenciaDeTitulos(titulos, "pinterest_rss_board_shopee"));
    }
  } catch {}
  const mapa = new Map();
  for (const t of termos) {
    const atual = mapa.get(t.termo);
    if (!atual || t.score > atual.score) mapa.set(t.termo, t);
    else atual.score = Math.min(40, atual.score + 5);
  }
  TENDENCIAS = [...mapa.values()].sort((a, b) => b.score - a.score).slice(0, 20);
  ML_FUNIL.tendencias_termos = TENDENCIAS.length;
  console.log(`[tendencias] yt_ok=${ML_FUNIL.yt_rss_ok}/${ML_FUNIL.yt_rss_fontes} pin_ok=${ML_FUNIL.pin_rss_ok}/${ML_FUNIL.pin_rss_fontes} termos=${TENDENCIAS.length}`);
  return TENDENCIAS;
}
function selecionarProcesso6(itens) {
  const lista = Array.isArray(itens) ? itens : [];
  const loja = (x) => x.loja || (/shopee/i.test(String(x.link || "")) ? "shopee"
    : /mercadolivre|meli\.la|ml\.achados/i.test(String(x.link || "")) ? "mercadolivre" : "outro");
  const marcados = lista.filter((x) => x.processo6);
  const fonte = marcados.length ? marcados : lista;
  return { shopee: fonte.filter((x) => loja(x) === "shopee").slice(0, 3),
    mercadolivre: fonte.filter((x) => loja(x) === "mercadolivre").slice(0, 3) };
}
const idsPostsTelegram = (html) => [...String(html || "").matchAll(/data-post="[^"/]+\/(\d+)"/g)].map((m) => Number(m[1]));
// Redirect manual ate 6 saltos lendo Location; HTML 200 intermediario
// (/sec/, /social/, canais) e varrido por catalogo/item. Nao chama API.
async function resolverOfertaMl(oferta, debug = false) {
  let atual = String(oferta?.url || ""), final = atual, catalogId = null, itemId = null;
  try {
    for (let hop = 0; hop <= 6 && atual; hop++) {
      const direto = idsDeTexto(atual);
      if (direto.catalogos.length || direto.itens.length) {
        catalogId = direto.catalogos[0] || null; itemId = direto.itens[0] || null; final = atual; break;
      }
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
        const html = await lerTextoLimitado(r);
        const achados = idsDeTexto(html);
        catalogId = achados.catalogos[0] || null; itemId = achados.itens[0] || null;
        try { const uf = new URL(final);
          ML_FUNIL.resolucoes.push({ status: r.status, host: uf.hostname.slice(0, 60),
            caminho: uf.pathname.slice(0, 100), chaves_query: [...uf.searchParams.keys()].slice(0, 12).join(",").slice(0, 120),
            tem_mlb: !!(catalogId || itemId) });
        } catch {}
      } else { try { await r.body?.cancel(); } catch {} }
      break;
    }
  } catch { /* item isolado */ }
  const resolvida = { ...oferta, url_final: final, catalog_id: catalogId, item_id: itemId,
    titulo_busca: tituloSlugMl(final) || oferta?.titulo_tg || null };
  if (debug) console.log(`[TG_DEBUG] ${String(oferta?.url || "").slice(0, 120)} -> ${String(final).slice(0, 160)} -> ${catalogId || itemId || "sem_id"}`);
  return resolvida;
}

function classificarMl(item) {
  if (!item) return null;
  const completo = item.nota != null && item.reviews_total != null;
  if (completo && preFiltro(item).ok) return item;
  const semReviews = item.reviews_total == null;
  const provaAbaixo = (item.nota != null && item.nota < 4.5)
    || (item.reviews_total != null && item.reviews_total < 10);
  // v233: catalogo sem reviews entra revisao na Curadoria se titulo/foto/preco/ganho ok.
  if (semReviews && !provaAbaixo && txt(item.nome || item.titulo)
    && item.preco >= ML_PRECO_MIN && item.preco <= ML_PRECO_MAX
    && /^https?:\/\//i.test(String(item.foto || "")) && Number(item.ganho_estimado) >= ganhoMinMl()) {
    return { ...item, revisao_curadoria_ml: true };
  }
  return null;
}
async function processarResolvidasMl(resolvidas, tetoLocal) {
  const out = [], vistos = new Set();
  for (const oferta of resolvidas) {
    try {
      if (ML_CONSULTAS >= tetoLocal) { contarDescarte(ML_DESCARTADOS, "teto_consultas"); diagMl("outros"); continue; }
      const chave = oferta.catalog_id || oferta.item_id
        || String(oferta.titulo_busca || "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
      if (!chave) { contarDescarte(ML_DESCARTADOS, "sem_id"); diagMl("sem_id"); continue; }
      if (vistos.has(chave)) { contarDescarte(ML_DESCARTADOS, "duplicado_rodada"); diagMl("dup"); continue; }
      vistos.add(chave);
      if ((oferta.catalog_id && ML_SEEN.has(oferta.catalog_id))
        || (oferta.item_id && ML_SEEN.has(oferta.item_id))) {
        contarDescarte(ML_DESCARTADOS, "seen"); diagMl("dup"); continue;
      }
      ML_FUNIL.avaliados++;
      ML_DIAG_CONTADO = false;
      const item = oferta.catalog_id
        ? await produtoCatalogoMl(oferta.catalog_id, oferta)
        : await buscarCatalogoMl(oferta.titulo_busca, oferta);
      if (!item) { ML_FUNIL.descartados_sem_dados++; contarDescarte(ML_DESCARTADOS, "sem_dados");
        if (!ML_DIAG_CONTADO) diagMl(oferta.catalog_id || oferta.item_id ? "outros" : "sem_id");
        continue; }
      if (item.catalog_product_id && ML_SEEN.has(item.catalog_product_id)) {
        contarDescarte(ML_DESCARTADOS, "seen"); diagMl("dup"); continue;
      }
      const classificado = classificarMl(item);
      if (classificado) {
        if (classificado.revisao_curadoria_ml) {
          const faltas = [item.nota == null ? "nota_ausente" : null,
            item.reviews_total == null ? "reviews_ausente" : null].filter(Boolean).join("+") || "prova_incompleta";
          console.log(`[ML_REVISAO_CURADORIA] id=${item.catalog_product_id || item.item_id_ml || chave} motivo=${faltas} preco=${item.preco ?? "null"} nota=${item.nota ?? "null"} reviews=${item.reviews_total ?? "null"} titulo=${String(item.titulo || item.nome || "").slice(0, 35)}`);
        }
        out.push(classificado); continue;
      }
      const idDiag = item.catalog_product_id || item.item_id_ml || chave;
      if (!(Number(item.preco) > 0)) {
        ML_FUNIL.descartados_preco++; contarDescarte(ML_DESCARTADOS, "sem_preco"); diagMl("sem_preco");
      } else if (!(item.preco >= ML_PRECO_MIN && item.preco <= ML_PRECO_MAX)) {
        ML_FUNIL.descartados_preco++; contarDescarte(ML_DESCARTADOS, "preco");
        diagMl("faixa_preco", { id: idDiag, preco: item.preco, titulo: item.titulo || item.nome });
        console.log(`[ML_PRECO_FORA] ${idDiag} | preco_lido=${item.preco} | titulo=${String(item.titulo || item.nome || "").slice(0, 35)}`);
      } else if (item.nota == null || item.reviews_total == null || item.nota < 4.5 || item.reviews_total < 10) {
        ML_FUNIL.descartados_nota_reviews++; contarDescarte(ML_DESCARTADOS, "nota_reviews");
        diagMl("review", { id: idDiag, nota: item.nota, reviews_total: item.reviews_total, titulo: item.titulo || item.nome });
      } else if (!(Number(item.ganho_estimado) >= ganhoMinMl())) {
        ML_FUNIL.descartados_ganho++; contarDescarte(ML_DESCARTADOS, "ganho"); diagMl("comissao");
      } else { ML_FUNIL.descartados_outros++; contarDescarte(ML_DESCARTADOS, "outros"); diagMl("outros"); }
    } catch { contarDescarte(ML_DESCARTADOS, "erro_item"); diagMl("outros"); continue; }
    await pausa(400);
  }
  return out;
}
async function coletarFilaWhatsAppProcesso6() {
  try {
    const r = await fetchT(`${WORKER_URL}/api/fila-bruta-wpp`, { headers: cab() }).catch(() => null);
    const j = r?.ok ? await r.json().catch(() => null) : null;
    const itens = Array.isArray(j?.itens) ? j.itens : [];
    const processo = selecionarProcesso6(itens);
    ML_FUNIL.wpp_fila_total = Number(j?.total) || itens.length;
    ML_FUNIL.wpp_shopee_brutos = itens.filter((x) => (x.loja || (/shopee/i.test(String(x.link || "")) ? "shopee" : "")) === "shopee").length;
    ML_FUNIL.wpp_processo_shopee = processo.shopee.length;
    ML_FUNIL.wpp_processo_ml = processo.mercadolivre.length;
    ML_FUNIL.ml_wpp = processo.mercadolivre.length;
    for (const x of processo.shopee) {
      const titulo = txt(x.titulo);
      const preco = x.preco_anunciado != null ? Number(x.preco_anunciado) : null;
      if (titulo && !tituloBloqueadoFonte(titulo)
        && !(preco != null && (preco < 29.9 || preco > 1499.9))) {
        CANDIDATOS_SHOPEE.push({ link: String(x.link || ""), titulo,
          foto: /^https:\/\//i.test(String(x.foto || x.imagem || "")) ? String(x.foto || x.imagem) : null,
          preco_anunciado: preco, fonte: "whatsapp_shopee", grupo: x.grupo || null,
          score: scoreFonte(titulo, preco) });
        ML_FUNIL.wpp_shopee_enfileirados++;
      }
      ML_WPP_ACK.push({ link: String(x.link || ""), id: "", motivo: "processo6_shopee_candidato" });
    }
    WPP_ML_OFERTAS = processo.mercadolivre.map((x) => ({
      url: String(x.link || ""), texto_post: String(x.titulo || ""),
      preco_tg: x.preco_anunciado != null ? Number(x.preco_anunciado) : null,
      titulo_tg: txt(x.titulo), fonte_wpp: true }));
    // ACK ML so se token ja provado; sem token fica na fila p/ proxima.
    if (ML_TOKEN_CACHE || ML_ACCESS_TOKEN) {
      for (const x of processo.mercadolivre)
        ML_WPP_ACK.push({ link: String(x.link || ""), id: "", motivo: "processo6_ml_avaliado" });
    } else {
      WPP_ML_OFERTAS = [];
    }
    console.log(`[wpp-processo6] fila=${ML_FUNIL.wpp_fila_total} shopee=${processo.shopee.length} ml=${processo.mercadolivre.length} ack=${ML_WPP_ACK.length}`);
    return processo;
  } catch (e) {
    console.warn(`[wpp-processo6] ${String(e?.message || e).slice(0, 80)}`);
    return { shopee: [], mercadolivre: [] };
  }
}
async function coletarMlWhatsApp() {
  try {
    const resolvidas = [];
    for (const oferta of WPP_ML_OFERTAS.slice(0, 3)) {
      try { resolvidas.push(await resolverOfertaMl(oferta, false)); } catch { continue; }
      await pausa(400);
    }
    return await processarResolvidasMl(resolvidas, 20);
  } catch (e) {
    console.warn(`[ml-wpp] ${String(e?.message || e).slice(0, 80)}`);
    return [];
  }
}
async function coletarMlListagem() {
  if (!(await tokenMl())) { ML_FUNIL.ml_oauth_erro = ML_OAUTH_ERRO; ML_FUNIL.ml_oauth_fonte = ML_OAUTH_FONTE; ML_FUNIL.erro = "ml_oauth_sem_token"; ML_FUNIL.status_busca = "sem_token"; ML_FUNIL.status_item = "sem_token"; return []; }
  ML_FUNIL.ml_oauth_erro = ML_OAUTH_ERRO; ML_FUNIL.ml_oauth_fonte = ML_OAUTH_FONTE;
  let ofertas = [];
  for (const canal of ML_CANAIS_TG) {
    try {
      let pagina = canal, postsVistos = 0, achadasCanal = [], statusCanal = null;
      for (let p = 0; p < 4 && postsVistos < 50; p++) {
        const r = await fetchT(pagina, { headers: { "User-Agent": UA_NAVEGADOR,
          Accept: "text/html", "Accept-Language": "pt-BR,pt;q=0.9" } }).catch(() => null);
        if (!r?.ok) { statusCanal = r?.status || "rede"; break; }
        statusCanal = r.status;
        const html = await r.text().catch(() => "");
        const ids = idsPostsTelegram(html);
        const restantes = Math.max(0, 50 - postsVistos);
        achadasCanal.push(...ofertasMlTelegram(html, restantes));
        postsVistos += Math.min(ids.length, restantes);
        if (!ids.length) break;
        pagina = `${canal}?before=${Math.min(...ids)}`;
        await pausa(400);
      }
      const mapa = new Map();
      for (const o of achadasCanal) if (!mapa.has(o.url)) mapa.set(o.url, o);
      achadasCanal = [...mapa.values()].slice(0, 50);
      if (statusCanal !== 200) { ML_FUNIL.erros_busca++; ML_FUNIL.erro = `telegram_http_${statusCanal}`;
        ML_FUNIL.status_busca = `http_${statusCanal}`;
        ML_FUNIL.buscas.push({ termo: canal, status: statusCanal, encontrados: 0, urls_tg: 0 });
        console.warn(`[ml-telegram] HTTP ${statusCanal} canal=${canal}`); continue; }
      ML_FUNIL.status_busca = "ok";
      ML_FUNIL.buscas.push({ termo: canal, status: 200, encontrados: achadasCanal.length, urls_tg: achadasCanal.length });
      console.log(`[ml-telegram] canal=${canal} posts=${postsVistos} urls_ml=${achadasCanal.length}`);
      ofertas.push(...achadasCanal);
    } catch (e) { ML_FUNIL.erros_busca++; console.warn(`[ml-telegram] canal=${canal}: ${e.message}`); }
    await pausa(400);
  }
  const mapaOfertas = new Map();
  for (const o of ofertas) {
    const antiga = mapaOfertas.get(o.url);
    if (!antiga || (o.texto_post || "").length > (antiga.texto_post || "").length) mapaOfertas.set(o.url, o);
  }
  ofertas = [...mapaOfertas.values()];
  ML_FUNIL.ml_tg = ofertas.length;
  ML_FUNIL.urls_tg = ofertas.length; ML_FUNIL.encontrados = ofertas.length;
  if (!ofertas.length && !ML_FUNIL.erro) ML_FUNIL.erro = "telegram_sem_urls_ml";
  const candidatas = [];
  for (const o of ofertas) {
    if (o.preco_tg != null && (o.preco_tg < ML_PRECO_MIN || o.preco_tg > ML_PRECO_MAX)) {
      ML_FUNIL.descartados_preco++; contarDescarte(ML_DESCARTADOS, "preco_postagem");
      diagMl("faixa_preco", { id: "postagem", preco: o.preco_tg, titulo: o.titulo_tg });
      continue;
    }
    candidatas.push(o);
  }
  candidatas.sort((a, b) => (a.preco_tg == null) - (b.preco_tg == null));
  if (candidatas.length > 40) {
    for (let i = 40; i < candidatas.length; i++) { contarDescarte(ML_DESCARTADOS, "teto_resolucao"); diagMl("outros"); }
  }
  const resolvidas = [];
  for (let i = 0; i < Math.min(candidatas.length, 40); i++) {
    try { resolvidas.push(await resolverOfertaMl(candidatas[i], i < 4)); } catch { continue; }
    await pausa(400);
  }
  const idsUnicos = new Set(resolvidas.map((o) => o.catalog_id || o.item_id).filter(Boolean));
  ML_FUNIL.ids_mlb = idsUnicos.size;
  if (ofertas.length && !idsUnicos.size && !ML_FUNIL.erro) ML_FUNIL.erro = "telegram_sem_ids_mlb";
  const tg = await processarResolvidasMl(resolvidas, 10); // reserva 10 p/ WhatsApp
  const wpp = await coletarMlWhatsApp().catch(() => []);
  const out = dedupe([...tg, ...wpp]);
  ML_FUNIL.ml_standby = out.filter((x) => !x.revisao_curadoria_ml).length;
  ML_FUNIL.ml_quarentena = out.filter((x) => x.revisao_curadoria_ml).length; ML_FUNIL.ml_revisao_curadoria = ML_FUNIL.ml_quarentena;
  console.log(`[ml] urls_tg=${ofertas.length} ids_mlb=${idsUnicos.size} cat_api_200=${ML_FUNIL.cat_api_200} html_tentados=${ML_FUNIL.html_tentados} html_ok=${ML_FUNIL.html_ok} html_com_prova=${ML_FUNIL.html_com_prova} html_bloqueado=${ML_FUNIL.html_bloqueado} html_teto=${ML_FUNIL.html_teto} standby=${ML_FUNIL.ml_standby} quarentena=${ML_FUNIL.ml_quarentena}`);
  return out;
}
// ---- Shopee: max 1 GraphQL assinada ou fallback Worker sem Secrets ----
function itemShopeeNode(n) {
  const preco = n?.priceMin != null ? Number(n.priceMin) : null;
  const fracao = n?.commissionRate ?? n?.sellerCommissionRate ?? n?.shopeeCommissionRate;
  let comissaoPct = fracao != null ? Number(fracao) : null;
  if (comissaoPct != null && comissaoPct <= 1) comissaoPct *= 100;
  if (comissaoPct != null && !(comissaoPct > 1 && comissaoPct <= 80)) comissaoPct = null;
  return { loja: "shopee", fonte: "shopee_open_api", metodo_shopee: n?._lane || null, nome: n?.productName || null,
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
function avaliarShopeeBrutos(brutos) {
  const out = [];
  ML_FUNIL.shopee_brutos = brutos.length;
  ML_FUNIL.shopee_lanes = {}; // v343 funil por metodo/lane
  const vistosShp = new Set();
  for (const raw of brutos) {
    try {
      const i = raw?.productName ? itemShopeeNode(raw) : { ...raw, fonte: "shopee_open_api" };
      const laneShp = raw?._lane || i.metodo_shopee || "api";
      if (!ML_FUNIL.shopee_lanes[laneShp]) ML_FUNIL.shopee_lanes[laneShp] = { brutos: 0, ok: 0 };
      ML_FUNIL.shopee_lanes[laneShp].brutos++;
      const sombraOk = i.foto && i.nome && i.preco >= 39.9 && i.preco <= 129.9
        && i.nota >= 4.8 && i.vendidos >= 150 && i.vendidos <= 25000
        && Number(i.ganho_estimado) >= 5.5;
      if (sombraOk) ML_FUNIL.shopee_sombra++;
      const pre = preFiltro(i);
      if (tituloBloqueadoFonte(i.nome)) pre.motivos.push("saturado_shopee"); // v307 API tambem passa no anti-saturado
      if (!(Number(i.comissao_pct) >= 14)) pre.motivos.push("comissao_abaixo_14"); // v307 gate oficial
      pre.ok = !pre.motivos.length;
      const chaveShp = String((i.shop_id && i.item_id) ? `${i.shop_id}:${i.item_id}` : (i.item_id || i.produto_url || i.link || "")).toLowerCase();
      const duplicadoShp = !!(chaveShp && (vistosShp.has(chaveShp)
        || (i.shop_id && i.item_id && SHOPEE_SEEN.has(`shopee_${i.shop_id}_${i.item_id}`)))); // v307 seen nao volta
      if (chaveShp) vistosShp.add(chaveShp);
      if (pre.ok && !duplicadoShp) { ML_FUNIL.shopee_oficial++; ML_FUNIL.shopee_lanes[laneShp].ok++; out.push(i); }
      else {
        contarDescarte(SHP_DESCARTADOS, duplicadoShp ? "duplicado" : /preco/.test(pre.motivos[0]||"") ? "fora_faixa_preco" : /nota/.test(pre.motivos[0]||"") ? "bloqueio_nota_null" : /link|url/.test(pre.motivos[0]||"") ? "erro_link_afiliado" : (pre.motivos[0] || "fora_filtro_oficial"));
        let motivoDiag = "outros";
        if (duplicadoShp) motivoDiag = "dup";
        else if (!(Number(i.preco) >= 29.9 && Number(i.preco) <= 1499.9)) motivoDiag = "preco";
        else if (!(Number(i.nota) >= 4.8)) motivoDiag = "nota";
        else if (!(Number(i.vendidos) >= 150 && Number(i.vendidos) <= 1500)) motivoDiag = "vendas";
        else if (!(Number(i.ganho_estimado) >= 8)) motivoDiag = "comissao";
        diagShp(motivoDiag);
        if (DIAG_AMOSTRAS.shp < 3) {
          DIAG_AMOSTRAS.shp++;
          console.log(`[SHP_DIAG_DESCARTE] itemId=${i.item_id ?? raw?.itemId ?? "null"} price=${i.preco ?? "null"} commissionRate=${i.commissionRate ?? raw?.commissionRate ?? "null"} comissao_pct=${i.comissao_pct ?? "null"} ganho=${i.ganho_estimado ?? "null"} sales=${i.vendidos ?? "null"} ratingStar=${i.nota ?? "null"} motivo=${motivoDiag} motivos=${pre.motivos.join(",") || "duplicado"}`);
        }
      }
    } catch { contarDescarte(SHP_DESCARTADOS, "erro_item"); diagShp("outros"); continue; }
  }
  out.sort((x, y) => (scoreFonte(y.nome, y.preco) + Math.min(40, Number(y.ganho_estimado) || 0))
    - (scoreFonte(x.nome, x.preco) + Math.min(40, Number(x.ganho_estimado) || 0))); // v307 melhor primeiro no teto 3
  ML_FUNIL.shopee_ok = out.length;
  return out;
}
// v307: UMA GraphQL com aliases = candidato (prova) + 3 termos demonstráveis.
// sort2 vendas pagina funda (topo saturado >1500), sort5 comissao AMS,
// sort1 relevancia. Cadencia 1h no Worker; breaker 10000 segue valendo.
// v343 OUTROS metodos AO LADO (a/b/c identicos, mesma 1 chamada/janela):
// cand0..5 lote candidatos TG/WPP com prova; d AMS sem keyword sort5
// pagina funda; e padrao vencedor sort2 pagina funda; f preco desc
// sort3 (ganho>=R$8 mais facil, cota piramide protege); g key seller
// sort2. Lanes novas limit20 (quota/10000: erro parcial nao derruba as
// antigas, pool so falha se vier zero bruto). Filtros intactos.
const SHP_NODES = "nodes { itemId shopId productName imageUrl priceMin priceMax productLink offerLink commissionRate sellerCommissionRate shopeeCommissionRate sales ratingStar }";
// v362 TRAVA PERMANENTE (Joao 01/01 "Corrija p sempre"): a query que
// rendeu (31/12 06:58) tinha 4 aliases/soma de limits 155; a v343/v344
// somou ate 13 aliases/260 e deu System Error 10000 em TODA janela.
// Metodo novo NUNCA soma alias: entra no rodizio entre janelas de 1h.
// Cursor avanca 3 termos/janela no Worker, entao o grupo deriva do idx
// e cicla 0->1->2 sem estado novo. Todos os metodos seguem vivos:
// grupo0 = cand1 + a vendas funda + b AMS comissao + c relevancia
// (formato provado); grupo1 = cand1 + d AMS sem keyword + e padrao
// vencedor + f preco desc; grupo2 = cand ate 3 + g key seller (drena
// candidato TG/WPP). Candidato com prova vai em TODA janela.
const SHP_MAX_ALIASES = 4, SHP_MAX_LIMIT_TOTAL = 155, SHP_MAX_LIMIT_ALIAS = 50;
const grupoShopeeV362 = (idx = 0) => ((Math.floor((Number(idx) || 0) / 3) + 1) % 3 + 3) % 3;
const candMaxShopeeV362 = (idx = 0) => grupoShopeeV362(idx) === 2 ? 3 : 1;
function montarQueryShopeeV362({ idx = 0, pagina = 1, candidatosIds = [] } = {}) {
  const kw = (d) => SHOPEE_KEYWORDS[(idx + d) % SHOPEE_KEYWORDS.length].replace(/["\\]/g, "");
  const pagFunda = [3, 5, 6][Math.max(0, Math.min(2, pagina - 1))];
  const vencedor = TERMOS_PADRAO_VENCEDOR[(idx + pagina) % TERMOS_PADRAO_VENCEDOR.length];
  const grupo = grupoShopeeV362(idx);
  const partes = [], limits = [];
  const add = (alias, args, limit) => { partes.push(`${alias}: productOfferV2(${args}, limit: ${limit}) { ${SHP_NODES} }`); limits.push(limit); };
  (candidatosIds || []).slice(0, candMaxShopeeV362(idx)).forEach((ids, i) => {
    add(`cand${i}`, `itemId: ${Number(ids.itemId)}, shopId: ${Number(ids.shopId)}, page: 1`, 5);
  });
  if (grupo === 0) {
    add("a", `keyword: "${kw(0)}", sortType: 2, page: ${pagFunda}`, 50);
    add("b", `keyword: "${kw(1)}", sortType: 5, isAMSOffer: true, page: 1`, 50);
    add("c", `keyword: "${kw(2)}", sortType: 1, page: 2`, 50);
  } else if (grupo === 1) {
    add("d", `sortType: 5, isAMSOffer: true, page: ${[2, 3, 4][Math.max(0, Math.min(2, pagina - 1))]}`, 20);
    add("e", `keyword: "${vencedor}", sortType: 2, page: ${[4, 5, 6][Math.max(0, Math.min(2, pagina - 1))]}`, 20);
    add("f", `keyword: "${kw(3)}", sortType: 3, page: 2`, 20);
  } else {
    add("g", `keyword: "${kw(4)}", sortType: 2, isKeySeller: true, page: ${pagFunda}`, 20);
  }
  // Fail-closed: query fora do envelope provado nao sai daqui.
  if (partes.length > SHP_MAX_ALIASES || limits.some((l) => l > SHP_MAX_LIMIT_ALIAS)
    || limits.reduce((a, b) => a + b, 0) > SHP_MAX_LIMIT_TOTAL)
    throw new Error(`shopee_query_fora_do_envelope aliases=${partes.length} limit_total=${limits.reduce((a, b) => a + b, 0)}`);
  return `query { ${partes.join(" ")} }`;
}
const montarQueryShopeeV343 = montarQueryShopeeV362; // compat dry-run/legado
const montarQueryShopeeV307 = ({ idx = 0, pagina = 1, candidatoIds = null } = {}) =>
  montarQueryShopeeV362({ idx, pagina, candidatosIds: candidatoIds ? [candidatoIds] : [] });
async function shopeeGraphqlColetor(query) {
  const payload = JSON.stringify({ query });
  const ts = Math.floor(Date.now() / 1000);
  const assinatura = createHash("sha256")
    .update(`${SHOPEE_APP_ID}${ts}${payload}${SHOPEE_APP_SECRET}`).digest("hex");
  const r = await fetchT("https://open-api.affiliate.shopee.com.br/graphql", { method: "POST",
    headers: { "Content-Type": "application/json",
      Authorization: `SHA256 Credential=${SHOPEE_APP_ID}, Timestamp=${ts}, Signature=${assinatura}` },
    body: payload }).catch(() => null);
  const j = r ? await r.json().catch(() => null) : null;
  return { r, j };
}
function idsShopeeColetor(url) {
  const m = String(url || "").match(/\/product\/(\d+)\/(\d+)/)
    || String(url || "").match(/\/opaanlp\/(\d+)\/(\d+)/)
    || String(url || "").match(/-i\.(\d+)\.(\d+)/);
  return m ? { shopId: m[1], itemId: m[2] } : null;
}
async function resolverIdsShopee(link) {
  let atual = String(link || "");
  for (let hop = 0; hop <= 6 && atual; hop++) {
    const ids = idsShopeeColetor(atual);
    if (ids) return ids;
    const r = await fetchT(atual, { method: "GET", redirect: "manual",
      headers: { "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36", Accept: "text/html", "Accept-Language": "pt-BR,pt;q=0.9" } }).catch(() => null);
    if (!r) break;
    const loc = r.headers.get("location");
    if (r.status >= 300 && r.status < 400 && loc) {
      try { await r.body?.cancel(); } catch {}
      atual = new URL(loc, atual).toString();
      try {
        const origem = new URL(atual).searchParams.get("origin_link");
        if (origem) atual = origem;
      } catch {}
      continue;
    }
    const idsFinal = idsShopeeColetor(r.url || "");
    if (idsFinal) return idsFinal;
    if (r.ok || (r.status >= 300 && r.status < 400)) {
      const html = await lerTextoLimitado(r, 500000).catch(() => "");
      const mIds = html.match(/\/(?:product|opaanlp)\/(\d+)\/(\d+)/) || html.match(/-i\.(\d+)\.(\d+)/);
      if (mIds) return { shopId: mIds[1], itemId: mIds[2] };
      const embutido = html.match(/https?:\/\/(?:s\.shopee\.com\.br|(?:www\.)?shopee\.com\.br)\/[^\s"'<>\\]+/i);
      if (embutido) { atual = dec(embutido[0]).replace(/[),.;]+$/g, ""); continue; }
    } else { try { await r.body?.cancel(); } catch {} }
    break;
  }
  return idsShopeeColetor(atual);
}
// v266: candidato Telegram/WhatsApp com titulo+foto do post+preco na faixa
// avanca p/ revisao Curadoria sem API (conferindo prova/link, fora standby).
async function coletarShopeeRevisao() {
  const __poolRev = [SHOPEE_CANDIDATO_TOP, ...CANDIDATOS_SHOPEE].filter((x) => x?.link);
  const __semFotoPreco = __poolRev.filter((x) => !(x.foto && x.titulo
    && x.preco_anunciado >= 29.9 && x.preco_anunciado <= 1499.9)).length;
  if (__semFotoPreco) contarDescarte(SHP_DESCARTADOS, "revisao_sem_foto_preco", __semFotoPreco);
  console.log(`[shopee-revisao] pool=${__poolRev.length} sem_foto_preco=${__semFotoPreco}`);
  const ordenados = [...new Map([SHOPEE_CANDIDATO_TOP, ...CANDIDATOS_SHOPEE]
    .filter((x) => x?.link && x?.foto && x?.titulo
      && x.preco_anunciado >= 29.9 && x.preco_anunciado <= 1499.9
      && !tituloBloqueadoFonte(x.titulo))
    .map((x) => [x.link, x])).values()]
    .sort((a, b) => (b.score || 0) - (a.score || 0)).slice(0, 12);
  const out = [];
  for (const cand of ordenados) {
    if (out.length >= 3) break;
    try {
      const ids = await resolverIdsShopee(cand.link).catch(() => null);
      if (!ids) { contarDescarte(SHP_DESCARTADOS, "sem_url_produto"); console.log(`[shopee-revisao] sem_url_produto titulo=${String(cand.titulo).slice(0, 50)}`); continue; }
      // v269 rodizio: ja entrou/excluido nao ocupa o teto da rodada.
      if (SHOPEE_SEEN.has(`shopee_${ids.shopId}_${ids.itemId}`)) {
        contarDescarte(SHP_DESCARTADOS, "revisao_ja_visto");
        if (SHOPEE_CANDIDATO_TOP?.link === cand.link) CANDIDATOS_SHOPEE_ACK.push(cand.link);
        CANDIDATOS_SHOPEE = CANDIDATOS_SHOPEE.filter((x) => x.link !== cand.link);
        continue;
      }
      out.push({ loja: "shopee", fonte: cand.fonte || "telegram_shopee",
        nome: cand.titulo, titulo: cand.titulo, foto: cand.foto,
        preco: cand.preco_anunciado, nota: null, vendidos: null, comissao_pct: null,
        link: `https://s.shopee.com.br/an_redir?origin_link=${encodeURIComponent(`https://shopee.com.br/product/${ids.shopId}/${ids.itemId}`)}&affiliate_id=18383460367&sub_id=papagaio-store`, link_origem: cand.link, fonte_fallback: true,
        produto_url: `https://shopee.com.br/product/${ids.shopId}/${ids.itemId}`,
        shop_id: String(ids.shopId), item_id: String(ids.itemId),
        revisao_curadoria_shopee: true, caracteristicas_reais: [cand.titulo] });
      if (SHOPEE_CANDIDATO_TOP?.link === cand.link) CANDIDATOS_SHOPEE_ACK.push(cand.link);
      CANDIDATOS_SHOPEE = CANDIDATOS_SHOPEE.filter((x) => x.link !== cand.link);
      console.log(`[shopee-revisao] avancou sem API titulo=${String(cand.titulo).slice(0, 60)}`);
    } catch { continue; }
    await pausa(300);
  }
  ML_FUNIL.shopee_revisao_enviados = out.length;
  return out;
}
async function coletarShopee() {
  try {
    const cursor = SHOPEE_CURSOR || { keyword_idx: 0, page: 1, devido: true };
    const keyword = SHOPEE_KEYWORDS[Math.max(0, Math.min(SHOPEE_KEYWORDS.length - 1, Number(cursor.keyword_idx) || 0))];
    const pagina = Math.max(1, Math.min(3, Number(cursor.page) || 1));
    ML_FUNIL.shopee_cursor = `${Number(cursor.keyword_idx) || 0}:${pagina}`;
    ML_FUNIL.shopee_keyword = keyword;
    if (!cursor.devido) {
      console.log(`[shopee] cadencia_1h cursor=${ML_FUNIL.shopee_cursor} keyword=${keyword} sem chamada`);
      return [];
    }
    let brutos = [];
    if (SHOPEE_APP_ID && SHOPEE_APP_SECRET) {
      // v264: janela devida usa a unica GraphQL no melhor candidato
      // Telegram/WhatsApp/fila quando resolve IDs; senao keyword normal.
      // Joao 29/12: Shopee nomeado primeiro. Melhor entre fila e
      // candidatos novos pelo padrao demonstrável; tenta resolver
      // IDs dos 3 melhores antes de gastar a unica GraphQL.
      // v362 rodizio: candidato com prova em toda janela (1 nos grupos
      // 0/1, ate 3 no grupo 2) dentro do teto provado de 4 aliases.
      // Tenta resolver IDs dos 9 melhores; ja visto/excluido sai com
      // ACK sem gastar alias; quem nao coube fica na fila p/ proxima.
      const candidatosOrdenados = [...new Map(
        [SHOPEE_CANDIDATO_TOP, ...CANDIDATOS_SHOPEE].filter((x) => x?.link)
          .map((x) => [x.link, x])).values()]
        .map((x) => ({ ...x, score_escolha: scoreFonte(x.titulo || "", x.preco_anunciado ?? null)
          + (x.fonte === "whatsapp" || x.fonte === "whatsapp_shopee" ? 5 : 0) }))
        .sort((a, b) => b.score_escolha - a.score_escolha).slice(0, 9);
      const idxKw0 = Math.max(0, Math.min(SHOPEE_KEYWORDS.length - 1, Number(cursor.keyword_idx) || 0));
      const grupoShp = grupoShopeeV362(idxKw0), candMaxShp = candMaxShopeeV362(idxKw0);
      const lote = [], idsLoteVistos = new Set();
      for (const cand of candidatosOrdenados) {
        if (lote.length >= candMaxShp) break;
        const ids = await resolverIdsShopee(cand.link).catch(() => null);
        if (!ids) {
          contarDescarte(SHP_DESCARTADOS, "candidato_sem_ids");
          console.log(`[shopee-candidato] sem_ids fonte=${cand.fonte || "?"} titulo=${String(cand.titulo || "").slice(0, 50)}; tenta proximo`);
          continue;
        }
        const chaveIds = `${ids.shopId}:${ids.itemId}`;
        if (idsLoteVistos.has(chaveIds) || SHOPEE_SEEN.has(`shopee_${ids.shopId}_${ids.itemId}`)) {
          contarDescarte(SHP_DESCARTADOS, "candidato_ja_visto");
          if (SHOPEE_CANDIDATO_TOP?.link === cand.link) CANDIDATOS_SHOPEE_ACK.push(cand.link);
          CANDIDATOS_SHOPEE = CANDIDATOS_SHOPEE.filter((x) => x.link !== cand.link);
          continue;
        }
        idsLoteVistos.add(chaveIds);
        lote.push({ cand, ids });
      }
      ML_FUNIL.shopee_tentativa = true;
      ML_FUNIL.shopee_candidato_tentativa = lote.length > 0;
      ML_FUNIL.shopee_candidatos_lote = lote.length;
      const idxKw = idxKw0;
      ML_FUNIL.shopee_keyword = [0, 1, 2].map((d) => SHOPEE_KEYWORDS[(idxKw + d) % SHOPEE_KEYWORDS.length]).join("+");
      const query = montarQueryShopeeV362({ idx: idxKw, pagina, candidatosIds: lote.map((x) => x.ids) });
      const { r, j } = await shopeeGraphqlColetor(query);
      const erro = JSON.stringify(j?.errors || "").slice(0, 300);
      const dados = j?.data || {};
      const nodesDe = (k) => Array.isArray(dados?.[k]?.nodes) ? dados[k].nodes : [];
      const lanesGrupo = grupoShp === 0
        ? [["a", "a_vendas_funda"], ["b", "b_ams_comissao"], ["c", "c_relevancia_p2"]]
        : grupoShp === 1
          ? [["d", "d_ams_sem_keyword"], ["e", "e_padrao_vencedor"], ["f", "f_preco_desc"]]
          : [["g", "g_key_seller"]];
      const aliasLane = [...lote.map((_, i) => [`cand${i}`, "cand_lote"]), ...lanesGrupo];
      brutos = aliasLane.flatMap(([alias, lane]) => nodesDe(alias).map((n) => ({ ...n, _lane: lane })));
      if ((!r?.ok || j?.errors?.length) && !brutos.length) {
        SHOPEE_ERR = String(j?.errors?.[0]?.message || j?.message || r?.status || "rede").replace(/\s+/g, "_").slice(0, 120);
        ML_FUNIL.shopee_err = SHOPEE_ERR;
        if (r?.status === 429 || /10000|system error|rate.?limit|too many/i.test(erro)) ML_FUNIL.shopee_limite = 1;
        console.warn(`[shopee] shopee_limite=${ML_FUNIL.shopee_limite} shopee_err=${SHOPEE_ERR} cursor=${ML_FUNIL.shopee_cursor}; segue ML sem repetir`);
        // v362 prova por lane tambem no erro total: so as lanes do
        // grupo desta janela, brutos 0 pelo erro da Shopee.
        ML_FUNIL.shopee_lanes = Object.fromEntries(aliasLane.map(([, lane]) => [lane, { brutos: 0, ok: 0 }]));
        ML_FUNIL.shopee_keyword = `v362_g${grupoShp}_c${lote.length}_` + aliasLane.map(([a]) => `${a}0.0`).join("_");
        return [];
      }
      if (j?.errors?.length) console.warn(`[shopee] v362 erros_parciais=${j.errors.length} brutos=${brutos.length}; lanes com dado seguem`);
      for (const [i, { cand, ids }] of lote.entries()) {
        // Avaliado na janela: sai da fila mesmo se filtro reprovar.
        if (SHOPEE_CANDIDATO_TOP?.link === cand.link) CANDIDATOS_SHOPEE_ACK.push(cand.link);
        CANDIDATOS_SHOPEE = CANDIDATOS_SHOPEE.filter((x) => x.link !== cand.link);
        if (!nodesDe(`cand${i}`).some((n) => String(n.itemId) === String(ids.itemId) && String(n.shopId) === String(ids.shopId)))
          contarDescarte(SHP_DESCARTADOS, "candidato_sem_node");
      }
      console.log(`[shopee] v362 grupo=${grupoShp} keywords=${ML_FUNIL.shopee_keyword} pagina=${pagina} lote=${lote.length} ${aliasLane.map(([alias, lane]) => `${lane}=${nodesDe(alias).length}`).join(" ")} brutos=${brutos.length}`);
      const avaliados = avaliarShopeeBrutos(brutos).map((i) => {
        const achado = lote.find(({ ids }) => String(i.item_id) === String(ids.itemId) && String(i.shop_id) === String(ids.shopId));
        return achado ? { ...i, fonte: achado.cand.fonte || "telegram_shopee", link_origem: achado.cand.link } : i;
      });
      ML_FUNIL.shopee_candidato_ok = avaliados.filter((i) => i.link_origem).length;
      // v343 funil por lane visivel no /saude: whitelist do Worker corta
      // campos novos do ml_funil, entao resumo brutos.ok vai no campo
      // shopee_keyword (so diag; cursor idx segue em shopee_cursor).
      const resumoLane = (k) => { const l = ML_FUNIL.shopee_lanes[k] || { brutos: 0, ok: 0 }; return `${l.brutos}.${l.ok}`; };
      ML_FUNIL.shopee_keyword = (`v362_g${grupoShp}_c${lote.length}_cand${resumoLane("cand_lote")}_`
        + lanesGrupo.map(([a, lane]) => `${a}${resumoLane(lane)}`).join("_")).slice(0, 60);
      console.log(`[shopee] v362 lanes=${JSON.stringify(ML_FUNIL.shopee_lanes)} ok=${avaliados.length} candidato_ok=${ML_FUNIL.shopee_candidato_ok}`);
      return avaliados;
    }
    const r = await fetchT(`${WORKER_URL}/api/shopee-ofertas-coletor`, { headers: cab() });
    const j = await r.json().catch(() => null);
    if (j?.cursor) {
      SHOPEE_CURSOR = j.cursor;
      ML_FUNIL.shopee_cursor = `${Number(j.cursor.keyword_idx) || 0}:${Number(j.cursor.page) || 1}`;
    }
    ML_FUNIL.shopee_tentativa = !!j?.tentativa;
    ML_FUNIL.shopee_brutos = Number(j?.brutos) || 0;
    ML_FUNIL.shopee_oficial = Number(j?.oficial) || 0;
    ML_FUNIL.shopee_sombra = Number(j?.sombra) || 0;
    for (const [k, v] of Object.entries(j?.descartados || {})) {
      SHP_DESCARTADOS[k] = Number(v) || 0;
      const campo = /duplic|seen/.test(k) ? "dup" : /preco/.test(k) ? "preco"
        : /ganho|comiss/.test(k) ? "comissao" : /vend|sales/.test(k) ? "vendas"
        : /nota|rating/.test(k) ? "nota" : "outros";
      DIAG_SHP[campo] += Number(v) || 0;
    }
    if (!r.ok || !j?.ok) {
      if (/disjuntor|quota|10000|limite/i.test(String(j?.motivo || ""))) ML_FUNIL.shopee_limite = 1;
      SHOPEE_ERR = String(j?.motivo || j?.message || r.status || "rede").replace(/\s+/g, "_").slice(0, 120);
      ML_FUNIL.shopee_err = SHOPEE_ERR;
      console.warn(`[shopee] shopee_err=${SHOPEE_ERR}; segue ML`);
      return [];
    }
    const out = (Array.isArray(j.itens) ? j.itens : [])
      .map((raw) => ({ ...raw, fonte: "shopee_open_api" }))
      .filter((i) => preFiltro(i).ok);
    ML_FUNIL.shopee_ok = out.length;
    return out;
  } catch (e) {
    SHOPEE_ERR = String(e?.message || e).replace(/\s+/g, "_").slice(0, 120);
    ML_FUNIL.shopee_err = SHOPEE_ERR;
    console.warn(`[shopee] shopee_err=${SHOPEE_ERR}; segue ML`);
    return [];
  }
}
async function main() {
  const inicioColeta = Date.now();
  if (DRY) {
    const mock = { loja: "mercadolivre", nome: "Pochete Perna Bolsos", foto: "https://http2.mlstatic.com/x.jpg", preco: 99.9, nota: 4.8, reviews_total: 120 };
    const tg = ofertasMlTelegram('<div class="tgme_widget_message_wrap"><div class="tgme_widget_message_text">Organizador Giratorio Cozinha<br>De R$ 129,90 por R$ 89,90<br><a href="https://meli.la/abc">Mercado Livre</a></div></div>');
    const ld = dadosJsonLdMl('<script type="application/ld+json">{"@type":"Product","offers":{"price":"99.90"},"aggregateRating":{"ratingValue":"4.8","reviewCount":"120"}}</script>');
    const ids = idsDeTexto("https://www.mercadolivre.com.br/p/MLB12345678?pdp_filters=item_id:(MLB987654321)");
    console.log("[dry-run] preFiltro", preFiltro(mock));
    console.log("[dry-run] telegram", tg.map((x) => ({ preco_tg: x.preco_tg, titulo_tg: x.titulo_tg, url: x.url })));
    const janela = ofertasMlTelegram(Array.from({ length: 60 }, (_, i) =>
      `<div class="tgme_widget_message_wrap"><div class="tgme_widget_message_text">Produto Teste Numero ${i} Mercado Livre<br><a href="https://meli.la/x${i}">link</a></div></div>`).join(""));
    console.log("[dry-run] jsonld", ld, "ids", ids, "titulo_combina", tituloCombinaMl("organizador giratorio cozinha", "Organizador Giratorio para Cozinha"),
      "precos", [parsePrecoMl("1.234,56"), parsePrecoMl("89,90"), parsePrecoMl("89.90"), parsePrecoMl(0), parsePrecoMl("abc")], "janela_tg", janela.length);
    const precoSeguro = [precoTelegram("De R$ 199,90 por R$ 99,90"),
      precoTelegram("12x de R$ 9,90"), precoTelegram("Cupom R$ 20 Produto R$ 99,90"),
      precoTelegram("Produto R$ 99,90")];
    const quarentena = classificarMl({ ...mock, nota: null, reviews_total: null, ganho_estimado: 11.99 });
    console.log("[dry-run] preco_seguro", precoSeguro, "quarentena", !!quarentena?.revisao_curadoria_ml);
    if (precoSeguro[0] !== 99.9 || precoSeguro[1] !== null || precoSeguro[2] !== null
      || precoSeguro[3] !== 99.9 || !quarentena?.revisao_curadoria_ml) throw new Error("dry-run v231 falhou");
    avaliarShopeeBrutos([
      { itemId: 1, shopId: 1, productName: "Organizador Teste", imageUrl: "https://x/y.jpg", priceMin: 20, offerLink: "https://s.shopee.com.br/a", commissionRate: 0.2, sales: 500, ratingStar: 4.9 },
      { itemId: 2, shopId: 1, productName: "Garrafa Teste", imageUrl: "https://x/y.jpg", priceMin: 60, offerLink: "https://s.shopee.com.br/b", commissionRate: 0.2, sales: 500, ratingStar: 4.5 },
      { itemId: 3, shopId: 1, productName: "Balanca Teste", imageUrl: "https://x/y.jpg", priceMin: 60, offerLink: "https://s.shopee.com.br/c", commissionRate: 0.05, sales: 500, ratingStar: 4.9 }]);
    diagMl("faixa_preco", { id: "MLB12345678", preco: 200, titulo: "Produto Teste Fora Faixa" });
    diagMl("review", { id: "MLB87654321", nota: 4.5, reviews_total: 10, titulo: "Produto Teste Review Baixo" });
    imprimirDiag();
    if (DIAG_SHP.preco !== 1 || DIAG_SHP.nota !== 1 || DIAG_SHP.comissao !== 1
      || DIAG_ML.faixa_preco !== 1 || DIAG_ML.review !== 1) throw new Error("dry-run v231 diag falhou");
    const calibracao = [19.9, 50, 79.9, 249.9, 2000].map((preco) => preFiltro({ ...mock, preco }).ok);
    const calibracaoFora = [19.89, 2000.01].map((preco) => preFiltro({ ...mock, preco }).ok);
    const ganhoBaixoOk = preFiltro({ ...mock, preco: 50, ganho_estimado: 1.5 }).ok;
    const ganhoAltoFora = preFiltro({ ...mock, preco: 100, ganho_estimado: 1.49 }).ok;
    console.log("[dry-run] calibracao_ml", calibracao, calibracaoFora, ganhoBaixoOk, ganhoAltoFora);
    if (calibracao.some((x) => !x) || calibracaoFora.some(Boolean) || !ganhoBaixoOk || ganhoAltoFora) throw new Error("dry-run v233 calibracao falhou");
    // v263: classificacao HTML (bloqueio/prova) + mescla so-nulo + keywords.
    const htmlProva = '<script type="application/ld+json">{"@type":"Product","offers":{"price":"89.90"},"aggregateRating":{"ratingValue":"4.8","reviewCount":"120"}}</script>';
    const cProva = classificarHtmlMl(200, "https://www.mercadolivre.com.br/p/MLB12345678", htmlProva, "MLB12345678");
    const cBloq = classificarHtmlMl(200, "https://www.mercadolivre.com.br/gz/account-verification?go=x", htmlProva, "MLB12345678");
    const cOutro = classificarHtmlMl(200, "https://www.mercadolivre.com.br/p/MLB87654321", htmlProva, "MLB12345678");
    const mescla1 = mesclarProvaMl({ preco: 99.9, nota: null, reviews_total: null }, cProva.dados, 79.9);
    const mescla2 = mesclarProvaMl({ preco: 99.9, nota: 4.9, reviews_total: 55 }, cProva.dados, null);
    console.log("[dry-run] html_ml", { prova: cProva.com_prova, bloq: cBloq.bloqueado, outro: cOutro.bloqueado,
      mescla1, mescla2_nota: mescla2.nota, keywords: SHOPEE_KEYWORDS.length, kw1: SHOPEE_KEYWORDS[1] });
    if (!cProva.ok || !cProva.com_prova || !cBloq.bloqueado || cBloq.dados.nota !== null
      || !cOutro.bloqueado || mescla1.preco !== 99.9 || mescla1.nota !== 4.8 || mescla1.reviews_total !== 120
      || mescla2.nota !== 4.9 || mescla2.reviews_total !== 55
      || SHOPEE_KEYWORDS.length !== 36 || SHOPEE_KEYWORDS[0] !== "papa bolinhas eletrico"
      || tituloBloqueadoFonte("Kit Potes Hermeticos") !== true
      || tituloBloqueadoFonte("Escova Eletrica Limpeza") !== false
      || tituloBloqueadoFonte("Fita LED RGB 15M") !== true
      || (() => { // v362 trava: envelope provado + rodizio cobre a-g
        const cands6 = [1,2,3,4,5,6].map((i) => ({ shopId: i, itemId: i + 10 }));
        const qs = [15, 18, 21].map((idx) => montarQueryShopeeV362({ idx, pagina: 2, candidatosIds: cands6 }));
        const aliases = (q) => (q.match(/productOfferV2\(/g) || []).length;
        const somaLimit = (q) => [...q.matchAll(/limit: (\d+)/g)].reduce((a, x) => a + Number(x[1]), 0);
        const lanes = qs.map((q) => [...q.matchAll(/(?:^|[{ ])\s*([a-g]): productOfferV2/g)].map((x) => x[1]).join(""));
        return !(qs.every((q) => aliases(q) <= SHP_MAX_ALIASES && somaLimit(q) <= SHP_MAX_LIMIT_TOTAL)
          && lanes.join("|") === "abc|def|g"
          && qs[0].includes("cand0:") && !qs[0].includes("cand1:")
          && qs[2].includes("cand2:") && !qs[2].includes("cand3:")
          && grupoShopeeV362(15) === 0 && grupoShopeeV362(18) === 1 && grupoShopeeV362(21) === 2);
      })()
      || TERMOS_PADRAO_VENCEDOR.some((t) => tituloBloqueadoFonte(t))
      || ML_FUNIL.shopee_lanes.api?.brutos !== 3)
      throw new Error("dry-run v263 html_ml falhou");
    const tgShopee = ofertasShopeeTelegram(
      '<div class="tgme_widget_message_wrap"><div class="tgme_widget_message_text">Escova Eletrica Limpeza Recarregavel<br>Por R$ 45,90<br><a href="https://s.shopee.com.br/abc123">Comprar</a></div></div>'
      + '<div class="tgme_widget_message_wrap"><div class="tgme_widget_message_text">Camiseta Basica Algodao<br>Por R$ 39,90<br><a href="https://s.shopee.com.br/roupa1">Comprar</a></div></div>',
      "achadinhosmamamiseller", 25);
    const processo6 = selecionarProcesso6([
      { link: "https://s.shopee.com.br/a", loja: "shopee", processo6: true },
      { link: "https://s.shopee.com.br/b", loja: "shopee", processo6: true },
      { link: "https://s.shopee.com.br/c", loja: "shopee", processo6: true },
      { link: "https://s.shopee.com.br/d", loja: "shopee" },
      { link: "https://meli.la/a", loja: "mercadolivre", processo6: true },
      { link: "https://meli.la/b", loja: "mercadolivre", processo6: true },
      { link: "https://meli.la/c", loja: "mercadolivre", processo6: true },
      { link: "https://meli.la/d", loja: "mercadolivre" }]);
    const termosTeste = termosTendenciaDeTitulos(
      ["Escova eletrica limpeza recarregavel", "Kit potes hermeticos", "Camiseta basica"],
      "youtube_rss_teste");
    console.log("[dry-run] fontes_v264", { tg_shopee: tgShopee.length,
      titulo: tgShopee[0]?.titulo, preco: tgShopee[0]?.preco_anunciado,
      processo6: [processo6.shopee.length, processo6.mercadolivre.length],
      termos: termosTeste.map((x) => x.termo) });
    if (tgShopee.length !== 2 || tgShopee[0]?.preco_anunciado !== 45.9
      || !tituloBloqueadoFonte(tgShopee[1]?.titulo)
      || processo6.shopee.length !== 3 || processo6.mercadolivre.length !== 3
      || !termosTeste.some((x) => x.termo === "escova eletrica limpeza"))
      throw new Error("dry-run v264 fontes falhou");
    if (!preFiltro(mock).ok || tg[0]?.preco_tg !== 89.9 || ld.preco !== 99.9 || ld.reviews_total !== 120
      || ids.catalogos[0] !== "MLB12345678" || ids.itens[0] !== "MLB987654321"
      || parsePrecoMl("1.234,56") !== 1234.56 || parsePrecoMl("89,90") !== 89.9
      || parsePrecoMl("89.90") !== 89.9 || parsePrecoMl(0) !== null || parsePrecoMl("abc") !== null
      || janela.length !== 50) throw new Error("dry-run v231 falhou");
    return;
  }
  await tokenGithub().catch(() => "");
  if (!INGEST_TOKEN) { console.error("[coleta] sem autenticação; saindo sem quebrar selo."); return; }
  await carregarCredenciaisWorker();
  try {
    const r = await fetchT(`${WORKER_URL}/api/status-standby`, { headers: cab(), timeoutMs: 30000 }); // v344 8s abortava e perdia cursor
    const j = r.ok ? await r.json().catch(() => null) : null;
    const prontos = Number(j?.standby?.prontos ?? j?.prontos);
    ML_SEEN = new Set([...(Array.isArray(j?.seen_ml_ids) ? j.seen_ml_ids : []),
      ...(Array.isArray(j?.quarentena_ml_ids) ? j.quarentena_ml_ids.map((x) => String(x).replace(/^ml_/, "")) : [])]
      .map((x) => String(x).toUpperCase()));
    if (j?.shopee_cursor) SHOPEE_CURSOR = j.shopee_cursor;
    SHOPEE_CANDIDATO_TOP = j?.shopee_candidato_top || null;
    SHOPEE_SEEN = new Set(Array.isArray(j?.seen_shopee_ids) ? j.seen_shopee_ids : []);
    console.log(`[memoria] seen_ml=${ML_SEEN.size} shopee_cursor=${SHOPEE_CURSOR.keyword_idx}:${SHOPEE_CURSOR.page} devido=${!!SHOPEE_CURSOR.devido} candidato_top=${SHOPEE_CANDIDATO_TOP ? String(SHOPEE_CANDIDATO_TOP.titulo || SHOPEE_CANDIDATO_TOP.fonte || "sim").slice(0, 50) : "nenhum"} fila_candidatos=${Number(j?.shopee_candidatos_total) || 0}`);
    console.log(`[standby] prontos=${Number.isFinite(prontos) ? prontos : "?"}/${META}`);
    if (Number.isFinite(prontos) && prontos >= META) return;
  } catch (e) { console.warn(`[standby] ${e.message}`); }
  // v264 fontes primeiro (sem GraphQL): tendencias RSS, Telegram Shopee
  // e WhatsApp processo6; depois Shopee usa 1 GraphQL no melhor candidato
  // se a janela estiver devida, senao keyword. ML segue depois.
  await tokenMl().catch(() => false);
  // v266 tendencias RSS pausadas: so termo, nenhum candidato Shopee valido.
  // await coletarTendenciasRss().catch(() => []);
  // v343 corrida corrigida: TG/WPP primeiro (paralelos entre si), so
  // depois Shopee le CANDIDATOS_SHOPEE ja cheio p/ o lote com prova.
  // Antes os 3 em paralelo: Shopee lia lista vazia (so candidato_top).
  await Promise.allSettled([
    (async () => { try { return await coletarTelegramShopee(); } catch { return []; } })(),
    (async () => { try { return await coletarFilaWhatsAppProcesso6(); } catch { return null; } })()]);
  const shopeeApi = await coletarShopee().catch(() => []);
  const shopeeRevisao = await coletarShopeeRevisao().catch(() => []);
  const shopee = [...shopeeApi, ...shopeeRevisao];
  const ml = await coletarMlListagem().catch(() => []);
  const finais = [];
  const a = dedupe(shopee).slice(0, 3), b = dedupe(ml);
  if (shopee.length > a.length) DIAG_SHP.dup += shopee.length - a.length;
  if (ml.length > b.length) DIAG_ML.dup += ml.length - b.length;
  const mlProntos = b.filter((x) => !x.revisao_curadoria_ml), mlRevisao = b.filter((x) => x.revisao_curadoria_ml);
  // v271 piramide: cotas por rodada, base barata primeiro; caros teto 2 (>1499.9 nao), premium >299.9 teto1.
  let __caros = 0, __premium = 0; const __aCota = [];
  for (const x of [...a].sort((u,v)=>(Number(u.preco)||0)-(Number(v.preco)||0))) {
    const pr = Number(x.preco) || 0;
    if (pr > 299.9 && __premium >= 1) { ML_FUNIL.cota_caros = (ML_FUNIL.cota_caros||0)+1; continue; }
    if (pr > 1499.9) continue;
    if (pr > 119.9 && __caros >= 2) { ML_FUNIL.cota_caros = (ML_FUNIL.cota_caros||0)+1; continue; }
    if (pr > 119.9) __caros++; if (pr > 299.9) __premium++; __aCota.push(x);
  }
  a.length = 0; a.push(...__aCota);
  for (let i = 0; finais.length < MAX && (i < a.length || i < mlProntos.length); i++) {
    try { if (i < a.length && preFiltro(a[i]).ok) finais.push(a[i]); } catch {}
    try { if (finais.length < MAX && i < mlProntos.length && preFiltro(mlProntos[i]).ok) finais.push(mlProntos[i]); } catch {}
  }
  for (const q of mlRevisao) {
    if (finais.length >= MAX) break;
    if (preFiltro(q).ok) finais.push(q);
  }
  ML_FUNIL.ml_standby = finais.filter((x) => x.loja === "mercadolivre" && !x.revisao_curadoria_ml).length;
  ML_FUNIL.ml_quarentena = finais.filter((x) => x.revisao_curadoria_ml).length;
  console.log(`[coleta] shopee=${a.length} ml=${b.length} enviando=${finais.length}`);
  ML_FUNIL.ml_auth_status = ML_AUTH_STATUS; ML_FUNIL.ml_item_err = ML_ITEM_ERR; ML_FUNIL.shopee_err = SHOPEE_ERR;
  ML_FUNIL.enviados_worker = finais.filter((i) => i.loja === "mercadolivre").length;
  ML_FUNIL.enviados = ML_FUNIL.enviados_worker;
  CANDIDATOS_SHOPEE = CANDIDATOS_SHOPEE
    .sort((a, b) => (b.score || 0) - (a.score || 0)).slice(0, 12);
  ML_FUNIL.candidatos_shopee_enviados = CANDIDATOS_SHOPEE.length;
  ML_FUNIL.duracao_ms = Date.now() - inicioColeta;
  ML_FUNIL.shopee_hibrida = { tg_brutos: ML_FUNIL.tg_shopee_links || 0,
    wa_brutos: ML_FUNIL.wpp_shopee_brutos ?? ML_FUNIL.wpp_processo_shopee ?? 0, api_brutos: ML_FUNIL.shopee_brutos || 0,
    breaker_api: ML_FUNIL.shopee_limite ? "ON" : "OFF",
    descartados_preco: (TG_SHP_DESCARTADOS.preco_fora_faixa || 0) + (SHP_DESCARTADOS.fora_faixa_preco || 0),
    descartados_palavra: (TG_SHP_DESCARTADOS.categoria_bloqueada_passiva || 0) + (SHP_DESCARTADOS.saturado_shopee || 0) + (SHP_DESCARTADOS.passivo_capinha || 0),
    descartados_dup_ou_excluido: (TG_SHP_DESCARTADOS.duplicado || 0) + (SHP_DESCARTADOS.duplicado || 0) + (DIAG_SHP.dup || 0),
    cota_caros: ML_FUNIL.cota_caros || 0, shopee_ok: finais.filter((x) => x.loja === "shopee").length };
  console.log(`[fontes] tg_shopee_links=${ML_FUNIL.tg_shopee_links} tg_enfileirados=${ML_FUNIL.tg_shopee_enfileirados} wpp_fila=${ML_FUNIL.wpp_fila_total} processo6=${ML_FUNIL.wpp_processo_shopee}+${ML_FUNIL.wpp_processo_ml} candidatos=${CANDIDATOS_SHOPEE.length} tendencias=${TENDENCIAS.length}`);
  // POST sempre (mesmo 0 itens) p/ gravar funil + ACK no diag /saude.
  const r = await fetchT(`${WORKER_URL}/api/ingest-automatico`, { method: "POST", timeoutMs: 120000, headers: cab({ "Content-Type": "application/json" }), // v344 ingest >8s abortava sem gravar cursor/funil
    body: JSON.stringify({ origem: "coletor-github-v264-fontes", coletado_em: new Date().toISOString(),
      itens: finais, wpp_ack: ML_WPP_ACK.slice(0, 6),
      candidatos_shopee: CANDIDATOS_SHOPEE.slice(0, 12),
      candidatos_shopee_ack: CANDIDATOS_SHOPEE_ACK.slice(0, 6),
      tendencias: TENDENCIAS.slice(0, 20), ml_funil: ML_FUNIL }) });
  const corpoIngest = await r.text().catch(() => "");
  console.log(`[ingest] HTTP ${r.status} ${corpoIngest.slice(0, 300)}`);
  let standbyTotal = "?", workerMs = 0;
  try { const ji = JSON.parse(corpoIngest);
    ML_FUNIL.aprovados_worker = Number(ji?.ml_funil?.aprovados_worker ?? ji?.aceitos_ml ?? 0) || 0;
    standbyTotal = ji?.standby?.prontos ?? "?";
    workerMs = Number(ji?.duracao_ms) || 0;
  } catch {}
  ML_FUNIL.duracao_ms = Date.now() - inicioColeta;
  imprimirDiag();
  const __h = ML_FUNIL.shopee_hibrida || {};
  console.log(`[SHOPEE FUNIL] tg_brutos=${__h.tg_brutos || 0} | wa_brutos=${__h.wa_brutos || 0} | api_brutos=${__h.api_brutos || 0} | breaker_api=${__h.breaker_api || "OFF"} | descartados_preco=${__h.descartados_preco || 0} | descartados_palavra=${__h.descartados_palavra || 0} | descartados_dup_ou_excluido=${__h.descartados_dup_ou_excluido || 0} | cota_caros=${__h.cota_caros || 0} | shopee_ok=${__h.shopee_ok || 0} | standby=${standbyTotal}/50`);
  console.log(`[FUNIL] duracao_ms=${ML_FUNIL.duracao_ms} | ML_tg=${ML_FUNIL.ml_tg} ML_wpp=${ML_FUNIL.ml_wpp} ML_consultados=${ML_FUNIL.ml_consultados} ML_descartados=${JSON.stringify(ML_DESCARTADOS)} ML_standby=${ML_FUNIL.ml_standby} ML_quarentena=${ML_FUNIL.ml_quarentena} HTML_tentados=${ML_FUNIL.html_tentados} HTML_ok=${ML_FUNIL.html_ok} HTML_com_prova=${ML_FUNIL.html_com_prova} HTML_bloqueado=${ML_FUNIL.html_bloqueado} | SHP_keyword=${ML_FUNIL.shopee_keyword} SHP_cursor=${ML_FUNIL.shopee_cursor} SHP_brutos=${ML_FUNIL.shopee_brutos} SHP_oficial=${ML_FUNIL.shopee_oficial} SHP_sombra=${ML_FUNIL.shopee_sombra} SHP_descartados=${JSON.stringify(SHP_DESCARTADOS)} | FONTES tg_shopee=${ML_FUNIL.tg_shopee_links}/${ML_FUNIL.tg_shopee_enfileirados} wpp_processo6=${ML_FUNIL.wpp_processo_shopee}+${ML_FUNIL.wpp_processo_ml} candidatos=${ML_FUNIL.candidatos_shopee_enviados} tendencias=${ML_FUNIL.tendencias_termos} yt_rss=${ML_FUNIL.yt_rss_ok} pin_rss=${ML_FUNIL.pin_rss_ok} | Worker_ms=${workerMs} Standby_total=${standbyTotal}/50`);
}
main().then(() => process.exit(0)).catch((e) => { console.error(`[coleta] falha sem quebrar selo: ${e.message}`); process.exit(0); });

