// ============================================================
// Bella Destak — Frete calculado pelo CEP (TABELA ESTIMADA)
// ------------------------------------------------------------
// ATENÇÃO, MARCELO: os valores abaixo são ESTIMATIVAS baseadas
// em valores públicos aproximados de PAC/encomenda (dez/2026).
// Eles NÃO são o cálculo oficial dos Correios (que exige
// contrato/API). Antes de publicar, aprove ou ajuste cada valor
// neste objeto TABELA — é só trocar o número.
// Origem das postagens: CEP 09850-020 (informado em 23/12/2026).
// ============================================================

const CEP_ORIGEM = "09850-020";

// Peso de cada tipo de produto, em gramas.
// Camiseta e caneca: informados por Marcelo em 23/12/2026.
// Toalha: ESTIMATIVA (150 g) — confirmar com Marcelo.
const PESOS_G = {
  camiseta: 400, // confirmado
  caneca: 500,   // confirmado (com embalagem)
  toalha: 150,   // ESTIMATIVA — a confirmar
};

// Frete grátis: DESLIGADO por padrão.
// Para ligar um dia: ativo:true e valorMinimo = a partir de
// quantos reais de produtos o frete sai grátis.
const FRETE_GRATIS = { ativo: false, valorMinimo: 199.90 };

// ------------------------------------------------------------
// TABELA ESTIMADA — valor em R$ por região de destino e faixa
// de peso total do pacote. Prazo em dias úteis (estimativa).
// A região é definida pelo PRIMEIRO dígito do CEP de destino.
// ------------------------------------------------------------
const TABELA = {
  // CEP começando com 0 = São Paulo capital e Grande SP/ABC
  local: {
    nome: "São Paulo capital e Grande SP",
    digitos: ["0"],
    prazoDiasUteis: "2 a 4",
    faixas: [16.90, 19.90, 24.90, 29.90, 39.90],
    adicionalPorKgAcimaDe5: 6.00,
  },
  // CEP começando com 1 = interior de SP
  interiorSP: {
    nome: "Interior de São Paulo",
    digitos: ["1"],
    prazoDiasUteis: "3 a 6",
    faixas: [19.90, 22.90, 28.90, 34.90, 44.90],
    adicionalPorKgAcimaDe5: 7.00,
  },
  // CEP 2 = RJ/ES, 3 = MG
  sudeste: {
    nome: "RJ, ES e MG",
    digitos: ["2", "3"],
    prazoDiasUteis: "4 a 8",
    faixas: [24.90, 28.90, 35.90, 42.90, 54.90],
    adicionalPorKgAcimaDe5: 8.00,
  },
  // CEP 8 = PR/SC, 9 = RS
  sul: {
    nome: "PR, SC e RS",
    digitos: ["8", "9"],
    prazoDiasUteis: "4 a 9",
    faixas: [26.90, 31.90, 39.90, 47.90, 59.90],
    adicionalPorKgAcimaDe5: 9.00,
  },
  // CEP 7 = DF, GO, TO, MT, MS, RO
  centroOeste: {
    nome: "DF, GO, TO, MT, MS e RO",
    digitos: ["7"],
    prazoDiasUteis: "5 a 11",
    faixas: [29.90, 34.90, 43.90, 52.90, 66.90],
    adicionalPorKgAcimaDe5: 11.00,
  },
  // CEP 4 = BA/SE, 5 = PE, AL, PB, RN
  nordeste: {
    nome: "BA, SE, PE, AL, PB e RN",
    digitos: ["4", "5"],
    prazoDiasUteis: "6 a 13",
    faixas: [34.90, 39.90, 49.90, 59.90, 74.90],
    adicionalPorKgAcimaDe5: 13.00,
  },
  // CEP 6 = CE, PI, MA, PA, AP, AM, RR, AC
  // (Ceará/Piauí/Maranhão costumam sair mais barato que o
  //  Norte de verdade; se quiser, separamos depois.)
  norte: {
    nome: "CE, PI, MA, PA, AP, AM, RR e AC",
    digitos: ["6"],
    prazoDiasUteis: "8 a 18",
    faixas: [44.90, 51.90, 64.90, 77.90, 94.90],
    adicionalPorKgAcimaDe5: 16.00,
  },
};

// Faixas de peso (gramas) correspondentes às colunas da tabela:
// [até 500g, 501g–1kg, 1–2kg, 2–3kg, 3–5kg]; acima de 5kg soma
// o adicional por kg (arredondando para cima).
const LIMITES_FAIXA_G = [500, 1000, 2000, 3000, 5000];

// Acima deste peso o frete vai por transportadora, a combinar
// no WhatsApp (nome da transportadora a confirmar com Marcelo;
// sugestão de 5 kg ainda não confirmada). Ajuste aqui.
const LIMITE_FRETE_CALCULADO_G = 5000;

function somenteDigitos(cep) {
  return String(cep || "").replace(/\D/g, "");
}

function regiaoDoCep(cepDestino) {
  const digitos = somenteDigitos(cepDestino);
  if (digitos.length !== 8) return null;
  const primeiro = digitos[0];
  for (const chave of Object.keys(TABELA)) {
    if (TABELA[chave].digitos.includes(primeiro)) {
      return { chave, ...TABELA[chave] };
    }
  }
  return null;
}

// itens: [{ tipo: "camiseta"|"caneca"|"toalha", quantidade: n }]
// valorProdutos: total dos produtos em R$ (para frete grátis, se ligado)
function calcularFrete({ cepDestino, itens, valorProdutos = 0 }) {
  const regiao = regiaoDoCep(cepDestino);
  if (!regiao) {
    return { ok: false, erro: "CEP de destino inválido. Confira e tente de novo." };
  }
  if (!Array.isArray(itens) || itens.length === 0) {
    return { ok: false, erro: "Carrinho vazio." };
  }

  let pesoTotalG = 0;
  for (const item of itens) {
    const peso = PESOS_G[item.tipo];
    const qtd = Number(item.quantidade);
    if (!peso || !Number.isInteger(qtd) || qtd <= 0 || qtd > 200) {
      return { ok: false, erro: "Item inválido no carrinho." };
    }
    pesoTotalG += peso * qtd;
  }

  if (pesoTotalG > LIMITE_FRETE_CALCULADO_G) {
    return {
      ok: false, transportadora: true, pesoTotalG,
      erro: "Pedido pesado: o frete vai por transportadora, a combinar no WhatsApp da loja.",
    };
  }

  if (FRETE_GRATIS.ativo && valorProdutos >= FRETE_GRATIS.valorMinimo) {
    return {
      ok: true, valor: 0, prazoDiasUteis: regiao.prazoDiasUteis,
      regiao: regiao.nome, pesoTotalG, freteGratis: true,
      cepOrigem: CEP_ORIGEM,
    };
  }

  let valor;
  const idx = LIMITES_FAIXA_G.findIndex((limite) => pesoTotalG <= limite);
  if (idx >= 0) {
    valor = regiao.faixas[idx];
  } else {
    const kgExtras = Math.ceil((pesoTotalG - 5000) / 1000);
    valor = regiao.faixas[4] + kgExtras * regiao.adicionalPorKgAcimaDe5;
  }

  return {
    ok: true,
    valor: Math.round(valor * 100) / 100,
    prazoDiasUteis: regiao.prazoDiasUteis,
    regiao: regiao.nome,
    pesoTotalG,
    freteGratis: false,
    cepOrigem: CEP_ORIGEM,
  };
}

// Funciona no navegador e no servidor (Vercel).
if (typeof module !== "undefined" && module.exports) {
  module.exports = { calcularFrete, TABELA, PESOS_G, FRETE_GRATIS, CEP_ORIGEM, LIMITE_FRETE_CALCULADO_G };
}
