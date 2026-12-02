// ventas.js - Módulo para gestión de ventas con Firestore

import { StorageManager, STORAGE_KEYS } from './storage.js';
import { descargarArchivoTexto } from './descargas.js';
import {
    leerNumero, redondearMoneda, redondearCantidad, cantidadValida, errorNegocio
} from './util.js';

const METODOS_PAGO = ['efectivo', 'tarjeta'];

const MENSAJE_BLOQUEADO = 'No se puede modificar el carrito mientras hay un cobro en proceso';

/** Huella del contenido de una venta: detecta reintentos del MISMO cobro */
function firmaVenta(items, total, metodoPago) {
    return JSON.stringify([
        items.map(i => [i.producto.id || i.producto.clave, i.esGranel ? i.gramos : i.cantidad, i.subtotal]),
        total, metodoPago
    ]);
}

export class VentasManager {
    constructor() {
        this.ventas      = [];
        this.ventaActual = [];
        this.unsubscribe = null;
        this._auditoria  = null;
        this._productosManager = null;

        this._procesando       = false; // hay una venta guardándose
        this._cobroEnTerminal  = false; // hay una orden de tarjeta en curso
        this._ventaPendienteId = null;  // id reservado para el carrito actual
        this._carritoRehecho   = false; // se vació con un id aún sin confirmar
    }

    setAuditoriaManager(mgr)  { this._auditoria = mgr; }
    setProductosManager(mgr)  { this._productosManager = mgr; }

    async cargarVentas() {
        this.ventas = await StorageManager.loadAll(STORAGE_KEYS.VENTAS);
        return this.ventas;
    }

    iniciarEscucha(callback) {
        this.unsubscribe = StorageManager.onSnapshot(STORAGE_KEYS.VENTAS, (ventas) => {
            this.ventas = ventas;
            if (callback) callback(ventas);
        });
    }

    detenerEscucha() {
        if (this.unsubscribe) this.unsubscribe();
    }

    obtenerTodas()       { return this.ventas; }
    obtenerVentaActual() { return this.ventaActual; }

    // ─── FILTROS POR FECHA ────────────────────────────────────────────────

    obtenerVentasPorFecha(fecha) {
        return this.ventas.filter(v =>
            new Date(v.fecha).toDateString() === fecha.toDateString()
        );
    }

    obtenerVentasPorRango(fechaInicio, fechaFin) {
        return this.ventas.filter(v => {
            const fv = new Date(v.fecha);
            return fv >= fechaInicio && fv <= fechaFin;
        });
    }

    // ─── CARRITO ──────────────────────────────────────────────────────────

    carritoBloqueado() { return this._procesando || this._cobroEnTerminal; }

    /** Se activa mientras la terminal puede estar cobrando el total del carrito */
    bloquearPorCobro(bloquear) { this._cobroEnTerminal = bloquear; }

    vaciarCarrito() {
        this.ventaActual       = [];
        this._ventaPendienteId = null;
        this._carritoRehecho   = false;
        this._cobroEnTerminal  = false;
    }

    _copiaProducto(producto, esGranel) {
        return {
            id:           producto.id || null,
            clave:        producto.clave,
            nombre:       producto.nombre,
            precioCompra: producto.precioCompra,
            precioVenta:  producto.precioVenta,
            stock:        producto.stock,
            esGranel
        };
    }

    agregarItemVenta(producto, cantidad) {
        if (this.carritoBloqueado()) return { success: false, message: MENSAJE_BLOQUEADO };
        if (producto.esGranel) {
            return { success: false, message: 'Usar agregarItemGranel para productos a granel' };
        }

        const unidades = leerNumero(cantidad);
        if (!cantidadValida(unidades, false)) {
            return { success: false, message: 'La cantidad debe ser un número entero mayor a 0' };
        }
        if (!(producto.precioVenta >= 0)) {
            return { success: false, message: 'El producto no tiene un precio de venta válido' };
        }

        const itemExistente = this.ventaActual.find(item =>
            !item.esGranel &&
            item.producto.clave === producto.clave &&
            item.producto.id === (producto.id || null)
        );

        if (itemExistente) {
            itemExistente.cantidad += unidades;
            itemExistente.subtotal  = redondearMoneda(itemExistente.producto.precioVenta * itemExistente.cantidad);
            return { success: true, item: itemExistente, agrupado: true };
        }

        const item = {
            producto: this._copiaProducto(producto, false),
            cantidad: unidades,
            subtotal: redondearMoneda(producto.precioVenta * unidades),
            esGranel: false
        };

        this.ventaActual.push(item);
        return { success: true, item, agrupado: false };
    }

    /**
     * Agrega un producto a granel.
     * costoGranel = costo proporcional a los gramos vendidos.
     */
    agregarItemGranel(producto, gramos, precio) {
        if (this.carritoBloqueado()) return { success: false, message: MENSAJE_BLOQUEADO };

        const gramosNum = leerNumero(gramos);
        const subtotal  = redondearMoneda(leerNumero(precio));
        if (!(gramosNum > 0) || !(subtotal > 0)) {
            return { success: false, message: 'Los gramos y el precio deben ser mayores a 0' };
        }

        const costoKilo         = producto.precioCompra || 0;
        const costoProporcional = costoKilo * (gramosNum / 1000);

        const item = {
            producto:    this._copiaProducto(producto, true),
            cantidad:    1,
            gramos:      redondearCantidad(gramosNum),
            subtotal,
            costoGranel: parseFloat(costoProporcional.toFixed(4)),
            esGranel:    true
        };

        this.ventaActual.push(item);
        return { success: true, item, agrupado: false };
    }

    modificarCantidadItem(index, cambio) {
        if (this.carritoBloqueado()) return { success: false, message: MENSAJE_BLOQUEADO };
        if (index < 0 || index >= this.ventaActual.length) {
            return { success: false, message: 'Índice inválido' };
        }

        const item = this.ventaActual[index];
        if (item.esGranel) {
            return { success: false, message: 'Usa la interfaz de granel para modificar' };
        }

        const nuevaCantidad = item.cantidad + cambio;
        if (!Number.isInteger(nuevaCantidad)) return { success: false, message: 'Cantidad inválida' };
        if (nuevaCantidad <= 0) return this.quitarItemVenta(index);

        item.cantidad = nuevaCantidad;
        item.subtotal = redondearMoneda(item.producto.precioVenta * item.cantidad);
        return { success: true, item };
    }

    quitarItemVenta(index) {
        if (this.carritoBloqueado()) return { success: false, message: MENSAJE_BLOQUEADO };
        if (index < 0 || index >= this.ventaActual.length) {
            return { success: false, message: 'Índice inválido' };
        }
        this.ventaActual.splice(index, 1);
        // Un carrito rehecho puede ser de otro cliente: ya no se asume que es
        // el mismo cobro, aunque su contenido coincida
        if (this.ventaActual.length === 0 && this._ventaPendienteId) this._carritoRehecho = true;
        return { success: true };
    }

    calcularTotal() {
        return redondearMoneda(this.ventaActual.reduce((sum, item) => sum + item.subtotal, 0));
    }

    /** Cantidad ya reservada en el carrito: gramos (granel) o unidades */
    obtenerStockEnCarrito(clave) {
        return this.ventaActual
            .filter(item => item.producto.clave === clave)
            .reduce((sum, item) => sum + (item.esGranel ? item.gramos : item.cantidad), 0);
    }

    // ─── EXISTENCIAS ─────────────────────────────────────────────────────

    /** Agrupa el consumo del carrito por producto (un producto = un documento) */
    _consumoPorProducto(items) {
        const consumo = new Map();
        for (const item of items) {
            const id = item.producto.id
                || this._productosManager?.obtenerPorClave(item.producto.clave)?.id
                || null;
            const llave = id || `sin-id:${item.producto.clave}`;
            const previo = consumo.get(llave) || {
                id, nombre: item.producto.nombre, esGranel: !!item.esGranel, cantidad: 0, mezclado: false
            };
            if (previo.esGranel !== !!item.esGranel) previo.mezclado = true;
            previo.cantidad = redondearCantidad(previo.cantidad + (item.esGranel ? item.gramos / 1000 : item.cantidad));
            consumo.set(llave, previo);
        }
        return [...consumo.values()];
    }

    _motivoNoDisponible(pedido, snap) {
        if (!snap || !snap.exists) return `"${pedido.nombre}" ya no existe en Productos`;
        const actual = snap.data();
        if (pedido.mezclado || !!actual.esGranel !== pedido.esGranel) {
            return `"${pedido.nombre}" cambió entre venta por unidad y a granel; quítalo y vuelve a agregarlo`;
        }
        if (!(Number(actual.stock) + 1e-9 >= pedido.cantidad)) {
            const unidad = pedido.esGranel ? 'kg' : 'unidades';
            return `Stock insuficiente de "${pedido.nombre}": disponibles ${actual.stock} ${unidad}, solicitados ${pedido.cantidad}`;
        }
        return null;
    }

    /**
     * Comprueba contra el servidor que el carrito puede venderse. Se usa ANTES
     * de enviar un cobro a la terminal. No escribe nada.
     */
    async verificarDisponibilidad() {
        if (this.ventaActual.length === 0) return { success: false, message: 'No hay productos en la venta' };
        try {
            await StorageManager.runTransaction(async tx => {
                for (const pedido of this._consumoPorProducto(this.ventaActual)) {
                    const snap = pedido.id
                        ? await tx.get(StorageManager.getDocRef(STORAGE_KEYS.PRODUCTOS, pedido.id))
                        : null;
                    const motivo = this._motivoNoDisponible(pedido, snap);
                    if (motivo) throw errorNegocio(motivo);
                }
            });
            return { success: true };
        } catch (error) {
            return {
                success: false,
                message: error.esNegocio ? error.message : 'No se pudo comprobar el inventario. Verifica tu conexión.'
            };
        }
    }

    // ─── NÚMERO DE TICKET ────────────────────────────────────────────────

    /** Ventas anteriores al contador: se numeran por orden cronológico */
    _ventasSinNumero() {
        return this.ventas
            .filter(v => !Number.isInteger(v.numeroTicket))
            .sort((a, b) => String(a.fecha).localeCompare(String(b.fecha)) || String(a.id).localeCompare(String(b.id)));
    }

    /** Posición de cada venta sin número. Se recalcula solo cuando cambia la lista. */
    _rangosSinNumero() {
        const cache = this._cacheRangos;
        if (cache && cache.lista === this.ventas && cache.largo === this.ventas.length) return cache.rangos;
        const rangos = new Map(this._ventasSinNumero().map((v, i) => [v.id, i + 1]));
        this._cacheRangos = { lista: this.ventas, largo: this.ventas.length, rangos };
        return rangos;
    }

    obtenerNumeroTicket(venta) {
        if (Number.isInteger(venta.numeroTicket)) return venta.numeroTicket;
        return this._rangosSinNumero().get(venta.id) || 0;
    }

    _ultimoTicketConocido() {
        return this.ventas.reduce(
            (max, v) => Number.isInteger(v.numeroTicket) ? Math.max(max, v.numeroTicket) : max,
            this._rangosSinNumero().size
        );
    }

    // ─── FINALIZAR VENTA ─────────────────────────────────────────────────

    /**
     * Guarda la venta, descuenta el stock y asigna el número de ticket en UNA
     * SOLA transacción.
     *
     * @param {object} [opcionesPago]
     *   metodoPago: 'efectivo' | 'tarjeta'
     *   pago:   monto entregado por el cliente (solo efectivo; para tarjeta = total)
     *   infoTarjeta: { terminalNombre, terminalId, orderId, montoCobrado }  (solo tarjeta)
     *   cobroConfirmado: true cuando la terminal YA cobró. El dinero ya se movió,
     *     así que la venta se registra aunque falte stock, anotando la incidencia.
     *
     * El cambio se calcula aquí; no se confía en el valor recibido.
     */
    async finalizarVenta(opcionesPago = {}) {
        if (this._procesando) {
            return { success: false, enProceso: true, message: 'La venta ya se está procesando' };
        }
        if (this.ventaActual.length === 0) {
            return { success: false, message: 'No hay productos en la venta' };
        }

        const metodoPago = opcionesPago.metodoPago || 'efectivo';
        if (!METODOS_PAGO.includes(metodoPago)) return { success: false, message: 'Método de pago inválido' };

        const items = this.ventaActual.map(i => ({ ...i, producto: { ...i.producto } }));
        const total = this.calcularTotal();
        const infoTarjeta     = opcionesPago.infoTarjeta || null;
        const cobroConfirmado = metodoPago === 'tarjeta' && opcionesPago.cobroConfirmado === true;

        // Para tarjeta no hay cambio de por medio: pago = total, cambio = 0.
        let pago = total, cambio = 0;
        if (metodoPago === 'efectivo' && opcionesPago.pago !== undefined) {
            pago = redondearMoneda(leerNumero(opcionesPago.pago));
            if (!(pago >= total)) return { success: false, message: 'El pago es insuficiente' };
            cambio = redondearMoneda(pago - total);
        }
        if (infoTarjeta?.montoCobrado !== undefined && redondearMoneda(infoTarjeta.montoCobrado) !== total) {
            return {
                success: false,
                message: `El monto cobrado ($${infoTarjeta.montoCobrado}) no coincide con el total del carrito ($${total}).`
            };
        }

        const usuarioActual = window.appInstance?.usuariosManager?.obtenerUsuarioActual?.();
        const usuario = usuarioActual
            ? { id: usuarioActual.id, nombre: usuarioActual.nombre, rol: usuarioActual.rol }
            : { id: 'system', nombre: 'Sistema', rol: 'sistema' };

        this._procesando = true;
        try {
            // El mismo carrito reutiliza el mismo id: reintentar tras un corte
            // de red no puede crear una segunda venta.
            this._ventaPendienteId = this._ventaPendienteId || StorageManager.getDocRef(STORAGE_KEYS.VENTAS).id;
            const ventaRef    = StorageManager.getDocRef(STORAGE_KEYS.VENTAS, this._ventaPendienteId);
            const contadorRef = StorageManager.getDocRef('contadores', 'ventas');
            const firma       = firmaVenta(items, total, metodoPago);
            const consumo     = this._consumoPorProducto(items);
            const ticketBase  = this._ultimoTicketConocido();

            const venta = {
                items,
                total,
                fecha: new Date().toISOString(),
                usuario,
                metodoPago,
                pago,
                cambio,
                ...(infoTarjeta && { infoTarjeta })
            };

            const guardada = await StorageManager.runTransaction(async tx => {
                const previa = await tx.get(ventaRef);
                if (previa.exists) {
                    const datos = previa.data();
                    // El intento anterior sí se guardó
                    if (datos.firma === firma && !this._carritoRehecho) return datos;
                    throw errorNegocio(
                        `Un intento anterior sí guardó una venta (ticket #${datos.numeroTicket}). ` +
                        'Revísala en Reportes: si es la misma, no la vuelvas a cobrar; si es otra venta, pulsa Cobrar de nuevo.',
                        { ventaYaGuardada: true }
                    );
                }

                const contador = await tx.get(contadorRef);
                const existencias = [];
                for (const pedido of consumo) {
                    const ref  = pedido.id ? StorageManager.getDocRef(STORAGE_KEYS.PRODUCTOS, pedido.id) : null;
                    const snap = ref ? await tx.get(ref) : null;
                    existencias.push({ pedido, ref, snap });
                }

                const incidencias = [];
                const descuentos  = [];
                for (const { pedido, ref, snap } of existencias) {
                    const motivo = this._motivoNoDisponible(pedido, snap);
                    if (motivo) {
                        if (!cobroConfirmado) throw errorNegocio(motivo);
                        incidencias.push(motivo);
                        const mismaUnidad = snap?.exists && !pedido.mezclado && !!snap.data().esGranel === pedido.esGranel;
                        if (!mismaUnidad) continue; // no hay un stock comparable que ajustar
                    }
                    const restante = redondearCantidad(Math.max(0, Number(snap.data().stock) - pedido.cantidad));
                    descuentos.push({ ref, stock: restante });
                }

                const ultimo = contador.exists ? Number(contador.data().ultimoTicket) || 0 : 0;
                const numeroTicket = Math.max(ultimo, ticketBase) + 1;
                const documento = { ...venta, numeroTicket, firma, ...(incidencias.length && { incidencias }) };

                descuentos.forEach(d => tx.update(d.ref, { stock: d.stock, updatedAt: StorageManager.marcaServidor() }));
                tx.set(ventaRef, {
                    ...documento,
                    createdAt: StorageManager.marcaServidor(),
                    updatedAt: StorageManager.marcaServidor()
                });
                tx.set(contadorRef, { ultimoTicket: numeroTicket, updatedAt: StorageManager.marcaServidor() }, { merge: true });
                return documento;
            });

            const ventaFinalizada = { ...guardada, id: ventaRef.id };

            // ── Auditoría ──
            const resumenItems = ventaFinalizada.items
                .map(i => i.esGranel
                    ? `${i.producto.nombre} ${i.gramos}g`
                    : `${i.producto.nombre} ×${i.cantidad}`)
                .join(', ');

            this._auditoria?.registrar('VENTA_CREAR', {
                ticket:     `#${ventaFinalizada.numeroTicket}`,
                total:      `$${total.toFixed(2)}`,
                metodoPago: metodoPago === 'tarjeta' ? `Tarjeta (${infoTarjeta?.terminalNombre || 'terminal'})` : 'Efectivo',
                items:      resumenItems,
                cantidad:   ventaFinalizada.items.length,
                ...(ventaFinalizada.incidencias && { incidencias: ventaFinalizada.incidencias.join('; ') })
            }, usuario);

            this.vaciarCarrito();
            return { success: true, venta: ventaFinalizada };
        } catch (error) {
            if (error.esNegocio) {
                if (error.ventaYaGuardada) {
                    this._ventaPendienteId = null;
                    this._carritoRehecho   = false;
                }
                return { success: false, message: error.message, ventaYaGuardada: !!error.ventaYaGuardada };
            }
            console.error('Error al finalizar venta', error);
            return {
                success: false,
                message: 'No se pudo confirmar la venta. El carrito se conserva: revisa tu conexión y vuelve a cobrar (no se duplicará).'
            };
        } finally {
            this._procesando = false;
        }
    }

    // ─── TICKET ──────────────────────────────────────────────────────────

    generarTicket(venta, numeroTicket = this.obtenerNumeroTicket(venta)) {
        const fecha         = new Date(venta.fecha);
        const usuarioNombre = venta.usuario?.nombre || 'Sistema';
        const metodoPago    = venta.metodoPago === 'tarjeta'
            ? `Tarjeta (${venta.infoTarjeta?.terminalNombre || 'terminal'})`
            : 'Efectivo';

        return `======= TICKET DE VENTA =======
Fecha: ${fecha.toLocaleDateString()} ${fecha.toLocaleTimeString()}
Ticket #${numeroTicket}
Atendido por: ${usuarioNombre}
Método de pago: ${metodoPago}

PRODUCTOS:
${venta.items.map(item => {
    if (item.esGranel) {
        return `${item.producto.nombre} [GRANEL]
  ${item.gramos}g x $${item.producto.precioVenta.toFixed(2)}/kg = $${item.subtotal.toFixed(2)}`;
    }
    return `${item.producto.nombre}
  Cantidad: ${item.cantidad} x $${item.producto.precioVenta.toFixed(2)} = $${item.subtotal.toFixed(2)}`;
}).join('\n')}

================================
TOTAL: $${venta.total.toFixed(2)}
PAGO: $${(venta.pago ?? venta.total).toFixed(2)}
CAMBIO: $${(venta.cambio ?? 0).toFixed(2)}
================================

¡Gracias por su compra!
`;
    }

    descargarTicket(venta, numeroTicket) {
        const contenido     = this.generarTicket(venta, numeroTicket);
        const fecha         = new Date(venta.fecha);
        const nombreArchivo = `TICKET_${numeroTicket}_${fecha.getDate()}-${fecha.getMonth()+1}-${fecha.getFullYear()}_${fecha.getHours()}-${fecha.getMinutes()}.txt`;

        descargarArchivoTexto(contenido, nombreArchivo);

        this._auditoria?.registrar('VENTA_TICKET_DESCARGADO', {
            ticket: `#${numeroTicket}`,
            total:  `$${venta.total.toFixed(2)}`
        });
    }
}