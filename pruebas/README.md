# Pruebas de integración de SaikiTeck

Prueban `firestore.rules` y los módulos reales del navegador (`public/js/modules`)
contra el **emulador de Firestore**, sin tocar la base de producción.

| Archivo | Qué prueba |
| --- | --- |
| `reglas.test.mjs` | Aislamiento entre cuentas, historial de solo agregar, permisos por NIP (claims), cortes de caja, contadores, devoluciones, ventas con importes negativos y clientes |
| `modulos.test.mjs` | Venta, reintento sin duplicar, existencias, devoluciones, corte de caja, fiado y abonos, códigos internos, venta sin conexión rechazada (A-02), cobro con tarjeta tras recargar (A-01), productos a granel antiguos (A-09) |
| `v15.test.mjs` | Correcciones de la V 1.5: hallazgos B-01 a B-06 y A-11 a A-15, límites de captura, granel agrupado y clave repetida; semana de siete días y detalles legibles de auditoría (V 1.7.7) |
| `v181.test.mjs` | Correcciones de la V 1.8.1 (auditoría de la V 1.8): redondeo, datos dañados, resúmenes, auditoría por periodo, ventas en dos partes, política de contenido, etiquetas y términos |
| `v19.test.mjs` | V 1.9: comparación entre periodos (día, semana, mes, año y rango), ganancia neta y productos sin movimiento |
| `escaner.test.mjs` | V 1.9.1: cámara abierta para varios productos, sin repetir el que sigue a la vista |
| `inventario.test.mjs` | V 1.9.2: vender sin llevar inventario. Existencias congeladas, mismos números de dinero, reactivar con lo anterior o en ceros, interrupciones y otros equipos |
| `acceso.test.mjs` | Prueba gratis y periodo pagado (V 1.8): cuándo se bloquea una cuenta, pagos a tiempo, tardíos y anulados, cuentas anteriores sin vencimiento, licencia y reglas de una cuenta vencida |
| `panel.test.mjs` | Panel SaikiTeck (V 1.7): clientes, pagos, plan, claves de licencia, solicitudes de la página de ventas y reglas de esas colecciones |
| `sincronizacion.test.mjs` | Sincronización incremental (costos): primera lectura completa, después caché + solo cambios, escrituras locales al instante, borrados de otro dispositivo por su marca en `eliminados`, reglas de las marcas y vuelta a lectura completa si el caché perdió datos |
| `entorno.mjs` | Prepara Node para cargar los módulos del navegador y los conecta al emulador |

## Cómo correrlas

Requisitos: Node 22 y Java 11–21 (el emulador de Firestore es Java; firebase-tools 13 lo descarga solo).

```bash
cd functions && npm install   # panel.test.mjs usa las funciones reales
cd ../pruebas
npm install
npm test
```

`npm test` levanta el emulador, corre todas las suites y lo apaga. Las pruebas de
las Cloud Functions siguen en `functions/` (`cd functions && npm test`).

`npm run revisar` pasa ESLint sobre la app, las functions y las pruebas (`eslint.config.mjs`).
