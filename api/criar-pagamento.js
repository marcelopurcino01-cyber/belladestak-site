// ============================================================
// Bella Destak — Criar pagamento no Mercado Pago (Checkout Pro)
// Função serverless da Vercel: fica na pasta "api" do projeto.
//// ============================================================
// Bella Destak — Criar pagamento no Mercado Pago (Checkout Pro)
// Função serverless da Vercel: fica na pasta "api" do projeto.
//
// SEGURANÇA:
// - MP_ACCESS_TOKEN e ME_TOKEN ficam só nas Environment
//   Variables da Vercel. Nunca no GitHub, no chat ou aqui.
// - Preço nunca vem do navegador.
// - Se SUPABASE_URL + SUPABASE_PUBLISHABLE_KEY existirem na
//   Vercel, preço, visibilidade e estoque controlado vêm do
//   banco (produtos visíveis, buscados pelo slug). Produto
//   inválido, sob consulta ou esgotado bloqueia o pagamento.
// - Se o Supabase ainda não estiver configurado, usa os preços
//   atuais por tipo (transição sem derrubar a loja).
// - Atacado: soma peças do mesmo tipo; se os mínimos dos
//   produtos daquele tipo no carrinho divergirem, vale o
//   MENOR mínimo (mesma regra da loja).
// - Baixa automática de estoque após pagamento aprovado NÃO
//   entra nesta etapa: o estoque é conferido aqui antes de
//   abrir o pagamento e ajustado manualmente no painel.
// ============================================================

const { calcularFrete } = require("../frete-por-cep.js");
const { cotarMelhorEnvio } = require("./calcular-frete.js");

const PRECOS = {
  camiseta: { normal: 44.90, atacado: 35.90, titulo: "Camiseta Bella Destak" },
  caneca:   { normal: 40.00, atacado: 19.90, titulo: "Caneca Bella Destak" },
  toalha:   { normal: 14.90, atacado: 10.90, titulo: "Toalha de lavabo Bella Destak" },
};
const QTD_MINIMA_ATACADO = 5;
const SIZES = ["PP", "P", "M", "G", "GG", "G1", "G2", "G3"];
const SITE = "https://www.belladestak.com.br";

function tipoFrete(tipo) {
  return tipo === "caneca" || tipo === "toalha" ? tipo : "camiseta";
}
function erroHttp(status, mensagem) {
  const e = new Error(mensagem);
  e.status = status;
  return e;
}
function validarItensBasicos(itensPedido) {
  if (!Array.isArray(itensPedido) || itensPedido.length === 0 || itensPedido.length > 50) {
    throw erroHttp(400, "Carrinho vazio ou inválido.");
  }
  return itensPedido.map((item) => {
    const qtd = Number(item && item.quantidade);
    if (!Number.isInteger(qtd) || qtd <= 0 || qtd > 200) {
      throw erroHttp(400, "Item inválido no carrinho.");
    }
    return {
      slug: String((item && item.slug) || "").trim(),
      tamanho: String((item && item.tamanho) || "").trim().toUpperCase(),
      tipo: String((item && item.tipo) || "").trim(),
      quantidade: qtd,
      nome: String((item && item.nome) || "").slice(0, 100),
    };
  });
}

// Preços atuais por tipo (fallback de transição, sem Supabase).
function precificarFallback(itens) {
  const porTipo = {};
  for (const item of itens) {
    if (!PRECOS[item.tipo]) throw erroHttp(400, "Item inválido no carrinho.");
    if (!porTipo[item.tipo]) porTipo[item.tipo] = { quantidade: 0, nomes: [] };
    porTipo[item.tipo].quantidade += item.quantidade;
    porTipo[item.tipo].nomes.push(item.nome || PRECOS[item.tipo].titulo);
  }
  const linhas = [];
  const itensFreteMap = {};
  for (const tipo of Object.keys(porTipo)) {
    const { quantidade, nomes } = porTipo[tipo];
    const atacado = quantidade >= QTD_MINIMA_ATACADO;
    linhas.push({
      id: tipo,
      title: nomes[0] + (atacado ? " (atacado)" : ""),
      quantity: quantidade,
      unit_price: atacado ? PRECOS[tipo].atacado : PRECOS[tipo].normal,
    });
    itensFreteMap[tipoFrete(tipo)] = (itensFreteMap[tipoFrete(tipo)] || 0) + quantidade;
  }
  return { linhas, itensFreteMap, fontePrecos: "precos-atuais" };
}

// Preços e estoque do banco. `produtos` é a lista vinda do
// Supabase (só visíveis); qualquer slug fora dela bloqueia.
function precificarBanco(itens, produtos) {
  const porSlug = {};
  for (const p of produtos || []) porSlug[p.slug] = p;

  const resolvidos = itens.map((item) => {
    if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(item.slug)) {
      throw erroHttp(400, "Item inválido no carrinho. Atualize a página e tente de novo.");
    }
    const p = porSlug[item.slug];
    if (!p) throw erroHttp(400, "Um produto do carrinho não está mais disponível. Atualize a página e confira o carrinho.");
    if (p.quote_only) throw erroHttp(400, `"${p.name}" é sob consulta e fecha pelo WhatsApp.`);
    if (!(Number(p.price_normal) > 0)) throw erroHttp(400, `"${p.name}" está sem preço válido. Chame a loja no WhatsApp.`);
    let tamanho = "";
    if (p.has_sizes) {
      tamanho = item.tamanho;
      if (!SIZES.includes(tamanho)) throw erroHttp(400, `Escolha o tamanho de "${p.name}".`);
    }
    return { item, p, tamanho };
  });

  // Estoque controlado: soma por produto+tamanho antes de comparar.
  const pedidoEstoque = {};
  for (const { item, p, tamanho } of resolvidos) {
    if (!p.stock_controlled) continue;
    const chave = p.slug + "|" + (p.has_sizes ? tamanho : "unico");
    pedidoEstoque[chave] = (pedidoEstoque[chave] || 0) + item.quantidade;
    const disponivel = Number((p.stock || {})[p.has_sizes ? tamanho : "unico"] || 0);
    if (pedidoEstoque[chave] > disponivel) {
      throw erroHttp(400, disponivel > 0
        ? `Só restam ${disponivel} unidade(s) de "${p.name}"${tamanho ? " tamanho " + tamanho : ""}. Ajuste a quantidade.`
        : `"${p.name}"${tamanho ? " tamanho " + tamanho : ""} está esgotado.`);
    }
  }

  // Atacado por tipo, menor mínimo entre os produtos do tipo.
  const qtdTipo = {};
  const minTipo = {};
  for (const { item, p } of resolvidos) {
    qtdTipo[p.product_type] = (qtdTipo[p.product_type] || 0) + item.quantidade;
    if (Number(p.price_wholesale) > 0) {
      const min = Math.max(1, Number(p.wholesale_min) || QTD_MINIMA_ATACADO);
      minTipo[p.product_type] = minTipo[p.product_type] == null ? min : Math.min(minTipo[p.product_type], min);
    }
  }

  const linhas = [];
  const itensFreteMap = {};
  for (const { item, p, tamanho } of resolvidos) {
    const atacado = Number(p.price_wholesale) > 0
      && minTipo[p.product_type] != null
      && qtdTipo[p.product_type] >= minTipo[p.product_type];
    linhas.push({
      id: (p.slug + (tamanho ? "-" + tamanho.toLowerCase() : "")).slice(0, 60),
      title: (p.name + (tamanho ? " — tamanho " + tamanho : "") + (atacado ? " (atacado)" : "")).slice(0, 120),
      quantity: item.quantidade,
      unit_price: atacado ? Number(p.price_wholesale) : Number(p.price_normal),
    });
    const tf = tipoFrete(p.product_type);
    itensFreteMap[tf] = (itensFreteMap[tf] || 0) + item.quantidade;
  }
  return { linhas, itensFreteMap, fontePrecos: "supabase" };
}

async function buscarProdutosSupabase(slugs, env, fetchImpl) {
  const base = String(env.SUPABASE_URL).replace(/\/$/, "");
  const lista = [...new Set(slugs)].join(",");
  const url = base + "/rest/v1/products?store=eq.bella-destak&visible=eq.true"
    + "&slug=in.(" + lista + ")"
    + "&select=slug,name,product_type,has_sizes,price_normal,price_wholesale,wholesale_min,stock,stock_controlled,quote_only";
  const r = await fetchImpl(url, { headers: { apikey: env.SUPABASE_PUBLISHABLE_KEY } });
  if (!r.ok) throw erroHttp(503, "Não foi possível conferir os produtos agora. Tente de novo em instantes ou chame no WhatsApp.");
  const dados = await r.json().catch(() => null);
  if (!Array.isArray(dados)) throw erroHttp(503, "Não foi possível conferir os produtos agora. Tente de novo em instantes ou chame no WhatsApp.");
  return dados;
}

async function handler(req, res) {
  if (req.method !== "POST") {
    return res.status(405).json({ erro: "Método não permitido." });
  }
  const token = process.env.MP_ACCESS_TOKEN;
  if (!token) {
    return res.status(500).json({ erro: "Pagamento ainda não configurado. Fale com a loja no WhatsApp." });
  }
  try {
    const corpo = typeof req.body === "string" ? JSON.parse(req.body) : (req.body || {});
    const cepDestino = corpo.cepDestino;
    const freteServicoId = corpo.freteServicoId;
    const nomeCliente = String(corpo.nome || "").slice(0, 80);
    const itens = validarItensBasicos(corpo.itens);

    let resultado;
    if (process.env.SUPABASE_URL && process.env.SUPABASE_PUBLISHABLE_KEY) {
      const slugs = itens.map((i) => i.slug);
      if (slugs.some((s) => !/^[a-z0-9]+(-[a-z0-9]+)*$/.test(s))) {
        throw erroHttp(400, "Item inválido no carrinho. Atualize a página e tente de novo.");
      }
      const produtos = await buscarProdutosSupabase(slugs, process.env, fetch);
      resultado = precificarBanco(itens, produtos);
    } else {
      resultado = precificarFallback(itens);
    }

    const itensMP = resultado.linhas.map((l) => ({ ...l, currency_id: "BRL" }));
    const valorProdutos = resultado.linhas.reduce((s, l) => s + l.unit_price * l.quantity, 0);
    const itensFrete = Object.keys(resultado.itensFreteMap)
      .map((tipo) => ({ tipo, quantidade: resultado.itensFreteMap[tipo] }));

    // Frete recalculado no servidor (Melhor Envio ou tabela reserva).
    let frete = null;
    let fonteFrete = "tabela-estimada";
    if (freteServicoId != null && freteServicoId !== "") {
      const cotacao = await cotarMelhorEnvio({ itens: itensFrete, cepDestino });
      if (cotacao.ok) {
        const escolhida = cotacao.opcoes.find((o) => String(o.id) === String(freteServicoId));
        if (escolhida) {
          const prazo = escolhida.prazoMin != null && escolhida.prazoMax != null
            ? `${escolhida.prazoMin} a ${escolhida.prazoMax}`
            : (escolhida.prazoDias != null ? String(escolhida.prazoDias) : "");
          frete = { ok: true, valor: escolhida.preco, prazoDiasUteis: prazo, regiao: `${escolhida.transportadora} — ${escolhida.servico}` };
          fonteFrete = "melhor-envio";
        }
      }
    }
    if (!frete) {
      frete = calcularFrete({ cepDestino, itens: itensFrete, valorProdutos });
      fonteFrete = "tabela-estimada";
    }
    if (!frete.ok) {
      return res.status(400).json({ erro: frete.erro, fonteFrete });
    }
    if (frete.valor > 0) {
      itensMP.push({
        id: "frete",
        title: fonteFrete === "melhor-envio"
          ? `Frete ${frete.regiao} (prazo estimado: ${frete.prazoDiasUteis} dias úteis após a produção)`
          : `Frete para ${frete.regiao} (prazo estimado: ${frete.prazoDiasUteis} dias úteis após a produção)`,
        quantity: 1,
        unit_price: frete.valor,
        currency_id: "BRL",
      });
    }

    const preferencia = {
      items: itensMP,
      payer: nomeCliente ? { name: nomeCliente } : undefined,
      back_urls: {
        success: `${SITE}/?pagamento=aprovado`,
        failure: `${SITE}/?pagamento=recusado`,
        pending: `${SITE}/?pagamento=pendente`,
      },
      auto_return: "approved",
      statement_descriptor: "BELLA DESTAK",
      external_reference: `BD-${Date.now()}`,
    };

    const resposta = await fetch("https://api.mercadopago.com/checkout/preferences", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify(preferencia),
    });
    const dados = await resposta.json().catch(() => ({}));
    if (!resposta.ok || !dados.init_point) {
      return res.status(502).json({ erro: "Não foi possível abrir o pagamento agora. Tente de novo ou chame no WhatsApp." });
    }
    return res.status(200).json({
      linkPagamento: dados.init_point,
      valorProdutos: Math.round(valorProdutos * 100) / 100,
      frete: frete.valor,
      prazoFreteDiasUteis: frete.prazoDiasUteis,
      regiaoFrete: frete.regiao,
      fonteFrete,
      fontePrecos: resultado.fontePrecos,
    });
  } catch (e) {
    if (e && e.status) return res.status(e.status).json({ erro: e.message });
    return res.status(500).json({ erro: "Erro ao criar o pagamento. Tente de novo ou chame no WhatsApp." });
  }
}

module.exports = handler;
module.exports._test = { validarItensBasicos, precificarFallback, precificarBanco, buscarProdutosSupabase, tipoFrete };

// SEGURANÇA:
// - A chave secreta (Access Token) NÃO fica neste arquivo.
//   Ela entra só nas configurações da Vercel, em
//   Environment Variables (Variáveis de Ambiente), com o nome
//   MP_ACCESS_TOKEN. Nunca colar a chave no GitHub nem no chat.
// - Os preços são conferidos AQUI no servidor, numa lista
//   conhecida. O navegador só diz o tipo e a quantidade; se
//   alguém tentar adulterar o preço na tela, não adianta.
// ============================================================

const { calcularFrete } = require("../frete-por-cep.js");
const { cotarMelhorEnvio } = require("./calcular-frete.js");

// ------------------------------------------------------------
// PREÇOS CONHECIDOS — conferidos no index publicado da loja
// (workspace/your_files/bella-destak-publicar/index.html,
//  BASE_PRICES, em 23/12/2026):
//   camiseta: R$ 44,90 | atacado (5+ do mesmo tipo): R$ 35,90
//   caneca:   R$ 40,00 | atacado: R$ 19,90
//             (na loja a caneca tem Pix R$ 35,00; no Checkout
//              Pro quem escolhe Pix/cartão é o cliente na tela
//              do Mercado Pago, então aqui vai o preço cheio —
//              CONFERIR com Marcelo se mantém assim)
//   toalha:   R$ 14,90 | atacado: R$ 10,90
// Personalizadas/uniformes sob consulta NÃO entram aqui:
// continuam fechando pelo WhatsApp.
// Se algum preço mudar na loja, mudar aqui também.
// ------------------------------------------------------------
const PRECOS = {
  camiseta: { normal: 44.90, atacado: 35.90, titulo: "Camiseta Bella Destak" },
  caneca:   { normal: 40.00, atacado: 19.90, titulo: "Caneca Bella Destak" },
  toalha:   { normal: 14.90, atacado: 10.90, titulo: "Toalha de lavabo Bella Destak" },
};
const QTD_MINIMA_ATACADO = 5; // 5+ peças do mesmo tipo

const SITE = "https://www.belladestak.com.br";

module.exports = async (req, res) => {
  if (req.method !== "POST") {
    return res.status(405).json({ erro: "Método não permitido." });
  }

  const token = process.env.MP_ACCESS_TOKEN;
  if (!token) {
    // Não vaza detalhe para o cliente; só avisa que falta configurar.
    return res.status(500).json({ erro: "Pagamento ainda não configurado. Fale com a loja no WhatsApp." });
  }

  try {
    const corpo = typeof req.body === "string" ? JSON.parse(req.body) : (req.body || {});
    const itensPedido = corpo.itens;
    const cepDestino = corpo.cepDestino;
    // Serviço do Melhor Envio escolhido pelo cliente na tela
    // (só o id; o PREÇO é sempre recalculado aqui no servidor).
    const freteServicoId = corpo.freteServicoId;
    const nomeCliente = String(corpo.nome || "").slice(0, 80);

    if (!Array.isArray(itensPedido) || itensPedido.length === 0 || itensPedido.length > 50) {
      return res.status(400).json({ erro: "Carrinho vazio ou inválido." });
    }

    // Agrupa por tipo e confere tudo no servidor.
    const porTipo = {};
    for (const item of itensPedido) {
      const tipo = item && item.tipo;
      const qtd = Number(item && item.quantidade);
      if (!PRECOS[tipo] || !Number.isInteger(qtd) || qtd <= 0 || qtd > 200) {
        return res.status(400).json({ erro: "Item inválido no carrinho." });
      }
      // Nome da arte/peça só para aparecer no comprovante (texto livre, limitado).
      const nome = String(item.nome || PRECOS[tipo].titulo).slice(0, 100);
      if (!porTipo[tipo]) porTipo[tipo] = { quantidade: 0, nomes: [] };
      porTipo[tipo].quantidade += qtd;
      porTipo[tipo].nomes.push(nome);
    }

    const itensMP = [];
    let valorProdutos = 0;
    const itensFrete = [];
    for (const tipo of Object.keys(porTipo)) {
      const { quantidade, nomes } = porTipo[tipo];
      const precoUnitario = quantidade >= QTD_MINIMA_ATACADO
        ? PRECOS[tipo].atacado
        : PRECOS[tipo].normal;
      valorProdutos += precoUnitario * quantidade;
      itensFrete.push({ tipo, quantidade });
      itensMP.push({
        id: tipo,
        title: nomes[0] + (quantidade >= QTD_MINIMA_ATACADO ? " (atacado)" : ""),
        quantity: quantidade,
        unit_price: precoUnitario,
        currency_id: "BRL",
      });
    }

    // Frete calculado AQUI também (não confia no valor da tela).
    // 1) Se o cliente escolheu uma opção do Melhor Envio,
    //    RECALCULA a cotação no servidor e usa o preço atual
    //    daquela opção. 2) Se o Melhor Envio falhar (ou a opção
    //    não existir mais), cai na tabela estimada como reserva.
    // A fonte usada vai no retorno (fonteFrete) para conferência.
    let frete = null;
    let fonteFrete = "tabela-estimada";
    if (freteServicoId != null && freteServicoId !== "") {
      const cotacao = await cotarMelhorEnvio({ itens: itensFrete, cepDestino });
      if (cotacao.ok) {
        const escolhida = cotacao.opcoes.find(
          (o) => String(o.id) === String(freteServicoId)
        );
        if (escolhida) {
          const prazo = escolhida.prazoMin != null && escolhida.prazoMax != null
            ? `${escolhida.prazoMin} a ${escolhida.prazoMax}`
            : (escolhida.prazoDias != null ? String(escolhida.prazoDias) : "");
          frete = {
            ok: true,
            valor: escolhida.preco,
            prazoDiasUteis: prazo,
            regiao: `${escolhida.transportadora} — ${escolhida.servico}`,
          };
          fonteFrete = "melhor-envio";
        }
      }
    }
    if (!frete) {
      frete = calcularFrete({ cepDestino, itens: itensFrete, valorProdutos });
      fonteFrete = "tabela-estimada";
    }
    if (!frete.ok) {
      return res.status(400).json({ erro: frete.erro, fonteFrete });
    }
    if (frete.valor > 0) {
      itensMP.push({
        id: "frete",
        title: fonteFrete === "melhor-envio"
          ? `Frete ${frete.regiao} (prazo estimado: ${frete.prazoDiasUteis} dias úteis após a produção)`
          : `Frete para ${frete.regiao} (prazo estimado: ${frete.prazoDiasUteis} dias úteis após a produção)`,
        quantity: 1,
        unit_price: frete.valor,
        currency_id: "BRL",
      });
    }

    const preferencia = {
      items: itensMP,
      payer: nomeCliente ? { name: nomeCliente } : undefined,
      back_urls: {
        success: `${SITE}/?pagamento=aprovado`,
        failure: `${SITE}/?pagamento=recusado`,
        pending: `${SITE}/?pagamento=pendente`,
      },
      auto_return: "approved",
      statement_descriptor: "BELLA DESTAK",
      // external_reference ajuda a identificar o pedido depois.
      external_reference: `BD-${Date.now()}`,
    };

    const resposta = await fetch("https://api.mercadopago.com/checkout/preferences", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify(preferencia),
    });

    const dados = await resposta.json().catch(() => ({}));
    if (!resposta.ok || !dados.init_point) {
      return res.status(502).json({ erro: "Não foi possível abrir o pagamento agora. Tente de novo ou chame no WhatsApp." });
    }

    return res.status(200).json({
      linkPagamento: dados.init_point, // tela segura do Mercado Pago
      valorProdutos: Math.round(valorProdutos * 100) / 100,
      frete: frete.valor,
      prazoFreteDiasUteis: frete.prazoDiasUteis,
      regiaoFrete: frete.regiao,
      fonteFrete,
    });
  } catch (e) {
    return res.status(500).json({ erro: "Erro ao criar o pagamento. Tente de novo ou chame no WhatsApp." });
  }
};
