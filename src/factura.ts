/**
 * Payload de una factura (document_type "01") para `POST /documents`.
 * Campos según el schema `DocumentCreate` del OpenAPI de Factio
 * (https://docs.factioapp.com/api-reference) y la guía "Emitir Factura".
 *
 * Los montos van como string con 2 decimales y deben cuadrar:
 * suma de líneas = subtotal, impuestos = total_tax, pagos = total.
 */

export interface EmisorIds {
  issuerId: string;
  establishmentId: string;
  emissionPointId: string;
}

export interface FacturaPayload {
  issuer_id: string;
  establishment_id: string;
  emission_point_id: string;
  document_type: "01";
  issue_date: string;
  numeric_code: string;
  idempotency_key: string;
  buyer_id_type: string;
  buyer_id: string;
  buyer_name: string;
  buyer_address: string;
  subtotal: string;
  total_discount: string;
  total_tax: string;
  total: string;
  lines: Array<{
    line_number: number;
    description: string;
    quantity: string;
    unit_price: string;
    discount: string;
    subtotal: string;
    tax_code: string;
    tax_rate_code: string;
  }>;
  taxes: Array<{
    tax_code: string;
    tax_rate_code: string;
    taxable_base: string;
    rate: string;
    tax_amount: string;
  }>;
  payments: Array<{
    line_number: number;
    payment_method_code: string;
    total: string;
  }>;
}

/** Fecha de hoy (YYYY-MM-DD) en Ecuador continental, sin importar la zona horaria de tu máquina. */
export function guayaquilToday(now: Date = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Guayaquil",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(now);
}

/** 8 dígitos que eliges tú y forman parte de la clave de acceso. */
export function numericCode(): string {
  const [n] = crypto.getRandomValues(new Uint32Array(1));
  return String((n ?? 0) % 100_000_000).padStart(8, "0");
}

export function buildFactura(
  ids: EmisorIds,
  opts: { idempotencyKey: string; now?: Date },
): FacturaPayload {
  return {
    issuer_id: ids.issuerId,
    establishment_id: ids.establishmentId,
    emission_point_id: ids.emissionPointId,
    document_type: "01",
    issue_date: guayaquilToday(opts.now),
    numeric_code: numericCode(),
    // La API lee la idempotency_key del BODY, no de un header.
    idempotency_key: opts.idempotencyKey,
    // Comprador de prueba (RUC), el mismo de la guía de la documentación.
    // Sin buyer_email: así Factio no envía ningún correo en esta prueba.
    buyer_id_type: "04",
    buyer_id: "1792146739001",
    buyer_name: "Empresa de Pruebas S.A.",
    buyer_address: "Av. de los Shyris N35-17",
    subtotal: "100.00",
    total_discount: "0.00",
    total_tax: "15.00",
    total: "115.00",
    lines: [
      {
        line_number: 1,
        description: "Servicio de consultoría",
        quantity: "1",
        unit_price: "100.00",
        discount: "0.00",
        subtotal: "100.00",
        tax_code: "2", // IVA
        tax_rate_code: "4", // 15 %
      },
    ],
    taxes: [
      {
        tax_code: "2",
        tax_rate_code: "4",
        taxable_base: "100.00",
        rate: "0.1500",
        tax_amount: "15.00",
      },
    ],
    payments: [
      {
        line_number: 1,
        payment_method_code: "20", // otros con utilización del sistema financiero
        total: "115.00",
      },
    ],
  };
}
