> Traducción al español de [`0001-channel-deletion-ui.md`](0001-channel-deletion-ui.md). La versión en inglés es la fuente de verdad: ante cualquier diferencia, vale el original.

# ADR 0001: Eliminación de canales en la navegación de Web

## Contexto

Eliminar un canal es destructivo, y Servers decide quién puede hacerlo (el owner, o
un miembro con `manage_channels` o `administrator`). El contrato existente además
exige que la persona confirme escribiendo el nombre del canal (`confirm_channel_name`).
Web tiene que decidir si ofrece la acción sin copiar esa política, mientras que la
membresía o los roles pueden cambiar entre la lectura de la navegación y el envío del DELETE.
La eliminación se completa por etapas: Servers aísla (fence) el canal y encola la limpieza, y
Communications y Notifications purgan sus propios datos después.

## Decisión

Servers incluye `can_delete_channels` en la respuesta autenticada de navegación del servidor.
Calcula el flag con la misma regla de owner, `manage_channels` y `administrator`
que usa el DELETE. Web muestra la eliminación solo cuando el flag es verdadero; Servers vuelve a
verificar el permiso en el DELETE porque la membresía o los roles pueden cambiar después de la lectura.

Web le pide a la persona que escriba el nombre del canal y lo envía como
`confirm_channel_name`. Quita el canal de la navegación cuando Servers devuelve
el acuse de eliminación correspondiente. Esa respuesta significa que el canal está aislado
y que la limpieza está encolada; no significa que Communications y Notifications hayan
terminado de purgar sus datos. Web no repite automáticamente una solicitud cuyo
resultado de red es desconocido. En su lugar, ofrece refrescar la navegación.

La vista de servidor de Web está indexada por la identidad de login: el refresco conserva la vista, mientras que un
nuevo login descarta cualquier confirmación pendiente y su respuesta anterior.

## Por qué

Derivar el permiso de los roles que tiene el cliente duplicaría la política de Servers y
podría quedar desactualizado. Una confirmación simple del navegador no cumpliría el
contrato existente de confirmación por nombre. Los reintentos automáticos además confundirían una
eliminación aceptada con el `404` que se devuelve para un canal ya aislado.

## Consecuencias

La respuesta de navegación suma un booleano y se marca con `Cache-Control: no-store`.
Las respuestas más antiguas dejan oculto el control de eliminación de Web. El flag es solo una
pista de presentación; el endpoint DELETE sigue siendo el límite de seguridad. La
Web actual no tiene una ruta de canal, así que su alternativa es el mismo detalle del servidor
sin el canal eliminado.

## Alternativas descartadas

_Agregado el 2026-12-04 (auditoría de requisitos, WP-14) para completar este registro; la decisión
de arriba no cambia._ Las opciones **registradas** ya están rechazadas en este ADR o en un documento
enlazado. Las opciones **comparables** quedan descartadas por las restricciones citadas; el repositorio
no registra que se hayan evaluado cuando se tomó la decisión.

- **Registrada — derivar el permiso de los roles que tiene el cliente.** _Por qué_ la rechaza:
  duplicaría la política de Servers y podría quedar desactualizada. Servers calcula
  `can_delete_channels` con la misma regla que aplica el DELETE.
- **Registrada — una confirmación simple del navegador.** No cumpliría el contrato
  existente de confirmación por nombre (`confirm_channel_name`).
- **Registrada — repetir automáticamente un DELETE cuyo resultado es desconocido.**
  Confundiría una eliminación aceptada con el `404` que se devuelve para un canal ya aislado;
  Web ofrece en su lugar refrescar la navegación.
- **Comparable — mantener el canal visible hasta que Communications y Notifications
  terminen de purgar.** El acuse solo indica que el canal está aislado y que la
  limpieza está encolada, y este registro no define ninguna señal de finalización que el cliente pueda
  esperar.
