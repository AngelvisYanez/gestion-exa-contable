import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { NextRequest } from "next/server";
import { createMonitorSessionToken, getMonitorSession, MONITOR_SESSION_MS } from "./auth/session";
import { convieneRenovar, identidadMonitor } from "./monitoreo-sesion";

const user = {
  username: "1712345678", cedula: "1712345678", name: "Prueba", role: "developer" as const,
  projects: ["exa"], perCod: 7, usuCod: 70, prsCod: 1, empCod: 96, dbDis: "exa",
};
const req = (token?: string | null) =>
  new NextRequest("http://localhost/api/monitoreo", { method: "POST", headers: token ? { "x-exa-monitor-session": token } : {} });

describe("sesión de ExaMonitor", () => {
  const previo = { secreto: process.env.AUTH_SECRET, exigir: process.env.EXA_MONITOR_SESION_OBLIGATORIA };
  beforeEach(() => {
    process.env.AUTH_SECRET = "secreto-de-prueba";
    delete process.env.EXA_MONITOR_SESION_OBLIGATORIA;
  });
  afterEach(() => {
    for (const [k, v] of [["AUTH_SECRET", previo.secreto], ["EXA_MONITOR_SESION_OBLIGATORIA", previo.exigir]] as const) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });

  it("toma la persona del token y rechaza el código de otra", async () => {
    const token = await createMonitorSessionToken(user);
    const propia = await identidadMonitor(req(token), { perCod: 7 });
    assert.ok(propia.ok && propia.perCod === 7 && propia.sesion);
    const ajena = await identidadMonitor(req(token), { perCod: 8 });
    assert.ok(!ajena.ok && ajena.status === 403);
  });

  it("rechaza sesiones vencidas o alteradas", async () => {
    const vencida = await createMonitorSessionToken(user, Date.now() - MONITOR_SESSION_MS - 1000);
    for (const token of [vencida, "alterado"]) {
      const r = await identidadMonitor(req(token), { perCod: 7 });
      assert.ok(!r.ok && r.status === 401);
    }
    const tolerada = await identidadMonitor(req(vencida), { perCod: 7, toleraVencida: true });
    assert.ok(tolerada.ok && tolerada.sesion === null);
  });

  it("acepta versiones antiguas solo en acciones antiguas y mientras no sea obligatoria", async () => {
    assert.ok((await identidadMonitor(req(), { perCod: 7, version: "2.15.2-flet" })).ok);
    assert.equal((await identidadMonitor(req(), { perCod: 7, exigir: true })).ok, false);
    process.env.EXA_MONITOR_SESION_OBLIGATORIA = "1";
    assert.equal((await identidadMonitor(req(), { perCod: 7 })).ok, false);
  });

  it("dura una semana y se renueva a la mitad", async () => {
    const sesion = await getMonitorSession(req(await createMonitorSessionToken(user)));
    assert.ok(sesion);
    assert.equal(convieneRenovar(sesion), false);
    assert.equal(convieneRenovar(sesion, Date.now() + MONITOR_SESSION_MS / 2 + 1000), true);
    const renovada = await getMonitorSession(req(await createMonitorSessionToken(sesion)));
    assert.equal(renovada?.perCod, 7);
  });
});
