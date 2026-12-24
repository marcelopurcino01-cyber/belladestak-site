// ============================================================
// Bella Destak — Cotação de frete no Melhor Envio
// Função serverless da Vercel: fica na pasta "api" do projeto.
// A loja chama POST /api/calcular-frete com { itens, cepDestino }
// e recebe as opções reais (transportadora, serviço, preço e
// prazo) ordenadas da mais barata para a mais cara.
//
// SEGURANÇA:
// - O token pessoal do Melhor Envio NÃO fica neste arquivo.
//   Ele entra só nas configurações da Vercel, em
//   Environment Variables (Variáveis de Ambiente), com o nome
//   ME_TOKEN. Nunca colar o token no GitHub nem no chat.
// - O token precisa da permissão "shipping-calculate".
//
// Documentação oficial conferida em 24/12/2026:
// https://docs.melhorenvio.com.br/reference/calculo-de-fretes-por-produtos
// - POST /api/v2/me/shipment/calculate
// - dimensões em cm, peso em kg, insurance_value em R$
// - usar custom_price e custom_delivery_time do retorno
//   (refletem taxas/descontos da conta), com price e
//   delivery_time como reserva
// - cabeçalho User-Agent obrigatório, com nome da aplicação
//   e e-mail de contato
// ============================================================

const CEP_ORIGEM = "09850020"; // CEP de postagem (09850-020), informado por Marcelo

// ------------------------------------------------------------
// PACOTE POR TIPO DE PRODUTO — dimensões em cm, peso em kg.
// Pesos: camiseta e caneca informados por Marcelo em
// 23/12/2026; toalha é ESTIMATIVA.
// DIMENSÕES SÃO ESTIMADAS — MARCELO, CONFIRMAR medindo a
// embalagem real de cada produto antes de divulgar:
//   camiseta dobrada em pacote: 30 x 25 x 5 cm
//   caneca na caixinha:         12 x 12 x 12 cm
//   toalha de lavabo dobrada:   20 x 15 x 3 cm
// Se a embalagem real for maior, a cotação pode sair mais
// barata que o frete cobrado na etiqueta (prejuízo da loja).
// ------------------------------------------------------------
const PACOTES = {
  camiseta: { width: 25, height: 5,  length: 30, weight: 0.4 },  // 400 g confirmado; dimensões ESTIMADAS
  caneca:   { width: 12, height: 12, length: 12, weight: 0.5 },  // 500 g com embalagem confirmado; dimensões ESTIMADAS
  toalha:   { width: 20, height: 3,  length: 15, weight: 0.15 }, // peso e dimensões ESTIMADOS — confirmar
};

// Preços para o valor segurado (insurance_value), os mesmos do
// servidor de pagamento. Se algum preço mudar, mudar aqui também.
const PRECOS = {
  camiseta: { normal: 44.90, atacado: 35.90 },
  caneca:   { normal: 40.00, atacado: 19.90 },
  toalha:   { normal: 14.90, atacado: 10.90 },
};
const QTD_MINIMA_ATACADO = 5;

// User-Agent exigido pela API: nome da aplicação + e-mail de contato.
const USER_AGENT = "Bella Destak (atendimento@belladestak.com.br)";

const URL_CALCULO = "https://www.melhorenvio.com.br/api/v2/me/shipment/calculate";

function somenteDigitos(cep) {
  return String(cep || "").replace(/\D/g, "");
}

// Agrupa os itens por tipo e valida. Retorna null se inválido.
function agruparItens(itens) {
  if (!Array.isArray(itens) || itens.length === 0 || itens.length > 50) return null;
  const porTipo = {};
  for (const item of itens) {
    const tipo = item && item.tipo;
    const qtd = Number(item && item.quantidade);
    if (!PACOTES[tipo] || !Number.isInteger(qtd) || qtd <= 0 || qtd > 200) return null;
    porTipo[tipo] = (porTipo[tipo] || 0) + qtd;
  }
  return porTipo;
}

function montarProdutos(porTipo) {
  return Object.keys(porTipo).map((tipo) => {
    const quantidade = porTipo[tipo];
    const pacote = PACOTES[tipo];
    const precoUnitario = quantidade >= QTD_MINIMA_ATACADO
      ? PRECOS[tipo].atacado
      : PRECOS[tipo].normal;
    return {
      id: tipo,
      width: pacote.width,
      height: pacote.height,
      length: pacote.length,
      weight: pacote.weight,
      insurance_value: precoUnitario,
      quantity: quantidade,
    };
  });
}

function numeroOuNull(valor) {
  const n = Number(valor);
  return Number.isFinite(n) ? n : null;
}

// Transforma a resposta bruta da API em opções limpas,
// descartando serviços com erro ou sem preço.
function normalizarOpcoes(dados) {
  if (!Array.isArray(dados)) return [];
  const opcoes = [];
  for (const servico of dados) {
    if (!servico || servico.error) continue;
    // custom_price/custom_delivery_time têm prioridade (docs oficiais).
    const preco = numeroOuNull(
      servico.custom_price != null ? servico.custom_price : servico.price
    );
    if (preco == null || preco < 0) continue;
    const prazo = numeroOuNull(
      servico.custom_delivery_time != null
        ? servico.custom_delivery_time
        : servico.delivery_time
    );
    const faixa = servico.custom_delivery_range || servico.delivery_range || {};
    opcoes.push({
      id: servico.id,
      transportadora: (servico.company && servico.company.name) || "Transportadora",
      servico: servico.name || "Entrega",
      preco: Math.round(preco * 100) / 100,
      prazoDias: prazo,
      prazoMin: numeroOuNull(faixa.min),
      prazoMax: numeroOuNull(faixa.max),
    });
  }
  opcoes.sort((a, b) => a.preco - b.preco);
  return opcoes;
}

// Cota no Melhor Envio. Retorna { ok:true, opcoes } ou
// { ok:false, motivo } sem vazar detalhe interno.
// fetchImpl é injetável para teste local com resposta simulada.
async function cotarMelhorEnvio({ itens, cepDestino }, fetchImpl) {
  const token = process.env.ME_TOKEN;
  if (!token) return { ok: false, motivo: "nao_configurado" };

  const cep = somenteDigitos(cepDestino);
  if (cep.length !== 8) return { ok: false, motivo: "cep_invalido" };

  const porTipo = agruparItens(itens);
  if (!porTipo) return { ok: false, motivo: "itens_invalidos" };

  const corpo = {
    from: { postal_code: CEP_ORIGEM },
    to: { postal_code: cep },
    products: montarProdutos(porTipo),
    options: { receipt: false, own_hand: false },
  };

  const fazerFetch = fetchImpl || fetch;
  let resposta;
  try {
    const controle = new AbortController();
    const relogio = setTimeout(() => controle.abort(), 8000);
    try {
      resposta = await fazerFetch(URL_CALCULO, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
          Authorization: `Bearer ${token}`,
          "User-Agent": USER_AGENT,
        },
        body: JSON.stringify(corpo),
        signal: controle.signal,
      });
    } finally {
      clearTimeout(relogio);
    }
  } catch (e) {
    return { ok: false, motivo: "falha_rede" };
  }

  if (!resposta.ok) {
    return { ok: false, motivo: "api_erro_" + resposta.status };
  }

  const dados = await resposta.json().catch(() => null);
  const opcoes = normalizarOpcoes(dados);
  if (opcoes.length === 0) return { ok: false, motivo: "sem_opcoes" };

  return { ok: true, fonte: "melhor-envio", opcoes };
}

// ------------------------------------------------------------
// Endpoint POST /api/calcular-frete
// Corpo: { itens: [{tipo, quantidade}], cepDestino: "00000-000" }
// Resposta ok:   { ok:true, fonte:"melhor-envio", opcoes:[...] }
// Resposta erro: { ok:false, erro:"..." } — a loja então usa a
// tabela estimada como reserva, sem travar a compra.
// ------------------------------------------------------------
async function handler(req, res) {
  if (req.method !== "POST") {
    return res.status(405).json({ ok: false, erro: "Método não permitido." });
  }
  try {
    const corpo = typeof req.body === "string" ? JSON.parse(req.body) : (req.body || {});
    const cep = somenteDigitos(corpo.cepDestino);
    if (cep.length !== 8) {
      return res.status(400).json({ ok: false, erro: "CEP de destino inválido. Confira e tente de novo." });
    }
    if (!agruparItens(corpo.itens)) {
      return res.status(400).json({ ok: false, erro: "Carrinho vazio ou inválido." });
    }

    const cotacao = await cotarMelhorEnvio({
      itens: corpo.itens,
      cepDestino: cep,
    });

    if (!cotacao.ok) {
      // 200 de propósito: não é erro do cliente; a loja cai na
      // tabela estimada. O motivo fica só para diagnóstico.
      return res.status(200).json({
        ok: false,
        erro: "Não foi possível cotar o frete agora.",
        motivo: cotacao.motivo,
      });
    }

    return res.status(200).json({
      ok: true,
      fonte: cotacao.fonte,
      opcoes: cotacao.opcoes,
    });
  } catch (e) {
    return res.status(200).json({
      ok: false,
      erro: "Não foi possível cotar o frete agora.",
      motivo: "erro_interno",
    });
  }
}

module.exports = handler;
// Exportado para o criar-pagamento recalcular no servidor e
// para os testes locais. Não muda o comportamento do endpoint.
module.exports.cotarMelhorEnvio = cotarMelhorEnvio;
module.exports.normalizarOpcoes = normalizarOpcoes;
module.exports.montarProdutos = montarProdutos;
module.exports.PACOTES = PACOTES;
