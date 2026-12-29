import assert from "node:assert/strict";
import { it, type TestContext } from "node:test";
import { getPrisma } from "./db";
import { tasksDbDis } from "./empresa";
import { crearTareaDesdeIncidencia } from "./incidencias";
import { situacionDe, tomarIncidencia } from "./incidencias-equipo";

type Inc = { Inc_Cod: number; Inc_Estado: string; Tar_Cod: number | null };

/** Base en memoria con lo justo para reclamar una incidencia. */
function base(t: TestContext, inc: Inc, responsable?: { perCod: number; nombre: string }) {
  const prisma = getPrisma(tasksDbDis()) as unknown as Record<string, unknown>;
  const estado = { tareas: 0, eventos: 0, falla: false };
  const metodos = {
    async $executeRawUnsafe(sql: string, ...p: unknown[]) {
      if (/SET Inc_Estado = 'Tarea creada'\s+WHERE/.test(sql)) {
        if (inc.Tar_Cod || inc.Inc_Estado === "Tarea creada") return 0;
        inc.Inc_Estado = "Tarea creada";
        return 1;
      }
      if (/SET Inc_Estado = 'Tarea creada', Tar_Cod/.test(sql)) { inc.Tar_Cod = p[0] as number; return 1; }
      if (/SET Inc_Estado = \? WHERE/.test(sql)) { inc.Inc_Estado = p[0] as string; return 1; }
      if (sql.includes("INTO aud_tareas\n")) { if (estado.falla) throw new Error("falla"); estado.tareas++; }
      if (sql.includes("INTO aud_incidencias_eventos")) estado.eventos++;
      return 1;
    },
    async $queryRawUnsafe(sql: string) {
      if (sql.includes("FROM aud_incidencias WHERE")) return [{ ...inc, Inc_Titulo: "Error", Inc_Nivel: "Error", Inc_Proyecto: "gestion", Inc_Ocurrencias: 1, Inc_Fingerprint: "x" }];
      if (sql.includes("LAST_INSERT_ID")) return [{ id: 500 }];
      if (sql.includes("FROM aud_tareas t\n     LEFT JOIN")) {
        return [{ Tar_Cod: inc.Tar_Cod, Estado: "Asignado", Per_Cod: responsable?.perCod ?? null, Nombre: responsable?.nombre ?? null }];
      }
      return [{ n: 1, Per_Cod: 7, Tar_Cod: 500 }];
    },
    async $transaction(fn: (tx: unknown) => unknown) { return fn(prisma); },
  };
  const originales = Object.fromEntries(Object.keys(metodos).map((k) => [k, prisma[k]]));
  Object.assign(prisma, metodos);
  t.after(() => Object.assign(prisma, originales));
  return estado;
}

const pedir = (perCod: number) => tomarIncidencia(tasksDbDis(), { incCod: 42, perCod, usuCod: 70, nombre: "Ana" });

it("dos reclamos simultáneos crean una sola tarea", async (t) => {
  const inc: Inc = { Inc_Cod: 42, Inc_Estado: "Nueva", Tar_Cod: null };
  const estado = base(t, inc);
  const r = await Promise.all([1, 2].map(() => crearTareaDesdeIncidencia(tasksDbDis(), { incCod: 42, usuCreador: 70 })));
  assert.deepEqual(r.map((x) => x.already), [false, true]);
  assert.equal(estado.tareas, 1);
  assert.equal(inc.Tar_Cod, 500);
});

it("toma una marcada a mano como Tarea creada pero sin tarea", async (t) => {
  const inc: Inc = { Inc_Cod: 42, Inc_Estado: "Tarea creada", Tar_Cod: null };
  const estado = base(t, inc);
  const r = await crearTareaDesdeIncidencia(tasksDbDis(), { incCod: 42, usuCreador: 70 });
  assert.equal(r.already, false);
  assert.equal(estado.tareas, 1);
  assert.equal(inc.Tar_Cod, 500);
});

it("si falla la tarea, la incidencia vuelve a quedar libre", async (t) => {
  const inc: Inc = { Inc_Cod: 42, Inc_Estado: "En revision", Tar_Cod: null };
  base(t, inc).falla = true;
  await assert.rejects(crearTareaDesdeIncidencia(tasksDbDis(), { incCod: 42 }), /falla/);
  assert.equal(inc.Inc_Estado, "En revision");
});

it("no quita la incidencia a quien ya la tiene ni reabre una resuelta", async (t) => {
  const inc: Inc = { Inc_Cod: 42, Inc_Estado: "Tarea creada", Tar_Cod: 300 };
  const estado = base(t, inc, { perCod: 8, nombre: "Mora Luis" });
  await assert.rejects(pedir(7), /Ya la tiene Mora Luis/);
  assert.deepEqual(await pedir(8), { Tar_Cod: 300, nueva: false });
  inc.Inc_Estado = "Resuelta";
  await assert.rejects(pedir(7), /resuelta/);
  assert.equal(estado.tareas, 0);
});

it("clasifica cada incidencia para la persona", () => {
  const tarea = (estado: string, ...cods: number[]) => ({ Tar_Cod: 1, estado, responsables: cods.map((perCod) => ({ perCod, nombre: "x" })) });
  assert.equal(situacionDe({ Inc_Estado: "Nueva" }, undefined, 7), "libre");
  assert.equal(situacionDe({ Inc_Estado: "Tarea creada" }, tarea("Pendiente"), 7), "libre");
  assert.equal(situacionDe({ Inc_Estado: "Tarea creada" }, tarea("Asignado", 7), 7), "mia");
  assert.equal(situacionDe({ Inc_Estado: "Tarea creada" }, tarea("Asignado", 8), 7), "tomada");
  assert.equal(situacionDe({ Inc_Estado: "Tarea creada" }, tarea("Finalizada", 7), 7), "cerrada");
  assert.equal(situacionDe({ Inc_Estado: "Ignorada" }, undefined, 7), "cerrada");
});
