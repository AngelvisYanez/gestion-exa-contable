import type {
  TicketAgenteAccion,
  TicketAgenteOrigen,
  TicketAgenteRegla,
} from "./types";
import { TICKET_AGENTE_ACCIONES } from "./types";

export function parseAcciones(raw: unknown): TicketAgenteAccion[] {
  const values = Array.isArray(raw)
    ? raw.map(String)
    : String(raw || "")
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
  const allowed = new Set<string>(TICKET_AGENTE_ACCIONES);
  const out: TicketAgenteAccion[] = [];
  for (const value of values) {
    if (!allowed.has(value)) continue;
    const accion = value as TicketAgenteAccion;
    if (!out.includes(accion)) out.push(accion);
  }
  return out;
}

export function serializarAcciones(acciones: TicketAgenteAccion[]): string {
  return parseAcciones(acciones).join(",");
}

export function reglaAplicaAOrigen(
  regla: Pick<TicketAgenteRegla, "Reg_Activa" | "Reg_Origen">,
  origen: TicketAgenteOrigen
): boolean {
  if (!regla.Reg_Activa) return false;
  return regla.Reg_Origen === "todos" || regla.Reg_Origen === origen;
}

function especificidad(regla: TicketAgenteRegla, origen: TicketAgenteOrigen): number {
  if (regla.Reg_Origen === origen) return 0;
  if (regla.Reg_Origen === "todos" && !regla.Reg_Es_Global) return 1;
  if (regla.Reg_Es_Global) return 2;
  return 3;
}

/**
 * Elige la regla aplicable: origen específico > todos > respaldo global.
 * Empate: menor prioridad numérica, luego la más reciente.
 */
export function elegirReglaAplicable(
  reglas: TicketAgenteRegla[],
  origen: TicketAgenteOrigen
): TicketAgenteRegla | null {
  const candidatas = reglas.filter((regla) => reglaAplicaAOrigen(regla, origen));
  if (!candidatas.length) return null;
  candidatas.sort((a, b) => {
    const spec = especificidad(a, origen) - especificidad(b, origen);
    if (spec !== 0) return spec;
    if (a.Reg_Prioridad !== b.Reg_Prioridad) return a.Reg_Prioridad - b.Reg_Prioridad;
    return b.Reg_Cod - a.Reg_Cod;
  });
  return candidatas[0] || null;
}

export function accionesHabilitadas(
  regla: TicketAgenteRegla | null,
  accion: TicketAgenteAccion
): boolean {
  return Boolean(regla?.Reg_Acciones.includes(accion));
}
