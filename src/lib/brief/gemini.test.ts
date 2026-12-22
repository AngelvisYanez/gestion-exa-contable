import assert from "node:assert/strict";
import { it } from "node:test";
import { generateWithGemini } from "./gemini";

const input = { system: "Instrucción de prueba", user: "Solicitud de prueba" };
const success = () => Response.json({ candidates: [{ content: { parts: [{ text: "Resultado" }] } }] });
const failure = (status: number, retryAfter = "0") => new Response("Detalle interno del proveedor", {
  status,
  headers: { "Retry-After": retryAfter },
});

it("usa el respaldo solo para errores temporales y oculta el detalle del proveedor", async (t) => {
  const fetchMock = t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    models.push(url.split("/").at(-1)!.split(":")[0]);
    assert.equal(new Headers(init.headers).get("x-goog-api-key"), "test-key");
    return responses.shift()!();
  });
  const settings = {
    BRIEF_LLM_ENABLED: "1",
    GEMINI_API_KEY: "test-key",
    GEMINI_MODEL: "principal",
    GEMINI_FALLBACK_MODEL: "respaldo",
  };
  const previous = Object.fromEntries(Object.keys(settings).map((key) => [key, process.env[key]]));
  Object.assign(process.env, settings);
  t.after(() => {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  const models: string[] = [];
  let responses: Array<() => Response> = [];
  async function generate(expectedModels: string[], ...next: Array<() => Response>) {
    models.length = 0;
    responses = next;
    const result = await generateWithGemini(input);
    assert.deepEqual(models, expectedModels);
    assert.equal(result.attempts, expectedModels.length);
    return result;
  }

  assert.deepEqual(await generate(["principal"], success), {
    ok: true, text: "Resultado", model: "principal", attempts: 1,
  });
  for (const status of [429, 502, 503, 504]) {
    assert.deepEqual(await generate(["principal", "respaldo"], () => failure(status), success), {
      ok: true, text: "Resultado", model: "respaldo", attempts: 2,
    });
  }
  assert.deepEqual(await generate(["principal", "respaldo"], () => failure(503), () => failure(503)), {
    ok: false,
    text: "",
    model: "respaldo",
    attempts: 2,
    status: 503,
    error: "El análisis con IA no está disponible en este momento. Vuelve a intentarlo en unos minutos.",
  });
  for (const status of [400, 401, 403, 404]) {
    const result = await generate(["principal"], () => failure(status));
    assert.equal(result.ok, false);
    if (result.ok) assert.fail("Se esperaba un rechazo del proveedor");
    assert.equal(result.status, 502);
    assert.doesNotMatch(result.error, /Detalle interno/);
  }
  await generate(["principal"], () => failure(429, "60"));
  await generate(["principal"], () => failure(503, new Date(Date.now() + 60_000).toUTCString()));

  models.length = 0;
  responses = [() => failure(503), success];
  const singleAttempt = await generateWithGemini({ ...input, retries: 0 });
  assert.equal(singleAttempt.ok, false);
  assert.deepEqual(models, ["principal"]);

  models.length = 0;
  responses = [() => failure(503), success];
  assert.equal((await generateWithGemini({ ...input, profile: "support" })).model, "principal");
  assert.deepEqual(models, ["respaldo", "principal"]);

  for (const fallbackModel of ["", "principal"]) {
    process.env.GEMINI_FALLBACK_MODEL = fallbackModel;
    await generate(["principal"], () => failure(503));
    models.length = 0;
    responses = [success];
    await generateWithGemini({ ...input, profile: "support" });
    assert.deepEqual(models, ["principal"]);
  }
  const callsBeforeDeadline = fetchMock.mock.callCount();
  assert.equal((await generateWithGemini({ ...input, deadline: performance.now() })).attempts, 0);
  assert.equal(fetchMock.mock.callCount(), callsBeforeDeadline);
});

it("aborta el intento al agotarse el tiempo y usa el respaldo", async (t) => {
  const previous = { ...process.env };
  Object.assign(process.env, {
    BRIEF_LLM_ENABLED: "1",
    GEMINI_API_KEY: "test-key",
    GEMINI_MODEL: "principal",
    GEMINI_FALLBACK_MODEL: "respaldo",
  });
  t.after(() => {
    process.env = previous;
  });

  const timers = t.mock.method(globalThis, "setTimeout", (callback: () => void, delay: number) =>
    setImmediate(() => {
      if (delay === 25_000 || delay === 250) callback();
    }),
  );
  t.mock.method(globalThis, "clearTimeout", (handle: NodeJS.Immediate) => clearImmediate(handle));
  const fetchMock = t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    if (url.includes("/respaldo:")) return success();
    return new Promise<Response>((_, reject) => {
      init.signal!.addEventListener("abort", () => reject(init.signal!.reason), { once: true });
    });
  });
  const result = await generateWithGemini(input);
  assert.equal(result.ok, true);
  assert.equal(result.model, "respaldo");
  assert.equal(fetchMock.mock.callCount(), 2);
  assert.deepEqual(timers.mock.calls.map((call) => call.arguments[1]), [25_000, 250, 25_000]);
});
