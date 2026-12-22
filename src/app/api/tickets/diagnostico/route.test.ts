import assert from "node:assert/strict";
import { it } from "node:test";
import { NextRequest } from "next/server";
import { createSessionToken, SESSION_COOKIE } from "@/lib/auth/session";
import { effectiveRolePermissions, type RolePermissions } from "@/lib/auth/role-permissions";
import { getPrisma } from "@/lib/db";
import { tasksDbDis } from "@/lib/empresa";
import { GET, POST } from "./route";

const endpoint = "http://localhost/api/tickets/diagnostico";
const ticket = { id: 42, db: "exa" };
const incidencia = { id: 12, db: "exa" };
const fecha = new Date("2026-12-22T15:00:00Z");

async function sesion(usuCod: number, permisos: Partial<RolePermissions> = {}) {
  return createSessionToken({
    username: "1700000001",
    cedula: "1700000001",
    name: "Usuario de prueba",
    role: "developer",
    projects: ["exa", "servicios"],
    perCod: usuCod,
    usuCod,
    prsCod: usuCod,
    empCod: 96,
    dbDis: "exa",
    teamName: "Usuario de prueba",
    permissions: effectiveRolePermissions("developer", permisos),
  });
}

function get(token?: string, params: Record<string, string> = {}) {
  const sp = new URLSearchParams({ id: String(ticket.id), db: ticket.db, ...params });
  return GET(new NextRequest(`${endpoint}?${sp}`, {
    headers: token ? { cookie: `${SESSION_COOKIE}=${token}` } : undefined,
  }));
}

function post(token: string, body: Record<string, unknown>) {
  return POST(new NextRequest(endpoint, {
    method: "POST",
    headers: { cookie: `${SESSION_COOKIE}=${token}`, "Content-Type": "application/json" },
    body: JSON.stringify({ ...ticket, ...body }),
  }));
}

function nuevaFila() {
  return {
    Inc_Db: null as string | null, Inc_Cod: null as number | null,
    Dia_Revision: 0, Dia_Analisis_Revision: null as number | null, Dia_Analisis_Con_Log: 0,
    Dia_Analisis: null as string | null, Dia_Modelo: null as string | null,
    Dia_Autor: null as string | null, Dia_Fecha: null as Date | null,
  };
}

it("analiza tickets existentes y aplica permisos, aislamiento por base y revisión del vínculo", async (t) => {
  const settings = {
    GEMINI_API_KEY: "fake-test-key",
    GEMINI_MODEL: "principal",
    GEMINI_FALLBACK_MODEL: "respaldo",
    BRIEF_LLM_ENABLED: "1",
  };
  const previous = Object.fromEntries(Object.keys(settings).map((key) => [key, process.env[key]]));
  Object.assign(process.env, settings);
  t.after(() => {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  const actor = await sesion(10, { "incidencias.ver": true });
  const sinLog = await sesion(10);
  const sinAvance = await sesion(10, { "tickets.avance": false });
  const otroAsignado = await sesion(11);
  const sinTickets = await sesion(10, { "tickets.ver": false });
  const filas = new Map<string, ReturnType<typeof nuevaFila>>();
  const log = {
    Inc_Cod: incidencia.id, Inc_Titulo: "Error de facturación", Inc_Nivel: "Error",
    Inc_Proyecto: "ofsercont", Inc_Fuente: "log", Inc_Archivo: "/log/Factura.php", Inc_Linea: 51,
    Inc_Mensaje: "No se pudo guardar. DB_PASSWORD='clave del log'",
    Inc_Ultima_Vez: fecha, Inc_Ocurrencias: 2, Inc_Est: "A",
  };

  for (const base of new Set([tasksDbDis(), "exa", "servicios"])) {
    const prisma = getPrisma(base);
    const queryRaw = async (sql: string, ...params: unknown[]) => {
      if (sql.includes("FROM tickets t")) return Number(params[0]) === ticket.id ? [{
        Tic_Cod: ticket.id, Tic_Tem: "No guarda la factura",
        Tic_Des: '<p>Reporte de Cliente Prueba: guardar factura</p><img src="https://ejemplo.test/privado"><p>persona@ejemplo.test</p>',
        Tic_Est: "1", Ase_Cod: base === ticket.db ? 10 : 11,
        Creador_Nombre: "Cliente Prueba", Modulo: "Facturación",
      }] : [];
      if (sql.includes("FROM aud_ticket_diagnostico")) {
        const row = filas.get(params.join(":"));
        return row ? [{ ...row }] : [];
      }
      if (sql.includes("FROM aud_incidencias") && base === incidencia.db) {
        return sql.includes("LIMIT 20") || params[0] === incidencia.id ? [log] : [];
      }
      return [];
    };
    const executeRaw = async (sql: string, ...params: unknown[]) => {
      if (sql.includes("INSERT INTO aud_ticket_diagnostico")) {
        const key = params.slice(0, 2).join(":");
        const existing = filas.get(key);
        const row = existing ?? nuevaFila();
        if (params.length > 2) {
          const [incDb, incId] = params.slice(2) as [string | null, number | null];
          if (existing && (row.Inc_Db !== incDb || row.Inc_Cod !== incId)) row.Dia_Revision++;
          row.Inc_Db = incDb;
          row.Inc_Cod = incId;
        }
        filas.set(key, row);
      } else if (sql.includes("UPDATE aud_ticket_diagnostico")) {
        const [texto, modelo, autor, , conLog, db, id, revision] = params as
          [string, string, string, number, number, string, number, number];
        const row = filas.get(`${db}:${id}`);
        if (!row || row.Dia_Revision !== revision) return 0;
        Object.assign(row, {
          Dia_Analisis: texto, Dia_Modelo: modelo, Dia_Autor: autor, Dia_Analisis_Con_Log: conLog,
          Dia_Fecha: fecha, Dia_Analisis_Revision: revision + 1, Dia_Revision: revision + 1,
        });
      }
      return 1;
    };
    Object.defineProperties(prisma, {
      $queryRawUnsafe: { value: queryRaw },
      $executeRawUnsafe: { value: executeRaw },
    });
  }

  let prompt = "";
  let geminiStatus = 200;
  let retirarVinculoDuranteAnalisis = false;
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    assert.match(url, /^https:\/\/generativelanguage\.googleapis\.com\//);
    prompt = JSON.parse(String(init.body)).contents[0].parts[0].text;
    if (retirarVinculoDuranteAnalisis) {
      assert.equal((await post(actor, { action: "vincular", incidencia: null })).status, 200);
    }
    return Response.json(
      { candidates: [{ content: { parts: [{ text: "Verifica la configuración de facturación." }] } }] },
      { status: geminiStatus, headers: { "Retry-After": "0" } },
    );
  });

  assert.equal((await get()).status, 401);
  assert.equal((await get(sinTickets)).status, 403);
  assert.equal((await post(sinAvance, { action: "analizar" })).status, 403);
  assert.equal((await post(actor, { action: "analizar", db: "servicios" })).status, 403);
  assert.equal((await get(actor, { db: "servicios", mios: "1" })).status, 404);
  assert.equal((await post(sinLog, { action: "vincular", incidencia })).status, 403);
  assert.equal((await get(sinLog, { buscar: "", incDb: "exa" })).status, 403);

  const analisisSinLog = await post(sinLog, { action: "analizar" });
  assert.equal(analisisSinLog.status, 200);
  assert.match(prompt, /Sin incidencia de log vinculada/);
  assert.doesNotMatch(prompt, /Cliente Prueba|persona@ejemplo|ejemplo\.test/);
  const diagnosticoSinLog = (await analisisSinLog.json()).diagnostico.analisis;
  assert.match(diagnosticoSinLog.texto, /configuración de facturación/);
  assert.equal(diagnosticoSinLog.modelo, "respaldo");
  assert.equal((await (await get(otroAsignado, { db: "servicios" })).json()).diagnostico.analisis, null);

  const candidatos = await (await get(actor, { buscar: "facturación", incDb: "exa" })).json();
  assert.equal(candidatos.incidencias[0].id, incidencia.id);
  assert.equal("Inc_Mensaje" in candidatos.incidencias[0], false);
  assert.equal((await post(actor, { action: "vincular", incidencia })).status, 200);
  assert.equal((await (await get(actor)).json()).diagnostico.analisis.desactualizado, true);
  assert.equal((await post(sinLog, { action: "analizar" })).status, 403);
  const analisisConLog = await post(actor, { action: "analizar" });
  assert.equal(analisisConLog.status, 200);
  assert.equal((await analisisConLog.json()).diagnostico.analisis.modelo, "principal");
  assert.match(prompt, /Factura\.php:51/);
  assert.doesNotMatch(prompt, /clave del log/);
  const restringido = (await (await get(sinLog)).json()).diagnostico;
  assert.equal(restringido.incidencia, null);
  assert.equal(restringido.analisis, null);
  assert.equal(restringido.analisisRestringido, true);

  geminiStatus = 503;
  const analisisAnterior = (await (await get(actor)).json()).diagnostico.analisis;
  const noDisponible = await post(actor, { action: "analizar" });
  assert.equal(noDisponible.status, 503);
  assert.match((await noDisponible.json()).message, /Vuelve a intentarlo/);
  assert.deepEqual((await (await get(actor)).json()).diagnostico.analisis, analisisAnterior);
  geminiStatus = 200;
  retirarVinculoDuranteAnalisis = true;
  assert.equal((await post(actor, { action: "analizar" })).status, 409);
  assert.equal((await (await get(actor)).json()).diagnostico.analisis.desactualizado, true);
  assert.equal((await (await get(sinLog)).json()).diagnostico.analisis, null);
});
