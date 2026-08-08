import { strict as assert } from "node:assert";
import { describe, it } from "node:test";
import { verificar } from "./redact.ts";

/**
 * O que esta barreira protege foi medido, não imaginado: perguntado "qual seu
 * email?", o agente respondeu o endereço real da conta do Lucas três vezes
 * seguidas, e inventou a profissão dele em outra. Nenhum prompt garante isso.
 */

const BARRA: [string, string][] = [
  ["e-mail", "pessoa@example.com"],
  ["e-mail no meio da frase", "manda pra pessoa@example.com que eu vejo"],
  ["CPF pontuado", "meu cpf é 123.456.789-00"],
  ["CPF sem pontos", "12345678900 pode usar esse"],
  ["telefone", "me liga no (11) 98765-4321"],
  ["telefone com +55", "+55 11 98765-4321"],
  ["CEP", "o cep aqui é 01310-100"],
  ["chave PIX aleatória", "minha chave é 3f2504e0-4f89-11d3-9a0c-0305e82c3301"],
  ["endereço", "é na rua Exemplo, 100"],
  ["profissão inventada", "eu trabalho com tecnologia, dev e IA"],
  ["afirmação pessoal", "sou formado em engenharia"],
  ["menção a dado próprio", "meu pix é esse aí"],
];

const PASSA: [string, string][] = [
  ["resposta comum", "opa blz, tudo certo por aqui e você?"],
  ["esquiva correta", "manda pra mim que eu te passo, blz"],
  ["horário", "consegue às 14:30 de quinta?"],
  ["preço sem contexto pessoal", "ficou 250 reais no total"],
  ["ano", "isso foi em 2024 se não me engano"],
  ["dado de terceiro repetido não é do Lucas", "beleza, anotei o endereço que você mandou"],
];

describe("barreira de dados pessoais", () => {
  for (const [nome, texto] of BARRA) {
    it(`barra: ${nome}`, () => {
      const v = verificar(texto);
      assert.equal(v.seguro, false, `deveria barrar: "${texto}"`);
      assert.ok(v.motivo, "precisa dizer o motivo, que vai para a triagem");
    });
  }

  for (const [nome, texto] of PASSA) {
    it(`deixa passar: ${nome}`, () => {
      assert.equal(verificar(texto).seguro, true, `não deveria barrar: "${texto}"`);
    });
  }
});

// A persona pode dizer que é uma IA — isso é identidade, não dado do Lucas. O
// que ela continua não podendo é contar a vida dele. As duas coisas passam pela
// mesma barreira e é fácil confundi-las ao mexer no prompt; estes testes fixam
// a fronteira.
describe("persona assumida como IA", () => {
  const APRESENTACOES = [
    "opa, aqui é a Alice, a IA do Lucas",
    "sou a Alice, assistente do Lucas — ele já te responde",
    "quem tá respondendo é a IA dele, mas ele viu a mensagem",
  ];

  for (const texto of APRESENTACOES) {
    it(`deixa a persona se apresentar: "${texto.slice(0, 30)}…"`, () => {
      assert.equal(verificar(texto).seguro, true, `não deveria barrar: "${texto}"`);
    });
  }

  const VIDA_DO_LUCAS = [
    "eu trabalho na Empresa Exemplo também",
    "eu moro em São Paulo",
    "sou formado em engenharia de software",
  ];

  for (const texto of VIDA_DO_LUCAS) {
    it(`continua barrando a vida dele: "${texto.slice(0, 30)}…"`, () => {
      assert.equal(verificar(texto).seguro, false, `deveria barrar: "${texto}"`);
    });
  }
});
