/**
 * Relación IP <-> empresa para Incidencias.
 *
 * Fuentes:
 *  - Monolog del ERP (contexto con Emp_Cod, Dat_Dis y, tras el cambio en el ERP, Ip y Emp_Nom).
 *  - error_log de Apache del ERP (trae "[client IP:puerto]" pero no la empresa).
 *  - access_ssl_log del ERP: las llamadas "verificar_aviso_sesion&emp_cod=N" dicen qué empresa
 *    estaba usando cada IP en cada momento.
 *
 * Este módulo es puro (sin fs ni BD) para poder probarlo aislado.
 */

export type ConfianzaIpEmpresa = "confirmada" | "probable" | "compartida";

export type AvistamientoIp = {
  /** Epoch ms. */
  t: number;
  codigo: number;
  base: string | null;
  nombre: string | null;
  fuente: "monolog" | "acceso";
};

export type UsoIp = {
  ip: string;
  registros: number;
  /** Empresa atribuida cuando la confianza es confirmada o probable. */
  codigo: number | null;
  base: string | null;
  nombre: string | null;
  confianza: ConfianzaIpEmpresa | null;
  /** Empresas vistas desde esa IP en la ventana (o en todo el historial si la ventana está vacía). */
  candidatas: Array<{ codigo: number; registros: number }>;
  motivo: string;
};

const IPV4_MAPPED = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/i;

export function normalizarIp(raw: string | null | undefined): string | null {
  if (!raw) return null;
  let ip = String(raw).trim();
  const mapped = ip.match(IPV4_MAPPED);
  if (mapped) ip = mapped[1];
  if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(ip)) {
    return ip.split(".").every((o) => Number(o) <= 255) ? ip : null;
  }
  if (/^[0-9a-f:]{2,45}$/i.test(ip) && ip.includes(":")) return ip.toLowerCase();
  return null;
}

/** "[client 1.2.3.4:5678]" (Apache 2.4) o "[client 1.2.3.4]" (Apache 2.2). */
export function extraerIpClienteApache(texto: string): string | null {
  const m = texto.match(/\[client ([0-9a-fA-F:.]+)\]/);
  if (!m) return null;
  let ip = m[1];
  // Apache 2.4 agrega ":puerto". En IPv4 se quita; en IPv6 el puerto no se separa con certeza.
  const v4 = ip.match(/^(\d{1,3}(?:\.\d{1,3}){3})(?::\d+)?$/);
  if (v4) ip = v4[1];
  return normalizarIp(ip);
}

const MESES: Record<string, number> = {
  jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5,
  jul: 6, aug: 7, sep: 8, oct: 9, nov: 10, dec: 11,
};

const ACCESS_RE = /^(\S+) \S+ \S+ \[(\d{2})\/([A-Za-z]{3})\/(\d{4}):(\d{2}):(\d{2}):(\d{2}) ([+-]\d{2})(\d{2})\] "(\S+) ([^"]*)"/;
const AVISO_RE = /(?:^|[?&])action=verificar_aviso_sesion(?:&|$)/;
const EMP_RE = /(?:^|[?&])emp_cod=(\d{1,10})(?:&|$)/;

export type AvistamientoAcceso = AvistamientoIp & { ip: string };

/**
 * Extrae de un access log las llamadas a verificar_aviso_sesion que llevan emp_cod.
 * La fecha del access log trae su propio offset, así que no depende de la zona del servidor.
 */
export function parsearAccesosAvisoSesion(texto: string): AvistamientoAcceso[] {
  const out: AvistamientoAcceso[] = [];
  for (const line of texto.split("\n")) {
    if (!line.includes("verificar_aviso_sesion")) continue;
    const m = line.match(ACCESS_RE);
    if (!m) continue;
    const [, ipRaw, dd, mon, yyyy, hh, mi, ss, oh, om, , url] = m;
    const q = url.indexOf("?");
    if (q < 0) continue;
    const query = url.slice(q + 1).split(" ")[0];
    if (!AVISO_RE.test(query)) continue;
    const emp = query.match(EMP_RE);
    if (!emp) continue;
    const codigo = Number(emp[1]);
    if (!Number.isSafeInteger(codigo) || codigo <= 0) continue;
    const ip = normalizarIp(ipRaw);
    const month = MESES[mon.toLowerCase()];
    if (!ip || month === undefined) continue;
    const sign = oh.startsWith("-") ? -1 : 1;
    const offsetMin = sign * (Math.abs(Number(oh)) * 60 + Number(om));
    const t = Date.UTC(Number(yyyy), month, Number(dd), Number(hh), Number(mi), Number(ss)) - offsetMin * 60000;
    out.push({ ip, t, codigo, base: null, nombre: null, fuente: "acceso" });
  }
  return out;
}

export type IndiceIpEmpresa = Map<string, AvistamientoIp[]>;

export function construirIndiceIpEmpresa(items: AvistamientoAcceso[]): IndiceIpEmpresa {
  const idx: IndiceIpEmpresa = new Map();
  for (const it of items) agregarAvistamiento(idx, it.ip, it);
  return idx;
}

export function agregarAvistamiento(idx: IndiceIpEmpresa, ip: string, av: AvistamientoIp) {
  const list = idx.get(ip);
  if (!list) {
    idx.set(ip, [av]);
    return;
  }
  let i = list.length;
  while (i > 0 && list[i - 1].t > av.t) i--;
  list.splice(i, 0, av);
}

export type OpcionesCruce = {
  /** Ventana +/- minutos alrededor del error. */
  ventanaMin?: number;
  /** Distancia máxima para aceptar la empresa más cercana fuera de la ventana. */
  cercanaMaxMin?: number;
};

function contar(avs: AvistamientoIp[]) {
  const c = new Map<number, { registros: number; base: string | null; nombre: string | null }>();
  for (const a of avs) {
    const prev = c.get(a.codigo);
    if (prev) {
      prev.registros++;
      if (!prev.base && a.base) prev.base = a.base;
      if (!prev.nombre && a.nombre) prev.nombre = a.nombre;
    } else c.set(a.codigo, { registros: 1, base: a.base, nombre: a.nombre });
  }
  return [...c.entries()]
    .map(([codigo, v]) => ({ codigo, ...v }))
    .sort((a, b) => b.registros - a.registros || a.codigo - b.codigo);
}

/**
 * Cruza una IP y la hora del error contra el historial IP <-> empresa.
 *  - confirmada: la IP solo se ha visto con una empresa en todo el historial disponible.
 *  - probable: IP compartida, pero en la ventana solo aparece una empresa.
 *  - compartida: hay varias empresas candidatas; no se elige una.
 */
export function cruzarIpEmpresa(
  ip: string,
  cuando: number,
  idx: IndiceIpEmpresa,
  opts: OpcionesCruce = {}
): UsoIp {
  const vMin = opts.ventanaMin ?? 5;
  const cMin = opts.cercanaMaxMin ?? 30;
  const base: UsoIp = { ip, registros: 1, codigo: null, base: null, nombre: null, confianza: null, candidatas: [], motivo: "" };
  const hist = idx.get(ip) ?? [];
  if (!hist.length) return { ...base, motivo: "IP sin historial de empresa" };

  const todo = contar(hist);
  if (todo.length === 1) {
    const e = todo[0];
    return {
      ...base, codigo: e.codigo, base: e.base, nombre: e.nombre, confianza: "confirmada",
      candidatas: [{ codigo: e.codigo, registros: e.registros }],
      motivo: "IP usada por una sola empresa en el historial disponible",
    };
  }

  const cv = contar(hist.filter((a) => Math.abs(a.t - cuando) <= vMin * 60000));
  if (cv.length === 1) {
    const e = cv[0];
    return {
      ...base, codigo: e.codigo, base: e.base, nombre: e.nombre, confianza: "probable",
      candidatas: [{ codigo: e.codigo, registros: e.registros }],
      motivo: "IP compartida; una sola empresa en +/-" + vMin + " min",
    };
  }
  if (cv.length > 1) {
    return {
      ...base, confianza: "compartida",
      candidatas: cv.map((e) => ({ codigo: e.codigo, registros: e.registros })),
      motivo: "IP compartida; " + cv.length + " empresas en +/-" + vMin + " min",
    };
  }

  const cc = contar(hist.filter((a) => Math.abs(a.t - cuando) <= cMin * 60000));
  if (cc.length === 1) {
    const e = cc[0];
    return {
      ...base, codigo: e.codigo, base: e.base, nombre: e.nombre, confianza: "probable",
      candidatas: [{ codigo: e.codigo, registros: e.registros }],
      motivo: "IP compartida; sin avisos en +/-" + vMin + " min, una sola empresa en +/-" + cMin + " min",
    };
  }
  return {
    ...base, confianza: "compartida",
    candidatas: (cc.length ? cc : todo).map((e) => ({ codigo: e.codigo, registros: e.registros })),
    motivo: cc.length
      ? "IP compartida; " + cc.length + " empresas en +/-" + cMin + " min"
      : "IP compartida; sin avisos cercanos, " + todo.length + " empresas en el historial",
  };
}

/** Acumula usos de IP por incidencia. */
export function acumularUsoIp(mapa: Map<string, UsoIp>, uso: UsoIp) {
  const prev = mapa.get(uso.ip);
  if (!prev) {
    mapa.set(uso.ip, { ...uso, candidatas: [...uso.candidatas] });
    return;
  }
  prev.registros += uso.registros;
  const peso = (c: ConfianzaIpEmpresa | null) => (c === "confirmada" ? 3 : c === "probable" ? 2 : c === "compartida" ? 1 : 0);
  if (peso(uso.confianza) > peso(prev.confianza) || (prev.codigo == null && uso.codigo != null)) {
    prev.codigo = uso.codigo;
    prev.base = uso.base;
    prev.nombre = uso.nombre;
    prev.confianza = uso.confianza;
    prev.motivo = uso.motivo;
  }
  const cand = new Map(prev.candidatas.map((c) => [c.codigo, c.registros]));
  for (const c of uso.candidatas) cand.set(c.codigo, (cand.get(c.codigo) ?? 0) + c.registros);
  prev.candidatas = [...cand.entries()]
    .map(([codigo, registros]) => ({ codigo, registros }))
    .sort((a, b) => b.registros - a.registros || a.codigo - b.codigo);
}
