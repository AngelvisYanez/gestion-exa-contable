import assert from "node:assert/strict";
import { it } from "node:test";
import { NextRequest } from "next/server";
import { middleware } from "@/middleware";
import { createSessionToken, SESSION_COOKIE } from "@/lib/auth/session";
import { effectiveRolePermissions, type RolePermissions } from "@/lib/auth/role-permissions";
import type { UserRole } from "@/lib/auth/users";
import { GET, POST, PUT, DELETE } from "./route";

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

function request(path: string, token?: string, init?: { method?: string; body?: Record<string, unknown> }) {
  return new NextRequest(`http://localhost${path}`, {
    method: init?.method || (init?.body ? "POST" : "GET"),
    headers: {
      ...(token ? { cookie: `${SESSION_COOKIE}=${token}` } : {}),
      ...(init?.body ? { "content-type": "application/json" } : {}),
    },
    body: init?.body ? JSON.stringify(init.body) : undefined,
  });
}

it("reserva la configuración del agente de tickets al encargado", async () => {
  const developer = await session("developer");
  const denied = await middleware(request("/configuracion/agente-tickets", developer));
  assert.equal(denied.status, 307);
  assert.equal(new URL(denied.headers.get("location") || "").pathname, "/");

  const manager = await session("manager");
  assert.equal((await middleware(request("/configuracion/agente-tickets", manager))).status, 200);
});

it("rechaza la API de reglas sin sesión o sin permiso de configuración", async () => {
  const developer = await session("developer");
  assert.equal((await GET(request("/api/config/ticket-agente"))).status, 401);
  assert.equal((await GET(request("/api/config/ticket-agente", developer))).status, 403);
  assert.equal(
    (await POST(request("/api/config/ticket-agente", developer, { body: { action: "crear", nombre: "X" } }))).status,
    403
  );
  assert.equal(
    (await PUT(request("/api/config/ticket-agente", developer, { method: "PUT", body: { Reg_Cod: 1, activa: false } }))).status,
    403
  );
  assert.equal((await DELETE(request("/api/config/ticket-agente?Reg_Cod=1", developer, { method: "DELETE" }))).status, 403);
});

it("valida el cuerpo de una regla nueva antes de persistir", async () => {
  const manager = await session("manager");
  const res = await POST(
    request("/api/config/ticket-agente", manager, {
      body: { action: "crear", nombre: "", origen: "todos", modo: "manual", acciones: [], destino: "equipo" },
    })
  );
  assert.equal(res.status, 400);
});
