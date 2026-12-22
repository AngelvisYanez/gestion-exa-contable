import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";
import {
  construirIndiceIpEmpresa,
  cruzarIpEmpresa,
  extraerIpClienteApache,
  parsearAccesosAvisoSesion,
} from "./incidencias-ip-empresa";
import { getPrisma } from "./db";
import { listIncidencias, resolveIncProyecto, scanErrorLogs } from "./incidencias";

it("extrae la IP del cliente del error_log de Apache", () => {
  assert.equal(extraerIpClienteApache("[Tue Dec 22 14:21:16.123456 2026] [proxy_fcgi:error] [pid 1:tid 2] [client 181.199.62.198:51234] AH01071: x"), "181.199.62.198");
  assert.equal(extraerIpClienteApache("[warn] [client 157.100.110.48] mod_fcgid: stderr: PHP Fatal error"), "157.100.110.48");
  assert.equal(extraerIpClienteApache("sin cliente"), null);
});

it("lee verificar_aviso_sesion del access log con su offset horario", () => {
  const txt = [
    '200.55.252.210 - - [22/Dec/2026:15:00:00 -0500] "GET /administrador/api/aviso_pago.php?action=verificar_aviso_sesion&emp_cod=530 HTTP/1.1" 200 120 "https://erp.exacontable.com/administrador/FRONT/home.php" "UA"',
    '200.55.252.210 - - [22/Dec/2026:15:03:00 -0500] "POST /administrador/api/aviso_pago.php?action=verificar_aviso_sesion&emp_cod=529 HTTP/1.1" 200 120 "-" "UA"',
    '1.2.3.4 - - [22/Dec/2026:15:03:00 -0500] "GET /administrador/api/aviso_pago.php?action=otra&emp_cod=1 HTTP/1.1" 200 1 "-" "UA"',
  ].join("\n");
  const r = parsearAccesosAvisoSesion(txt);
  assert.equal(r.length, 2);
  assert.deepEqual(r.map((x) => [x.ip, x.codigo]), [["200.55.252.210", 530], ["200.55.252.210", 529]]);
  assert.equal(new Date(r[0].t).toISOString(), "2026-12-22T20:00:00.000Z");
});

it("clasifica IP unica, probable y compartida", () => {
  const t0 = Date.UTC(2026, 11, 22, 20, 0, 0);
  const idx = construirIndiceIpEmpresa([
    { ip: "181.199.62.198", t: t0 - 3600e3, codigo: 119, base: null, nombre: null, fuente: "acceso" },
    { ip: "200.55.252.210", t: t0 - 60e3, codigo: 530, base: null, nombre: null, fuente: "acceso" },
    { ip: "200.55.252.210", t: t0 + 20 * 60e3, codigo: 529, base: null, nombre: null, fuente: "acceso" },
    { ip: "45.179.140.2", t: t0 - 30e3, codigo: 10, base: null, nombre: null, fuente: "acceso" },
    { ip: "45.179.140.2", t: t0 + 30e3, codigo: 11, base: null, nombre: null, fuente: "acceso" },
  ]);
  assert.equal(cruzarIpEmpresa("181.199.62.198", t0, idx).confianza, "confirmada");
  assert.equal(cruzarIpEmpresa("181.199.62.198", t0, idx).codigo, 119);
  const p = cruzarIpEmpresa("200.55.252.210", t0, idx);
  assert.equal(p.confianza, "probable");
  assert.equal(p.codigo, 530);
  const c = cruzarIpEmpresa("45.179.140.2", t0, idx);
  assert.equal(c.confianza, "compartida");
  assert.equal(c.codigo, null);
  assert.deepEqual(c.candidatas.map((x) => x.codigo).sort(), [10, 11]);
  assert.equal(cruzarIpEmpresa("8.8.8.8", t0, idx).confianza, null);
});

it("reconoce erp.exacontable.com como proyecto", () => {
  assert.equal(resolveIncProyecto("/x/exa-remote/erp/exa-erp-exacontable-error.log"), "erp");
  assert.equal(resolveIncProyecto("/var/log/gestion-exa-monolog/erp/exa-monolog.log"), "erp");
  assert.equal(resolveIncProyecto("PHP Fatal error in /var/www/vhosts/erp.exacontable.com/httpdocs/a.php"), "erp");
  assert.equal(resolveIncProyecto("/x/relavera/exa-relavera-error.log"), "relavera");
  assert.equal(resolveIncProyecto("/x/ofsercont/exa-ofsercont-error.log"), "ofsercont");
});

it("integra error_log + Monolog + access log del ERP y resuelve los nombres", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "inc-ip-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(join(dir, "erp"));
  const apache = [
    "[Tue Dec 22 15:00:10.000000 2026] [proxy_fcgi:error] [pid 1:tid 2] [client 200.55.252.210:50001] AH01071: Got error 'PHP message: PHP Fatal error:  Uncaught Error: Undefined constant \"Tpc_Sri\" in /var/www/vhosts/erp.exacontable.com/httpdocs/facturacion/FRONT/fac_alt_trans_not.php:495'",
    "[Tue Dec 22 15:10:10.000000 2026] [proxy_fcgi:error] [pid 1:tid 2] [client 45.179.140.2:50002] AH01071: Got error 'PHP message: PHP Fatal error:  Uncaught Error: Undefined constant \"Tpc_Sri\" in /var/www/vhosts/erp.exacontable.com/httpdocs/facturacion/FRONT/fac_alt_trans_not.php:495'",
    "[Tue Dec 22 15:20:10.000000 2026] [proxy_fcgi:error] [pid 1:tid 2] [client 181.199.62.198:50003] AH01071: Got error 'PHP message: PHP Fatal error:  Uncaught TypeError: Unsupported operand types: string * int in /var/www/vhosts/erp.exacontable.com/httpdocs/facturacion/FRONT/fac_mod_not_ent_1.0.php:486'",
    "[Tue Dec 22 15:21:10.000000 2026] [proxy_fcgi:error] [pid 1:tid 2] [client 192.0.2.20:50004] AH01071: PHP Fatal error: Código desconocido in otro.php on line 12",
  ].join("\n") + "\n";
  writeFileSync(join(dir, "erp", "exa-erp-exacontable-error.log"), apache);
  writeFileSync(join(dir, "erp", "exa-monolog.log"),
    '[2026-12-22 15:20:10] production.ERROR: "Uncaught TypeError: Unsupported operand types: string * int" {"code":1,"type":"E_ERROR","file":"facturacion/FRONT/fac_mod_not_ent_1.0.php","line":486,"Emp_Cod":119,"Dat_Dis":"servicios","Emp_Nom":"EMPRESA 119","Ip":"181.199.62.198"} []\n' +
    '[2026-12-22 15:20:11] production.WARNING: "Sin nombre en sesión" {"code":2,"file":"registro.php","line":10,"Emp_Cod":10,"Dat_Dis":"servicios"} []\n');
  writeFileSync(join(dir, "access.log"), [
    '200.55.252.210 - - [22/Dec/2026:15:00:00 -0500] "GET /administrador/api/aviso_pago.php?action=verificar_aviso_sesion&emp_cod=530 HTTP/1.1" 200 1 "-" "UA"',
    '200.55.252.210 - - [22/Dec/2026:16:00:00 -0500] "GET /administrador/api/aviso_pago.php?action=verificar_aviso_sesion&emp_cod=529 HTTP/1.1" 200 1 "-" "UA"',
    '45.179.140.2 - - [22/Dec/2026:15:09:00 -0500] "GET /administrador/api/aviso_pago.php?action=verificar_aviso_sesion&emp_cod=10 HTTP/1.1" 200 1 "-" "UA"',
    '45.179.140.2 - - [22/Dec/2026:15:11:00 -0500] "GET /administrador/api/aviso_pago.php?action=verificar_aviso_sesion&emp_cod=119 HTTP/1.1" 200 1 "-" "UA"',
    '181.199.62.198 - - [22/Dec/2026:15:19:00 -0500] "GET /administrador/api/aviso_pago.php?action=verificar_aviso_sesion&emp_cod=119 HTTP/1.1" 200 1 "-" "UA"',
    '192.0.2.20 - - [22/Dec/2026:15:21:00 -0500] "GET /administrador/api/aviso_pago.php?action=verificar_aviso_sesion&emp_cod=999 HTTP/1.1" 200 1 "-" "UA"',
  ].join("\n") + "\n");
  const env = {
    EXA_ERROR_LOG: join(dir, "erp"),
    EXA_MONOLOG_DIR: dir,
    EXA_ERP_ACCESS_LOG: join(dir, "access.log"),
    EXA_ERP_APACHE_LOG_TZ: "America/Guayaquil",
    EXA_ERP_MONOLOG_TZ: "America/Guayaquil",
    EXA_ERP_DB_SCHEMA: "exa",
    EXA_MASTER_DB_SCHEMA: "exa_master",
    DATABASE_NAMES: "exa,servicios",
  };
  for (const [key, value] of Object.entries(env)) {
    const previous = process.env[key];
    t.after(() => {
      if (previous === undefined) delete process.env[key];
      else process.env[key] = previous;
    });
    process.env[key] = value;
  }
  const { entries } = scanErrorLogs();
  const tpc = entries.find((e) => e.mensaje.includes("Tpc_Sri") && e.ips!.some((u) => u.ip === "200.55.252.210"))!;
  assert.ok(tpc, "incidencia Tpc_Sri");
  assert.equal(tpc.proyecto, "erp");
  const ip1 = tpc.ips!.find((u) => u.ip === "200.55.252.210")!;
  assert.equal(ip1.confianza, "probable");
  assert.equal(ip1.codigo, 530);
  const tpc2 = entries.find((e) => e.mensaje.includes("Tpc_Sri") && e.ips!.some((u) => u.ip === "45.179.140.2"))!;
  const ip2 = tpc2.ips!.find((u) => u.ip === "45.179.140.2")!;
  assert.equal(ip2.confianza, "compartida");
  assert.equal(ip2.codigo, null);
  assert.ok(tpc.empresas.has("erp:exa:530"));
  const ret = entries.find((e) => e.mensaje.includes("Unsupported operand") && e.fuente === "exa-monolog.log")!;
  assert.equal(ret.proyecto, "erp");
  const ip3 = ret.ips!.find((u) => u.ip === "181.199.62.198")!;
  assert.equal(ip3.confianza, "confirmada");
  assert.equal(ip3.codigo, 119);
  assert.equal(ip3.nombre, "EMPRESA 119");

  const prisma = getPrisma("exa");
  const queryRaw = async (sql: string, ...codigos: number[]) => {
    if (sql.includes("LIMIT 400")) {
      return entries.map((e) => ({ Inc_Fingerprint: e.fingerprint, Inc_Proyecto: e.proyecto }));
    }
    if (sql.includes("FROM `servicios`.empresas")) throw new Error("Catálogo no disponible");
    if (sql.includes("FROM `exa`.empresas") && codigos.includes(10)) {
      return [{ Emp_Cod: 10, Emp_Nom: " S/N " }];
    }
    if (sql.includes("FROM `exa_master`.empresas")) {
      return [
        { Emp_Cod: 530, Emp_Nom: "Empresa del catálogo global" },
        { Emp_Cod: 10, Emp_Nom: "Empresa con nombre en el catálogo" },
      ].filter((row) => codigos.includes(row.Emp_Cod));
    }
    return [];
  };
  Object.defineProperties(prisma, {
    $executeRawUnsafe: { value: async () => 0 },
    $queryRawUnsafe: { value: queryRaw },
  });
  const { incidencias } = await listIncidencias("exa", { sync: false });
  const atribuida = incidencias.find((e) => e.Inc_Fingerprint === tpc.fingerprint)!;
  assert.equal(atribuida.ips.find((u) => u.codigo === 530)?.nombre, "Empresa del catálogo global");
  assert.equal(atribuida.empresasAfectadas.find((u) => u.codigo === 530)?.nombre, "Empresa del catálogo global");
  const compartida = incidencias.find((e) => e.Inc_Fingerprint === tpc2.fingerprint)!;
  assert.deepEqual(compartida.ips.find((u) => u.confianza === "compartida")?.candidatas.map((c) => [c.codigo, c.nombre]), [
    [10, "Empresa con nombre en el catálogo"],
    [119, "EMPRESA 119"],
  ]);
  assert.equal(incidencias.find((e) => e.Inc_Fingerprint === ret.fingerprint)?.empresasAfectadas[0].nombre, "EMPRESA 119");
  assert.equal(incidencias.flatMap((e) => e.empresasAfectadas).find((u) => u.base === "servicios" && u.codigo === 10)?.nombre,
    "Empresa con nombre en el catálogo");
  assert.equal(incidencias.flatMap((e) => e.ips).find((u) => u.codigo === 999)?.nombre, null);
  assert.equal(incidencias.flatMap((e) => e.empresasAfectadas).find((u) => u.codigo === 999)?.nombre, null);
});
