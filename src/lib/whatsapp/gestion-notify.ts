import type { AppEvent } from "@/lib/events";
import { eventoTextoPlano } from "@/lib/events";
import { getGestionWhatsappConfig } from "./gestion-wa-store";
import { sendGestionWhatsappMessage } from "./gestion-whatsapp";

const INTERESTING = new Set([
  "tarea_creada",
  "tarea_asignada",
  "ticket_asignado",
  "estado_cambiado",
]);

/**
 * Encola envío al grupo de Gestión sin bloquear el publishEvent.
 * Usa config WAHA; si está off o sin grupo, no hace nada.
 */
export function maybeNotifyGestionWhatsapp(event: AppEvent): void {
  if (!INTERESTING.has(event.type)) return;
  if (event.type === "heartbeat") return;

  void (async () => {
    try {
      const cfg = await getGestionWhatsappConfig(event.db);
      if (!cfg.habilitado || !cfg.grupoGestion) return;

      if (event.type === "tarea_creada" && event.kind !== "ticket" && !cfg.notificarAlCrearTarea) {
        return;
      }
      if (event.type === "tarea_creada" && event.kind === "ticket" && !cfg.notificarAlCrearTicket) {
        return;
      }
      if (
        (event.type === "tarea_asignada" || event.type === "ticket_asignado") &&
        !cfg.notificarAlAsignar
      ) {
        return;
      }

      const titulo =
        event.type === "tarea_asignada" || event.type === "ticket_asignado"
          ? "📌 *Asignación*"
          : event.type === "tarea_creada"
            ? event.kind === "ticket"
              ? "🎫 *Nuevo ticket*"
              : "📝 *Nueva tarea*"
            : "🔔 *Actualización*";

      const cuerpo = eventoTextoPlano(event).slice(0, 3500);
      const msg =
        `${titulo} — Gestión EXA\n` +
        `${cuerpo}\n\n` +
        `🔗 https://gestion.exacontable.com/${event.kind === "ticket" ? "tickets" : "tareas"}`;

      await sendGestionWhatsappMessage(cfg, cfg.grupoGestion, event.type, msg);
    } catch {
      /* no tumbar el bus de eventos */
    }
  })();
}
