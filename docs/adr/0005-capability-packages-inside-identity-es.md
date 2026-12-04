> Traducción al español de [`0005-capability-packages-inside-identity.md`](0005-capability-packages-inside-identity.md). La versión en inglés es la fuente de verdad: ante cualquier diferencia, vale el original.

# ADR 0005: Paquetes por capacidad dentro del límite de identidad

- Estado: aceptada
- Fecha: 2026-09-16
- Issues: DIS-102, DIS-112, DIS-146
- Modificado por: [ADR 0006](0006-password-reset-consumption-es.md)
- Modifica: [ADR 0002](0002-session-validation-refresh-and-revocation-es.md),
  [ADR 0003](0003-account-registration-es.md) y
  [ADR 0004](0004-password-recovery-request-acceptance-es.md)

## Contexto

Users es la autoridad de servicio para la identidad de cuentas, las credenciales, las sesiones y la recuperación
de contraseñas. La implementación temprana mantenía esas responsabilidades relacionadas en un único paquete plano
`app/modules/identity` y las distinguía con nombres de archivo como
`registration_router.py` y `recovery_repository.py`.

Ese layout dejó de comunicar una responsabilidad útil una vez que el registro, el ciclo de vida de sesiones
y la recuperación tuvieron cada uno su propia política de aplicación, transporte, esquemas, reglas de seguridad,
persistencia y tests. Agregar otro archivo con prefijo por cada rol convertiría el
directorio de identidad en un índice de la mayor parte del servicio en lugar de un límite que un lector pudiera
entender localmente.

El problema es de organización interna, no de responsabilidad del servicio. Estas capacidades siguen
compartiendo la autoridad sobre la cuenta, la política de versión de seguridad, las transacciones de base de datos, el orden de bloqueo
y un único deploy de Users.

## Decisión

`app/modules/identity` sigue siendo la raíz del contexto acotado. La implementación de negocio se
agrupa por capacidad debajo de ella:

```text
identity/
├── accounts/
│   ├── registration.py
│   ├── repository.py
│   ├── router.py
│   └── schemas.py
├── sessions/
│   ├── delivery.py
│   ├── lifecycle.py
│   ├── login.py
│   ├── repository.py
│   ├── revocation.py
│   ├── router.py
│   └── schemas.py
├── recovery/
│   ├── repository.py
│   ├── reset.py
│   ├── router.py
│   ├── schemas.py
│   ├── security.py
│   └── service.py
├── models.py
├── passwords.py
└── security.py
```

Los nombres de los paquetes comunican el motivo principal por el que cambia el código:

- `accounts` es dueño de la creación de cuentas y la inicialización del perfil. El comportamiento general de
  perfil a futuro podría convertirse en una capacidad hermana si su patrón de cambio lo justifica.
- `sessions` es dueño del login más el ciclo de vida completo de la sesión autenticada. La persistencia de login y
  de ciclo de vida sigue junta porque comparten el bloqueo con la cuenta primero y el
  estado mutable de la sesión.
- `recovery` es dueño tanto de la emisión de solicitudes como del futuro consumo del restablecimiento. La entrega de emails
  sigue en Notifications.

`models.py` sigue en la raíz de identidad porque es el único mapa relacional usado por
Alembic y por las operaciones atómicas que cruzan las tablas de cuentas, sesiones, tokens de restablecimiento y outbox.
Dividir las clases ORM solo para reflejar los paquetes de aplicación agregaría indirección de imports y
relaciones sin cambiar la responsabilidad sobre la base de datos.

`security.py` sigue en la raíz de identidad porque su procesador de contraseñas Argon2, los
adaptadores de credenciales de refresh y el emisor de JWT son adaptadores concretos de identidad reutilizados cuando
tanto el registro de cuentas como el login establecen sesiones. El AES-GCM específico de recuperación y la
generación de tokens de restablecimiento quedan dentro de `recovery/security.py` porque tienen un
consumidor y un contrato de claves distintos.

El ADR 0006 luego agregó `passwords.py` porque el registro y el restablecimiento ahora aplican una misma
política de negocio, `recovery/reset.py` para el caso de uso de consumo que cambia de forma
independiente, y `sessions/revocation.py` para que el logout y el restablecimiento no puedan divergir en el
contrato existente del evento de revocación de sesión.

### Reglas de dependencia

- Una capacidad puede exponer contratos de aplicación a otra capacidad cuando el flujo
  de negocio lo requiere. El registro crea deliberadamente una sesión inicial, así que
  `accounts` puede usar los contratos de sesión y la entrega de credenciales de sesión.
- El router de una capacidad no debe importar el router de otra capacidad. Por lo tanto, la entrega reutilizable
  por cookie/cuerpo vive en `sessions/delivery.py`.
- El comportamiento nuevo de recuperación pertenece a `recovery`; el comportamiento nuevo de sesiones pertenece a
  `sessions`; los prefijos en nombres de archivo no deben recrear un pseudo-namespace plano en la raíz.
- Los movimientos de código no requieren módulos de reenvío por compatibilidad dentro de esta aplicación.
  Todos los imports internos y los tests se mueven juntos a la ruta de paquete canónica.
- Crear un paquete nuevo requiere un motivo de cambio independiente y actual. No se introduce
  un contenedor genérico `shared` o `utils`.

## Alternativas rechazadas

- **Mantener el directorio de identidad plano:** minimiza el movimiento único pero hace que cada nueva
  capacidad aumente la navegación no relacionada y el ruido en los nombres.
- **Eliminar la raíz de identidad y hacer que accounts, sessions y recovery sean módulos
  de nivel superior:** ahorra un segmento de ruta pero pierde el contexto acotado explícito que es dueño
  del estado compartido de la cuenta y lo separa de futuras capacidades de Users.
- **Dividir accounts, sessions y recovery en servicios separados:** crea transacciones
  distribuidas y autoridad de identidad duplicada para resolver un problema de layout del código fuente.
- **Organizar globalmente por capa técnica (`routers/`, `services/`, `repositories/`):**
  mantiene juntos los archivos del mismo rol mientras dispersa un único cambio de negocio por el árbol.
- **Mover todo tipo ORM o criptográfico compartido a un paquete compartido genérico:** crea
  un nuevo cajón de sastre y oscurece por qué se comparte el código.
- **Dejar módulos de compatibilidad en las rutas de import anteriores:** no preserva ninguna API externa,
  duplica las opciones de navegación y permite que el código nuevo siga usando la estructura obsoleta.

## Consecuencias

- Un lector puede inspeccionar una capacidad sin recorrer archivos no relacionados de registro, sesión
  y recuperación.
- Las rutas de paquete son más largas pero codifican la responsabilidad en lugar de prefijos en los nombres de archivo.
- La dependencia del registro respecto del establecimiento de sesión es visible e intencional.
- La responsabilidad compartida sobre la base de datos y los adaptadores de seguridad siguen explícitos en la raíz de identidad.
- El movimiento no cambia ningún contrato HTTP, esquema de base de datos, migración, orden de bloqueo ni política
  de seguridad. Los tests de comportamiento y de PostgreSQL existentes siguen siendo la autoridad de verificación.
- El trabajo futuro de perfil, consumo del restablecimiento, publisher y limpieza debe elegir una capacidad
  donde vivir en lugar de agregar otro archivo plano de identidad.

## Verificación

Ruff verifica todos los imports canónicos y el formato después de los movimientos. Los tests unitarios y de API
ejercitan cada capacidad a través de la factory de la aplicación, incluida una regresión de OpenAPI
que preserva el componente de esquema existente del registro mientras le da a la
recuperación un componente distinto de email inválido. La suite de integración con PostgreSQL prueba
que las migraciones, los bloqueos de cuenta/sesión, los ganadores concurrentes, el rollback y las transacciones
de outbox se comportan de forma idéntica a través de las nuevas rutas de paquete.
