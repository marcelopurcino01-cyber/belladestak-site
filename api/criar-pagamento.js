// ============================================================
// Bella Destak — Criar pagamento no Mercado Pago (Checkout Pro)
// Função serverless da Vercel: fica na pasta "api" do projeto.
//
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
