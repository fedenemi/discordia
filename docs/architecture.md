# Arquitectura inicial

## Objetivo

`discordia-backoffice` es una aplicacion web interna para el personal de Discordia. Su alcance es
distinto al cliente publico `discordia-app`: concentra operaciones administrativas de plataforma y
no las funciones cotidianas de comunidades o mensajeria.

El backoffice consumira los servicios exclusivamente mediante `discordia-gateway`. No debe conocer
direcciones privadas de cada microservicio.

## Limites de las carpetas

### `src/app`

Contiene el enrutamiento, los providers globales y la composicion de la aplicacion. Las rutas deben
delegar la interfaz y el comportamiento en paginas y funcionalidades; no deben acumular reglas de
negocio.

### `src/pages`

Contiene los puntos de entrada de cada URL. Una pagina compone funcionalidades, pero no implementa
por si misma el acceso HTTP ni mantiene estado transversal.

### `src/features`

Organiza el codigo por capacidad administrativa:

- `auth`: acceso del personal y control de sesion.
- `users`: listado, filtros, suspension y reactivacion de usuarios.
- `servers`: listado, suspension y eliminacion administrativa de servidores.
- `investigations`: expedientes de usuarios o servidores.
- `metrics`: indicadores globales y exportaciones administrativas.

Cuando comience una funcionalidad se crean solamente las subcarpetas necesarias, por ejemplo:

```text
features/users/
├── api/
├── components/
├── hooks/
├── schemas/
└── types.ts
```

### `src/components/ui`

Componentes visuales genericos sin reglas de una funcionalidad concreta. Una pieza usada por un
solo modulo debe comenzar dentro de ese modulo.

### `src/lib`

Infraestructura compartida:

- `api`: cliente HTTP, errores comunes y futuros contratos generados desde OpenAPI.
- `auth`: persistencia y renovacion de la sesion administrativa.
- `config`: lectura y validacion de configuracion publica.

## Autenticacion y autorizacion

Ocultar una ruta en React no constituye seguridad. El gateway y los servicios deben validar la
identidad administrativa y los permisos en cada operacion. El frontend solamente refleja esos
permisos para guiar la interfaz.

El mecanismo de sesion no se define en esta inicializacion porque depende del contrato de
`discordia-users` y `discordia-gateway`.

## Dependencias

La base conserva un conjunto minimo: React, React Router y las herramientas de desarrollo. Nuevas
librerias de formularios, estado, datos, graficos o animacion se agregaran cuando exista un caso de
uso concreto y con una justificacion en el pull request.

## Referencia anterior

El backoffice de Bazaar se uso para orientar la separacion entre `app`, `features`, `pages`, `lib` y
estilos. No se copiaron sus dominios, contratos HTTP, datos simulados, recursos visuales ni
configuracion de despliegue.
