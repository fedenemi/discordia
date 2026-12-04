> Traducción al español de [`0013-voice-presence-navigation.md`](0013-voice-presence-navigation.md). La versión en inglés es la fuente de verdad: ante cualquier diferencia, vale el original.

# ADR 0013: La presencia de voz pertenece a la navegación visible del servidor

- Estado: aceptada
- Fecha: 2026-10-03

## Contexto

La navegación del servidor debería mostrar quién está en cada canal de voz sin que quien mira
se una a la llamada ni use el micrófono. Communications publica reemplazos completos de
`voice_presence` en los que cada conexión tiene un `participant_id` temporal,
mientras que los nombres y avatares pertenecen a Users y se buscan por el
`user_id` estable. El límite de observación publicado acota cuántos canales de voz cubre una
observación, y la presencia tiene que limpiarse o refrescarse cuando cambian el login, el acceso, la navegación o
la conectividad. Los sockets existentes de chat, llamadas y no leídos tienen cada uno sus propios
ciclos de vida.

## Decisión

Web y Android comparten un único adaptador observador y un hook de estado. Cada navegación visible
de servidor es dueña de un socket `/ws` autenticado separado; nunca se une a la voz ni
usa APIs de micrófono/WebRTC. Se reutilizan el constructor de Gateway existente de cada plataforma
y el ciclo de vida de la sesión HTTP. La renovación del access token conserva la identidad de login;
cambiar esa identidad descarta la observación y sus solicitudes pendientes.

Se consumen los reemplazos completos de `voice_presence` de Communications. Se resuelven los resúmenes
de perfil de Users por `user_id` en lotes deduplicados de como máximo 50, conservando cada
`participant_id` como una conexión distinta. Los perfiles faltantes reciben una etiqueta neutral;
los fallos en la búsqueda de perfiles conservan participantes anónimos con un aviso de reintento separado.
Las renovaciones idénticas del roster no repiten las búsquedas HTTP. Los resúmenes viven solo en esta
observación; las cuentas nuevas del roster resuelven los IDs no verificados, y las identidades sin usar se quitan.
El reintento manual y la reconexión vuelven a leer los metadatos actuales. Web también refresca
los perfiles al recuperar el foco, al volver a entrar en un canal y al guardar el propio perfil mediante el handle de
observación solo de metadatos, conservando el socket existente. Ver el [contrato de frescura](../voice-presence.md#profile-summaries-and-web-freshness).

Se cancelan las lecturas de nombres al reemplazar o retirar el roster y se aíslan (fence) las finalizaciones tardías
por intento y por roster. Se limpia la presencia al desconectarse, al retirarse el acceso, en el logout, en la
navegación o al eliminarse el canal. Se reconecta con observaciones nuevas y un backoff acotado;
no hay polling ni cursor de replay. Android además suspende la observación
cuando la ruta pierde el foco y al pasar a segundo plano, y vuelve a observar al recuperar el foco en primer plano.

Los canales de voz se agrupan en páginas navegables de 50 para respetar el límite de observación
publicado. Los canales de texto siguen disponibles en todas las páginas. Un roster inicial vacío es
el estado conocido actualmente, no una prueba de que el descubrimiento distribuido global esté completo.

## Alternativa y consecuencias

Reutilizar el cliente de llamadas pediría un micrófono solo para mostrar la navegación.
Multiplexar todas las funcionalidades en un solo socket requeriría cambiar los ciclos de vida existentes del chat,
las llamadas y los no leídos. Un observador dedicado es más chico para este contrato,
al costo de otro socket mientras la navegación del servidor está visible.

Unir por nombre mezclaría etiquetas mutables y no únicas; unir por ID de participante
pediría perfiles para conexiones temporales. Los IDs de usuario estables resuelven
los nombres correctamente sin copiar la propiedad de los perfiles en la presencia.

Los contratos de protocolo de observador/medios de Communications, las dependencias, la configuración
y las migraciones no cambian.
Users agrega un `avatar` nullable a su búsqueda existente; los clientes que solo usan el nombre siguen siendo
compatibles y la presentación en Android no cambia.
Revertir el cliente quita estas listas; el chat y la voz existentes siguen siendo utilizables.
Las decisiones de permisos y de distribución del backend siguen estando en el
[ADR 0004 de Communications](../../../discordia-communications/docs/adr/0004-authorized-voice-observers-es.md)
y el [ADR 0009 de Users](../../../discordia-users/docs/adr/0009-authenticated-profile-name-lookup-es.md).
