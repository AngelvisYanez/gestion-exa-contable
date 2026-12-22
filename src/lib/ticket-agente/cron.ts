import { resolveTicketDatabaseIds } from "@/lib/db";
import { listTickets } from "@/lib/tickets";
import { hoyFecha } from "@/lib/timezone";

function fechaHaceDias(dias: number): string {
  const hoy = hoyFecha();
  const [y, m, d] = hoy.split("-").map(Number);
  const dt = new Date(Date.UTC(y, (m || 1) - 1, d || 1));
  dt.setUTCDate(dt.getUTCDate() - dias);
  return dt.toISOString().slice(0, 10);
}
import { procesarTicketAutomatico } from "./ejecutar";
import { detectarOrigenTicket } from "./origen";
import { elegirReglaAplicable } from "./reglas";
import { listarReglasAgente } from "./store";

export type TicketAgenteCronResultado = {
  revisados: number;
  ejecutados: number;
  omitidos: number;
  errores: number;
  detalle: string[];
};

/** Recorre tickets nuevos recientes y dispara reglas en modo automático. */
export async function procesarTicketsAgenteAutomatico(): Promise<TicketAgenteCronResultado> {
  const reglas = await listarReglasAgente();
  const hayAuto = reglas.some((r) => r.Reg_Activa && r.Reg_Modo === "automatico");
  if (!hayAuto) {
    return {
      revisados: 0,
      ejecutados: 0,
      omitidos: 0,
      errores: 0,
      detalle: ["No hay reglas automáticas activas."],
    };
  }

  const bases = await resolveTicketDatabaseIds();
  const hoy = hoyFecha();
  const resultado: TicketAgenteCronResultado = {
    revisados: 0,
    ejecutados: 0,
    omitidos: 0,
    errores: 0,
    detalle: [],
  };

  for (const db of bases) {
    let tickets;
    try {
      tickets = await listTickets(db, {
        desde: fechaHaceDias(2),
        hasta: hoy,
        limit: 40,
      });
      tickets = tickets.filter((t) => t.Tic_Estado !== "Cerrado");
    } catch (err) {
      resultado.errores += 1;
      resultado.detalle.push(`${db}: ${err instanceof Error ? err.message : "error listando tickets"}`);
      continue;
    }
    for (const ticket of tickets) {
      resultado.revisados += 1;
      const origen = detectarOrigenTicket(ticket.Db_Origen || db);
      const regla = elegirReglaAplicable(reglas, origen);
      if (!regla || regla.Reg_Modo !== "automatico") {
        resultado.omitidos += 1;
        continue;
      }
      try {
        const runs = await procesarTicketAutomatico(ticket.Db_Origen || db, ticket.Tic_Cod);
        if (runs.length) resultado.ejecutados += runs.length;
        else resultado.omitidos += 1;
      } catch (err) {
        resultado.errores += 1;
        resultado.detalle.push(
          `#${ticket.Tic_Cod}@${db}: ${err instanceof Error ? err.message : "error"}`
        );
      }
    }
  }
  return resultado;
}
