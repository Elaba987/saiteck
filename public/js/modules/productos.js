// productos.js - Módulo para gestión de productos con Firestore

import { StorageManager, STORAGE_KEYS } from './storage.js';
import { descargarArchivoTexto } from './descargas.js';
import {
    leerNumero, leerClave, redondearCantidad, errorNegocio, resultadoError, sinDuplicar, stockVisible
} from './util.js';

// Colección índice: clavesProducto/{clave} → { productoId }. Permite validar
// dentro de una transacción que dos dispositivos no registren la misma clave.
const INDICE_CLAVES = 'clavesProducto';

const ETIQUETAS_CAMPO = {
    clave: 'clave', nombre: 'nombre', precioCompra: 'precio de compra',
    precioVenta: 'precio de venta', stock: 'stock', esGranel: 'tipo (granel)'
};

const aBooleano = v => v === true || v === 'true';

/** Campos de dinero: cambiarlos (o borrar un producto) exige la autorización de NIP (K-05) */
const CAMPOS_PRECIO = ['precioCompra', 'precioVenta', 'precioKilo'];

/**
 * Pide la autorización de seguridad del perfil actual (verificada por el
 * servidor). Devuelve null si todo bien, o un resultado { success:false }.
 */
async function exigirAutorizacion(requisito, accion) {
    const usuarios = window.appInstance?.usuariosManager;
    if (!usuarios?.asegurarAutorizacion) return null; // sin gestor de usuarios (pruebas)
    const auth = await usuarios.asegurarAutorizacion(requisito, accion);
    return auth.ok ? null : { success: false, message: auth.message };
}

/** ¿Una referencia guardada (catálogo, lista o pedido) apunta a este producto? */
export function referenciaApuntaA(ref, producto) {
    return ref.productoId
        ? ref.productoId === producto.id
        : Number(ref.productoClave) === Number(producto.clave);
}

/** Valida y convierte SOLO los campos presentes en `datos` */
function convertirCampos(datos) {
    const campos = {};
    if (datos.clave !== undefined) {
        const clave = leerClave(datos.clave);
        if (clave === null) throw errorNegocio('La clave debe ser un número entero (máximo 15 dígitos)');
        campos.clave = clave;
    }
    if (datos.nombre !== undefined) campos.nombre = String(datos.nombre).trim();
    for (const campo of ['precioCompra', 'precioVenta', 'stock']) {
        if (datos[campo] !== undefined) campos[campo] = leerNumero(datos[campo]);
    }
    if (datos.esGranel !== undefined) campos.esGranel = aBooleano(datos.esGranel);
    return campos;
}

/**
 * Reglas de negocio. `revisar` indica qué campos se validan: al editar solo se
 * validan los modificados, para no bloquear la corrección de registros antiguos.
 */
function validarProducto(p, revisar) {
    if (revisar.includes('nombre') && !p.nombre) throw errorNegocio('El nombre es obligatorio');
    if (revisar.includes('precioCompra') && !(p.precioCompra >= 0)) {
        throw errorNegocio('El precio de compra debe ser un número mayor o igual a 0');
    }
    if (revisar.includes('precioVenta') || revisar.includes('esGranel')) {
        if (!(p.precioVenta >= 0)) throw errorNegocio('El precio de venta debe ser un número mayor o igual a 0');
        if (p.esGranel && !(p.precioVenta > 0)) throw errorNegocio('El precio por kilo debe ser mayor a 0');
    }
    if (revisar.includes('stock') || revisar.includes('esGranel')) {
        if (!(p.stock >= 0)) throw errorNegocio('El stock debe ser un número mayor o igual a 0');
        if (!p.esGranel && !Number.isInteger(p.stock)) {
            throw errorNegocio('El stock de un producto por unidad debe ser un número entero');
        }
    }
}

export class ProductosManager {
    constructor() {
        this.productos  = [];
        this.unsubscribe = null;
        // Referencia al manager de auditoría (se inyecta desde app.js)
        this._auditoria = null;
        this._enCurso   = new Set();
    }

    // Permite inyectar el AuditoriaManager después de construir
    setAuditoriaManager(mgr) { this._auditoria = mgr; }

    async cargarProductos() {
        this.productos = await StorageManager.loadAll(STORAGE_KEYS.PRODUCTOS);
        return this.productos;
    }

    iniciarEscucha(callback) {
        this.unsubscribe = StorageManager.onSnapshot(STORAGE_KEYS.PRODUCTOS, (productos) => {
            this.productos = productos;
            if (callback) callback(productos);
        });
    }

    detenerEscucha() {
        if (this.unsubscribe) {
            this.unsubscribe();
        }
    }

    obtenerTodos()        { return this.productos; }
    obtenerPorClave(clave){ const n = leerClave(clave); return n === null ? undefined : this.productos.find(p => p.clave === n); }
    obtenerPorId(id)      { return this.productos.find(p => p.id === id); }

    /**
     * Resuelve una referencia { productoId?, productoClave }. Si tiene id se usa
     * SOLO el id: así, reutilizar la clave de un producto eliminado no hace que
     * catálogos o pedidos antiguos apunten al producto nuevo.
     */
    obtenerPorReferencia(ref) {
        return ref.productoId ? this.obtenerPorId(ref.productoId) : this.obtenerPorClave(ref.productoClave);
    }

    existeClave(clave, excluirId = null) {
        const n = leerClave(clave);
        return this.productos.some(p => p.clave === n && p.id !== excluirId);
    }

    /** Dentro de una transacción: falla si otro producto existente ya usa la clave */
    async _comprobarClaveLibre(tx, clave, productoId) {
        const indiceRef  = StorageManager.getDocRef(INDICE_CLAVES, clave);
        const indiceSnap = await tx.get(indiceRef);
        if (indiceSnap.exists && indiceSnap.data().productoId !== productoId) {
            const otro = await tx.get(StorageManager.getDocRef(STORAGE_KEYS.PRODUCTOS, indiceSnap.data().productoId));
            if (otro.exists && otro.data().clave === clave) throw errorNegocio('Clave en uso');
        }
        return indiceRef;
    }

    async agregar(producto) {
        let nuevoProducto;
        try {
            nuevoProducto = convertirCampos({
                clave:        producto.clave ?? '',
                nombre:       producto.nombre ?? '',
                precioCompra: producto.precioCompra ?? '',
                precioVenta:  producto.precioVenta ?? '',
                stock:        producto.stock ?? '',
                esGranel:     producto.esGranel ?? false
            });
            validarProducto(nuevoProducto, ['nombre', 'precioCompra', 'precioVenta', 'stock', 'esGranel']);
        } catch (error) {
            return resultadoError(error, 'Error al registrar producto');
        }

        if (this.existeClave(nuevoProducto.clave)) {
            return { success: false, message: 'Clave en uso' };
        }

        const esGranel = nuevoProducto.esGranel;
        nuevoProducto.stock = redondearCantidad(nuevoProducto.stock);
        if (esGranel) nuevoProducto.precioKilo = nuevoProducto.precioVenta;

        return sinDuplicar(this._enCurso, `crear:${nuevoProducto.clave}`, async () => {
            try {
                const ref = StorageManager.getDocRef(STORAGE_KEYS.PRODUCTOS);
                await StorageManager.runTransaction(async tx => {
                    const indiceRef = await this._comprobarClaveLibre(tx, nuevoProducto.clave, ref.id);
                    tx.set(ref, {
                        ...nuevoProducto,
                        createdAt: StorageManager.marcaServidor(),
                        updatedAt: StorageManager.marcaServidor()
                    });
                    tx.set(indiceRef, { productoId: ref.id });

                    // ── Auditoría: dentro de la MISMA transacción (K-06) ──
                    this._auditoria?.registrarEn(tx, 'PRODUCTO_CREAR', {
                        clave:        nuevoProducto.clave,
                        nombre:       nuevoProducto.nombre,
                        precioCompra: `$${nuevoProducto.precioCompra.toFixed(2)}`,
                        precioVenta:  `$${nuevoProducto.precioVenta.toFixed(2)}`,
                        stock:        `${nuevoProducto.stock}${esGranel ? ' kg' : ' uds'}`,
                        tipo:         esGranel ? 'Granel' : 'Normal'
                    });
                });
                return { success: true, message: 'Producto registrado exitosamente', id: ref.id };
            } catch (error) {
                return resultadoError(error, 'Error al registrar producto');
            }
        });
    }

    /**
     * Actualiza un producto escribiendo SOLO lo que el usuario modificó.
     *
     * @param {string} productoId
     * @param {object} datos      valores del formulario
     * @param {object} [original] copia del producto tal como estaba al ABRIR el
     *   formulario. Si en el servidor cambió un campo que el usuario también
     *   modificó (ej. se vendió stock mientras editaba), se rechaza.
     */
    async actualizar(productoId, datos, original = null) {
        const base = original || this.obtenerPorId(productoId);
        if (!base) {
            return { success: false, message: 'Producto no encontrado' };
        }

        let cambiosPedidos;
        try {
            const campos = convertirCampos(datos);
            cambiosPedidos = Object.fromEntries(Object.entries(campos).filter(([k, v]) =>
                v !== (k === 'esGranel' ? aBooleano(base.esGranel) : base[k])
            ));
        } catch (error) {
            return resultadoError(error, 'Error al actualizar producto');
        }

        if (Object.keys(cambiosPedidos).length === 0) {
            return { success: true, message: 'Sin cambios que guardar' };
        }

        const claveNueva = cambiosPedidos.clave;
        if (claveNueva !== undefined && this.existeClave(claveNueva, productoId)) {
            return { success: false, message: 'La nueva clave ya está en uso por otro producto' };
        }

        // Cambiar un precio exige la autorización del servidor (también lo exigen las reglas)
        if (CAMPOS_PRECIO.some(c => cambiosPedidos[c] !== undefined)) {
            const denegado = await exigirAutorizacion('editarProductos', 'cambiar precios');
            if (denegado) return denegado;
        }

        return sinDuplicar(this._enCurso, `editar:${productoId}`, async () => {
            try {
                // Si cambia la clave hay que actualizar las referencias guardadas
                const dependencias = claveNueva !== undefined
                    ? await this._buscarDependencias({ ...base, id: productoId })
                    : { proveedores: [], pedidos: [] };

                const ref = StorageManager.getDocRef(STORAGE_KEYS.PRODUCTOS, productoId);
                await StorageManager.runTransaction(async tx => {
                    const snap = await tx.get(ref);
                    if (!snap.exists) throw errorNegocio('El producto ya no existe');
                    const actual = snap.data();

                    for (const [campo, valor] of Object.entries(cambiosPedidos)) {
                        const deBase   = campo === 'esGranel' ? aBooleano(base[campo])   : base[campo];
                        const deServer = campo === 'esGranel' ? aBooleano(actual[campo]) : actual[campo];
                        if (deServer !== deBase && deServer !== valor) {
                            throw errorNegocio(
                                `El ${ETIQUETAS_CAMPO[campo]} cambió mientras editabas (ahora es ${actual[campo]}). ` +
                                'Cierra el formulario, vuelve a abrirlo y repite el cambio.'
                            );
                        }
                    }

                    const resultado = { ...actual, esGranel: aBooleano(actual.esGranel), ...cambiosPedidos };
                    validarProducto(resultado, Object.keys(cambiosPedidos));

                    const escritura = { ...cambiosPedidos, updatedAt: StorageManager.marcaServidor() };
                    if (cambiosPedidos.stock !== undefined) escritura.stock = redondearCantidad(cambiosPedidos.stock);
                    if (resultado.esGranel) escritura.precioKilo = resultado.precioVenta;

                    let indiceNuevo = null, indiceViejo = null, borrarIndiceViejo = false;
                    let referencias = [];
                    if (claveNueva !== undefined) {
                        indiceNuevo = await this._comprobarClaveLibre(tx, claveNueva, productoId);
                        indiceViejo = StorageManager.getDocRef(INDICE_CLAVES, actual.clave);
                        const viejoSnap = await tx.get(indiceViejo);
                        borrarIndiceViejo = viejoSnap.exists && viejoSnap.data().productoId === productoId;
                        referencias = await this._prepararReferencias(
                            tx, dependencias, { ...actual, id: productoId }, claveNueva);
                    }

                    // ── A partir de aquí solo escrituras ──
                    tx.update(ref, escritura);
                    if (indiceNuevo) {
                        if (borrarIndiceViejo) tx.delete(indiceViejo);
                        tx.set(indiceNuevo, { productoId });
                        referencias.forEach(r => tx.update(r.ref, r.datos));
                    }

                    // ── Auditoría: dentro de la MISMA transacción (K-06) ──
                    const { tipo, detalles } = this._detallesEdicion(actual, { ...actual, ...escritura }, cambiosPedidos);
                    this._auditoria?.registrarEn(tx, tipo, detalles);
                });

                return { success: true, message: 'Producto actualizado' };
            } catch (error) {
                return resultadoError(error, 'Error al actualizar producto');
            }
        });
    }

    /** Tipo y detalles del registro de auditoría de una edición */
    _detallesEdicion(antes, despues, cambiosPedidos) {
        const dinero = v => `$${(Number(v) || 0).toFixed(2)}`;
        const cambios = {};
        for (const campo of Object.keys(cambiosPedidos)) {
            const esPrecio = campo === 'precioVenta' || campo === 'precioCompra';
            cambios[`${campo}Antes`]   = esPrecio ? dinero(antes[campo])   : `${antes[campo]}`;
            cambios[`${campo}Despues`] = esPrecio ? dinero(despues[campo]) : `${despues[campo]}`;
        }

        // Decidir tipo específico según qué cambió
        let tipo = 'PRODUCTO_EDITAR';
        if (cambios.precioVentaAntes || cambios.precioCompraAntes) tipo = 'PRODUCTO_EDITAR_PRECIO';
        else if (cambios.stockAntes) tipo = 'PRODUCTO_EDITAR_STOCK';

        return { tipo, detalles: { clave: antes.clave, nombre: antes.nombre, ...cambios } };
    }

    // ─── DEPENDENCIAS (catálogos, listas frecuentes y pedidos pendientes) ───

    async _buscarDependencias(producto) {
        const [proveedores, pendientes] = await Promise.all([
            StorageManager.loadAll(STORAGE_KEYS.PROVEEDORES),
            StorageManager.queryWhere(STORAGE_KEYS.PEDIDOS, 'completado', false)
        ]);
        const apunta = r => referenciaApuntaA(r, producto);
        return {
            proveedores: proveedores.filter(p =>
                (p.productosAsociados || []).some(apunta) ||
                (p.listasFrecuentes || []).some(l => (l.items || []).some(apunta))),
            pedidos: pendientes.filter(p => (p.items || []).some(apunta))
        };
    }

    /**
     * Lee dentro de la transacción los documentos dependientes y calcula cómo
     * deben quedar: cada referencia queda ligada al id del producto y con su
     * clave vigente. No borra ninguna entrada.
     */
    async _prepararReferencias(tx, dependencias, producto, clave) {
        const sellar = r => referenciaApuntaA(r, producto)
            ? { ...r, productoId: producto.id, productoClave: clave }
            : r;
        const escrituras = [];

        for (const { id } of dependencias.proveedores) {
            const ref  = StorageManager.getDocRef(STORAGE_KEYS.PROVEEDORES, id);
            const snap = await tx.get(ref);
            if (!snap.exists) continue;
            const datos = snap.data();
            escrituras.push({ ref, datos: {
                productosAsociados: (datos.productosAsociados || []).map(sellar),
                listasFrecuentes:   (datos.listasFrecuentes || []).map(l => ({ ...l, items: (l.items || []).map(sellar) })),
                updatedAt:          StorageManager.marcaServidor()
            } });
        }

        for (const { id } of dependencias.pedidos) {
            const ref  = StorageManager.getDocRef(STORAGE_KEYS.PEDIDOS, id);
            const snap = await tx.get(ref);
            if (!snap.exists || snap.data().completado) continue; // el historial no se toca
            escrituras.push({ ref, datos: {
                items:     (snap.data().items || []).map(sellar),
                updatedAt: StorageManager.marcaServidor()
            } });
        }
        return escrituras;
    }

    async eliminar(productoId) {
        const producto = this.obtenerPorId(productoId);
        if (!producto) {
            return { success: false, message: 'Producto no encontrado' };
        }

        const denegado = await exigirAutorizacion('eliminarProductos', 'eliminar productos');
        if (denegado) return denegado;

        return sinDuplicar(this._enCurso, `eliminar:${productoId}`, async () => {
            try {
                const dependencias = await this._buscarDependencias(producto);
                if (dependencias.pedidos.length > 0) {
                    const nombres = [...new Set(dependencias.pedidos.map(p => p.proveedorNombre))].join(', ');
                    return {
                        success: false,
                        message: `No se puede eliminar "${producto.nombre}": está en ${dependencias.pedidos.length} pedido(s) pendiente(s) (${nombres}). Recíbelos, edítalos o elimínalos primero.`
                    };
                }

                const ref = StorageManager.getDocRef(STORAGE_KEYS.PRODUCTOS, productoId);
                await StorageManager.runTransaction(async tx => {
                    const snap = await tx.get(ref);
                    if (!snap.exists) throw errorNegocio('El producto ya había sido eliminado');
                    const actual = { ...snap.data(), id: productoId };

                    const indiceRef  = StorageManager.getDocRef(INDICE_CLAVES, actual.clave);
                    const indiceSnap = await tx.get(indiceRef);
                    const referencias = await this._prepararReferencias(tx, dependencias, actual, actual.clave);

                    tx.delete(ref);
                    if (indiceSnap.exists && indiceSnap.data().productoId === productoId) tx.delete(indiceRef);
                    referencias.forEach(r => tx.update(r.ref, r.datos));

                    // ── Auditoría: dentro de la MISMA transacción (K-06) ──
                    this._auditoria?.registrarEn(tx, 'PRODUCTO_ELIMINAR', {
                        clave:  actual.clave,
                        nombre: actual.nombre,
                        stock:  `${actual.stock}${actual.esGranel ? ' kg' : ' uds'}`
                    });
                    return actual;
                });
                return { success: true, message: 'Producto eliminado' };
            } catch (error) {
                return resultadoError(error, 'Error al eliminar producto');
            }
        });
    }

    buscar(termino) {
        const busqueda = String(termino ?? '').toLowerCase();
        return this.productos.filter(p =>
            String(p.nombre ?? '').toLowerCase().includes(busqueda) ||
            String(p.clave ?? '').includes(busqueda)
        );
    }

    /** Ordena la lista indicada (ej. un resultado de búsqueda) sin modificarla */
    ordenar(criterio, lista = this.productos) {
        const ordenadores = {
            'mayor': (a, b) => b.stock - a.stock,
            'menor': (a, b) => a.stock - b.stock,
            'az':    (a, b) => String(a.nombre ?? '').localeCompare(String(b.nombre ?? '')),
            'za':    (a, b) => String(b.nombre ?? '').localeCompare(String(a.nombre ?? ''))
        };
        return ordenadores[criterio]
            ? [...lista].sort(ordenadores[criterio])
            : [...lista];
    }

    obtenerBajoStock(umbral = 5) {
        return this.productos.filter(p => {
            if (p.esGranel) return p.stock < 1;
            return p.stock < umbral;
        });
    }

    /**
     * Productos vendidos sin existencias registradas (stock negativo). Su
     * cantidad real es desconocida hasta que se cuenten y se corrija el stock.
     */
    obtenerPorConciliar() {
        return this.productos.filter(p => Number(p.stock) < 0);
    }

    generarArchivoAlmacen() {
        // Un stock negativo (por conciliar) no resta valor al inventario
        const totalCompra = this.productos.reduce((sum, p) => sum + (p.precioCompra * stockVisible(p)), 0);
        const totalVenta  = this.productos.reduce((sum, p) => sum + (p.precioVenta  * stockVisible(p)), 0);

        return `INVENTARIO COMPLETO DE ALMACÉN
Generado el: ${new Date().toLocaleString()}
================================================

${this.productos.map((p, i) => {
    const margen     = p.precioVenta - p.precioCompra;
    const porcentaje = p.precioCompra > 0 ? ((margen / p.precioCompra) * 100).toFixed(1) : '0.0';
    const stockVis   = stockVisible(p);
    const tipoStock  = (p.esGranel ? `${stockVis.toFixed(3)} kg` : `${stockVis} unidades`) + (p.stock < 0 ? ' (por conciliar)' : '');
    const tipoPrecio = p.esGranel ? `$${p.precioVenta.toFixed(2)}/kg` : `$${p.precioVenta.toFixed(2)}`;

    return `Producto #${i + 1}${p.esGranel ? ' [GRANEL]' : ''}
Clave: ${p.clave}
Nombre: ${p.nombre}
Precio Compra: $${p.precioCompra.toFixed(2)}${p.esGranel ? '/kg' : ''}
Precio Venta: ${tipoPrecio}
Stock: ${tipoStock}
Margen: $${margen.toFixed(2)} (${porcentaje}%)
------------------------------------------------`;
}).join('\n')}

RESUMEN:
Total de productos: ${this.productos.length}
Productos a granel: ${this.productos.filter(p => p.esGranel).length}
Valor de inventario (compra): $${totalCompra.toFixed(2)}
Valor de inventario (venta): $${totalVenta.toFixed(2)}
`;
    }

    descargarArchivoAlmacen() {
        const contenido     = this.generarArchivoAlmacen();
        const fecha         = new Date();
        const nombreArchivo = `ALMACEN_${fecha.getDate()}-${fecha.getMonth()+1}-${fecha.getFullYear()}_${fecha.getHours()}-${fecha.getMinutes()}.txt`;

        descargarArchivoTexto(contenido, nombreArchivo);
    }
}