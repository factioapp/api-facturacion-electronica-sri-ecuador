import { afterEach, describe, expect, test } from "bun:test";
import { buildFactura, guayaquilToday } from "../src/factura.ts";
import { DEFAULT_API_URL, emitir } from "../src/emitir.ts";

const ISSUER_ID = "550e8400-e29b-41d4-a716-446655440000";
const ESTABLISHMENT_ID = "770e8400-e29b-41d4-a716-446655440000";
const EMISSION_POINT_ID = "880e8400-e29b-41d4-a716-446655440000";
const DOCUMENT_ID = "0f6c1d52-8a3e-4b7a-9c21-5d4e7b8a1f90";
const ACCESS_KEY = "2010202601179214673900110010010000000011234567811";
const API_KEY = "fac_test_0123456789abcdef";

interface Recorded {
  method: string;
  path: string;
  headers: Headers;
  body: any;
}

const page = (items: unknown[]) => ({
  items,
  total: items.length,
  page: 1,
  page_size: 20,
});

const issuer = (overrides: Record<string, unknown> = {}) => ({
  id: ISSUER_ID,
  ruc: "1792146739001",
  razon_social: "EMPRESA EJEMPLO S.A.",
  sri_environment: "TEST",
  is_active: true,
  ...overrides,
});

type Route = (req: Recorded) => Response | Promise<Response>;

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });

const authorized = () =>
  json({
    document_id: DOCUMENT_ID,
    status: "AUTHORIZED",
    action_taken: "authorized",
    sri_messages: [],
    authorization_number: ACCESS_KEY,
    authorization_date: "2026-10-20T15:30:00Z",
    new_access_key: null,
  });

const detail = (overrides: Record<string, unknown> = {}) =>
  json({
    id: DOCUMENT_ID,
    document_type: "01",
    access_key: ACCESS_KEY,
    status: "AUTHORIZED",
    authorization_number: ACCESS_KEY,
    sri_environment: "TEST",
    ...overrides,
  });

/** Servidor local que imita la API de Factio y registra cada request. */
function startMock(overrides: Record<string, Route> = {}) {
  const requests: Recorded[] = [];
  const routes: Record<string, Route> = {
    "GET /issuers": () => json(page([issuer()])),
    [`GET /issuers/${ISSUER_ID}/establishments`]: () =>
      json(page([{ id: ESTABLISHMENT_ID, code: "001", is_active: true }])),
    [`GET /issuers/${ISSUER_ID}/establishments/${ESTABLISHMENT_ID}/emission-points`]: () =>
      json(page([{ id: EMISSION_POINT_ID, code: "001", is_active: true }])),
    "POST /documents": authorized,
    [`GET /documents/${DOCUMENT_ID}`]: () => detail(),
    ...overrides,
  };
  const server = Bun.serve({
    port: 0,
    async fetch(req) {
      const url = new URL(req.url);
      const text = await req.text();
      const recorded: Recorded = {
        method: req.method,
        path: url.pathname,
        headers: req.headers,
        body: text ? JSON.parse(text) : undefined,
      };
      requests.push(recorded);
      const route = routes[`${req.method} ${url.pathname}`];
      return route ? route(recorded) : json({ detail: "Not Found" }, 404);
    },
  });
  return { server, requests, url: server.url.origin };
}

let running: ReturnType<typeof Bun.serve> | undefined;
afterEach(() => {
  running?.stop(true);
  running = undefined;
});

async function run(
  mock: ReturnType<typeof startMock>,
  env: Record<string, string | undefined> = {},
  extra: { timeoutMs?: number } = {},
) {
  running = mock.server;
  const out: string[] = [];
  const err: string[] = [];
  const code = await emitir({
    env: { FACTIO_API_KEY: API_KEY, FACTIO_API_URL: mock.url, ...env },
    out: (line) => out.push(line),
    err: (line) => err.push(line),
    ...extra,
  });
  return { code, out: out.join("\n"), err: err.join("\n") };
}

describe("emitir: camino exitoso", () => {
  test("hace los requests esperados, con X-API-Key y la idempotency_key en el body", async () => {
    const mock = startMock();
    const { code } = await run(mock, { IDEMPOTENCY_KEY: "erp-factura-000123" });

    expect(code).toBe(0);
    expect(mock.requests.map((r) => `${r.method} ${r.path}`)).toEqual([
      "GET /issuers",
      `GET /issuers/${ISSUER_ID}/establishments`,
      `GET /issuers/${ISSUER_ID}/establishments/${ESTABLISHMENT_ID}/emission-points`,
      "POST /documents",
      `GET /documents/${DOCUMENT_ID}`,
    ]);
    for (const r of mock.requests) {
      expect(r.headers.get("x-api-key")).toBe(API_KEY);
      expect(r.headers.get("authorization")).toBeNull();
    }

    const post = mock.requests.find((r) => r.method === "POST")!;
    expect(post.headers.get("content-type")).toContain("application/json");
    // La API NO lee un header Idempotency-Key: la key va en el body (docs/idempotency.mdx).
    expect(post.headers.get("idempotency-key")).toBeNull();
    expect(post.body.idempotency_key).toBe("erp-factura-000123");
  });

  test("el body de POST /documents cumple DocumentCreate para una factura", async () => {
    const mock = startMock();
    await run(mock);
    const body = mock.requests.find((r) => r.method === "POST")!.body;

    expect(body.issuer_id).toBe(ISSUER_ID);
    expect(body.establishment_id).toBe(ESTABLISHMENT_ID);
    expect(body.emission_point_id).toBe(EMISSION_POINT_ID);
    expect(body.document_type).toBe("01");
    expect(body.issue_date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(body.numeric_code).toMatch(/^\d{8}$/);
    expect(body.idempotency_key.length).toBeGreaterThan(0);
    expect(body.idempotency_key.length).toBeLessThanOrEqual(255);
    expect(body.lines.length).toBeGreaterThanOrEqual(1);
    expect(body.taxes.length).toBeGreaterThanOrEqual(1);
    expect(body.payments.length).toBeGreaterThanOrEqual(1);
    for (const field of ["subtotal", "total_tax", "total"]) {
      expect(typeof body[field]).toBe("string");
    }
  });

  test("genera una idempotency_key distinta en cada ejecución si no se define IDEMPOTENCY_KEY", async () => {
    const first = startMock();
    await run(first);
    const second = startMock();
    await run(second);
    const key = (m: ReturnType<typeof startMock>) =>
      m.requests.find((r) => r.method === "POST")!.body.idempotency_key;
    expect(key(first)).not.toBe(key(second));
  });

  test("imprime estado, clave de acceso y dónde verlo en el panel web", async () => {
    const mock = startMock();
    const { code, out, err } = await run(mock, { IDEMPOTENCY_KEY: "erp-factura-000123" });

    expect(code).toBe(0);
    expect(err).toBe("");
    expect(out).toContain("AUTHORIZED");
    expect(out).toContain(ACCESS_KEY);
    expect(out).toContain(DOCUMENT_ID);
    expect(out).toContain("erp-factura-000123");
    expect(out).toContain(`https://factioapp.com/documents/${DOCUMENT_ID}`);
  });

  test("si el GET de detalle falla, igual informa el resultado de la emisión", async () => {
    const mock = startMock({
      [`GET /documents/${DOCUMENT_ID}`]: () => json({ detail: "boom" }, 500),
    });
    const { code, out } = await run(mock);
    expect(code).toBe(0);
    expect(out).toContain("AUTHORIZED");
    expect(out).toContain(ACCESS_KEY); // viene de authorization_number
  });

  test("usa https://api.factioapp.com por defecto si no hay FACTIO_API_URL", async () => {
    expect(DEFAULT_API_URL).toBe("https://api.factioapp.com");
    const urls: string[] = [];
    const fakeFetch = (async (input: string | URL | Request) => {
      urls.push(String(input));
      return json(page([]));
    }) as unknown as typeof fetch;
    const code = await emitir({
      env: { FACTIO_API_KEY: API_KEY },
      fetch: fakeFetch,
      out: () => {},
      err: () => {},
    });
    expect(code).toBe(1); // sin emisores no hay nada que emitir
    expect(urls[0]).toBe("https://api.factioapp.com/issuers");
  });
});

describe("emitir: validaciones previas (no tocan la API)", () => {
  test("sin FACTIO_API_KEY falla con un mensaje claro y sin hacer requests", async () => {
    const mock = startMock();
    const { code, err } = await run(mock, { FACTIO_API_KEY: undefined });
    expect(code).toBe(1);
    expect(err).toContain("FACTIO_API_KEY");
    expect(err).toContain("https://factioapp.com");
    expect(err).toContain("cp env.example .env");
    expect(err).not.toContain(".env.example");
    expect(mock.requests).toHaveLength(0);
  });

  test("rechaza una API key de producción (fac_live_) sin hacer requests", async () => {
    const mock = startMock();
    const { code, err } = await run(mock, { FACTIO_API_KEY: "fac_live_abc" });
    expect(code).toBe(1);
    expect(err).toContain("pruebas");
    expect(mock.requests).toHaveLength(0);
  });

  test("no emite si no hay un emisor en ambiente de pruebas (TEST)", async () => {
    const mock = startMock({
      "GET /issuers": () => json(page([issuer({ sri_environment: "PRODUCTION" })])),
    });
    const { code, err } = await run(mock);
    expect(code).toBe(1);
    expect(err).toContain("TEST");
    expect(mock.requests.some((r) => r.method === "POST")).toBe(false);
  });

  test("no emite si el emisor no tiene establecimientos o puntos de emisión activos", async () => {
    const mock = startMock({
      [`GET /issuers/${ISSUER_ID}/establishments`]: () => json(page([])),
    });
    const { code, err } = await run(mock);
    expect(code).toBe(1);
    expect(err).toContain("establecimiento");
    expect(mock.requests.some((r) => r.method === "POST")).toBe(false);
  });
});

describe("emitir: resultados del SRI y errores", () => {
  test("202 REJECTED: muestra los mensajes del SRI y termina con código 1", async () => {
    const mock = startMock({
      "POST /documents": () =>
        json(
          {
            document_id: DOCUMENT_ID,
            status: "REJECTED",
            action_taken: "rejected",
            sri_messages: [
              {
                identifier: "52",
                message: "ERROR EN DIFERENCIAS",
                additional_info: "La suma de los valores no coincide con el total del comprobante",
                message_type: "ERROR",
              },
            ],
            authorization_number: null,
            authorization_date: null,
            new_access_key: null,
          },
          202,
        ),
      [`GET /documents/${DOCUMENT_ID}`]: () =>
        detail({ status: "REJECTED", authorization_number: null }),
    });
    const { code, out, err } = await run(mock);
    expect(code).toBe(1);
    const all = `${out}\n${err}`;
    expect(all).toContain("REJECTED");
    expect(all).toContain("52");
    expect(all).toContain("ERROR EN DIFERENCIAS");
    expect(all).toContain(`https://factioapp.com/documents/${DOCUMENT_ID}`);
  });

  test("202 PENDING_AUTHORIZATION: no es un fallo (código 0), indica cómo revisarlo en el panel y por API", async () => {
    const mock = startMock({
      "POST /documents": () =>
        json(
          {
            document_id: DOCUMENT_ID,
            status: "PENDING_AUTHORIZATION",
            action_taken: "retry_scheduled",
            sri_messages: [],
            authorization_number: null,
            authorization_date: null,
            new_access_key: null,
          },
          202,
        ),
      [`GET /documents/${DOCUMENT_ID}`]: () =>
        detail({ status: "PENDING_AUTHORIZATION", authorization_number: null }),
    });
    const { code, out, err } = await run(mock);
    expect(code).toBe(0);
    expect(err).toBe("");
    expect(out).toContain("PENDING_AUTHORIZATION");
    expect(out).toContain("Consultar SRI");
    expect(out).toContain(`GET /documents/${DOCUMENT_ID}`);
    expect(out).toContain(`https://factioapp.com/documents/${DOCUMENT_ID}`);
    expect(out).toContain(ACCESS_KEY);
  });

  test("401: muestra el detail de la API y sugiere revisar la key", async () => {
    const mock = startMock({
      "GET /issuers": () => json({ detail: "Invalid API key" }, 401),
    });
    const { code, err } = await run(mock);
    expect(code).toBe(1);
    expect(err).toContain("401");
    expect(err).toContain("Invalid API key");
    expect(err).toContain("FACTIO_API_KEY");
  });

  test("error de dominio (error_code + detail) se muestra con su código", async () => {
    const mock = startMock({
      "POST /documents": () =>
        json(
          { error_code: "CERTIFICATE_EXPIRED", detail: "The digital certificate has expired." },
          409,
        ),
    });
    const { code, err } = await run(mock);
    expect(code).toBe(1);
    expect(err).toContain("409");
    expect(err).toContain("CERTIFICATE_EXPIRED");
    expect(err).toContain("The digital certificate has expired.");
  });

  test("422 de validación (detail como lista) muestra campo y mensaje", async () => {
    const mock = startMock({
      "POST /documents": () =>
        json(
          {
            detail: [
              {
                type: "string_pattern_mismatch",
                loc: ["body", "numeric_code"],
                msg: "String should match pattern '^\\d{8}$'",
              },
            ],
          },
          422,
        ),
    });
    const { code, err } = await run(mock);
    expect(code).toBe(1);
    expect(err).toContain("422");
    expect(err).toContain("numeric_code");
    expect(err).toContain("String should match pattern");
    // Un 4xx exige corregir el payload: no se sugiere reintentar tal cual.
    expect(err).not.toContain("IDEMPOTENCY_KEY=");
  });

  test("503 al emitir: indica reintentar con la misma IDEMPOTENCY_KEY", async () => {
    const mock = startMock({
      "POST /documents": () =>
        json({ error_code: "SRI_UNAVAILABLE", detail: "SRI unavailable" }, 503),
    });
    const { code, err } = await run(mock, { IDEMPOTENCY_KEY: "erp-factura-000123" });
    expect(code).toBe(1);
    expect(err).toContain("SRI_UNAVAILABLE");
    expect(err).toContain("IDEMPOTENCY_KEY=erp-factura-000123");
  });

  test("timeout al emitir: no sugiere emitir una factura nueva, sino reenviar con la misma key", async () => {
    const mock = startMock({
      "POST /documents": async () => {
        await Bun.sleep(300);
        return authorized();
      },
    });
    const { code, err } = await run(mock, { IDEMPOTENCY_KEY: "erp-factura-000123" }, { timeoutMs: 50 });
    expect(code).toBe(1);
    expect(err).toContain("IDEMPOTENCY_KEY=erp-factura-000123");
  });

  test("sin conexión: mensaje claro y código 1", async () => {
    const { code, err } = await (async () => {
      const out: string[] = [];
      const err: string[] = [];
      const code = await emitir({
        env: { FACTIO_API_KEY: API_KEY, FACTIO_API_URL: "http://127.0.0.1:1" },
        out: (l) => out.push(l),
        err: (l) => err.push(l),
      });
      return { code, err: err.join("\n") };
    })();
    expect(code).toBe(1);
    expect(err).toContain("http://127.0.0.1:1");
  });
});

describe("buildFactura", () => {
  const ids = {
    issuerId: ISSUER_ID,
    establishmentId: ESTABLISHMENT_ID,
    emissionPointId: EMISSION_POINT_ID,
  };

  test("los montos cuadran: líneas, impuestos y pagos", () => {
    const f = buildFactura(ids, { idempotencyKey: "k-1" });
    const cents = (v: string) => Math.round(Number(v) * 100);
    const lineSubtotals = f.lines.reduce((s, l) => s + cents(l.subtotal), 0);
    const taxTotal = f.taxes.reduce((s, t) => s + cents(t.tax_amount), 0);
    const paid = f.payments.reduce((s, p) => s + cents(p.total), 0);
    expect(lineSubtotals).toBe(cents(f.subtotal));
    expect(taxTotal).toBe(cents(f.total_tax));
    expect(cents(f.subtotal) - cents(f.total_discount) + cents(f.total_tax)).toBe(cents(f.total));
    expect(paid).toBe(cents(f.total));
  });

  test("issue_date usa la fecha de Ecuador (America/Guayaquil, UTC-5)", () => {
    // 2026-10-21 02:30 UTC todavía es 2026-10-20 en Guayaquil.
    const now = new Date("2026-10-21T02:30:00Z");
    expect(guayaquilToday(now)).toBe("2026-10-20");
    expect(buildFactura(ids, { idempotencyKey: "k-1", now }).issue_date).toBe("2026-10-20");
  });
});
