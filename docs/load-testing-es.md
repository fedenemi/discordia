> Traducción al español de [`load-testing.md`](load-testing.md). La versión en inglés es la fuente de verdad: ante cualquier diferencia, vale el original.

# Tests de carga y estrés

`scripts/run-load-test.sh` ejecuta el escenario de k6 de `tests/load/chat-load.js`
contra un proyecto de Compose descartable construido a partir de `compose.test.yaml`: Kong,
Users, Servers, Notifications, dos procesos de Communications y sus almacenes
de datos. k6 llega al sistema solo a través de Gateway.

Cada cifra de abajo se midió el 2026-12-04 en **una única laptop de desarrollo con
todos los servicios, todas las bases de datos, RabbitMQ y el generador de carga compartiendo el mismo
motor de Docker**. Las cifras comparan ejecuciones en esa máquina y muestran dónde se satura
primero este stack. No son cifras de capacidad de producción: el sistema
deployado tiene otro hardware, otras distancias de red y almacenes de datos gestionados, y
no se probó.

## Ejecución

Requisitos: Docker Compose, `bash`, `jq`, `python3`, y los repositorios de Users, Servers,
Communications, Notifications y Gateway clonados junto a este
(los contextos de build de Compose son `../discordia-*`).

```bash
# Smoke: 4 pairs, one 20-second stage.
bash scripts/run-load-test.sh .env.test.example compose.test.yaml /tmp/discordia-load/smoke

# Load profile.
LOAD_PAIRS=20 LOAD_STAGES=30:0.5:10,120:0.5:10 \
  bash scripts/run-load-test.sh .env.test.example compose.test.yaml /tmp/discordia-load/load

# Stress profile, full ramp.
LOAD_PAIRS=20 LOAD_STAGES=30:0.5:10,45:1:20,45:1.5:30,45:2:40,45:3:50,45:4:60 \
  bash scripts/run-load-test.sh .env.test.example compose.test.yaml /tmp/discordia-load/stress

# Stress profile that stops at the first stage that breaks a limit.
LOAD_ABORT_ON_FAIL=1 LOAD_PAIRS=20 LOAD_STAGES=30:0.5:10,45:1:20,45:1.5:30,45:2:40,45:3:50,45:4:60 \
  bash scripts/run-load-test.sh .env.test.example compose.test.yaml /tmp/discordia-load/stress-abort
```

El runner crea su propio proyecto de Compose (`discordia-load-<pid>`), claves de firma
temporales y un archivo de clave de MongoDB, y al salir elimina el proyecto, sus volúmenes y los
archivos temporales, también después de una falla. No publica ningún puerto fijo del host
(cada variable de puerto del host de `compose.test.yaml` se define en `0`), así que puede ejecutarse
junto a otros proyectos de Compose, y nunca apunta a otro proyecto.

Código de salida: `0` cuando se cumplió cada umbral, `99` cuando k6 reporta un umbral
superado, otro código distinto de cero cuando falló el stack, la ejecución o el
chequeo entre instancias. Entonces el directorio de resultados contiene:

| Archivo | Contenido |
| --- | --- |
| `summary.json` | `--summary-export` de k6: cada métrica, por etapa, con los resultados de los umbrales |
| `k6-output.txt` | Salida de consola de k6, incluido el texto de los frames de error |
| `run-info.json` | Hora de inicio, modelo de CPU, CPUs y memoria de Docker, IDs de imagen, revisiones de las fuentes, configuración `LOAD_*` |
| `topology.json` | Pares cuyos dos sockets están en procesos de Communications distintos, y pares que no |
| `container-stats.jsonl`, `container-stats-summary.json` | Muestras de `docker stats` y su promedio y máximo por contenedor |
| `service-logs.txt` | Logs de Compose de todo el proyecto; las cuentas que aparecen son sintéticas |

### Configuración

| Variable | Valor por defecto | Significado |
| --- | --- | --- |
| `LOAD_PAIRS` | `4` | Usuarios virtuales de chat. Cada uno son dos cuentas en su propio servidor |
| `LOAD_STAGES` | `20:1:2` | Lista separada por comas de `segundos:mensajes por segundo por par:usuarios virtuales de login` |
| `LOAD_ABORT_ON_FAIL` | sin definir | `1` detiene la ejecución en el primer límite de latencia, error o pérdida superado después de la primera etapa |
| `LOAD_HISTORY_INTERVAL_SECONDS` | `2` | Pausa entre lecturas de historial de un par |
| `LOAD_LOGIN_INTERVAL_SECONDS` | `10` | Pausa entre logins de un usuario virtual de login |
| `LOAD_DELIVERY_TIMEOUT_MS` | `5000` | Un mensaje que no se recibe dentro de este tiempo cuenta como perdido |
| `LOAD_LOGIN_P95_MS` | `1500` | Límite para el p95 de login |
| `LOAD_HISTORY_P95_MS`, `LOAD_ACK_P95_MS`, `LOAD_DELIVERY_P95_MS` | `500` | Límites para el p95 del historial, de la confirmación del envío y de la entrega entre instancias |
| `LOAD_ERROR_RATE` | `0.01` | Límite para las solicitudes HTTP fallidas por endpoint y para los mensajes perdidos |
| `LOAD_SOURCE_IPS` | `250` | Direcciones de origen preparadas para los usuarios virtuales |
| `LOAD_PREP_STAGGER_MS`, `LOAD_PREP_MARGIN_SECONDS`, `LOAD_CONNECT_SLOT_MS` | `250`, `15`, `500` | Ritmo de la fase de preparación |
| `LOAD_STATS_INTERVAL_SECONDS` | `5` | Pausa entre muestras de `docker stats` |
| `LOAD_K6_IMAGE` | `grafana/k6:2.4.0` | Imagen del generador de carga |
| `LOAD_SERVERS_DATABASE_POOL_SIZE`, `LOAD_SERVERS_DATABASE_MAX_OVERFLOW` | `5`, `5` | Pool de conexiones de Servers solo en el proyecto de carga (los valores por defecto propios de Servers) |
| `LOAD_ACCOUNT_PASSWORD` | incorporada | Contraseña de las cuentas sintéticas |

Los límites son los objetivos de trabajo de este escenario. El proyecto todavía no tiene objetivos
de latencia acordados; cuando los tenga, definilos mediante estas variables.

## Escenario

Una ejecución de k6 contiene tres escenarios.

- **chat** — cada usuario virtual es un par de cuentas. Registra ambas, crea
  un servidor, invita y hace ingresar a la segunda cuenta, y abre un WebSocket por
  cuenta, todo a través de la API pública. Durante las etapas, la primera cuenta envía
  frames `send_message` al ritmo de la etapa, la segunda los recibe, y el par
  lee `GET /api/v1/messages/channels/{channel_id}?limit=50` cada
  `LOAD_HISTORY_INTERVAL_SECONDS`.
- **login** — usuarios virtuales que repiten `POST /api/v1/users/sessions` con una
  contraseña cada `LOAD_LOGIN_INTERVAL_SECONDS`.
- **edge_limit** — después de las etapas, un usuario virtual envía 21 logins seguidos
  para registrar el límite de login de Gateway.

Se mide: solicitudes y fallas por endpoint y etapa, p50/p95/p99 por
endpoint, el tiempo desde `send_message` hasta `message_ack`
(`ws_send_ack_duration`), el tiempo desde `send_message` hasta `message_created` en el
socket del receptor (`ws_delivery_cross_instance_duration`) y en el propio
socket del emisor (`ws_delivery_same_instance_duration`), los mensajes perdidos, los frames de error
y los cierres inesperados de sockets. Los relojes del emisor y del receptor son el mismo proceso
de k6.

La primera etapa es de calentamiento: se mide y se evalúa, pero con
`LOAD_ABORT_ON_FAIL=1` nunca detiene la ejecución.

### Los rate limits se mantienen, no se esquivan

Gateway limita las solicitudes por dirección de cliente: 10 logins por minuto, 10
registros por minuto y 120 solicitudes por minuto para cada servicio
(`discordia-gateway/config/kong.yaml`). El proyecto de carga usa ese archivo
sin cambios. Un generador de carga detrás de una sola dirección sería limitado como un único
cliente, así que el runner agrega una dirección por usuario virtual al contenedor de k6
(tomada del extremo superior de la subred del proyecto; esto necesita `NET_ADMIN` solo en ese
contenedor) y k6 vincula cada usuario virtual a la suya (`--local-ips`).

Por lo tanto, cada cliente simulado se mantiene bajo los límites como uno real: un usuario virtual
de login inicia sesión 6 veces por minuto, un par lee el historial 30 veces por
minuto. Cualquier `429` en estas solicitudes con ritmo controlado se cuenta en
`rate_limited_responses`, y una sola de esas respuestas hace fallar la ejecución. En todas las ejecuciones de abajo
ese conteo fue 0.

El límite en sí lo mide `edge_limit`. En la ejecución de carga: 21 logins seguidos
desde una dirección, 10 aceptados, 11 respondidos con `429`, header `RateLimit-Limit`
`10`. Con `LOAD_ABORT_ON_FAIL=1` una ejecución abortada nunca llega a esta
prueba, así que sus dos umbrales se reportan como superados.

### Emisor y receptor en instancias distintas

Kong balancea los handshakes de `/ws` en round robin entre `communications` y
`communications-replica` y ejecuta un worker en el stack de test. Cada par abre
sus dos sockets uno detrás del otro en una franja de tiempo propia, antes de que cualquier otro
tráfico llegue a ese upstream. Luego el runner comprueba la ubicación en lugar de
suponerla: cada proceso de Communications vincula una cola por canal suscrito
en el exchange de tiempo real de RabbitMQ, así que un canal con dos sockets suscritos tiene
dos bindings solo cuando los sockets están en procesos distintos. La ejecución falla
salvo que cada par tenga dos. En todas las ejecuciones de abajo, `topology.json` reportó todos los pares
como entre instancias y ninguno como en la misma instancia.

## Entorno de las ejecuciones registradas

| Elemento | Valor |
| --- | --- |
| CPU | Intel Core i9-14900HX, 32 CPUs lógicas visibles para Docker |
| Docker | Docker Desktop, engine 29.9.3, 16,610,701,312 bytes de memoria |
| Generador de carga | `grafana/k6:2.4.0`, imagen `sha256:d41bb79cd8de` |
| discordia-users | `87524b24fd99b2e947e6990f851e04a74a59cba9` |
| discordia-servers | `ffe59fcaf11c70b5e3f9ce3aa1a6d4ab8e267d89` |
| discordia-communications | `2be0d22e182315d4b489c73af5813ec05318e59e` |
| discordia-notifications | `cd012c34ac6ab17d43535a5fb0cc42c4c7130bf3` |
| discordia-gateway | `3a79764c64c443cdef70672efa237c76eddcfbc7` |
| discordia-infra | `97d51452c567e8dfe72282dd9400a382b2ea3333` más este cambio |

El runner construyó las imágenes de los servicios a partir de esas revisiones al inicio de
cada ejecución. Cada servicio corrió como un proceso; Communications corrió como dos.

## Resultados

Los tiempos están en milisegundos, expresados como p50 / p95 / p99. "Perdidos" es la proporción de mensajes
enviados que la otra cuenta no recibió dentro de 5 segundos.

### Perfil de carga

Comando: el perfil de carga de arriba. Inició el 2026-12-04T17:04:38Z. 20 pares (40
cuentas, 40 sockets), 10 usuarios virtuales de login, 20 de 20 pares entre instancias.
**Salida 0: se cumplió cada umbral.**

| Etapa | Mensajes enviados / entregados | Perdidos | Envío a ack | Entrega entre instancias | Lecturas de historial | Historial | Logins | Login |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 1, calentamiento, 30 s | 308 / 308 | 0% | 44 / 206 / 259 | 69 / 236 / 301 | 303, 0 fallidas | 28 / 56 / 147 | 33, 0 fallidos | 70 / 93 / 97 |
| 2, 120 s | 1,191 / 1,190 | 0.08% | 49 / 184 / 357 | 75 / 217 / 384 | 1,197, 0 fallidas | 33 / 70 / 144 | 122, 0 fallidos | 79 / 107 / 118 |

La etapa 2 equivale a 9.9 mensajes, 10.0 lecturas de historial y 1.0 logins por segundo. En
toda la ejecución: entrega en la misma instancia 74 / 228 / 332, handshake de WebSocket hasta
`connected` 8.5 / 35 / 44, registro (51 solicitudes) 745 / 3,569 / 4,006, ninguna
respuesta limitada por rate limit, ningún cierre inesperado. El único mensaje perdido fue rechazado
con un frame de error (cuello de botella 3).

| Contenedor | CPU promedio | CPU máxima | Memoria máxima |
| --- | --- | --- | --- |
| servers | 42% | 110% | 104 MiB |
| communications-replica | 37% | 62% | 90 MiB |
| communications-db-test | 34% | 92% | 502 MiB |
| users | 28% | 79% | 146 MiB |
| communications | 25% | 46% | 89 MiB |

100% equivale a una CPU. Las muestras cubren toda la ejecución, incluida la preparación.

### Perfil de estrés

Comando: el perfil de estrés con rampa completa de arriba. Inició el 2026-12-04T16:58:28Z. 20
pares, 20 de 20 entre instancias, seis etapas que aumentan la tasa de mensajes por par
y los usuarios virtuales de login; el historial se mantiene en una lectura por par cada 2 segundos.
**Salida 99.**

| Etapa | Msg/s objetivo | Enviados / entregados | Perdidos | Envío a ack | Entrega entre instancias | Historial | Logins | Login |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 1, calentamiento | 10 | 306 / 306 | 0% | 47 / 230 / 388 | 71 / 300 / 446 | 27 / 57 / 108 | 32 | 66 / 98 / 107 |
| 2 | 20 | 888 / 885 | 0.3% | 147 / **529** / 734 | 206 / **659** / 845 | 63 / 265 / 374 | 97 | 81 / 130 / 154 |
| 3 | 30 | 1,344 / 778 | **42.1%** | 2,189 / 5,229 / 5,651 | 2,344 / 5,146 / 5,665 | 316 / **814** / 1,197 | 139 | 76 / 103 / 110 |
| 4 | 40 | 1,796 / 6 | 99.7% | 4,839 / 5,602 / 5,728 | 5,095 / 5,347 / 5,410 | 341 / 791 / 1,041 | 185 | 77 / 118 / 194 |
| 5 | 60 | 1,885 / 0 | 100% | ninguno dentro de 5 s | ninguno dentro de 5 s | 250 / 658 / 911 | 231 | 84 / 118 / 175 |
| 6 | 80 | 578 / 184 | 68.2% | 43 / 4,799 / 5,475 | 68 / 4,828 / 5,506 | 77 / 273 / 304 | 269 | 78 / 118 / 164 |

**Primer umbral en romperse: el p95 de envío a ack y el p95 de entrega entre instancias en la
etapa 2, a 20 mensajes por segundo.** La pérdida y la latencia del historial se rompen una etapa
después. Ninguna lectura de historial ni ningún login fallaron en ninguna etapa, y la latencia de login nunca
se acercó a su límite con hasta 6 logins por segundo. A partir de la etapa 5 se envían menos
mensajes que el objetivo porque se habían cerrado sockets: k6 contó 18
cierres inesperados y Kong registró 15 reinicios de conexión con el upstream en `/ws`. 57
envíos fueron rechazados con un frame de error (cuello de botella 3).

El mismo perfil se ejecutó tres veces más:

| Ejecución | Ack p95 etapa 2 | Entrega p95 etapa 2 | Perdidos etapa 2 | Perdidos etapa 3 | Frames de error |
| --- | --- | --- | --- | --- | --- |
| Rampa completa, 16:43:16Z | 742 | 921 | 2.3% | 74.1% | 85 |
| Rampa completa, 16:58:28Z (tabla de arriba) | 529 | 659 | 0.3% | 42.1% | 57 |
| Rampa completa, pool de Servers 20 + 20, 16:52:06Z | 287 | 339 | 0.2% | 42.6% | 22 |
| `LOAD_ABORT_ON_FAIL=1`, 16:49:58Z | se detuvo en la etapa 2 | | | | 0 |

La ejecución que abortó se detuvo en los primeros segundos de la etapa 2 por los mismos dos
umbrales (ack p95 619, entrega p95 714 sobre los 27 mensajes enviados hasta ese momento), así que
sus cifras se basan en pocas muestras; las rampas completas son la referencia.

| Contenedor (ejecución 16:58:28Z) | CPU promedio | CPU máxima | Memoria máxima |
| --- | --- | --- | --- |
| users | 93% | 277% | 159 MiB |
| servers | 83% | 138% | 139 MiB |
| communications-replica | 51% | 101% | 91 MiB |
| communications-db-test | 50% | 107% | 579 MiB |
| communications | 24% | 52% | 91 MiB |

## Cuellos de botella

1. **Servers responde a cada mensaje y a cada lectura de historial, en un solo proceso.**
   El log de accesos de Servers de la ejecución de carga contiene 6,035
   `POST /internal/v1/channel-access-decisions` y 1,499
   `GET /internal/v1/servers/{id}/forbidden-words` para 1,499 mensajes, 1,500
   lecturas de historial y 40 suscripciones: alrededor de tres decisiones de acceso y una
   lectura de palabras prohibidas por mensaje, una decisión por lectura de historial, ninguna
   de ellas en cache en Communications. En la ejecución de estrés, Servers atendió alrededor de 50 de
   estas llamadas por segundo en la etapa 1 y alrededor de 90 en la etapa 2, y luego se mantuvo
   entre 103 y 113 por segundo durante las etapas 3 a 5, aunque la tasa de mensajes
   ofrecida siguió subiendo. Su CPU superó el 100% durante la etapa 2 y luego se mantuvo
   entre 92% y 138% (un proceso de Uvicorn). Los mensajes se encolan detrás: las confirmaciones tardan
   segundos y después superan la ventana de entrega de 5 segundos. Esto es lo que se rompe
   primero.
2. **Pasado ese punto, la falla se extiende a las lecturas.** En una ejecución exploratoria
   con más concurrencia (50 pares, 1 mensaje por segundo por par, historial cada
   segundo, 25 usuarios de login; 2026-12-04T16:14:09Z, hecha con una revisión anterior
   de este escenario) Servers registró 1,123 errores causados por
   `QueuePool limit of size 5 overflow 5 reached, connection timed out, timeout 5.00`,
   Communications registró 1,844 `Failed to query Servers channel access:
   ReadTimeout`, y exactamente 1,844 de 2,808 lecturas de historial devolvieron `403`:
   Communications trata una pregunta de acceso sin respuesta como un rechazo. 17 de
   2,816 mensajes se entregaron dentro de 5 segundos. Con 20 pares el pool
   nunca se agotó (0 errores de ese tipo en todas las ejecuciones de arriba).
3. **Envíos rechazados bajo concurrencia.** Communications respondió algunos envíos
   con el frame de error `validation_error (Failed to allocate sequence for
   channel … after 5 attempts)`: 1 de 1,499 envíos en la ejecución de carga, 57 y 85 en
   las rampas completas de estrés. La transacción de ese envío no se confirmó. La transacción de envío
   (`discordia-communications/app/modules/messages/repository.py`) reintenta cinco
   veces; en la misma transacción, `metrics.py` incrementa un documento diario
   compartido por toda la plataforma y uno por servidor. Acá cada par escribe en su
   propio canal, así que ese documento compartido es el punto probable de contención; las
   ejecuciones no lo aislaron.
4. **Arranque en frío.** Las primeras solicitudes después del arranque son lentas: el p95 de registro
   fue de 3.0 a 3.6 segundos en las ejecuciones de arriba, y el primer mensaje de cada canal es
   más lento que los siguientes. Una ejecución hecha con 40 pares a 0.1 mensajes por segundo
   por par (16:40:17Z) tuvo un ack p95 de calentamiento de 1,525 ms sobre 135 mensajes y
   477 ms en la etapa siguiente. La etapa de calentamiento existe por este motivo.
5. **El login no fue un límite en el rango probado.** La verificación de contraseñas es la
   causa de los picos de CPU de Users (hasta 277% en la ejecución de estrés), pero el p95 de login
   se mantuvo por debajo de 200 ms con 0 fallas con hasta 6 logins por segundo.

Cómo leer las cifras de los contenedores: `rabbitmq-test` muestra picos de CPU de entre 830% y
1,440% en las ejecuciones de arriba, con cualquier tasa de mensajes. Su healthcheck de Compose inicia
`rabbitmq-diagnostics` cada 2 segundos, y el runner consulta `rabbitmqctl`
hasta que todos los pares están suscritos, antes de las etapas medidas. Atribuimos los
picos a que esas herramientas inician un runtime de Erlang en una máquina de 32 CPUs, más
que a la carga del broker; aun así consumen CPU que los servicios podrían usar.

## Acciones

Tomadas en este cambio:

- El escenario, el runner y este registro: el proyecto no tenía tests de carga ni de
  estrés.
- El perfil de carga se dimensionó a partir de las mediciones. Un primer intento con 50
  pares colapsó (cuello de botella 2); 20 pares a 10 mensajes por segundo es el
  nivel que el stack sostiene cumpliendo cada umbral, así que es la línea de base con la que
  comparar las ejecuciones posteriores.
- El pool de conexiones de Servers se hizo ajustable para las ejecuciones de carga y se midió
  con 20 + 20 en lugar de 5 + 5. En esa única ejecución la etapa 2 se mantuvo dentro de sus límites y
  Servers atendió alrededor de 100 a 120 llamadas por segundo, pero la etapa 3 colapsó
  de la misma manera (42.6% perdidos). Las dos ejecuciones con los valores por defecto difieren entre sí por un
  margen similar, así que una ejecución no establece la mejora, y el valor por defecto
  quedó sin cambios.
- No se cambió código de ningún servicio, configuración de Gateway ni configuración de deploy.

Seguimientos recomendados, cada uno en su repositorio dueño:

- Communications y Servers: reducir las llamadas a Servers en el camino de los mensajes, por
  ejemplo una decisión combinada por mensaje o un cache de corta duración de las decisiones de
  acceso y de las palabras prohibidas, sopesado contra la rapidez con la que debe tener efecto
  una membresía revocada.
- Servers: ejecutar más de un proceso worker o instancia, y luego repetir el perfil de
  estrés para encontrar el siguiente límite.
- Communications: sacar los contadores diarios de la transacción de envío, o
  hacer que una asignación fallida sea reintentable para el cliente en lugar de un
  `validation_error`.
- Communications: decidir si un Servers inalcanzable debe manifestarse como `403`
  en las lecturas de historial o como un `503` reintentable.
- Infra: alargar los intervalos de healthcheck de 2 segundos en `compose.test.yaml` para
  las ejecuciones de carga, y repetir varias veces cada una las ejecuciones con el pool por defecto y con 20 + 20
  antes de cambiar el pool de Servers en cualquier lugar.
- Repetir los perfiles contra un entorno dimensionado como producción antes de
  citar cualquier cifra de capacidad.

## Por qué esto se ejecuta bajo demanda y no en CI

- Sus límites son latencias. CI corre en runners compartidos `ubuntu-22.04` de GitHub
  cuya CPU no es fija ni comparable con la máquina de arriba, así que el mismo
  commit pasaría o fallaría según el runner. En esta laptop, dos ejecuciones de estrés idénticas
  ya difieren en un 40% en el p95 de la etapa 2.
- Una ejecución construye la imagen de cada servicio y luego carga el stack durante unos 3.5 a 5
  minutos por perfil, dentro de jobs de workflow limitados a 25 y 30
  minutos.
- Un resultado solo tiene sentido junto a la máquina y las revisiones de las que proviene,
  que es lo que registra este documento. Ejecutá el perfil de carga antes y después de un
  cambio que toque el camino de los mensajes, los límites de Gateway o las rutas internas de Servers,
  en la misma máquina, y actualizá las tablas cuando cambien los números.

## Límites de este test

- Una sola máquina, todos los servicios en el mismo lugar, incluido el generador de carga.
- Los access tokens duran 900 segundos y las cuentas de chat no renuevan los suyos, así que
  el script rechaza listas de etapas de más de unos 13 minutos.
- Cada par tiene su propio servidor y canal. No se ejercitan canales grandes con muchos
  suscriptores, mensajes directos, adjuntos, llamadas ni notificaciones push.
- Pérdida significa "no entregado dentro de 5 segundos"; bajo sobrecarga, la mayoría de esos
  mensajes llegaron tarde o seguían encolados cuando se cerró su socket, y la ejecución no
  verifica después cuáles de ellos se guardaron.
