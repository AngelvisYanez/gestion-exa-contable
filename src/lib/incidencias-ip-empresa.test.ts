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
import { resolveIncProyecto, scanErrorLogs } from "./incidencias";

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

it("integra error_log + Monolog + access log del ERP", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "inc-ip-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(join(dir, "erp"));
  const apache = [
    "[Tue Dec 22 15:00:10.000000 2026] [proxy_fcgi:error] [pid 1:tid 2] [client 200.55.252.210:50001] AH01071: Got error 'PHP message: PHP Fatal error:  Uncaught Error: Undefined constant \"Tpc_Sri\" in /var/www/vhosts/erp.exacontable.com/httpdocs/facturacion/FRONT/fac_alt_trans_not.php:495'",
    "[Tue Dec 22 15:10:10.000000 2026] [proxy_fcgi:error] [pid 1:tid 2] [client 45.179.140.2:50002] AH01071: Got error 'PHP message: PHP Fatal error:  Uncaught Error: Undefined constant \"Tpc_Sri\" in /var/www/vhosts/erp.exacontable.com/httpdocs/facturacion/FRONT/fac_alt_trans_not.php:495'",
    "[Tue Dec 22 15:20:10.000000 2026] [proxy_fcgi:error] [pid 1:tid 2] [client 181.199.62.198:50003] AH01071: Got error 'PHP message: PHP Fatal error:  Uncaught TypeError: Unsupported operand types: string * int in /var/www/vhosts/erp.exacontable.com/httpdocs/facturacion/FRONT/fac_mod_not_ent_1.0.php:486'",
  ].join("\n") + "\n";
  writeFileSync(join(dir, "erp", "exa-erp-exacontable-error.log"), apache);
  writeFileSync(join(dir, "erp", "exa-monolog.log"),
    '[2026-12-22 15:20:10] production.ERROR: "Uncaught TypeError: Unsupported operand types: string * int" {"code":1,"type":"E_ERROR","file":"facturacion/FRONT/fac_mod_not_ent_1.0.php","line":486,"Emp_Cod":119,"Dat_Dis":"exa","Emp_Nom":"EMPRESA 119","Ip":"181.199.62.198"} []\n');
  writeFileSync(join(dir, "access.log"), [
    '200.55.252.210 - - [22/Dec/2026:15:00:00 -0500] "GET /administrador/api/aviso_pago.php?action=verificar_aviso_sesion&emp_cod=530 HTTP/1.1" 200 1 "-" "UA"',
    '200.55.252.210 - - [22/Dec/2026:16:00:00 -0500] "GET /administrador/api/aviso_pago.php?action=verificar_aviso_sesion&emp_cod=529 HTTP/1.1" 200 1 "-" "UA"',
    '45.179.140.2 - - [22/Dec/2026:15:09:00 -0500] "GET /administrador/api/aviso_pago.php?action=verificar_aviso_sesion&emp_cod=10 HTTP/1.1" 200 1 "-" "UA"',
    '45.179.140.2 - - [22/Dec/2026:15:11:00 -0500] "GET /administrador/api/aviso_pago.php?action=verificar_aviso_sesion&emp_cod=11 HTTP/1.1" 200 1 "-" "UA"',
    '181.199.62.198 - - [22/Dec/2026:15:19:00 -0500] "GET /administrador/api/aviso_pago.php?action=verificar_aviso_sesion&emp_cod=119 HTTP/1.1" 200 1 "-" "UA"',
  ].join("\n") + "\n");
  process.env.EXA_ERROR_LOG = join(dir, "erp");
  process.env.EXA_MONOLOG_DIR = dir;
  process.env.EXA_ERP_ACCESS_LOG = join(dir, "access.log");
  process.env.EXA_ERP_APACHE_LOG_TZ = "America/Guayaquil";
  process.env.EXA_ERP_MONOLOG_TZ = "America/Guayaquil";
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
});
