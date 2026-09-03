# discordia-backoffice

Panel web interno para la administracion de la plataforma Discordia.

La base usa **React 19**, **TypeScript 6**, **Vite 8** y **React Router**. Esta inicializacion incluye
estructura, herramientas de calidad y una pantalla neutral; todavia no implementa autenticacion,
gestion de usuarios o servidores, investigaciones ni metricas reales.

## Requisitos

- Node.js 22 LTS
- npm 10 o superior
- Git

Se recomienda usar `nvm`:

```bash
nvm install
nvm use
```

## Puesta en marcha

```bash
npm install
cp .env.example .env
npm run dev
```

Vite mostrara la direccion local, normalmente `http://localhost:5173`.

## Comandos

| Comando                | Uso                                      |
| ---------------------- | ---------------------------------------- |
| `npm run dev`          | Inicia el servidor local                 |
| `npm run build`        | Genera el sitio de produccion en `dist/` |
| `npm run preview`      | Sirve localmente el resultado de `dist/` |
| `npm run format:check` | Comprueba el formato                     |
| `npm run lint`         | Ejecuta Oxlint                           |
| `npm run typecheck`    | Comprueba TypeScript                     |
| `npm test`             | Ejecuta las pruebas una vez              |
| `npm run validate`     | Ejecuta todos los controles anteriores   |

Antes de abrir un pull request:

```bash
npm run validate
```

## Estructura

```text
src/
├── app/                  # Router, providers y composicion global
├── components/ui/        # Componentes visuales reutilizables
├── features/             # Modulos administrativos
│   ├── auth/
│   ├── investigations/
│   ├── metrics/
│   ├── servers/
│   └── users/
├── lib/                  # Infraestructura transversal
│   ├── api/
│   ├── auth/
│   └── config/
├── pages/                # Entradas de cada ruta
├── styles/               # Estilos y tokens globales
└── main.tsx              # Punto de entrada del navegador
```

Las responsabilidades y reglas para extender estas carpetas estan detalladas en
[`docs/architecture.md`](docs/architecture.md).

## Variables de entorno

```text
VITE_API_BASE_URL=/api
VITE_API_PROXY_TARGET=
```

- `VITE_API_BASE_URL` es la ruta que usara el navegador.
- `VITE_API_PROXY_TARGET` activa el proxy local de `/api` hacia `discordia-gateway` cuando se
  complete con una URL.

Las variables `VITE_*` quedan incluidas en el navegador. Nunca deben contener secretos, tokens o
contrasenas.

## Estado de la inicializacion

- La aplicacion abre una pantalla base de Discordia Backoffice.
- El router esta preparado, pero solo existe la ruta `/`.
- No hay login administrativo ni rutas protegidas implementadas.
- No hay llamadas HTTP ni datos simulados de negocio.
- No hay configuracion de despliegue hasta que el equipo elija el destino del backoffice.
- No se copiaron recursos ni funcionalidades especificas de Bazaar.
