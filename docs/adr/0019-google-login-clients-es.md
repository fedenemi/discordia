> Traducción al español de [`0019-google-login-clients.md`](0019-google-login-clients.md). La versión en inglés es la fuente de verdad: ante cualquier diferencia, vale el original.

# ADR 0019: Prueba de Google por plataforma, login de Discordia compartido

- Estado: aceptada
- Fecha: 2026-10-20

## Contexto

Las personas deberían poder iniciar sesión en Discordia con una cuenta de Google en Web y
Android. Los clientes solo necesitan una prueba de identidad de Google, ligada a un
desafío del servidor: Users la verifica y devuelve una sesión normal de Discordia, así
que Discordia es dueña de la renovación y del logout. Cada plataforma tiene su propia
forma soportada de obtener un ID token de Google, y el SDK heredado de inicio de sesión
de Google para Android está deprecado. Vincular Google a una cuenta local existente
requiere cuidado porque el registro local no verifica la titularidad del buzón de correo.

## Decisión y motivo

Web obtiene los ID tokens con el botón y el popup oficiales de Identity Services de
Google. Un diálogo pequeño y cancelable provee ese botón una vez que el desafío
asíncrono del servidor está listo, de modo que el acceso al popup sigue a un clic nuevo
del usuario. Android usa `react-native-nitro-google-signin` y su runtime Nitro para
llamar a Credential Manager. Soporta el nonce del servidor sin usar el SDK heredado y
deprecado de inicio de sesión de Android ni requerir una API paga.

Ambas plataformas pasan la prueba a través del adaptador compartido de Gateway. Users la
verifica y devuelve su sesión normal, más los datos de presentación de la cuenta local.
El adaptador compartido maneja la confirmación de contraseña en la primera vinculación y
nunca reenvía automáticamente un intercambio incierto. Nuestro intercambio mantiene la
prueba y el desafío solo en memoria. El SDK de Android además guarda en cache el ID
token de Google en SharedPreferences cifradas; no usamos esa cache para restaurar
sesiones de Discordia. El desafío separado nunca se persiste, y un token de Google en
cache por sí solo no puede completar un intercambio.

Web reutiliza su cookie de refresh HttpOnly y su resolvedor de presentación. Android
adopta la sesión devuelta a través del ciclo de vida serializado existente de
SecureStore. Salir de la vista de inicio de sesión retira el intento; el foco de la ruta
nativa también lo acota. Los resultados tardíos del proveedor no pueden autenticar una
vista retirada. Pasar temporalmente a segundo plano por el selector de cuentas de Google
no cancela por sí solo el intento. Si la cancelación ocurre durante las escrituras en
SecureStore o el enriquecimiento del perfil, el owner serializado de la sesión limpia
las credenciales abandonadas antes de liberar su turno.

## Alternativas y consecuencias

Un navegador embebido compartido mezclaría los ciclos de vida de las plataformas y usaría
un flujo de Google en WebView no soportado. Los refresh tokens del proveedor y los
permisos de la API de Google son innecesarios: solo necesitamos una prueba de identidad,
y luego Discordia es dueña de la renovación y del logout.

La primera vinculación requiere la contraseña existente de Discordia porque el registro
local no verifica la titularidad del buzón. La recuperación es la alternativa; también
puede establecer la primera contraseña de una cuenta solo de Google. El formulario de
contraseña sigue disponible después de una falla del proveedor. El nuevo registro solo
con Google soporta Gmail/Workspace verificado; otras direcciones de Google primero usan
el registro local. El logout de Discordia no cierra la sesión de Google en el dispositivo.

El client ID público opcional de Web debe coincidir con Users en ambas plataformas.
Vacío, oculta el punto de entrada de Google. Android necesita su paquete real y el SHA-1
de firma registrados en Google y una recompilación nativa; Expo Go no puede proveer este
módulo nativo. El autolinking de Android instala los dos paquetes nativos; la
configuración explícita del client ID de Web evita los archivos de Firebase y su plugin
de Gradle. El login en iOS queda diferido.

La decisión canónica de cuenta/sesión es
[Users ADR 0011](../../../discordia-users/docs/adr/0011-google-login-and-account-linking-es.md).

El navegador intercambia la prueba desde su página original, así que la cookie de
refresh particionada pertenece al sitio de nivel superior de esa página. Un callback de
redirección de Gateway podría establecerla bajo otra partición. Web sigue el requisito de
referrer-policy de Google para localhost; los hosts públicos de Nginx mantienen
`strict-origin-when-cross-origin`.
Ver la [configuración de navegador de Google](https://developers.google.com/identity/gsi/web/guides/get-google-api-clientid).
