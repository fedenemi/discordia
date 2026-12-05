# Retrospectiva final del proyecto

## Qué salió bien

**Límites claros entre servicios.** Consideramos que dividir el sistema en
cuatro servicios antes de escribir una línea de código fue la mejor decisión que tomamos.
Cada servicio es dueño de sus datos y sus reglas, así que todos teníamos un mapa del sistema
y podíamos trabajar en paralelo sin perdernos. Por ejemplo, Users es dueño de los bloqueos
entre usuarios y Communications le pregunta a Users antes de dejar pasar un mensaje
directo, así que hay una sola respuesta a quién bloqueó a quién
([ADR 0001](adr/0001-consolidate-service-boundaries.md),
[ADR 0014](adr/0014-synchronous-internal-calls.md)).

**Cada uno con su historia de punta a punta.** En el Checkpoint 1 nos dividimos entre
backend y frontend. Desde el Checkpoint 2, cada uno agarró historias completas y las armó
en todos los servicios y clientes que tocaban. Dejamos de tener que ponernos de acuerdo de
antemano en endpoints y eventos de WebSocket, y para el Checkpoint 3 solíamos terminar una
semana antes de la entrega.

**Linear, pull requests y trazabilidad.** Cada historia era una issue, muchas veces con una
sub-issue por repo, y cada pull request apuntaba a su issue. Las dependencias de Linear nos
mostraban qué iba primero. Las issues pasaban a In Review al mergearse en `dev` y a Done con
el release, así que cualquiera podía ver cómo venía cada cosa.

**Lo que nos guió el profe al principio.** Las primeras weeklies con el profe nos aclararon
qué pedía realmente la consigna y encaminaron decisiones desde temprano, de esas que si
salen mal recién te das cuenta mucho después.

**Lógica compartida, pantallas separadas.** Web y Android comparten sesiones, validaciones
y llamadas a la API en un mismo paquete, pero cada uno tiene su propia navegación, manejo
del teclado y demás detalles de la plataforma
([ADR 0002](adr/0002-separate-mobile-and-web-clients.md)).

**Tests de integración contra lo real.** Los tests unitarios ayudaban, pero los tests
contra bases de datos reales, RabbitMQ y servicios corriendo agarraban lo que los
unitarios no: pedidos simultáneos, migraciones y qué pasa cuando un servicio se reinicia.

**Documentación y reglas para los agentes, escritas antes del código.** Más sobre esto en
[uso de agentes de IA](#uso-de-agentes-de-ia).

## Qué salió mal

### Deploy y configuración de los entornos

- **Qué pasó.** El primer deploy necesitó arreglos en seis repos, tuvimos que pedir
  prórroga para el Checkpoint 1 y rompimos producción más de una vez porque alguien se
  olvidó de aplicar una variable de entorno o una migración nueva. Notifications se cayó
  justo antes de la presentación del Checkpoint 2 y lo levantamos cinco minutos antes de
  presentar.
- **Por qué.** Desarrollamos y probamos casi todo con Docker Compose en nuestras máquinas y
  pasamos a Render tarde. Al principio no teníamos una lista compartida de las variables y
  migraciones que necesitaba cada servicio, y algunos agregábamos variables sin avisar. El
  plan gratuito de Render tampoco ayuda: los servicios se duermen a los 15 minutos y tardan
  entre 20 segundos y tres minutos en despertar, no hay un paso previo al deploy para
  correr migraciones y las bases de datos están en otros proveedores.
- **Qué hicimos.** Empezamos a avisar las migraciones y las variables nuevas en nuestro
  servidor de Discord, que usábamos solo para avisos importantes, en vez de que se
  perdieran en el chat de todos los días. Los pasos de deploy, el orden de las migraciones y
  todas las variables ahora están escritos ([guía de deploy](deployment.md),
  [ADR 0011](adr/0011-cloud-deployment.md)), y Render deploya solo si pasa el CI. Los
  cold starts siguen; es lo que hay con el plan gratuito.

### Dividir el trabajo entre backend y frontend

- **Qué pasó.** En el Checkpoint 1 casi todo el frontend cayó en dos de nosotros. Tenían que
  esperar los endpoints y los eventos de WebSocket del backend para poder arrancar, y
  después correr para llegar a la entrega.
- **Qué hicimos.** Desde el Checkpoint 2 nos repartimos el trabajo por historia (ver
  [qué salió bien](#qué-salió-bien)).

### Dependencias entre personas y repositorios

- **Qué pasó.** Aun con las dependencias de Linear, muchas veces no había forma de ordenar
  las historias para que nadie quedara esperando a otro, y una historia que bloqueaba podía
  tardar días. Lo que tocaba varios repos era lo más difícil de integrar. Los mocks nos
  dejaban seguir avanzando, pero cambiarlos después por lo real era laburo extra.
- **En números.** 125 de nuestros 788 pull requests mergeados (16%) fueron branches
  `integrate/*` que solo existían para resolver conflictos con `dev`; 57 de ellos en el repo
  de los clientes.

### Pensar en componentes distribuidos

- **Qué pasó.** Un montón de funcionalidades solo andan si varios servicios se ponen de
  acuerdo. Reportar un mensaje, por ejemplo, necesita que Servers chequee los permisos de
  quien reporta y que Communications confirme que el mensaje de verdad está en ese canal.
  Mantener los permisos consistentes entre el backend y los dos clientes fue difícil: en un
  canal de voz, alguien sin permiso para hablar igual tiene que poder entrar a escuchar, y
  eso se tenía que cumplir en Servers, en la conexión en tiempo real y en Web y Android. La
  concurrencia y la sincronización fueron los problemas técnicos más difíciles con los que
  nos cruzamos.
- **Qué hicimos.** Dejamos escritas las reglas entre servicios como contratos y ADRs
  ([ADR 0013](adr/0013-cross-service-consistency.md),
  [ADR 0014](adr/0014-synchronous-internal-calls.md)) y las testeamos de punta a punta
  en Compose.

### La interfaz quedó para el final

- **Qué pasó.** Le pusimos casi toda la energía al backend y sus tests, y el frontend quedó
  en segundo plano. Pero la interfaz es lo primero que ven los usuarios, y quien nos
  evalúa, y cerca del final tuvimos que rediseñar toda la UI de los clientes.

### La demo de voz falló en la presentación final

- **Qué pasó.** En la presentación final, las llamadas de voz no anduvieron en el cliente
  Web en el entorno desplegado, aunque habían andado durante meses y seguían andando en
  local. En Android empezaron a andar en esa misma llamada.
- **Por qué.** No lo sabemos con certeza. Hay dos diferencias entre nuestro entorno local y
  el desplegado que podrían explicarlo. Los clientes desplegados no tenían relay TURN, solo
  un servidor STUN público, así que la conexión podía fallar en redes restringidas
  ([ADR 0001 de Communications](../../discordia-communications/docs/adr/0001-peer-to-peer-webrtc.md)).
  Y cada señal de voz, incluido cada candidato ICE, le pedía permiso a Servers; en el plan
  gratuito esas consultas podían tardar demasiado, y un chequeo fallido contaba como una
  revocación que sacaba a la gente de la llamada.
- **Qué hicimos.** El 2026-12-05 agregamos un relay TURN a los clientes Web y Android
  desplegados. También cambiamos Communications para que las señales reutilicen un permiso
  durante 30 segundos y para que una caída de Servers cuente como "no disponible" y no como
  una revocación, así que ya no saca ni silencia a nadie
  ([protocolo de voz](../../discordia-communications/docs/voice-protocol.md)).
- **Aprendizaje.** Ensayar la demo entera, con dos dispositivos, en el mismo entorno y la
  misma red desde donde vamos a presentar, con tiempo para arreglar lo que se rompa.

### CI no disponible al final del proyecto

- **Qué pasó.** Del 2026-11-20 al 2026-12-03, los jobs de GitHub Actions no arrancaban por
  un problema de facturación de la organización. Para los releases de esas semanas corrimos
  los comandos del CI en una laptop y deployamos a mano.
- **Problemas relacionados.** Nuestras branches `dev` no tienen chequeos obligatorios, así
  que un pull request se podía mergear antes de que terminara el CI, y tres veces un cambio
  llegó a `main` sin pasar por una branch `release/*`, por arreglos de último momento.

### Capacidad bajo carga

- **Qué pasó.** En la prueba de carga el sistema aguantó unos 10 mensajes por segundo.
  Empezó a pasarse de los límites de latencia a 20 por segundo y perdió el 42% de los
  mensajes a 30.
- **Por qué.** Cada mensaje dispara unos tres chequeos de permisos sin cache hacia Servers,
  que corre en un solo proceso. Lo medimos en una laptop, no en producción
  ([informe de pruebas de carga](load-testing.md)).

## Lecciones aprendidas

1. **Deployar un flujo completo desde el primer checkpoint.** Teníamos que usar desde
   temprano el cliente Web desplegado y una APK en un celular de verdad. Los problemas que
   solo aparecen cuando todo corre junto, en la plataforma real, habrían aparecido semanas
   antes.
2. **La configuración también es código.** Cada variable o migración nueva se avisa y se
   documenta en el mismo cambio que la necesita.
3. **Repartir por historia, no por capa.** Con agentes de código cualquiera de nosotros
   puede laburar en todo el stack; dividirnos por especialidad solo hizo que unos esperaran
   y después corrieran.
4. **La interfaz es parte del producto.** A nadie le importa lo seguros y testeados que
   estén tus servicios si no tiene ganas de usar la app.
5. **Ensayar la demo donde la vas a dar.** Si solo anda en tu máquina, todavía no anda.
6. **Tests en verde no quiere decir integrado, deployado ni bien diseñado.** El código
   generado y los tests que pasan igual necesitan que alguien los revise, los pruebe de
   punta a punta y los deploye.
7. **La predisposición le gana al proceso.** Si no estamos todos comprometidos, no hay
   organización que alcance para sacar un proyecto adelante con obstáculos.

## Uso de agentes de IA

Los agentes de código, Claude y Codex, fueron parte de nuestro laburo de todos los días.
Con lo grande que era el proyecto y el poco tiempo que teníamos, sinceramente creemos que
sin ellos no lo habríamos podido construir, ni aprender todas las tecnologías que usamos.

Antes de escribir código, escribimos documentación y reglas para los agentes: qué hace cada
módulo, qué servicios externos necesita, qué cobertura de tests esperamos y que cada
decisión lleva su ADR ([workflow de agentes](agent-workflow.md),
[estándares de ingeniería](engineering-standards.md)). No todos estábamos acostumbrados a
trabajar con agentes, así que tener esa base en común hizo la diferencia.

Lo que ayudó:

- Velocidad: armar funcionalidades, escribir tests, preparar pull requests y seguir un flujo
  entre varios repos.
- Aprender: los agentes nos explicaban código que no conocíamos, lo que ayudó a que cada uno
  se adueñara de verdad de su parte, y nos dejaba más tiempo para las decisiones que
  importan, como los trade-offs y la arquitectura.
- Saber lo que no sabíamos: configuraciones de containers complicadas, patrones
  distribuidos, casos borde y buenas prácticas.

Lo que no:

- Ir rápido a veces significó dedicarle menos tiempo a entender lo que se construía, a
  cuestionar decisiones de diseño o a mantener las piezas consistentes entre sí.
- Las propuestas, el código y la documentación muchas veces salían más largos de lo
  necesario y había que recortarlos.
- Los agentes andaban mejor con tareas chicas y criterios de aceptación claros, y con
  alguno de nosotros revisando antes de cerrar la tarea.

No todos coincidimos con las herramientas: a algunos Claude nos dio mejor velocidad, código
y resultados visuales, y otros usamos más que nada Codex.

## Qué haríamos distinto

- Deployar y probar un flujo completo en la plataforma real desde el primer checkpoint (ver
  [lecciones aprendidas](#lecciones-aprendidas)).
- Repartir el trabajo por historia desde el primer día.
- Darle a la interfaz el mismo cariño que al backend desde el principio.
- Ponernos de acuerdo en un solo lugar y una sola forma de manejar las variables de entorno
  y las migraciones antes del primer deploy.
- Repensar el hosting. Algunos dejaríamos Render: el plan gratuito nos dio caídas
  seguidas, cold starts y una curva de aprendizaje empinada. Heroku apareció como
  alternativa.
- Algunos miraríamos un lenguaje pensado para la concurrencia, como Go o Rust, si la
  plataforma alguna vez tuviera que bancarse escala de verdad. Por qué elegimos lo que
  elegimos está en el [ADR 0016](adr/0016-backend-languages-and-frameworks.md).
