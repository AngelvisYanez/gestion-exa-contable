export const TICKET_AGENTE_ORIGENES = ["exa-ofsercont", "exa-relavera", "todos"] as const;
export type TicketAgenteOrigenRegla = (typeof TICKET_AGENTE_ORIGENES)[number];
export type TicketAgenteOrigen = Exclude<TicketAgenteOrigenRegla, "todos">;

export const TICKET_AGENTE_MODOS = ["manual", "automatico"] as const;
export type TicketAgenteModo = (typeof TICKET_AGENTE_MODOS)[number];

export const TICKET_AGENTE_CATEGORIAS = ["guia_uso", "codigo"] as const;
export type TicketAgenteCategoria = (typeof TICKET_AGENTE_CATEGORIAS)[number];

export const TICKET_AGENTE_ACCIONES_GUIA = ["solo_notificar", "plantear_guia"] as const;
export type TicketAgenteAccionGuia = (typeof TICKET_AGENTE_ACCIONES_GUIA)[number];

export const TICKET_AGENTE_ACCIONES = [
  "plantear_solucion",
  "lanzar_agente_codigo",
  "resolver_automaticamente",
] as const;
export type TicketAgenteAccionCodigo = (typeof TICKET_AGENTE_ACCIONES)[number];
export type TicketAgenteAccion = TicketAgenteAccionCodigo;

export const TICKET_AGENTE_ACCIONES_EJECUCION = [
  ...TICKET_AGENTE_ACCIONES,
  ...TICKET_AGENTE_ACCIONES_GUIA,
  "clasificar",
  "reclasificar",
  "reenviar_whatsapp",
  "enviar_guia_cliente",
] as const;
export type TicketAgenteAccionEjecucion = (typeof TICKET_AGENTE_ACCIONES_EJECUCION)[number];

export const TICKET_AGENTE_DESTINOS = ["equipo", "grupo", "ambos"] as const;
export type TicketAgenteDestino = (typeof TICKET_AGENTE_DESTINOS)[number];

export const TICKET_AGENTE_ESTADOS = ["pendiente", "en_curso", "ok", "error", "omitido"] as const;
export type TicketAgenteEstado = (typeof TICKET_AGENTE_ESTADOS)[number];

export const TICKET_AGENTE_WA_ESTADOS = ["enviado", "pendiente", "error", "omitido"] as const;
export type TicketAgenteWaEstado = (typeof TICKET_AGENTE_WA_ESTADOS)[number];

export type TicketAgenteClasificacion = {
  categoria: TicketAgenteCategoria;
  confianza: number;
  motivo: string;
  fuente: "gemini" | "heuristica" | "manual";
  reclasificadaManual: boolean;
};

export type TicketAgenteRegla = {
  Reg_Cod: number;
  Reg_Nombre: string;
  Reg_Activa: boolean;
  Reg_Origen: TicketAgenteOrigenRegla;
  Reg_Modo: TicketAgenteModo;
  Reg_Acciones: TicketAgenteAccionCodigo[];
  Reg_Accion_Guia: TicketAgenteAccionGuia;
  Reg_Accion_Codigo: TicketAgenteAccionCodigo;
  Reg_Destino: TicketAgenteDestino;
  Reg_Grupo_ChatId: string | null;
  Reg_Notificar_Cliente: boolean;
  Reg_Notificar_Guia: boolean;
  Reg_Destino_Guia: TicketAgenteDestino;
  Reg_Notificar_Cliente_Guia: boolean;
  Reg_Umbral_Codigo: number;
  Reg_Contexto_Guia: string | null;
  Reg_Repo_Ref: string | null;
  Reg_Prioridad: number;
  Reg_Es_Global: boolean;
  Reg_Creado: string | null;
  Reg_Actualizado: string | null;
};

export type TicketAgenteEjecucion = {
  Eje_Cod: number;
  Reg_Cod: number | null;
  Tic_Cod: number;
  Tic_Db: string;
  Eje_Origen: TicketAgenteOrigen;
  Eje_Accion: TicketAgenteAccionEjecucion;
  Eje_Modo: TicketAgenteModo | "manual";
  Eje_Estado: TicketAgenteEstado;
  Eje_Repo: string | null;
  Eje_Ref: string | null;
  Eje_Propuesta: string | null;
  Eje_Cursor_Url: string | null;
  Eje_Wa_Estado: TicketAgenteWaEstado | null;
  Eje_Wa_Detalle: string | null;
  Eje_Error: string | null;
  Eje_Usu_Cod: number | null;
  Eje_Categoria: TicketAgenteCategoria | null;
  Eje_Confianza: number | null;
  Eje_Motivo: string | null;
  Eje_Clasif_Fuente: string | null;
  Eje_Reclasificada: boolean;
  Eje_Creado: string | null;
  Eje_Actualizado: string | null;
};

export type TicketAgenteReglaInput = {
  nombre: string;
  activa: boolean;
  origen: TicketAgenteOrigenRegla;
  modo: TicketAgenteModo;
  acciones: TicketAgenteAccionCodigo[];
  accionGuia: TicketAgenteAccionGuia;
  accionCodigo: TicketAgenteAccionCodigo;
  destino: TicketAgenteDestino;
  grupoChatId?: string | null;
  notificarCliente: boolean;
  notificarGuia: boolean;
  destinoGuia: TicketAgenteDestino;
  notificarClienteGuia: boolean;
  umbralCodigo: number;
  contextoGuia?: string | null;
  repoRef?: string | null;
  prioridad: number;
  esGlobal?: boolean;
};

export type DestinatarioWhatsapp = {
  target: string;
  etiqueta: string;
  tipo: "equipo" | "grupo" | "cliente";
};

export const ACCION_LABEL: Record<TicketAgenteAccionCodigo, string> = {
  plantear_solucion: "Plantear solución",
  lanzar_agente_codigo: "Lanzar agente de código",
  resolver_automaticamente: "Resolver automáticamente",
};

export const ACCION_GUIA_LABEL: Record<TicketAgenteAccionGuia, string> = {
  solo_notificar: "Solo notificar",
  plantear_guia: "Plantear guía paso a paso",
};

export const CATEGORIA_LABEL: Record<TicketAgenteCategoria, string> = {
  guia_uso: "Guía de uso",
  codigo: "Código / Error",
};

export const ORIGEN_LABEL: Record<TicketAgenteOrigenRegla, string> = {
  "exa-ofsercont": "EXA Ofsercont",
  "exa-relavera": "EXA Relavera",
  todos: "Todos los orígenes",
};

export const DEFAULT_UMBRAL_CODIGO = 70;
