# Facturación electrónica API SRI Ecuador: ejemplo con Bun y TypeScript

Factio es una API de facturación electrónica para Ecuador, para desarrolladores y empresas que integran la facturación en su sistema sin volverse expertos del SRI. Envías el comprobante; Factio lo gestiona con el SRI, reintenta caídas breves y lo envía por correo al autorizarse. Empieza gratis.

Este repositorio es un ejemplo mínimo y ejecutable: un script de [Bun](https://bun.sh) + TypeScript, **sin dependencias**, que emite una **factura de prueba** a través de la API de Factio, en el ambiente de pruebas del SRI (sin efecto fiscal). Imprime la clave de acceso y el estado, y te dice dónde verlos en el panel web.

- Sitio y panel web: <https://factioapp.com>
- Documentación y referencia de la API: <https://docs.factioapp.com>

## Cómo funciona, en 3 pasos

1. **Crea tu cuenta en el panel web y obtén una API key de pruebas.**
2. **Ejecuta `bun run emitir`.**
3. **Mira la factura, su estado y su autorización en el panel web.**

### 1. Cuenta en el panel web y API key de pruebas

1. Regístrate en <https://factioapp.com/register>.
2. Completa el asistente de registro de tu empresa: emisor (RUC), establecimiento, punto de emisión y certificado de firma electrónica (`.p12`). Deja el emisor en **ambiente de pruebas** (`sri_environment: TEST`). Más contexto sobre el certificado en la guía [Firma XAdES-BES y certificado .p12](https://factioapp.com/guias/firma-xades-bes-p12/).
3. En el panel, entra a **Configuración → API keys** y crea una key en el ambiente **Pruebas**. Cópiala al crearla: no se muestra de nuevo. Una key de pruebas solo funciona con emisores en ambiente de pruebas del SRI y los comprobantes no tienen validez fiscal.

> Nunca subas tu API key a un repositorio. Este proyecto la lee de la variable de entorno `FACTIO_API_KEY` y el `.gitignore` excluye tu archivo `.env`. Si una key queda expuesta, revócala desde el panel.

### 2. Emite la factura de prueba

Necesitas [Bun](https://bun.sh).

```bash
git clone https://github.com/factioapp/api-facturacion-electronica-sri-ecuador.git
cd api-facturacion-electronica-sri-ecuador

cp env.example .env
# edita .env y pega tu API key de pruebas en FACTIO_API_KEY

bun run emitir
```

Resultado esperado:

```text
Emitiendo una factura de prueba para EMPRESA EJEMPLO S.A. (ambiente de pruebas del SRI)...

Factura de prueba AUTORIZADA por el SRI (sin efecto fiscal).
  Estado:             AUTHORIZED
  Clave de acceso:    2010202601179214673900110010010000000011234567811
  Nº de autorización: 2010202601179214673900110010010000000011234567811
  Documento (id):     0f6c1d52-8a3e-4b7a-9c21-5d4e7b8a1f90
  Idempotency key:    ejemplo-factura-3ffe3a01-db33-47af-a168-0e44836fade5

Míralo en el panel web (estado y autorización): https://factioapp.com/documents/0f6c1d52-8a3e-4b7a-9c21-5d4e7b8a1f90
```

El script (código en [`src/emitir.ts`](src/emitir.ts) y [`src/factura.ts`](src/factura.ts)):

1. Consulta tu emisor de pruebas, su establecimiento y su punto de emisión (`GET /issuers`, `GET /issuers/{id}/establishments`, `GET /issuers/{id}/establishments/{id}/emission-points`).
2. Emite la factura con `POST /documents` (`document_type: "01"`). La emisión es síncrona: la respuesta trae el resultado del SRI.
3. Consulta `GET /documents/{id}` para mostrar la clave de acceso y el estado.

Variables de entorno:

| Variable | ¿Obligatoria? | Descripción |
| --- | --- | --- |
| `FACTIO_API_KEY` | Sí | Tu API key de **pruebas**. El script rechaza keys de producción (`fac_live_...`). |
| `FACTIO_API_URL` | No | URL base de la API. Por defecto `https://api.factioapp.com`, que es la misma para pruebas y producción: el ambiente lo define tu API key (`fac_test_...`), no la URL. |
| `IDEMPOTENCY_KEY` | No | Por defecto se genera una nueva en cada ejecución (una factura nueva por corrida). Defínela para reintentar la **misma** emisión. |

### 3. Míralo en el panel web

Abre el enlace que imprime el script, o entra a <https://factioapp.com> → **Documentos**. Ahí ves la factura, su **estado** y su **autorización**, y puedes descargar el XML y el PDF.

## Idempotencia: reintenta sin duplicar facturas

`POST /documents` acepta `idempotency_key` **en el body** (hasta 255 caracteres). Si reenvías la misma emisión con la misma key, Factio devuelve el documento existente en lugar de crear otro. **No envíes la key como header `Idempotency-Key`: la API no lo lee.** Detalle en [Idempotencia](https://docs.factioapp.com/idempotency).

Si tu cliente corta la conexión por timeout (la API recomienda al menos 60 s; el script espera 90 s), no emitas una factura nueva: vuelve a ejecutar con la misma key.

```bash
IDEMPOTENCY_KEY=ejemplo-factura-000123 bun run emitir
```

## Equivalente con `curl`

Es lo mismo que hace el script, paso a paso.

```bash
export FACTIO_API_KEY="fac_test_REEMPLAZA_CON_TU_API_KEY"
API="${FACTIO_API_URL:-https://api.factioapp.com}"

# 1) IDs de tu emisor (usa uno con "sri_environment": "TEST"), establecimiento y punto de emisión
curl "$API/issuers" -H "X-API-Key: $FACTIO_API_KEY"
curl "$API/issuers/ISSUER_ID/establishments" -H "X-API-Key: $FACTIO_API_KEY"
curl "$API/issuers/ISSUER_ID/establishments/ESTABLISHMENT_ID/emission-points" -H "X-API-Key: $FACTIO_API_KEY"

# 2) Emitir la factura de prueba (reemplaza los tres IDs)
HOY=$(TZ=America/Guayaquil date +%F)
curl -X POST "$API/documents" \
  -H "X-API-Key: $FACTIO_API_KEY" \
  -H "Content-Type: application/json" \
  --max-time 90 \
  -d @- <<EOF
{
  "issuer_id": "ISSUER_ID",
  "establishment_id": "ESTABLISHMENT_ID",
  "emission_point_id": "EMISSION_POINT_ID",
  "document_type": "01",
  "issue_date": "$HOY",
  "numeric_code": "12345678",
  "idempotency_key": "ejemplo-factura-000123",
  "buyer_id_type": "04",
  "buyer_id": "1792146739001",
  "buyer_name": "Empresa de Pruebas S.A.",
  "buyer_address": "Av. de los Shyris N35-17",
  "subtotal": "100.00",
  "total_discount": "0.00",
  "total_tax": "15.00",
  "total": "115.00",
  "lines": [
    {
      "line_number": 1,
      "description": "Servicio de consultoría",
      "quantity": "1",
      "unit_price": "100.00",
      "discount": "0.00",
      "subtotal": "100.00",
      "tax_code": "2",
      "tax_rate_code": "4"
    }
  ],
  "taxes": [
    {
      "tax_code": "2",
      "tax_rate_code": "4",
      "taxable_base": "100.00",
      "rate": "0.1500",
      "tax_amount": "15.00"
    }
  ],
  "payments": [
    { "line_number": 1, "payment_method_code": "20", "total": "115.00" }
  ]
}
EOF

# 3) Consultar el documento: clave de acceso y estado (usa el document_id de la respuesta anterior)
curl "$API/documents/DOCUMENT_ID" -H "X-API-Key: $FACTIO_API_KEY"
```

Los montos deben cuadrar: la suma de las líneas con `subtotal`, los impuestos con `total_tax` y los pagos con `total`. Si el SRI autoriza el comprobante, la API responde `200` con `status: "AUTHORIZED"`.

## Si no queda autorizada

Un comprobante devuelto o no autorizado **no es un error HTTP**: la API responde `202` con el `status` y los `sri_messages`. El script los imprime y termina con código de salida `1` si el SRI devuelve o no autoriza el comprobante.

| `status` | Qué hacer |
| --- | --- |
| `DEVUELTA` / `REJECTED` | Revisa `sri_messages`. Corrige los datos y emite un comprobante nuevo con una `idempotency_key` nueva. Guía: [DEVUELTA y NO AUTORIZADO](https://factioapp.com/guias/sri-devuelta-no-autorizado/). |
| `PENDING_AUTHORIZATION` | No es un fallo: la factura fue aceptada y espera la autorización del SRI (el script termina con código `0` y te lo indica). No emitas otra: revisa su estado en el panel web (abre el comprobante y usa **Consultar SRI**) o con `GET /documents/{id}`. |

Otros errores (`401`, `409`, `422`, `503`) se muestran con el `error_code` y el `detail` que devuelve la API. Referencia: [Manejo de errores](https://docs.factioapp.com/errors).

## Tests

```bash
bun test
```

Los tests levantan un servidor local que imita la API (no llaman a la API real ni usan ninguna API key) y comprueban el método, la ruta, los headers (`X-API-Key`), el body de `POST /documents` (incluida la `idempotency_key`) y los caminos de éxito y de error.

## Guías y recursos

- [Factio](https://factioapp.com): sitio y panel web.
- [Documentación y referencia de la API](https://docs.factioapp.com) · [Quickstart](https://docs.factioapp.com/quickstart) · [Emitir factura](https://docs.factioapp.com/guides/emit-invoice).
- [API de facturación electrónica SRI](https://factioapp.com/api-facturacion-electronica/) y [Facturación electrónica en Ecuador](https://factioapp.com/facturacion-electronica-ecuador/).
- [Guías técnicas del SRI](https://factioapp.com/guias/): [clave de acceso](https://factioapp.com/guias/clave-de-acceso/), [DEVUELTA y NO AUTORIZADO](https://factioapp.com/guias/sri-devuelta-no-autorizado/), [RIDE vs XML autorizado](https://factioapp.com/guias/ride-vs-xml-autorizado/), [firma XAdES-BES y certificado .p12](https://factioapp.com/guias/firma-xades-bes-p12/).
- Soporte: soporte@factioapp.com

## Licencia

[MIT](LICENSE) © Factio

---

## English (short)

An SRI e-invoicing API example for Ecuador. Factio is an e-invoicing API for Ecuador, for developers and businesses that build invoicing into their own system without becoming SRI experts. This repo is a minimal Bun + TypeScript script (zero runtime dependencies, plain `fetch`) that emits a **test invoice** (factura) in the SRI test environment, with no fiscal effect.

1. Sign up in the web app at <https://factioapp.com>, finish the company setup, and create a **test** API key under *Configuración → API keys*.
2. `cp env.example .env`, set `FACTIO_API_KEY`, then run `bun run emitir`. The script prints the status and the *clave de acceso*.
3. Open the printed link to see the invoice, its status and its authorization in the web app.

The idempotency key goes in the request **body** (`idempotency_key`), not in a header. Re-run with the same `IDEMPOTENCY_KEY` to retry without creating a duplicate. Docs: <https://docs.factioapp.com>. Run the tests with `bun test` (local mock server, no real API calls). License: MIT.
