> Traducción al español de [`0008-client-address-behind-render.md`](0008-client-address-behind-render.md). La versión en inglés es la fuente de verdad: ante cualquier diferencia, vale el original.

# ADR 0008: Dirección del cliente detrás de los proxies de Render

- Estado: aceptada
- Fecha: 2026-12-03

## Contexto

Todos los rate limits de `config/kong.yaml` usan `limit_by: ip`. Kong toma esa dirección
del peer TCP salvo que se le indique otra cosa. En Render el peer nunca es el cliente:

- El log de acceso del gateway de producción muestra `127.0.0.1` como cliente de cada solicitud
  pública (observado el 2026-12-03). Render reenvía el tráfico a través de un proxy dentro de la
  instancia.
- Los health checks de Render llegan directamente desde una dirección privada `10.x`.
- Users, al que se llega por el mismo camino de Render, resuelve la última
  entrada de `X-Forwarded-For` de una solicitud pública como una dirección `10.x`, así que los
  proxies privados de Render se agregan a sí mismos a la derecha de ese header.

Por lo tanto, todos los clientes compartían un único bucket por ruta. El límite de login de 10 por minuto
se aplicaba a toda la plataforma, no a un cliente, y el límite general de 120 por
minuto por servicio lo compartían todos los usuarios con sesión iniciada. Un cliente podía agotar
cualquiera de los dos para todos, y ningún cliente estaba limitado individualmente.

## Decisión

Cuando el contenedor corre en Render (`RENDER=true`, que Render define por sí mismo), el
entrypoint exporta tres variables de Kong salvo que el deploy ya las defina:

| Variable | Valor por defecto en Render | Efecto |
| --- | --- | --- |
| `KONG_TRUSTED_IPS` | `127.0.0.1,10.0.0.0/8` | Solo los saltos propios de Render pueden informar una dirección de cliente |
| `KONG_REAL_IP_HEADER` | `X-Forwarded-For` | Dónde la informan esos saltos |
| `KONG_REAL_IP_RECURSIVE` | `on` | Recorrer el header desde la derecha y detenerse en la primera dirección no confiable |

Leer desde la derecha es lo que lo hace seguro. Cada proxy agrega la dirección desde la que
recibió la solicitud, así que las entradas que agregó Render son las de más a la derecha. Un
cliente puede poner lo que quiera a la izquierda del header; Kong se detiene antes de
llegar ahí.

Fuera de Render no se define nada. Los clientes de Compose local se conectan directamente a Kong, así que
ahí no se confía en el header y no se puede usar para elegir un bucket.

## Alternativas

- **Confiar en todas las direcciones (`0.0.0.0/0`).** Con un recorrido recursivo, Kong tomaría
  la entrada de más a la izquierda, que controla el cliente. Cualquiera podría obtener un bucket nuevo por
  solicitud cambiando un header.
- **Usar un header de CDN como `CF-Connecting-IP`.** Un valor único es más simple de
  leer, pero Render no documenta cuáles de esos headers llegan a un servicio, y no se
  podía observar sin deployar un build que logueara headers.
- **Limitar por un header o una credencial en lugar de la dirección.** Las rutas públicas (login,
  registro, recuperación) no tienen identidad confiable antes de procesar la solicitud.
- **Dejarlo así y depender de los límites por cuenta de Users.** Esos acotan los intentos contra
  una cuenta; no acotan a un cliente, y el límite general compartido seguiría siendo un techo
  para toda la plataforma.

## Consecuencias

- Kong reenvía a los backends los headers `X-Forwarded-*` de los saltos confiables en lugar de
  reemplazarlos. Los backends tienen que seguir tratándolos como informativos.
- No se observó qué precede a la entrada `10.x` de Render en producción. Si el borde de Render
  también agrega una dirección pública de borde, Kong va a resolver esa dirección en lugar de
  la del cliente. Igual no es peor que el único bucket compartido, y se corrige
  agregando los rangos del borde a `KONG_TRUSTED_IPS`.
- Después de cada deploy que cambie estas variables, leé una solicitud pública en el
  log de acceso del gateway. Su primer campo tiene que ser la dirección pública del llamador, no
  `127.0.0.1`, una dirección `10.x` ni una dirección de un edge de CDN.
- Los valores por defecto describen Render. Otra plataforma necesita sus propios valores.

## Verificación

`tests/assert-client-ip-contract.sh` inicia la imagen en modo Render y en modo
local sin ningún backend. Verifica que dos clientes detrás del mismo proxy privado
obtengan buckets separados, que una entrada inicial falsificada de `X-Forwarded-For` quede en el bucket del
cliente real y que el gateway local ignore el header.
