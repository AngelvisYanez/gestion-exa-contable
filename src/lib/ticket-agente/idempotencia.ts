import type { TicketAgenteAccionEjecucion, TicketAgenteEjecucion, TicketAgenteEstado } from "./types";

const BLOQUEANTES: TicketAgenteEstado[] = ["ok", "en_curso", "pendiente"];

export function ejecucionBloqueaAutomatico(
  ejecucion: Pick<TicketAgenteEjecucion, "Tic_Cod" | "Tic_Db" | "Eje_Accion" | "Eje_Estado" | "Eje_Modo">,
  ticket: { ticCod: number; db: string },
  accion: TicketAgenteAccionEjecucion
): boolean {
  if (ejecucion.Tic_Cod !== ticket.ticCod) return false;
  if (ejecucion.Tic_Db !== ticket.db) return false;
  if (ejecucion.Eje_Accion !== accion) return false;
  return BLOQUEANTES.includes(ejecucion.Eje_Estado);
}

/** En modo automático no se relanza una acción ya hecha o en curso para el mismo ticket. */
export function debeOmitirEjecucionAutomatica(
  ejecuciones: Array<
    Pick<TicketAgenteEjecucion, "Tic_Cod" | "Tic_Db" | "Eje_Accion" | "Eje_Estado" | "Eje_Modo">
  >,
  ticket: { ticCod: number; db: string },
  accion: TicketAgenteAccionEjecucion
): boolean {
  return ejecuciones.some((eje) => ejecucionBloqueaAutomatico(eje, ticket, accion));
}

export function accionesAutomaticasPendientes(
  acciones: TicketAgenteAccionEjecucion[],
  ejecuciones: Array<
    Pick<TicketAgenteEjecucion, "Tic_Cod" | "Tic_Db" | "Eje_Accion" | "Eje_Estado" | "Eje_Modo">
  >,
  ticket: { ticCod: number; db: string }
): TicketAgenteAccionEjecucion[] {
  return acciones.filter((accion) => !debeOmitirEjecucionAutomatica(ejecuciones, ticket, accion));
}
