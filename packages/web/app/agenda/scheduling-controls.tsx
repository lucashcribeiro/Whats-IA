"use client";

import { useTransition } from "react";
import { updateSetting } from "@/lib/actions";

const DIAS = [
  { n: 1, label: "seg" },
  { n: 2, label: "ter" },
  { n: 3, label: "qua" },
  { n: 4, label: "qui" },
  { n: 5, label: "sex" },
  { n: 6, label: "sáb" },
  { n: 7, label: "dom" },
];

export function SchedulingControls({
  enabled,
  autoCreate,
  workStart,
  workEnd,
  workDays,
  slotMinutes,
  minNoticeHours,
}: {
  enabled: boolean;
  autoCreate: boolean;
  workStart: string;
  workEnd: string;
  workDays: number[];
  slotMinutes: number;
  minNoticeHours: number;
}) {
  const [pending, start] = useTransition();
  const set = (k: string, v: string) => start(() => void updateSetting(k, v));

  const alternarDia = (n: number) => {
    const novo = workDays.includes(n)
      ? workDays.filter((d) => d !== n)
      : [...workDays, n].sort((a, b) => a - b);
    // Sem nenhum dia útil o agente não teria horário nenhum a oferecer, e
    // responderia "não tenho disponibilidade" para sempre.
    if (novo.length === 0) return;
    set("work_days", novo.join(","));
  };

  const resumo = enabled
    ? `${workStart}–${workEnd} · ${workDays.length} dias · ${slotMinutes}min${autoCreate ? " · cria evento" : ""}`
    : "desligado";

  return (
    <details className="card" style={{ marginBottom: 12 }} open={!enabled}>
      <summary style={{ cursor: "pointer", listStyle: "revert", userSelect: "none" }}>
        <span style={{ fontWeight: 500 }}>Agendamento</span>{" "}
        <span className="faint">— {resumo}</span>
      </summary>

      <div className="controls" style={{ marginTop: 10, border: "none", padding: 0, background: "none" }}>
        <div
          className="control"
          title="Quando ligado, o agente consulta sua agenda para responder pedidos de horário."
        >
          <label>consultar agenda</label>
          <button
            className={enabled ? "btn-ok btn-sm" : "btn-sm"}
            disabled={pending}
            onClick={() => set("scheduling_enabled", enabled ? "0" : "1")}
          >
            {enabled ? "ligado" : "desligado"}
          </button>
        </div>

        <div
          className="control"
          title="Desligado, o agente só propõe horários e você registra depois. Ligado, ele cria o evento sozinho."
        >
          {/* Mesmo vocabulário do botão vizinho, de propósito.
              Antes este dizia "só propõe" / "pode criar" enquanto o de cima
              dizia "ligado" / "desligado". Lado a lado, "criar evento — só
              propõe" se lê como se criar evento fosse o estado ativo, e o
              Lucas passou semanas achando que o agente registrava os
              compromissos na agenda. Uma reunião confirmada num grupo nunca
              chegou ao calendário por causa disso. */}
          <label>criar evento sozinho</label>
          <button
            className={autoCreate ? "btn-ok btn-sm" : "btn-sm"}
            disabled={pending || !enabled}
            onClick={() => set("scheduling_auto_create", autoCreate ? "0" : "1")}
            title={
              autoCreate
                ? "O agente cria o evento no seu Google Agenda quando fechar horário."
                : "O agente confirma o horário na conversa, mas quem registra na agenda é você."
            }
          >
            {autoCreate ? "ligado" : "desligado"}
          </button>
        </div>
      </div>

      <div className="controls" style={{ marginTop: 8, border: "none", padding: 0, background: "none" }}>
        <div className="control" title="Faixa de horário em que o agente pode oferecer compromissos.">
          <label>atende das</label>
          <input
            type="time"
            defaultValue={workStart}
            key={`ws-${workStart}`}
            disabled={pending || !enabled}
            style={{ width: 96 }}
            onBlur={(e) => e.target.value !== workStart && set("work_start", e.target.value)}
          />
          <span className="faint">às</span>
          <input
            type="time"
            defaultValue={workEnd}
            key={`we-${workEnd}`}
            disabled={pending || !enabled}
            style={{ width: 96 }}
            onBlur={(e) => e.target.value !== workEnd && set("work_end", e.target.value)}
          />
        </div>

        <div className="control-sep" />

        <div className="control" title="Duração padrão de um compromisso proposto.">
          <label>duração</label>
          <input
            type="number"
            min={15}
            max={480}
            step={15}
            defaultValue={slotMinutes}
            key={`sl-${slotMinutes}`}
            disabled={pending || !enabled}
            style={{ width: 64 }}
            onBlur={(e) => {
              const v = Math.max(15, Math.min(480, Number.parseInt(e.target.value, 10) || 60));
              if (v !== slotMinutes) set("slot_minutes", String(v));
            }}
          />
          <span className="faint">min</span>
        </div>

        <div className="control" title="O agente não oferece horários mais próximos que isto.">
          <label>antecedência</label>
          <input
            type="number"
            min={0}
            max={168}
            defaultValue={minNoticeHours}
            key={`mn-${minNoticeHours}`}
            disabled={pending || !enabled}
            style={{ width: 56 }}
            onBlur={(e) => {
              const v = Math.max(0, Math.min(168, Number.parseInt(e.target.value, 10) || 0));
              if (v !== minNoticeHours) set("min_notice_hours", String(v));
            }}
          />
          <span className="faint">h</span>
        </div>
      </div>

      <div className="row" style={{ marginTop: 10, gap: 5 }}>
        <label className="faint" style={{ minWidth: 52 }}>dias</label>
        {DIAS.map((d) => (
          <button
            key={d.n}
            className={workDays.includes(d.n) ? "btn-ok btn-sm" : "btn-sm"}
            disabled={pending || !enabled}
            onClick={() => alternarDia(d.n)}
          >
            {d.label}
          </button>
        ))}
      </div>
    </details>
  );
}
