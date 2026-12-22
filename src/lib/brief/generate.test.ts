import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";
import { getPrisma } from "@/lib/db";
import { generateTareaBrief, type GenerateBriefInput } from "./generate";

it("entrega el brief local si ambos modelos fallan y atribuye la reparación al modelo que respondió", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "exa-test-brief-"));
  const settings = {
    DOCS_DIR: join(dir, "docs"),
    CAPTURES_DIR: join(dir, "capturas"),
    EXA_OFSERCONT_ROOT: dir,
    BRIEF_PDF_PYTHON: join(dir, "python-no-instalado"),
    BRIEF_LLM_ENABLED: "1",
    GEMINI_API_KEY: "test-key",
    GEMINI_MODEL: "principal",
    GEMINI_FALLBACK_MODEL: "respaldo",
    WHATSAPP_ENABLED: "0",
    ULTRAMSG_ENABLED: "0",
  };
  const previous = Object.fromEntries(Object.keys(settings).map((key) => [key, process.env[key]]));
  Object.assign(process.env, settings);
  t.after(() => {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    rmSync(dir, { recursive: true, force: true });
  });

  const prisma = getPrisma("exa");
  Object.defineProperties(prisma, {
    $queryRawUnsafe: { value: async (sql: string) => {
      if (sql.startsWith("SHOW COLUMNS")) return [{ Field: "columna" }];
      if (sql.includes("FOR UPDATE")) return [{ Tar_Descripcion: null }];
      return [];
    } },
    $executeRawUnsafe: { value: async () => 1 },
    $transaction: { value: async (run: (tx: typeof prisma) => unknown) => run(prisma) },
  });

  const markdown = [
    "## Qué tiene que quedar resuelto",
    "## Flujo",
    "## Alcance funcional",
    "## Impacto",
    "## Plan de trabajo",
  ].map((heading) => `${heading}\n\n${"Verificar los datos y documentar el resultado en la tarea. ".repeat(3).trim()}`).join("\n\n");
  const models: string[] = [];
  let answers: Array<string | null> = [null, null];
  t.mock.method(globalThis, "fetch", async (url: string) => {
    models.push(url.split("/").at(-1)!.split(":")[0]);
    const text = answers.shift();
    return text
      ? Response.json({ candidates: [{ content: { parts: [{ text }] } }] })
      : new Response("This model is currently experiencing high demand.", { status: 503, headers: { "Retry-After": "0" } });
  });

  const input: GenerateBriefInput = {
    dbDis: "exa",
    tarCod: 42,
    titulo: "Brief de prueba",
    descripcion: "Revisar el flujo de facturación.",
    proceso: "Facturación",
    modulo: "Ventas",
    directorio: "ventas",
    tipo: "mejora",
  };
  const local = await generateTareaBrief(input);
  assert.deepEqual(models, ["principal", "respaldo"]);
  assert.equal(local.llm.ok, false);
  assert.equal(local.llm.model, null);
  assert.equal(local.adjuntos.length, 2);
  assert.match(local.llm.note, /plantilla local/);
  const localMarkdown = readFileSync(local.mdPath, "utf8");
  assert.match(localMarkdown, /Se usó la plantilla local/);
  assert.match(localMarkdown, /Revisar el flujo de facturación/);
  assert.doesNotMatch(localMarkdown, /high demand/);
  assert.equal(readFileSync(local.pdfPath).subarray(0, 5).toString(), "%PDF-");

  models.length = 0;
  answers = ["Breve respuesta sin secciones.", null, markdown];
  const repaired = await generateTareaBrief({ ...input, tarCod: 43 });
  assert.deepEqual(models, ["principal", "principal", "respaldo"]);
  assert.equal(repaired.llm.ok, true);
  assert.equal(repaired.llm.model, "respaldo");
  assert.equal(readFileSync(repaired.mdPath, "utf8"), markdown);
});
