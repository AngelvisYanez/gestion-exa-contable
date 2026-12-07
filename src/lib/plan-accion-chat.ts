import { getPrisma } from "@/lib/db";

export type PlanProject = "relavera" | "ofsercont";
export type PlanMode = "plan" | "agent";
export type PlanChatRole = "user" | "cursor";

export type PlanChatMessage = {
  id: number;
  project: PlanProject;
  role: PlanChatRole;
  mode?: PlanMode;
  text: string;
  prUrl?: string;
  agentId?: string;
  runId?: string;
  authorName?: string;
  createdAt: string;
};

type DbRow = {
  Chat_Cod: number;
  Chat_Proyecto: string;
  Usu_Cod: number;
  Usu_Nombre: string | null;
  Chat_Rol: string;
  Chat_Modo: string | null;
  Chat_Texto: string;
  Chat_Pr_Url: string | null;
  Chat_Agent_Id: string | null;
  Chat_Run_Id: string | null;
  Chat_Creado: Date | string;
};

const DB = "exa";
let ready: Promise<void> | null = null;

async function ensureTable() {
  if (!ready) {
    ready = (async () => {
      const prisma = getPrisma(DB);
      await prisma.$executeRawUnsafe(`
        CREATE TABLE IF NOT EXISTS aud_plan_accion_chat (
          Chat_Cod INT NOT NULL AUTO_INCREMENT,
          Chat_Proyecto VARCHAR(40) NOT NULL,
          Usu_Cod INT NOT NULL,
          Usu_Nombre VARCHAR(120) NULL,
          Chat_Rol VARCHAR(20) NOT NULL,
          Chat_Modo VARCHAR(20) NULL,
          Chat_Texto MEDIUMTEXT NOT NULL,
          Chat_Pr_Url VARCHAR(500) NULL,
          Chat_Agent_Id VARCHAR(80) NULL,
          Chat_Run_Id VARCHAR(80) NULL,
          Chat_Creado DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
          PRIMARY KEY (Chat_Cod),
          KEY idx_plan_chat_proy (Chat_Proyecto, Chat_Cod),
          UNIQUE KEY uq_plan_chat_run_rol (Chat_Run_Id, Chat_Rol)
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
      `);
    })().catch((err) => {
      ready = null;
      throw err;
    });
  }
  await ready;
}

function iso(d: Date | string | null | undefined) {
  if (!d) return "";
  const x = d instanceof Date ? d : new Date(d);
  if (Number.isNaN(x.getTime())) return String(d);
  return x.toISOString();
}

function mapRow(row: DbRow): PlanChatMessage {
  return {
    id: Number(row.Chat_Cod),
    project: row.Chat_Proyecto as PlanProject,
    role: row.Chat_Rol === "cursor" ? "cursor" : "user",
    mode: row.Chat_Modo === "agent" || row.Chat_Modo === "plan" ? row.Chat_Modo : undefined,
    text: row.Chat_Texto || "",
    prUrl: row.Chat_Pr_Url || undefined,
    agentId: row.Chat_Agent_Id || undefined,
    runId: row.Chat_Run_Id || undefined,
    authorName: row.Usu_Nombre || undefined,
    createdAt: iso(row.Chat_Creado),
  };
}

export async function listPlanChatMessages(project: PlanProject, limit = 100): Promise<PlanChatMessage[]> {
  await ensureTable();
  const take = Math.max(1, Math.min(200, limit));
  const rows = await getPrisma(DB).$queryRawUnsafe<DbRow[]>(
    `SELECT Chat_Cod, Chat_Proyecto, Usu_Cod, Usu_Nombre, Chat_Rol, Chat_Modo, Chat_Texto,
            Chat_Pr_Url, Chat_Agent_Id, Chat_Run_Id, Chat_Creado
     FROM aud_plan_accion_chat
     WHERE Chat_Proyecto = ?
     ORDER BY Chat_Cod DESC
     LIMIT ${take}`,
    project
  );
  return rows.reverse().map(mapRow);
}

export async function addPlanChatMessage(input: {
  project: PlanProject;
  usuCod: number;
  authorName?: string;
  role: PlanChatRole;
  mode?: PlanMode;
  text: string;
  prUrl?: string | null;
  agentId?: string | null;
  runId?: string | null;
}) {
  await ensureTable();
  const text = String(input.text || "").slice(0, 30000);
  if (!text) return;
  try {
    await getPrisma(DB).$executeRawUnsafe(
      `INSERT INTO aud_plan_accion_chat
        (Chat_Proyecto, Usu_Cod, Usu_Nombre, Chat_Rol, Chat_Modo, Chat_Texto, Chat_Pr_Url, Chat_Agent_Id, Chat_Run_Id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      input.project,
      input.usuCod,
      (input.authorName || "").slice(0, 120) || null,
      input.role,
      input.mode || null,
      text,
      input.prUrl || null,
      input.agentId || null,
      input.runId || null
    );
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (/Duplicate|ER_DUP_ENTRY/i.test(msg)) return;
    throw err;
  }
}

export async function latestPlanThread(project: PlanProject, usuCod: number) {
  await ensureTable();
  const rows = await getPrisma(DB).$queryRawUnsafe<Array<{ Chat_Agent_Id: string | null; Chat_Run_Id: string | null }>>(
    `SELECT Chat_Agent_Id, Chat_Run_Id
     FROM aud_plan_accion_chat
     WHERE Chat_Proyecto = ? AND Usu_Cod = ? AND Chat_Agent_Id IS NOT NULL AND Chat_Agent_Id <> ''
     ORDER BY Chat_Cod DESC
     LIMIT 1`,
    project,
    usuCod
  );
  const row = rows[0];
  if (!row?.Chat_Agent_Id) return null;
  return { agentId: row.Chat_Agent_Id, runId: row.Chat_Run_Id || "" };
}
