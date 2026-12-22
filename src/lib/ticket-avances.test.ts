import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import type { PrismaClient } from "@prisma/client";
import { TicketAvanceError, estadoTrasAvance, registrarAvanceTicketConPrisma } from "./ticket-avances";
import { saveEvidenciaBytes } from "./captures";
import { copiarEvidenciaTicketExa, resolveTicketAdjuntoFile } from "./ticket-adjuntos";
import { ticketAsTarea, type Ticket } from "./ticket-view";
import { parseAsignadosTicket } from "./monitoreo-asignacion";

function base(partial: Partial<Ticket> = {}): Ticket {
  return {
    Tic_Cod: 1,
    Tic_Titulo: "t",
    Tic_Descripcion: null,
    Tic_Prioridad: "Media",
    Tic_Estado: "Asignado",
    Tic_Estado_Cod: "2",
    Tic_Origen: "panel",
    Per_Cod_Asignado: 1,
    Asignado_Nombre: "Ana",
    Asignado_Usu_Cod: 4,
    Tar_Cod: null,
    Emp_Cod: 1,
    Emp_Nom: null,
    Usu_Creador: null,
    Creador_Nombre: null,
    Tic_Fecha_Llegada: "2026-10-01T12:00:00.000Z",
    Tic_Fecha_Asignacion: "2026-10-08T12:00:00.000Z",
    Tic_Tel: null,
    Tic_Obs: null,
    Enviado_Por: null,
    Proceso: null,
    Evidencias: [],
    ...partial,
  };
}

describe("cierre del ticket por avance", () => {
  it("100% cierra y un porcentaje menor no", () => {
    assert.equal(estadoTrasAvance(100), "Cerrado");
    assert.equal(estadoTrasAvance(40), "En Proceso");
    assert.equal(estadoTrasAvance(0), null);
  });

  it("el porcentaje vigente no se inventa por el estado", () => {
    const asignado = ticketAsTarea(base({ Ava_Porcentaje: 25, Fecha_Asignacion: "2026-10-06T15:00:00.000Z" }));
    assert.equal(asignado.Ava_Porcentaje, 25);
    assert.equal(asignado.Fecha_Asignacion, "2026-10-06T15:00:00.000Z");
    assert.notEqual(asignado.Fecha_Asignacion, asignado.Tar_Fecha_Culminacion);

    const sinAvance = ticketAsTarea(base({ Ava_Porcentaje: null }));
    assert.equal(sinAvance.Ava_Porcentaje, 0);

    const cerrado = ticketAsTarea(base({ Tic_Estado: "Cerrado", Ava_Porcentaje: null }));
    assert.equal(cerrado.Ava_Porcentaje, 100);
  });

  it("cada registro de asignacion multiple trae quien lo hizo", () => {
    const varias = parseAsignadosTicket("4,7", 0);
    assert.deepEqual(varias, [{ usuCod: 4 }, { usuCod: 7 }]);
    const compacto = parseAsignadosTicket('[{"Usu_Cod":9,"Per_Cod":3}]', 0);
    assert.deepEqual(compacto, [{ usuCod: 9, perCod: 3 }]);
  });

  it("registra avances parciales y cierra una sola vez al 100%", async () => {
    const ticket = { estado: "2", cierres: 0, avances: [] as number[] };
    const tx = {
      $queryRawUnsafe: async () => [{ Tic_Est: ticket.estado }],
      $executeRawUnsafe: async (sql: string, ...params: unknown[]) => {
        if (sql.includes("INSERT INTO aud_ticket_avances")) {
          ticket.avances.push(Number(params[4]));
          return 1;
        }
        if (sql.includes("Tic_Fec_Ter = NOW()")) {
          ticket.estado = "3";
          ticket.cierres++;
          return 1;
        }
        if (sql.includes("Tic_Est = '1'")) {
          ticket.estado = "1";
          return 1;
        }
        throw new Error(`SQL inesperado: ${sql}`);
      },
    };
    const prisma = { $transaction: async (fn: (client: typeof tx) => Promise<unknown>) => fn(tx) } as unknown as PrismaClient;
    const input = { ticCod: 7, porcentaje: 40, descripcion: "Avance parcial" };

    const parcial = await registrarAvanceTicketConPrisma(prisma, input);
    assert.equal(parcial.estado, "En Proceso");
    assert.equal(parcial.resueltoAhora, false);
    assert.equal(ticket.estado, "1");
    assert.equal(ticket.cierres, 0);

    const completo = await registrarAvanceTicketConPrisma(prisma, { ...input, porcentaje: 100 });
    assert.equal(completo.estado, "Cerrado");
    assert.equal(completo.resueltoAhora, true);
    assert.equal(ticket.estado, "3");
    assert.equal(ticket.cierres, 1);
    assert.deepEqual(ticket.avances, [40, 100]);

    await assert.rejects(
      registrarAvanceTicketConPrisma(prisma, { ...input, porcentaje: 100 }),
      (error: unknown) => error instanceof TicketAvanceError && error.status === 409
    );
    await assert.rejects(
      registrarAvanceTicketConPrisma(prisma, input),
      (error: unknown) => error instanceof TicketAvanceError && error.status === 409
    );
    assert.equal(ticket.cierres, 1);
    assert.deepEqual(ticket.avances, [40, 100]);
  });

  it("rechaza porcentajes decimales antes de iniciar una transacción", async () => {
    let transactions = 0;
    const prisma = { $transaction: async () => { transactions++; } } as unknown as PrismaClient;
    await assert.rejects(
      registrarAvanceTicketConPrisma(prisma, { ticCod: 7, porcentaje: 99.5, descripcion: "Casi terminado" }),
      (error: unknown) => error instanceof TicketAvanceError && error.status === 400
    );
    assert.equal(transactions, 0);
  });

  it("asigna al asesor elegido bajo el bloqueo del cierre y registra al encargado como autor", async () => {
    const input = {
      ticCod: 7, porcentaje: 100, descripcion: "Solución", usuCod: 10, perCod: 20,
      asignarAlCerrar: { usuCod: 31, perCod: 41 },
    };
    const escrituras: unknown[][] = [];
    let titular: number | null = null;
    let asignadoAdicional = false;
    const tx = {
      $queryRawUnsafe: async (sql: string) => {
        assert.match(sql, /FOR UPDATE/);
        if (sql.includes("FROM tickets")) return [{ Tic_Est: "0", Emp_Cod: 1, Ase_Cod: titular }];
        if (sql.includes("FROM aud_ticket_asignados")) return asignadoAdicional ? [{ Tia_Cod: 2 }] : [];
        throw new Error(`SQL inesperado: ${sql}`);
      },
      $executeRawUnsafe: async (sql: string, ...params: unknown[]) => {
        const operacion = sql.includes("INSERT INTO aud_ticket_asignados") ? "asignar"
          : sql.includes("INSERT INTO aud_ticket_avances") ? "avanzar"
          : sql.includes("Tic_Fec_Ter = NOW()") ? "cerrar"
          : "inesperada";
        escrituras.push([operacion, ...params]);
        return 1;
      },
    };
    const prisma = { $transaction: async (fn: (client: typeof tx) => Promise<unknown>) => fn(tx) } as unknown as PrismaClient;

    assert.equal((await registrarAvanceTicketConPrisma(prisma, input)).estado, "Cerrado");
    assert.deepEqual(escrituras.splice(0), [
      ["asignar", 7, 31, 41],
      ["avanzar", 7, 10, 20, "Solución", 100],
      ["cerrar", 31, 7],
    ]);

    titular = 25;
    const conflicto = (err: unknown) => err instanceof TicketAvanceError && err.status === 409;
    await assert.rejects(registrarAvanceTicketConPrisma(prisma, input), conflicto);
    titular = null;
    asignadoAdicional = true;
    await assert.rejects(registrarAvanceTicketConPrisma(prisma, input), conflicto);
    await assert.rejects(
      registrarAvanceTicketConPrisma(prisma, { ...input, porcentaje: 99 }),
      (err: unknown) => err instanceof TicketAvanceError && err.status === 400
    );
    assert.deepEqual(escrituras, []);
  });
});

it("copia evidencias al sistema de origen aunque se repita el numero de ticket", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "exa-ticket-"));
  const ofsercont = path.join(root, "ofsercont");
  const relavera = path.join(root, "relavera");
  const settings = {
    CAPTURES_DIR: path.join(root, "gestion"),
    EXA_OFSERCONT_TICKETS_DIR: ofsercont,
    EXA_RELAVERA_TICKETS_DIR: relavera,
  };
  const previous = Object.keys(settings).map((key) => [key, process.env[key]] as const);
  try {
    Object.assign(process.env, settings);
    await Promise.all([fs.mkdir(ofsercont), fs.mkdir(relavera)]);
    const origen = saveEvidenciaBytes(7, "archivo.txt", Buffer.from("problema"), "tic");
    const solucion = saveEvidenciaBytes(7, "archivo.txt", Buffer.from("solucion"), "tic");
    assert.notEqual(origen, solucion);

    const pro = await copiarEvidenciaTicketExa("servicios", 7, 12, [origen], "problema");
    const sol = await copiarEvidenciaTicketExa("relavera", 7, 12, [solucion], "solucion");
    assert.ok(pro && sol);
    assert.match(pro, /^\.\.\/tickets\/12\//);
    assert.match(sol, /^\.\.\/ticketsSolucionados\/12\//);
    assert.equal(resolveTicketAdjuntoFile(pro, "relavera"), null);
    assert.equal(resolveTicketAdjuntoFile(sol, "servicios"), null);
    assert.equal(await fs.readFile(resolveTicketAdjuntoFile(pro, "servicios")!, "utf8"), "problema");
    assert.equal(await fs.readFile(resolveTicketAdjuntoFile(sol, "relavera")!, "utf8"), "solucion");
  } finally {
    for (const [key, value] of previous) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    await fs.rm(root, { recursive: true, force: true });
  }
});
