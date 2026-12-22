import { normalizeWhatsappTarget } from "@/lib/whatsapp/gestion-whatsapp";
import type { DestinatarioWhatsapp, TicketAgenteDestino } from "./types";

export type EquipoTelefono = {
  nombre: string;
  telefono: string | null;
};

export function seleccionarDestinatariosWhatsapp(opts: {
  destino: TicketAgenteDestino;
  grupoChatId?: string | null;
  grupoFallback?: string | null;
  equipo: EquipoTelefono[];
  notificarCliente?: boolean;
  clienteTel?: string | null;
}): DestinatarioWhatsapp[] {
  const out: DestinatarioWhatsapp[] = [];
  const seen = new Set<string>();

  const push = (raw: string | null | undefined, etiqueta: string, tipo: DestinatarioWhatsapp["tipo"]) => {
    const norm = normalizeWhatsappTarget(raw);
    if (!norm) return;
    if (seen.has(norm.target)) return;
    seen.add(norm.target);
    out.push({ target: raw!.trim(), etiqueta, tipo });
  };

  if (opts.destino === "equipo" || opts.destino === "ambos") {
    for (const persona of opts.equipo) {
      if (!persona.telefono) continue;
      push(persona.telefono, persona.nombre || "Equipo", "equipo");
    }
  }

  if (opts.destino === "grupo" || opts.destino === "ambos") {
    const grupo = String(opts.grupoChatId || opts.grupoFallback || "").trim();
    if (grupo) push(grupo, "Grupo WhatsApp", "grupo");
  }

  if (opts.notificarCliente) {
    push(opts.clienteTel, "Cliente", "cliente");
  }

  return out;
}
