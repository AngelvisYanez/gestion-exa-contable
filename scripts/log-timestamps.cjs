/**
 * Antepone la fecha (ISO 8601, UTC) a cada escritura de stdout y stderr que empieza una línea.
 * Incidencias usa esa fecha para ubicar los errores de los servicios Node en el tiempo.
 *
 * Solo se marca la primera línea de cada escritura: una pila de error (console.error(err))
 * queda en un único bloque. Si la línea ya trae fecha (salida de un proceso hijo), no se repite.
 *
 * Gestión: lo carga server.js. Despacho y ATI: drop-in de systemd con
 * NODE_OPTIONS=--require=/opt/exa-log-timestamps/log-timestamps.cjs (root, 0644).
 */
"use strict";

const MARCA = Symbol.for("exa.logTimestamps");
const CON_FECHA = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/;

function fecha() {
  return new Date().toISOString().replace(/\.\d{3}Z$/, "Z");
}

function instalar(stream) {
  if (!stream || typeof stream.write !== "function" || stream[MARCA]) return;
  const original = stream.write.bind(stream);
  let inicioDeLinea = true;
  stream.write = function write(chunk, encoding, callback) {
    try {
      const esTexto = typeof chunk === "string";
      if (!esTexto && !Buffer.isBuffer(chunk) && !(chunk instanceof Uint8Array)) {
        return original(chunk, encoding, callback);
      }
      let texto = esTexto ? chunk : Buffer.from(chunk).toString("utf8");
      if (!texto.length) return original(chunk, encoding, callback);
      if (inicioDeLinea && !CON_FECHA.test(texto)) texto = `${fecha()} ${texto}`;
      inicioDeLinea = texto.endsWith("\n");
      if (typeof encoding === "function") return original(texto, encoding);
      return original(texto, esTexto ? encoding : "utf8", callback);
    } catch {
      return original(chunk, encoding, callback);
    }
  };
  stream[MARCA] = true;
}

instalar(process.stdout);
instalar(process.stderr);
