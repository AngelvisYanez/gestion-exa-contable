import assert from "node:assert/strict";
import { it } from "node:test";
import { NextRequest } from "next/server";
import { middleware } from "@/middleware";
import { createSessionToken, SESSION_COOKIE } from "@/lib/auth/session";
import { effectiveRolePermissions, type RolePermissions } from "@/lib/auth/role-permissions";
import type { UserRole } from "@/lib/auth/users";
import { GET, POST } from "./route";
import { GET as cronGet } from "./cron/route";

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
    headers: {
      ...(token ? { cookie: `${SESSION_COOKIE}=${token}` } : {}),
      ...(body ? { "content-type": "application/json" } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
}

it("exige sesión y tickets.ver para consultar el agente del ticket", async () => {
  const noTickets = await session("developer", { "tickets.ver": false });
  assert.equal((await GET(request("/api/tickets/agente?Tic_Cod=1&Db_Origen=exa"))).status, 401);
  assert.equal((await GET(request("/api/tickets/agente?Tic_Cod=1&Db_Origen=exa", noTickets))).status, 403);
});

it("impide lanzar acciones de código a quien no administra configuración", async () => {
  const developer = await session("developer");
  const res = await POST(
    request("/api/tickets/agente", developer, {
      Tic_Cod: 1,
      Db_Origen: "exa",
      action: "lanzar_agente_codigo",
    })
  );
  assert.equal(res.status, 403);
});

it("solo acepta las IA de Incidencias para el agente de código", async () => {
  const developer = await session("developer");
  const res = await POST(
    request("/api/tickets/agente", developer, {
      Tic_Cod: 1,
      Db_Origen: "exa",
      action: "lanzar_agente_codigo",
      proveedor: "otra",
    })
  );
  assert.equal(res.status, 400);
});

it("deja el cron del agente fuera de la sesión y lo protege con CRON_SECRET", async () => {
  const previous = process.env.CRON_SECRET;
  process.env.CRON_SECRET = "secreto-prueba";
  try {
    const publicCron = await middleware(new NextRequest("http://localhost/api/tickets/agente/cron"));
    assert.equal(publicCron.status, 200);
    const denied = await cronGet(new NextRequest("http://localhost/api/tickets/agente/cron"));
    assert.equal(denied.status, 401);
    const allowed = await cronGet(
      new NextRequest("http://localhost/api/tickets/agente/cron", {
        headers: { "x-cron-secret": "secreto-prueba" },
      })
    );
    assert.notEqual(allowed.status, 401);
  } finally {
    if (previous === undefined) delete process.env.CRON_SECRET;
    else process.env.CRON_SECRET = previous;
  }
});
