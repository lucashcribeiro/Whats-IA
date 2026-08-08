import { agentUsage, listAgents } from "@zelo/core/agents";
import { listCategories } from "@zelo/core/categories";
import { MODELS, modelAvailable } from "@zelo/core/providers";
import { config } from "@zelo/core/config";
import { getSetting, getStyleProfile } from "@zelo/core/store";
import { buildClassifierSystem } from "@zelo/daemon/prompts";
import { zelo } from "@/lib/db";
import { AgentEditor } from "./agent-editor";
import { NewAgent } from "./new-agent";
import { StyleMode } from "./style-mode";

export const dynamic = "force-dynamic";

export default function Agentes() {
  const db = zelo();
  const agents = listAgents(db);
  const usage = agentUsage(db);
  const style = getStyleProfile(db);
  const styleMode = getSetting(db, "style_mode") ?? "rapido";
  const categories = listCategories(db);
  // Modelo do Gemini sem chave configurada não entra na lista: escolher e só
  // descobrir na hora em que a resposta não sai é pior do que não poder.
  const modelos = MODELS.filter((m) => modelAvailable(db, m.id)).map((m) => ({
    id: m.id,
    label: m.label,
    hint: m.hint,
  }));

  return (
    <>
      <h1 style={{ marginBottom: 3 }}>Agentes</h1>
      <p className="subtitle">
        Perfis de resposta. Cada conversa pode usar um; quem não escolhe usa o
        padrão. As instruções se somam ao núcleo do prompt — anonimato,
        isolamento entre conversas e não inventar fatos continuam valendo em
        todos. Só a identidade troca o núcleo, e só onde você pedir.
      </p>

      <StyleMode
        modo={styleMode}
        tamanhoCompleto={style?.card.length ?? 0}
        tamanhoCondensado={style?.cardShort.length ?? 0}
        geradoEm={style?.generatedAt ?? null}
      />

      <NewAgent />

      {agents.map((agent) => (
        <AgentEditor
          key={agent.id}
          id={agent.id}
          name={agent.name}
          description={agent.description ?? ""}
          instructions={agent.instructions}
          model={agent.model}
          speaksAs={agent.speaksAs}
          personaName={agent.personaName}
          personaBrief={agent.personaBrief}
          usesStyleCard={agent.usesStyleCard}
          replyPolicy={agent.replyPolicy}
          minConfidence={agent.minConfidence}
          isDefault={agent.isDefault}
          usedBy={usage.get(agent.id) ?? 0}
          globalModel={config.model}
          modelos={modelos}
          // Montado no servidor com a mesma função que o daemon usa. Se as duas
          // divergirem, a tela deixa de valer como fonte de verdade — que é o
          // único motivo de ela existir.
          promptMontado={buildClassifierSystem({
            identity: {
              speaksAs: agent.speaksAs,
              personaName: agent.personaName,
              personaBrief: agent.personaBrief,
            },
            categories,
            replyPolicy: agent.replyPolicy,
          })}
        />
      ))}
    </>
  );
}
