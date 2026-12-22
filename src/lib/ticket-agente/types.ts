export const TICKET_AGENTE_ORIGENES = ["exa-ofsercont", "exa-relavera", "todos"] as const;
export type TicketAgenteOrigenRegla = (typeof TICKET_AGENTE_ORIGENES)[number];
export type TicketAgenteOrigen = Exclude<TicketAgenteOrigenRegla, "todos">;

export const TICKET_AGENTE_MODOS = ["manual", "automatico"] as const;
export type TicketAgenteModo = (typeof TICKET_AGENTE_MODOS)[number];

export const TICKET_AGENTE_ACCIONES = [
  "plantear_solucion",
  "lanzar_agente_codigo",
  "resolver_automaticamente",
] as const;
export type TicketAgenteAccion = (typeof TICKET_AGENTE_ACCIONES)[number];

export const TICKET_AGENTE_DESTINOS = ["equipo", "grupo", "ambos"] as const;
export type TicketAgenteDestino = (typeof TICKET_AGENTE_DESTINOS)[number];

export const TICKET_AGENTE_ESTADOS = ["pendiente", "en_curso", "ok", "error", "omitido"] as const;
export type TicketAgenteEstado = (typeof TICKET_AGENTE_ESTADOS)[number];

export const TICKET_AGENTE_WA_ESTADOS = ["enviado", "pendiente", "error", "omitido"] as const;
export type TicketAgenteWaEstado = (typeof TICKET_AGENTE_WA_ESTADOS)[number];

export type TicketAgenteRegla = {
  Reg_Cod: number;
  Reg_Nombre: string;
  Reg_Activa: boolean;
  Reg_Origen: TicketAgenteOrigenRegla;
  Reg_Modo: TicketAgenteModo;
  Reg_Acciones: TicketAgenteAccion[];
  Reg_Destino: TicketAgenteDestino;
  Reg_Grupo_ChatId: string | null;
  Reg_Notificar_Cliente: boolean;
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
  Eje_Accion: TicketAgenteAccion | "reenviar_whatsapp";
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
  Eje_Creado: string | null;
  Eje_Actualizado: string | null;
};

export type TicketAgenteReglaInput = {
  nombre: string;
  activa: boolean;
  origen: TicketAgenteOrigenRegla;
  modo: TicketAgenteModo;
  acciones: TicketAgenteAccion[];
  destino: TicketAgenteDestino;
  grupoChatId?: string | null;
  notificarCliente: boolean;
  repoRef?: string | null;
  prioridad: number;
  esGlobal?: boolean;
};

export type DestinatarioWhatsapp = {
  target: string;
  etiqueta: string;
  tipo: "equipo" | "grupo" | "cliente";
};

export const ACCION_LABEL: Record<TicketAgenteAccion, string> = {
  plantear_solucion: "Plantear solución",
  lanzar_agente_codigo: "Lanzar agente de código",
  resolver_automaticamente: "Resolver automáticamente",
};

export const ORIGEN_LABEL: Record<TicketAgenteOrigenRegla, string> = {
  "exa-ofsercont": "EXA Ofsercont",
  "exa-relavera": "EXA Relavera",
  todos: "Todos los orígenes",
};
