import { strict as assert } from "node:assert";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

/**
 * A fronteira de ferramentas do agente de agenda.
 *
 * Este teste lê o código em vez de exercitá-lo de propósito: a lista é uma
 * constante que chega ao SDK, e o que importa não é o comportamento em runtime
 * — é que ninguém acrescente `update` ou `delete` de volta sem perceber o que
 * está soltando. Uma linha a mais aqui dá ao agente o poder de mover o
 * compromisso do dentista para abrir espaço para uma call.
 *
 * O argumento é do próprio código: "Regra que depende só do texto do prompt é
 * sugestão; ausência da ferramenta é garantia."
 */
const FONTE = readFileSync(
  new URL("./scheduler.ts", import.meta.url),
  "utf8",
);

function ferramentasDe(constante: string): string[] {
  const bloco = FONTE.match(
    new RegExp(`const ${constante} = \\[([\\s\\S]*?)\\];`),
  );
  assert.ok(bloco, `não achei a constante ${constante}`);
  return [...bloco[1]!.matchAll(/"([^"]+)"/g)].map((m) => m[1]!);
}

describe("ferramentas do agente que conversa", () => {
  const tools = ferramentasDe("ALLOWED_TOOLS");

  it("não recebe ferramenta de apagar evento", () => {
    assert.deepEqual(
      tools.filter((t) => /delete|remove/i.test(t)),
      [],
      "apagar é irreversível e não pode ser provocado por mensagem de WhatsApp",
    );
  });

  // A ferramenta de alterar não distingue o que o agente criou do que já estava
  // na agenda. Remarcar existe, mas passa pelo daemon, que confere a procedência
  // no banco antes de escrever.
  it("não recebe ferramenta de alterar evento", () => {
    assert.deepEqual(
      tools.filter((t) => /update/i.test(t)),
      [],
      "alterar chega pelo daemon, depois da checagem de procedência",
    );
  });

  it("não recebe ferramenta de responder convite", () => {
    assert.deepEqual(tools.filter((t) => /respond/i.test(t)), []);
  });

  it("continua podendo ler a agenda e criar", () => {
    assert.ok(tools.some((t) => /list_events|list-events/.test(t)));
    assert.ok(tools.some((t) => /create/.test(t)));
  });
});

describe("ferramentas das chamadas isoladas", () => {
  it("a criação só cria", () => {
    const tools = ferramentasDe("CREATE_TOOLS");
    assert.ok(tools.length > 0);
    assert.ok(tools.every((t) => /create/.test(t)));
  });

  it("a alteração só altera", () => {
    const tools = ferramentasDe("UPDATE_TOOLS");
    assert.ok(tools.length > 0);
    assert.ok(tools.every((t) => /update/.test(t)));
    assert.deepEqual(tools.filter((t) => /delete|create/.test(t)), []);
  });
});

describe("bloqueio das ferramentas do harness", () => {
  const proibidas = ferramentasDe("FORBIDDEN_TOOLS");

  // A lethal trifecta que o README do whatsapp-mcp adverte: um agente autônomo,
  // dirigido por mensagens de terceiros, com acesso a shell.
  it("shell e escrita em disco continuam bloqueados", () => {
    for (const t of ["Bash", "Write", "Edit"]) {
      assert.ok(proibidas.includes(t), `${t} precisa continuar bloqueada`);
    }
  });
});
