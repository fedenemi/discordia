# Contribuir a discordia-backoffice

## Antes de empezar

1. Usar Node 22 con `nvm use`.
2. Instalar exactamente las dependencias declaradas con `npm ci` cuando exista `package-lock.json`.
3. Crear `.env` desde `.env.example` sin guardar secretos en Git.

## Durante el desarrollo

- Mantener las rutas livianas y ubicar cada capacidad en `src/features`.
- No acceder directamente a microservicios; el cliente debe usar `discordia-gateway`.
- No editar manualmente `package-lock.json`.
- No versionar `.env`, `node_modules` ni `dist`.
- Incluir pruebas cuando se agregue comportamiento verificable.
- Evitar nuevas dependencias si React, Vite o la plataforma ya resuelven la necesidad.

## Antes de solicitar revision

```bash
npm run validate
```

El pull request debe explicar que cambia, como se verifico y si introduce una dependencia o una
decision de arquitectura.
