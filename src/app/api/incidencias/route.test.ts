import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, unlinkSync, rmdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it, type TestContext } from "node:test";
import { NextRequest } from "next/server";
import { middleware } from "@/middleware";
import { getPrisma } from "@/lib/db";
import { tasksDbDis } from "@/lib/empresa";
import {
  normalizarRutaNode,
  parseErrorLogText,
  proyectosActivos,
  repositorioDeProyecto,
  resolveErrorLogPaths,
  resolveIncProyecto,
} from "@/lib/incidencias";
import { createSessionToken, SESSION_COOKIE } from "@/lib/auth/session";
import { loadRolePermissions } from "@/lib/auth/role-permissions-db";
import { effectiveRolePermissions, type RolePermissions } from "@/lib/auth/role-permissions";
import type { UserRole } from "@/lib/auth/users";
import { GET as getUsuarios, POST as postUsuarios } from "../config/usuarios/route";
import { GET, POST } from "./route";

async function session(role: UserRole, overrides?: Partial<RolePermissions>) {
  return createSessionToken({
    username: "1712345678",
    cedula: "1712345678",
    name: "Usuario de prueba",
    role,
    projects: ["exa"],
    perCod: 42,
    usuCod: 10,
    prsCod: 5,
    empCod: 96,
    dbDis: "exa",
    teamName: "Usuario de prueba",
    permissions: effectiveRolePermissions(role, overrides),
  });
}

function request(path: string, token?: string, body?: Record<string, unknown>) {
  return new NextRequest(`http://localhost${path}`, {
    method: body ? "POST" : "GET",
    headers: token ? { cookie: `${SESSION_COOKIE}=${token}` } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
}

function conProyectosInactivos(t: TestContext, valor: string | undefined) {
  const previo = process.env.INC_PROYECTOS_INACTIVOS;
  if (valor === undefined) delete process.env.INC_PROYECTOS_INACTIVOS;
  else process.env.INC_PROYECTOS_INACTIVOS = valor;
  t.after(() => {
    if (previo === undefined) delete process.env.INC_PROYECTOS_INACTIVOS;
    else process.env.INC_PROYECTOS_INACTIVOS = previo;
  });
}

const page = "/configuracion/incidencias";
const api = "/api/incidencias";
const usersApi = "/api/config/usuarios";
const changeStatus = { action: "estado", Inc_Cod: 42, estado: "En revision" };

function monologWarning(date: string, context: Record<string, unknown>) {
  return `[${date}] production.WARNING: "Falló el registro" ${JSON.stringify({ code: 2, type: "E_WARNING", file: "registro.php", line: 10, ...context })}`;
}

it("controla la página de Incidencias de forma independiente de Configuración y Plan de acción", async () => {
  const noAccess = await session("manager", { "incidencias.ver": false });
  const denied = await middleware(request(page, noAccess));
  assert.equal(denied.status, 307);
  assert.equal(new URL(denied.headers.get("location")!).pathname, "/");

  const readOnly = await session("developer", { "incidencias.ver": true });
  assert.equal((await middleware(request(page, readOnly))).status, 200);
  assert.equal((await middleware(request("/configuracion", readOnly))).status, 307);
  assert.equal((await middleware(request("/plan-de-accion", readOnly))).status, 307);
});

it("rechaza la API sin sesión o sin acceso, y exige Gestionar en cada acción", async () => {
  const noAccess = await session("manager", { "incidencias.ver": false });
  const readOnly = await session("developer", { "incidencias.ver": true });
  assert.equal((await GET(request(api))).status, 401);
  assert.equal((await POST(request(api, undefined, changeStatus))).status, 401);
  assert.equal((await GET(request(`${api}?eventos=42`, noAccess))).status, 403);
  assert.equal((await POST(request(api, noAccess, changeStatus))).status, 403);
  for (const action of ["estado", "analizar", "registrar_hito", "cursor_proponer", "crear_tarea", "reiniciar"]) {
    assert.equal((await POST(request(api, readOnly, { ...changeStatus, action }))).status, 403, action);
  }
});

it("guarda, audita y restablece los permisos y aplica sus cambios a la bandeja tras renovar la sesión", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "exa-incidencias-"));
  const log = join(dir, "error.log");
  const previousLog = process.env.EXA_ERROR_LOG;
  t.after(() => {
    if (previousLog === undefined) delete process.env.EXA_ERROR_LOG;
    else process.env.EXA_ERROR_LOG = previousLog;
    unlinkSync(log);
    rmdirSync(dir);
  });
  writeFileSync(log, "[08-Dec-2026 12:00:00] PHP Warning: Aviso de prueba in ejemplo.php on line 10\n");
  process.env.EXA_ERROR_LOG = log;
  // Estas pruebas usan Ofsercont como proyecto de ejemplo: se habilita mientras duran.
  conProyectosInactivos(t, "");

  const prisma = getPrisma(tasksDbDis());
  const stored = new Map<string, number>();
  const audit: unknown[][] = [];
  const imports: unknown[][] = [];
  const updates: unknown[][] = [];
  const archivados: unknown[][] = [];
  const analisisEventos: unknown[][] = [];
  let corteOfsercont: bigint | null = null;
  let mostrarImportadas = false;
  const executeRaw = async (sql: string, ...params: unknown[]) => {
    if (sql.includes("INSERT INTO aud_panel_permisos_rol")) stored.set(String(params[1]), Number(params[2]));
    if (sql.includes("DELETE FROM aud_panel_permisos_rol")) stored.clear();
    if (sql.includes("INSERT INTO aud_panel_auditoria")) audit.push(params);
    if (/INSERT INTO aud_incidencias\s/.test(sql)) imports.push(params);
    if (sql.includes("UPDATE aud_incidencias SET Inc_Estado")) updates.push(params);
    if (sql.includes("INSERT INTO aud_incidencias_eventos")) analisisEventos.push(params);
    if (sql.includes("UPDATE aud_incidencias_cortes SET ofsercont")) corteOfsercont = BigInt(Number(params[0]));
    if (sql.includes("UPDATE aud_incidencias SET Inc_Est = 'I'")) archivados.push(params);
    return 1;
  };
  const queryRaw = async (sql: string, param?: string | number) => {
    if (sql.includes("FROM aud_panel_permisos_rol") && param === "developer") {
      return [...stored].map(([Perm_Codigo, Perm_Habilitado]) => ({ Perm_Codigo, Perm_Habilitado }));
    }
    if (sql.includes("FROM aud_incidencias_cortes")) return [{ ofsercont: corteOfsercont, relavera: null }];
    if (sql.includes("FROM aud_incidencias WHERE Inc_Cod = ? AND Inc_Est = 'A' LIMIT 1")) {
      return [{ Inc_Cod: 42, Inc_Titulo: "Aviso de prueba", Inc_Proyecto: "ofsercont", Inc_Solucion: null }];
    }
    if (sql.includes("FROM `exa`.empresas") && param === 7) {
      return [{ Emp_Cod: 7, Emp_Nom: "Empresa de prueba" }];
    }
    if (sql.includes("FROM `servicios`.empresas")) throw new Error("Catálogo no disponible");
    if (mostrarImportadas && sql.includes("LIMIT 400")) {
      return [{ Inc_Cod: 43, Inc_Fingerprint: imports.at(-1)?.[0], Inc_Proyecto: "ofsercont" }];
    }
    return [];
  };
  Object.defineProperties(prisma, {
    $executeRawUnsafe: { value: executeRaw },
    $queryRawUnsafe: { value: queryRaw },
    $transaction: { value: async (run: (tx: typeof prisma) => unknown) => run(prisma) },
  });

  const manager = await session("manager");
  async function grant(permiso: string) {
    const response = await postUsuarios(request(usersApi, manager, {
      action: "permission", rol: "developer", permiso, habilitado: true,
    }));
    assert.equal(response.status, 200);
    assert.equal((await response.json()).rolePermissions.developer[permiso], true);
  }
  const developerSession = async () => session("developer", await loadRolePermissions(tasksDbDis(), "developer"));
  const initialSession = await developerSession();
  assert.equal((await GET(request(api, initialSession))).status, 403);

  await grant("incidencias.ver");
  const reloaded = await getUsuarios(request(usersApi, manager));
  assert.equal(reloaded.status, 200);
  assert.equal((await reloaded.json()).rolePermissions.developer["incidencias.ver"], true);
  assert.equal((await GET(request(api, initialSession))).status, 403);

  const reader = await developerSession();
  const listing = await GET(request(`${api}?sync=1&assignees=1`, reader));
  assert.equal(listing.status, 200);
  const listingBody = await listing.json();
  assert.equal(listingBody.logConfigured, true);
  assert.equal("asignables" in listingBody, false);
  assert.equal(imports.length, 0);
  assert.equal((await GET(request(`${api}?eventos=42`, reader))).status, 200);

  await grant("incidencias.gestionar");
  const operator = await developerSession();
  assert.equal((await GET(request(`${api}?sync=0`, operator))).status, 200);
  assert.equal(imports.length, 0);
  assert.equal((await GET(request(api, operator))).status, 200);
  assert.equal(imports.length, 1);
  assert.equal((await POST(request(api, operator, changeStatus))).status, 200);
  assert.deepEqual(updates, [["En revision", 42]]);
  assert.equal((await POST(request(api, operator, { action: "crear_tarea", perCodAsignar: 42 }))).status, 403);
  assert.equal((await POST(request(api, reader, changeStatus))).status, 403);

  const withoutTasks = await session("developer", {
    ...(await loadRolePermissions(tasksDbDis(), "developer")),
    "tareas.crear": false,
  });
  for (const action of ["registrar_hito", "cursor_proponer", "crear_tarea"]) {
    assert.equal((await POST(request(api, withoutTasks, { action }))).status, 403, action);
  }

  assert.equal((await POST(request(api, operator, { action: "reiniciar", proyecto: "todos" }))).status, 400);
  const reinicio = await POST(request(api, operator, { action: "reiniciar", proyecto: "ofsercont" }));
  assert.equal(reinicio.status, 200);
  const resultado = await reinicio.json();
  assert.equal(resultado.archivadas, 1);
  assert.equal(Date.parse(resultado.corte), Number(corteOfsercont));
  assert.deepEqual(archivados, [["ofsercont"]]);
  writeFileSync(log, "[08-Dec-2026 12:00:00] PHP Warning: Viejo in /ofsercont/ejemplo.php on line 10\n");
  assert.equal((await GET(request(api, operator))).status, 200);
  assert.equal(imports.length, 1);

  const fecha = new Date(Number(corteOfsercont) + 5000).toISOString();
  writeFileSync(log, [
    monologWarning(fecha, { Emp_Cod: 7, Dat_Dis: "exa", url: "ofsercont/registro" }),
    monologWarning(fecha, { Emp_Cod: 7, Dat_Dis: "exa", url: "ofsercont/registro" }),
    monologWarning(fecha, { Emp_Cod: 7, Dat_Dis: "servicios", url: "ofsercont/registro" }),
    monologWarning(fecha, { url: "ofsercont/registro" }),
  ].join("\n"));
  mostrarImportadas = true;
  for (let intento = 0; intento < 2; intento++) {
    const response = await GET(request(api, operator));
    assert.equal(response.status, 200);
    const { incidencias } = await response.json();
    assert.deepEqual(incidencias[0].empresasAfectadas, [
      { proyecto: "ofsercont", base: "exa", codigo: 7, registros: 2, nombre: "Empresa de prueba" },
      { proyecto: "ofsercont", base: "servicios", codigo: 7, registros: 1, nombre: null },
    ]);
    assert.equal(incidencias[0].registrosSinEmpresa, 1);
    assert.equal(imports.length, 2 + intento);
  }
  mostrarImportadas = false;

  const geminiEnv = {
    GEMINI_API_KEY: "test-key",
    GEMINI_MODEL: "principal",
    GEMINI_FALLBACK_MODEL: "respaldo",
    BRIEF_LLM_ENABLED: "1",
  };
  const oldGeminiEnv = Object.fromEntries(Object.keys(geminiEnv).map((key) => [key, process.env[key]]));
  Object.assign(process.env, geminiEnv);
  t.after(() => {
    for (const [key, value] of Object.entries(oldGeminiEnv)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
  const geminiFetch = t.mock.method(globalThis, "fetch", async (url: string) => {
    assert.match(url, /^https:\/\/generativelanguage\.googleapis\.com\//);
    return new Response("This model is currently experiencing high demand.", {
      status: 503, headers: { "Retry-After": "0" },
    });
  });
  const analisis = await POST(request(api, operator, { action: "analizar", Inc_Cod: 42 }));
  assert.equal(analisis.status, 503);
  const aviso = (await analisis.json()).message;
  assert.match(aviso, /Vuelve a intentarlo/);
  assert.deepEqual(analisisEventos.at(-1), ["analisis_error", aviso, null, 42]);
  assert.equal(updates.length, 1);

  const resuelta = await POST(request(api, operator, { ...changeStatus, estado: "Resuelta" }));
  assert.equal(resuelta.status, 200);
  const solucion = await resuelta.json();
  assert.equal(solucion.Inc_Estado, "Resuelta");
  assert.match(solucion.Inc_Solucion, /Revisión manual pendiente/);
  assert.doesNotMatch(solucion.Inc_Solucion, /high demand/);
  assert.equal(updates.at(-1)?.[0], solucion.Inc_Solucion);
  assert.deepEqual(
    geminiFetch.mock.calls.map(({ arguments: [url] }) => String(url).split("/").at(-1)),
    ["respaldo:generateContent", "principal:generateContent", "respaldo:generateContent", "principal:generateContent"],
  );

  const soloGemini = await POST(request(api, operator, { action: "analizar", Inc_Cod: 42, proveedor: "gemini" }));
  assert.equal(soloGemini.status, 503);
  const avisoGemini = (await soloGemini.json()).message;
  assert.match(avisoGemini, /Gemini está saturado/);
  assert.match(avisoGemini, /Prueba con otra IA/);
  assert.doesNotMatch(avisoGemini, /Codex CLI|código/);
  for (const action of ["analizar", "cursor_proponer"]) {
    const invalido = await POST(request(api, operator, { action, Inc_Cod: 42, proveedor: "otro" }));
    assert.equal(invalido.status, 400);
  }

  const reset = await postUsuarios(request(usersApi, manager, { action: "reset_permissions", rol: "developer" }));
  assert.equal(reset.status, 200);
  const resetPermissions = (await reset.json()).rolePermissions.developer;
  assert.equal(resetPermissions["incidencias.ver"], false);
  assert.equal(resetPermissions["incidencias.gestionar"], false);
  assert.equal((await GET(request(api, await developerSession()))).status, 403);
  assert.deepEqual(audit.map((entry) => entry[0]), ["permiso_activado", "permiso_activado", "permisos_restablecidos"]);
  assert.deepEqual(audit.slice(0, 2).map((entry) => entry[7]), ["incidencias.ver", "incidencias.gestionar"]);
});

it("solo admite ocurrencias posteriores al corte del proyecto, según la hora de cada origen", (t) => {
  conProyectosInactivos(t, "");
  const corte = { ofsercont: new Date("2026-12-21T20:42:50.500Z") };
  const aviso = "PHP Warning: Ejemplo in /ofsercont/app.php on line 10";
  const text = [
    `[Mon Dec 21 21:42:49.900000 2026] ${aviso}`,
    `[Mon Dec 21 21:42:50.450000 2026] ${aviso}`,
    `[Mon Dec 21 21:42:50.700000 2026] ${aviso}`,
    "[sin fecha] PHP Warning: Sin fecha in /ofsercont/app.php on line 15",
  ].join("\n");
  const [incidencia, ...resto] = parseErrorLogText(text, "exa-ofsercont-error.log", corte);
  assert.equal(resto.length, 0);
  assert.equal(incidencia.ocurrencias, 1);
  assert.equal(incidencia.cuando.toISOString(), "2026-12-21T20:42:50.700Z");
  assert.equal(parseErrorLogText("[21-Dec-2026 10:00:00] PHP Warning: Prueba", "exa-relavera-error.log", corte).length, 1);
});

it("agrupa excepciones Monolog multilínea por fallo y atribuye solo su contexto", () => {
  const exception = (context: string) => `production.CRITICAL: "Falló la operación" {"exception":"[object] (Error: Falló la operación at ventas/registro.php:22)
  [stacktrace]
  #0 ventas.php(18): registrar()
[previous exception] Causa inicial
",${context}}`;
  const text = [
    `[2026-12-21 09:59:59] ${exception('"Emp_Cod":99,"Dat_Dis":"exa"')}`,
    `[2026-12-21 10:00:01] ${exception('"Emp_Cod":7,"Dat_Dis":"exa","Ses_Cod":"interno"')}`,
    `[2026-12-21 10:00:02] ${exception('"Emp_Cod":"7","Dat_Dis":"servicios"')}`,
    `[2026-12-21 10:00:03] ${exception('"url":"sin-sesion"')}`,
    `[2026-12-21 10:00:04] ${exception('"extra":{"Emp_Cod":9,"Dat_Dis":"exa"}')}`,
  ].join("\n");
  const [entry, ...rest] = parseErrorLogText(text, "relavera/exa-monolog.log", {
    relavera: new Date("2026-12-21T15:00:00Z"),
  });
  assert.equal(rest.length, 0);
  assert.equal(entry.archivo, "ventas/registro.php");
  assert.equal(entry.linea, 22);
  assert.equal(entry.ocurrencias, 4);
  assert.equal(entry.registrosSinEmpresa, 2);
  assert.deepEqual([...entry.empresas.values()], [
    { proyecto: "relavera", base: "exa", codigo: 7, registros: 1 },
    { proyecto: "relavera", base: "servicios", codigo: 7, registros: 1 },
  ]);
  assert.match(entry.mensaje, /stacktrace/);
  assert.doesNotMatch(entry.mensaje, /"Ses_Cod"/);

  const [legacy] = parseErrorLogText(
    '[21-Dec-2026 10:00:04] [client 192.0.2.10] PHP Warning: contexto {"Emp_Cod":9,"Dat_Dis":"exa"}',
    "relavera/exa-relavera-error.log"
  );
  assert.equal(legacy.empresas.size, 0);
  assert.equal(legacy.registrosSinEmpresa, 1);
});

it("oculta Ofsercont por defecto sin afectar al ERP, y se puede volver a habilitar", async (t) => {
  conProyectosInactivos(t, undefined);
  assert.deepEqual(proyectosActivos().map((p) => p.id), ["relavera", "erp", "despacho", "gestion", "ati"]);
  const aviso = "[21-Dec-2026 10:00:00] PHP Warning: Ejemplo in /ofsercont/app.php on line 10";
  assert.equal(parseErrorLogText(aviso, "exa-ofsercont-error.log").length, 0);
  // El ERP corre la rama server_php8 de exa-ofsercont: su log no se oculta.
  const erp = parseErrorLogText("[21-Dec-2026 10:00:00] PHP Warning: Ejemplo in /var/www/vhosts/erp.exacontable.com/httpdocs/ofsercont.php on line 3",
    "/srv/exa-remote/erp/exa-erp-exacontable-error.log");
  assert.equal(erp.length, 1);
  assert.equal(erp[0].proyecto, "erp");
  assert.deepEqual(repositorioDeProyecto("erp"), { repo: "https://gitlab.com/exacontable/exa-ofsercont", startingRef: "server_php8" });

  const previousLog = process.env.EXA_ERROR_LOG;
  t.after(() => {
    if (previousLog === undefined) delete process.env.EXA_ERROR_LOG;
    else process.env.EXA_ERROR_LOG = previousLog;
  });
  process.env.EXA_ERROR_LOG = "/srv/exa-remote/ofsercont;/srv/exa-remote/relavera";
  assert.deepEqual(resolveErrorLogPaths().filter((p) => p.includes("exa-remote")).map((p) => p.replace(/\\/g, "/").replace(/^[A-Z]:/i, "")),
    ["/srv/exa-remote/relavera"]);

  const operador = await session("developer", { "incidencias.ver": true, "incidencias.gestionar": true });
  const res = await POST(request(api, operador, { action: "reiniciar", proyecto: "ofsercont" }));
  assert.equal(res.status, 409);
  assert.match((await res.json()).message, /Ofsercont está deshabilitado/);

  process.env.INC_PROYECTOS_INACTIVOS = "";
  assert.equal(parseErrorLogText(aviso, "exa-ofsercont-error.log").length, 1);
  assert.ok(proyectosActivos().some((p) => p.id === "ofsercont"));
});

it("reconoce los logs de Gestión y Despacho aunque vivan bajo gestion.exacontable.com", () => {
  const remoto = "/var/www/vhosts/gestion.exacontable.com/httpdocs/logs/exa-remote";
  assert.equal(resolveIncProyecto(`${remoto}/relavera/exa-relavera-error.log`), "relavera");
  assert.equal(resolveIncProyecto(`${remoto}/despacho/node3011.log`), "despacho");
  assert.equal(resolveIncProyecto("/var/www/vhosts/gestion.exacontable.com/logs/node3010.log"), "gestion");
  assert.equal(resolveIncProyecto("node3010.log", "Error conectando a relavera"), "gestion");
  assert.equal(resolveIncProyecto(`${remoto}/ati/exa-ati.log`), "ati");
  assert.deepEqual(repositorioDeProyecto("ati"), { repo: "https://gitlab.com/exacontable1/exa-ati", startingRef: "main" });
  // Gestión no tiene repositorio en GitLab hasta que se configure EXA_GESTION_REPO.
  assert.equal(repositorioDeProyecto("gestion").repo, "");
  assert.equal(normalizarRutaNode("/var/www/vhosts/despacho.exacontable.com/httpdocs/.next-deploy-50db8006ad70-5yR5FwK7/server/app/api/monitoreo/route.js"),
    ".next/server/app/api/monitoreo/route.js");
});

it("lee la salida fechada de Node, descarta el ruido y agrupa el mismo error entre builds", () => {
  const corte = { gestion: new Date("2026-12-23T18:00:00Z") };
  const pila = (hash: string) => [
    "    at async q (/var/www/vhosts/gestion.exacontable.com/httpdocs/node_modules/next/dist/server/x.js:1:2)",
    `    at U (/var/www/vhosts/gestion.exacontable.com/httpdocs/.next-deploy-${hash}/server/app/api/monitoreo/route.js:88:3799)`,
  ].join("\n");
  const text = [
    "prisma:error sin fecha anterior a la marca",
    "2026-12-23T17:59:59Z Error: anterior al corte",
    "2026-12-23T18:01:00Z (node:7868) [DEP0169] DeprecationWarning: `url.parse()` behavior is not standardized",
    "(Use `node --trace-deprecation ...` to show where the warning was created)",
    "2026-12-23T18:01:01Z prisma:error ",
    "Invalid `prisma.$executeRawUnsafe()` invocation:",
    "",
    "",
    "Raw query failed. Code: `1060`. Message: `Duplicate column name 'erp'`",
    `2026-12-23T18:02:00Z Error: connect ECONNREFUSED 10.0.0.5:3306\n${pila("50db8006ad70-5yR5FwK7")}`,
    `2026-12-23T18:05:00.123Z Error: connect ECONNREFUSED 10.0.0.9:3306\n${pila("9a8b7c6d5e4f-AbCdEf12")}`,
    "2026-12-23T18:06:00Z reunion GET Error [PrismaClientKnownRequestError]: ",
    "Invalid `prisma.reunion.findMany()` invocation:",
    "",
    "Raw query failed. Code: `1146`. Message: `Table 'exa.reuniones' doesn't exist`",
    "2026-12-23T18:07:00Z GET /api/tareas 200 en 35 ms",
  ].join("\n");
  const entradas = parseErrorLogText(text, "/var/www/vhosts/gestion.exacontable.com/logs/node3010.log", corte);
  assert.equal(entradas.length, 2);
  const [conexion, prisma] = entradas;
  assert.equal(conexion.proyecto, "gestion");
  assert.equal(conexion.ocurrencias, 2);
  assert.equal(conexion.archivo, ".next/server/app/api/monitoreo/route.js");
  assert.equal(conexion.linea, null);
  assert.equal(conexion.cuando.toISOString(), "2026-12-23T18:05:00.123Z");
  assert.doesNotMatch(conexion.mensaje, /next-deploy/);
  assert.equal(conexion.fuente, "node3010.log");
  assert.equal(prisma.titulo, "reunion GET Error [PrismaClientKnownRequestError]: Table 'exa.reuniones' doesn't exist");
  assert.equal(prisma.empresas.size, 0);
  // Sin corte (primera vez) también exige fecha: las líneas antiguas sin marca no se importan.
  assert.equal(parseErrorLogText("Error: sin fecha\n    at x (/a.js:1:1)", "node3011.log").length, 0);
  assert.equal(parseErrorLogText("2026-12-23T18:02:00Z [agentPg ERROR] Error: Cédula o contraseña incorrectas.", "node3011.log").length, 0);
});

it("separa el mismo error en rutas distintas y prefiere la ruta al chunk compartido", () => {
  const error = (ruta: string, chunk: string) => [
    "2026-12-23T18:10:00Z TypeError: Cannot read properties of null (reading 'id')",
    `    at a (/srv/httpdocs/.next/server/chunks/${chunk}.js:1:200)`,
    `    at b (/srv/httpdocs/.next/server/app/api/${ruta}/route.js:1:300)`,
  ].join("\n");
  const entradas = parseErrorLogText([error("tareas", "8948"), error("monitoreo", "8948"), error("tareas", "1234")].join("\n"), "node3011.log");
  assert.deepEqual(entradas.map((e) => [e.archivo, e.ocurrencias]), [
    [".next/server/app/api/tareas/route.js", 2],
    [".next/server/app/api/monitoreo/route.js", 1],
  ]);
});

it("titula los errores con detalle JSON (Zod) con su mensaje", () => {
  const text = [
    "2026-12-23T20:00:57Z [agentPg ERROR] Error [ZodError]: [",
    "  {",
    '    "code": "invalid_type",',
    '    "message": "Expected number, received nan"',
    "  }",
    "]",
    "    at U (/srv/.next-deploy-ab12cd34ef56-x/server/app/api/monitoreo/route.js:229:9662)",
  ].join("\n");
  const [entrada] = parseErrorLogText(text, "node3011.log");
  assert.equal(entrada.titulo, "[agentPg ERROR] Error [ZodError]: Expected number, received nan");
  assert.equal(entrada.archivo, ".next/server/app/api/monitoreo/route.js");
});
