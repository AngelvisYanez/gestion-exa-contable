import type {
  TicketAgenteAccionCodigo,
  TicketAgenteAccionEjecucion,
  TicketAgenteAccionGuia,
  TicketAgenteCategoria,
  TicketAgenteClasificacion,
  TicketAgenteRegla,
} from "./types";
import { DEFAULT_UMBRAL_CODIGO } from "./types";

export function umbralCodigo(regla: Pick<TicketAgenteRegla, "Reg_Umbral_Codigo"> | null | undefined): number {
  const n = Number(regla?.Reg_Umbral_Codigo);
  if (!Number.isFinite(n)) return DEFAULT_UMBRAL_CODIGO;
  return Math.max(0, Math.min(100, Math.round(n)));
}

/** Si es guía, o código con certeza baja, se trata como guía para no tocar el repo. */
export function categoriaEfectiva(
  clasificacion: TicketAgenteClasificacion,
  regla: Pick<TicketAgenteRegla, "Reg_Umbral_Codigo"> | null | undefined
): TicketAgenteCategoria {
  if (clasificacion.categoria === "guia_uso") return "guia_uso";
  const confianzaPct = Math.round(clasificacion.confianza * 100);
  if (confianzaPct < umbralCodigo(regla)) return "guia_uso";
  return "codigo";
}

export function puedeLanzarCodigoAutomatico(
  clasificacion: TicketAgenteClasificacion,
  regla: Pick<TicketAgenteRegla, "Reg_Umbral_Codigo">
): boolean {
  return categoriaEfectiva(clasificacion, regla) === "codigo";
}

export function accionAutomaticaParaTicket(
  regla: Pick<TicketAgenteRegla, "Reg_Accion_Guia" | "Reg_Accion_Codigo" | "Reg_Umbral_Codigo" | "Reg_Acciones">,
  clasificacion: TicketAgenteClasificacion
): TicketAgenteAccionGuia | TicketAgenteAccionCodigo {
  if (!puedeLanzarCodigoAutomatico(clasificacion, regla)) {
    return regla.Reg_Accion_Guia || "plantear_guia";
  }
  const preferida = regla.Reg_Accion_Codigo || "plantear_solucion";
  if (regla.Reg_Acciones?.length && !regla.Reg_Acciones.includes(preferida)) {
    return regla.Reg_Acciones[0] || "plantear_solucion";
  }
  return preferida;
}

export function esAccionDeCodigo(accion: TicketAgenteAccionEjecucion | string): boolean {
  return accion === "lanzar_agente_codigo" || accion === "resolver_automaticamente";
}

export function accionesManualesSegunCategoria(
  regla: TicketAgenteRegla,
  categoria: TicketAgenteCategoria
): TicketAgenteAccionEjecucion[] {
  if (categoria === "guia_uso") {
    const out: TicketAgenteAccionEjecucion[] = [];
    if (regla.Reg_Accion_Guia === "plantear_guia") out.push("plantear_guia");
    out.push("solo_notificar", "reenviar_whatsapp");
    return out;
  }
  const codigo = regla.Reg_Acciones.length ? regla.Reg_Acciones : [regla.Reg_Accion_Codigo];
  return [...codigo, "reenviar_whatsapp"];
}
