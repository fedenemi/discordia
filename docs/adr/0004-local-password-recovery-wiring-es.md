> Traducción al español de [`0004-local-password-recovery-wiring.md`](0004-local-password-recovery-wiring.md). La versión en inglés es la fuente de verdad: ante cualquier diferencia, vale el original.

# ADR 0004: Cableado local de la recuperación de contraseña

- Estado: aceptada
- Fecha: 2026-09-18
- Issue: DIS-114
- Relacionadas: DIS-20, DIS-112, DIS-113, DIS-115, DIS-147, DIS-148

## Contexto

Users ya acepta solicitudes de recuperación de contraseña, guarda solo un hash del token de reseteo y
publica trabajo de email protegido desde un outbox durable. Notifications ya valida,
deduplica, descifra, reintenta y entrega ese trabajo. El entorno local ya
provee PostgreSQL, RabbitMQ y Mailpit, pero no mapeaba en ambos procesos los switches de la funcionalidad,
la clave de recuperación compartida, la configuración del publisher, el remitente, el link ni el lease de reintentos.
Al entorno aislado también le faltaba un runtime real de Notifications con el cual
demostrar la composición entre repositorios.

Este registro explica solo las decisiones de cableado de Infra. Los ADR de autenticación/sesión de Users
y el ADR de entrega de recuperación de Notifications siguen siendo la autoridad sobre el comportamiento
de negocio y de seguridad.

## Decisión

### Preservar los límites de ownership

El flujo local es:

```mermaid
flowchart LR
    request[Recovery request] --> users[Users]
    users --> usersDb[(Users outbox)]
    usersDb --> publisher[Users publisher]
    publisher --> rabbit[RabbitMQ]
    rabbit --> notifications[Notifications]
    notifications --> notificationsDb[(Delivery job and attempts)]
    notifications --> mailpit[Mailpit SMTP]
```

Users sigue siendo la autoridad sobre la elegibilidad de la cuenta, la validez del token de reseteo, el reemplazo
de la contraseña, el avance de la versión de seguridad y la revocación de sesiones. Notifications usa
la expiración solo como guarda de envío; no valida ni consume el bearer. RabbitMQ no es
dueño de la política de reintentos, y que Mailpit acepte un mensaje no prueba la entrega en la bandeja de entrada.

La ruta de recuperación del Gateway y el rate limiting en el borde no se agregan acá. DIS-114 demuestra el
camino de entrega del backend a través del endpoint de diagnóstico directo de Users, sin convertir un
issue de Infra en un cambio de política de la API pública.

### Usar switches explícitos de opt-in

Los ejemplos commiteados mantienen la recuperación deshabilitada. Los operadores locales habilitan:

- `USERS_RECOVERY_ENABLED` para aceptar y persistir nuevo trabajo de recuperación;
- `USERS_RECOVERY_PUBLISHER_ENABLED` para drenar el trabajo aceptado del outbox de Users; y
- `NOTIFICATIONS_RECOVERY_EMAIL_ENABLED` para crear el consumer de la cola y el worker de reintentos
  de PostgreSQL dentro del proceso.

La aceptación y la publicación están separadas porque detener la emisión de nuevos tokens no debe
dejar varado el trabajo ya aceptado. Notifications no necesita un switch separado para el proceso de reintentos: el
worker programado y acotado pertenece al mismo proceso y al mismo estado de base de datos que su consumer.

### Compartir solo la clave dedicada del sobre protegido

Infra mapea un único `RECOVERY_ENVELOPE_KEY_ID` y `RECOVERY_ENVELOPE_KEY` en Users y
Notifications. La clave es exactamente de 32 bytes aleatorios en forma canónica Base64URL sin padding.
Se guarda solo en configuración de runtime ignorada y nunca es la clave de firma RSA de Users.
Una única clave configurada coincide con el contrato actual de la aplicación, versión uno; un
anillo de rotación queda diferido hasta que alguna de las aplicaciones asuma ese requisito.

La instancia local de RabbitMQ conserva su única credencial de desarrollo existente y ambos
servicios la reutilizan. Agregar aprovisionamiento de usuarios del broker solo para la separación local
ampliaría este issue a la administración de autorización del broker. En cambio, producción debe
otorgar permisos separados de mínimo privilegio para producer y consumer.

### Mantener la autenticación disponible durante fallas del broker

Users recibe la dirección interna de RabbitMQ pero no obtiene una dependencia de Compose sobre
la salud de RabbitMQ. Su outbox durable hace que la disponibilidad del broker sea asincrónica: la recuperación puede
devolver el resultado genérico de aceptación y las operaciones de login/sesión siguen disponibles mientras
la publicación se reintenta. Notifications espera a RabbitMQ y Mailpit en el arranque local
inicial porque esas dependencias son necesarias para su responsabilidad de entrega habilitada.

### Ejercitar límites de falla reales

El archivo de Compose aislado ahora incluye las migraciones y el runtime de Notifications, mientras que todas
las bases de datos, los datos de RabbitMQ, las claves, el material de sobres y los puertos publicados siguen siendo temporales
para la aserción. La aserción demuestra:

1. Una solicitud real de Users llega a Mailpit pasando por las bases de datos de ambos servicios y por RabbitMQ.
2. Publicar exactamente el mismo evento dos veces crea un job actual, un intento y un email.
3. Una respuesta SMTP `451` estructurada registra un intento transitorio y conserva el
   trabajo protegido; una vez quitada la falla inyectada, un intento numerado posterior tiene éxito y
   el estado terminal lo borra.
4. La falta de disponibilidad de RabbitMQ deja trabajo sin publicar en el outbox de Users; cuando el broker
   vuelve, ese mismo trabajo se entrega.

El test no afirma que el email se entregue exactamente una vez a través de un lease vencido de Notifications. SMTP
puede haber aceptado un mensaje antes de una caída del worker, y una recuperación posterior del lease puede enviarlo
de nuevo. Los valores estables de `Message-ID` derivados del evento ayudan a la deduplicación aguas abajo sin
convertir esa ambigüedad en una garantía falsa.

## Alternativas rechazadas

- **Habilitar la recuperación por defecto con una clave commiteada:** commitearía un secret utilizable y
  haría que el arranque local no relacionado dependa de configuración sensible coordinada.
- **Reutilizar la clave RSA de Users:** mezcla los propósitos de firma y de cifrado de payload y
  esparciría la clave privada de autenticación hacia Notifications.
- **Hacer que Users dependa de la salud de RabbitMQ:** convertiría una caída de la entrega asincrónica
  en una indisponibilidad de autenticación/sesión y contradiría la garantía del outbox.
- **Agregar otro contenedor de reintentos:** duplica el worker programado dentro del proceso de Notifications
  e introduce un límite de deploy sin dueño.
- **Testear solo con eventos fabricados:** no cubre el contrato AES-GCM entre lenguajes, la reconstrucción
  del outbox de Users ni los mapeos de entorno deployados que son responsabilidad de este issue.
- **Afirmar entrega exactamente una vez:** ni la confirmación del broker ni la aceptación SMTP pueden
  commitearse atómicamente con la transacción de PostgreSQL dueña.

## Recorrido por la configuración

- `compose.yaml` mapea los valores de runtime locales a los nombres genéricos que esperan Users y
  Notifications. Reutiliza los servicios existentes de RabbitMQ y Mailpit.
- `compose.test.yaml` provee procesos reales de Users y Notifications sobre dependencias
  temporales. La recuperación sigue deshabilitada salvo que la aserción específica la active.
- `.env.example` y `.env.test.example` documentan cada switch y cada límite de secrets
  sin proveer una clave de sobre utilizable.
- `scripts/assert-compose-contract.sh` evita que los mapeos locales y los valores por defecto seguros
  se desvíen.
- `scripts/assert-password-recovery-flow.sh` genera material RSA/AES efímero,
  ejecuta los tres escenarios de runtime y elimina su proyecto temporal de Compose.
- `README.md`, `docs/local-infrastructure.md` y `docs/system-architecture.md` explican
  la configuración inicial, el ownership, el comportamiento ante fallas y las conexiones de comunicación implementadas.

## Consecuencias

- Los desarrolladores locales deben generar explícitamente una clave de recuperación y habilitar los tres
  switches antes del uso manual.
- La aserción de sesión ordinaria no se ve afectada porque la recuperación está deshabilitada por defecto.
- La aserción específica de recuperación es más lenta que un test unitario porque buildea y ejecuta
  ambas aplicaciones y sus dependencias reales.
- No cambia ninguna dependencia de aplicación, migración de esquema, definición del deploy de producción, contrato
  público del Gateway ni regla de negocio.
