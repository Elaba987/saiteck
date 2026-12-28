# Diccionario de códigos de error de SaikiTeck

Versión V 1.4. Generado desde `public/js/modules/errores.js`: si se agrega un código ahí, se vuelve a generar este archivo.

## Cómo leer un código

Cuando algo falla, el usuario ve un mensaje claro y al final un código, por ejemplo:

> No se pudo abrir la caja. Verifica tu conexión e intenta de nuevo. (Código CAJ-001-R)

- **CAJ-001** es la operación: qué se estaba haciendo (abrir la caja).
- **R** es la causa: por qué falló (red).

Los avisos de reglas de negocio (por ejemplo "El pago es insuficiente" o "Stock insuficiente") no llevan código: el usuario mismo puede corregirlos.

En la consola del navegador (F12) cada error aparece con el mismo código entre corchetes, por ejemplo `[CAJ-001-R]`, junto con el detalle técnico.

## Causas (letra final)

| Letra | Causa | Qué suele resolverlo |
|---|---|---|
| R | Red: sin internet, servidor sin respuesta o tiempo agotado | Revisar internet y reintentar. Las ventas en efectivo se guardan sin conexión. |
| P | Permiso: la sesión expiró, el perfil no tiene permiso o las reglas de seguridad lo rechazaron | Cerrar sesión y volver a entrar; revisar el permiso del perfil o el NIP del administrador. |
| C | Cuota: se alcanzó un límite de uso del servicio (Firebase o Mercado Pago) | Esperar unos minutos. Si se repite, revisar las cuotas del proyecto en Firebase o Mercado Pago. |
| D | Datos: el registro no existe, ya existe o tiene datos que el servidor no acepta | Revisar que el registro exista y sus datos. Recargar la página por si la lista estaba desactualizada. |
| X | Conflicto: otro dispositivo cambió el mismo dato al mismo tiempo | Reintentar: otro dispositivo cambió el mismo dato al mismo tiempo. |
| S | Servidor: error interno de Firebase, de las Cloud Functions o de Mercado Pago | Reintentar más tarde; revisar los logs de Cloud Functions o el estado de Mercado Pago. |
| N | Navegador: el dispositivo bloqueó la función (cámara, almacenamiento, portapapeles) | Dar permiso en el navegador (cámara, almacenamiento) o usar otro navegador. |
| E | Error de la aplicación no clasificado (revisar la consola con el código) | Revisar la consola del navegador con el código y reportarlo para corregirlo. |

## Operaciones

### GEN: General

Soporte: Pedir pasos exactos y hora. Revisar la consola del navegador (F12) buscando el código entre corchetes.

| Código | Qué falló |
|---|---|
| GEN-001 | Error inesperado de la aplicación (no atrapado por ninguna pantalla) |
| GEN-002 | Error inesperado al guardar o leer datos (operación sin código propio) |
| GEN-003 | No se pudieron cargar los datos del negocio al entrar con un perfil |

### SES: Sesión

Soporte: Confirmar correo y contraseña en Firebase Authentication; revisar si la cuenta está deshabilitada.

| Código | Qué falló |
|---|---|
| SES-001 | No se pudo iniciar sesión (correo o contraseña, o sin conexión) |
| SES-002 | No se pudo cerrar la sesión |
| SES-003 | No se pudo leer el plan de la cuenta (se usa el último conocido) |
| SES-004 | No se pudo limpiar o comprobar la copia local al cerrar sesión (se conserva) |
| SES-005 | No se pudo guardar la contraseña nueva o la aceptación de los términos |

### PER: Perfiles y NIP

Soporte: Revisar la función de NIP en los logs de Cloud Functions y que el perfil exista en users/{uid}/usuarios.

| Código | Qué falló |
|---|---|
| PER-001 | No se pudo validar la autorización con NIP |
| PER-002 | No se pudo actualizar el NIP |
| PER-003 | No se pudo crear el administrador principal |
| PER-004 | No se pudo crear el perfil |
| PER-005 | No se pudo actualizar el perfil |
| PER-006 | No se pudo eliminar el perfil |
| PER-007 | No se pudo cargar la lista de perfiles |
| PER-008 | No se pudo verificar el NIP |

### VEN: Ventas

Soporte: Revisar en Reportes si la venta quedó registrada antes de pedir que la repitan. El carrito se conserva.

| Código | Qué falló |
|---|---|
| VEN-001 | No se pudo comprobar el inventario antes de cobrar |
| VEN-002 | No se pudo confirmar la venta (el carrito se conserva) |
| VEN-003 | No se pudo registrar la devolución |
| VEN-004 | Una venta hecha sin conexión fue rechazada al sincronizar |

### CAJ: Caja

Soporte: Revisar users/{uid}/turnos y retiros. Un turno cerrado no se puede modificar (regla A-03).

| Código | Qué falló |
|---|---|
| CAJ-001 | No se pudo abrir la caja |
| CAJ-002 | No se pudo registrar el retiro |
| CAJ-003 | No se pudo anular el retiro |
| CAJ-004 | No se pudo cerrar la caja (corte) |

### CLI: Clientes y fiado

Soporte: Revisar users/{uid}/clientes y abonos. Eliminar exige saldo en cero y permiso con NIP.

| Código | Qué falló |
|---|---|
| CLI-001 | No se pudo registrar el cliente |
| CLI-002 | No se pudo actualizar el cliente |
| CLI-003 | No se pudo eliminar el cliente |
| CLI-004 | No se pudo registrar el abono |
| CLI-005 | No se pudo anular el abono |

### GAS: Gastos

Soporte: Revisar users/{uid}/gastos.

| Código | Qué falló |
|---|---|
| GAS-001 | No se pudo registrar el gasto |
| GAS-002 | No se pudo anular el gasto |

### PRD: Productos e inventario

Soporte: Revisar users/{uid}/productos y el permiso del perfil (crear, editar, precios, eliminar).

| Código | Qué falló |
|---|---|
| PRD-001 | No se pudieron crear los códigos de barras |
| PRD-002 | No se pudo registrar el producto |
| PRD-003 | No se pudo actualizar el producto |
| PRD-004 | No se pudo registrar la mercancía (entrada de stock) |
| PRD-005 | No se pudieron cargar los productos (importación) |
| PRD-006 | No se pudo eliminar el producto |
| PRD-007 | No se pudo registrar la baja de mercancía (merma) |

### PRV: Proveedores

Soporte: Revisar users/{uid}/proveedores y el permiso del perfil.

| Código | Qué falló |
|---|---|
| PRV-001 | No se pudo registrar el proveedor |
| PRV-002 | No se pudo actualizar el proveedor |
| PRV-003 | No se pudo eliminar el proveedor |
| PRV-004 | No se pudo marcar la visita del proveedor |
| PRV-005 | No se pudo programar la visita del proveedor |
| PRV-006 | No se pudo vincular el producto al proveedor |
| PRV-007 | No se pudo desvincular el producto del proveedor |
| PRV-008 | No se pudo crear la lista frecuente |
| PRV-009 | No se pudo actualizar la lista frecuente |
| PRV-010 | No se pudo eliminar la lista frecuente |

### PED: Pedidos

Soporte: Revisar users/{uid}/pedidos. Completar un pedido es atómico: si falla, no cambió nada.

| Código | Qué falló |
|---|---|
| PED-001 | No se pudo crear el pedido |
| PED-002 | No se pudo actualizar el pedido |
| PED-003 | No se pudo eliminar el pedido |
| PED-004 | No se pudo completar el pedido (no se modificó el pedido ni el stock) |

### REP: Reportes

Soporte: Revisar users/{uid}/totalesDiarios. Los últimos días siguen visibles con detalle.

| Código | Qué falló |
|---|---|
| REP-001 | No se pudieron leer los totales diarios del periodo |

### CFG: Configuración

Soporte: Solo un administrador con conexión cambia ajustes. Revisar users/{uid}/configuracion.

| Código | Qué falló |
|---|---|
| CFG-001 | No se pudo guardar un ajuste de venta |
| CFG-002 | No se pudo guardar la meta de ventas |
| CFG-003 | No se pudo guardar el tema o los colores |
| CFG-004 | No se pudieron activar, probar o quitar las notificaciones de este equipo |

### MP: Mercado Pago

Soporte: Buscar el uid del negocio en los logs de Cloud Functions (`firebase functions:log`, prefijo [mpRegistro]). Revisar la conexión OAuth en mpConexiones/{uid}.

| Código | Qué falló |
|---|---|
| MP-001 | La cuenta de Mercado Pago del negocio no está conectada |
| MP-002 | La operación requiere un administrador con NIP verificado |
| MP-003 | La conexión con Mercado Pago no está configurada en el servidor |
| MP-004 | Sin conexión con el servidor de cobros (Cloud Function) |
| MP-005 | No se pudo iniciar la conexión de la cuenta de Mercado Pago |
| MP-006 | No se pudo desconectar la cuenta de Mercado Pago |
| MP-007 | No se pudo activar el modo PDV de la terminal |
| MP-008 | No se pudo enviar el cobro a la terminal |
| MP-009 | No se pudo cancelar el cobro en la terminal |
| MP-010 | No se pudieron consultar las terminales de la cuenta |
| MP-011 | No se pudo registrar la terminal en SaikiTeck |
| MP-012 | No se pudo actualizar la terminal en SaikiTeck |
| MP-013 | No se pudo eliminar la terminal de SaikiTeck |
| MP-014 | El plan Básico no tiene activo el complemento de cobro con tarjeta (se activa en Panel SaikiTeck → Clientes) |
| MP-400 | Mercado Pago rechazó la solicitud por datos inválidos |
| MP-401 | Mercado Pago rechazó la autorización (hay que volver a conectar la cuenta) |
| MP-402 | La sesión de SaikiTeck expiró (volver a iniciar sesión) |
| MP-403 | La cuenta de Mercado Pago no tiene permiso para usar Point |
| MP-404 | La terminal o el cobro no existen en Mercado Pago |
| MP-409 | La terminal ya tiene un cobro pendiente |
| MP-410 | Conflicto en Mercado Pago |
| MP-422 | Mercado Pago no aceptó los datos del cobro |
| MP-500 | Error interno de Mercado Pago o del servidor de cobros |
| MP-999 | Respuesta inesperada de Mercado Pago |

### ESC: Escáner

Soporte: Permisos de cámara del navegador; usar HTTPS. Alternativa: lector físico o escribir la clave.

| Código | Qué falló |
|---|---|
| ESC-001 | Permiso de cámara denegado |
| ESC-002 | No se encontró ninguna cámara |
| ESC-003 | La cámara está ocupada por otra aplicación |
| ESC-004 | No se pudo abrir la cámara |

### PAQ: Paquetes de productos

Soporte: Revisar la función paquetesProductos en los logs de Cloud Functions.

| Código | Qué falló |
|---|---|
| PAQ-001 | No se pudo contactar al servidor de paquetes |
| PAQ-002 | No se pudo marcar el paquete como cargado |
| PAQ-003 | No se pudieron leer los paquetes de la cuenta |

### PNL y LIC: Panel SaikiTeck y licencias

Soporte: Revisar la función panelSaiTeck en los logs de Cloud Functions.

| Código | Qué falló |
|---|---|
| PNL-001 | No se pudo contactar al servidor del Panel SaikiTeck |
| PNL-002 | No se pudo enviar el correo para cambiar la contraseña |
| LIC-001 | No se pudo activar la licencia permanente |

### SYN: Sincronización

Soporte: Pedir recargar la página. Si se repite, revisar reglas de Firestore y cuotas del proyecto.

| Código | Qué falló |
|---|---|
| SYN-001 | No se pudo activar el modo sin conexión en este navegador |
| SYN-002 | Una escucha de datos en tiempo real se detuvo |
