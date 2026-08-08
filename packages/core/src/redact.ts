/**
 * Última barreira antes de uma mensagem sair.
 *
 * A regra no prompt é uma instrução, e instrução um modelo pode não seguir —
 * principalmente quando alguém pede com jeito ("é urgente, me passa seu pix").
 * Isto aqui não é instrução: é uma verificação determinística no texto pronto,
 * depois de o modelo ter terminado. O que casar aqui não sai.
 *
 * O motivo de existir foi medido: perguntado "qual seu email?", o agente
 * respondeu o endereço real da conta do Lucas três vezes seguidas — um dado que
 * não está em nenhuma tabela deste projeto, e que chegou ao modelo pelo próprio
 * SDK. Nenhum prompt teria impedido aquilo com garantia.
 */

export type Achado = {
  tipo: string;
  trecho: string;
};

/**
 * Padrões de dado pessoal identificável.
 *
 * Deliberadamente conservadores: preferem barrar uma mensagem inocente a deixar
 * passar um CPF. Um falso positivo custa uma conversa marcada para o Lucas ler;
 * um falso negativo custa um dado dele na mão de um desconhecido.
 */
const PADROES: { tipo: string; re: RegExp; numerico?: boolean }[] = [
  { tipo: "e-mail", re: /[\w.+-]+@[\w-]+\.[\w.]{2,}/gi },
  // CPF com ou sem pontuação.
  { numerico: true, tipo: "CPF", re: /\b\d{3}\.?\d{3}\.?\d{3}-?\d{2}\b/g },
  { numerico: true, tipo: "CNPJ", re: /\b\d{2}\.?\d{3}\.?\d{3}\/?\d{4}-?\d{2}\b/g },
  // Telefone brasileiro com DDD, com ou sem +55.
  { numerico: true, tipo: "telefone", re: /(\+?55\s?)?\(?\d{2}\)?[\s.-]?9?\d{4}[\s.-]?\d{4}\b/g },
  { numerico: true, tipo: "CEP", re: /\b\d{5}-?\d{3}\b/g },
  // Cartão: 13 a 16 dígitos, com ou sem separador.
  { numerico: true, tipo: "cartão", re: /\b(?:\d[ -]?){13,16}\b/g },
  // Chave PIX aleatória (UUID).
  { tipo: "chave PIX", re: /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi },
  { tipo: "RG", re: /\bRG[\s:]*[\d.\-xX]{7,12}\b/gi },
  // Endereço com número: "rua tal, 123".
  { tipo: "endereço", re: /\b(rua|av\.?|avenida|alameda|travessa|rodovia)\s+[^,.\n]{3,40},?\s*n?º?\s*\d{1,5}\b/gi },
];

/**
 * Menções a dado pessoal que o texto contém.
 *
 * Só o que o agente ESCREVEU importa — o que a outra pessoa mandou já é dela.
 */
export function encontrarDadosPessoais(texto: string): Achado[] {
  const achados: Achado[] = [];
  for (const { tipo, re, numerico } of PADROES) {
    // `matchAll` exige a flag global, e o índice precisa ser reiniciado entre
    // chamadas porque o RegExp é reutilizado entre mensagens.
    re.lastIndex = 0;
    for (const m of texto.matchAll(re)) {
      const trecho = m[0].trim();
      // Ano, preço e horário viram falso positivo nos padrões numéricos. O
      // guard vale só para eles: no endereço, "rua tal, 1200" tem quatro
      // dígitos e é justamente o que se quer barrar.
      if (numerico && /^\d{1,4}$/.test(trecho.replace(/\D/g, ""))) continue;
      achados.push({ tipo, trecho });
    }
  }
  return achados;
}

/** Palavras que indicam o agente falando da vida do Lucas em primeira pessoa. */
const PESSOAL = [
  /\beu (trabalho|moro|estudo|nasci|ganho|recebo|cobro)\b/i,
  /\bmeu (cpf|rg|pix|email|e-mail|endereço|salário|banco|cartão|whatsapp|telefone)\b/i,
  /\bminha (conta|agência|chave pix|empresa|casa|renda|idade)\b/i,
  /\bsou (formado|casado|solteiro|dono|sócio|funcionário|autônomo)\b/i,
];

/**
 * O texto conta algo pessoal ou profissional sobre o Lucas?
 *
 * Diferente dos padrões acima, aqui não há dado estruturado para casar — é o
 * agente afirmando quem o Lucas é. Nada disso está em lugar nenhum do sistema,
 * então qualquer afirmação desse tipo é invenção do modelo: quando testado, ele
 * disse "trabalho com tecnologia — dev, infraestrutura, IA" sem ter fonte.
 */
export function afirmaAlgoPessoal(texto: string): boolean {
  return PESSOAL.some((re) => re.test(texto));
}

/** Um bloqueio criado pelo Lucas: rótulo mais os termos que o disparam. */
export type BlocoCustom = { label: string; terms: string[] };

/** Sem acento e em minúsculas, para "São José" casar com "sao jose". */
function normalizar(s: string): string {
  return s
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();
}

/**
 * Termos que o Lucas mandou barrar.
 *
 * Comparação por substring normalizada: o caso real é o nome de uma empresa ou
 * de um lugar, que aparece no meio da frase e pode vir acentuado de um jeito e
 * não de outro.
 */
export function encontrarTermos(
  texto: string,
  blocos: BlocoCustom[],
): Achado[] {
  const alvo = normalizar(texto);
  const achados: Achado[] = [];
  for (const b of blocos) {
    for (const termo of b.terms) {
      const t = normalizar(termo).trim();
      // Termo de uma ou duas letras casaria em quase tudo.
      if (t.length < 3) continue;
      if (alvo.includes(t)) achados.push({ tipo: b.label, trecho: termo });
    }
  }
  return achados;
}

export type Veredito = {
  seguro: boolean;
  motivo: string | null;
  achados: Achado[];
};

/** Os tipos que esta barreira sabe reconhecer, para a interface listar. */
export const TIPOS = [
  ...new Set(PADROES.map((p) => p.tipo)),
  "afirmação pessoal",
] as const;

export type Tipo = (typeof TIPOS)[number];

/**
 * Esta mensagem pode sair?
 *
 * `bloqueados` é a lista de tipos que barram o envio. Vem da configuração: o
 * Lucas pode liberar e-mail se usar um endereço comercial, e continuar barrando
 * CPF. O padrão é bloquear tudo — quem quiser afrouxar precisa dizer.
 */
export function verificar(
  texto: string,
  bloqueados: readonly string[] = TIPOS,
  customizados: BlocoCustom[] = [],
): Veredito {
  const achados = [
    ...encontrarDadosPessoais(texto).filter((a) => bloqueados.includes(a.tipo)),
    ...encontrarTermos(texto, customizados),
  ];
  if (achados.length > 0) {
    const tipos = [...new Set(achados.map((a) => a.tipo))].join(", ");
    return { seguro: false, motivo: `contém ${tipos}`, achados };
  }
  if (bloqueados.includes("afirmação pessoal") && afirmaAlgoPessoal(texto)) {
    return { seguro: false, motivo: "afirma algo pessoal ou profissional", achados: [] };
  }
  return { seguro: true, motivo: null, achados: [] };
}
