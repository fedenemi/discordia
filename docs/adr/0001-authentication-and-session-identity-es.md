> Traducción al español de [`0001-authentication-and-session-identity.md`](0001-authentication-and-session-identity.md). La versión en inglés es la fuente de verdad: ante cualquier diferencia, vale el original.

# ADR 0001: Autenticación e identidad de sesión

- Estado: aceptada
- Fecha: 2026-09-10
- Issue: DIS-98

## Contexto

Los usuarios deben autenticar clientes web y nativos sin permitir que Gateway ni los
servicios downstream emitan identidad. El diseño debe limitar la enumeración de credenciales, las filtraciones de base de datos y
de tokens, la identidad falsificada o desactualizada, las carreras de login, el agotamiento de recursos y el compromiso de claves.
Un token firmado por sí solo no puede proporcionar revocación inmediata.

## Decisión

### Responsabilidad y flujo

- Users verifica credenciales, crea y valida sesiones, rota refresh
  tokens hasheados, realiza el logout y firma los access tokens. La aplicación en Gateway es DIS-99;
  los detalles del ciclo de vida están registrados en [ADR 0002](0002-session-validation-refresh-and-revocation-es.md).
- Los servicios dueños de recursos conservan la autorización de dominio.
- `POST /api/v1/users/sessions` acepta `email`, `password` y
  `refresh_token_delivery` (`cookie` o `body`) acotados. El email usa `strip().lower()`.
- Un email desconocido, una contraseña incorrecta y una cuenta suspendida devuelven el mismo
  `401 invalid_credentials`; una entrada mal formada devuelve un `422 invalid_request` depurado.

El login usa esta secuencia segura en cuanto a recursos y carreras:

1. Leer un snapshot de seguridad de la cuenta y liberar la conexión a la base de datos.
2. Ejecutar una verificación Argon2id real o ficticia en un hilo worker. Un limitador a nivel de proceso
   permite dos por defecto; los rate limits de Gateway siguen siendo necesarios.
3. En una transacción nueva, bloquear la cuenta y volver a verificar el estado, el hash de la contraseña y
   `security_version`.
4. Insertar la sesión y hacer commit, o fallar de forma genérica si el snapshot cambió.

Un contrato de unidad de trabajo de login mantiene SQLAlchemy fuera del servicio de aplicación y es dueño
del límite transaccional.

### Tokens

Users firma JWT RS256 con una clave RSA privada de al menos 2048 bits. Los verificadores reciben
solo claves públicas y las seleccionan mediante el `kid` obligatorio. Se rechazó HS256 porque
cada verificador también podría emitir tokens.

| Claims | Significado |
| --- | --- |
| `iss`, `aud` | Emisor y audiencia de API obligatorios |
| `sub`, `sid`, `sv` | UUID del usuario, UUID de la sesión y versión de seguridad |
| `iat`, `nbf`, `exp` | Momentos de emisión, aceptación y vencimiento |

La vida útil del acceso es de 15 minutos como máximo, con 30 segundos de tolerancia de reloj. Los tokens omiten
email, perfil, estado, staff, roles y permisos porque los payloads son legibles y
esos valores quedan desactualizados. La validación de DIS-146 debe además verificar el estado actual de la cuenta
y de la sesión en cada operación protegida.

Cada sesión obtiene 32 bytes aleatorios de refresh token codificados como base64url sin padding. Users
guarda solo `SHA-256(raw_bytes)`; la alta entropía del token hace que un hash determinístico sea
apropiado para la búsqueda indexada y la rotación. Las sesiones duran como máximo siete días.

- Entrega en navegador: cookie HttpOnly con alcance `/api/v1/users/sessions`.
  HTTPS usa `Secure; SameSite=None; Partitioned` para que un deploy de Web/Gateway en
  sitios separados pueda refrescar dentro del sitio de nivel superior que lo inició. HTTP local
  usa `SameSite=Lax` con `Secure=false`.
- Entrega nativa: respuesta JSON para el almacenamiento seguro de la plataforma; sin cookie.

Los canales de entrega son excluyentes y las respuestas usan `Cache-Control: no-store`. Las topologías
futuras podrían necesitar un token CSRF además de la validación exacta de orígenes permitidos
implementada para el refresh y el logout por cookie.
El éxito devuelve metadatos de vencimiento junto con los `user_id`, `session_id` e `is_staff` actuales;
el contexto de staff no es autorización de dominio.

### Validación y claves

DIS-146 expone `POST /internal/v1/session-validations`; DIS-99 lo llamará en cada
operación protegida, eliminará los encabezados de identidad del cliente e inyectará solo la identidad
devuelta por Users. Esto prioriza la revocación inmediata por sobre el cache. Gateway valida los claims
JWT inmutables; Users valida el estado actual de la cuenta y la sesión, como se detalla en el ADR 0002.

Infra genera de forma atómica un par RSA ignorado. El archivo privado tiene modo `0600` y se
monta solo en Users; producción requiere secretos gestionados. La rotación publica la
nueva clave pública, cambia Users a su clave privada/`kid` correspondiente, conserva la clave pública
anterior durante la vida útil del acceso más la tolerancia y luego retira el par anterior.

## Consecuencias

- El compromiso de la clave privada permite falsificaciones hasta que los verificadores eliminen esa clave pública.
- El robo de un refresh token sigue siendo útil hasta el vencimiento o la revocación.
- La validación por operación hace que el tráfico protegido dependa de la disponibilidad de Users.
- Varios logins crean varias sesiones; la gestión de dispositivos, MFA, la federación y
  el logout de todos los dispositivos quedan fuera de alcance.

## Verificación

Los tests cubren fallas genéricas, Argon2id ficticio y acotado en hilos worker, recursos de base de datos
liberados, carreras de seguridad, claims RS256, hash y entrega del refresh, persistencia en PostgreSQL
y comportamiento HTTP. Infra verifica el par de claves y los contratos de Compose.

## Alternativas descartadas

_Agregado el 2026-12-04 (auditoría de requisitos, WP-14) para completar este registro; la decisión anterior no cambia._

**Registrada** marca una opción que este registro o un documento vinculado ya rechaza;
el motivo se toma de allí. **Comparable** marca una opción técnicamente comparable
descartada por la restricción citada; el repositorio no registra que se haya
evaluado cuando se tomó la decisión.

- **Registrada — HS256 (una clave simétrica compartida).** Cada verificador también
  podría emitir tokens ("Tokens").
- **Registrada — que Gateway o un servicio downstream emita identidad.** Solo Users
  verifica credenciales y firma access tokens ("Contexto").
- **Registrada — un token firmado como única verificación de validez.** No puede proporcionar
  revocación inmediata; el logout y los cambios de seguridad seguirían siendo utilizables hasta el
  vencimiento ("Contexto" y
  [ADR 0002](0002-session-validation-refresh-and-revocation.md#alternatives-rejected)).
- **Registrada — cachear el resultado de la validación en Gateway.** El diseño prioriza
  la revocación inmediata por sobre el cache; el ADR 0002 registra que un cache mejora la
  disponibilidad pero abre una ventana de revocación.
- **Registrada — email, perfil, estado, staff, roles o permisos en los
  claims.** Los payloads son legibles y esos valores quedan desactualizados ("Tokens").
- **Registrada — sesiones deslizantes de siete días.** El ADR 0002 las rechaza porque
  la actividad común se convertiría en una persistencia de login indefinida.
- **Comparable — un hash con salt o lento para los refresh tokens.** El token es de 32
  bytes aleatorios, y el registro indica que esta entropía hace que un SHA-256
  determinístico sea apropiado para la búsqueda indexada y la rotación; un salt por fila
  impediría esa búsqueda.
- **Comparable — un error distinto para email desconocido, contraseña incorrecta y
  cuenta suspendida.** El contexto exige limitar la enumeración de credenciales, así que
  los tres casos comparten `401 invalid_credentials` y un email desconocido igual
  ejecuta una verificación Argon2id ficticia.
- **Comparable — mantener la conexión a la base de datos durante el hash de la contraseña.** El
  contexto menciona el agotamiento de recursos; la secuencia de login libera la conexión
  antes de la verificación Argon2id y vuelve a verificar la cuenta en una transacción nueva.

El código fuente cambió desde que se escribió este registro, sin modificar la decisión:
"Consecuencias" enumera MFA y la federación como fuera de alcance. Registros posteriores agregaron
el login con Google ([ADR 0011](0011-google-login-and-account-linking-es.md)),
la autenticación con PIN ligada al dispositivo
([ADR 0012](0012-device-bound-pin-authentication-es.md)) y TOTP
([ADR 0013](0013-totp-challenges-and-recovery-codes-es.md)).
