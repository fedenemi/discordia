> Traducción al español de [`0013-member-server-discovery.md`](0013-member-server-discovery.md). La versión en inglés es la fuente de verdad: ante cualquier diferencia, vale el original.

# ADR 0013: Cargar “Mis servidores” a partir de las membresías actuales

Estado: aceptada — registra la implementación existente.

## Contexto

Web y Android muestran una lista “Mis servidores” con las comunidades a las que el usuario con sesión iniciada
pertenece actualmente. Servers es dueño de la membresía y de la disponibilidad de las comunidades. La
lista tiene que sobrevivir a una recarga, reflejar los cambios hechos en otro dispositivo y seguir siendo
rápida a medida que crecen las membresías de un usuario, excluyendo las comunidades suspendidas y
eliminadas.

## Decisión

`GET /api/v1/servers` lee las membresías actuales del usuario autenticado desde la
base de datos PostgreSQL de Servers. Gateway valida la sesión actual de Users y
aporta la identidad; Servers es dueño de la membresía y de la disponibilidad de las comunidades.
Las comunidades suspendidas y eliminadas se excluyen. La respuesta no se puede cachear.

Devolver los resúmenes en orden descendente por `(joined_at, membership_id)`. La página
por defecto contiene como máximo 50 entradas y el máximo de la API es 100. Leer una fila extra
para decidir si devolver `next_cursor`, usando el índice de membresías existente.
El cursor es el UUID de una membresía que pertenece a este usuario. Una membresía quitada o ajena
devuelve 422; salir y volver a unirse no puede revivir el cursor viejo.

## Por qué

- Una lista que vive solo en el navegador desaparece al recargar y no ve los cambios de otro dispositivo.
- Una consulta sin límite se vuelve más lenta a medida que crecen las membresías. Un marcador estable evita
  el corrimiento de posiciones que causa la paginación por offset cuando llegan membresías más nuevas.
- El marcador no otorga acceso. Cada página selecciona las membresías actuales;
  abrir un servidor sigue requiriendo su propia verificación de autorización.
- HTTP da la respuesta inmediata de la pantalla. Para esta lectura no hace falta ningún evento del broker ni una copia
  de las membresías en Users, Gateway o el cliente.

## Consecuencias

Web y Android hacen el fetch mediante su adaptador compartido después de restaurar la sesión o del
login, y piden más páginas a demanda. Descartan las respuestas que pertenecen a un
login anterior. La renovación del token por sí sola no cambia la identidad del login.

Las páginas son lecturas en vivo, no un snapshot entre requests. Un servidor al que se acaba de unir puede
requerir actualizar la primera página; un cursor inválido requiere reiniciar la lista.
La membresía conservada de una comunidad suspendida todavía puede servir como marcador, aunque
la comunidad quede excluida de los resultados. La lista no se sincroniza automáticamente
con la creación en otro cliente. No hace falta ninguna migración, dependencia ni configuración
nueva. El endpoint de Servers tiene que estar disponible antes que sus clientes consumidores.

## Alternativas descartadas

_Agregado el 2026-12-04 (auditoría de requisitos, WP-14) para completar este registro; la decisión anterior no cambia._

**Registrada** marca una opción que este registro o un documento enlazado ya rechaza;
el motivo se toma de ahí. No se agrega acá ninguna opción comparable fuera del
registro.

- **Registrada — una lista guardada solo en el navegador.** Desaparece al recargar y
  no ve los cambios hechos en otro dispositivo ("Por qué").
- **Registrada — una consulta sin límite.** Se vuelve más lenta a medida que crecen las membresías.
- **Registrada — paginación por offset.** Las posiciones se corren cuando llegan membresías
  más nuevas; un marcador por ID de membresía no.
- **Registrada — un evento del broker o una copia de las membresías en Users, Gateway o el
  cliente.** HTTP le da a la pantalla su respuesta inmediata, así que no hace falta ninguna copia para
  esta lectura.
- **Registrada — un snapshot que se mantiene entre páginas.** Las páginas son lecturas en vivo; un join nuevo
  puede requerir volver a pedir la primera página y un cursor inválido reinicia la lista
  ("Consecuencias").
