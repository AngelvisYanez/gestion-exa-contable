import type { PrismaClient } from "@prisma/client";
import { tasksEmpCod } from "@/lib/empresa";
import type { EmpresaUsuario } from "@/lib/panel-usuarios";
import { APP_TIMEZONE, fechaEnZona, startOfDayZona } from "@/lib/timezone";
import { WAHA_TEXT_LIMIT } from "./gestion-whatsapp";
import { normalizeWaPhone } from "./ultramsg";

type ConteoDiario = { anterior: number; reciente: number };
type RendimientoPersona = { nombre: string; avances: ConteoDiario; finalizadas: ConteoDiario };

export function diasRendimiento(fechaEnvio: string) {
  const fecha = new Date(`${fechaEnvio}T12:00:00Z`);
  fecha.setUTCDate(fecha.getUTCDate() - 1);
  const reciente = fecha.toISOString().slice(0, 10);
  fecha.setUTCDate(fecha.getUTCDate() - 1);
  return { anterior: fecha.toISOString().slice(0, 10), reciente };
}

export function agruparTelefonosEncargados(filas: Array<{ celular: string | null; telefono: string | null }>) {
  const destinos = new Set<string>();
  let sinTelefono = 0;
  for (const { celular, telefono } of filas) {
    const destino = [celular, telefono]
      .filter((valor) => valor && /^[+\d ().-]+$/.test(valor.trim()))
      .map(normalizeWaPhone)
      .find(Boolean);
    if (destino) destinos.add(destino);
    else sinTelefono += 1;
  }
  return { destinos: [...destinos], sinTelefono };
}

export async function cargarTelefonosEncargados(prisma: PrismaClient) {
  const filas = await prisma.$queryRawUnsafe<Array<{ celular: string | null; telefono: string | null }>>(
    `SELECT CONVERT(p.Prs_Cel USING utf8mb4) AS celular,
            CONVERT(p.Prs_Tel USING utf8mb4) AS telefono
     FROM aud_panel_usuarios pan
     INNER JOIN usuarios u ON u.Usu_Cod = pan.Usu_Cod AND u.Usu_Est = 'A'
     INNER JOIN sucursal s ON s.Suc_Cod = u.Suc_Cod AND s.Suc_Est = 'A' AND s.Emp_Cod = ?
     LEFT JOIN persona p ON p.Prs_Cod = u.Prs_Cod
     WHERE pan.Pan_Est = 'A' AND pan.Pan_Rol = 'manager'
     ORDER BY pan.Usu_Cod`,
    tasksEmpCod()
  );
  return agruparTelefonosEncargados(filas);
}

export async function cargarRendimientoDiario(prisma: PrismaClient, usuarios: EmpresaUsuario[], fechaEnvio: string) {
  const dias = diasRendimiento(fechaEnvio);
  // Ava_Fecha se escribe con new Date(). Culminación es una fecha calendario en el esquema.
  const corteUtc = (dia: string) => startOfDayZona(dia).toISOString().slice(0, 19).replace("T", " ");
  type ConteoSql = { codigo: number; anterior: bigint | number; reciente: bigint | number };
  const emp = tasksEmpCod();
  const [avances, finales] = await Promise.all([
    prisma.$queryRawUnsafe<ConteoSql[]>(
      `SELECT av.Usu_Cod AS codigo,
              SUM(av.Ava_Fecha < ?) AS anterior, SUM(av.Ava_Fecha >= ?) AS reciente
       FROM aud_tareas_avances av
       INNER JOIN aud_tareas t ON t.Tar_Cod = av.Tar_Cod AND t.Tar_Est = 'A' AND t.Emp_Cod = ?
       WHERE av.Ava_Est = 'A' AND av.Usu_Cod IS NOT NULL
         AND av.Ava_Fecha >= ? AND av.Ava_Fecha < ?
       GROUP BY av.Usu_Cod`,
      corteUtc(dias.reciente), corteUtc(dias.reciente), emp, corteUtc(dias.anterior), corteUtc(fechaEnvio)
    ),
    prisma.$queryRawUnsafe<ConteoSql[]>(
      `SELECT a.Per_Cod AS codigo,
              COUNT(DISTINCT CASE WHEN t.Tar_Fecha_Culminacion < ? THEN t.Tar_Cod END) AS anterior,
              COUNT(DISTINCT CASE WHEN t.Tar_Fecha_Culminacion >= ? THEN t.Tar_Cod END) AS reciente
       FROM aud_tareas t
       INNER JOIN aud_tareas_asignadas a ON a.Tar_Cod = t.Tar_Cod AND a.Tas_Est = 'A'
       WHERE t.Tar_Est = 'A' AND t.Emp_Cod = ? AND t.Tar_Estado = 'Finalizada'
         AND t.Tar_Fecha_Culminacion >= ? AND t.Tar_Fecha_Culminacion < ?
       GROUP BY a.Per_Cod`,
      dias.reciente, dias.reciente, emp, dias.anterior, fechaEnvio
    ),
  ]);

  const porCodigo = (filas: ConteoSql[]) => new Map(filas.map((f) => [Number(f.codigo), {
    anterior: Number(f.anterior), reciente: Number(f.reciente),
  }]));
  const avancesPorUsuario = porCodigo(avances);
  const finalesPorPersona = porCodigo(finales);
  const cero = { anterior: 0, reciente: 0 };
  const personas = usuarios.filter((u) => u.enPanel && u.Pan_Rol === "developer").map((u) => ({
    nombre: u.Nombre,
    avances: avancesPorUsuario.get(u.Usu_Cod) ?? cero,
    finalizadas: u.Per_Cod ? finalesPorPersona.get(u.Per_Cod) ?? cero : cero,
  }));
  return formatearRendimientoDiario(dias, personas);
}

export function formatearRendimientoDiario(
  dias: ReturnType<typeof diasRendimiento>,
  personas: RendimientoPersona[]
): string[] {
  const encabezado = `*Rendimiento diario de desarrollo*\n${dias.anterior} → ${dias.reciente} (Ecuador)`;
  const cambio = ({ anterior, reciente }: ConteoDiario) => {
    const diferencia = reciente - anterior;
    return `${anterior} → ${reciente} (${diferencia > 0 ? "+" : ""}${diferencia})`;
  };
  const bloques = personas.map(({ nombre, avances, finalizadas }) => {
    const limpio = nombre.replace(/[\x00-\x1f*_~`]/g, " ").replace(/\s+/g, " ").trim().slice(0, 180);
    return `*${limpio || "Sin nombre"}*\nAvances registrados: ${cambio(avances)}\nTareas asignadas finalizadas: ${cambio(finalizadas)}`;
  });
  if (!bloques.length) bloques.push("No hay desarrolladores activos.");

  const paginas: string[] = [];
  let pagina = encabezado;
  for (const bloque of bloques) {
    // Reserva espacio para la numeración de las partes.
    if (pagina.length + bloque.length + 2 > WAHA_TEXT_LIMIT - 40) {
      paginas.push(pagina);
      pagina = encabezado;
    }
    pagina += `\n\n${bloque}`;
  }
  paginas.push(pagina);
  return paginas.length === 1 ? paginas : paginas.map((p, i) => `${p}\n\nParte ${i + 1}/${paginas.length}`);
}

export function horarioRendimiento(ahora: Date): { fecha: string; hora: string } {
  const hora = new Intl.DateTimeFormat("en-GB", {
    timeZone: APP_TIMEZONE, hour: "2-digit", minute: "2-digit", hourCycle: "h23",
  }).format(ahora);
  return { fecha: fechaEnZona(ahora), hora };
}
