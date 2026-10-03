# Participantes en la navegación de canales

Web y Android observan los canales de voz del servidor abierto mediante un socket
independiente de la llamada. Compartimos protocolo, estado y resolución de nombres;
Web aporta sus subprotocolos de autenticación y Android su header Bearer.
Mirar participantes no pide micrófono ni concede permiso para entrar.

```mermaid
sequenceDiagram
    participant C as Web / Android (Shared)
    participant G as Gateway
    participant P as Communications
    participant U as Users
    C->>G: Abrir /ws con la sesión y enviar voice_watch
    G->>P: Observar canal (P consulta el permiso en Servers)
    P-->>G: voice_presence con los IDs actuales
    G-->>C: Lista completa del canal
    C->>G: HTTP: consultar nombres por user_id
    G->>U: Consulta autenticada
    U-->>G: user_id + name
    G-->>C: Nombres para mostrar junto al canal
```

`voice_presence` reemplaza la lista de un canal. Sus `user_id` se consultan en
`POST /api/v1/users/profile-names` por lotes de hasta 50; cada conexión conserva su
`participant_id`. Una respuesta tardía no puede recuperar una lista retirada.
Los nombres desconocidos tienen una etiqueta neutra y los fallos permiten reintentar.
Snapshots idénticos no vuelven a consultar nombres; una lista distinta, un reintento
o una reconexión sí los consulta de nuevo.

La navegación distingue carga, vacío, error y canal no disponible. Borra presencia
al desconectar o perder acceso; vuelve a observar tras reconectar, sin polling.
Android también cancela al perder foco o pasar a segundo plano. Más de 50 canales
de voz se recorren por grupos; los canales de texto permanecen visibles.

## Comprobación

`npm run validate` comprueba ambas interfaces, estado compartido, tipos y builds.
`bash scripts/assert-voice-presence-flow.sh` crea un stack de prueba aislado con
Gateway, Users, Servers, dos Communications y RabbitMQ y ejecuta el cliente real.
El transporte con header nativo de esa prueba es una simulación en Node; no prueba
un Android físico. El script no modifica despliegues existentes ni borra volúmenes.

Véanse el [recorrido breve](../../for-me/07-voice/participantes-en-canales.md),
el [ADR del cliente](adr/0013-voice-presence-navigation.md) y el
[contrato de observadores](../../discordia-communications/docs/voice-protocol.md#authorized-observers).
