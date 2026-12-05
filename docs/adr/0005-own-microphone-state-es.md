> Traducción al español de [`0005-own-microphone-state.md`](0005-own-microphone-state.md). La versión en inglés es la fuente de verdad: ante cualquier diferencia, vale el original.

# ADR 0005: Estado del micrófono propio y de silenciar a todos

- Estado: aceptada
- Fecha: 2026-10-06

## Contexto

Los participantes de voz necesitan mostrarles a los demás si tienen el micrófono
apagado y si silenciaron a todos (si se ensordecieron). Cada pestaña o
dispositivo es un participante independiente según
[ADR 0003](0003-transient-voice-rooms-es.md), así que el estado pertenece a un
participante y no a la cuenta. El audio queda en los clientes Web y Android;
Communications solo puede retransmitir lo que un cliente declara, a través de
los rosters secuenciados que ya reparan los anuncios perdidos. Los comandos
pueden reintentarse o competir con el logout, y el comando `voice_set_microphone`
existente, los clientes y los esquemas del broker solo conocían un flag de
silenciado.

## Decisión

Mantener booleanos estrictos `muted` y `deafened` en cada participante de voz
temporal. `deafened=true` requiere `muted=true`; rechazar comandos y snapshots
del broker contradictorios. Un nuevo `voice_join` puede declarar su par inicial; omitirlo significa `false` para los
clientes existentes. Repetir un ingreso conserva el participante y el estado
actuales. Después de reconectarse, el cliente se une con su estado actual real y
un nuevo ID de participante; no se guarda ninguna preferencia de cuenta ni
historial del micrófono.

Extender `voice_set_microphone` para que asigne ambos valores absolutos juntos.
Omitir `deafened` significa false, así que los clientes existentes que solo
silencian conservan su comportamiento. El socket registrado
tiene que ser dueño del ID de participante provisto y conservar el acceso
`connect_voice` actual. Nunca aceptar una identidad de usuario/sesión enviada
por el cliente. Volver a chequear la identidad después de las esperas de
permisos y del broker para que el logout gane frente a operaciones concurrentes.

Publicar el roster completo y secuenciado existente del proceso, después
confirmar la aceptación local con `voice_microphone_set` y entregar los rosters
actualizados a los clientes. Los observadores autorizados reciben el mismo
estado a través del `voice_presence` existente. Repetir un comando vuelve a
publicar el estado asignado. Los snapshots existentes reparan los anuncios
perdidos; las secuencias viejas de un proceso no pueden restaurar un estado
anterior.

## Alternativas y consecuencias

Un flag a nivel de cuenta acoplaría incorrectamente pestañas/dispositivos
independientes. Un toggle desharía un cambio al reintentarse. Dos comandos
separados podrían anunciar a un participante ensordecido con el micrófono
activo. Extender el comando existente también mantiene un único camino de ACK/reintento.
Eventos delta separados requerirían otra regla de orden/recuperación; el roster existente ya maneja el descubrimiento tardío.

El estado es la declaración del cliente, no una prueba de que el audio se
detuvo. Web/Android son dueños de sus pistas; Communications nunca lee ni
transporta audio. Un ACK
no prueba la entrega al peer. Las señales encoladas chequean la identidad inmutable de participante/usuario, así que cambiar `muted`
no invalida la negociación. Los cambios comunes conservan la admisión y la
señalización; la falla del broker sigue la política existente de retiro de la
sala. Un ACK fallido del emisor quita solo a ese participante y anuncia su
salida; los peers y observadores sanos conservan su admisión. Después, la ruta
del socket limpia al emisor fallido.

No hace falta ninguna migración, dependencia, variable de entorno ni cambio en
el ciclo de vida de las sesiones. Los participantes que solo escuchan pueden
declarar silencio mientras `can_speak=false`; quitar el silenciado sigue
prohibido.

Reemplazar las dos instancias de Communications juntas: los esquemas estrictos
más viejos del broker rechazan `deafened` en los participantes y en los
emisores de señales ruteadas. Drenar las dos instancias viejas, reemplazar ambas
con la imagen compatible, verificar la readiness y después habilitar el nuevo
cliente Web. Los clientes vuelven a unirse con IDs de participante nuevos. Los
clientes Web/Android viejos que solo silencian siguen siendo usables e ignoran
los campos agregados al roster.

El rollback primero retira el nuevo cliente Web, incluidas las pestañas ya
abiertas, para que deje de enviar `deafened` en los ingresos y los comandos.
Después, drenar y reemplazar las dos instancias del backend juntas. Una flota de
backend mixta no está soportada; revertir solo un servidor mientras los clientes
nuevos siguen activos no es un rollback compatible.

Ver el [contrato de voz](../voice-protocol.md#own-microphone-state).
