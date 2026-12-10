/**
 * Emite una factura de PRUEBA a través de la API de Factio.
 *
 *   bun run emitir
 *
 * Variables de entorno:
 *   FACTIO_API_KEY    (obligatoria) API key de pruebas, creada en el panel web.
 *   FACTIO_API_URL    (opcional)    por defecto https://api.factioapp.com
 *   IDEMPOTENCY_KEY   (opcional)    por defecto se genera una nueva en cada ejecución.
 */
import { buildFactura } from "./factura.ts";

export const DEFAULT_API_URL = "https://api.factioapp.com";
export const PANEL_URL = "https://factioapp.com";
/** La emisión es síncrona: la documentación pide un timeout de al menos 60 s. */
export const DEFAULT_TIMEOUT_MS = 90_000;

export interface EmitirDeps {
  env: Record<string, string | undefined>;
  fetch?: typeof fetch;
  out?: (line: string) => void;
  err?: (line: string) => void;
  timeoutMs?: number;
}

interface ApiResponse {
  status: number;
  ok: boolean;
  json: any;
  text: string;
}

class Fallo extends Error {
  constructor(
    message: string,
    readonly httpStatus?: number,
  ) {
    super(message);
  }
}

export async function emitir(deps: EmitirDeps): Promise<number> {
  const out = deps.out ?? ((line) => console.log(line));
  const err = deps.err ?? ((line) => console.error(line));
  const doFetch = deps.fetch ?? fetch;
  const timeoutMs = deps.timeoutMs ?? DEFAULT_TIMEOUT_MS;

  const apiKey = deps.env.FACTIO_API_KEY?.trim();
  if (!apiKey) {
    err("Falta FACTIO_API_KEY.");
    err(`Créala en el panel web (${PANEL_URL} → Configuración → API keys), ejecuta: cp env.example .env  y pégala ahí.`);
    return 1;
  }
  if (apiKey.startsWith("fac_live_")) {
    err("Esta es una API key de producción (fac_live_...). Este ejemplo solo emite en el ambiente de pruebas.");
    err("Crea una API key de pruebas en el panel web y úsala en FACTIO_API_KEY.");
    return 1;
  }

  const baseUrl = (deps.env.FACTIO_API_URL?.trim() || DEFAULT_API_URL).replace(/\/+$/, "");
  const idempotencyKey = deps.env.IDEMPOTENCY_KEY?.trim() || `ejemplo-factura-${crypto.randomUUID()}`;
  let emitiendo = false;

  async function call(method: "GET" | "POST", path: string, body?: unknown): Promise<ApiResponse> {
    const res = await doFetch(`${baseUrl}${path}`, {
      method,
      headers: {
        "X-API-Key": apiKey!,
        Accept: "application/json",
        ...(body === undefined ? {} : { "Content-Type": "application/json" }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
    const text = await res.text();
    let json: any;
    try {
      json = JSON.parse(text);
    } catch {
      json = undefined;
    }
    return { status: res.status, ok: res.ok, json, text };
  }

  async function get(path: string): Promise<any> {
    const res = await call("GET", path);
    if (!res.ok) throw new Fallo(describirError(res), res.status);
    return res.json;
  }

  try {
    // 1) Los IDs del emisor, establecimiento y punto de emisión (guía Quickstart, paso 2).
    const issuers = await get("/issuers");
    const issuer = (issuers?.items ?? []).find((i: any) => i.is_active !== false && i.sri_environment === "TEST");
    if (!issuer) {
      throw new Fallo(
        "No hay un emisor activo en ambiente de pruebas (sri_environment: TEST). " +
          "Completa el registro de tu empresa en el panel web con un emisor de pruebas.",
      );
    }
    const establishments = await get(`/issuers/${issuer.id}/establishments`);
    const establishment = (establishments?.items ?? []).find((e: any) => e.is_active !== false);
    if (!establishment) {
      throw new Fallo("El emisor no tiene un establecimiento activo. Créalo en el panel web.");
    }
    const points = await get(`/issuers/${issuer.id}/establishments/${establishment.id}/emission-points`);
    const point = (points?.items ?? []).find((p: any) => p.is_active !== false);
    if (!point) {
      throw new Fallo("El establecimiento no tiene un punto de emisión activo. Créalo en el panel web.");
    }

    // 2) Emitir la factura de prueba. La respuesta trae el resultado del SRI.
    const payload = buildFactura(
      { issuerId: issuer.id, establishmentId: establishment.id, emissionPointId: point.id },
      { idempotencyKey },
    );
    out(`Emitiendo una factura de prueba para ${issuer.razon_social ?? issuer.ruc} (ambiente de pruebas del SRI)...`);
    emitiendo = true;
    const res = await call("POST", "/documents", payload);
    if (!res.ok) throw new Fallo(describirError(res), res.status);
    emitiendo = false;

    const emision = res.json ?? {};
    const documentId: string | undefined = emision.document_id;

    // 3) Detalle del documento: trae la clave de acceso y el estado público.
    let detalle: any;
    if (documentId) {
      const d = await call("GET", `/documents/${documentId}`).catch(() => undefined);
      if (d?.ok) detalle = d.json;
    }

    const status: string = detalle?.status ?? emision.status ?? "DESCONOCIDO";
    const claveAcceso: string | undefined =
      detalle?.access_key ?? emision.access_key ?? emision.authorization_number ?? undefined;
    const autorizacion: string | undefined = detalle?.authorization_number ?? emision.authorization_number ?? undefined;

    const autorizada = status === "AUTHORIZED";
    const pendiente = status === "PENDING_AUTHORIZATION";
    out("");
    out(
      autorizada
        ? "Factura de prueba AUTORIZADA por el SRI (sin efecto fiscal)."
        : pendiente
          ? "Factura de prueba aceptada, pendiente de autorización del SRI."
          : "La factura de prueba no fue autorizada por el SRI.",
    );
    out(`  Estado:             ${status}`);
    if (claveAcceso) out(`  Clave de acceso:    ${claveAcceso}`);
    if (autorizacion) out(`  Nº de autorización: ${autorizacion}`);
    if (documentId) out(`  Documento (id):     ${documentId}`);
    out(`  Idempotency key:    ${idempotencyKey}`);

    const mensajes: any[] = emision.sri_messages ?? [];
    if (mensajes.length > 0) {
      out("");
      out("Mensajes del SRI:");
      for (const m of mensajes) {
        out(`  [${m.identifier ?? "-"}] ${m.message ?? ""}${m.additional_info ? ` - ${m.additional_info}` : ""}`);
      }
    }

    if (status === "PENDING_AUTHORIZATION") {
      out("");
      out("El SRI recibió el comprobante pero todavía no confirma la autorización: no es un error.");
      out("No emitas otra factura. Revisa su estado en el panel web (abre el comprobante y usa «Consultar SRI»)");
      out(`o con la API: GET /documents/${documentId ?? "{document_id}"} (header X-API-Key).`);
    }

    if (documentId) {
      out("");
      out(`Míralo en el panel web (estado y autorización): ${PANEL_URL}/documents/${documentId}`);
    }
    // AUTHORIZED y PENDING_AUTHORIZATION (aceptada, a la espera del SRI) no son fallos;
    // DEVUELTA / REJECTED y cualquier otro estado terminan con código 1.
    return autorizada || pendiente ? 0 : 1;
  } catch (e) {
    err(mensajeDeError(e, { baseUrl, timeoutMs, emitiendo, idempotencyKey }));
    return 1;
  }
}

function describirError(res: ApiResponse): string {
  const body = res.json;
  let detalle: string;
  if (body && typeof body.error_code === "string") {
    detalle = `${body.error_code}${body.detail ? `: ${typeof body.detail === "string" ? body.detail : JSON.stringify(body.detail)}` : ""}`;
  } else if (body && Array.isArray(body.detail)) {
    detalle = body.detail
      .map((d: any) => {
        const campo = Array.isArray(d?.loc) ? d.loc.filter((p: unknown) => p !== "body").join(".") : "";
        return `${campo ? `${campo}: ` : ""}${d?.msg ?? JSON.stringify(d)}`;
      })
      .join("; ");
  } else if (body && typeof body.detail === "string") {
    detalle = body.detail;
  } else {
    detalle = res.text.slice(0, 300) || "(sin cuerpo)";
  }

  let texto = `Error HTTP ${res.status} de la API de Factio: ${detalle}`;
  if (res.status === 401) {
    texto += "\nRevisa que FACTIO_API_KEY sea una API key vigente (se crea en el panel web: Configuración → API keys).";
  }
  return texto;
}

function mensajeDeError(
  e: unknown,
  ctx: { baseUrl: string; timeoutMs: number; emitiendo: boolean; idempotencyKey: string },
): string {
  if (e instanceof Fallo) {
    // Un 5xx al emitir (p. ej. 503) se reintenta con la MISMA key; un 4xx exige corregir el payload.
    const reintentable = ctx.emitiendo && (e.httpStatus ?? 0) >= 500;
    return reintentable ? `${e.message}\n${reintento(ctx.idempotencyKey)}` : e.message;
  }
  const name = (e as Error)?.name;
  if (name === "TimeoutError" || name === "AbortError") {
    const base = `La petición a ${ctx.baseUrl} superó ${Math.round(ctx.timeoutMs / 1000)} s.`;
    return ctx.emitiendo
      ? `${base}\nNo emitas una factura nueva: el SRI pudo haberla procesado. ${reintento(ctx.idempotencyKey)}`
      : base;
  }
  return `No se pudo conectar con ${ctx.baseUrl}: ${(e as Error)?.message ?? String(e)}`;
}

function reintento(idempotencyKey: string): string {
  return `Para reintentar sin duplicar el comprobante, vuelve a ejecutar con la misma key: IDEMPOTENCY_KEY=${idempotencyKey} bun run emitir`;
}

if (import.meta.main) {
  process.exit(await emitir({ env: process.env }));
}
