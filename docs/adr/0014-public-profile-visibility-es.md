> Traducción al español de [`0014-public-profile-visibility.md`](0014-public-profile-visibility.md). La versión en inglés es la fuente de verdad: ante cualquier diferencia, vale el original.

# ADR0014: Visibilidad autenticada del perfil público

- Estado: aceptada
- Fecha: 2026-11-10

## Contexto

DIS-24 requiere el nombre, la foto, la descripción, la actividad efectiva
y las comunidades en común de otra cuenta, excluyendo el email y los mensajes privados y haciendo que las
cuentas suspendidas no estén disponibles. Los nombres por lotes existentes excluyen explícitamente la bio;
los resultados del perfil propio llevan campos adicionales y no pueden servir para esta operación.

## Decisión

Agregar una lectura pública autenticada distinta, de un único destino, en la capacidad de perfil
existente. Cualquier sesión válida puede resolver un destino explícito, incluso cuando
no hay ninguna comunidad compartida. La bio guardada pasa a ser visible solo a través de esta
nueva operación pública; los resúmenes por lotes y los contratos del perfil propio mantienen sus
formas existentes. Devolver cuatro campos públicos desacoplados, nunca la actividad manual,
el estado personalizado, el registro/email ni las credenciales. Una única proyección mínima de cuenta/perfil
permite que la aplicación admita solo cuentas activas, con un 404 idéntico
para destinos inexistentes o suspendidos y un 503 seguro ante fallas de dependencias.

Servers es dueño de su intersección actual de membresías y Communications es dueño de
la presencia efectiva observada. App combina los tres contratos explícitos de los dueños
a través de Gateway. Users no copia membresías ni presencia, ni consulta esos
servicios. Las lecturas usan no-store y no introducen escrituras, migraciones ni llamadas a proveedores.

## Alternativa y consecuencias

Exigir una comunidad compartida agregaría una dependencia de autorización ausente en
el modelo aceptado de directorio de identidades autenticado. No se selecciona para el
criterio de perfil público. Esto hace que una descripción guardada sea visible para cuentas
autenticadas sin implicar contacto, membresía compartida ni acceso a canales. No
hay búsqueda por nombre, fallback a datos privados ni un nuevo directorio anónimo.

Cada dueño devuelve un snapshot actual de la operación, no una transacción entre servicios
ni un lease de revocación. Los clientes leen primero el destino público activo, se detienen cuando
no está disponible y descartan los datos al hacer logout, cerrar o pasar a segundo plano. Las imágenes pueden fallar
y requieren un fallback de presentación. Deployar las lecturas de los dueños antes que App; hacer rollback de
App deja inofensivas las rutas aditivas de los dueños. No se necesitan migraciones, nuevas variables de
entorno ni dependencias.
