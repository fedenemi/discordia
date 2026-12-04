> Traducción al español de [`0015-payment-providers.md`](0015-payment-providers.md). La versión en inglés es la fuente de verdad: ante cualquier diferencia, vale el original.

# ADR 0015: Mercado Pago y PayPal como proveedores de pago

- Estado: aceptada
- Fecha: 2026-11-11
- Issue: DIS-379
- Relacionadas: DIS-16, DIS-93, DIS-94, DIS-95
- Renumerada: 2026-12-04, de 0007 a 0015. Dos registros tenían el número 0007;
  [estado de la plataforma](0007-platform-status-ownership-and-polling-es.md) se commiteó primero
  y lo conserva. La decisión de abajo no cambia.

## Contexto

La épica de Monetization necesita dos flujos con dinero real: compras únicas de paquetes de puntos
(DIS-95) y una suscripción Premium recurrente que los usuarios pueden cancelar (DIS-94, DIS-93).
Discordia es un proyecto universitario llevado adelante desde Argentina, y a los usuarios de fuera de Argentina
se les debe poder cobrar en USD. Los proveedores deben:

- no agregar ningún costo monetario para integrar y testear, con comisiones solo sobre ventas reales;
- aceptar cuentas de desarrollador creadas desde Argentina sin falsear el
  país del equipo;
- soportar checkout único y cobro recurrente con webhooks;
- poder imitarse localmente para que los servicios se puedan desarrollar y testear offline.

Las opciones gratuitas comparadas el 2026-11-11 fueron:

| Opción | Alta desde Argentina | Monedas para este equipo | Único y recurrente | Doble local |
| --- | --- | --- | --- | --- |
| Mercado Pago (Checkout Pro, Subscriptions) | Nativa; tarjetas locales | Solo ARS para una cuenta argentina; USD solo mediante un programa transfronterizo no documentado para Argentina | Sí | Ninguno oficial |
| PayPal REST (Orders v2, Subscriptions v1) | Sí; las cuentas argentinas reciben USD desde el exterior | USD y otras monedas de PayPal; no ARS | Sí | Ninguno oficial |
| Stripe (modo test, sandboxes) | No se ofrece: la lista de países de alta excluye a Argentina | — | Sí | `stripe-mock` oficial sin estado |
| Polar.sh, Lemon Squeezy, Paddle (merchants of record) | Sandboxes sí; pagos a Argentina sin confirmar (Polar paga a través de Stripe) | USD | Sí | Ninguno |

Stripe tiene las mejores herramientas locales, pero registrarse bajo otro país violaría
sus términos, así que se excluye en lugar de clasificarse. Los merchants of record cobran alrededor de
5% + 50¢ por venta y no se pudo confirmar que paguen a Argentina.

## Decisión

Usar dos proveedores, elegidos por compra:

- **Mercado Pago** para los usuarios a los que se les cobra en Argentina, en ARS: Checkout Pro mediante la
  Orders API (`POST /v1/orders` con `X-Idempotency-Key`, `GET /v1/orders/{id}`) para
  los puntos, y suscripciones sin plan (`POST /preapproval`,
  `GET`/`PUT /preapproval/{id}`) para Premium. Mercado Pago marca la Preferences API anterior de Checkout Pro
  como próxima a discontinuarse, así que no se usa. Los webhooks llevan un
  `x-signature` HMAC-SHA256 sobre `id:<data.id>;request-id:<x-request-id>;ts:<ts>;`.
- **PayPal** para los usuarios a los que se les cobra fuera de Argentina, en USD: Orders v2 con intent `CAPTURE`
  para los puntos y Subscriptions v1 (product, plan, subscription, cancel) para
  Premium. Los webhooks se verifican mediante `POST /v1/notifications/verify-webhook-signature`
  o con la firma por certificado de PayPal.

Con ambos proveedores, un webhook solo dispara una lectura del pago, la orden o la
suscripción; nunca se confía en su cuerpo como el estado del pago. Cómo se le
asigna un proveedor a una compra (por ejemplo, un país de facturación elegido en el checkout) le corresponde
al servicio dueño.

Infra provee dos servicios de Compose opcionales detrás del perfil `payments`, buildeados a partir de
una única imagen `local-payments/`: `mercadopago-mock` y `paypal-mock`. Imitan solo
los endpoints de arriba, renderizan páginas locales del comprador para cada resultado de test y entregan webhooks
firmados. La configuración inicial y los contratos exactos de los mocks están en la [guía de pagos](../payments.md).

Acá no se decide cuál es el servicio de negocio dueño. DIS-93, DIS-94 y DIS-95 actualmente
tienen la etiqueta de Users; el dueño registra sus propias decisiones de pagos, beneficios, moneda e
idempotencia cuando empiece ese trabajo.

## Alternativas descartadas

Esta sección se agregó el 2026-12-04. Reformula, como lista, las opciones que la tabla del Contexto
y la Decisión de arriba ya comparan; no agrega ninguna evaluación nueva.

- **Stripe.** Su lista de países de alta no incluye a Argentina, y registrarse
  bajo otro país violaría sus términos. Se excluye por ese motivo, aunque
  su `stripe-mock` oficial es la mejor herramienta local de las opciones comparadas.
- **Un merchant of record (Polar.sh, Lemon Squeezy, Paddle).** Cada uno cobra alrededor de
  5% + 50¢ por venta, factura solo en USD, y no se pudo confirmar que pague a
  Argentina (Polar paga a través de Stripe).
- **Mercado Pago como único proveedor.** Una cuenta argentina cobra en ARS; USD está
  disponible solo mediante un programa transfronterizo que no está documentado para Argentina,
  así que a los usuarios de fuera de Argentina no se les podría cobrar en USD.
- **PayPal como único proveedor.** PayPal no cobra en ARS, así que a los usuarios en Argentina
  no se les podría cobrar en su propia moneda.
- **La Preferences API de Checkout Pro de Mercado Pago.** Mercado Pago la marca como próxima a
  discontinuarse, así que las compras de puntos usan la Orders API en su lugar.

## Consecuencias

- Ningún costo monetario nuevo: las cuentas de desarrollador, los sandboxes y los usuarios de prueba de ambos son gratuitos,
  ninguno de los proveedores cobra una tarifa mensual, y ambos cobran por venta real. PayPal agrega una
  comisión de conversión de moneda cuando se convierten USD a ARS, y retirar USD a un
  banco argentino históricamente ha estado restringido.
- El equipo necesita una aplicación de Mercado Pago y una app REST de PayPal. Los access tokens,
  los client secrets, los secrets de webhooks y las contraseñas de las cuentas de prueba quedan en archivos ignorados o
  en secrets del deploy, nunca en Git ni en Linear.
- El dueño implementa dos adaptadores con autenticación, idempotencia y
  verificación de webhooks distintas, y debe otorgar cada orden o período Premium como máximo una vez, aun
  si ambos proveedores o webhooks repetidos lo informan.
- Los webhooks reales requieren URLs HTTPS públicas. El desarrollo local usa los mocks sobre la
  red privada de Compose; el testing deployado necesita rutas en el Gateway que el dueño va a agregar.
- Los mocks no son prueba del comportamiento de los proveedores: guardan el estado en memoria, aproximan
  los períodos de facturación y no simulan cobros de renovación, reembolsos, disputas, períodos de prueba ni
  tokenización de tarjetas. El mock de PayPal firma los webhooks con una clave HMAC interna, así que solo
  el postback de verificación funciona localmente, no la verificación por certificado. La integración
  igual debe verificarse una vez contra cada sandbox real.
- Si más adelante el equipo reemplaza un proveedor, este ADR queda reemplazado y el módulo de mock
  correspondiente se reemplaza, sin cambiar hoy ningún contrato de servicio.
