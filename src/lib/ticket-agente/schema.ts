import { z } from "zod";
import {
  TICKET_AGENTE_ACCIONES,
  TICKET_AGENTE_ACCIONES_GUIA,
  TICKET_AGENTE_CATEGORIAS,
  TICKET_AGENTE_DESTINOS,
  TICKET_AGENTE_MODOS,
  TICKET_AGENTE_ORIGENES,
} from "./types";

const grupoChatId = z
  .string()
  .trim()
  .max(120)
  .refine((v) => !v || v.includes("@g.us") || /^\d{8,}$/.test(v.replace(/\D/g, "")), {
    message: "El chatId de grupo debe terminar en @g.us o ser un identificador numérico.",
  });

const repoRef = z
  .string()
  .trim()
  .max(80)
  .regex(/^[A-Za-z0-9._\-\/]*$/, "La rama/ref solo admite letras, números, punto, guion y barra.");

export const ticketAgenteReglaObjectSchema = z.object({
  nombre: z.string().trim().min(1, "Indica un nombre.").max(120),
  activa: z.boolean(),
  origen: z.enum(TICKET_AGENTE_ORIGENES),
  modo: z.enum(TICKET_AGENTE_MODOS),
  acciones: z.array(z.enum(TICKET_AGENTE_ACCIONES)).min(1, "Selecciona al menos una acción de código."),
  accionGuia: z.enum(TICKET_AGENTE_ACCIONES_GUIA),
  accionCodigo: z.enum(TICKET_AGENTE_ACCIONES),
  destino: z.enum(TICKET_AGENTE_DESTINOS),
  grupoChatId: grupoChatId.optional().nullable(),
  notificarCliente: z.boolean(),
  notificarGuia: z.boolean(),
  destinoGuia: z.enum(TICKET_AGENTE_DESTINOS),
  notificarClienteGuia: z.boolean(),
  umbralCodigo: z.number().int().min(0).max(100),
  contextoGuia: z.string().trim().max(8000).optional().nullable(),
  repoRef: repoRef.optional().nullable(),
  prioridad: z.number().int().min(1).max(9999),
  esGlobal: z.boolean().optional(),
});

function refineGrupo(
  value: { destino?: string; grupoChatId?: string | null },
  ctx: z.RefinementCtx
) {
  if (value.destino !== "grupo" && value.destino !== "ambos") return;
  const grupo = String(value.grupoChatId || "").trim();
  if (grupo && !grupo.includes("@g.us")) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["grupoChatId"],
      message: "El chatId del grupo debe incluir @g.us.",
    });
  }
}

export const ticketAgenteReglaSchema = ticketAgenteReglaObjectSchema.superRefine(refineGrupo);

export const ticketAgenteReglaPatchSchema = ticketAgenteReglaObjectSchema
  .partial()
  .extend({
    Reg_Cod: z.number().int().positive(),
  })
  .superRefine(refineGrupo);

export const ticketAgenteAccionSchema = z.object({
  Tic_Cod: z.number().int().positive(),
  Db_Origen: z.string().trim().min(1).max(40),
  /** IA para las acciones de código, igual que en Incidencias. */
  proveedor: z.enum(["auto", "cursor", "codex", "claude", "antigravity", "gemini"]).optional(),
  action: z.enum([
    "plantear_solucion",
    "lanzar_agente_codigo",
    "resolver_automaticamente",
    "plantear_guia",
    "solo_notificar",
    "reenviar_whatsapp",
    "enviar_guia_cliente",
    "reclasificar",
    "clasificar",
  ]),
  categoria: z.enum(TICKET_AGENTE_CATEGORIAS).optional(),
});

export const ticketAgentePruebaSchema = z.object({
  action: z.literal("probar_notificacion"),
  destino: z.enum(TICKET_AGENTE_DESTINOS).optional(),
  grupoChatId: z.string().trim().max(120).optional().nullable(),
  mensaje: z.string().trim().max(500).optional(),
});

export function zodErrorMessage(error: z.ZodError): string {
  return error.issues[0]?.message || "Datos inválidos.";
}
