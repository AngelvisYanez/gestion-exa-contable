import { getPrisma } from "@/lib/db";
import { hoyFecha } from "@/lib/timezone";
import { whatsappDbDis } from "./gestion-wa-store";

type TareaRow = {
  Tar_Cod: number;
  Tar_Titulo: string | null;
  Tar_Estado: string | null;
  Tar_Prioridad: string | null;
  Tar_Fecha_Fin: Date | string | null;
  Asignados: string | null;
};

type TicketRow = {
  Tic_Cod: number;
  Tic_Titulo: string | null;
  Tic_Estado: string | null;
  Tic_Prioridad: string | null;
  Asignado: string | null;
};

function fmtFecha(v: Date | string | null | undefined): string {
  if (!v) return "—";
  if (v instanceof Date) {
    const y = v.getUTCFullYear();
    const m = String(v.getUTCMonth() + 1).padStart(2, "0");
    const d = String(v.getUTCDate()).padStart(2, "0");
    return `${y}-${m}-${d}`;
  }
  return String(v).slice(0, 10);
}

export async function buildReportePendientesGestion(dbDis?: string | null): Promise<string> {
  const db = whatsappDbDis(dbDis);
  const prisma = getPrisma(db);
  const hoy = hoyFecha();

  const tareas = await prisma.$queryRawUnsafe<TareaRow[]>(
    `SELECT t.Tar_Cod, t.Tar_Titulo, t.Tar_Estado, t.Tar_Prioridad, t.Tar_Fecha_Fin,
            GROUP_CONCAT(DISTINCT TRIM(CONCAT(IFNULL(pr.Prs_Ape,''),' ',IFNULL(pr.Prs_Nom,''))) SEPARATOR ', ') AS Asignados
     FROM aud_tareas t
     LEFT JOIN aud_tareas_asignadas a ON a.Tar_Cod = t.Tar_Cod AND IFNULL(a.Tas_Est,'A') = 'A'
     LEFT JOIN personal pe ON pe.Per_Cod = a.Per_Cod
     LEFT JOIN persona pr ON pr.Prs_Cod = pe.Prs_Cod
     WHERE IFNULL(t.Tar_Est,'A') = 'A'
       AND IFNULL(t.Tar_Estado,'') NOT IN ('Finalizada','Cancelada')
     GROUP BY t.Tar_Cod, t.Tar_Titulo, t.Tar_Estado, t.Tar_Prioridad, t.Tar_Fecha_Fin
     ORDER BY
       CASE WHEN t.Tar_Fecha_Fin IS NOT NULL AND t.Tar_Fecha_Fin < CURDATE() THEN 0 ELSE 1 END,
       t.Tar_Fecha_Fin IS NULL, t.Tar_Fecha_Fin, t.Tar_Cod
     LIMIT 40`
  );

  const tickets = await prisma.$queryRawUnsafe<TicketRow[]>(
    `SELECT tk.Tic_Cod, tk.Tic_Titulo, tk.Tic_Estado, tk.Tic_Prioridad,
            TRIM(CONCAT(IFNULL(pr.Prs_Ape,''),' ',IFNULL(pr.Prs_Nom,''))) AS Asignado
     FROM aud_tickets tk
     LEFT JOIN personal pe ON pe.Per_Cod = tk.Per_Cod_Asignado
     LEFT JOIN persona pr ON pr.Prs_Cod = pe.Prs_Cod
     WHERE IFNULL(tk.Tic_Est,'A') = 'A'
       AND IFNULL(tk.Tic_Estado,'') NOT IN ('Cerrado','Cancelado','Resuelto','Finalizado')
     ORDER BY tk.Tic_Cod DESC
     LIMIT 25`
  ).catch(() => [] as TicketRow[]);

  const vencidas = tareas.filter((t) => {
    const f = fmtFecha(t.Tar_Fecha_Fin);
    return f !== "—" && f < hoy;
  });
  const hoyList = tareas.filter((t) => fmtFecha(t.Tar_Fecha_Fin) === hoy);

  const lineasTareas =
    tareas.length === 0
      ? "_Sin tareas abiertas._"
      : tareas
          .slice(0, 20)
          .map((t) => {
            const asg = (t.Asignados || "Sin asignar").trim() || "Sin asignar";
            return `• #${t.Tar_Cod} ${String(t.Tar_Titulo || "").slice(0, 60)} — ${t.Tar_Estado || "?"} · ${asg} · vence ${fmtFecha(t.Tar_Fecha_Fin)}`;
          })
          .join("\n");

  const lineasTickets =
    tickets.length === 0
      ? "_Sin tickets abiertos._"
      : tickets
          .slice(0, 15)
          .map((t) => {
            const asg = (t.Asignado || "Sin asignar").trim() || "Sin asignar";
            return `• #${t.Tic_Cod} ${String(t.Tic_Titulo || "").slice(0, 60)} — ${t.Tic_Estado || "?"} · ${asg}`;
          })
          .join("\n");

  return (
    `☀️ *TAREAS / TICKETS PENDIENTES — Gestión EXA*\n` +
    `📅 Fecha: ${hoy}\n\n` +
    `*Resumen*\n` +
    `• Tareas abiertas: ${tareas.length}\n` +
    `• Vencidas: ${vencidas.length}\n` +
    `• Vencen hoy: ${hoyList.length}\n` +
    `• Tickets abiertos: ${tickets.length}\n\n` +
    `*Tareas*\n${lineasTareas}\n\n` +
    `*Tickets*\n${lineasTickets}\n\n` +
    `🔗 https://gestion.exacontable.com/tareas`
  );
}

export async function buildReporteCierreGestion(dbDis?: string | null): Promise<string> {
  const db = whatsappDbDis(dbDis);
  const prisma = getPrisma(db);
  const hoy = hoyFecha();

  const finalizadas = await prisma.$queryRawUnsafe<Array<{ n: number }>>(
    `SELECT COUNT(*) AS n FROM aud_tareas
     WHERE IFNULL(Tar_Est,'A') = 'A'
       AND Tar_Estado = 'Finalizada'
       AND Tar_Fecha_Culminacion IS NOT NULL
       AND DATE(Tar_Fecha_Culminacion) = CURDATE()`
  ).catch(() => [{ n: 0 }]);

  const avances = await prisma.$queryRawUnsafe<Array<{ n: number }>>(
    `SELECT COUNT(*) AS n FROM aud_tareas_avances
     WHERE DATE(Ava_Fecha) = CURDATE()`
  ).catch(() => [{ n: 0 }]);

  const ticketsCerrados = await prisma.$queryRawUnsafe<Array<{ n: number }>>(
    `SELECT COUNT(*) AS n FROM aud_tickets
     WHERE IFNULL(Tic_Est,'A') = 'A'
       AND Tic_Estado IN ('Cerrado','Resuelto','Finalizado')
       AND DATE(Tic_Fecha_Llegada) = CURDATE()`
  ).catch(() => [{ n: 0 }]);

  const conectados = await prisma.$queryRawUnsafe<Array<{ n: number }>>(
    `SELECT COUNT(*) AS n FROM aud_dev_monitoreo_config
     WHERE Mon_Activo = 1
       AND Mon_Ultima_Conexion >= DATE_SUB(NOW(), INTERVAL 30 MINUTE)`
  ).catch(() => [{ n: 0 }]);

  return (
    `🌙 *RESUMEN DEL DÍA — Gestión EXA*\n` +
    `📅 Fecha: ${hoy}\n\n` +
    `• Tareas finalizadas hoy: ${Number(finalizadas[0]?.n || 0)}\n` +
    `• Avances registrados: ${Number(avances[0]?.n || 0)}\n` +
    `• Tickets cerrados: ${Number(ticketsCerrados[0]?.n || 0)}\n` +
    `• Agentes conectados (30 min): ${Number(conectados[0]?.n || 0)}\n\n` +
    `🔗 https://gestion.exacontable.com/monitoreo`
  );
}
