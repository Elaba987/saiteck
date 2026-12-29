// pedidos.js - Módulo para gestión de listas de pedidos a proveedores

import { StorageManager, STORAGE_KEYS } from './storage.js';
import { VENTANA_COMPRAS_DIAS, inicioDeVentanaISO } from './historial.js';
import { filtrarPorPeriodo, tituloPeriodo } from './fechasUtil.js';
import { descargarArchivoTexto, descargarCSV } from './descargas.js';
import {
    leerNumero, leerClave, redondearMoneda, redondearCantidad, cantidadValida,
    errorNegocio, resultadoError, sinDuplicar, exigirAutorizacion, aCSV
} from './util.js';

/** Qué hacer con el costo del producto al recibir un pedido (F-05) */
export const MODOS_COSTO = ['no', 'ultimo', 'promedio'];

export class PedidosManager {
    constructor() {
        this.pedidos = [];
        this.unsubscribe = null;
        this._auditoria        = null;
        this._productosManager = null; // para resolver el id y tipo de cada producto
        this._enCurso          = new Set();
    }

    setAuditoriaManager(mgr) { this._auditoria = mgr; }
    setProductosManager(mgr) { this._productosManager = mgr; }

    /**
     * Escucha los pedidos: TODOS los pendientes y solo las compras recibidas en
     * el último año (no todo el historial). La promesa se cumple con la
     * primera carga.
     */
    iniciarEscucha(callback) {
        let pendientes = [], recibidos = [];
        const clavePendientes = 'pedidos:pendientes', claveRecibidos = `pedidos:recibidos${VENTANA_COMPRAS_DIAS}`;
        const grupo = { nombre: 'pedidos', claves: [clavePendientes, claveRecibidos] };   // B-06: una sola lectura de cambios
        const combinar = () => {
            const porId = new Map();
            for (const p of [...recibidos, ...pendientes]) porId.set(p.id, p);
            this.pedidos = [...porId.values()].sort((a, b) =>
                new Date(b.fechaCompletado || b.fechaCreacion || 0) - new Date(a.fechaCompletado || a.fechaCreacion || 0));
            if (callback) callback(this.pedidos);
        };
        const alPend = StorageManager.escuchar(STORAGE_KEYS.PEDIDOS, (lista) => { pendientes = lista; combinar(); },
            { donde: [['completado', '==', false]], orden: null, incremental: clavePendientes, borrables: true, grupo });
        const alRecib = StorageManager.escuchar(STORAGE_KEYS.PEDIDOS, (lista) => { recibidos = lista; combinar(); },
            { donde: [['fechaCompletado', '>=', inicioDeVentanaISO(new Date(), VENTANA_COMPRAS_DIAS)]],
              orden: ['fechaCompletado', 'desc'], incremental: claveRecibidos, borrables: true, grupo });
        this.unsubscribe = () => { alPend.detener(); alRecib.detener(); };
        return Promise.all([alPend.primera, alRecib.primera]).then(() => this.pedidos);
    }

    detenerEscucha() {
        if (this.unsubscribe) {
            this.unsubscribe();
        }
    }

    obtenerTodos() {
        return this.pedidos;
    }

    obtenerPorId(id) {
        return this.pedidos.find(p => p.id === id);
    }

    obtenerPorProveedor(proveedorId) {
        return this.pedidos.filter(p => p.proveedorId === proveedorId && !p.completado);
    }

    obtenerCompletados() {
        return this.pedidos.filter(p => p.completado);
    }

    obtenerPendientes() {
        return this.pedidos.filter(p => !p.completado);
    }

    // ═══════════════════════════════════════════════════════════════
    // DETECCIÓN DE PEDIDOS DUPLICADOS
    //
    // Un pedido se considera "idéntico" a otro cuando, para el mismo
    // proveedor, tiene exactamente el mismo conjunto de productos con
    // exactamente las mismas cantidades (el orden y el precio no
    // importan para esta comparación). Solo se compara contra pedidos
    // PENDIENTES: un pedido ya completado (histórico de compras) no
    // debe bloquear que se vuelva a pedir lo mismo en el futuro.
    // ═══════════════════════════════════════════════════════════════

    /** Compara dos listas de items por clave+cantidad, ignorando orden y precio */
    _itemsSonIguales(itemsA = [], itemsB = []) {
        if (itemsA.length !== itemsB.length) return false;
        const normalizar = (items) => items
            .map(i => `${Number(i.productoClave)}:${Number(i.cantidad)}`)
            .sort();
        const a = normalizar(itemsA);
        const b = normalizar(itemsB);
        return a.every((v, idx) => v === b[idx]);
    }

    /** ¿Existe ya un pedido PENDIENTE con exactamente los mismos productos/cantidades? */
    _existePedidoIdenticoPendiente(proveedorId, items, excluirPedidoId = null) {
        return this.pedidos.some(p =>
            p.proveedorId === proveedorId &&
            !p.completado &&
            p.id !== excluirPedidoId &&
            this._itemsSonIguales(p.items, items)
        );
    }

    /**
     * Valida y normaliza los productos de un pedido. Las filas con cantidad
     * vacía o 0 se omiten; cualquier otro valor inválido rechaza la operación
     * completa (nunca se guarda NaN ni una cantidad negativa o truncada).
     */
    _prepararItems(items = []) {
        const preparados = [];
        for (const item of items) {
            const texto = String(item.cantidad ?? '').trim();
            if (texto === '' || Number(texto) === 0) continue;

            const nombre   = item.productoNombre || `clave ${item.productoClave}`;
            const clave    = leerClave(item.productoClave);
            if (clave === null) throw errorNegocio(`Clave inválida en "${nombre}"`);

            const producto = this._productosManager?.obtenerPorReferencia(
                { productoId: item.productoId, productoClave: clave });
            const cantidad = leerNumero(item.cantidad);
            const esGranel = Boolean(producto?.esGranel);
            if (!cantidadValida(cantidad, esGranel)) {
                throw errorNegocio(esGranel
                    ? `La cantidad de "${nombre}" debe ser mayor a 0`
                    : `La cantidad de "${nombre}" debe ser un número entero mayor a 0`);
            }

            const precio = leerNumero(item.precioCompra);
            if (!(precio >= 0)) throw errorNegocio(`El precio de compra de "${nombre}" no es válido`);

            preparados.push({
                productoId:     item.productoId || producto?.id || null,
                productoClave:  clave,
                productoNombre: item.productoNombre,
                cantidad:       redondearCantidad(cantidad),
                precioCompra:   precio,
                subtotal:       redondearMoneda(precio * cantidad)
            });
        }
        if (preparados.length === 0) {
            throw errorNegocio('El pedido debe tener al menos un producto con cantidad mayor a 0');
        }
        return preparados;
    }

    // A-12: un pedido que se crea mientras otro equipo borra uno de sus productos.
    // El pedido comprueba que el producto exista y lo «toca» (updatedAt) en la
    // misma transacción; productos.eliminar nota el cambio y vuelve a revisar.
    async _leerProductosDelPedido(tx, items) {
        const ids = [...new Set(items.map(i => i.productoId).filter(Boolean))];
        const refs = ids.map(id => StorageManager.getDocRef(STORAGE_KEYS.PRODUCTOS, id));
        const snaps = await Promise.all(refs.map(r => tx.get(r)));
        snaps.forEach((s, i) => {
            if (s.exists) return;
            const nombre = items.find(x => x.productoId === ids[i])?.productoNombre;
            throw errorNegocio(`"${nombre || 'Un producto'}" ya no existe en tu inventario. Quítalo del pedido.`);
        });
        return refs;
    }

    _tocarProductos(tx, refs) {
        refs.forEach(ref => tx.update(ref, { updatedAt: StorageManager.marcaServidor() }));
    }

    async crearPedido(proveedorId, proveedorNombre, items = []) {
        const denegado = await exigirAutorizacion('gestionarPedidos', 'crear pedidos');
        if (denegado) return denegado;
        return sinDuplicar(this._enCurso, `crear:${proveedorId}`, async () => {
            try {
                const itemsValidos = this._prepararItems(items);

                if (this._existePedidoIdenticoPendiente(proveedorId, itemsValidos)) {
                    throw errorNegocio('Ya existe un pedido pendiente con exactamente los mismos productos y cantidades para este proveedor.');
                }

                const nuevoPedido = {
                    proveedorId,
                    proveedorNombre,
                    items:         itemsValidos,
                    completado:    false,
                    fechaCreacion: new Date().toISOString(),
                    total:         this.calcularTotal(itemsValidos)
                };

                const ref          = StorageManager.getDocRef(STORAGE_KEYS.PEDIDOS);
                const proveedorRef = StorageManager.getDocRef(STORAGE_KEYS.PROVEEDORES, proveedorId);
                await StorageManager.runTransaction(async tx => {
                    const proveedor = await tx.get(proveedorRef);
                    if (!proveedor.exists) throw errorNegocio('El proveedor ya no existe');
                    const productos = await this._leerProductosDelPedido(tx, itemsValidos);
                    tx.set(ref, {
                        ...nuevoPedido,
                        createdAt: StorageManager.marcaServidor(),
                        updatedAt: StorageManager.marcaServidor()
                    });
                    // Tocar al proveedor hace que una eliminación simultánea se
                    // repita y detecte este pedido (ver proveedores.eliminar).
                    tx.update(proveedorRef, { ultimoPedidoEn: StorageManager.marcaServidor() });
                    this._tocarProductos(tx, productos);

                    // ── Auditoría: dentro de la MISMA transacción (K-06) ──
                    this._auditoria?.registrarEn(tx, 'PEDIDO_CREAR', {
                        proveedor: proveedorNombre,
                        productos: nuevoPedido.items.length,
                        total:     `$${nuevoPedido.total.toFixed(2)}`
                    });
                });

                return { success: true, pedido: { ...nuevoPedido, id: ref.id } };
            } catch (error) {
                return resultadoError(error, 'Error al crear pedido', 'PED-001');
            }
        });
    }

    /**
     * Sobrescribe los items de un pedido PENDIENTE ("editar pedido" antes de
     * que llegue el proveedor). El estado se vuelve a comprobar en el servidor:
     * un dispositivo desactualizado no puede reescribir un pedido ya recibido.
     *
     * @param {Array|null} itemsAlAbrir items del pedido cuando se abrió el
     *   formulario; si en el servidor ya son otros, se rechaza.
     */
    async actualizarItemsPedido(pedidoId, itemsCatalogo = [], itemsAlAbrir = null) {
        const pedido = this.obtenerPorId(pedidoId);
        if (!pedido) return { success: false, message: 'Pedido no encontrado' };
        if (pedido.completado) return { success: false, message: 'No se pueden modificar pedidos completados' };
        const denegado = await exigirAutorizacion('gestionarPedidos', 'editar pedidos');
        if (denegado) return denegado;

        return sinDuplicar(this._enCurso, `pedido:${pedidoId}`, async () => {
            try {
                const items = this._prepararItems(itemsCatalogo);

                // ── No permitir dejar el pedido idéntico a otro pedido pendiente ──
                if (this._existePedidoIdenticoPendiente(pedido.proveedorId, items, pedidoId)) {
                    throw errorNegocio('Ya existe otro pedido pendiente con exactamente los mismos productos y cantidades.');
                }

                const total = this.calcularTotal(items);
                const ref   = StorageManager.getDocRef(STORAGE_KEYS.PEDIDOS, pedidoId);

                await StorageManager.runTransaction(async tx => {
                    const snap = await tx.get(ref);
                    if (!snap.exists) throw errorNegocio('El pedido ya no existe');
                    if (snap.data().completado) throw errorNegocio('El pedido ya fue recibido; no se puede modificar');
                    if (itemsAlAbrir && !this._mismoContenido(snap.data().items, itemsAlAbrir)) {
                        throw errorNegocio('El pedido cambió mientras lo editabas. Ciérralo y vuelve a abrirlo.');
                    }
                    // Solo importan los productos que se AGREGAN: los que ya estaban impiden borrar el producto
                    const previos = new Set((snap.data().items || []).map(i => i.productoId));
                    const productos = await this._leerProductosDelPedido(tx, items.filter(i => !previos.has(i.productoId)));
                    tx.update(ref, {
                        items, total,
                        fechaModificacion: new Date().toISOString(),
                        updatedAt:         StorageManager.marcaServidor()
                    });
                    this._tocarProductos(tx, productos);
                    this._auditoria?.registrarEn(tx, 'PEDIDO_EDITAR', {
                        proveedor: pedido.proveedorNombre,
                        productos: items.length,
                        total:     `$${total.toFixed(2)}`
                    });
                });
                return { success: true, items, total };
            } catch (error) {
                return resultadoError(error, 'Error al actualizar el pedido', 'PED-002');
            }
        });
    }

    /** Mismas líneas (clave, cantidad y precio), sin importar el orden */
    _mismoContenido(itemsA = [], itemsB = []) {
        const firma = items => (items || [])
            .map(i => `${Number(i.productoClave)}:${Number(i.cantidad)}:${Number(i.precioCompra)}`)
            .sort()
            .join('|');
        return firma(itemsA) === firma(itemsB);
    }

    async eliminarPedido(pedidoId) {
        const pedido = this.obtenerPorId(pedidoId);
        if (!pedido) {
            return { success: false, message: 'Pedido no encontrado' };
        }

        if (pedido.completado) {
            return { success: false, message: 'No se pueden eliminar pedidos completados. Están guardados en reportes.' };
        }
        const denegado = await exigirAutorizacion('gestionarPedidos', 'eliminar pedidos');
        if (denegado) return denegado;

        return sinDuplicar(this._enCurso, `pedido:${pedidoId}`, async () => {
            try {
                const ref = StorageManager.getDocRef(STORAGE_KEYS.PEDIDOS, pedidoId);
                await StorageManager.runTransaction(async tx => {
                    const snap = await tx.get(ref);
                    if (!snap.exists) throw errorNegocio('El pedido ya había sido eliminado');
                    if (snap.data().completado) {
                        throw errorNegocio('No se pueden eliminar pedidos completados. Están guardados en reportes.');
                    }
                    tx.delete(ref);
                    StorageManager.marcarEliminado(tx, STORAGE_KEYS.PEDIDOS, pedidoId);
                    this._auditoria?.registrarEn(tx, 'PEDIDO_ELIMINAR', {
                        proveedor: pedido.proveedorNombre,
                        productos: pedido.items.length
                    });
                });
                return { success: true, message: 'Pedido eliminado' };
            } catch (error) {
                return resultadoError(error, 'Error al eliminar pedido', 'PED-003');
            }
        });
    }

    async duplicarPedido(pedidoId) {
        const pedido = this.obtenerPorId(pedidoId);
        if (!pedido) {
            return { success: false, message: 'Pedido no encontrado' };
        }

        return await this.crearPedido(
            pedido.proveedorId,
            pedido.proveedorNombre,
            pedido.items
        );
    }

    calcularTotal(items) {
        return redondearMoneda(items.reduce((sum, item) =>
            sum + redondearMoneda(Number(item.precioCompra) * Number(item.cantidad)), 0));
    }

    // ═══════════════════════════════════════════════════════════════
    // RECEPCIÓN DE PEDIDO (checklist)
    //
    // Lógica de precios:
    // El precio de compra que se ajusta al recibir (porque llegó distinto
    // a como se pidió) queda SIEMPRE registrado dentro de este pedido
    // (itemsFinales[].precioCompra): el Historial y el Reporte de Compras
    // usan ese valor para ESTE pedido.
    //
    // El costo del producto en Productos (el que usa la ganancia de las
    // ventas futuras) NO cambia solo. Al recibir se pregunta (F-05) y hay
    // tres respuestas: no actualizar, usar el ÚLTIMO costo, o PROMEDIAR
    // el costo con lo que ya había en existencia. Las ventas ya hechas
    // conservan el costo que tenían (se congela en cada venta).
    //
    // El cierre del pedido, la suma de stock y el cambio de costo se guardan
    // en UNA sola transacción: o se aplican todos o ninguno, y un pedido no
    // puede recibirse dos veces (ni desde dos dispositivos).
    // ═══════════════════════════════════════════════════════════════

    /**
     * Relaciona cada fila del checklist con una línea del pedido guardado.
     * Toda fila y toda línea deben corresponder; si no, el pedido cambió.
     */
    _emparejarRecepcion(originales, filas) {
        const libres = [...originales];
        const pares  = filas.map(fila => {
            const i = libres.findIndex(o => (fila.productoId && o.productoId)
                ? o.productoId === fila.productoId
                : Number(o.productoClave) === Number(fila.productoClave));
            if (i < 0) return null;
            return { fila, original: libres.splice(i, 1)[0] };
        });
        if (pares.includes(null) || libres.length > 0) {
            throw errorNegocio('El pedido cambió mientras lo recibías. Cierra la ventana y vuelve a abrirlo.');
        }
        return pares;
    }

    /** Id del producto al que apunta una línea; null si no puede saberse con certeza */
    async _idDeProducto(linea) {
        if (linea.productoId) return linea.productoId;
        // Pedidos antiguos sin productoId: solo si la clave identifica a UN producto
        const coincidencias = await StorageManager.queryWhere(
            STORAGE_KEYS.PRODUCTOS, 'clave', Number(linea.productoClave));
        return coincidencias.length === 1 ? coincidencias[0].id : null;
    }

    /**
     * @param {string} pedidoId
     * @param {Array|null} itemsRecibidos - checklist COMPLETO (todas las filas):
     *        [{ productoId?, productoClave, productoNombre, cantidad, precioCompra, recibido }]
     *        Si es null, se asume que TODO el pedido llegó tal cual fue creado.
     */
    /**
     * Productos cuyo precio de compra recibido difiere del costo que tienen en
     * Productos. La app lo usa para preguntar si se actualiza el costo.
     * @param {string} pedidoId
     * @param {Array|null} filas  checklist de recepción (null = todo recibido tal cual)
     * @returns {Array<{productoId, nombre, costoActual, precioRecibido}>}
     */
    obtenerDiferenciasCosto(pedidoId, filas = null) {
        const pedido = this.obtenerPorId(pedidoId);
        if (!pedido || !this._productosManager) return [];
        const base = filas || (pedido.items || []).map(i => ({ ...i, recibido: true }));
        const vistos = new Set();
        const diferencias = [];
        for (const fila of base) {
            if (!fila.recibido) continue;
            const producto = this._productosManager.obtenerPorReferencia(
                { productoId: fila.productoId, productoClave: fila.productoClave });
            const precio = leerNumero(fila.precioCompra);
            if (!producto || !(precio >= 0) || vistos.has(producto.id)) continue;
            const costoActual = Number(producto.precioCompra) || 0;
            if (Math.abs(precio - costoActual) >= 0.005) {
                vistos.add(producto.id);
                diferencias.push({
                    productoId: producto.id, nombre: producto.nombre,
                    esGranel: Boolean(producto.esGranel),
                    costoActual: redondearMoneda(costoActual), precioRecibido: redondearMoneda(precio)
                });
            }
        }
        return diferencias;
    }

    /**
     * @param {string} pedidoId
     * @param {Array|null} itemsRecibidos  checklist (null = todo recibido tal cual)
     * @param {{actualizarCosto?: 'no'|'ultimo'|'promedio'}} [opciones]
     */
    async completarPedido(pedidoId, itemsRecibidos = null, { actualizarCosto = 'no' } = {}) {
        const pedido = this.obtenerPorId(pedidoId);
        if (!pedido) {
            return { success: false, message: 'Pedido no encontrado' };
        }
        if (pedido.completado) {
            return { success: false, message: 'Este pedido ya está completado' };
        }
        if (!MODOS_COSTO.includes(actualizarCosto)) {
            return { success: false, message: 'Opción de costo no válida' };
        }

        // Cierra el pedido, suma existencias y puede cambiar costos: exige el NIP
        const denegado = await exigirAutorizacion('recibirMercancia', 'recibir pedidos');
        if (denegado) return denegado;

        return sinDuplicar(this._enCurso, `pedido:${pedidoId}`, async () => {
            try {
                const ref = StorageManager.getDocRef(STORAGE_KEYS.PEDIDOS, pedidoId);
                const resultado = await StorageManager.runTransaction(
                    tx => this._recibirEnTransaccion(tx, ref, itemsRecibidos, actualizarCosto));

                const { actual, cierre, productosNoActualizados, costosActualizados } = resultado;

                return {
                    success: true,
                    pedido: { ...actual, ...cierre, id: pedidoId },
                    productosNoActualizados,
                    costosActualizados
                };
            } catch (error) {
                return resultadoError(error, 'Error al completar pedido. No se modificó el pedido ni el stock', 'PED-004');
            }
        });
    }

    async _recibirEnTransaccion(tx, ref, itemsRecibidos, modoCosto = 'no') {
        const snap = await tx.get(ref);
        if (!snap.exists) throw errorNegocio('El pedido ya no existe');
        const actual = snap.data();
        if (actual.completado) throw errorNegocio('Este pedido ya está completado');

        const originales = actual.items || [];
        const filas = itemsRecibidos || originales.map(i => ({ ...i, recibido: true }));
        const recibidos = this._emparejarRecepcion(originales, filas).filter(p => p.fila.recibido);
        if (recibidos.length === 0) {
            throw errorNegocio('Debes marcar al menos un producto como recibido');
        }

        // ── 1) Lecturas ──
        const productos = new Map(); // id → datos (o null si ya no existe)
        for (const par of recibidos) {
            par.productoId = await this._idDeProducto(par.original);
            if (par.productoId && !productos.has(par.productoId)) {
                const pSnap = await tx.get(
                    StorageManager.getDocRef(STORAGE_KEYS.PRODUCTOS, par.productoId));
                productos.set(par.productoId, pSnap.exists ? pSnap.data() : null);
            }
        }

        const conInventario = await StorageManager.llevaInventarioEn(tx);

        // ── 2) Validaciones y cálculo ──
        const incrementos = new Map();
        const importes    = new Map();   // id → { cantidad, importe } recibido en este pedido
        const productosNoActualizados = [];
        let hayDiferencias = recibidos.length < originales.length;

        const itemsFinales = recibidos.map(({ fila, original, productoId }) => {
            const producto = productoId ? productos.get(productoId) : null;
            const nombre   = original.productoNombre;
            const cantidad = leerNumero(fila.cantidad);
            const permiteDecimales = producto
                ? Boolean(producto.esGranel)
                : !Number.isInteger(Number(original.cantidad));
            if (!cantidadValida(cantidad, permiteDecimales)) {
                throw errorNegocio(
                    `Cantidad recibida no válida en "${nombre}". Si no llegó, desmárcalo.`);
            }
            const precio = leerNumero(fila.precioCompra);
            if (!(precio >= 0)) throw errorNegocio(`Precio no válido en "${nombre}"`);

            if (producto) {
                incrementos.set(productoId, (incrementos.get(productoId) || 0) + cantidad);
                const acum = importes.get(productoId) || { cantidad: 0, importe: 0 };
                acum.cantidad += cantidad;
                acum.importe  += cantidad * precio;
                importes.set(productoId, acum);
            } else {
                productosNoActualizados.push(nombre);
            }
            if (cantidad < Number(original.cantidad)) hayDiferencias = true;

            return {
                productoId:     producto ? productoId : (original.productoId || null),
                productoClave:  original.productoClave,
                productoNombre: nombre,
                cantidad:       redondearCantidad(cantidad),
                precioCompra:   precio,
                subtotal:       redondearMoneda(precio * cantidad)
            };
        });

        // ── 3) Escrituras ──
        const costosActualizados = [];
        for (const [productoId, incremento] of incrementos) {
            const datos = productos.get(productoId);
            const stock = Number(datos.stock) || 0;
            const cambio = conInventario ? { stock: redondearCantidad(stock + incremento) } : {};

            if (modoCosto !== 'no') {
                const { cantidad, importe } = importes.get(productoId);
                const costoAntes = Number(datos.precioCompra) || 0;
                // Promedio ponderado con lo que había en existencia (un stock negativo no pesa)
                // Sin inventario no hay con qué promediar: queda el costo de este pedido
                const existencia = conInventario ? Math.max(0, stock) : 0;
                const costoNuevo = redondearMoneda(modoCosto === 'ultimo'
                    ? importe / cantidad
                    : (existencia * costoAntes + importe) / (existencia + cantidad));
                if (Math.abs(costoNuevo - costoAntes) >= 0.005) {
                    cambio.precioCompra = costoNuevo;
                    costosActualizados.push({ nombre: datos.nombre, antes: redondearMoneda(costoAntes), despues: costoNuevo });
                    this._auditoria?.registrarEn(tx, 'PRODUCTO_EDITAR_PRECIO', {
                        clave: datos.clave, nombre: datos.nombre,
                        origen: `Recepción de pedido (${modoCosto === 'ultimo' ? 'último costo' : 'costo promedio'})`,
                        precioCompraAntes:   `$${costoAntes.toFixed(2)}`,
                        precioCompraDespues: `$${costoNuevo.toFixed(2)}`
                    });
                }
            }
            if (Object.keys(cambio).length === 0) continue;
            cambio.updatedAt = StorageManager.marcaServidor();
            tx.update(StorageManager.getDocRef(STORAGE_KEYS.PRODUCTOS, productoId), cambio);
        }

        const cierre = {
            items:           itemsFinales,
            total:           this.calcularTotal(itemsFinales),
            completado:      true,
            fechaCompletado: new Date().toISOString(),
            // Lo que se pidió se conserva junto a lo que realmente llegó
            itemsOriginales: originales,
            totalOriginal:   actual.total ?? this.calcularTotal(originales),
            stockNoAplicado: productosNoActualizados,
            costosActualizados
        };
        tx.update(ref, { ...cierre, updatedAt: StorageManager.marcaServidor() });

        // ── Auditoría: dentro de la MISMA transacción que el cierre y el stock (K-06) ──
        const stockSumado = [...incrementos].map(([id, inc]) =>
            `${productos.get(id).nombre} +${redondearCantidad(inc)}`).join(', ');
        this._auditoria?.registrarEn(tx, 'PEDIDO_COMPLETAR', {
            proveedor:          actual.proveedorNombre,
            productosRecibidos: cierre.items.length,
            productosPedidos:   originales.length,
            recepcionParcial:   hayDiferencias ? 'Sí' : 'No',
            ...(conInventario && { stockSumado: stockSumado || '-' }),
            sinActualizarStock: productosNoActualizados.join(', ') || '-',
            costosActualizados: costosActualizados.map(c => `${c.nombre} $${c.antes.toFixed(2)}→$${c.despues.toFixed(2)}`).join(', ') || '-',
            total:              `$${cierre.total.toFixed(2)}`
        });

        return { actual, cierre, productosNoActualizados, costosActualizados, esParcial: hayDiferencias };
    }

    // ═══════════════════════════════════════════════════════════════
    // PEDIDO DESDE CATÁLOGO / LISTA FRECUENTE
    // itemsCatalogo debe venir ya resuelto (nombre/precio en vivo desde
    // ProductosManager) — se construye en app.js.
    // ═══════════════════════════════════════════════════════════════

    async crearPedidoDesdeCatalogo(proveedor, itemsCatalogo = []) {
        const resultado = await this.crearPedido(proveedor.id, proveedor.nombre, itemsCatalogo);

        if (resultado.success) {
            this._auditoria?.registrar('PEDIDO_DESDE_CATALOGO', {
                proveedor: proveedor.nombre,
                productos: resultado.pedido.items.length,
                total:     `$${resultado.pedido.total.toFixed(2)}`
            });
        }

        return resultado;
    }

    // ═══════════════════════════════════════════════════════════════
    // HISTORIAL DE COMPRAS POR PROVEEDOR
    // ═══════════════════════════════════════════════════════════════

    obtenerHistorialComprasPorProveedor(proveedorId) {
        return this.pedidos
            .filter(p => p.proveedorId === proveedorId && p.completado)
            .sort((a, b) =>
                new Date(b.fechaCompletado || b.fechaCreacion) - new Date(a.fechaCompletado || a.fechaCreacion)
            );
    }

    calcularTotalGastadoConProveedor(proveedorId) {
        return this.obtenerHistorialComprasPorProveedor(proveedorId)
            .reduce((sum, p) => sum + p.total, 0);
    }

    // ═══════════════════════════════════════════════════════════════
    // REPORTES DE COMPRAS
    // Siempre lee this.pedidos (mantenido en vivo por iniciarEscucha),
    // así que refleja de inmediato cualquier pedido recién completado.
    // ═══════════════════════════════════════════════════════════════

    generarReporteCompras(tipo, parametros = {}, proveedorId = null) {
        let base = this.obtenerCompletados();
        if (proveedorId) base = base.filter(p => p.proveedorId === proveedorId);

        const filtrados = filtrarPorPeriodo(
            base,
            tipo,
            parametros,
            (p) => p.fechaCompletado || p.fechaCreacion
        );

        const totalCompras       = redondearMoneda(filtrados.reduce((sum, p) => sum + p.total, 0));
        const cantidadProductos  = redondearCantidad(filtrados.reduce(
            (sum, p) => sum + p.items.reduce((s, i) => s + Number(i.cantidad), 0), 0));
        const nombreProveedor    = proveedorId ? (filtrados[0]?.proveedorNombre || '') : null;

        return {
            titulo: nombreProveedor
                ? `Compras a ${nombreProveedor} — ${tituloPeriodo(tipo, parametros)}`
                : `Compras a Proveedores — ${tituloPeriodo(tipo, parametros)}`,
            pedidos:          filtrados,
            cantidadPedidos:  filtrados.length,
            cantidadProductos,
            totalCompras
        };
    }

    generarTextoReporteCompras(reporte) {
        return `======= REPORTE DE COMPRAS A PROVEEDORES =======
${reporte.titulo}
Generado: ${new Date().toLocaleString()}
================================================

${reporte.pedidos.map((p, i) => {
    const fecha = new Date(p.fechaCompletado || p.fechaCreacion);
    return `Pedido #${i + 1}
Proveedor: ${p.proveedorNombre}
Fecha: ${fecha.toLocaleDateString()} ${fecha.toLocaleTimeString()}
Productos:
${p.items.map(item =>
`  - ${item.productoNombre} (Clave: ${item.productoClave})  ${item.cantidad} x $${item.precioCompra.toFixed(2)} = $${item.subtotal.toFixed(2)}`
).join('\n')}
Total del pedido: $${p.total.toFixed(2)}
------------------------------------------------`;
}).join('\n\n')}

================================================
RESUMEN
Pedidos incluidos: ${reporte.cantidadPedidos}
Productos comprados (unidades): ${reporte.cantidadProductos}
TOTAL GASTADO: $${reporte.totalCompras.toFixed(2)}
================================================
`;
    }

    /** Una fila por producto de cada pedido recibido (F-04) */
    generarCSVCompras(reporte) {
        const encabezados = ['Fecha', 'Hora', 'Proveedor', 'Clave', 'Producto', 'Cantidad',
            'Costo unitario', 'Importe'];
        const filas = [];
        const ordenados = [...reporte.pedidos].sort((a, b) =>
            new Date(a.fechaCompletado || a.fechaCreacion) - new Date(b.fechaCompletado || b.fechaCreacion));
        for (const pedido of ordenados) {
            const f = new Date(pedido.fechaCompletado || pedido.fechaCreacion);
            const fecha = `${f.getFullYear()}-${String(f.getMonth() + 1).padStart(2, '0')}-${String(f.getDate()).padStart(2, '0')}`;
            const hora  = `${String(f.getHours()).padStart(2, '0')}:${String(f.getMinutes()).padStart(2, '0')}`;
            for (const item of pedido.items || []) {
                filas.push([
                    fecha, hora, pedido.proveedorNombre, String(item.productoClave ?? ''), item.productoNombre,
                    Number(item.cantidad) || 0, Number(item.precioCompra) || 0, Number(item.subtotal) || 0
                ]);
            }
        }
        return aCSV(encabezados, filas);
    }

    /** @param {'txt'|'csv'} [formato] */
    descargarReporteCompras(reporte, formato = 'txt') {
        const fecha  = new Date();
        const csv    = formato === 'csv';
        if (csv) {
            const aaaammdd = `${fecha.getFullYear()}-${String(fecha.getMonth() + 1).padStart(2, '0')}-${String(fecha.getDate()).padStart(2, '0')}`;
            descargarCSV(this.generarCSVCompras(reporte), `COMPRAS_${aaaammdd}.csv`);
        } else {
            const nombreArchivo = `REPORTE_COMPRAS_${fecha.getDate()}-${fecha.getMonth()+1}-${fecha.getFullYear()}.txt`;
            descargarArchivoTexto(this.generarTextoReporteCompras(reporte), nombreArchivo);
        }

        this._auditoria?.registrar('PEDIDO_REPORTE_EXPORTADO', {
            titulo:  reporte.titulo,
            formato: csv ? 'CSV' : 'TXT',
            pedidos: reporte.cantidadPedidos,
            total:   `$${reporte.totalCompras.toFixed(2)}`
        });
    }

    // ═══════════════════════════════════════════════════════════════
    // TICKET INDIVIDUAL DE PEDIDO
    // ═══════════════════════════════════════════════════════════════

    generarTicketPedido(pedido) {
        const fecha = new Date(pedido.fechaCompletado || pedido.fechaCreacion);

        return `======= PEDIDO A PROVEEDOR =======
Proveedor: ${pedido.proveedorNombre}
Fecha: ${fecha.toLocaleDateString()} ${fecha.toLocaleTimeString()}
${pedido.completado ? `Estado: COMPLETADO\nFecha completado: ${new Date(pedido.fechaCompletado).toLocaleDateString()}` : 'Estado: PENDIENTE'}

PRODUCTOS:
${pedido.items.map(item =>
`${item.productoNombre} (Clave: ${item.productoClave})
  Cantidad: ${item.cantidad} x $${item.precioCompra.toFixed(2)} = $${item.subtotal.toFixed(2)}`
).join('\n')}

================================
TOTAL: $${pedido.total.toFixed(2)}
================================
`;
    }

    descargarTicketPedido(pedido) {
        const contenido     = this.generarTicketPedido(pedido);
        const fecha         = new Date(pedido.fechaCompletado || pedido.fechaCreacion);
        const nombreArchivo = `PEDIDO_${pedido.proveedorNombre.replace(/\s+/g, '_')}_${fecha.getDate()}-${fecha.getMonth() + 1}-${fecha.getFullYear()}.txt`;

        descargarArchivoTexto(contenido, nombreArchivo);
    }
}