import type { PrismaClient } from "@prisma/client";
import { getPrisma, sanitizeDbDis } from "@/lib/db";
import { tasksDbDis } from "@/lib/empresa";
import {
  DEFAULT_GESTION_WA_CONFIG,
  parseGestionWhatsappConfig,
  type GestionWhatsappConfig,
} from "./gestion-whatsapp";

const CREATE_SQL = `
CREATE TABLE IF NOT EXISTS aud_dev_whatsapp_config (
  Cfg_Cod INT NOT NULL PRIMARY KEY DEFAULT 1,
  Cfg_Json MEDIUMTEXT NOT NULL,
  Cfg_Actualizado DATETIME NULL DEFAULT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
`;

const schemaReady = new Set<string>();
const schemaInflight = new Map<string, Promise<void>>();

async function ensureSchema(prisma: PrismaClient): Promise<void> {
  const key = `${(prisma as { _exaDbKey?: string })._exaDbKey || "default"}:wa-v1`;
  if (schemaReady.has(key)) return;
  const pending = schemaInflight.get(key);
  if (pending) return pending;
  const job = (async () => {
    await prisma.$executeRawUnsafe(CREATE_SQL);
    await prisma.$executeRawUnsafe(
      `INSERT INTO aud_dev_whatsapp_config (Cfg_Cod, Cfg_Json)
       SELECT 1, ?
       FROM DUAL
       WHERE NOT EXISTS (SELECT 1 FROM aud_dev_whatsapp_config WHERE Cfg_Cod = 1)`,
      JSON.stringify(DEFAULT_GESTION_WA_CONFIG)
    );
    schemaReady.add(key);
  })().finally(() => schemaInflight.delete(key));
  schemaInflight.set(key, job);
  return job;
}

export function whatsappDbDis(override?: string | null): string {
  return sanitizeDbDis(override || tasksDbDis());
}

export async function getGestionWhatsappConfig(
  dbDis?: string | null
): Promise<GestionWhatsappConfig> {
  const db = whatsappDbDis(dbDis);
  const prisma = getPrisma(db);
  await ensureSchema(prisma);
  const rows = await prisma.$queryRawUnsafe<Array<{ Cfg_Json: string | null }>>(
    `SELECT Cfg_Json FROM aud_dev_whatsapp_config WHERE Cfg_Cod = 1 LIMIT 1`
  );
  const raw = rows[0]?.Cfg_Json;
  if (!raw) return { ...DEFAULT_GESTION_WA_CONFIG };
  try {
    return parseGestionWhatsappConfig(JSON.parse(raw));
  } catch {
    return { ...DEFAULT_GESTION_WA_CONFIG };
  }
}

export async function setGestionWhatsappConfig(
  dbDis: string | null | undefined,
  patch: Partial<GestionWhatsappConfig>
): Promise<GestionWhatsappConfig> {
  const db = whatsappDbDis(dbDis);
  const prisma = getPrisma(db);
  await ensureSchema(prisma);
  const current = await getGestionWhatsappConfig(db);
  const next = parseGestionWhatsappConfig({ ...current, ...patch });
  await prisma.$executeRawUnsafe(
    `UPDATE aud_dev_whatsapp_config
     SET Cfg_Json = ?, Cfg_Actualizado = NOW()
     WHERE Cfg_Cod = 1`,
    JSON.stringify(next)
  );
  return next;
}

/** Vista segura para UI (oculta apiKey completa). */
export function maskGestionWhatsappConfig(cfg: GestionWhatsappConfig) {
  return {
    ...cfg,
    apiKey: cfg.apiKey ? "••••••••" : "",
    hasApiKey: Boolean(cfg.apiKey || process.env.WAHA_API_KEY),
  };
}
