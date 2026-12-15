import assert from "node:assert/strict";
import { test } from "node:test";
import type { PrismaClient } from "@prisma/client";
import { NextRequest } from "next/server";
import { POST } from "@/app/api/whatsapp/cron/route";
import { tasksEmpCod } from "@/lib/empresa";
import type { EmpresaUsuario } from "@/lib/panel-usuarios";
import { despacharPartesRendimiento } from "./envio-rendimiento-diario";
import { parseGestionWhatsappConfig, sendGestionWhatsappMessage, WAHA_TEXT_LIMIT } from "./gestion-whatsapp";
import {
  agruparTelefonosEncargados, cargarRendimientoDiario, diasRendimiento, formatearRendimientoDiario, horarioRendimiento,
} from "./reporte-rendimiento-diario";

test("usa el día de Ecuador y compara dos fechas completas al cambiar de mes o año", () => {
  assert.deepEqual(horarioRendimiento(new Date("2027-01-01T04:59:59Z")), { fecha: "2026-12-31", hora: "23:59" });
  assert.deepEqual(horarioRendimiento(new Date("2027-01-01T05:00:00Z")), { fecha: "2027-01-01", hora: "00:00" });
  assert.equal(horarioRendimiento(new Date("2027-01-01T13:00:00Z")).hora, "08:00");
  assert.deepEqual(diasRendimiento("2027-01-01"), { anterior: "2026-12-30", reciente: "2026-12-31" });
  assert.deepEqual(diasRendimiento("2028-03-01"), { anterior: "2028-02-28", reciente: "2028-02-29" });
});

test("conserva el reporte apagado en configuraciones existentes y valida el horario nuevo", () => {
  assert.equal(parseGestionWhatsappConfig({ habilitado: true }).reporteRendimientoActivo, false);
  assert.equal(parseGestionWhatsappConfig({ reporteRendimientoHora: "24:99" }).reporteRendimientoHora, "08:00");
  assert.equal(parseGestionWhatsappConfig({ reporteRendimientoHora: "06:30" }).reporteRendimientoHora, "06:30");
});

test("normaliza y deduplica teléfonos, prueba el alternativo y descarta identificadores de grupo", () => {
  const resultado = agruparTelefonosEncargados([
    { celular: "0991234567", telefono: null },
    { celular: "+593 99 123 4567", telefono: null },
    { celular: "1234567890123@g.us", telefono: "0987654321" },
    { celular: "1234567890123@g.us", telefono: null },
  ]);
  assert.deepEqual(resultado, { destinos: ["593991234567", "593987654321"], sinTelefono: 1 });
});

test("incluye todos los desarrolladores y conserva bloques completos dentro del límite", () => {
  const personas = Array.from({ length: 100 }, (_, i) => ({
    nombre: `Desarrollador ${i}`,
    avances: i ? { anterior: 1, reciente: 3 } : { anterior: 0, reciente: 0 },
    finalizadas: i ? { anterior: 2, reciente: 1 } : { anterior: 0, reciente: 0 },
  }));
  const partes = formatearRendimientoDiario(diasRendimiento("2027-01-01"), personas);
  assert.ok(partes.length > 1);
  for (const [indice, parte] of partes.entries()) {
    assert.ok(parte.length <= WAHA_TEXT_LIMIT);
    assert.ok(parte.endsWith(`Parte ${indice + 1}/${partes.length}`));
  }
  for (const [i, persona] of personas.entries()) {
    const avances = i ? "1 → 3 (+2)" : "0 → 0 (0)";
    const finalizadas = i ? "2 → 1 (-1)" : "0 → 0 (0)";
    const bloque = `*${persona.nombre}*\nAvances registrados: ${avances}\nTareas asignadas finalizadas: ${finalizadas}`;
    assert.equal(partes.filter((parte) => parte.includes(bloque)).length, 1);
  }
});

test("consulta por autor y asignación con los cortes correctos y muestra solo desarrolladores activos", async () => {
  const emp = tasksEmpCod();
  const prisma = {
    async $queryRawUnsafe(sql: string, ...args: unknown[]) {
      if (sql.includes("aud_tareas_avances")) {
        assert.match(sql, /GROUP BY av\.Usu_Cod/);
        assert.deepEqual(args, ["2026-12-31 05:00:00", "2026-12-31 05:00:00", emp, "2026-12-30 05:00:00", "2027-01-01 05:00:00"]);
        return [{ codigo: 1, anterior: BigInt(1), reciente: BigInt(3) }];
      }
      assert.match(sql, /COUNT\(DISTINCT CASE/);
      assert.deepEqual(args, ["2026-12-31", "2026-12-31", emp, "2026-12-30", "2027-01-01"]);
      return [{ codigo: 91, anterior: BigInt(0), reciente: BigInt(1) }, { codigo: 92, anterior: BigInt(0), reciente: BigInt(1) }];
    },
  } as unknown as PrismaClient;
  const usuario = (codigo: number, nombre: string, rol: EmpresaUsuario["Pan_Rol"], activo = true): EmpresaUsuario => ({
    Usu_Cod: codigo, Prs_Cod: codigo, Per_Cod: 90 + codigo, Nombre: nombre, Cedula: "", Sucursal: "",
    enPanel: activo, Pan_Est: activo ? "A" : "I", Pan_Rol: rol,
  });
  const [mensaje] = await cargarRendimientoDiario(prisma, [
    usuario(1, "Autora", "developer"), usuario(2, "Coasignado", "developer"), usuario(3, "Inactivo", "developer", false),
    usuario(4, "Encargado", "manager"), usuario(5, "Sin actividad", "developer"),
  ], "2027-01-01");
  assert.match(mensaje, /Autora\*\nAvances registrados: 1 → 3 \(\+2\)\nTareas asignadas finalizadas: 0 → 1 \(\+1\)/);
  assert.match(mensaje, /Coasignado\*\nAvances registrados: 0 → 0 \(0\)\nTareas asignadas finalizadas: 0 → 1 \(\+1\)/);
  assert.match(mensaje, /Sin actividad\*\nAvances registrados: 0 → 0 \(0\)\nTareas asignadas finalizadas: 0 → 0 \(0\)/);
  assert.doesNotMatch(mensaje, /Encargado|Inactivo/);
});

function registroPrueba() {
  type Estado = "reservado" | "enviado" | "rechazado" | "incierto";
  const estados = new Map<string, Estado>();
  return {
    async reservar(destino: string, parte: number): Promise<Estado | "adquirido"> {
      const clave = `${destino}/${parte}`;
      const estado = estados.get(clave);
      if (estado && estado !== "rechazado") return estado;
      estados.set(clave, "reservado");
      return "adquirido";
    },
    async finalizar(destino: string, parte: number, estado: Estado) {
      estados.set(`${destino}/${parte}`, estado);
    },
  };
}

test("reintenta solo las partes rechazadas y sigue con los otros encargados", async () => {
  const registro = registroPrueba();
  const destinos = ["uno", "dos"];
  const partes = ["1", "2", "3"];
  const inicial = await despacharPartesRendimiento(destinos, partes, registro, async (destino, parte) => (
    destino === "uno" && parte === "2" ? { ok: false, reintentable: true } : { ok: true }
  ), () => true);
  assert.equal(inicial.enviados, 4);
  assert.equal(inicial.rechazados, 1);

  const siguientes: string[] = [];
  const reintento = await despacharPartesRendimiento(destinos, partes, registro, async (destino, parte) => {
    siguientes.push(`${destino}/${parte}`);
    return { ok: true };
  }, () => true);
  assert.deepEqual(siguientes, ["uno/2", "uno/3"]);
  assert.equal(reintento.yaEnviados, 4);
});

test("evita envíos concurrentes y conserva los resultados inciertos para revisión", async () => {
  const registro = registroPrueba();
  let llamadas = 0;
  const enviar = async () => {
    llamadas += 1;
    throw new Error("Conexión interrumpida");
  };
  const ejecutar = () => despacharPartesRendimiento(["uno"], ["1"], registro, enviar, () => true);
  const resultados = await Promise.all([ejecutar(), ejecutar()]);
  assert.equal(llamadas, 1);
  assert.equal(resultados.reduce((total, r) => total + r.enCurso, 0), 1);
  assert.equal((await ejecutar()).inciertos, 1);
  assert.equal(llamadas, 1);
});

test("no despacha un reporte cuando termina su día de envío", async () => {
  let consultasFecha = 0;
  const registro = registroPrueba();
  const enviar = async () => { throw new Error("No debería invocarse"); };
  const resultado = await despacharPartesRendimiento(
    ["uno"], ["1"], registro, enviar, () => ++consultasFecha === 1
  );
  assert.equal(resultado.enviados + resultado.inciertos, 0);
  assert.equal(await registro.reservar("uno", 1), "adquirido");
});

test("el cron rechaza peticiones sin el secreto configurado", async (t) => {
  const original = process.env.CRON_SECRET;
  process.env.CRON_SECRET = "secreto-exclusivo-de-prueba";
  t.after(() => {
    if (original === undefined) delete process.env.CRON_SECRET;
    else process.env.CRON_SECRET = original;
  });
  const respuesta = await POST(new NextRequest("http://localhost/api/whatsapp/cron", { method: "POST" }));
  assert.equal(respuesta.status, 401);
});

test("envía al chat privado y distingue los rechazos de las respuestas inciertas de WAHA", async (t) => {
  const estados = [200, 429, 408, 502];
  const cfg = parseGestionWhatsappConfig({ habilitado: true, apiUrl: "https://waha.invalid", apiKey: "prueba" });
  const solicitudes: RequestInit[] = [];
  t.mock.method(globalThis, "fetch", async (_url: string, opciones: RequestInit) => {
    solicitudes.push(opciones);
    return new Response(null, { status: estados.shift() });
  });
  const resultados = [];
  for (let i = 0; i < 4; i += 1) {
    resultados.push(await sendGestionWhatsappMessage(cfg, "0991234567", "Rendimiento diario", "Reporte de prueba"));
  }
  assert.equal(solicitudes.length, 4);
  assert.equal(JSON.parse(String(solicitudes[0].body)).chatId, "593991234567@c.us");
  assert.deepEqual(resultados.map(({ ok, reintentable }) => [ok, reintentable]), [
    [true, false], [false, true], [false, false], [false, false],
  ]);
});
