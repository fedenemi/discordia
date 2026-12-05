> Traducción al español de [`0030-session-expiry-during-use.md`](0030-session-expiry-during-use.md). La versión en inglés es la fuente de verdad: ante cualquier diferencia, vale el original.

# Vencimiento de la sesión durante el uso

Estado: aceptada

## Contexto

Una sesión vencida o revocada solo la detectaba la renovación programada, hasta catorce
minutos después. Hasta entonces, cada llamada de una funcionalidad fallaba con su propio
error en línea, el usuario se quedaba en un espacio de trabajo que ya no funcionaba, y la
pantalla de inicio de sesión que finalmente aparecía no daba ningún motivo y olvidaba
dónde estaba el usuario.

## Decisión

- Ambos clientes inyectan un único `fetch` de Shared (`createSessionFetch`) en cada
  adaptador que hace llamadas HTTP. Solo cuenta el `401 invalid_session` del Gateway; los
  otros `401` de Users (contraseña actual incorrecta, código de segundo factor
  incorrecto) llegan a su formulario.
- Ese `fetch` renueva a través del `refreshNow()` single-flight existente, de modo que
  las solicitudes que fallan juntas gastan un único refresh token de un solo uso, y
  luego repite la solicitud una vez con el token nuevo. El Gateway rechazó la primera
  antes de que la viera ningún servicio, así que repetir una escritura no puede
  aplicarla dos veces.
- Una credencial rechazada termina el login como _vencido_: la pantalla de inicio de
  sesión muestra "Tu sesión expiró. Volvé a iniciar sesión para continuar." y, después
  de iniciar sesión, el mismo usuario vuelve al canal de texto que tenía abierto, con su
  borrador sin enviar.
- El lugar recordado vive en la memoria del módulo de Shared, ligado al id del usuario.
  Ambos clientes llegan al inicio de sesión cambiando de pantalla dentro de la misma
  página o proceso, así que la memoria sobrevive al momento que importa, y no queda
  ningún borrador ni lugar de lectura en un dispositivo compartido después de cerrar
  sesión. Otra cuenta lo descarta sin verlo; el logout explícito lo limpia y no muestra
  ningún aviso.
- Los WebSockets solo se verifican en su handshake, donde un navegador no puede leer el
  estado. Cuando se cae el socket de sesión, el estado de la plataforma se lee una vez a
  través del mismo `fetch`, lo que distingue una sesión revocada de un corte de red sin
  gastar un refresh token en cada desconexión.

## Alternativas descartadas

_Agregado el 2026-12-04 (WP-46) para completar este registro; la decisión anterior no
cambia._ Las opciones **registradas** son las que este registro ya rechaza. Las opciones
**comparables** quedan descartadas por restricciones enunciadas en este registro; no
registra que se hayan evaluado cuando se tomó la decisión.

- **Registrada — parchear el `fetch` global.** También envolvería el login y la
  renovación, y oculta la dependencia; en su lugar, el `fetch` de Shared se inyecta en
  cada adaptador.
- **Registrada — manejar el `401` en cada adaptador.** Copiaría una única regla en unos
  treinta lugares.
- **Registrada — persistir el lugar recordado en el almacenamiento del navegador o en
  SecureStore.** Necesitaría su propio vencimiento y limpieza, y dejaría texto de
  mensajes en el dispositivo después de cerrar sesión.
- **Comparable — esperar a que la renovación programada detecte el vencimiento.** Ese
  era el comportamiento anterior: hasta catorce minutos de llamadas de funcionalidades
  fallando, y después una pantalla de inicio de sesión sin motivo y sin lugar recordado.
- **Comparable — tratar cada `401` como una sesión vencida.** Users también responde con
  `401` a una contraseña actual o un código de segundo factor incorrectos, y esos deben
  llegar a su formulario.
- **Comparable — renovar en cada desconexión del socket.** Gastaría un refresh token de
  un solo uso en cada corte de red; una lectura del estado de la plataforma a través del
  mismo `fetch` distingue una sesión revocada de un corte de red.

## Consecuencias

Recargar la página o reiniciar la app en la pantalla de inicio de sesión olvida el
lugar; lo mismo ocurre al iniciar la app con un login guardado que se rechaza, ya que no
había nada abierto. Los mensajes directos, Inicio y los canales de voz no se restauran:
reabrir un canal de voz en Android se uniría a él sin que se lo pidan. Las menciones en
un borrador restaurado vuelven como texto plano. Una renovación que no puede llegar al
servidor conserva la sesión y devuelve el `401` original a la funcionalidad, como antes.

Alternativas rechazadas: parchear el `fetch` global (también envuelve el login y la
renovación, y oculta la dependencia); manejar el `401` en cada adaptador (treinta copias
de una única regla); y persistir el lugar en el almacenamiento del navegador o en
SecureStore (necesita su propio vencimiento y limpieza, y deja texto de mensajes en el
dispositivo después de cerrar sesión).
