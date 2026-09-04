# discordia-backoffice

Internal web dashboard for administering the Discordia platform.

The foundation uses **React 19**, **TypeScript 6**, **Vite 8**, and **React Router**. This initial
setup includes structure, quality tools, and a neutral screen; it does not yet implement
authentication, user or server management, investigations, or real metrics.

## Requirements

- Node.js 22 LTS
- npm 10 or later
- Git

Using `nvm` is recommended:

```bash
nvm install
nvm use
```

## Getting started

```bash
npm install
cp .env.example .env
npm run dev
```

Vite will display the local address, usually `http://localhost:5173`.

## Commands

| Command                | Purpose                                      |
| ---------------------- | -------------------------------------------- |
| `npm run dev`          | Starts the local server                      |
| `npm run build`        | Generates the production site in `dist/`     |
| `npm run preview`      | Serves the contents of `dist/` locally       |
| `npm run format:check` | Checks formatting                            |
| `npm run lint`         | Runs Oxlint                                  |
| `npm run typecheck`    | Checks TypeScript                            |
| `npm test`             | Runs tests once                              |
| `npm run validate`     | Runs all of the checks above                 |

Before opening a pull request:

```bash
npm run validate
```

## Structure

```text
src/
├── app/                  # Router, providers, and global composition
├── components/ui/        # Reusable UI components
├── features/             # Administrative modules
│   ├── auth/
│   ├── investigations/
│   ├── metrics/
│   ├── servers/
│   └── users/
├── lib/                  # Shared infrastructure
│   ├── api/
│   ├── auth/
│   └── config/
├── pages/                # Entry points for each route
├── styles/               # Global styles and tokens
└── main.tsx              # Browser entry point
```

The responsibilities and rules for extending these folders are detailed in
[`docs/architecture.md`](docs/architecture.md).

## Environment variables

```text
VITE_API_BASE_URL=/api
VITE_API_PROXY_TARGET=
```

- `VITE_API_BASE_URL` is the path used by the browser.
- `VITE_API_PROXY_TARGET` enables the local `/api` proxy to `discordia-gateway` once it is set to
  a URL.

`VITE_*` variables are included in the browser. They must never contain secrets, tokens, or
passwords.

## Initial setup status

- The application opens a Discordia Backoffice base screen.
- The router is ready, but only the `/` route exists.
- No administrative login or protected routes are implemented.
- There are no HTTP calls or mocked business data.
- There is no deployment configuration until the team chooses a destination for the backoffice.
- No Bazaar-specific assets or features were copied.
