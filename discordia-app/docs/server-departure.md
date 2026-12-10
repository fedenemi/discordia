# Salir de un servidor en Web y Android

El botón «Salir del servidor» está en la navegación de la comunidad. Abre una
confirmación; cancelar no envía ninguna modificación. El propietario ve que debe
completar la transferencia de propiedad o eliminar el servidor primero.

## Contrato y flujo

Ambos clientes usan `ServersAdapter.membership`, disponible en el adaptador real
de Gateway. `useServerDeparture` comparte las reglas; cada plataforma presenta
su diálogo y maneja su navegación.

1. `GET /api/v1/servers/{id}/membership` obtiene `membership_id` e `is_owner`.
2. Solo una confirmación explícita envía `DELETE` a
   `/api/v1/servers/{id}/membership/{membership_id}`, sin cuerpo.
3. Tras `204`, otro GET comprueba si todavía existe una membresía. Un `404` permite
   retirar el servidor; un ID nuevo conserva el acceso y exige otra confirmación.

Los pedidos usan la autorización vigente, sin caché, con cancelación y un límite
de 15 segundos. El propietario también puede cambiar entre consulta y confirmación:
`409` explica la restricción. Los errores muestran mensajes seguros.

Si la respuesta se pierde, se conserva la pantalla y se ofrece «Comprobar membresía».
Esa acción solo consulta: no reenvía DELETE. Una consulta que confirma la misma
membresía permite un nuevo intento explícito. Las respuestas de otro servidor,
sesión anterior o pantalla desmontada se descartan; renovar el token del mismo
login no cancela el intento.

## Limpieza

La baja confirmada retira la comunidad de la barra y reinicia su paginación desde
la primera página, descartando páginas pendientes. Quita su ámbito de notificaciones,
la selección y el canal recordado. Al desmontarse, las vistas cierran chat,
navegación y observación de voz. Web también detiene la llamada persistente de
esa comunidad; en Android la voz ya se limpia al perder el foco de la ruta.
La sesión de login continúa. Recargar vuelve a consultar la lista del backend.

El cierre remoto por eventos conserva el comportamiento de
[Servers](../../discordia-servers/docs/adr/0009-voluntary-membership-departure.md).
La elección de confirmación y recuperación está en el
[ADR 0017](adr/0017-server-departure-confirmation.md).

## Verificación local

Pruebas compartidas y de ambas pantallas, limpieza de chat/voz/notificaciones,
validación completa, auditoría y build Docker de Web: correctos. El recorrido Web
con Gateway y Servers reales confirmó cancelación, salida y ausencia tras recargar;
el adaptador real verificó también la restricción del propietario. Android tiene
pruebas de componentes y exportación de bundle; falta comprobarlo en un dispositivo.
