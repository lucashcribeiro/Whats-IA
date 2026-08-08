import type { CalendarEvent } from "@zelo/core/calendar";

/**
 * A semana em grade, com os eventos posicionados pela hora real.
 *
 * A lista por dia respondia "o que tenho marcado"; esta vista responde "onde
 * sobra espaço", que é a pergunta de quem vai marcar alguma coisa. Um buraco de
 * duas horas numa quarta cheia salta aos olhos aqui e é invisível numa lista.
 */

const DIAS = ["seg", "ter", "qua", "qui", "sex", "sáb", "dom"];

/** Segunda-feira da semana que contém a data. */
export function inicioDaSemana(base: Date): Date {
  const d = new Date(base);
  d.setHours(0, 0, 0, 0);
  // getDay() devolve 0 para domingo, que aqui é o último dia e não o primeiro.
  const desloca = d.getDay() === 0 ? 6 : d.getDay() - 1;
  d.setDate(d.getDate() - desloca);
  return d;
}

function hhmm(d: Date): string {
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

/**
 * Faixa de horas a desenhar: o expediente, e nada além dele.
 *
 * Esticar a grade para caber um evento das 19:30 fazia a agenda contradizer a
 * configuração — o expediente é 09:00–18:00 e a grade mostrava até as 20h,
 * roubando altura de todas as horas úteis por causa de um compromisso solto.
 * O que cai fora aparece na tira do topo, com o horário: continua visível sem
 * distorcer a grade.
 */
function faixaDeHoras(workStart: string, workEnd: string): [number, number] {
  const hIni = Number.parseInt(workStart.split(":")[0] ?? "9", 10);
  const hFimRaw = workEnd.split(":");
  const hFim = Number.parseInt(hFimRaw[0] ?? "18", 10);
  const mFim = Number.parseInt(hFimRaw[1] ?? "0", 10);

  const min = Number.isFinite(hIni) ? Math.max(0, hIni) : 9;
  // Um expediente que fecha 18:30 precisa da linha das 19h para caber.
  const max = Number.isFinite(hFim)
    ? Math.min(24, mFim > 0 ? hFim + 1 : hFim)
    : 18;

  return [min, Math.max(max, min + 4)];
}

type Posicionado = {
  event: CalendarEvent;
  /** Minutos desde o topo da grade. */
  top: number;
  minutos: number;
  /** Coluna dentro do dia, para eventos que se sobrepõem. */
  col: number;
  cols: number;
};

/**
 * Distribui em colunas os eventos que se sobrepõem.
 *
 * Sem isso um evento cobre o outro e a grade mente sobre o dia estar livre.
 * Eventos que se cruzam formam um grupo; cada um recebe a primeira coluna que
 * estiver vaga no seu intervalo, e todos do grupo dividem a largura.
 */
function posicionar(
  eventos: CalendarEvent[],
  horaInicio: number,
): Posicionado[] {
  const offsetMin = (d: Date) =>
    (d.getHours() - horaInicio) * 60 + d.getMinutes();

  const ordenados = [...eventos].sort(
    (a, b) => new Date(a.startsAt).getTime() - new Date(b.startsAt).getTime(),
  );

  const saida: Posicionado[] = [];
  let grupo: Posicionado[] = [];
  let grupoFim = -Infinity;

  const fecharGrupo = () => {
    const cols = grupo.reduce((n, p) => Math.max(n, p.col + 1), 0);
    for (const p of grupo) p.cols = cols;
    saida.push(...grupo);
    grupo = [];
    grupoFim = -Infinity;
  };

  for (const event of ordenados) {
    const de = offsetMin(new Date(event.startsAt));
    const ate = offsetMin(new Date(event.endsAt));

    if (de >= grupoFim) fecharGrupo();

    // A primeira coluna livre no intervalo deste evento.
    const ocupadas = new Set(
      grupo.filter((p) => p.top + p.minutos > de).map((p) => p.col),
    );
    let col = 0;
    while (ocupadas.has(col)) col++;

    grupo.push({ event, top: de, minutos: Math.max(ate - de, 1), col, cols: 1 });
    grupoFim = Math.max(grupoFim, ate);
  }
  fecharGrupo();

  return saida;
}

export function WeekGrid({
  inicio,
  eventos,
  hoje,
  workStart,
  workEnd,
}: {
  inicio: Date;
  eventos: CalendarEvent[];
  hoje: Date;
  workStart: string;
  workEnd: string;
}) {
  const [horaInicio, horaFim] = faixaDeHoras(workStart, workEnd);
  const totalMin = (horaFim - horaInicio) * 60;

  const dias = Array.from({ length: 7 }, (_, i) => {
    const d = new Date(inicio);
    d.setDate(d.getDate() + i);
    return d;
  });

  const horas = Array.from({ length: horaFim - horaInicio }, (_, i) => horaInicio + i);

  const mesmoDia = (a: Date, b: Date) =>
    a.getFullYear() === b.getFullYear() &&
    a.getMonth() === b.getMonth() &&
    a.getDate() === b.getDate();

  /** Eventos que tocam este dia, separados entre dia inteiro e com horário. */
  const doDia = (dia: Date) => {
    const de = new Date(dia);
    const ate = new Date(dia);
    ate.setDate(ate.getDate() + 1);

    const toca = eventos.filter((e) => {
      const s = new Date(e.startsAt);
      const t = new Date(e.endsAt);
      return s < ate && t > de;
    });

    // Os limites da grade neste dia. Um evento que não os toca não tem onde ser
    // desenhado, e some se a gente não o mostrar em outro lugar.
    const abre = new Date(dia);
    abre.setHours(horaInicio, 0, 0, 0);
    const fecha = new Date(dia);
    fecha.setHours(0, 0, 0, 0);
    fecha.setHours(fecha.getHours() + horaFim);

    const comHorario = toca.filter((e) => !e.allDay);

    return {
      inteiros: toca.filter((e) => e.allDay),
      // Fora do expediente: madrugada, noite, fim de semana à noite. Vai para a
      // tira do topo com o horário na frente.
      fora: comHorario.filter(
        (e) => new Date(e.startsAt) >= fecha || new Date(e.endsAt) <= abre,
      ),
      comHora: posicionar(
        comHorario
          .filter((e) => new Date(e.startsAt) < fecha && new Date(e.endsAt) > abre)
          // Um evento que atravessa a madrugada aparece nos dois dias, e um que
          // começa às 08:00 vaza acima da grade. Recortar nos dois limites
          // impede a barra de sair da coluna.
          .map((e) => {
            const s = new Date(e.startsAt);
            const t = new Date(e.endsAt);
            return {
              ...e,
              startsAt: (s < de || s < abre ? (abre > de ? abre : de) : s).toISOString(),
              endsAt: (t > ate || t > fecha ? (fecha < ate ? fecha : ate) : t).toISOString(),
            };
          }),
        horaInicio,
      ),
    };
  };

  const agora = hoje.getHours() * 60 + hoje.getMinutes() - horaInicio * 60;
  const mostraAgora = agora >= 0 && agora <= totalMin;

  /** Percentual da altura, que é como a grade se adapta ao espaço disponível. */
  const pct = (minutos: number) => `${(minutos / totalMin) * 100}%`;

  return (
    <div className="week">
      <div className="week-head">
        <div className="week-gutter-head" />
        {dias.map((d) => {
          const eh = mesmoDia(d, hoje);
          const { inteiros, fora } = doDia(d);
          return (
            <div key={d.toISOString()} className={eh ? "week-day is-today" : "week-day"}>
              <div className="week-dow">{DIAS[(d.getDay() + 6) % 7]}</div>
              <div className="week-num">{d.getDate()}</div>
              {inteiros.length > 0 && (
                <div className="week-allday" title={inteiros.map((e) => e.title).join(", ")}>
                  {inteiros.length === 1 ? inteiros[0]!.title : `${inteiros.length} o dia todo`}
                </div>
              )}
              {fora.map((e) => (
                <div
                  key={e.id}
                  className="week-fora"
                  title={`Fora do expediente · ${hhmm(new Date(e.startsAt))}–${hhmm(new Date(e.endsAt))} · ${e.title}`}
                >
                  {hhmm(new Date(e.startsAt))} {e.title}
                </div>
              ))}
            </div>
          );
        })}
      </div>

      <div className="week-body">
        <div className="week-gutter">
          {horas.map((h, i) => (
            <div key={h} className="week-hour">
              <span>{String(h).padStart(2, "0")}</span>
              {/* A calha rotula o início de cada faixa, então a última hora do
                  expediente não apareceria em lugar nenhum e a grade daria a
                  impressão de fechar uma hora mais cedo. */}
              {i === horas.length - 1 && (
                <span className="week-hour-fim">
                  {String(horaFim).padStart(2, "0")}
                </span>
              )}
            </div>
          ))}
        </div>

        {dias.map((d) => {
          const eh = mesmoDia(d, hoje);
          const { comHora } = doDia(d);
          return (
            <div key={d.toISOString()} className={eh ? "week-col is-today" : "week-col"}>
              {horas.map((h) => (
                <div key={h} className="week-slot" />
              ))}

              {eh && mostraAgora && (
                <div
                  className="week-now"
                  style={{ top: pct(agora) }}
                  title={`agora, ${hhmm(hoje)}`}
                />
              )}

              {comHora.map(({ event, top, minutos, col, cols }) => {
                const ocupado = event.title === "ocupado";
                return (
                  <div
                    key={event.id}
                    className={ocupado ? "week-ev is-busy" : "week-ev"}
                    style={{
                      top: pct(top),
                      height: pct(minutos),
                      // Um evento de 15 minutos vira uma tira ilegível quando a
                      // grade encolhe; o mínimo mantém o horário visível.
                      minHeight: 15,
                      left: `calc(${(col / cols) * 100}% + 2px)`,
                      width: `calc(${100 / cols}% - 4px)`,
                    }}
                    title={`${hhmm(new Date(event.startsAt))}–${hhmm(new Date(event.endsAt))} · ${event.title}${event.location ? ` · ${event.location}` : ""}`}
                  >
                    <span className="week-ev-time">{hhmm(new Date(event.startsAt))}</span>{" "}
                    <span className="week-ev-title">{event.title}</span>
                  </div>
                );
              })}
            </div>
          );
        })}
      </div>
    </div>
  );
}
