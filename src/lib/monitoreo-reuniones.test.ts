import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { PrismaClient } from "@prisma/client";
import {
  REUNION_MAX_MINUTOS,
  estadoReunion,
  iniciarReunion,
  presenciaVisible,
  reunionActiva,
  reunionVencida,
  reunionesActivas,
  terminarReunion,
} from "./monitoreo-reuniones";

type Fila = { Reu_Cod: number; Per_Cod: number; Reu_Inicio: Date; Reu_Fin: Date | null; Reu_Origen: string; Reu_Cierre: string | null };

/** Emula solo las consultas que usa el módulo. */
function baseFalsa(nombre: string) {
  const filas: Fila[] = [];
  const prisma = {
    _exaDbKey: nombre,
    async $executeRawUnsafe(sql: string, ...args: unknown[]) {
      if (sql.includes("CREATE TABLE")) return 0;
      if (sql.includes("INSERT INTO aud_monitoreo_reuniones")) {
        filas.push({ Reu_Cod: filas.length + 1, Per_Cod: args[0] as number, Reu_Inicio: args[1] as Date, Reu_Fin: null, Reu_Origen: args[2] as string, Reu_Cierre: null });
        return 1;
      }
      if (sql.includes("Reu_Cierre = 'auto'")) {
        const corte = (args[0] as Date).getTime();
        let n = 0;
        for (const f of filas) {
          if (!f.Reu_Fin && f.Reu_Inicio.getTime() <= corte) {
            f.Reu_Fin = new Date(f.Reu_Inicio.getTime() + REUNION_MAX_MINUTOS * 60_000);
            f.Reu_Cierre = "auto";
            n++;
          }
        }
        return n;
      }
      if (sql.includes("SET Reu_Fin = ?")) {
        let n = 0;
        for (const f of filas) {
          if (f.Per_Cod === args[2] && !f.Reu_Fin) {
            f.Reu_Fin = args[0] as Date;
            f.Reu_Cierre = args[1] as string;
            n++;
          }
        }
        return n;
      }
      throw new Error(`SQL no esperado: ${sql}`);
    },
    async $queryRawUnsafe(_sql: string, ...ids: unknown[]) {
      return filas
        .filter((f) => !f.Reu_Fin && (!ids.length || ids.includes(f.Per_Cod)))
        .sort((a, b) => a.Reu_Inicio.getTime() - b.Reu_Inicio.getTime());
    },
  };
  return { prisma: prisma as unknown as PrismaClient, filas };
}

const T0 = new Date("2026-12-07T15:00:00Z");
const min = (n: number) => new Date(T0.getTime() + n * 60_000);

describe("reuniones de monitoreo", () => {
  it("inicia una reunión y no abre otra si ya hay una en curso", async () => {
    const { prisma, filas } = baseFalsa("reu-1");
    const a = await iniciarReunion(prisma, 7, "examonitor", T0);
    const b = await iniciarReunion(prisma, 7, "gestion", min(5));
    assert.equal(filas.length, 1);
    assert.equal(a.Reu_Cod, b.Reu_Cod);
    assert.equal(b.Reu_Origen, "examonitor");
  });

  it("terminar cierra la reunión y vuelve a dejar el monitoreo activo", async () => {
    const { prisma, filas } = baseFalsa("reu-2");
    await iniciarReunion(prisma, 7, "gestion", T0);
    assert.equal(await terminarReunion(prisma, 7, "examonitor", min(20)), 1);
    assert.equal(filas[0].Reu_Cierre, "examonitor");
    assert.equal(await reunionActiva(prisma, 7, min(21)), null);
    assert.equal(await terminarReunion(prisma, 7, "gestion", min(22)), 0);
  });

  it("termina sola a las 3 horas", async () => {
    const { prisma, filas } = baseFalsa("reu-3");
    await iniciarReunion(prisma, 7, "gestion", T0);
    assert.ok(await reunionActiva(prisma, 7, min(REUNION_MAX_MINUTOS - 1)));
    assert.equal(await reunionActiva(prisma, 7, min(REUNION_MAX_MINUTOS)), null);
    assert.equal(filas[0].Reu_Cierre, "auto");
    assert.equal(filas[0].Reu_Fin?.getTime(), min(REUNION_MAX_MINUTOS).getTime());
    assert.equal(reunionVencida(T0, min(REUNION_MAX_MINUTOS)), true);
  });

  it("solo afecta a la persona indicada", async () => {
    const { prisma } = baseFalsa("reu-4");
    await iniciarReunion(prisma, 7, "gestion", T0);
    await iniciarReunion(prisma, 8, "examonitor", min(1));
    await terminarReunion(prisma, 7, "gestion", min(2));
    const activas = await reunionesActivas(prisma, [7, 8, 9], min(3));
    assert.deepEqual([...activas.keys()], [8]);
    assert.equal((await reunionesActivas(prisma, [], min(3))).size, 0);
  });

  it("en reunión no conserva la ventana ni el programa", () => {
    const p = { perCod: 7, ventana: "Banco", proceso: "chrome.exe", esIde: 1 };
    assert.deepEqual(presenciaVisible(p, true), { perCod: 7, ventana: "", proceso: "", esIde: 0 });
    assert.equal(presenciaVisible(p, false), p);
  });

  it("describe el estado para ExaMonitor y Gestión", () => {
    assert.deepEqual(estadoReunion(null), {
      Mon_En_Reunion: 0, Reu_Inicio: null, Reu_Vence: null, Reu_Max_Minutos: REUNION_MAX_MINUTOS,
    });
    const e = estadoReunion({ Reu_Inicio: T0 });
    assert.equal(e.Mon_En_Reunion, 1);
    assert.equal(e.Reu_Inicio, T0.toISOString());
    assert.equal(e.Reu_Vence, min(REUNION_MAX_MINUTOS).toISOString());
  });
});
