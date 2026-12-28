#!/usr/bin/env node
// Coletor Papagaio Store (GitHub Actions, Node 20, sem dependências).
//
// Fluxo de cada rodada:
//   1. GET  {WORKER_URL}/api/status-standby   -> prontos >= 50: sai com código 0.
//   2. GET  {WORKER_URL}/api/fila-bruta-wpp   -> links/texto literais da fila.
//   3. RSS Bing + Google News (site: Mercado Livre / Shopee), termos 70/30.
//   4. Só entra item RSS com prova literal no XML: preço, nota, reviews,
//      vendidos e foto. Faltou qualquer um -> descarta. Nada é inventado.
//   5. Dedupe local e POST {WORKER_URL}/api/ingest-automatico (Bearer), até 15.
//
// Cada fetch tem timeout de 8s e try/catch próprio: uma fonte caída não
// derruba a rodada. Cada item também é processado com try/catch próprio.
//
// Teste sem segredo:  node scripts/auto-coleta.mjs --dry-run
// (usa mocks internos, mostra o payload e NÃO envia nada)

const TIMEOUT_MS = 8_000;
const META_STANDBY = 50;
const MAX_ENVIO = 15;
const CONSULTAS_POR_RODADA = 10; // 7 de categoria (70%) + 3 de novidade (30%)

const ROTAS = {
  status: "/api/status-standby",
  filaWpp: "/api/fila-bruta-wpp",
  ingest: "/api/ingest-automatico",
};

const DRY_RUN = process.argv.includes("--dry-run");
const WORKER_URL = (process.env.WORKER_URL || "https://papagaio-store-api.icarobahia12.workers.dev").replace(/\/+$/, "");
let INGEST_TOKEN = process.env.INGEST_TOKEN || "";
async function obterTokenGithub() {
  if (INGEST_TOKEN || DRY_RUN) return INGEST_TOKEN;
  const url = process.env.ACTIONS_ID_TOKEN_REQUEST_URL;
  const req = process.env.ACTIONS_ID_TOKEN_REQUEST_TOKEN;
  if (!url || !req) return "";
  const sep = url.includes("?") ? "&" : "?";
  const r = await fetch(`${url}${sep}audience=papagaio-store-api`, { headers: { Authorization: `Bearer ${req}` } });
  if (!r.ok) throw new Error(`OIDC GitHub HTTP ${r.status}`);
  INGEST_TOKEN = (await r.json()).value || "";
  return INGEST_TOKEN;
}

// ---------------------------------------------------------------- termos
// 70%: categorias demonstráveis/de impulso (padrão vencedor: produto no
// corpo, bolsos visíveis, utilidade entendida na hora) + modificadores.
const CATEGORIAS = [
  "pochete de perna", "bolsa transversal", "mochila antifurto",
  "organizador de bolsa", "porta celular pescoço", "cinto porta dinheiro",
  "bolsa de cintura", "carteira com trava rfid", "suporte celular carro",
  "suporte celular moto", "mini aspirador portátil", "aspirador de teclado",
  "luminária recarregável", "lanterna recarregável", "ventilador portátil",
  "umidificador portátil", "garrafa térmica", "copo térmico",
  "marmita elétrica", "mixer portátil", "mini seladora",
  "organizador de cabos", "cabo retrátil", "carregador sem fio",
  "escova elétrica limpeza", "mop giratório", "organizador de gaveta",
  "caixa organizadora dobrável", "suporte notebook", "apoio lombar",
  "joelheira compressão", "munhequeira", "meia compressão",
  "touca cetim", "escova alisadora", "secador portátil",
  "depilador elétrico", "massageador portátil", "bolsa térmica",
  "rede descanso portátil",
];
const MODIFICADORES = [
  "impermeável", "recarregável", "dobrável", "portátil", "ajustável",
  "sem fio", "antifurto", "com bolsos", "à prova d'água", "compacto",
  "2 em 1", "multifuncional",
];
// 30%: novidade/tendência (só termo de busca, nunca vira afirmação).
const NOVIDADES = [
  "achadinho viral", "novidade utilidade casa", "produto tendência",
  "lançamento utilidade", "achadinho de cozinha", "gadget novidade",
  "utilidade que ninguém conhece", "produto viral tiktok",
  "novidade organizador", "achadinho viagem",
];

const LOJAS = [
  { loja: "mercadolivre", dominio: "mercadolivre.com.br" },
  { loja: "shopee", dominio: "shopee.com.br" },
];

// Rodízio determinístico por janela de 10 min: cada rodada busca termos
// novos sem precisar guardar estado. COLETA_SEED força a janela (teste).
function janelaAtual() {
  const seed = Number(process.env.COLETA_SEED);
  if (Number.isFinite(seed)) return Math.trunc(seed);
  return Math.floor(Date.now() / (10 * 60 * 1000));
}

function escolher(lista, janela, passo, quantidade) {
  const saida = [];
  for (let i = 0; i < quantidade; i++) {
    saida.push(lista[Math.abs(janela * passo + i * 7) % lista.length]);
  }
  return saida;
}

function montarConsultas() {
  const janela = janelaAtual();
  const qtdCategoria = Math.round(CONSULTAS_POR_RODADA * 0.7); // 7
  const qtdNovidade = CONSULTAS_POR_RODADA - qtdCategoria; // 3
  const categorias = escolher(CATEGORIAS, janela, 3, qtdCategoria);
  const modificadores = escolher(MODIFICADORES, janela, 5, qtdCategoria);
  const novidades = escolher(NOVIDADES, janela, 11, qtdNovidade);

  const termos = [
    ...categorias.map((c, i) => ({ termo: `${c} ${modificadores[i]}`, tipo: "categoria" })),
    ...novidades.map((n) => ({ termo: n, tipo: "novidade" })),
  ];

  // Alterna loja e fonte RSS para equilibrar ML/Shopee e Bing/Google News.
  return termos.map((t, i) => {
    const loja = LOJAS[(i + janela) % LOJAS.length];
    const fonte = (i + janela) % 2 === 0 ? "bing" : "google_news";
    return { ...t, ...loja, fonte };
  });
}

function urlRss(consulta) {
  const q = encodeURIComponent(`site:${consulta.dominio} ${consulta.termo}`);
  return consulta.fonte === "bing"
    ? `https://www.bing.com/search?format=rss&q=${q}`
    : `https://news.google.com/rss/search?q=${q}&hl=pt-BR&gl=BR&ceid=BR:pt-419`;
}

// ---------------------------------------------------------------- fetch
async function fetchComTimeout(url, opcoes = {}) {
  const controle = new AbortController();
  const timer = setTimeout(() => controle.abort(), TIMEOUT_MS);
  try {
    return await fetch(url, { ...opcoes, signal: controle.signal });
  } finally {
    clearTimeout(timer);
  }
}

function cabecalhosWorker(extra = {}) {
  return { Authorization: `Bearer ${INGEST_TOKEN}`, ...extra };
}

// ---------------------------------------------------------------- XML/RSS
function decodificarEntidades(texto) {
  return String(texto || "")
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/&lt;/g, "<").replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&amp;/g, "&");
}

function textoLimpo(html) {
  return decodificarEntidades(html)
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function campoXml(bloco, nomes) {
  for (const nome of nomes) {
    const m = bloco.match(new RegExp(`<${nome}(?:\\s[^>]*)?>([\\s\\S]*?)</${nome}>`, "i"));
    if (m) return decodificarEntidades(m[1]).trim();
  }
  return "";
}

function fotoDoItem(bloco, descricaoHtml) {
  const candidatos = [
    bloco.match(/<enclosure[^>]+url=["']([^"']+)["'][^>]*>/i)?.[1],
    bloco.match(/<media:content[^>]+url=["']([^"']+)["'][^>]*>/i)?.[1],
    bloco.match(/<media:thumbnail[^>]+url=["']([^"']+)["'][^>]*>/i)?.[1],
    decodificarEntidades(descricaoHtml).match(/<img[^>]+src=["']([^"']+)["']/i)?.[1],
  ];
  for (const c of candidatos) {
    if (c && /^https?:\/\//i.test(c.trim())) return c.trim();
  }
  return null;
}

function parseRss(xml) {
  const itens = [];
  const blocos = String(xml || "").match(/<item[\s>][\s\S]*?<\/item>/gi) || [];
  for (const bloco of blocos) {
    try {
      const descricaoHtml = campoXml(bloco, ["description"]);
      itens.push({
        titulo: textoLimpo(campoXml(bloco, ["title"])),
        link: campoXml(bloco, ["link"]).trim(),
        descricao: textoLimpo(descricaoHtml),
        foto: fotoDoItem(bloco, descricaoHtml),
        publicado_em: campoXml(bloco, ["pubDate"]) || null,
      });
    } catch (erro) {
      console.warn(`[rss] item ignorado: ${erro.message}`);
    }
  }
  return itens;
}

// ------------------------------------------------------- prova literal
// Só aceita número que aparece escrito no XML. Sem prova, sem item.
function numeroBr(texto) {
  const limpo = String(texto).replace(/\./g, "").replace(",", ".");
  const n = Number(limpo);
  return Number.isFinite(n) ? n : null;
}

function extrairProva(item) {
  const texto = `${item.titulo} ${item.descricao}`;

  const precoM = texto.match(/R\$\s*([\d.]+,\d{2})/);
  const notaM =
    texto.match(/(\d[,.]\d)\s*(?:de\s*5|\/\s*5|estrelas?)/i) ||
    texto.match(/(?:nota|avalia[cç][aã]o)\s*(?:de\s*)?(\d[,.]\d)/i);
  const reviewsM = texto.match(/([\d.]+)\s*(?:avalia[cç][oõ]es|opini[oõ]es|reviews?)/i);
  const vendidosM =
    texto.match(/\+?\s*([\d.]+)\s*(?:mil\s*)?vendidos?/i) ||
    texto.match(/([\d.]+)\s*mil\s+vendidos?/i);

  const prova = {
    preco: precoM ? numeroBr(precoM[1]) : null,
    preco_texto: precoM ? precoM[0].trim() : null,
    nota: notaM ? numeroBr(notaM[1]) : null,
    nota_texto: notaM ? notaM[0].trim() : null,
    reviews: reviewsM ? numeroBr(reviewsM[1]) : null,
    reviews_texto: reviewsM ? reviewsM[0].trim() : null,
    vendidos: vendidosM
      ? numeroBr(vendidosM[1]) * (/mil/i.test(vendidosM[0]) ? 1000 : 1)
      : null,
    vendidos_texto: vendidosM ? vendidosM[0].trim() : null,
    foto: item.foto || null,
  };

  const faltando = ["preco", "nota", "reviews", "vendidos", "foto"]
    .filter((campo) => prova[campo] == null);
  return { prova, faltando };
}

function lojaDoLink(link) {
  try {
    const host = new URL(link).hostname.toLowerCase();
    if (host === "mercadolivre.com.br" || host.endsWith(".mercadolivre.com.br")) return "mercadolivre";
    if (host === "shopee.com.br" || host.endsWith(".shopee.com.br")) return "shopee";
    if (host === "meli.la" || host === "ml.achados.me") return "mercadolivre";
    if (host === "s.shopee.com.br" || host === "shopee.achados.me" || host.endsWith(".achados.me")) return "shopee";
    return null;
  } catch {
    return null;
  }
}

// ------------------------------------------------------------- dedupe
function chaveDedupe(item) {
  try {
    const u = new URL(item.link);
    for (const p of [...u.searchParams.keys()]) {
      if (/^(utm_|fbclid|gclid|ref|tracking|share)/i.test(p)) u.searchParams.delete(p);
    }
    return `${u.hostname.toLowerCase()}${u.pathname.replace(/\/$/, "")}?${u.searchParams}`;
  } catch {
    return String(item.link || item.titulo || "").toLowerCase().trim();
  }
}

function dedupe(itens) {
  const vistos = new Set();
  const saida = [];
  for (const item of itens) {
    const chave = chaveDedupe(item);
    if (!chave || vistos.has(chave)) continue;
    vistos.add(chave);
    saida.push(item);
  }
  return saida;
}

// ------------------------------------------------------- fila WhatsApp
// Extrai só link + texto literal que já vieram na fila. Sem prova inventada:
// quem enriquece/confere é o Worker.
function itensDaFilaWpp(dados) {
  const lista = Array.isArray(dados)
    ? dados
    : dados?.itens || dados?.items || dados?.fila || dados?.links ||
      dados?.mensagens || dados?.dados || [];
  const itens = [];
  for (const bruto of Array.isArray(lista) ? lista : []) {
    try {
      const texto = typeof bruto === "string"
        ? bruto
        : bruto?.texto || bruto?.text || bruto?.mensagem || bruto?.descricao || "";
      const links = new Set();
      const linkDireto = typeof bruto === "object" ? bruto?.link || bruto?.url : null;
      if (linkDireto) links.add(String(linkDireto).trim());
      for (const m of String(texto).matchAll(/https?:\/\/[^\s<>"')\]]+/gi)) {
        links.add(m[0].replace(/[.,;]+$/, ""));
      }
      for (const link of links) {
        const loja = lojaDoLink(link);
        if (!loja) continue; // só ML/Shopee; resto da fila é ignorado
        itens.push({
          fonte: "whatsapp_fila_bruta",
          loja,
          link,
          link_origem: link,
          titulo: (typeof bruto === "object" && bruto?.titulo) || null,
          texto_original: String(texto).trim() || (typeof bruto === "object" ? bruto?.titulo : null) || null,
          prova: null,
        });
      }
    } catch (erro) {
      console.warn(`[wpp] item ignorado: ${erro.message}`);
    }
  }
  return itens;
}


// ------------------------------------------------- enriquecimento real
// Link cru da fila nao tem nome/foto/preco: o ingest rejeita. Aqui o
// coletor (runner do GitHub, IP diferente do Worker) abre a pagina real
// do anuncio e extrai so fato literal: og:title/og:image, JSON-LD
// (offers.price, aggregateRating) e meta tags. Nada inventado.
function metaConteudo(html, nomes) {
  for (const nome of nomes) {
    const re = new RegExp(`<meta[^>]+(?:property|name|itemprop)=["']${nome}["'][^>]*>`, "i");
    const tag = html.match(re)?.[0];
    const c = tag?.match(/content=["']([^"']+)["']/i)?.[1];
    if (c) return decodificarEntidades(c).trim();
  }
  return null;
}
function jsonLdProdutos(html) {
  const saida = [];
  for (const m of html.matchAll(/<script[^>]+application\/ld\+json[^>]*>([\s\S]*?)<\/script>/gi)) {
    try {
      const dados = JSON.parse(m[1].trim());
      const pilha = Array.isArray(dados) ? [...dados] : [dados];
      while (pilha.length) {
        const o = pilha.pop();
        if (!o || typeof o !== "object") continue;
        if (o["@graph"]) pilha.push(...[].concat(o["@graph"]));
        if (/product/i.test(String(o["@type"] || "")) || o.offers || o.aggregateRating) saida.push(o);
      }
    } catch {}
  }
  return saida;
}

async function enriquecerMlApi(item, urlFinal) {
  const catalogo = urlFinal.match(/\/p\/(MLB\d+)/i)?.[1];
  const anuncio = urlFinal.match(/(MLB)-?(\d{6,})/i);
  const id = catalogo || (anuncio ? `MLB${anuncio[2]}` : null);
  if (!id) return null;
  const base = catalogo ? `https://api.mercadolibre.com/products/${id}` : `https://api.mercadolibre.com/items/${id}`;
  const revBase = catalogo ? `https://api.mercadolibre.com/reviews/product/${id}` : `https://api.mercadolibre.com/reviews/item/${id}`;
  const headers = { "User-Agent": "PapagaioStore/1.0", Accept: "application/json" };
  const [rItem, rRev] = await Promise.all([
    fetchComTimeout(base, { headers }).catch(() => null),
    fetchComTimeout(revBase, { headers }).catch(() => null),
  ]);
  const dados = rItem && rItem.ok ? await rItem.json().catch(() => null) : null;
  const rev = rRev && rRev.ok ? await rRev.json().catch(() => null) : null;
  if (!dados && !rev) return null;
  const foto = dados?.pictures?.[0]?.secure_url || dados?.pictures?.[0]?.url
    || (dados?.thumbnail ? dados.thumbnail.replace(/-I\.jpg/i, "-O.jpg") : null);
  return {
    nome: dados?.name || dados?.title || null,
    foto,
    preco: dados?.price != null ? Number(dados.price) : null,
    nota: rev?.rating_average != null ? Number(rev.rating_average) : null,
    reviews_total: rev?.paging?.total != null ? Number(rev.paging.total)
      : (rev?.total != null ? Number(rev.total) : null),
    vendidos: dados?.sold_quantity != null ? Number(dados.sold_quantity) : null,
    condicao_ml: dados?.condition || null,
    item_id_ml: id,
    descricao: dados?.short_description?.content || null,
    caracteristicas_reais: Array.isArray(dados?.attributes)
      ? dados.attributes.map((a) => [a.name, a.value_name].filter(Boolean).join(": ")).filter((x) => x.length >= 8).slice(0, 6)
      : null,
  };
}

async function enriquecerItem(item) {
  if (item.nome && item.foto && item.preco != null) return item;
  const resp = await fetchComTimeout(item.link, {
    redirect: "follow",
    headers: { "User-Agent": "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126 Safari/537.36",
      "Accept-Language": "pt-BR,pt;q=0.9" },
  });
  const urlFinal = resp.url || item.link;
  const html = (await resp.text()).slice(0, 900000);
  const lojaFinal = lojaDoLink(urlFinal) || item.loja;
  const produtos = jsonLdProdutos(html);
  const prod = produtos[0] || {};
  const offers = Array.isArray(prod.offers) ? prod.offers[0] : (prod.offers || {});
  const rating = prod.aggregateRating || {};
  const imagemLd = Array.isArray(prod.image) ? prod.image[0] : prod.image;
  const textoPagina = textoLimpo(html.slice(0, 400000));
  const precoMeta = metaConteudo(html, ["product:price:amount", "og:price:amount", "twitter:data1", "price"]);
  const notaTexto = textoPagina.match(/(\d[,.]\d)\s*(?:de\s*5|\/\s*5|estrelas?)/i)
    || textoPagina.match(/(?:nota|avalia[cç][aã]o)\s*(?:de\s*)?(\d[,.]\d)/i);
  const reviewsTexto = textoPagina.match(/([\d.]+)\s*(?:avalia[cç][oõ]es|opini[oõ]es|reviews?)/i);
  const vendidosTexto = textoPagina.match(/\+?\s*([\d.]+)\s*(mil\s*)?vendidos?/i);
  const descricao = metaConteudo(html, ["og:description", "description", "twitter:description"]) || prod.description || null;
  const viaApi = lojaFinal === "mercadolivre" ? await enriquecerMlApi(item, urlFinal).catch(() => null) : null;
  const nome = prod.name || metaConteudo(html, ["og:title", "twitter:title"]) || item.titulo || null;
  return {
    ...item,
    loja: lojaFinal,
    produto_url: urlFinal.split("#")[0],
    nome: viaApi?.nome || (nome ? String(nome).replace(/\s*[|\\-]\s*(Mercado Livre|Shopee).*$/i, "").trim() : null),
    titulo: nome || item.titulo || null,
    foto: viaApi?.foto || imagemLd || metaConteudo(html, ["og:image", "twitter:image"]) || null,
    preco: viaApi?.preco ?? (offers.price != null ? Number(offers.price)
      : (precoMeta ? numeroBr(String(precoMeta).replace(/[^\d.,]/g, "")) : null)),
    nota: viaApi?.nota ?? (rating.ratingValue != null ? Number(rating.ratingValue)
      : (notaTexto ? numeroBr(notaTexto[1]) : null)),
    reviews_total: viaApi?.reviews_total ?? (rating.reviewCount != null ? Number(rating.reviewCount)
      : (rating.ratingCount != null ? Number(rating.ratingCount)
        : (reviewsTexto ? numeroBr(reviewsTexto[1]) : null))),
    vendidos: viaApi?.vendidos ?? (vendidosTexto ? numeroBr(vendidosTexto[1]) * (/mil/i.test(vendidosTexto[0]) ? 1000 : 1) : null),
    condicao_ml: viaApi?.condicao_ml || null,
    item_id_ml: viaApi?.item_id_ml || null,
    descricao,
    caracteristicas_reais: (viaApi?.caracteristicas_reais?.length ? viaApi.caracteristicas_reais : null) || (descricao
      ? descricao.split(/[.;•|]/).map((x) => x.trim()).filter((x) => x.length >= 12).slice(0, 6)
      : null),
  };
}


// Busca ativa ML pela API publica (runner tem IP diferente do Worker,
// que recebe 403). So fato literal da API; reviews conferidos item a item.
async function coletarBuscaMl() {
  const termos = ["pochete perna impermeavel", "bolsa transversal antifurto",
    "organizador pia cozinha", "suporte articulado celular mesa",
    "mini seladora portatil", "luminaria led sensor movimento",
    "kit organizador mala viagem", "garrafa termica inox display",
    "suporte notebook aluminio", "cortador legumes multifuncional"];
  const janela = janelaAtual();
  const termo = termos[Math.abs(janela) % termos.length];
  const headers = { "User-Agent": "PapagaioStore/1.0", Accept: "application/json" };
  try {
    const url = `https://api.mercadolibre.com/sites/MLB/search?q=${encodeURIComponent(termo)}&price=80-149&condition=new&limit=20`;
    const resp = await fetchComTimeout(url, { headers });
    if (!resp.ok) { console.warn(`[busca-ml] HTTP ${resp.status} termo="${termo}"`); return []; }
    const dados = await resp.json();
    const resultados = Array.isArray(dados.results) ? dados.results : [];
    const itens = [];
    for (const r of resultados.slice(0, 12)) {
      try {
        if (!r.id || !r.title || r.price == null) continue;
        const revResp = await fetchComTimeout(`https://api.mercadolibre.com/reviews/item/${r.id}`, { headers }).catch(() => null);
        const rev = revResp && revResp.ok ? await revResp.json().catch(() => null) : null;
        const nota = rev?.rating_average != null ? Number(rev.rating_average) : null;
        const reviews = rev?.paging?.total != null ? Number(rev.paging.total) : null;
        if (nota == null || nota < 4.7 || reviews == null || reviews < 35) continue;
        itens.push({
          fonte: "busca_ml_api", loja: "mercadolivre",
          link: r.permalink, link_origem: r.permalink, produto_url: r.permalink,
          nome: r.title, titulo: r.title,
          foto: r.thumbnail ? r.thumbnail.replace(/-I\.jpg/i, "-O.jpg") : null,
          preco: Number(r.price), nota, reviews_total: reviews,
          vendidos: r.sold_quantity != null ? Number(r.sold_quantity) : null,
          condicao_ml: r.condition || null, item_id_ml: r.id,
          caracteristicas_reais: Array.isArray(r.attributes)
            ? r.attributes.map((a) => [a.name, a.value_name].filter(Boolean).join(": ")).filter((x) => x.length >= 8).slice(0, 6)
            : null,
        });
        if (itens.length >= 8) break;
      } catch {}
    }
    console.log(`[busca-ml] termo="${termo}" resultados=${resultados.length} aprovados=${itens.length}`);
    return itens;
  } catch (erro) {
    console.warn(`[busca-ml] ${erro.message}`);
    return [];
  }
}

// ---------------------------------------------------------------- mocks
// Só para --dry-run local, sem segredo e sem rede.
const MOCK = {
  status: { ok: true, prontos: Number(process.env.MOCK_PRONTOS ?? 12), meta: META_STANDBY },
  filaWpp: {
    ok: true,
    itens: [
      { texto: "Olha essa pochete https://www.mercadolivre.com.br/p/MLB12345678?utm_source=wpp" },
      { texto: "link repetido https://www.mercadolivre.com.br/p/MLB12345678" },
      { texto: "fora das lojas https://exemplo.com/produto" },
    ],
  },
  rss: `<?xml version="1.0"?><rss><channel>
    <item>
      <title>Pochete de Perna Impermeável com Bolsos</title>
      <link>https://www.mercadolivre.com.br/pochete-de-perna/p/MLB99999999</link>
      <description>R$ 59,90 · 4,8 de 5 estrelas · 1.234 avaliações · +500 vendidos</description>
      <enclosure url="https://http2.mlstatic.com/foto-pochete.jpg" type="image/jpeg"/>
    </item>
    <item>
      <title>Produto sem prova completa</title>
      <link>https://shopee.com.br/produto-i.111.222</link>
      <description>R$ 39,90 imperdível</description>
    </item>
  </channel></rss>`,
};

// ---------------------------------------------------------------- etapas
async function lerStatusStandby() {
  if (DRY_RUN) return MOCK.status;
  const resp = await fetchComTimeout(`${WORKER_URL}${ROTAS.status}`, {
    headers: cabecalhosWorker(),
  });
  if (!resp.ok) throw new Error(`status-standby HTTP ${resp.status}`);
  return resp.json();
}

function prontosDoStatus(dados) {
  const candidatos = [
    dados?.prontos, dados?.standby?.prontos,
    dados?.standby_curadoria?.prontos, dados?.total_prontos,
  ];
  for (const c of candidatos) {
    const n = Number(c);
    if (Number.isFinite(n)) return n;
  }
  return null;
}

async function coletarFilaWpp() {
  try {
    let dados;
    if (DRY_RUN) {
      dados = MOCK.filaWpp;
    } else {
      const resp = await fetchComTimeout(`${WORKER_URL}${ROTAS.filaWpp}`, {
        headers: cabecalhosWorker(),
      });
      if (!resp.ok) throw new Error(`fila-bruta-wpp HTTP ${resp.status}`);
      dados = await resp.json();
    }
    const itens = itensDaFilaWpp(dados);
    console.log(`[wpp] ${itens.length} link(s) ML/Shopee na fila bruta`);
    return itens;
  } catch (erro) {
    console.warn(`[wpp] fonte indisponível nesta rodada: ${erro.message}`);
    return [];
  }
}

async function coletarRss() {
  const consultas = DRY_RUN ? montarConsultas().slice(0, 1) : montarConsultas();
  const aprovados = [];
  let descartados = 0;

  for (const consulta of consultas) {
    try {
      let xml;
      if (DRY_RUN) {
        xml = MOCK.rss;
      } else {
        const resp = await fetchComTimeout(urlRss(consulta), {
          headers: { "User-Agent": "PapagaioStore-Coletor/1.0 (+github-actions)" },
        });
        if (!resp.ok) throw new Error(`RSS HTTP ${resp.status}`);
        xml = await resp.text();
      }

      for (const item of parseRss(xml)) {
        try {
          const loja = lojaDoLink(item.link);
          if (!loja || !item.titulo) { descartados++; continue; }
          const { prova, faltando } = extrairProva(item);
          if (faltando.length) { descartados++; continue; }
          aprovados.push({
            fonte: `rss_${consulta.fonte}`,
            loja,
            link: item.link,
            link_origem: item.link,
            produto_url: item.link,
            titulo: item.titulo,
            nome: item.titulo,
            foto: prova.foto,
            preco: prova.preco,
            nota: prova.nota,
            reviews_total: prova.reviews,
            vendidos: prova.vendidos,
            texto_original: item.descricao || null,
            termo: consulta.termo,
            tipo_termo: consulta.tipo,
            publicado_em: item.publicado_em,
            prova,
          });
        } catch (erro) {
          descartados++;
          console.warn(`[rss] item ignorado: ${erro.message}`);
        }
      }
    } catch (erro) {
      console.warn(`[rss] ${consulta.fonte}/${consulta.loja} "${consulta.termo}": ${erro.message}`);
    }
  }

  console.log(`[rss] ${aprovados.length} com prova completa, ${descartados} descartado(s) sem prova`);
  return aprovados;
}

// Alterna fila WhatsApp e RSS para nenhuma fonte monopolizar os 15.
function intercalar(a, b, maximo) {
  const saida = [];
  for (let i = 0; saida.length < maximo && (i < a.length || i < b.length); i++) {
    if (i < a.length) saida.push(a[i]);
    if (saida.length < maximo && i < b.length) saida.push(b[i]);
  }
  return saida;
}

async function enviar(itens) {
  const payload = {
    origem: "coletor-github",
    coletado_em: new Date().toISOString(),
    itens,
  };
  if (DRY_RUN) {
    console.log("[dry-run] payload que SERIA enviado (nada foi enviado):");
    console.log(JSON.stringify(payload, null, 2));
    return;
  }
  const resp = await fetchComTimeout(`${WORKER_URL}${ROTAS.ingest}`, {
    method: "POST",
    headers: cabecalhosWorker({ "Content-Type": "application/json" }),
    body: JSON.stringify(payload),
  });
  const corpo = await resp.text().catch(() => "");
  if (!resp.ok) throw new Error(`ingest-automatico HTTP ${resp.status}: ${corpo.slice(0, 200)}`);
  console.log(`[ingest] ${itens.length} item(ns) enviados: ${corpo.slice(0, 200)}`);
}

// ---------------------------------------------------------------- main
async function main() {
  if (!DRY_RUN) await obterTokenGithub();
  if (!DRY_RUN && (!WORKER_URL || !INGEST_TOKEN)) {
    console.error("Falta autenticação do coletor; encerrando sem quebrar o selo.");
    return; // exit 0: coletor nunca quebra o workflow do selo
  }

  // 1) Standby primeiro: cheio = nada a fazer nesta rodada.
  try {
    const prontos = prontosDoStatus(await lerStatusStandby());
    console.log(`[standby] prontos=${prontos ?? "desconhecido"}/${META_STANDBY}`);
    if (prontos != null && prontos >= META_STANDBY) {
      console.log("[standby] meta atingida, encerrando sem coletar.");
      return; // exit 0
    }
  } catch (erro) {
    // Sem confirmação do standby, coleta mesmo assim: quem barra duplicado
    // e excesso é o Worker no ingest. Fonte caída não para a rodada.
    console.warn(`[standby] não confirmou (${erro.message}); seguindo a coleta.`);
  }

  // 2) Fontes independentes: uma caída não derruba a outra.
  const [wpp, rss, buscaMl] = await Promise.all([coletarFilaWpp(), coletarRss(), DRY_RUN ? Promise.resolve([]) : coletarBuscaMl()]);

  // 3) Dedupe local + teto de 15 por rodada.
  const itens = intercalar(dedupe(buscaMl), intercalar(dedupe(wpp), dedupe(rss), MAX_ENVIO), MAX_ENVIO);
  const candidatos = dedupe(itens).slice(0, MAX_ENVIO);
  const finais = (await Promise.all(candidatos.map(async (item) => {
    try {
      const e = DRY_RUN ? item : await enriquecerItem(item);
      if (!(e.nome && e.foto && e.preco != null)) console.log(`[enriquecer] incompleto nome=${!!e.nome} foto=${!!e.foto} preco=${e.preco}: ${item.link}`);
      return e; // manda mesmo incompleto: ingest registra motivo exato
    } catch (erro) {
      console.warn(`[enriquecer] ${item.link}: ${erro.message}`);
      return { ...item, nome: item.titulo || null };
    }
  }))).filter(Boolean);
  console.log(`[coleta] buscaMl=${buscaMl.length} wpp=${wpp.length} rss=${rss.length} -> enviando ${finais.length}`);

  if (!finais.length) {
    console.log("[coleta] nada com prova/link válido nesta rodada.");
    return; // exit 0: rodada vazia não é erro
  }
  await enviar(finais);
}

main().catch((erro) => {
  console.error(`[coleta] falha (sem quebrar o selo): ${erro.message}`);
  process.exit(0);
});
