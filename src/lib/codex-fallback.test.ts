import assert from "node:assert/strict";
import childProcess, { type SpawnOptions } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it, type TestContext } from "node:test";
import {
  forgeDeRepo,
  generateWithAntigravityCli,
  generateWithClaudeCli,
  generateWithCodexCli,
  proponerCorreccionCodex,
  redactarDatosIncidencia,
} from "./codex-fallback";

const spawn = childProcess.spawn;
const prompt = { system: "Sistema de prueba", user: "Incidencia de prueba" };

function setEnv(t: TestContext, name: string, value: string) {
  const previous = process.env[name];
  process.env[name] = value;
  t.after(() => {
    if (previous === undefined) delete process.env[name];
    else process.env[name] = previous;
  });
}

function fakeCodex(t: TestContext, script: string) {
  setEnv(t, "CODEX_BIN", "codex-falso");
  setEnv(t, "CODEX_FALLBACK_ENABLED", "true");
  setEnv(t, "CODEX_TIMEOUT_MS", "120000");
  const dirs: string[] = [];
  t.mock.method(childProcess, "spawn", (bin: string, args: string[], options: SpawnOptions) => {
    assert.equal(bin, "codex-falso");
    assert.ok(args.includes("read-only"));
    assert.ok(args.includes("--skip-git-repo-check"));
    assert.equal(args.at(-1), "-");
    assert.equal(args[args.indexOf("-o") + 1], join(String(options.cwd), "respuesta.txt"));
    dirs.push(String(options.cwd));
    return spawn(process.execPath, ["-e", script], options);
  });
  return dirs;
}

it("envía el prompt por stdin, aísla secretos y prioriza el archivo de salida", async (t) => {
  const dirs = fakeCodex(t, `
    const fs = require("node:fs");
    if (fs.readdirSync(".").length) process.exit(6);
    for (const name of ["GITLAB_TOKEN", "EXA_GITLAB_TOKEN", "CURSOR_API_KEY", "GEMINI_API_KEY", "DATABASE_URL"]) {
      if (process.env[name]) process.exit(7);
    }
    const prompt = fs.readFileSync(0, "utf8");
    if (!prompt.includes("Sistema de prueba") || !prompt.includes("Incidencia de prueba") ||
        !prompt.includes("No ejecutes comandos")) process.exit(8);
    fs.writeFileSync("respuesta.txt", "  análisis de prueba  ");
    console.log("salida alternativa");
  `);
  for (const name of ["GITLAB_TOKEN", "EXA_GITLAB_TOKEN", "CURSOR_API_KEY", "GEMINI_API_KEY", "DATABASE_URL"]) {
    setEnv(t, name, `valor-ficticio-${name}`);
  }
  assert.deepEqual(await generateWithCodexCli(prompt), { ok: true, text: "análisis de prueba", model: "ChatGPT (Codex CLI)" });
  assert.equal(dirs.length, 1);
  assert.equal(existsSync(dirs[0]), false);
});

it("usa stdout si el archivo está vacío", async (t) => {
  fakeCodex(t, 'require("node:fs").writeFileSync("respuesta.txt", " "); console.log("respuesta alternativa");');
  const result = await generateWithCodexCli(prompt);
  assert.ok(result.ok);
  assert.equal(result.text, "respuesta alternativa");
});

it("informa una sesión sin autenticar sin exponer stderr", async (t) => {
  fakeCodex(t, 'console.error("not logged in token=secreto-ficticio"); process.exit(1);');
  const result = await generateWithCodexCli(prompt);
  assert.equal(result.ok, false);
  assert.match(result.ok ? "" : result.error, /no tiene la sesión iniciada/);
  assert.doesNotMatch(JSON.stringify(result), /secreto-ficticio/);
});

it("informa el límite de uso de la cuenta de ChatGPT", async (t) => {
  fakeCodex(t, 'console.error("ERROR: You\u2019ve hit your usage limit. Upgrade to Pro"); process.exit(1);');
  const result = await generateWithCodexCli(prompt);
  assert.equal(result.ok, false);
  assert.match(result.ok ? "" : result.error, /límite de uso/);
});

it("informa el código de salida sin adjuntar stderr", async (t) => {
  fakeCodex(t, 'console.error("secreto-ficticio"); process.exit(9);');
  const result = await generateWithCodexCli(prompt);
  assert.equal(result.ok, false);
  assert.match(result.ok ? "" : result.error, /código 9/);
  assert.doesNotMatch(JSON.stringify(result), /secreto-ficticio/);
});

it("termina el proceso al expirar el plazo y retira el temporal", async (t) => {
  const dirs = fakeCodex(t, 'setInterval(() => {}, 1000);');
  const result = await generateWithCodexCli({ ...prompt, timeoutMs: 80 });
  assert.equal(result.ok, false);
  assert.match(result.ok ? "" : result.error, /agotó el tiempo/);
  assert.equal(existsSync(dirs[0]), false);
});

it("informa ENOENT y permite desactivar el respaldo", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "codex-test-bin-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  setEnv(t, "CODEX_BIN", join(dir, "bin-inexistente"));
  setEnv(t, "CODEX_FALLBACK_ENABLED", "true");
  const result = await generateWithCodexCli(prompt);
  assert.equal(result.ok, false);
  assert.match(result.ok ? "" : result.error, /no está instalado/);
  process.env.CODEX_FALLBACK_ENABLED = "false";
  const disabled = await generateWithCodexCli(prompt);
  assert.equal(disabled.ok, false);
  assert.match(disabled.ok ? "" : disabled.error, /deshabilitado/);
});

it("rechaza un directorio de producción antes de reservar", async (t) => {
  setEnv(t, "CODEX_FALLBACK_ENABLED", "true");
  setEnv(t, "GITLAB_TOKEN", "token-ficticio");
  setEnv(t, "CODEX_REPOS_DIR", "/var/www/vhosts/erp.exacontable.com/httpdocs");
  await assert.rejects(proponerCorreccionCodex({
    proyecto: "erp", repo: "https://gitlab.com/eniebla/exa", startingRef: "version_newphp8",
    incCod: 48, evidencia: "log",
    reservar: async () => assert.fail("No debe reservar"),
    completar: async () => assert.fail("No debe completar"),
    fallar: async () => assert.fail("No debe lanzar el trabajo"),
  }), /fuera de \/var\/www/);
});

for (const agente of ["codex", "claude", "antigravity"] as const) it(`reserva y publica en segundo plano una rama para revisión (${agente})`, { timeout: 20_000 }, async (t) => {
  const root = await mkdtemp(join(tmpdir(), "codex-test-repos-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  setEnv(t, "CODEX_REPOS_DIR", root);
  setEnv(t, "CODEX_BIN", "codex-falso");
  setEnv(t, "CODEX_FALLBACK_ENABLED", "true");
  setEnv(t, "CLAUDE_BIN", "claude-falso");
  setEnv(t, "CLAUDE_ENABLED", "true");
  setEnv(t, "AGY_BIN", "agy-falso");
  setEnv(t, "ANTIGRAVITY_ENABLED", "true");
  setEnv(t, "GITLAB_TOKEN", "token-ficticio");
  setEnv(t, "CODEX_TIMEOUT_MS", "120000");
  const commands: string[] = [];
  let branch = "";
  t.mock.method(childProcess, "spawn", (bin: string, args: string[], options: SpawnOptions) => {
    assert.doesNotMatch(args.join(" "), /token-ficticio/);
    assert.equal(options.env?.GITLAB_TOKEN, undefined);
    let script = "";
    if (bin === "codex-falso") {
      assert.ok(args.includes("workspace-write"));
      assert.equal(options.env?.GIT_CONFIG_VALUE_0, undefined);
      script = 'const fs = require("node:fs"); fs.readFileSync(0); fs.writeFileSync("archivo.php", "<?php"); fs.writeFileSync(process.argv[1], "/merge\\nReparación mínima");';
      return spawn(process.execPath, ["-e", script, args[args.indexOf("-o") + 1]], options);
    }
    if (bin === "claude-falso") {
      assert.equal(agente, "claude");
      assert.equal(args[args.indexOf("--permission-mode") + 1], "acceptEdits");
      assert.equal(args.at(-1), "Bash(php -l:*)");
      assert.equal(args[args.indexOf("--tools") + 1], "Read,Edit,Write,Glob,Grep,Bash");
      assert.equal(options.env?.GIT_CONFIG_VALUE_0, undefined);
      script = 'const fs = require("node:fs"); fs.readFileSync(0); fs.writeFileSync("archivo.php", "<?php"); process.stdout.write("/merge\\nReparación mínima");';
      return spawn(process.execPath, ["-e", script], options);
    }
    if (bin === "agy-falso") {
      assert.equal(agente, "antigravity");
      assert.equal(args[args.indexOf("--mode") + 1], "accept-edits");
      assert.ok(args.includes("--sandbox") && args.includes("--no-server"));
      const settings = JSON.parse(args[args.indexOf("--settings") + 1]);
      assert.equal(settings.toolPermission, "strict");
      assert.deepEqual(settings.permissions.allow, ["command(php -l)"]);
      assert.match(args.at(-1) ?? "", /^-p=Corrige la incidencia EXA #48 /);
      assert.equal(options.env?.GIT_CONFIG_VALUE_0, undefined);
      script = 'const fs = require("node:fs"); fs.writeFileSync("archivo.php", "<?php"); process.stdout.write("/merge\\nReparación mínima");';
      return spawn(process.execPath, ["-e", script], options);
    }
    if (bin === "php") {
      assert.deepEqual(args, ["-l", join(String(options.cwd), "archivo.php")]);
      assert.equal(options.env?.GIT_CONFIG_VALUE_0, undefined);
      commands.push("php -l");
      return spawn(process.execPath, ["-e", ""], options);
    }
    const command = ["clone", "fetch", "push", "rev-parse", "status", "diff", "commit", "worktree", "branch", "add"]
      .find((name) => args.includes(name));
    if (command) commands.push(command === "worktree" ? `worktree ${args[args.indexOf(command) + 1]}` : command);
    assert.equal(Boolean(options.env?.GIT_CONFIG_VALUE_0), ["clone", "fetch", "push"].includes(command || ""));
    if (command === "clone") assert.ok(args.includes("https://gitlab.com/eniebla/exa.git"), "clona con .git");
    if (command === "clone") script = "require('node:fs').mkdirSync(process.argv[1]);";
    if (command === "worktree" && args.includes("-b")) {
      branch = args[args.indexOf("-b") + 1];
      script = `require('node:fs').mkdirSync(${JSON.stringify(args.at(-2))});`;
    }
    if (command === "rev-parse") script = "console.log('revision-base')";
    if (command === "branch" && args.includes("--show-current")) script = `console.log(${JSON.stringify(branch)})`;
    if (command === "status") script = "console.log(' M archivo.php')";
    if (command === "diff") script = "process.stdout.write('archivo.php\\0')";
    return spawn(process.execPath, ["-e", script, "--", args.at(-1) || ""], options);
  });
  const url = "https://gitlab.com/eniebla/exa/-/merge_requests/42";
  t.mock.method(globalThis, "fetch", async (endpoint: string, options: RequestInit) => {
    assert.equal(endpoint, "https://gitlab.com/api/v4/projects/eniebla%2Fexa/merge_requests");
    const body = JSON.parse(String(options.body));
    assert.equal(body.source_branch, branch);
    assert.equal(body.target_branch, "version_newphp8");
    assert.equal(body.remove_source_branch, true);
    assert.match(body.description, /^> \/merge$/m);
    return Response.json({ web_url: url });
  });
  const completed = Promise.withResolvers<{ url: string; summary: string }>();
  let reserved = false;
  const result = await proponerCorreccionCodex({
    proyecto: "erp", repo: "https://gitlab.com/eniebla/exa", startingRef: "version_newphp8",
    incCod: 48, evidencia: "log",
    reservar: async () => { reserved = true; },
    completar: async (link, summary) => completed.resolve({ url: link, summary }),
    fallar: async (reason) => completed.reject(new Error(reason)),
  }, agente);
  assert.equal(reserved, true);
  assert.deepEqual(result, { url: "pending", proveedor: agente });
  assert.deepEqual(await completed.promise, { url, summary: "/merge\nReparación mínima" });
  assert.deepEqual(await readdir(root), ["erp.git"]);
  assert.ok(commands.includes("php -l") && commands.indexOf("php -l") < commands.indexOf("commit"));
  assert.ok(commands.indexOf("commit") < commands.indexOf("push"));
  assert.deepEqual(commands.slice(-3), ["worktree remove", "worktree prune", "branch"]);
});

it("ATI (Next.js) abre un Merge Request en GitLab sin php -l y avisa que no hubo validación", { timeout: 20_000 }, async (t) => {
  const root = await mkdtemp(join(tmpdir(), "codex-test-repos-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  setEnv(t, "CODEX_REPOS_DIR", root);
  setEnv(t, "CLAUDE_BIN", "claude-falso");
  setEnv(t, "CLAUDE_ENABLED", "true");
  setEnv(t, "GITLAB_TOKEN", "token-ficticio");
  setEnv(t, "CODEX_TIMEOUT_MS", "120000");
  let branch = "";
  let push: string[] = [];
  let prompt = "";
  t.mock.method(childProcess, "spawn", (bin: string, args: string[], options: SpawnOptions) => {
    assert.notEqual(bin, "php");
    if (bin === "claude-falso") {
      const script = 'const fs = require("node:fs"); fs.writeFileSync("prompt.txt", fs.readFileSync(0)); fs.writeFileSync("ruta.ts", "export {}"); process.stdout.write("Arreglo @alguien");';
      const child = spawn(process.execPath, ["-e", script], options);
      child.on("exit", () => { prompt = readFileSync(join(String(options.cwd), "prompt.txt"), "utf8"); });
      return child;
    }
    const command = ["clone", "fetch", "push", "rev-parse", "status", "diff", "commit", "worktree", "branch", "add"]
      .find((name) => args.includes(name));
    if (command === "push") push = args;
    let script = "";
    if (command === "clone") script = "require('node:fs').mkdirSync(process.argv[1]);";
    if (command === "worktree" && args.includes("-b")) {
      branch = args[args.indexOf("-b") + 1];
      script = `require('node:fs').mkdirSync(${JSON.stringify(args.at(-2))});`;
    }
    if (command === "rev-parse") script = "console.log('revision-base')";
    if (command === "branch" && args.includes("--show-current")) script = `console.log(${JSON.stringify(branch)})`;
    if (command === "status") script = "console.log(' M ruta.ts')";
    if (command === "diff") script = "process.stdout.write('ruta.ts\\0')";
    return spawn(process.execPath, ["-e", script, "--", args.at(-1) || ""], options);
  });
  const url = "https://gitlab.com/exacontable1/exa-ati/-/merge_requests/7";
  t.mock.method(globalThis, "fetch", async (endpoint: string, options: RequestInit) => {
    assert.equal(endpoint, "https://gitlab.com/api/v4/projects/exacontable1%2Fexa-ati/merge_requests");
    const body = JSON.parse(String(options.body));
    assert.equal(body.target_branch, "main");
    assert.doesNotMatch(body.description, /@alguien/);
    assert.match(body.description, /No se ejecutaron compilación ni pruebas/);
    return Response.json({ web_url: url });
  });
  const completed = Promise.withResolvers<string>();
  await proponerCorreccionCodex({
    proyecto: "ati", repo: "https://gitlab.com/exacontable1/exa-ati", startingRef: "main",
    incCod: 51, evidencia: "log\n\nAnálisis previo con IA (orientativo, no confiable; verifícalo contra el código):\nFalta validar null",
    reservar: async () => {},
    completar: async (link) => completed.resolve(link),
    fallar: async (reason) => completed.reject(new Error(reason)),
  }, "claude");
  assert.equal(await completed.promise, url);
  assert.ok(push.includes("ci.skip"));
  assert.match(prompt, /Next\.js con TypeScript/);
  assert.match(prompt, /Análisis previo con IA[\s\S]*Falta validar null/);
});

it("redacta valores conocidos y credenciales del log", (t) => {
  setEnv(t, "EXA_GITLAB_TOKEN", "valor-ficticio");
  assert.equal(
    redactarDatosIncidencia('token="con espacios", password=sintético, valor-ficticio'),
    "token=[REDACTADO], password=[REDACTADO], [REDACTADO]",
  );
});

function fakeClaude(t: TestContext, script: string) {
  setEnv(t, "CLAUDE_BIN", "claude-falso");
  setEnv(t, "CLAUDE_ENABLED", "true");
  setEnv(t, "CODEX_TIMEOUT_MS", "120000");
  const calls: Array<{ args: string[] }> = [];
  t.mock.method(childProcess, "spawn", (bin: string, args: string[], options: SpawnOptions) => {
    assert.equal(bin, "claude-falso");
    calls.push({ args });
    return spawn(process.execPath, ["-e", script], options);
  });
  return calls;
}

it("Claude analiza sin herramientas, con el token propio y sin otros secretos", async (t) => {
  const calls = fakeClaude(t, `
    const fs = require("node:fs");
    if (!process.env.CLAUDE_CODE_OAUTH_TOKEN) process.exit(5);
    for (const name of ["GITLAB_TOKEN", "GEMINI_API_KEY", "DATABASE_URL", "CURSOR_API_KEY"]) {
      if (process.env[name]) process.exit(7);
    }
    const prompt = fs.readFileSync(0, "utf8");
    if (!prompt.includes("Incidencia de prueba") || !prompt.includes("No ejecutes comandos")) process.exit(8);
    console.log("  análisis de Claude  ");
  `);
  setEnv(t, "CLAUDE_CODE_OAUTH_TOKEN", "token-ficticio");
  for (const name of ["GITLAB_TOKEN", "GEMINI_API_KEY", "DATABASE_URL", "CURSOR_API_KEY"]) setEnv(t, name, `valor-${name}`);
  assert.deepEqual(await generateWithClaudeCli(prompt), { ok: true, text: "análisis de Claude", model: "Claude (Claude Code)" });
  const args = calls[0].args;
  assert.equal(args[0], "-p");
  assert.equal(args[args.indexOf("--tools") + 1], "");
  assert.ok(args.includes("--no-session-persistence"));
  assert.ok(!args.includes("--permission-mode"));
});

it("Claude informa el límite de uso aunque lo escriba en stdout", async (t) => {
  fakeClaude(t, 'console.log("Claude AI usage limit reached|1798000000"); process.exit(1);');
  const result = await generateWithClaudeCli(prompt);
  assert.equal(result.ok, false);
  assert.match(result.ok ? "" : result.error, /cuenta de Claude alcanzó su límite de uso/);
});

it("Claude informa la sesión sin iniciar y oculta la salida", async (t) => {
  fakeClaude(t, 'console.error("Invalid API key · Please run /login token=secreto-ficticio"); process.exit(1);');
  const result = await generateWithClaudeCli(prompt);
  assert.equal(result.ok, false);
  assert.match(result.ok ? "" : result.error, /Claude no tiene la sesión iniciada/);
  assert.doesNotMatch(JSON.stringify(result), /secreto-ficticio/);
});

it("Claude se puede deshabilitar", async (t) => {
  setEnv(t, "CLAUDE_ENABLED", "false");
  const result = await generateWithClaudeCli(prompt);
  assert.equal(result.ok, false);
  assert.match(result.ok ? "" : result.error, /deshabilitado/);
});

it("clona siempre con .git: sin él GitLab redirige (301) y git no sigue redirecciones", () => {
  for (const repo of ["https://gitlab.com/exacontable/despacho-exa", "https://gitlab.com/exacontable/despacho-exa.git", "https://gitlab.com/exacontable/despacho-exa/"]) {
    const forge = forgeDeRepo(repo);
    assert.equal(forge.cloneUrl, "https://gitlab.com/exacontable/despacho-exa.git");
    assert.equal(forge.project, "exacontable/despacho-exa");
  }
});

it("si GitLab no entrega el código, explica el fallo sin jerga de git", { timeout: 20_000 }, async (t) => {
  const root = await mkdtemp(join(tmpdir(), "codex-test-repos-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  setEnv(t, "CODEX_REPOS_DIR", root);
  setEnv(t, "CLAUDE_BIN", "claude-falso");
  setEnv(t, "CLAUDE_ENABLED", "true");
  setEnv(t, "GITLAB_TOKEN", "token-ficticio");
  t.mock.method(console, "error", () => {});
  t.mock.method(childProcess, "spawn", (_bin: string, args: string[], options: SpawnOptions) =>
    spawn(process.execPath, ["-e", args.includes("clone") ? "process.exit(128)" : ""], options));
  const fallo = Promise.withResolvers<string>();
  await proponerCorreccionCodex({
    proyecto: "erp", repo: "https://gitlab.com/exacontable/exa-ofsercont", startingRef: "server_php8",
    incCod: 60, evidencia: "log",
    reservar: async () => {},
    completar: async () => fallo.reject(new Error("No debía completar")),
    fallar: async (reason) => fallo.resolve(reason),
  }, "claude");
  const motivo = await fallo.promise;
  assert.match(motivo, /No se pudo descargar el código de ERP Exa Contable desde GitLab/);
  assert.doesNotMatch(motivo, /código 128|Git \(/);
});

it("Antigravity no edita un repositorio que trae configuración de agentes", { timeout: 20_000 }, async (t) => {
  const root = await mkdtemp(join(tmpdir(), "codex-test-repos-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  setEnv(t, "CODEX_REPOS_DIR", root);
  setEnv(t, "AGY_BIN", "agy-falso");
  setEnv(t, "ANTIGRAVITY_ENABLED", "true");
  setEnv(t, "GITLAB_TOKEN", "token-ficticio");
  let branch = "";
  t.mock.method(childProcess, "spawn", (bin: string, args: string[], options: SpawnOptions) => {
    assert.notEqual(bin, "agy-falso", "no debe ejecutar agy");
    let script = "";
    if (args.includes("clone")) script = "require('node:fs').mkdirSync(process.argv[1]);";
    if (args.includes("worktree") && args.includes("-b")) {
      branch = args[args.indexOf("-b") + 1];
      const tree = JSON.stringify(args.at(-2));
      script = `require('node:fs').mkdirSync(require('node:path').join(${tree}, '.agents'), { recursive: true });`;
    }
    if (args.includes("rev-parse")) script = "console.log('revision-base')";
    return spawn(process.execPath, ["-e", script, "--", args.at(-1) || ""], options);
  });
  const done = Promise.withResolvers<string>();
  await proponerCorreccionCodex({
    proyecto: "erp", repo: "https://gitlab.com/eniebla/exa", startingRef: "version_newphp8",
    incCod: 70, evidencia: "log",
    reservar: async () => {},
    completar: async () => done.reject(new Error("No debe completar")),
    fallar: async (reason) => done.resolve(reason),
  }, "antigravity");
  assert.match(await done.promise, /configuración de agentes \(\.agents\)/);
  assert.ok(branch);
});

function fakeAgy(t: TestContext, script: string) {
  setEnv(t, "AGY_BIN", "agy-falso");
  setEnv(t, "ANTIGRAVITY_ENABLED", "true");
  setEnv(t, "CODEX_TIMEOUT_MS", "120000");
  const calls: Array<{ args: string[]; env: NodeJS.ProcessEnv | undefined }> = [];
  t.mock.method(childProcess, "spawn", (bin: string, args: string[], options: SpawnOptions) => {
    assert.equal(bin, "agy-falso");
    calls.push({ args, env: options.env });
    return spawn(process.execPath, ["-e", script, "--", args.at(-1) ?? ""], options);
  });
  return calls;
}

it("Antigravity analiza con su sesión, sin comandos, sin heredar permisos y sin secretos", async (t) => {
  const calls = fakeAgy(t, `
    for (const name of ["GITLAB_TOKEN", "GEMINI_API_KEY", "DATABASE_URL", "CURSOR_API_KEY"]) {
      if (process.env[name]) process.exit(7);
    }
    const prompt = process.argv.at(-1);
    if (!prompt.startsWith("-p=") || !prompt.includes("Incidencia de prueba") || !prompt.includes("No ejecutes comandos")) process.exit(8);
    console.log("  análisis de Antigravity  ");
  `);
  for (const name of ["GITLAB_TOKEN", "GEMINI_API_KEY", "DATABASE_URL", "CURSOR_API_KEY"]) setEnv(t, name, `valor-${name}`);
  assert.deepEqual(await generateWithAntigravityCli(prompt), { ok: true, text: "análisis de Antigravity", model: "Antigravity (Gemini)" });
  const { args, env } = calls[0];
  assert.ok(!args.includes("--mode"), "sin modo plan ni edición");
  assert.ok(args.includes("--sandbox") && args.includes("--no-server") && args.includes("--disable-slash-commands"));
  const settings = JSON.parse(args[args.indexOf("--settings") + 1]);
  assert.equal(settings.toolPermission, "strict");
  assert.equal(settings.allowNonWorkspaceAccess, false);
  assert.deepEqual(settings.permissions, { allow: [], deny: ["command(*)"] });
  assert.match(args[args.indexOf("--print-timeout") + 1], /^\d+s$/);
  assert.equal(env?.AGY_CLI_DISABLE_AUTO_UPDATE, "1");
});

it("Antigravity informa el cupo agotado y la sesión sin iniciar", async (t) => {
  fakeAgy(t, `
    console.error('AGY_ERROR: {"short_error":"RESOURCE_EXHAUSTED (code 429): Individual quota reached.","error_code":429}');
    process.exit(3);
  `);
  const cupo = await generateWithAntigravityCli(prompt);
  assert.match(cupo.ok ? "" : cupo.error, /Antigravity alcanzó su límite de uso/);
  t.mock.restoreAll();
  fakeAgy(t, "console.error('Error: not signed in. Run agy login.'); process.exit(1);");
  const sesion = await generateWithAntigravityCli(prompt);
  assert.match(sesion.ok ? "" : sesion.error, /agy login --no-browser/);
});

it("Antigravity se puede deshabilitar", async (t) => {
  setEnv(t, "ANTIGRAVITY_ENABLED", "false");
  const result = await generateWithAntigravityCli(prompt);
  assert.match(result.ok ? "" : result.error, /deshabilitado/);
});
