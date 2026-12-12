import { getPrisma } from "@/lib/db";
import { fmtFechaHoraZona, hoyFecha } from "@/lib/timezone";
import {
  sendGestionWhatsappMessage,
  type GestionWhatsappConfig,
} from "./gestion-whatsapp";
import { buildReportePendientesGestion } from "./gestion-reportes";
import { whatsappDbDis } from "./gestion-wa-store";

type BotState =
  | { step: "MAIN_MENU"; expiresAt: number }
  | {
      step: "PICK_WORKER";
      expiresAt: number;
      workers: Array<{ id: number; nombre: string }>;
    }
  | {
      step: "CREATE_TASK_ASSIGNEE";
      expiresAt: number;
      workers: Array<{ id: number; nombre: string }>;
      draft: { asignadoId?: number; asignadoNombre?: string; titulo?: string };
    }
  | {
      step: "CREATE_TASK_TITLE";
      expiresAt: number;
      draft: { asignadoId?: number; asignadoNombre?: string; titulo?: string };
    }
  | {
      step: "QUERY_TASK_PICK";
      expiresAt: number;
    };

const MENU_TTL_MS = 10 * 60 * 1000;
const botSessions = new Map<string, BotState>();

function getActiveState(chatId: string): BotState | null {
  const st = botSessions.get(chatId);
  if (!st) return null;
  if (Date.now() > st.expiresAt) {
    botSessions.delete(chatId);
    return null;
  }
  return st;
}

function setState(chatId: string, state: BotState) {
  botSessions.set(chatId, state);
}

function buildMenuPrincipal(): string {
  const fecha = hoyFecha();
  return (
    `🤖 *Bot de consultas EXA Gestión*\n` +
    `📅 Fecha: *${fecha}*\n\n` +
    `Responde con el número:\n` +
    `1️⃣ *Estado y asistencia* (conectados / última actividad)\n` +
    `2️⃣ *Qué está trabajando* cada uno\n` +
    `3️⃣ *Detalle* de un colaborador\n` +
    `4️⃣ *Tickets* abiertos\n` +
    `5️⃣ *Tareas pendientes*\n` +
    `6️⃣ *Registrar tarea* (título + asignado)\n` +
    `7️⃣ *Consultar tarea* por ID\n\n` +
    `_Escribe *bot* para volver al menú, o *bot consulta 123*._`
  );
}

type PresenceRow = {
  Per_Cod: number;
  Nombre: string;
  Mon_Activo: number | null;
  Mon_Ultima_Conexion: Date | string | null;
  Mon_Ventana_Activa: string | null;
  Mon_Proceso_Activo: string | null;
  Tar_Cod: number | null;
  Tar_Titulo: string | null;
};

async function listarPresencia(dbDis: string): Promise<PresenceRow[]> {
  const prisma = getPrisma(dbDis);
  return prisma.$queryRawUnsafe<PresenceRow[]>(
    `SELECT c.Per_Cod,
            TRIM(CONCAT(IFNULL(pr.Prs_Ape,''),' ',IFNULL(pr.Prs_Nom,''))) AS Nombre,
            c.Mon_Activo, c.Mon_Ultima_Conexion, c.Mon_Ventana_Activa, c.Mon_Proceso_Activo,
            tel.Tar_Cod, tar.Tar_Titulo
     FROM aud_dev_monitoreo_config c
     INNER JOIN personal pe ON pe.Per_Cod = c.Per_Cod
     INNER JOIN persona pr ON pr.Prs_Cod = pe.Prs_Cod
     LEFT JOIN (
       SELECT t1.Per_Cod, t1.Tar_Cod
       FROM aud_dev_telemetria t1
       INNER JOIN (
         SELECT Per_Cod, MAX(Tel_Fecha_Hora) AS mx
         FROM aud_dev_telemetria
         WHERE Tel_Fecha_Hora >= DATE_SUB(NOW(), INTERVAL 1 DAY)
         GROUP BY Per_Cod
       ) t2 ON t2.Per_Cod = t1.Per_Cod AND t2.mx = t1.Tel_Fecha_Hora
     ) tel ON tel.Per_Cod = c.Per_Cod
     LEFT JOIN aud_tareas tar ON tar.Tar_Cod = tel.Tar_Cod
     WHERE c.Mon_Activo = 1
     ORDER BY Nombre
     LIMIT 40`
  ).catch(() => [] as PresenceRow[]);
}

function esOnline(ultima: Date | string | null | undefined): boolean {
  if (!ultima) return false;
  const t = ultima instanceof Date ? ultima.getTime() : new Date(ultima).getTime();
  if (Number.isNaN(t)) return false;
  return Date.now() - t < 30 * 60 * 1000;
}

function buildTextoEstado(equipo: PresenceRow[]): string {
  if (!equipo.length) {
    return `📡 *Estado en vivo — Gestión*\nNo hay colaboradores con ExaMonitor activo.`;
  }
  const lineas = equipo.map((w) => {
    const online = esOnline(w.Mon_Ultima_Conexion);
    const emoji = online ? "🟢" : "⚪";
    const ult = w.Mon_Ultima_Conexion
      ? fmtFechaHoraZona(w.Mon_Ultima_Conexion instanceof Date ? w.Mon_Ultima_Conexion : new Date(w.Mon_Ultima_Conexion))
      : "—";
    return `${emoji} *${w.Nombre.trim() || `#${w.Per_Cod}`}* — ${online ? "En línea" : "Sin señal"}\n   Última: ${ult}`;
  });
  const onlineN = equipo.filter((w) => esOnline(w.Mon_Ultima_Conexion)).length;
  return (
    `📡 *Estado en vivo — Gestión*\n` +
    `Conectados: ${onlineN}/${equipo.length}\n\n` +
    lineas.join("\n\n")
  );
}

function buildTextoTrabajando(equipo: PresenceRow[]): string {
  if (!equipo.length) {
    return `💻 *Actividad actual — Gestión*\nNo hay datos de ExaMonitor.`;
  }
  const lineas = equipo.map((w) => {
    const tarea = w.Tar_Cod ? `#${w.Tar_Cod} ${String(w.Tar_Titulo || "").slice(0, 50)}` : "Sin tarea";
    const ventana = String(w.Mon_Ventana_Activa || w.Mon_Proceso_Activo || "—").slice(0, 60);
    return `• *${w.Nombre.trim() || `#${w.Per_Cod}`}*\n   Tarea: ${tarea}\n   Ventana: ${ventana}`;
  });
  return `💻 *Actividad actual — Gestión*\n\n${lineas.join("\n\n")}`;
}

async function listarColaboradores(dbDis: string): Promise<Array<{ id: number; nombre: string }>> {
  const prisma = getPrisma(dbDis);
  const rows = await prisma.$queryRawUnsafe<Array<{ Per_Cod: number; Nombre: string }>>(
    `SELECT c.Per_Cod,
            TRIM(CONCAT(IFNULL(pr.Prs_Ape,''),' ',IFNULL(pr.Prs_Nom,''))) AS Nombre
     FROM aud_dev_monitoreo_config c
     INNER JOIN personal pe ON pe.Per_Cod = c.Per_Cod
     INNER JOIN persona pr ON pr.Prs_Cod = pe.Prs_Cod
     WHERE c.Mon_Activo = 1
     ORDER BY Nombre
     LIMIT 30`
  ).catch(() => [] as Array<{ Per_Cod: number; Nombre: string }>);
  return rows.map((r) => ({ id: r.Per_Cod, nombre: r.Nombre.trim() || `Per #${r.Per_Cod}` }));
}

async function buildTicketsAbiertos(dbDis: string): Promise<string> {
  const prisma = getPrisma(dbDis);
  const rows = await prisma.$queryRawUnsafe<
    Array<{
      Tic_Cod: number;
      Tic_Titulo: string | null;
      Tic_Estado: string | null;
      Asignado: string | null;
    }>
  >(
    `SELECT tk.Tic_Cod, tk.Tic_Titulo, tk.Tic_Estado,
            TRIM(CONCAT(IFNULL(pr.Prs_Ape,''),' ',IFNULL(pr.Prs_Nom,''))) AS Asignado
     FROM aud_tickets tk
     LEFT JOIN personal pe ON pe.Per_Cod = tk.Per_Cod_Asignado
     LEFT JOIN persona pr ON pr.Prs_Cod = pe.Prs_Cod
     WHERE IFNULL(tk.Tic_Est,'A') = 'A'
       AND IFNULL(tk.Tic_Estado,'') NOT IN ('Cerrado','Cancelado','Resuelto','Finalizado')
     ORDER BY tk.Tic_Cod DESC
     LIMIT 20`
  ).catch(() => []);

  if (!rows.length) return `🎫 *Tickets abiertos*\nNo hay tickets pendientes.`;
  const lineas = rows.map(
    (t) =>
      `• #${t.Tic_Cod} ${String(t.Tic_Titulo || "").slice(0, 55)} — ${t.Tic_Estado || "?"} · ${(t.Asignado || "Sin asignar").trim()}`
  );
  return `🎫 *Tickets abiertos* (${rows.length})\n\n${lineas.join("\n")}`;
}

async function consultarTarea(dbDis: string, tarCod: number): Promise<string> {
  const prisma = getPrisma(dbDis);
  const rows = await prisma.$queryRawUnsafe<
    Array<{
      Tar_Cod: number;
      Tar_Titulo: string | null;
      Tar_Estado: string | null;
      Tar_Prioridad: string | null;
      Tar_Fecha_Fin: Date | string | null;
      Asignados: string | null;
      UltimoAvance: string | null;
      UltimoPct: number | null;
    }>
  >(
    `SELECT t.Tar_Cod, t.Tar_Titulo, t.Tar_Estado, t.Tar_Prioridad, t.Tar_Fecha_Fin,
            GROUP_CONCAT(DISTINCT TRIM(CONCAT(IFNULL(pr.Prs_Ape,''),' ',IFNULL(pr.Prs_Nom,''))) SEPARATOR ', ') AS Asignados,
            (
              SELECT a.Ava_Descripcion FROM aud_tareas_avances a
              WHERE a.Tar_Cod = t.Tar_Cod ORDER BY a.Ava_Fecha DESC LIMIT 1
            ) AS UltimoAvance,
            (
              SELECT a.Ava_Porcentaje FROM aud_tareas_avances a
              WHERE a.Tar_Cod = t.Tar_Cod ORDER BY a.Ava_Fecha DESC LIMIT 1
            ) AS UltimoPct
     FROM aud_tareas t
     LEFT JOIN aud_tareas_asignadas ta ON ta.Tar_Cod = t.Tar_Cod AND IFNULL(ta.Tas_Est,'A') = 'A'
     LEFT JOIN personal pe ON pe.Per_Cod = ta.Per_Cod
     LEFT JOIN persona pr ON pr.Prs_Cod = pe.Prs_Cod
     WHERE t.Tar_Cod = ?
     GROUP BY t.Tar_Cod, t.Tar_Titulo, t.Tar_Estado, t.Tar_Prioridad, t.Tar_Fecha_Fin
     LIMIT 1`,
    tarCod
  ).catch(() => []);

  const t = rows[0];
  if (!t) return `❌ No encontré la tarea #${tarCod}.`;
  const fin =
    t.Tar_Fecha_Fin instanceof Date
      ? t.Tar_Fecha_Fin.toISOString().slice(0, 10)
      : String(t.Tar_Fecha_Fin || "—").slice(0, 10);
  return (
    `🔍 *Tarea #${t.Tar_Cod}*\n` +
    `*${String(t.Tar_Titulo || "").slice(0, 120)}*\n` +
    `Estado: ${t.Tar_Estado || "?"}\n` +
    `Prioridad: ${t.Tar_Prioridad || "?"}\n` +
    `Vence: ${fin}\n` +
    `Asignados: ${(t.Asignados || "Sin asignar").trim()}\n` +
    `Avance: ${t.UltimoPct != null ? `${t.UltimoPct}%` : "—"}\n` +
    (t.UltimoAvance ? `Último: ${String(t.UltimoAvance).slice(0, 200)}\n` : "") +
    `\n🔗 https://gestion.exacontable.com/tareas`
  );
}

async function crearTareaRapida(
  dbDis: string,
  titulo: string,
  asignadoId: number
): Promise<{ ok: boolean; id?: number; detalle: string }> {
  const prisma = getPrisma(dbDis);
  const tituloClean = titulo.trim().slice(0, 200);
  if (!tituloClean) return { ok: false, detalle: "El título no puede quedar vacío." };

  try {
    await prisma.$executeRawUnsafe(
      `INSERT INTO aud_tareas
        (Tar_Titulo, Tar_Descripcion, Tar_Prioridad, Tar_Fecha_Inicio, Tar_Fecha_Fin, Tar_Estado, Usu_Creador, Tar_Est)
       VALUES (?, NULL, 'Media', CURDATE(), NULL, 'Asignado', NULL, 'A')`,
      tituloClean
    );
    const idRows = await prisma.$queryRawUnsafe<Array<{ id: number }>>(`SELECT LAST_INSERT_ID() AS id`);
    const id = Number(idRows[0]?.id || 0);
    if (!id) return { ok: false, detalle: "No se pudo obtener el ID de la tarea creada." };
    await prisma.$executeRawUnsafe(
      `INSERT INTO aud_tareas_asignadas (Tar_Cod, Per_Cod, Tas_Fecha_Asignacion, Tas_Est)
       VALUES (?, ?, NOW(), 'A')`,
      id,
      asignadoId
    );
    return { ok: true, id, detalle: `Tarea #${id} creada y asignada.` };
  } catch (err) {
    return {
      ok: false,
      detalle: err instanceof Error ? err.message : "Error creando tarea en MySQL.",
    };
  }
}

async function reply(cfg: GestionWhatsappConfig, chatId: string, text: string) {
  await sendGestionWhatsappMessage(cfg, chatId, "Bot Gestión", text);
}

export async function handleGestionWhatsappBotMessage(opts: {
  cfg: GestionWhatsappConfig;
  chatId: string;
  rawText: string;
  dbDis?: string | null;
}): Promise<{ ok: boolean; handled: boolean; detalle?: string }> {
  const { cfg, chatId, rawText } = opts;
  const db = whatsappDbDis(opts.dbDis);
  const text = String(rawText || "").trim();
  if (!text) return { ok: true, handled: false, detalle: "empty" };
  if (!cfg.habilitado || cfg.botActivo === false) {
    return { ok: true, handled: false, detalle: "bot_off" };
  }

  const norm = text.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
  const state = getActiveState(chatId);

  // Activadores menú
  if (/^(bot|\/bot|menu|menú|hola bot)\b/.test(norm) || norm === "0") {
    const consulta = norm.match(/\b(?:bot\s+)?consulta\s+(\d+)\b/) || norm.match(/\btarea\s+(\d+)\b/);
    if (consulta) {
      const id = Number(consulta[1]);
      await reply(cfg, chatId, await consultarTarea(db, id));
      return { ok: true, handled: true };
    }
    if (/\bregistrar\b/.test(norm)) {
      const workers = await listarColaboradores(db);
      if (!workers.length) {
        await reply(cfg, chatId, "No hay colaboradores con ExaMonitor para asignar.");
        return { ok: true, handled: true };
      }
      setState(chatId, {
        step: "CREATE_TASK_ASSIGNEE",
        expiresAt: Date.now() + MENU_TTL_MS,
        workers,
        draft: {},
      });
      const lista = workers.map((w, i) => `${i + 1}. ${w.nombre}`).join("\n");
      await reply(cfg, chatId, `📝 *Registrar tarea*\nElige colaborador:\n${lista}`);
      return { ok: true, handled: true };
    }
    setState(chatId, { step: "MAIN_MENU", expiresAt: Date.now() + MENU_TTL_MS });
    await reply(cfg, chatId, buildMenuPrincipal());
    return { ok: true, handled: true };
  }

  if (!state) return { ok: true, handled: false, detalle: "no_session" };

  // Flujos wizard
  if (state.step === "CREATE_TASK_ASSIGNEE") {
    const n = Number(text.replace(/\D/g, ""));
    const pick = Number.isFinite(n) && n >= 1 && n <= state.workers.length ? state.workers[n - 1] : null;
    if (!pick) {
      await reply(cfg, chatId, "Elige un número de la lista de colaboradores.");
      return { ok: true, handled: true };
    }
    setState(chatId, {
      step: "CREATE_TASK_TITLE",
      expiresAt: Date.now() + MENU_TTL_MS,
      draft: { asignadoId: pick.id, asignadoNombre: pick.nombre },
    });
    await reply(cfg, chatId, `Asignado: *${pick.nombre}*\nAhora escribe el *título* de la tarea:`);
    return { ok: true, handled: true };
  }

  if (state.step === "CREATE_TASK_TITLE") {
    const created = await crearTareaRapida(db, text, state.draft.asignadoId || 0);
    setState(chatId, { step: "MAIN_MENU", expiresAt: Date.now() + MENU_TTL_MS });
    if (!created.ok) {
      await reply(cfg, chatId, `❌ ${created.detalle}`);
      return { ok: true, handled: true };
    }
    await reply(
      cfg,
      chatId,
      `✅ *Tarea #${created.id} creada*\n` +
        `Asignada a: *${state.draft.asignadoNombre}*\n` +
        `Título: ${text.slice(0, 120)}\n\n` +
        `_Escribe *bot* para volver al menú._`
    );
    return { ok: true, handled: true };
  }

  if (state.step === "PICK_WORKER") {
    const n = Number(text.replace(/\D/g, ""));
    const pick = Number.isFinite(n) && n >= 1 && n <= state.workers.length ? state.workers[n - 1] : null;
    if (!pick) {
      await reply(cfg, chatId, "Elige un número de la lista.");
      return { ok: true, handled: true };
    }
    const equipo = await listarPresencia(db);
    const w = equipo.find((e) => e.Per_Cod === pick.id);
    setState(chatId, { step: "MAIN_MENU", expiresAt: Date.now() + MENU_TTL_MS });
    if (!w) {
      await reply(cfg, chatId, `No hay datos de presencia para ${pick.nombre}.`);
      return { ok: true, handled: true };
    }
    const online = esOnline(w.Mon_Ultima_Conexion);
    await reply(
      cfg,
      chatId,
      `👤 *${w.Nombre.trim()}*\n` +
        `Estado: ${online ? "🟢 En línea" : "⚪ Sin señal"}\n` +
        `Última: ${
          w.Mon_Ultima_Conexion
            ? fmtFechaHoraZona(
                w.Mon_Ultima_Conexion instanceof Date
                  ? w.Mon_Ultima_Conexion
                  : new Date(w.Mon_Ultima_Conexion)
              )
            : "—"
        }\n` +
        `Ventana: ${String(w.Mon_Ventana_Activa || "—").slice(0, 80)}\n` +
        `Tarea: ${w.Tar_Cod ? `#${w.Tar_Cod} ${String(w.Tar_Titulo || "").slice(0, 60)}` : "—"}`
    );
    return { ok: true, handled: true };
  }

  if (state.step === "QUERY_TASK_PICK") {
    const id = Number(text.replace(/\D/g, ""));
    setState(chatId, { step: "MAIN_MENU", expiresAt: Date.now() + MENU_TTL_MS });
    if (!id) {
      await reply(cfg, chatId, "Indica el número de tarea (ej. 1430).");
      return { ok: true, handled: true };
    }
    await reply(cfg, chatId, await consultarTarea(db, id));
    return { ok: true, handled: true };
  }

  // Menú principal por número
  if (state.step === "MAIN_MENU") {
    const opt = text.replace(/[^\d]/g, "").slice(0, 1);
    if (opt === "1") {
      await reply(cfg, chatId, buildTextoEstado(await listarPresencia(db)));
      return { ok: true, handled: true };
    }
    if (opt === "2") {
      await reply(cfg, chatId, buildTextoTrabajando(await listarPresencia(db)));
      return { ok: true, handled: true };
    }
    if (opt === "3") {
      const workers = await listarColaboradores(db);
      if (!workers.length) {
        await reply(cfg, chatId, "No hay colaboradores con ExaMonitor.");
        return { ok: true, handled: true };
      }
      setState(chatId, {
        step: "PICK_WORKER",
        expiresAt: Date.now() + MENU_TTL_MS,
        workers,
      });
      await reply(
        cfg,
        chatId,
        `👤 Elige colaborador:\n${workers.map((w, i) => `${i + 1}. ${w.nombre}`).join("\n")}`
      );
      return { ok: true, handled: true };
    }
    if (opt === "4") {
      await reply(cfg, chatId, await buildTicketsAbiertos(db));
      return { ok: true, handled: true };
    }
    if (opt === "5") {
      await reply(cfg, chatId, await buildReportePendientesGestion(db));
      return { ok: true, handled: true };
    }
    if (opt === "6") {
      const workers = await listarColaboradores(db);
      if (!workers.length) {
        await reply(cfg, chatId, "No hay colaboradores con ExaMonitor para asignar.");
        return { ok: true, handled: true };
      }
      setState(chatId, {
        step: "CREATE_TASK_ASSIGNEE",
        expiresAt: Date.now() + MENU_TTL_MS,
        workers,
        draft: {},
      });
      await reply(
        cfg,
        chatId,
        `📝 *Registrar tarea*\nElige colaborador:\n${workers.map((w, i) => `${i + 1}. ${w.nombre}`).join("\n")}`
      );
      return { ok: true, handled: true };
    }
    if (opt === "7") {
      setState(chatId, { step: "QUERY_TASK_PICK", expiresAt: Date.now() + MENU_TTL_MS });
      await reply(cfg, chatId, "Escribe el *ID* de la tarea (ej. 1430):");
      return { ok: true, handled: true };
    }
    await reply(cfg, chatId, buildMenuPrincipal());
    return { ok: true, handled: true };
  }

  return { ok: true, handled: false };
}
