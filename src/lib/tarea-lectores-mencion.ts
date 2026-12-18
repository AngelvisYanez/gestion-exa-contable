import type { Prisma } from "@prisma/client";
import { getPrisma } from "./db";

const tablas = new Map<string, Promise<void>>();

export function asegurarLectoresMencion(db: string) {
  let lista = tablas.get(db);
  if (!lista) {
    lista = getPrisma(db).$executeRawUnsafe(`
      CREATE TABLE IF NOT EXISTS aud_tareas_menciones (
        Tar_Cod INT NOT NULL,
        Usu_Cod INT NOT NULL,
        Ava_Cod INT NOT NULL DEFAULT 0,
        PRIMARY KEY (Tar_Cod, Ava_Cod, Usu_Cod),
        KEY ix_tarea_mencion_usuario (Tar_Cod, Usu_Cod)
      ) ENGINE=InnoDB
    `).then(() => undefined).catch((error) => {
      tablas.delete(db);
      throw error;
    });
    tablas.set(db, lista);
  }
  return lista;
}

export async function agregarLectoresMencion(
  tx: Prisma.TransactionClient, tarCod: number, usuarios: number[], avaCod = 0
) {
  if (!usuarios.length) return;
  await tx.$executeRawUnsafe(
    `INSERT INTO aud_tareas_menciones (Tar_Cod, Ava_Cod, Usu_Cod)
     VALUES ${usuarios.map(() => "(?, ?, ?)").join(", ")}
     ON DUPLICATE KEY UPDATE Usu_Cod = VALUES(Usu_Cod)`,
    ...usuarios.flatMap((usuCod) => [tarCod, avaCod, usuCod])
  );
}

export async function reemplazarLectoresDescripcion(
  tx: Prisma.TransactionClient, tarCod: number, usuarios: number[]
) {
  await tx.$executeRawUnsafe("DELETE FROM aud_tareas_menciones WHERE Tar_Cod = ? AND Ava_Cod = 0", tarCod);
  await agregarLectoresMencion(tx, tarCod, usuarios);
}

export async function puedeLeerPorMencion(db: string, tarCod: number, usuCod: number) {
  if (!usuCod) return false;
  await asegurarLectoresMencion(db);
  const [acceso] = await getPrisma(db).$queryRawUnsafe<Array<{ autorizado: number }>>(
    `SELECT 1 AS autorizado
     FROM aud_tareas_menciones m
     INNER JOIN aud_panel_usuarios p ON p.Usu_Cod = m.Usu_Cod AND p.Pan_Est = 'A'
     INNER JOIN usuarios u ON u.Usu_Cod = m.Usu_Cod AND u.Usu_Est = 'A'
     LEFT JOIN aud_tareas_avances a ON a.Ava_Cod = m.Ava_Cod AND a.Tar_Cod = m.Tar_Cod AND a.Ava_Est = 'A'
     WHERE m.Tar_Cod = ? AND m.Usu_Cod = ? AND (m.Ava_Cod = 0 OR a.Ava_Cod IS NOT NULL)
     LIMIT 1`,
    tarCod, usuCod
  );
  return !!acceso;
}
