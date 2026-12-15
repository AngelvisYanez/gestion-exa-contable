import { createHash } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import { getPrisma } from "@/lib/db";
import { ensurePanelUsuarios, listEmpresaUsuarios } from "@/lib/panel-usuarios";
import { fechaEnZona } from "@/lib/timezone";
import { whatsappDbDis } from "./gestion-wa-store";
import { sendGestionWhatsappMessage, type GestionWhatsappConfig, type WhatsappDispatchLogEntry } from "./gestion-whatsapp";
import { cargarRendimientoDiario, cargarTelefonosEncargados } from "./reporte-rendimiento-diario";

type Estado = "reservado" | "enviado" | "rechazado" | "incierto";
const CONTEOS_VACIOS = { enviados: 0, yaEnviados: 0, rechazados: 0, inciertos: 0, enCurso: 0 };

function registroEnvios(prisma: PrismaClient, fecha: string) {
  return {
    async reservar(destino: string, parte: number): Promise<Estado | "adquirido"> {
      const hash = createHash("sha256").update(destino).digest("hex");
      await prisma.$executeRawUnsafe(
        `INSERT INTO aud_dev_rendimiento_envio (Fecha, Destino, Parte, Estado, Actualizado)
         VALUES (?, ?, ?, 'rechazado', UTC_TIMESTAMP())
         ON DUPLICATE KEY UPDATE Parte = Parte`,
        fecha, hash, parte
      );
      const reservado = await prisma.$executeRawUnsafe(
        `UPDATE aud_dev_rendimiento_envio SET Estado = 'reservado', Actualizado = UTC_TIMESTAMP()
         WHERE Fecha = ? AND Destino = ? AND Parte = ? AND Estado = 'rechazado'`,
        fecha, hash, parte
      );
      if (reservado) return "adquirido";
      const [fila] = await prisma.$queryRawUnsafe<Array<{ Estado: Estado }>>(
        `SELECT Estado FROM aud_dev_rendimiento_envio WHERE Fecha = ? AND Destino = ? AND Parte = ?`,
        fecha, hash, parte
      );
      return fila.Estado;
    },
    async finalizar(destino: string, parte: number, estado: Estado) {
      const hash = createHash("sha256").update(destino).digest("hex");
      await prisma.$executeRawUnsafe(
        `UPDATE aud_dev_rendimiento_envio SET Estado = ?, Actualizado = UTC_TIMESTAMP()
         WHERE Fecha = ? AND Destino = ? AND Parte = ? AND Estado IN ('reservado', 'incierto')`,
        estado, fecha, hash, parte
      );
    },
  };
}

type RegistroEnvios = ReturnType<typeof registroEnvios>;

export async function despacharPartesRendimiento(
  destinos: string[],
  partes: string[],
  registro: RegistroEnvios,
  enviar: (destino: string, parte: string) => Promise<Pick<WhatsappDispatchLogEntry, "ok" | "reintentable" | "omitido">>,
  sigueVigente: () => boolean
) {
  const resultado = { ...CONTEOS_VACIOS };
  for (const destino of destinos) {
    for (const [indice, mensaje] of partes.entries()) {
      if (!sigueVigente()) return resultado;
      const parte = indice + 1;
      const reserva = await registro.reservar(destino, parte);
      if (reserva === "enviado") {
        resultado.yaEnviados += 1;
        continue;
      }
      if (reserva === "incierto") {
        resultado.inciertos += 1;
        continue;
      }
      if (reserva !== "adquirido") {
        resultado.enCurso += 1;
        break;
      }

      if (!sigueVigente()) {
        await registro.finalizar(destino, parte, "rechazado");
        return resultado;
      }

      const envio = await enviar(destino, mensaje).catch(() => ({ ok: false, reintentable: false, omitido: false }));
      const estado = envio.ok ? "enviado" : envio.reintentable || envio.omitido ? "rechazado" : "incierto";
      await registro.finalizar(destino, parte, estado);
      if (estado === "enviado") resultado.enviados += 1;
      if (estado === "incierto") resultado.inciertos += 1;
      if (estado === "rechazado") {
        resultado.rechazados += 1;
        break;
      }
    }
  }
  return resultado;
}

const esquemasListos = new Map<PrismaClient, Promise<void>>();

async function prepararRegistro(prisma: PrismaClient) {
  if (!esquemasListos.has(prisma)) {
    esquemasListos.set(prisma, (async () => {
      await prisma.$executeRawUnsafe(`
        CREATE TABLE IF NOT EXISTS aud_dev_rendimiento_diario (
          Fecha DATE NOT NULL PRIMARY KEY,
          Partes MEDIUMTEXT NOT NULL
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);
      await prisma.$executeRawUnsafe(`
        CREATE TABLE IF NOT EXISTS aud_dev_rendimiento_envio (
          Fecha DATE NOT NULL,
          Destino CHAR(64) CHARACTER SET ascii NOT NULL,
          Parte INT NOT NULL,
          Estado VARCHAR(12) NOT NULL,
          Actualizado DATETIME NOT NULL,
          PRIMARY KEY (Fecha, Destino, Parte)
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);
    })().catch((error) => {
      esquemasListos.delete(prisma);
      throw error;
    }));
  }
  await esquemasListos.get(prisma);
}

async function cargarPartes(prisma: PrismaClient, db: string, fecha: string): Promise<string[]> {
  const leer = () => prisma.$queryRawUnsafe<Array<{ Partes: string }>>(
    `SELECT Partes FROM aud_dev_rendimiento_diario WHERE Fecha = ?`, fecha
  );
  let [fila] = await leer();
  if (!fila) {
    const usuarios = await listEmpresaUsuarios(db);
    const partes = await cargarRendimientoDiario(prisma, usuarios, fecha);
    await prisma.$executeRawUnsafe(
      `INSERT INTO aud_dev_rendimiento_diario (Fecha, Partes) VALUES (?, ?)
       ON DUPLICATE KEY UPDATE Fecha = Fecha`,
      fecha, JSON.stringify(partes)
    );
    // Una ejecución concurrente pudo guardar otra versión primero. Todos los envíos usan la misma.
    [fila] = await leer();
  }
  return JSON.parse(fila.Partes) as string[];
}

export async function enviarRendimientoDiario(cfg: GestionWhatsappConfig, fecha: string) {
  const db = whatsappDbDis();
  const prisma = getPrisma(db);
  await ensurePanelUsuarios(prisma);
  const { destinos, sinTelefono } = await cargarTelefonosEncargados(prisma);
  if (!destinos.length) return { destinos: 0, sinTelefono, partes: 0, ...CONTEOS_VACIOS };

  await prepararRegistro(prisma);
  const partes = await cargarPartes(prisma, db, fecha);
  // Si el proceso cae durante un envío, no se puede saber si WAHA lo recibió.
  await prisma.$executeRawUnsafe(
    `UPDATE aud_dev_rendimiento_envio SET Estado = 'incierto', Actualizado = UTC_TIMESTAMP()
     WHERE Fecha = ? AND Estado = 'reservado' AND Actualizado < UTC_TIMESTAMP() - INTERVAL 2 MINUTE`, fecha
  );
  const resultado = await despacharPartesRendimiento(
    destinos, partes, registroEnvios(prisma, fecha),
    (destino, mensaje) => sendGestionWhatsappMessage(cfg, destino, "Rendimiento diario", mensaje),
    () => fechaEnZona() === fecha
  );
  return { destinos: destinos.length, sinTelefono, partes: partes.length, ...resultado };
}
