// ============================================================
// Textos, precios y contacto de la página. Cambia aquí, no en main.js.
// ============================================================
const CONTACTO = window.SAIKITECK_CONTACTO = { whatsapp: '525627744203', whatsappVisible: '56 2774 4203', correo: 'saikiteck.contacto@gmail.com' };

// pestañas de la sección Reportes. movil: true usa img/NOMBRE-m.webp en el celular
const REPORTES = [
  { nombre: 'Comparar periodos', img: 'rep-comparar', movil: true, w: 1400, h: 894, alt: 'Ganancia neta de dos semanas comparada con las dos anteriores: ventas, ingresos, costo de lo vendido, gastos, mermas y la diferencia de cada renglón' },
  { nombre: 'Ventas', img: 'rep-ventas', w: 1400, h: 1522, alt: 'Reporte de la semana con ingresos, costos y ganancia en una gráfica de barras' },
  { nombre: 'Lo más vendido', img: 'rep-ranking', w: 1400, h: 710, alt: 'Ranking de productos con cantidad vendida y ganancia de cada uno' },
  { nombre: 'Sin movimiento', img: 'rep-sin-movimiento', movil: true, w: 1400, h: 1044, alt: 'Productos con existencias que no se vendieron en el periodo y el dinero detenido en cada uno' },
  { nombre: 'Compras', img: 'rep-compras', w: 1400, h: 551, alt: 'Reporte de compras a proveedores' },
  { nombre: 'Entradas y salidas', img: 'rep-flujo', w: 1400, h: 1495, alt: 'Reporte de entradas y salidas con el flujo neto' },
  { nombre: 'Resumen del día', img: 'rep-resumen', w: 1100, h: 1416, alt: 'Resumen del día con ventas, utilidad, efectivo esperado, fiado y productos por pedir' }
];

// precio, costo y existencia de ejemplo
const PRODUCTOS = [
  { id: 'leche',  nombre: 'Leche entera 1 L',   precio: 28, costo: 23, hay: 12, w: 360, h: 455 },
  { id: 'arroz',  nombre: 'Arroz 1 kg',         precio: 32, costo: 25, hay: 18, w: 360, h: 367 },
  { id: 'cafe',   nombre: 'Café soluble 100 g', precio: 79, costo: 61, hay: 7,  w: 360, h: 340 },
  { id: 'chiles', nombre: 'Chiles en lata',     precio: 19, costo: 14, hay: 24, w: 360, h: 291 },
  { id: 'aceite', nombre: 'Aceite 1 L',         precio: 45, costo: 37, hay: 9,  w: 327, h: 435 },
  { id: 'huevos', nombre: 'Huevo, 6 piezas',    precio: 24, costo: 18, hay: 15, w: 360, h: 165 }
];

const PLANES = {
  basico:   { nombre: 'Básico', precio: 169, periodo: 'al mes', img: 'plan-basico', texto: 'Ventas, caja, inventario, fiado y el tablero del día.', incluidos: 1, extra: 49, tarjeta: 89 },
  pro:      { nombre: 'Pro', precio: 379, periodo: 'al mes', img: 'plan-pro', texto: 'Todo lo del Básico, más tarjeta, proveedores, pedidos, reportes avanzados y auditoría.', incluidos: 3, extra: 49, tarjeta: 0 },
  licencia: { nombre: 'Licencia permanente', precio: 6990, periodo: 'una sola vez', img: 'licencia-permanente', texto: 'Todo lo del Pro sin mensualidades, con 500 productos cargados y el primer año de soporte y versiones nuevas.', incluidos: 5, extra: 490, tarjeta: 0, unico: true }
};
const PAQUETES = [
  { id: 'Arranque', nombre: '100 productos', precio: 125, img: 'paquete-arranque' },
  { id: 'Tienda', nombre: '250 productos', precio: 250, img: 'paquete-tienda' },
  { id: 'Completo', nombre: '500 productos', precio: 350, img: 'paquete-completo' }
];

// ------------------------------------------------------------
// TIENDA SAIKITECK. Sin "precio", el equipo se muestra como "Por cotizar".
// Para publicarlo agrega precio: 549 y modelo: 'Marca y modelo' (en cada opción si tiene opciones).
// "precio" es lo que ve el cliente, ya con tu ganancia.
// No escribas aquí tus costos: cualquiera puede leer este archivo.
// pronto: true lo muestra como próximo, sin precio ni botón de compra.
// Los planes, las USB y los paquetes toman su precio de PLANES y PAQUETES.
// ------------------------------------------------------------
const EQUIPO = [
  { id: 'lector', grupo: 'cobrar', nombre: 'Lector de códigos', img: 'escaner', texto: 'Conéctalo y empieza a escanear.', opciones: [
    { nombre: 'Con cable' }, { nombre: 'Inalámbrico' }] },
  { id: 'terminal', grupo: 'cobrar', nombre: 'Terminal de cobro', img: 'terminal', texto: 'SaikiTeck le manda el importe.' },
  { id: 'bascula', grupo: 'cobrar', nombre: 'Báscula', img: 'bascula', texto: 'Pesa y escribe los gramos en SaikiTeck.' },
  { id: 'impresora', grupo: 'cobrar', nombre: 'Impresora de tickets', img: 'impresora', texto: 'Estamos preparando la impresión desde SaikiTeck.', pronto: true },
  { id: 'celular', grupo: 'equipo', nombre: 'Celular', img: 'eq-celular', foto: true, texto: 'Cobra y escanea con la cámara.' },
  { id: 'tableta', grupo: 'equipo', nombre: 'Tableta', img: 'eq-tableta', foto: true, texto: 'La medida justa para el mostrador.' },
  { id: 'laptop', grupo: 'equipo', nombre: 'Laptop', img: 'eq-laptop', foto: true, texto: 'Para cobrar y revisar tus números.' },
  { id: 'pc', grupo: 'equipo', nombre: 'PC de escritorio', img: 'pc', texto: 'Mini PC con monitor. Teclado y mouse aparte.' }
];

const SI = '✓', NO = '—';
const TABLA = [
  ['Cobro con lector o cámara', SI, SI, SI], ['Venta por pieza y a granel', SI, SI, SI], ['Caja, corte, gastos y devoluciones', SI, SI, SI],
  ['Clientes y fiado', SI, SI, SI], ['Avisos de productos por agotarse', SI, SI, SI], ['Tablero del día, ventas y tickets', SI, SI, SI], ['Ganancia neta y comparación de ventas entre periodos', SI, SI, SI],
  ['Cobro con tarjeta (Mercado Pago Point)', '+$89 al mes', SI, SI], ['Proveedores, visitas y pedidos', NO, SI, SI], ['Gráficas, ranking, compras y resumen del día', NO, SI, SI], ['Productos sin movimiento', NO, SI, SI], ['Auditoría de movimientos', NO, SI, SI],
  ['Usuarios además del administrador', '1', '3', '5'], ['Usuario extra', '$49 al mes', '$49 al mes', '$490 único'], ['Paquete de 500 productos', '$350', '$350', 'Incluido'], ['Soporte y versiones nuevas', 'Siempre', 'Siempre', 'Primer año']
];

const FAQ = [
  ['¿Necesito comprar equipo?', 'No. SaikiTeck se abre en el celular, la tableta o la computadora que ya tienes, y puedes escanear con la cámara. Si quieres un lector o equipo nuevo, lo encuentras en la Tienda SaikiTeck.'],
  ['¿Puedo cobrar con tarjeta?', 'Sí. En Pro y en la licencia viene incluido, y en Básico lo agregas por $89 al mes. Funciona con una terminal Mercado Pago Point vinculada a tu propia cuenta.'],
  ['¿Tengo que capturar todos mis productos a mano?', 'No necesariamente. Con un paquete recibes una clave de un solo uso que carga cientos de productos comunes con su código de barras y precio sugerido. Los revisas y ajustas antes de cargarlos.'],
  ['¿Qué incluye la licencia permanente?', 'Pagas $6,990 una sola vez, con IVA incluido: todo el sistema, cobro con tarjeta, 5 usuarios además del administrador y el paquete de 500 productos. El primer año incluye soporte y versiones nuevas. Después puedes renovarlos por $650 al año, o no renovar y seguir usando la versión que tienes. Funciona mientras SaikiTeck esté en línea.'],
  ['¿Puedo cambiar de plan después?', 'Sí. Si regresas al Básico, tu información se conserva y los usuarios que excedan el plan quedan en pausa, no se borran.'],
  ['¿Quién puede ver la información de mi negocio?', 'Tú y las personas a las que les des acceso. Cada empleado entra con su NIP y solo ve las secciones que le permites. Por cómo funciona el sistema, el administrador de SaikiTeck tiene acceso técnico, y solo lo usa para darte soporte cuando lo pides, corregir fallas, atender un problema de seguridad o cumplir una orden de autoridad.']
];
