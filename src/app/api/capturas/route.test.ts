import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { it } from "node:test";
import { NextRequest } from "next/server";
import { createMonitorSessionToken, createSessionToken, SESSION_COOKIE } from "@/lib/auth/session";
import type { UserRole } from "@/lib/auth/users";
import { GET } from "./[...path]/route";

it("las capturas piden sesión propia o Monitoreo; las evidencias siguen por su enlace", async (t) => {
  const previo = { dir: process.env.CAPTURES_DIR, secreto: process.env.AUTH_SECRET };
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "exa-capturas-"));
  process.env.CAPTURES_DIR = dir;
  process.env.AUTH_SECRET = "secreto-de-prueba";
  t.after(() => {
    fs.rmSync(dir, { recursive: true, force: true });
    if (previo.dir === undefined) delete process.env.CAPTURES_DIR; else process.env.CAPTURES_DIR = previo.dir;
    if (previo.secreto === undefined) delete process.env.AUTH_SECRET; else process.env.AUTH_SECRET = previo.secreto;
  });
  for (const rel of ["2026-12-29/dev_7_101500_abc.jpg", "evidencias/2026-12-29/tar_1_x.jpg"]) {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), "x");
  }
  const user = (role: UserRole, perCod: number) => ({
    username: "1712345678", cedula: "1712345678", name: "P", role, projects: ["exa"], teamName: "",
    perCod, usuCod: 70, prsCod: 1, empCod: 96, dbDis: "exa",
  });
  const pedir = async (rel: string, headers: Record<string, string> = {}) =>
    (await GET(new NextRequest(`http://localhost/api/capturas/monitoreo/${rel}`, { headers }), {
      params: Promise.resolve({ path: ["monitoreo", ...rel.split("/")] }),
    })).status;
  const web = async (role: UserRole, perCod: number) => ({ cookie: `${SESSION_COOKIE}=${await createSessionToken(user(role, perCod))}` });
  const captura = "2026-12-29/dev_7_101500_abc.jpg";

  assert.equal(await pedir(captura), 401);
  assert.equal(await pedir(captura, await web("developer", 8)), 403);
  assert.equal(await pedir(captura, await web("developer", 7)), 200);
  assert.equal(await pedir(captura, await web("manager", 1)), 200);
  assert.equal(await pedir(captura, { "x-exa-monitor-session": (await createMonitorSessionToken(user("developer", 7)))! }), 200);
  assert.equal(await pedir("evidencias/2026-12-29/tar_1_x.jpg"), 200);
});
