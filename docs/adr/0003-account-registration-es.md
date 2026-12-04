> Traducción al español de [`0003-account-registration.md`](0003-account-registration.md). La versión en inglés es la fuente de verdad: ante cualquier diferencia, vale el original.

# ADR 0003: Registro de cuentas

- Estado: aceptada
- Fecha: 2026-09-15
- Issue: DIS-102
- Reutiliza: [ADR 0001](0001-authentication-and-session-identity-es.md)
- Modificado por: [ADR 0005](0005-capability-packages-inside-identity-es.md)

## Contexto

El registro debe crear la cuenta requerida por la historia padre y establecer de inmediato
el acceso para clientes web o nativos. El flujo acepta un nombre visible, email,
contraseña y la elección de entrega del refresh token. Debe rechazar emails mal formados, contraseñas
débiles y emails duplicados sin guardar credenciales en texto plano ni dejar un
usuario, perfil o sesión parcial cuando falla una escritura.

El registro entra al sistema de autenticación pero no define un segundo tipo de
sesión. El ADR 0001 ya es dueño de la firma de access tokens, el almacenamiento de refresh tokens y su
entrega al cliente, la vida útil de la sesión y las decisiones de identidad mutable. El ADR 0002 sigue siendo dueño de
la validación, la rotación y la revocación una vez que existe la sesión inicial.

## Decisión

### Contrato público y fallas seguras

`POST /api/v1/users` acepta `display_name`, `email`, `password` y
`refresh_token_delivery` (`cookie` o `body`) acotados. Los campos desconocidos y los requests
estructuralmente inválidos conservan la respuesta depurada `422 invalid_request` usada por la autenticación.

Las fallas de política específicas del registro son estables y no contienen valores rechazados:

| Condición | Resultado HTTP | Por qué es distinta |
| --- | --- | --- |
| Email normalizado existente | `409 email_in_use` | La historia padre exige explícitamente decirle al usuario que el email ya está en uso. |
| Sintaxis de email mal formada | `422 invalid_email` | El cliente debe identificar el campo que impide el registro. |
| Contraseña por debajo de la política fija | `422 weak_password` | La historia padre exige mostrar los requisitos mínimos. |
| Nombre visible compuesto solo por espacios | `422 invalid_display_name` | Un perfil no puede cumplir su invariante de base de datos con un nombre vacío. |

Toda respuesta de este endpoint que transporta credenciales usa `Cache-Control: no-store`.
Revelar emails duplicados permite la enumeración de cuentas por diseño porque es un
resultado explícito del producto; el login sigue ocultando las cuentas desconocidas y suspendidas.

### Política de entrada

Los nombres visibles usan `strip()` y conservan los espacios internos y las mayúsculas/minúsculas. Los emails reutilizan
la regla `strip().lower()` del login para que el registro guarde exactamente la forma que luego se usa para
buscar credenciales. La biblioteca `email-validator` verifica la sintaxis con la verificación de entregabilidad
desactivada: la creación de cuentas no realiza DNS ni otra E/S externa y no falla
porque un sistema de correo no esté disponible.

Las contraseñas se aceptan solo cuando contienen al menos ocho caracteres, una letra
mayúscula, una letra minúscula y un dígito ASCII. El transporte además limita las contraseñas a
128 caracteres antes del trabajo intensivo en memoria. Las contraseñas no se recortan ni se modifican de otra forma.

Un único `Argon2PasswordProcessor` a nivel de proceso realiza tanto la verificación del login como el
hash del registro en hilos worker bajo el mismo limitador de capacidad. Esto hace que el
presupuesto de memoria de autenticación existente cubra todo el trabajo de Argon2id en lugar de permitir que cada
endpoint consuma su propia asignación completa.

### Transacción y concurrencia de duplicados

El servicio de registro realiza el trabajo en este orden:

1. Normalizar y validar el nombre visible, el email y la política de contraseñas.
2. Hashear la contraseña fuera de cualquier transacción de base de datos o conexión del pool.
3. Generar los identificadores de usuario/sesión, una credencial de refresh opaca y el access
   token firmado sin abrir una transacción de base de datos.
4. Pedirle a una única operación del repositorio que inserte el usuario, el perfil y la sesión en una
   transacción.
5. Devolver las credenciales de sesión solo después de que esa transacción haga commit.

Generar las credenciales antes de la transacción mantiene el trabajo criptográfico fuera del
alcance de la base de datos. Una escritura fallida hace que esos valores generados sean inalcanzables porque
nunca se devuelven. Una falla al insertar el perfil o la sesión hace rollback de la
fila del usuario como parte de la misma transacción.

La restricción existente de PostgreSQL `uq_users_email` es la autoridad de concurrencia.
La inserción del usuario apunta a esa restricción nombrada con `ON CONFLICT DO NOTHING RETURNING`;
si no se devuelve ningún usuario, significa `EmailAlreadyRegisteredError`. Esto produce exactamente un ganador
cuando compiten duplicados normalizados y evita una ventana de verificar-y-luego-insertar. Otros errores de
integridad siguen siendo fallas en lugar de etiquetarse erróneamente como email duplicado.

### Sesión inicial

El registro usa el emisor de credenciales de refresh existente, el emisor de access tokens RS256,
la duración de sesión de siete días, la respuesta de identidad, los atributos de cookie y la entrega nativa
en el cuerpo. La nueva cuenta empieza activa, sin staff y con la versión de seguridad 1. La
base de datos guarda solo la clave de búsqueda SHA-256 de la credencial de refresh.

El router comparte una única función de entrega de respuestas entre el login y el registro porque
la entrega excluyente del refresh y la política de cookies son un único contrato de seguridad. El registro
no cambia los claims JWT, las vidas útiles de los tokens, la rotación del refresh, la validación ni el logout.

### Recuperación ante respuestas perdidas

Devolver las credenciales solo después del commit de la transacción significa que una respuesta todavía puede
perderse después de que la cuenta, el perfil y la sesión inicial ya sean durables. Users no puede reemitir
esa credencial de refresh inicial: la base de datos guarda solo su hash de búsqueda SHA-256, no
el valor del cliente. Por lo tanto, un timeout de transporte no puede traducirse de forma segura dentro de
Users ni en una segunda respuesta de registro ni en un resultado duplicado exitoso.

Cuando Gateway informa el límite específico `504` del registro, el cliente puede usar el
contrato de login existente una vez con las mismas credenciales. El login crea una sesión
distinta para la misma cuenta y entrega sus propias credenciales según las reglas normales
de cookie/cuerpo. Esta recuperación pertenece al límite entre Gateway y el cliente; no agrega ningún
endpoint de Users, respuesta de registro guardada ni comportamiento especial para cuentas duplicadas.
El timeout de Gateway y las restricciones del cliente se mantienen en el
[ADR 0005](../../../discordia-gateway/docs/adr/0005-registration-outcome-recovery-es.md) de Gateway.

### Ubicación de los módulos

El registro tiene motivos independientes de cambio en sus límites de aplicación, HTTP, esquema y
SQLAlchemy, así que esos archivos ahora viven juntos bajo el paquete de capacidad `identity/accounts`.
Esto evita que el comportamiento de perfil, sesión y recuperación se acumule
en un único módulo de transporte o persistencia solo porque pertenecen a Users.

La división se detiene en ese límite de capacidad. La persistencia de login y de ciclo de vida de sesiones
sigue junta en `identity/sessions/repository.py`, como decidió el ADR 0002, porque
comparten el bloqueo de cuenta/sesión y los conceptos de estado mutable de sesión. La entrega de credenciales
de sesión vive en `identity/sessions/delivery.py` y la reutilizan tanto el registro como el
login, lo que evita duplicar la política de cookies y el acoplamiento entre routers.

## Alternativas rechazadas

- **Verificar el email antes de la inserción:** una segunda consulta igual no puede evitar una carrera;
  la restricción de la base de datos debe decidir el ganador, así que la verificación previa no agrega corrección.
- **Crear la cuenta, el perfil y la sesión en transacciones separadas:** una falla posterior
  podría dejar una cuenta inutilizable o una cuenta que no recibió el acceso prometido.
- **Hashear dentro de la transacción de escritura:** Argon2id mantendría una conexión a la base de datos y
  una transacción durante un trabajo deliberadamente costoso.
- **Escribir una expresión regular propia para emails:** las regex comunes rechazan sintaxis válida o
  aceptan direcciones mal formadas y se convierten en un estándar local no documentado.
- **Verificar la entregabilidad del email durante el registro:** la disponibilidad de DNS/red se
  convertiría en una dependencia sincrónica sin proveer verificación de la titularidad del email.
- **Devolver una forma de token exclusiva del registro:** los clientes necesitarían dos modelos de sesión y
  la política de seguridad podría divergir de la del login.

## Consecuencias

- El registro agrega una dependencia de Python fijada para la sintaxis de email basada en estándares.
- El registro duplicado realiza trabajo de Argon2id antes de que PostgreSQL informe el conflicto;
  el limitador de capacidad compartido acota este costo, mientras que el rate limiting de Gateway sigue siendo el
  control de abuso en el borde.
- Un registro exitoso tiene las mismas dependencias de disponibilidad que el login: Users,
  PostgreSQL y el material local de firma de access tokens.
- Un cliente que perdió una respuesta de registro confirmada puede recibir una sesión de login normal
  separada. La sesión inicial sigue siendo inaccesible para ese cliente y sigue
  su ciclo de vida común de vencimiento/revocación; no se crea una segunda cuenta ni un segundo perfil.
- El esquema y los permisos de ejecución existentes son suficientes, así que no hay migración,
  cambio de configuración ni backfill de datos.
- La verificación de email, una puntuación de contraseñas más estricta, MFA, la unicidad de nombre de usuario y la UI del cliente
  quedan fuera de DIS-102.

## Verificación

Los tests unitarios cubren la normalización, cada regla de contraseña, los emails mal formados, el orden del hash,
la traducción de duplicados, los errores HTTP seguros y la entrega excluyente del refresh. Los tests de
PostgreSQL verifican la contraseña Argon2id guardada y el refresh token hasheado, el flujo HTTP real,
el registro concurrente con un único ganador, el rollback cuando falla la inserción de la sesión y que
un login posterior para una cuenta registrada produce una sesión distinta sin un
segundo usuario ni perfil.
