# Mercado Pago Point en SaiTeck: configuración

Cada negocio conecta **su propia** cuenta de Mercado Pago con OAuth y cobra en sus
terminales con su token. Nadie copia ni pega un Access Token.

## Piezas

| Pieza | Dónde |
|---|---|
| Conectar / desconectar cuenta (OAuth + PKCE) | `functions/oauth.js`, `functions/cuentasMP.js`, funciones `mpOAuthIniciar`, `mpOAuthCallback`, `mpOAuthDesconectar` |
| Tokens cifrados (AES-256-GCM) | `functions/cifrado.js`, colección `mpConexiones/{uid}` |
| Una cuenta MP, un usuario de SaiTeck | `mpCuentas/{mpUserId}` |
| Proxy de Point con el token del usuario | función `mpPoint` |
| Órdenes con dueño y estado | `mpOrdenes/{orderId}` (la app la escucha en tiempo real) |
| Webhooks `order` y `mp-connect` con firma | `functions/firma.js`, `functions/ordenesMP.js`, funciones `mpWebhook` y `procesarNotificacionMP` |
| Renovación diaria de tokens (vencen a los 180 días) | función `mpRenovarTokens` |
| App | `public/js/modules/mpConexion.js`, `mercadopago.js`, Configuración → Terminales |

## 1. Panel de Mercado Pago (Tus integraciones → tu aplicación)

1. **Detalles de la aplicación → Editar**
   - Redirect URL: `https://saiteck-pos-db907.web.app/mp/oauth/callback`
   - Activar **flujo de código de autorización con PKCE**.
2. **Webhooks → Configurar notificaciones → Modo productivo**
   - URL: `https://us-central1-saiteck-pos-db907.cloudfunctions.net/mpWebhook`
   - Eventos: **Order (Mercado Pago)** y **Vinculación de aplicaciones**.
   - Guardar y copiar la **clave secreta**.
   - Con credenciales de prueba: inicia sesión en Mercado Pago Developers con la
     cuenta de prueba y configura los Webhooks en modo productivo de esa cuenta.
3. Copiar **Client ID** y **Client Secret** (de prueba o de producción).

## 2. Secretos (una sola vez)

```bash
firebase functions:secrets:set MP_CLIENT_ID
firebase functions:secrets:set MP_CLIENT_SECRET
firebase functions:secrets:set MP_WEBHOOK_SECRET
# Llave para cifrar tokens (32 bytes):
node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"
firebase functions:secrets:set MP_TOKEN_KEY
```

`MERCADOPAGO_ACCESS_TOKEN` (el token global anterior) debe seguir existiendo mientras
dure la transición. Solo lo usan los UID listados en `MP_UIDS_PERMITIDOS` que aún no
conectan su cuenta. **Renuévalo en el panel**: una versión anterior quedó en el
historial público del repositorio.

## 3. Parámetros

Copia `functions/.env.example` como `functions/.env` y ajusta:

- `MP_OAUTH_TEST_TOKEN=true` mientras uses credenciales de prueba; `false` en producción.
- `MP_UIDS_PERMITIDOS=` vacío cuando todos los negocios ya conectaron su cuenta.

## 4. Desplegar

```bash
cd functions && npm install && npm test && cd ..
firebase deploy --only functions,firestore:rules,hosting
```

## 5. Probar

1. Entra como administrador (NIP), ve a **Configuración → Terminales → Conectar Mercado Pago**.
   Con credenciales de prueba, autoriza con la **cuenta de prueba vendedora**
   (no con la cuenta dueña de la aplicación).
2. Debe volver a SaiTeck con "Cuenta de Mercado Pago conectada".
3. "Ver terminales en mi cuenta MP" lista las terminales de esa cuenta.
4. Crea un cobro y simula el estado con `POST /v1/orders/{id}/events`. La ventana
   de cobro cambia sola (Webhook → `mpOrdenes`).
5. En el panel, **Simular notificación** con el evento de Order: la respuesta debe ser 200.
   Una firma inválida responde 401.
6. Quita el permiso a la aplicación desde la cuenta de Mercado Pago del vendedor: SaiTeck
   muestra la cuenta como desconectada (Webhook `mp-connect`).

Las cuentas de prueba no procesan pagos reales en la terminal física: la prueba final
requiere una cuenta real y un cobro pequeño.

## Registro de diagnóstico (V b.1.9.2)

En **Configuración → Terminales → Registro de Mercado Pago** (solo administrador) se ve,
en tiempo real, cada paso: inicio y regreso de la conexión OAuth, llamadas a la API
(errores y operaciones que cambian algo), avisos de Webhook procesados, renovaciones
de la autorización y cada cambio de estado de un cobro (indicando si llegó por
webhook o por consulta). "Copiar registro" lo copia como texto para enviarlo a soporte.

- Datos: `users/{uid}/mpRegistro` (últimas 100 entradas en pantalla). Nunca guarda tokens ni datos de tarjeta.
- Cada entrada del servidor también sale en `firebase.cmd functions:log` con el prefijo `[mpRegistro]`.
- Avisos de cuentas desconocidas y firmas rechazadas solo van a `functions:log` (`[mpWebhook]`).
- Opcional: en Firestore → TTL, crea una política sobre el campo `expiraEn` del grupo
  `mpRegistro` para borrar entradas de más de 30 días.
