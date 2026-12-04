> Traducción al español de [`architecture.md`](architecture.md). La versión en inglés es la fuente de verdad: ante cualquier diferencia, vale el original.

# Arquitectura de Web

El cliente Web es una single-page app de React 19 + Vite. Se reconstruyó desde cero
en DIS-395; no queda nada de la UI anterior. Las reglas de negocio, la validación, el
estado de los formularios, el estado de la sesión y cada adaptador del Gateway viven
en `packages/shared` (`@discordia/shared`). Esta app es owner solo de la
presentación, la integración con el navegador y la conexión entre ambas.

## Estructura de carpetas

```text
apps/web/src/
  main.tsx        entry: applies the theme, reads link fragments, mounts <App>
  app/            root gate, signed-in provider tree, workspace frame, dev preview
  platform/       browser-only adapters: session wiring, services, WebRTC, Google proof
  design/         token binding, primitives, overlays, icons, motion presets
  shell/          the four-column frame and its panes (rail, channel list, dock)
  features/
    auth/         sign-in, registration, recovery, reset, Google link step
    status/       platform-status banner
    servers/      per-server workspace, menus, dialogs, quick switcher
    messages/     channel conversation, composer, message parts, search panel
    social/       direct messages, profile card, account settings, notification centre
    voice/        voice room panel, dock strip, private-call layer
    admin/        server settings frame and its sections, channel permissions
  test/           Vitest setup and the gesture helper
```

Reglas que mantienen esta forma:

- `platform/` es el único lugar que lee `import.meta.env`, crea adaptadores del
  Gateway o toca WebRTC, `navigator.mediaDevices` y el script de Google.
- `design/` y `shell/` no saben nada de las funcionalidades. `shell/` es owner solo de
  la geometría; el contenido de cada panel se pasa como prop.
- Una funcionalidad puede importar `design/`, `shell/`, los tipos de `platform/` y
  `@discordia/shared`. La navegación entre funcionalidades pasa por
  `features/social/people.tsx` (`usePeople()`), no por imports directos del owner de
  otra funcionalidad.

## Control raíz

`app/App.tsx` alterna entre tres pantallas según el store compartido de la sesión:

1. `Splash` mientras se ejecuta `useSessionRestoration` (se omite cuando la página se
   abrió desde un link de recuperación de contraseña).
2. `AuthScreen` cuando no hay sesión.
3. `SignedIn` + `Workspace` cuando hay una.

Como la alternancia lee el store compartido, un login, un logout o un refresh
rechazado en cualquier funcionalidad cambia la pantalla sin una llamada explícita de
navegación. `MotionConfig reducedMotion="user"` envuelve todo.

`main.tsx` lee dos fragmentos de la URL antes de renderizar y los borra con
`history.replaceState`, para que el secreto nunca quede en la barra de direcciones ni
en el historial: la prueba de recuperación (`#reset_id=…&token=…`) y un token de
invitación (`#token=…`). Ver `platform/recoveryLink.ts`.

## Árbol de providers con sesión iniciada

`app/SignedIn.tsx` monta todo lo que vive durante un login, en orden de dependencia:

```text
ServicesContext                     backend services (real or in-memory)
└ ActionToastProvider               toasts, used by everything below
  └ ServerMetadataSessionProvider   live server name/icon/banner
    └ NotificationSessionProvider   unread snapshots and the live feed
      ├ NotificationLifecycle       page visibility/focus → suspend/resume/focus
      ├ SocialProviders             only when social services exist
      │ └ UserBlocksProvider
      │   └ PresenceProvider
      │     └ DirectMessagesProvider
      │       └ VoiceRoomProvider
      │         └ PrivateCallsProvider
      │           └ StatusBanner + children
      └ ToastHost
```

Están por encima de la navegación a propósito: cambiar de servidor, canal o mensaje
directo no debe descartar un toast, una conexión en vivo, una línea de base de no
leídos, la sala de voz ni una llamada que está sonando. Los callbacks de
`bindLifecycle` y los objetos de opciones son constantes de nivel de módulo; los
providers compartidos recrean su owner cuando reciben una referencia nueva, lo que
cerraría la conexión de la que es owner.

Bindings del ciclo de vida:

- Notificaciones: siguen conectadas mientras la pestaña está oculta; volver a la
  pestaña solo permite que una sesión de no leídos no sana reintente.
- Presencia: `pointerdown`, `keydown` y `wheel` registran actividad; la visibilidad
  establece el primer plano.
- Mensajes directos: siguen conectados mientras la pestaña está oculta; se reinician
  cuando vuelve la red.
- Llamadas privadas: nunca se suspenden (una llamada es lo que un usuario deja en
  segundo plano). `bindCalls` llama a `owner.resume()` porque el montaje solo se
  suscribe; `resume` es lo que abre el socket de la llamada.

## Espacio de trabajo

`app/Workspace.tsx` es owner del riel de servidores, el destino seleccionado y los
overlays que no pertenecen a ningún servidor en particular (agregar servidor, selector
rápido, configuración de la cuenta, centro de notificaciones, tarjeta de perfil).
Renderiza una de estas opciones:

- `features/servers/ServerWorkspace` con el id del servidor como key, para que nada
  se filtre entre servidores. Es owner de la navegación en vivo (`useServerDetail`),
  los rosters de voz, la selección de canal, los menús contextuales y los diálogos del
  servidor, y renderiza una `Conversation` de texto, un `VoiceRoomPanel` o una
  introducción en la columna principal.
- `Home`: la lista de mensajes directos y la conversación abierta.

`ServerWorkspace` informa hacia arriba sus canales visibles para que el selector
rápido pueda listarlos. El informe se ignora cuando nada cambió: los datos de
navegación del servidor se reconstruyen en cada render, y una actualización de estado
incondicional entraría en un loop.

## Servicios y cómo se reemplazan

`platform/services.ts` define `WorkspaceServices` y dos factories:

- `createGatewayWorkspaceServices(apiBaseUrl, refresh)` — adaptadores reales.
- `createLocalWorkspaceServices()` — los adaptadores compartidos en memoria de
  servidores y canales, un estado de no leídos inactivo y ningún servicio social ni de
  administración.

`useServices()` los lee del contexto. `social` (mensajes directos, presencia,
perfiles, bloqueos, historial, 2FA, voz, llamadas) y `admin` (roles, overrides,
transferencias de propiedad, invitaciones) son opcionales; los componentes que los
necesitan no renderizan nada u ocultan su punto de entrada cuando no están. Así es
como los tests y la vista previa de desarrollo se ejecutan sin un Gateway.

## Vista previa de desarrollo

`/#preview` (solo en builds de desarrollo) monta `app/Preview.tsx`: una sesión falsa
más los servicios en memoria. Los servidores, categorías, canales y mensajes creados
ahí viven en memoria. Existe para revisar el diseño y las animaciones sin un backend
y no se distribuye: esa rama está detrás de `import.meta.env.DEV`.

## Build y entrega

`apps/web/Dockerfile` compila el bundle estático y lo sirve con la configuración de
`deploy/nginx.conf`. La app no distribuye ningún service worker. Los valores públicos
de build se listan en `.env.example`; ninguno de ellos es un secreto.
