import Link from "next/link";
import {
  getSchedulingRules,
  lastSync,
  listEventsBetween,
} from "@zelo/core/calendar";
import { zelo } from "@/lib/db";
import { timeAgo } from "@/lib/format";
import { SchedulingControls } from "./scheduling-controls";
import { SyncButton } from "./sync-button";
import { WeekGrid, inicioDaSemana } from "./week-grid";

export const dynamic = "force-dynamic";

const MESES = [
  "janeiro", "fevereiro", "março", "abril", "maio", "junho",
  "julho", "agosto", "setembro", "outubro", "novembro", "dezembro",
];

/**
 * Rótulo da semana, sem repetir o que os dois extremos têm em comum.
 * "4–10 de agosto" em vez de "4 de agosto – 10 de agosto".
 */
function rotuloSemana(inicio: Date, fim: Date): string {
  const mesmoMes = inicio.getMonth() === fim.getMonth();
  return mesmoMes
    ? `${inicio.getDate()}–${fim.getDate()} de ${MESES[inicio.getMonth()]}`
    : `${inicio.getDate()} de ${MESES[inicio.getMonth()]} – ${fim.getDate()} de ${MESES[fim.getMonth()]}`;
}

export default async function Agenda({
  searchParams,
}: {
  searchParams: Promise<{ semana?: string }>;
}) {
  const db = zelo();
  const rules = getSchedulingRules(db);
  const sincronizado = lastSync(db);

  const { semana } = await searchParams;
  const offset = Number.parseInt(semana ?? "0", 10) || 0;

  const hoje = new Date();
  const inicio = inicioDaSemana(hoje);
  inicio.setDate(inicio.getDate() + offset * 7);

  const fim = new Date(inicio);
  fim.setDate(fim.getDate() + 7);

  const eventos = listEventsBetween(db, inicio.toISOString(), fim.toISOString());
  const ultimoDia = new Date(fim);
  ultimoDia.setDate(ultimoDia.getDate() - 1);

  const ocupadosSemTitulo = eventos.filter((e) => e.title === "ocupado").length;

  // A sincronização cobre 28 dias para a frente; além disso a grade estaria
  // vazia por falta de dado, e não por falta de compromisso. Dizer isso evita
  // que uma semana em branco pareça uma semana livre.
  const foraDaJanela = offset > 3 || offset < 0;

  const link = (n: number) => (n === 0 ? "/agenda" : `/agenda?semana=${n}`);

  return (
    // `fill-height` desliga o scroll da coluna principal; a grade recebe a
    // altura que sobra em vez de empurrar a página para baixo.
    <div className="fill-height agenda-fill">
      <div className="spread" style={{ marginBottom: 12 }}>
        <h1 style={{ marginBottom: 0 }}>Agenda</h1>
        <SyncButton />
      </div>

      <SchedulingControls
        enabled={rules.enabled}
        autoCreate={rules.autoCreate}
        workStart={rules.workStart}
        workEnd={rules.workEnd}
        workDays={rules.workDays}
        slotMinutes={rules.slotMinutes}
        minNoticeHours={rules.minNoticeHours}
      />

      <div className="week-nav">
        <div className="row" style={{ gap: 6 }}>
          <Link className="btn btn-sm" href={link(offset - 1)} aria-label="Semana anterior">
            ←
          </Link>
          <Link className="btn btn-sm" href={link(offset + 1)} aria-label="Próxima semana">
            →
          </Link>
          {offset !== 0 && (
            <Link className="btn btn-sm" href={link(0)}>
              hoje
            </Link>
          )}
        </div>

        <div className="week-label">
          {rotuloSemana(inicio, ultimoDia)}
          <span className="faint" style={{ marginLeft: 8 }}>
            {offset === 0 ? "esta semana" : `${eventos.length} eventos`}
          </span>
        </div>

        {/*
          * Estes três avisos eram blocos de alerta e comiam um terço da altura
          * da grade — que é justamente o que a página existe para mostrar.
          * Viraram badges com a explicação no title: quem já entendeu não paga
          * espaço por isso, e quem não entendeu ainda alcança o texto.
          */}
        <div className="row" style={{ gap: 5, marginLeft: "auto" }}>
          {!rules.enabled && (
            <span
              className="badge badge-warn"
              title="O agente não consulta nem altera sua agenda. Quando alguém pede para marcar, ele responde sem propor horário e marca a conversa como precisando de você."
            >
              agendamento desligado
            </span>
          )}

          {rules.enabled && rules.autoCreate && (
            <span
              className="badge badge-danger"
              title="Uma conversa de WhatsApp consegue colocar compromisso na sua agenda. Desligue “criar evento” nos ajustes acima para que o agente apenas proponha horários."
            >
              cria eventos sozinho
            </span>
          )}

          {ocupadosSemTitulo > 0 && (
            <span
              className="badge"
              title="Vêm de calendários compartilhados com você apenas como disponibilidade — o Google não devolve o título. O agente ainda os respeita ao propor horários: sabe que você está ocupado, sem saber com o quê."
            >
              {ocupadosSemTitulo} sem título
            </span>
          )}

          {sincronizado && (
            <span className="faint">sincronizado há {timeAgo(sincronizado)}</span>
          )}
        </div>
      </div>

      {foraDaJanela ? (
        <div className="card empty">
          O Zelo espelha os próximos 28 dias. Esta semana está fora da janela —
          o vazio aqui é falta de dado, não falta de compromisso.
        </div>
      ) : (
        <WeekGrid
          inicio={inicio}
          eventos={eventos}
          hoje={hoje}
          workStart={rules.workStart}
          workEnd={rules.workEnd}
        />
      )}

      {!sincronizado && (
        <div className="card empty" style={{ marginTop: 10 }}>
          {rules.enabled
            ? "Nenhum evento sincronizado ainda. Use “Atualizar agora” — a primeira leitura leva alguns segundos."
            : "Ligue o agendamento acima para o Zelo espelhar sua agenda aqui."}
        </div>
      )}
    </div>
  );
}
