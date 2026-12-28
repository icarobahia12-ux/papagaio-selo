#!/usr/bin/env node
// Coletor Papagaio Store v217 (GitHub Actions, Node 20, sem dependências).
// ML: IDs via DuckDuckGo html (site:produto.mercadolivre.com.br + termo
// rotativo), depois api.mercadolibre.com/items + /reviews/item em loop
// sequencial com pausa de 1500ms; 403 -> fallback r.jina.ai da página do
// produto, só dado literal (sem foto/preço/nota/reviews = descarta).
// Shopee: 1 GraphQL productOfferV2 listType2/sortType2/limit50/page1 via
// Worker autenticado (credencial nunca vai ao GitHub); erro/disjuntor
// desativa Shopee na rodada e ML preenche. Pré-filtro antes do POST.
// try/catch por item, defaults seguros, exit 0 sempre (nunca quebra selo).
const TIMEOUT_MS = 8000, META = 50, MAX = 15;
const DRY = process.argv.includes("--dry-run");
const WORKER_URL = String(process.env.WORKER_URL || "https://papagaio-store-api.icarobahia12.workers.dev").replace(/\/+$/, "");
let INGEST_TOKEN = String(process.env.INGEST_TOKEN || "");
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

// ---- ML: descoberta de IDs via DuckDuckGo html ----
const ML_HEADERS = {
  "User-Agent": "Mozilla/5.0 (Linux; Android 14; SM-S918B) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36",
  Accept: "text/html", "Accept-Language": "pt-BR,pt;q=0.9",
};
const ML_TERMOS = ["organizador dobravel", "pochete perna bolsos", "organizador pia cozinha",
  "suporte articulado celular", "luminaria sensor movimento", "mini seladora portatil",
  "dispensador automatico", "cortador legumes multifuncional", "kit organizador mala viagem",
  "garrafa termica display", "bolsa transversal antirroubo", "necessaire organizadora compartimentos"];
// Extrai só IDs MLB reais de produto (decodifica uddg= do DuckDuckGo).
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
    if (item.nota != null && item.reviews_total != null) return item;
    const r = await fetchT(`https://api.mercadolibre.com/reviews/item/${item.item_id_ml}`,
      { headers: { "User-Agent": "PapagaioStore/1.0", Accept: "application/json" } }).catch(() => null);
    if (!r || !r.ok) { if (r) console.warn(`[ml-reviews] ${item.item_id_ml} HTTP ${r.status}`); return item; }
    const j = await r.json().catch(() => null);
    const total = j?.paging?.total ?? j?.total ?? null;
    return { ...item, nota: item.nota ?? (j?.rating_average != null ? Number(j.rating_average) : null),
      reviews_total: item.reviews_total ?? (total != null ? Number(total) : null) };
  } catch { return item; }
}
// Fallback r.jina.ai: só dado literal do texto; faltou foto/preço/nota/
// reviews, descarta. Nunca inventa valor.
async function itemMlJina(id) {
  try {
    const numero = String(id || "").replace(/\D/g, "");
    if (!numero) return null;
    const r = await fetchT(`https://r.jina.ai/https://produto.mercadolivre.com.br/MLB-${numero}`,
      { headers: { Accept: "text/plain" } }).catch(() => null);
    if (!r || !r.ok) { if (r) console.warn(`[ml-jina] MLB${numero} HTTP ${r.status}`); return null; }
    const t = (await r.text().catch(() => "")).slice(0, 200000);
    if (!t) return null;
    const titulo = txt((t.match(/^Title:\s*(.+)$/m) || t.match(/^#\s+(.+)$/m) || [])[1] || "")
      ?.replace(/\s*[|-]\s*Mercado Livre.*$/i, "").trim() || null;
    const foto = txt((t.match(/!\[[^\]]*\]\((https?:\/\/[^)\s]*(?:mlstatic)[^)\s]*)\)/i)
      || t.match(/(https?:\/\/[^\s)"']*mlstatic[^\s)"']*\.(?:jpg|jpeg|png|webp))/i) || [])[1] || "")
      ?.replace(/^http:/i, "https:") || null;
    const precoM = t.match(/R\$\s*([\d.]+,\d{2})/);
    const preco = precoM ? num(precoM[1]) : null;
    const notaM = t.match(/(\d[.,]\d)\s*(?:de 5|estrelas|\()/i) || t.match(/avalia[çc][ãa]o[^0-9]{0,20}(\d[.,]\d)/i);
    const nota = notaM ? num(notaM[1]) : null;
    const revM = t.match(/\(([\d.]+)\s*(?:avalia|opini)/i) || t.match(/([\d.]+)\s*(?:avaliações|avaliacoes|opiniões|opinioes)/i);
    const reviews = revM ? num(revM[1]) : null;
    if (!titulo || !foto || !(preco > 0) || nota == null || reviews == null) {
      console.warn(`[ml-jina] MLB${numero} incompleto titulo=${!!titulo} foto=${!!foto} preco=${preco} nota=${nota} reviews=${reviews}`);
      return null;
    }
    return { fonte: "ml_jina", loja: "mercadolivre", nome: titulo, titulo, foto, preco, nota,
      reviews_total: reviews, ganho_estimado: Math.round(preco * 0.12 * 100) / 100,
      link: `https://produto.mercadolivre.com.br/MLB-${numero}`,
      produto_url: `https://produto.mercadolivre.com.br/MLB-${numero}`,
      item_id_ml: "MLB" + numero, caracteristicas_reais: [titulo] };
  } catch { return null; }
}
async function itemMlApi(id) {
  try {
    const numero = String(id || "").replace(/\D/g, "");
    if (!numero) return null;
    const headers = { "User-Agent": "PapagaioStore/1.0", Accept: "application/json" };
    const r = await fetchT(`https://api.mercadolibre.com/items/MLB${numero}`, { headers }).catch(() => null);
    if (!r || !r.ok) {
      if (r) console.warn(`[ml-items] MLB${numero} HTTP ${r.status}`);
      return await itemMlJina(id); // 403 no runner -> página via jina
    }
    const x = await r.json().catch(() => null);
    if (!x?.title || x.price == null || !x.permalink) return await itemMlJina(id);
    const fotoBruta = txt(x.pictures?.[0]?.secure_url || x.pictures?.[0]?.url || x.thumbnail || "");
    let item = { fonte: "ml_items_api", loja: "mercadolivre", nome: x.title, titulo: x.title,
      foto: fotoBruta ? fotoBruta.replace(/^http:/i, "https:").replace(/-I\.jpg/i, "-O.jpg") : null,
      preco: Number(x.price), nota: null, reviews_total: null,
      vendidos: x.sold_quantity != null ? Number(x.sold_quantity) : null,
      ganho_estimado: Math.round(Number(x.price) * 0.12 * 100) / 100,
      link: x.permalink, produto_url: String(x.permalink).split("?")[0],
      item_id_ml: "MLB" + numero, condicao_ml: x.condition || null,
      caracteristicas_reais: Array.isArray(x.attributes)
        ? x.attributes.map((a) => [a?.name, a?.value_name].filter(Boolean).join(": ")).filter((s) => s.length >= 8).slice(0, 6)
        : [x.title] };
    if (!item.caracteristicas_reais.length) item.caracteristicas_reais = [x.title];
    item = await reviewsMl(item);
    if (item.nota == null || item.reviews_total == null) {
      const j = await itemMlJina(id); // completa só com literal, sem inventar
      if (j) item = { ...item, nota: item.nota ?? j.nota, reviews_total: item.reviews_total ?? j.reviews_total,
        foto: item.foto || j.foto };
    }
    return item;
  } catch { return null; }
}
async function coletarMlListagem() {
  // 2 termos rotativos por rodada p/ juntar 15-20 candidatos.
  const janela = Math.floor(Date.now() / 300000);
  const termos = [ML_TERMOS[janela % ML_TERMOS.length], ML_TERMOS[(janela + 5) % ML_TERMOS.length]];
  let ids = [];
  for (const termo of termos) {
    try {
      // site: cai no desafio 202 do DDG em IP de datacenter; kl=br-pt sem
      // site: devolve os mesmos links produto.mercadolivre.com.br/MLB-.
      let achados = [];
      for (const consulta of [`site:produto.mercadolivre.com.br ${termo}`, `produto.mercadolivre.com.br ${termo}`]) {
        const q = encodeURIComponent(consulta);
        const r = await fetchT(`https://html.duckduckgo.com/html/?q=${q}&kl=br-pt`, { headers: ML_HEADERS, redirect: "follow" });
        if (!r.ok) { console.warn(`[ml-ddg] HTTP ${r.status} termo="${termo}"`); continue; }
        achados = parseCardsMl((await r.text()).slice(0, 1500000));
        if (achados.length) break;
        await pausa(1500);
      }
      console.log(`[ml-ddg] termo="${termo}" ids=${achados.length}`);
      ids.push(...achados);
    } catch (e) { console.warn(`[ml-ddg] termo="${termo}": ${e.message}`); }
    if (ids.length >= 20) break;
    await pausa(1500);
  }
  ids = [...new Set(ids)].slice(0, 20);
  const out = [];
  for (const id of ids) { // sequencial, nunca rajada
    try {
      const item = await itemMlApi(id);
      if (item && preFiltro(item).ok) out.push(item);
      else if (item) console.warn(`[ml] ${id} reprovado ${preFiltro(item).motivos.join(",")}`);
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
      parseCardsMl('<a href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fproduto.mercadolivre.com.br%2FMLB-123456789-x">x</a>'));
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
  if (!finais.length) return;
  const r = await fetchT(`${WORKER_URL}/api/ingest-automatico`, { method: "POST", headers: cab({ "Content-Type": "application/json" }),
    body: JSON.stringify({ origem: "coletor-github-v217", coletado_em: new Date().toISOString(), itens: finais }) });
  console.log(`[ingest] HTTP ${r.status} ${(await r.text().catch(() => "")).slice(0, 300)}`);
}
main().then(() => process.exit(0)).catch((e) => { console.error(`[coleta] falha sem quebrar selo: ${e.message}`); process.exit(0); });
