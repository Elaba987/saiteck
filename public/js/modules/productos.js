// productos.js - Módulo para gestión de productos con Firestore

import { StorageManager, STORAGE_KEYS } from './storage.js';
import { descargarArchivoTexto, descargarCSV } from './descargas.js';
import {
    codigoInternoDesdeSecuencia, esEAN13Valido, generarPlantillaEtiquetas, MAXIMO_SECUENCIA,
    PREFIJO_REGISTRO, PREFIJO_NUEVOS
} from './codigos.js';
import {
    leerNumero, leerClave, redondearCantidad, redondearMoneda, errorNegocio, resultadoError, sinDuplicar, stockVisible,
    exigirAutorizacion, aCSV, perfilActual, mismoDia, veCostos, llevaInventario,
    sinAcentos
} from './util.js';
import { LIMITES, exigirLargo, exigirTope } from './limites.js';

// Colección índice: clavesProducto/{clave} → { productoId }. Permite validar
// dentro de una transacción que dos dispositivos no registren la misma clave.
const INDICE_CLAVES = 'clavesProducto';

// Contador de los códigos internos de 13 dígitos (UX-07) y bitácora de entradas
const COLECCION_CONTADORES = 'contadores';
const DOC_CONTADOR_CODIGOS = 'codigosInternos';   // serie 2: asignados al registrar un producto
const DOC_CONTADOR_NUEVOS  = 'codigosNuevos';     // serie 3: «Crear códigos nuevos» para etiquetas
const COLECCION_ENTRADAS   = 'entradasMercancia';
const INTENTOS_CODIGO      = 50;

const esVacio = (v) => v === undefined || v === null || String(v).trim() === '';

/** Valor de un campo para comparar: un mínimo ausente y uno vacío (null) son lo mismo */
const valorDe = (obj, campo) => campo === 'esGranel' ? aBooleano(obj?.[campo])
    : campo === 'stockMinimo' ? (obj?.[campo] ?? null)
    : obj?.[campo];

/** Campo opcional vacío → 0 (costo y stock iniciales no son obligatorios) */
const opcionalONulo = (v) => (v === undefined || v === null || String(v).trim() === '') ? 0 : v;

const ETIQUETAS_CAMPO = {
    clave: 'clave', nombre: 'nombre', precioCompra: 'precio de compra',
    precioVenta: 'precio de venta', stock: 'stock', stockMinimo: 'mínimo', esGranel: 'tipo (granel)'
};

const aBooleano = v => v === true || v === 'true';

/** Campos de dinero: cambiarlos (o borrar un producto) exige la autorización de NIP (K-05) */
const CAMPOS_PRECIO = ['precioCompra', 'precioVenta', 'precioKilo'];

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
        if (clave === null || String(clave).length > LIMITES.digitosClave) {
            throw errorNegocio(`La clave debe ser un número entero (máximo ${LIMITES.digitosClave} dígitos)`);
        }
        campos.clave = clave;
    }
    if (datos.nombre !== undefined) campos.nombre = String(datos.nombre).trim();
    for (const campo of ['precioCompra', 'precioVenta', 'stock']) {
        if (datos[campo] !== undefined) campos[campo] = leerNumero(datos[campo]);
    }
    if (datos.stockMinimo !== undefined) {
        // Opcional: vacío = sin mínimo propio (se calcula con las ventas)
        campos.stockMinimo = esVacio(datos.stockMinimo) ? null : leerNumero(datos.stockMinimo);
    }
    if (datos.esGranel !== undefined) campos.esGranel = aBooleano(datos.esGranel);
    return campos;
}

/**
 * Reglas de negocio. `revisar` indica qué campos se validan: al editar solo se
 * validan los modificados, para no bloquear la corrección de registros antiguos.
 */
function validarProducto(p, revisar) {
    if (revisar.includes('nombre')) {
        if (!p.nombre) throw errorNegocio('El nombre es obligatorio');
        exigirLargo(p.nombre, LIMITES.nombreProducto, 'El nombre');
    }
    if (revisar.includes('precioCompra')) exigirTope(p.precioCompra, LIMITES.precio, 'El precio de compra');
    if (revisar.includes('precioVenta'))  exigirTope(p.precioVenta, LIMITES.precio, 'El precio de venta');
    if (revisar.includes('stock'))        exigirTope(p.stock, LIMITES.cantidad, 'El stock');
    if (revisar.includes('stockMinimo'))  exigirTope(p.stockMinimo, LIMITES.cantidad, 'El mínimo');
    if (revisar.includes('precioCompra') && !(p.precioCompra >= 0)) {
        throw errorNegocio('El precio de compra debe ser un número mayor o igual a 0');
    }
    if (revisar.includes('precioVenta') || revisar.includes('esGranel')) {
        if (!(p.precioVenta >= 0)) throw errorNegocio('El precio de venta debe ser un número mayor o igual a 0');
        if (p.esGranel && !(p.precioVenta > 0)) throw errorNegocio('El precio por kilo debe ser mayor a 0');
    }
    if ((revisar.includes('stockMinimo') || revisar.includes('esGranel')) && p.stockMinimo !== null && p.stockMinimo !== undefined) {
        if (!(p.stockMinimo >= 0)) throw errorNegocio('El mínimo debe ser un número mayor o igual a 0');
        if (!p.esGranel && !Number.isInteger(p.stockMinimo)) {
            throw errorNegocio('El mínimo de un producto por unidad debe ser un número entero');
        }
    }
    if (revisar.includes('stock') || revisar.includes('esGranel')) {
        if (!(p.stock >= 0)) throw errorNegocio('El stock debe ser un número mayor o igual a 0');
        if (!p.esGranel && !Number.isInteger(p.stock)) {
            throw errorNegocio('El stock de un producto por unidad debe ser un número entero');
        }
    }
}

/**
 * D-03: un producto dañado en la base (sin precio, con texto donde va un número)
 * no debe impedir abrir la tienda. Se lee como 0 y se marca en `datosDanados`
 * para que se corrija al editarlo; lo guardado no se toca.
 */
export function repararProducto(p) {
    const danados = [];
    const sano = { ...p };
    for (const campo of ['precioCompra', 'precioVenta', 'stock']) {
        if (typeof p[campo] === 'number' && Number.isFinite(p[campo])) continue;
        const n = leerNumero(p[campo]);
        sano[campo] = Number.isFinite(n) ? n : 0;
        danados.push(ETIQUETAS_CAMPO[campo]);
    }
    if (typeof p.nombre !== 'string') { sano.nombre = String(p.nombre ?? '(sin nombre)'); danados.push('nombre'); }
    return danados.length ? { ...sano, datosDanados: danados } : p;
}

/** Motivos de una baja de inventario (N-03) */
export const MOTIVOS_BAJA = {
    danado:   'Dañado',
    caducado: 'Caducado',
    consumo:  'Consumo propio',
    otro:     'Otro (explica en la nota)'
};

export class ProductosManager {
    constructor() {
        this.productos  = [];
        this.bajas      = [];      // bajas de inventario (mermas)
        this.unsubscribe = null;
        this.unsubscribeBajas = null;
        // Referencia al manager de auditoría (se inyecta desde app.js)
        this._auditoria = null;
        this._enCurso   = new Set();
    }

    // Permite inyectar el AuditoriaManager después de construir
    setAuditoriaManager(mgr) { this._auditoria = mgr; }

    /**
     * Empieza a escuchar productos y bajas. La primera carga ES la lectura
     * inicial (ya no se lee todo dos veces): la promesa se cumple cuando llegó.
     */
    iniciarEscucha(callback) {
        // Sincronización incremental: solo se cobran los productos que cambiaron
        // (los borrados llegan por su marca en 'eliminados')
        const prod = StorageManager.escuchar(STORAGE_KEYS.PRODUCTOS, (productos) => {
            this.productos = productos.map(repararProducto);
            if (callback) callback(this.productos);
        }, { incremental: STORAGE_KEYS.PRODUCTOS, borrables: true });
        const bajas = StorageManager.escuchar(STORAGE_KEYS.BAJAS, (lista) => {
            this.bajas = lista;
            if (callback) callback(this.productos);
        }, { incremental: STORAGE_KEYS.BAJAS });   // las bajas nunca se modifican ni se borran
        this.unsubscribe = prod.detener;
        this.unsubscribeBajas = bajas.detener;
        return Promise.all([prod.primera, bajas.primera]).then(() => this.productos);
    }

    detenerEscucha() {
        if (this.unsubscribe) {
            this.unsubscribe();
        }
        if (this.unsubscribeBajas) {
            this.unsubscribeBajas();
            this.unsubscribeBajas = null;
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

    /** Aviso de clave repetida: dice QUÉ producto la usa, para encontrarlo */
    _mensajeClaveEnUso(clave, nombre) {
        return `La clave ${clave} ya la usa "${nombre}". Escribe otra clave o déjala vacía para que se asigne una.`;
    }

    /** Dentro de una transacción: falla si otro producto existente ya usa la clave */
    async _comprobarClaveLibre(tx, clave, productoId) {
        const indiceRef  = StorageManager.getDocRef(INDICE_CLAVES, clave);
        const indiceSnap = await tx.get(indiceRef);
        if (indiceSnap.exists && indiceSnap.data().productoId !== productoId) {
            const otro = await tx.get(StorageManager.getDocRef(STORAGE_KEYS.PRODUCTOS, indiceSnap.data().productoId));
            if (otro.exists && otro.data().clave === clave) {
                throw errorNegocio(this._mensajeClaveEnUso(clave, otro.data().nombre), { claveEnUso: true });
            }
        }
        return indiceRef;
    }

    // ─── CÓDIGOS INTERNOS DE 13 DÍGITOS (UX-07) ───────────────────────────

    /**
     * Dentro de una transacción: toma el siguiente código interno libre. SOLO
     * LEE; quien llama escribe `contadorRef` con `{ siguiente: siguiente + 1 }`
     * y el índice de la clave.
     */
    async _tomarCodigoInterno(tx) {
        const contadorRef = StorageManager.getDocRef(COLECCION_CONTADORES, DOC_CONTADOR_CODIGOS);
        const contadorSnap = await tx.get(contadorRef);
        let siguiente = contadorSnap.exists ? Number(contadorSnap.data().siguiente) || 1 : 1;

        for (let intento = 0; intento < INTENTOS_CODIGO; intento++, siguiente++) {
            if (siguiente > MAXIMO_SECUENCIA) break;
            const clave     = Number(codigoInternoDesdeSecuencia(siguiente, PREFIJO_REGISTRO));
            const indiceRef = StorageManager.getDocRef(INDICE_CLAVES, clave);
            const indice    = await tx.get(indiceRef);
            // Un código ya registrado a mano se salta
            if (!indice.exists) return { clave, indiceRef, contadorRef, siguiente };
        }
        throw errorNegocio('No se pudo asignar un código interno. Inténtalo de nuevo.');
    }

    /**
     * Reserva `cantidad` códigos nuevos (para imprimir etiquetas antes de que
     * existan los productos). Son de la serie 3, con contador propio: no se
     * mezclan con los que el sistema asigna solo al registrar (serie 2) ni
     * otras reservas los repiten.
     * @returns {Promise<{success: boolean, codigos?: string[], message?: string}>}
     */
    async reservarCodigos(cantidad) {
        const n = Number(cantidad);
        if (!Number.isInteger(n) || n < 1 || n > 500) {
            return { success: false, message: 'Pide entre 1 y 500 códigos' };
        }
        if (typeof navigator !== 'undefined' && navigator.onLine === false) {
            return { success: false, message: 'Para crear códigos nuevos necesitas conexión a internet (así no se repiten entre equipos).' };
        }
        return sinDuplicar(this._enCurso, 'reservar-codigos', async () => {
            try {
                const codigos = await StorageManager.runTransaction(async tx => {
                    const contadorRef = StorageManager.getDocRef(COLECCION_CONTADORES, DOC_CONTADOR_NUEVOS);
                    const snap = await tx.get(contadorRef);
                    let siguiente = snap.exists ? Number(snap.data().siguiente) || 1 : 1;
                    if (siguiente + n - 1 > MAXIMO_SECUENCIA) throw errorNegocio('Se agotó la serie de códigos internos');
                    const lista = [];
                    for (let i = 0; i < n; i++) lista.push(codigoInternoDesdeSecuencia(siguiente + i, PREFIJO_NUEVOS));
                    tx.set(contadorRef, { siguiente: siguiente + n });
                    this._auditoria?.registrarEn(tx, 'CODIGOS_GENERADOS', {
                        cantidad: n, primero: lista[0], ultimo: lista[lista.length - 1]
                    });
                    return lista;
                });
                return { success: true, codigos };
            } catch (error) {
                return resultadoError(error, 'Error al crear los códigos', 'PRD-001');
            }
        });
    }

    /**
     * Hoja de etiquetas (HTML imprimible) con el código de barras y el número
     * de los productos que tienen un código EAN-13 válido.
     * @param {Array<object>} [productos]  por defecto, todos los del inventario
     */
    generarEtiquetasProductos(productos = this.productos) {
        // La clave es numérica: un UPC-A de 12 dígitos equivale a un EAN-13 que empieza con 0
        const renglones = productos
            .filter(p => /^\d{12,13}$/.test(String(p.clave)))
            .map(p => ({
                codigo: String(p.clave).padStart(13, '0'),
                nombre: p.nombre,
                precio: p.esGranel ? undefined : p.precioVenta
            }));
        return generarPlantillaEtiquetas(
            renglones.filter(r => esEAN13Valido(r.codigo)),
            { titulo: 'Etiquetas de productos' }
        );
    }

    /** Hoja de etiquetas para una lista de códigos recién creados */
    generarEtiquetasCodigos(codigos) {
        return generarPlantillaEtiquetas(
            codigos.map(codigo => ({ codigo })),
            { titulo: 'Códigos nuevos para etiquetar', columnas: 4 }
        );
    }

    async agregar(producto) {
        let nuevoProducto;
        try {
            // Solo el nombre y el precio de venta son obligatorios. Sin clave se
            // asigna un código interno de 13 dígitos al guardar.
            const sinClave = producto.clave === undefined || producto.clave === null || String(producto.clave).trim() === '';
            nuevoProducto = convertirCampos({
                ...(sinClave ? {} : { clave: producto.clave }),
                nombre:       producto.nombre ?? '',
                precioCompra: opcionalONulo(producto.precioCompra),
                precioVenta:  producto.precioVenta ?? '',
                // Sin inventario el producto nace en 0: así aparece si algún día se reactiva
                stock:        llevaInventario() ? opcionalONulo(producto.stock) : 0,
                stockMinimo:  llevaInventario() ? producto.stockMinimo ?? '' : '',
                esGranel:     producto.esGranel ?? false
            });
            validarProducto(nuevoProducto, ['nombre', 'precioCompra', 'precioVenta', 'stock', 'stockMinimo', 'esGranel']);
        } catch (error) {
            return resultadoError(error, 'Error al registrar producto', 'PRD-002');
        }

        const claveAutomatica = nuevoProducto.clave === undefined;
        if (!claveAutomatica && this.existeClave(nuevoProducto.clave)) {
            const otro = this.obtenerPorClave(nuevoProducto.clave);
            return { success: false, claveEnUso: true, message: this._mensajeClaveEnUso(otro.clave, otro.nombre) };
        }

        const denegado = await exigirAutorizacion('crearProductos', 'registrar productos');
        if (denegado) return denegado;

        const esGranel = nuevoProducto.esGranel;
        nuevoProducto.stock = redondearCantidad(nuevoProducto.stock);
        if (nuevoProducto.stockMinimo === null) delete nuevoProducto.stockMinimo;   // sin mínimo: no se guarda el campo
        if (esGranel) nuevoProducto.precioKilo = nuevoProducto.precioVenta;

        return sinDuplicar(this._enCurso, `crear:${claveAutomatica ? 'auto:' + sinAcentos(nuevoProducto.nombre) : nuevoProducto.clave}`, async () => {
            try {
                const ref = StorageManager.getDocRef(STORAGE_KEYS.PRODUCTOS);
                let claveFinal = nuevoProducto.clave;
                await StorageManager.runTransaction(async tx => {
                    // ── Lecturas ──
                    let indiceRef, contadorRef = null, siguiente = null;
                    if (claveAutomatica) {
                        ({ clave: claveFinal, indiceRef, contadorRef, siguiente } = await this._tomarCodigoInterno(tx));
                    } else {
                        claveFinal = nuevoProducto.clave;
                        indiceRef  = await this._comprobarClaveLibre(tx, claveFinal, ref.id);
                    }

                    // ── Escrituras ──
                    if (contadorRef) tx.set(contadorRef, { siguiente: siguiente + 1 });
                    tx.set(ref, {
                        ...nuevoProducto,
                        clave: claveFinal,
                        createdAt: StorageManager.marcaServidor(),
                        updatedAt: StorageManager.marcaServidor()
                    });
                    tx.set(indiceRef, { productoId: ref.id });

                    // ── Auditoría: dentro de la MISMA transacción (K-06) ──
                    this._auditoria?.registrarEn(tx, 'PRODUCTO_CREAR', {
                        clave:        claveFinal,
                        nombre:       nuevoProducto.nombre,
                        precioCompra: `$${nuevoProducto.precioCompra.toFixed(2)}`,
                        precioVenta:  `$${nuevoProducto.precioVenta.toFixed(2)}`,
                        ...(llevaInventario() && { stock: `${nuevoProducto.stock}${esGranel ? ' kg' : ' uds'}` }),
                        tipo:         esGranel ? 'Granel' : 'Normal'
                    });
                });
                return {
                    success: true, message: 'Producto registrado exitosamente',
                    id: ref.id, clave: claveFinal, claveAutomatica
                };
            } catch (error) {
                if (error?.claveEnUso) return { success: false, claveEnUso: true, message: error.message };
                return resultadoError(error, 'Error al registrar producto', 'PRD-002');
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
            if (!llevaInventario()) {
                // Existencias congeladas: no se editan. Solo se reinician si el producto
                // cambia entre pieza y granel, porque la cantidad guardada ya no significa nada.
                if (!base.datosDanados?.includes(ETIQUETAS_CAMPO.stock)) delete campos.stock;
                delete campos.stockMinimo;
                if (campos.esGranel !== undefined && campos.esGranel !== aBooleano(base.esGranel)) {
                    campos.stock = 0;
                    campos.stockMinimo = null;
                }
            }
            cambiosPedidos = Object.fromEntries(Object.entries(campos).filter(([k, v]) =>
                // Un dato dañado se guarda aunque se deje el 0 con el que se muestra (D-03)
                v !== valorDe(base, k) || base.datosDanados?.includes(ETIQUETAS_CAMPO[k])
            ));
        } catch (error) {
            return resultadoError(error, 'Error al actualizar producto', 'PRD-003');
        }

        if (Object.keys(cambiosPedidos).length === 0) {
            return { success: true, message: 'Sin cambios que guardar' };
        }

        const claveNueva = cambiosPedidos.clave;
        if (claveNueva !== undefined && this.existeClave(claveNueva, productoId)) {
            const otro = this.obtenerPorClave(claveNueva);
            return { success: false, claveEnUso: true, message: `La clave ${claveNueva} ya la usa "${otro.nombre}". Escribe otra.` };
        }

        // Cambiar un precio exige la autorización del servidor (también lo exigen las reglas)
        // Pasar a granel también escribe precioKilo: cuenta como cambio de precio
        if (CAMPOS_PRECIO.some(c => cambiosPedidos[c] !== undefined) || cambiosPedidos.esGranel === true) {
            const denegado = await exigirAutorizacion('editarProductos', 'cambiar precios');
            if (denegado) return denegado;
        } else if (claveNueva !== undefined) {
            // Renombrar la clave también corrige catálogos y pedidos, que piden permiso en el servidor
            const denegado = await exigirAutorizacion('editarProductos', 'cambiar la clave de un producto');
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
                    const { datosDanados: _danados, ...actual } = repararProducto(snap.data());

                    for (const [campo, valor] of Object.entries(cambiosPedidos)) {
                        const deBase   = valorDe(base, campo);
                        const deServer = valorDe(actual, campo);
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
                    // precioKilo solo acompaña a un cambio de precio o de tipo: escribirlo
                    // en cualquier edición (nombre, stock) lo vuelve un "cambio de precio"
                    // para firestore.rules y un perfil sin ese permiso no podría guardar
                    // productos antiguos cuyo precioKilo no coincida (auditoría A-09)
                    if (resultado.esGranel && (cambiosPedidos.precioVenta !== undefined || cambiosPedidos.esGranel !== undefined)) {
                        escritura.precioKilo = resultado.precioVenta;
                    }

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
                return resultadoError(error, 'Error al actualizar producto', 'PRD-003');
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

    // ─── LLEGÓ MERCANCÍA (UX-06) ───────────────────────────────────────────

    /**
     * Registra la entrada de mercancía sin crear un pedido: suma el stock de
     * todas las líneas en UNA transacción y, si se pide, actualiza el costo.
     *
     * @param {Array<{productoId: string, cantidad: number|string, costo?: number|string|null,
     *                actualizarCosto?: boolean}>} lineas
     * @param {{proveedorId?: string|null, proveedorNombre?: string|null}} [opciones]
     *   proveedor opcional: queda ligado a la entrada
     */
    async registrarLlegada(lineas, { proveedorId = null, proveedorNombre = null } = {}) {
        if (!Array.isArray(lineas) || lineas.length === 0) {
            return { success: false, message: 'Agrega al menos un producto' };
        }

        // 1) Validar y juntar las líneas repetidas del mismo producto
        const porProducto = new Map();
        try {
            for (const l of lineas) {
                const producto = this.obtenerPorId(l.productoId);
                if (!producto) throw errorNegocio('Un producto de la lista ya no existe');
                const cantidad = leerNumero(l.cantidad);
                if (!(cantidad > 0)) throw errorNegocio(`La cantidad de "${producto.nombre}" debe ser mayor a 0`);
                exigirTope(cantidad, LIMITES.cantidad, `La cantidad de "${producto.nombre}"`);
                if (!producto.esGranel && !Number.isInteger(cantidad)) {
                    throw errorNegocio(`"${producto.nombre}" se cuenta por piezas: la cantidad debe ser un número entero`);
                }
                const costoTexto = l.costo === undefined || l.costo === null || String(l.costo).trim() === '' ? null : leerNumero(l.costo);
                if (costoTexto !== null && !(costoTexto >= 0)) {
                    throw errorNegocio(`El costo de "${producto.nombre}" debe ser un número mayor o igual a 0`);
                }
                if (costoTexto !== null) exigirTope(costoTexto, LIMITES.precio, `El costo de "${producto.nombre}"`);
                const previo = porProducto.get(producto.id);
                if (previo) {
                    previo.cantidad += cantidad;
                    if (costoTexto !== null) { previo.costo = costoTexto; previo.actualizarCosto = previo.actualizarCosto || l.actualizarCosto === true; }
                } else {
                    porProducto.set(producto.id, {
                        productoId: producto.id, cantidad, costo: costoTexto,
                        actualizarCosto: l.actualizarCosto === true && costoTexto !== null
                    });
                }
            }
        } catch (error) {
            return resultadoError(error, 'Error al registrar la mercancía', 'PRD-004');
        }
        const entradas = [...porProducto.values()];

        // 2) Cambiar un costo exige la autorización de NIP
        const cambiaCostos = entradas.some(e => e.actualizarCosto &&
            e.costo !== this.obtenerPorId(e.productoId).precioCompra);
        if (cambiaCostos) {
            const denegado = await exigirAutorizacion('recibirMercancia', 'actualizar costos');
            if (denegado) return denegado;
        }

        return sinDuplicar(this._enCurso, 'llegada-mercancia', async () => {
            try {
                const usuario = window.appInstance?.usuariosManager?.obtenerUsuarioActual?.() || null;
                const resumen = await StorageManager.runTransaction(async tx => {
                    // ── Lecturas ──
                    const refs  = entradas.map(e => StorageManager.getDocRef(STORAGE_KEYS.PRODUCTOS, e.productoId));
                    const snaps = [];
                    for (const ref of refs) snaps.push(await tx.get(ref));
                    const conInventario = await StorageManager.llevaInventarioEn(tx);

                    // ── Escrituras ──
                    const items = [];
                    let totalCosto = 0;
                    entradas.forEach((e, i) => {
                        const snap = snaps[i];
                        if (!snap.exists) throw errorNegocio('Un producto de la lista ya no existe');
                        const actual   = snap.data();
                        const stockNuevo = redondearCantidad((Number(actual.stock) || 0) + e.cantidad);
                        const cambio = conInventario ? { stock: stockNuevo } : {};

                        const costoAnterior = Number(actual.precioCompra) || 0;
                        const costoCambia = e.actualizarCosto && e.costo !== costoAnterior;
                        if (costoCambia) cambio.precioCompra = e.costo;
                        if (Object.keys(cambio).length) tx.update(refs[i], { ...cambio, updatedAt: StorageManager.marcaServidor() });

                        if (e.costo !== null) totalCosto += e.costo * e.cantidad;
                        items.push({
                            productoId: e.productoId, clave: actual.clave, nombre: actual.nombre,
                            esGranel: aBooleano(actual.esGranel),
                            cantidad: e.cantidad, ...(conInventario && { stockAntes: Number(actual.stock) || 0, stockDespues: stockNuevo }),
                            costo: e.costo, costoAnterior, costoActualizado: costoCambia
                        });
                        if (costoCambia) {
                            this._auditoria?.registrarEn(tx, 'PRODUCTO_EDITAR_PRECIO', {
                                clave: actual.clave, nombre: actual.nombre, origen: 'Llegó mercancía',
                                precioCompraAntes:   `$${costoAnterior.toFixed(2)}`,
                                precioCompraDespues: `$${e.costo.toFixed(2)}`
                            });
                        }
                    });

                    const entradaRef = StorageManager.getDocRef(COLECCION_ENTRADAS);
                    tx.set(entradaRef, {
                        fecha:           new Date().toISOString(),
                        proveedorId,
                        proveedorNombre,
                        usuario:         usuario ? { id: usuario.id ?? null, nombre: usuario.nombre ?? '', rol: usuario.rol ?? '' } : null,
                        items,
                        totalCosto:      Math.round((totalCosto + Number.EPSILON) * 100) / 100,
                        createdAt:       StorageManager.marcaServidor()
                    });
                    this._auditoria?.registrarEn(tx, 'MERCANCIA_ENTRADA', {
                        productos: items.length,
                        detalle:   items.map(it => `${it.nombre} +${it.cantidad}${it.esGranel ? ' kg' : ''}`).join(', ').slice(0, 300),
                        proveedor: proveedorNombre || 'Sin proveedor'
                    });
                    return items;
                });

                return {
                    success: true,
                    message: `Mercancía registrada (${resumen.length} producto${resumen.length === 1 ? '' : 's'})`,
                    items: resumen
                };
            } catch (error) {
                return resultadoError(error, 'Error al registrar la mercancía', 'PRD-004');
            }
        });
    }

    // ─── CARGA DE PAQUETES (V 1.1) ─────────────────────────────────────────

    /**
     * Carga muchos productos de una vez (paquete canjeado con clave). Cada fila:
     *   { accion: 'crear',      clave?, nombre, precioCompra, precioVenta, stock, esGranel, renglon? }
     *     renglon: posición en el paquete. Con ella el producto recibe un id fijo
     *     (B-04): cargar el mismo paquete dos veces, o desde dos equipos a la
     *     vez, no puede duplicarlo; lo que ya existe se salta.
     *   { accion: 'actualizar', productoId, nombre, precioCompra, precioVenta }
     * Al actualizar se conservan el stock, la clave y el tipo del producto.
     * Se guarda en tandas atómicas: si una falla, las anteriores ya quedaron y
     * se puede repetir (lo ya creado aparece como "ya existe").
     *
     * @param {Array<object>} filas
     * @param {{ origen?: string, alAvanzar?: (hechos:number, total:number) => void }} [opciones]
     * @returns {Promise<{success:boolean, message:string, creados?:number, actualizados?:number, repetidos?:number}>}
     */
    async importarLote(filas, { origen = 'paquete', alAvanzar = null } = {}) {
        if (!Array.isArray(filas) || filas.length === 0) return { success: false, message: 'No hay productos que cargar' };
        if (!StorageManager.hayRed()) return { success: false, message: 'Para cargar el paquete necesitas conexión a internet' };

        // ── Validación completa antes de escribir nada ──
        const crear = [], actualizar = [], errores = [];
        const clavesLote = new Set();
        filas.forEach((f, i) => {
            const etiqueta = `Renglón ${i + 1}${f.nombre ? ` (${f.nombre})` : ''}`;
            try {
                if (f.accion === 'actualizar') {
                    const actual = this.obtenerPorId(f.productoId);
                    if (!actual) throw errorNegocio('el producto ya no existe');
                    const campos = convertirCampos({ nombre: f.nombre ?? '', precioCompra: opcionalONulo(f.precioCompra), precioVenta: f.precioVenta ?? '' });
                    validarProducto({ ...campos, esGranel: aBooleano(actual.esGranel) }, ['nombre', 'precioCompra', 'precioVenta']);
                    actualizar.push({ productoId: f.productoId, campos, esGranel: aBooleano(actual.esGranel) });
                    return;
                }
                const sinClave = esVacio(f.clave);
                const p = convertirCampos({
                    ...(sinClave ? {} : { clave: f.clave }),
                    nombre: f.nombre ?? '', precioCompra: opcionalONulo(f.precioCompra),
                    precioVenta: f.precioVenta ?? '', stock: llevaInventario() ? opcionalONulo(f.stock) : 0, esGranel: f.esGranel ?? false
                });
                validarProducto(p, ['nombre', 'precioCompra', 'precioVenta', 'stock', 'esGranel']);
                if (p.clave !== undefined) {
                    if (this.existeClave(p.clave)) throw errorNegocio(`la clave ${p.clave} ya está en uso`);
                    if (clavesLote.has(p.clave)) throw errorNegocio(`la clave ${p.clave} está repetida en la lista`);
                    clavesLote.add(p.clave);
                }
                p.stock = redondearCantidad(p.stock);
                if (p.esGranel) p.precioKilo = p.precioVenta;
                if (Number.isInteger(f.renglon)) p.origenRenglon = f.renglon;
                crear.push(p);
            } catch (error) {
                errores.push(`${etiqueta}: ${error.esNegocio ? error.message : 'datos no válidos'}`);
            }
        });
        if (errores.length) {
            const primeros = errores.slice(0, 3).join(' · ');
            return { success: false, message: `Corrige ${errores.length} renglón(es): ${primeros}${errores.length > 3 ? '…' : ''}`, errores };
        }

        if (crear.length) {
            const denegado = await exigirAutorizacion('crearProductos', 'registrar productos');
            if (denegado) return denegado;
        }
        // Cambiar precios de productos existentes exige la autorización del servidor
        if (actualizar.length) {
            const denegado = await exigirAutorizacion('editarProductos', 'actualizar precios');
            if (denegado) return denegado;
        }

        return sinDuplicar(this._enCurso, 'importar-lote', async () => {
            const TANDA = 120;   // 2 escrituras por producto + contador + auditoría < 500
            const total = crear.length + actualizar.length;
            let creados = 0, actualizados = 0, repetidos = 0;
            try {
                for (let i = 0; i < crear.length; i += TANDA) {
                    const tanda = crear.slice(i, i + TANDA);
                    const nuevos = await this._crearTanda(tanda, origen);
                    creados += nuevos;
                    repetidos += tanda.length - nuevos;
                    alAvanzar?.(creados + repetidos, total);
                }
                for (let i = 0; i < actualizar.length; i += TANDA * 2) {
                    const tanda = actualizar.slice(i, i + TANDA * 2);
                    await this._actualizarTanda(tanda, origen);
                    actualizados += tanda.length;
                    alAvanzar?.(creados + repetidos + actualizados, total);
                }
                return {
                    success: true, creados, actualizados, repetidos,
                    message: `Listo: ${creados} producto(s) nuevos${actualizados ? ` y ${actualizados} actualizado(s)` : ''}`
                        + (repetidos ? `. ${repetidos} ya estaban cargados y no se repitieron` : '')
                };
            } catch (error) {
                const r = resultadoError(error, 'Error al cargar los productos', 'PRD-005');
                if (creados + actualizados > 0) {
                    r.message = `Se cargaron ${creados + actualizados} de ${total}. ${r.message} Vuelve a abrir el paquete para cargar el resto.`;
                }
                return { ...r, creados, actualizados };
            }
        });
    }

    /** Una tanda de altas en una transacción: primero todas las lecturas, luego las escrituras */
    async _crearTanda(tandaCompleta, origen) {
        const refDe = p => p.origenRenglon === undefined
            ? StorageManager.getDocRef(STORAGE_KEYS.PRODUCTOS)
            : StorageManager.getDocRef(STORAGE_KEYS.PRODUCTOS, `${origen.replace(/[^A-Za-z0-9]/g, '-')}-${p.origenRenglon}`);
        return StorageManager.runTransaction(async tx => {
            // ── Lecturas ──
            // Lo que otro equipo (o un intento anterior) ya cargó de este paquete se salta
            const refs = new Map(tandaCompleta.map(p => [p, refDe(p)]));
            const previos = await Promise.all(tandaCompleta.map(p =>
                p.origenRenglon === undefined ? null : tx.get(refs.get(p))));
            const tanda = tandaCompleta.filter((_, i) => !previos[i]?.exists);
            if (tanda.length === 0) return 0;
            const conClave = tanda.filter(p => p.clave !== undefined);
            const indices = await Promise.all(conClave.map(async p => {
                const ref = StorageManager.getDocRef(INDICE_CLAVES, p.clave);
                const snap = await tx.get(ref);
                if (snap.exists) {
                    const otro = await tx.get(StorageManager.getDocRef(STORAGE_KEYS.PRODUCTOS, snap.data().productoId));
                    if (otro.exists && otro.data().clave === p.clave) throw errorNegocio(`La clave ${p.clave} ya está en uso`);
                }
                return ref;
            }));
            const indicePorClave = new Map(conClave.map((p, i) => [p.clave, indices[i]]));

            // Códigos internos para los que no traen clave: se leen en serie
            const sinClave = tanda.filter(p => p.clave === undefined);
            let contadorRef = null, siguiente = null;
            const automaticas = [];
            if (sinClave.length) {
                contadorRef = StorageManager.getDocRef(COLECCION_CONTADORES, DOC_CONTADOR_CODIGOS);
                const contadorSnap = await tx.get(contadorRef);
                siguiente = contadorSnap.exists ? Number(contadorSnap.data().siguiente) || 1 : 1;
                let saltos = 0;
                while (automaticas.length < sinClave.length) {
                    if (siguiente > MAXIMO_SECUENCIA || saltos > INTENTOS_CODIGO) {
                        throw errorNegocio('No se pudieron asignar códigos internos. Inténtalo de nuevo.');
                    }
                    const clave = Number(codigoInternoDesdeSecuencia(siguiente, PREFIJO_REGISTRO));
                    const ref = StorageManager.getDocRef(INDICE_CLAVES, clave);
                    siguiente++;
                    if ((await tx.get(ref)).exists) { saltos++; continue; }
                    automaticas.push({ clave, ref });
                }
            }

            // ── Escrituras ──
            if (contadorRef) tx.set(contadorRef, { siguiente });
            let a = 0;
            for (const p of tanda) {
                const ref = refs.get(p);
                let clave = p.clave, indiceRef = indicePorClave.get(p.clave);
                if (clave === undefined) ({ clave, ref: indiceRef } = automaticas[a++]);
                tx.set(ref, {
                    ...p, clave, origen,
                    createdAt: StorageManager.marcaServidor(),
                    updatedAt: StorageManager.marcaServidor()
                });
                tx.set(indiceRef, { productoId: ref.id });
            }
            this._auditoria?.registrarEn(tx, 'PRODUCTOS_IMPORTAR', {
                origen, cantidad: tanda.length,
                primero: tanda[0].nombre, ultimo: tanda[tanda.length - 1].nombre
            });
            return tanda.length;
        });
    }

    /** Una tanda de actualizaciones de nombre y precios (conserva stock, clave y tipo) */
    async _actualizarTanda(tanda, origen) {
        await StorageManager.runTransaction(async tx => {
            const refs = tanda.map(u => StorageManager.getDocRef(STORAGE_KEYS.PRODUCTOS, u.productoId));
            const snaps = await Promise.all(refs.map(r => tx.get(r)));
            snaps.forEach((s, i) => { if (!s.exists) throw errorNegocio(`El producto "${tanda[i].campos.nombre}" ya no existe`); });
            tanda.forEach((u, i) => {
                const escritura = { ...u.campos, updatedAt: StorageManager.marcaServidor() };
                if (u.esGranel) escritura.precioKilo = u.campos.precioVenta;
                tx.update(refs[i], escritura);
            });
            this._auditoria?.registrarEn(tx, 'PRODUCTOS_ACTUALIZAR_PAQUETE', { origen, cantidad: tanda.length });
        });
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
                // A-12: los pedidos se consultan fuera de la transacción (Firestore no deja
                // consultar dentro). Un pedido nuevo «toca» el producto: si cambió desde
                // antes de consultar, se vuelve a revisar en lugar de borrar.
                const ref = StorageManager.getDocRef(STORAGE_KEYS.PRODUCTOS, productoId);
                const version = snap => snap.data()?.updatedAt?.valueOf?.() ?? null;
                const antes = version(await ref.get({ source: 'server' }));
                const dependencias = await this._buscarDependencias(producto);
                if (dependencias.pedidos.length > 0) {
                    const nombres = [...new Set(dependencias.pedidos.map(p => p.proveedorNombre))].join(', ');
                    return {
                        success: false,
                        message: `No se puede eliminar "${producto.nombre}": está en ${dependencias.pedidos.length} pedido(s) pendiente(s) (${nombres}). Recíbelos, edítalos o elimínalos primero.`
                    };
                }

                await StorageManager.runTransaction(async tx => {
                    const snap = await tx.get(ref);
                    if (!snap.exists) throw errorNegocio('El producto ya había sido eliminado');
                    if (version(snap) !== antes) {
                        throw errorNegocio(`"${producto.nombre}" cambió en este momento (una venta o un pedido). Inténtalo de nuevo.`);
                    }
                    const actual = { ...snap.data(), id: productoId };

                    const indiceRef  = StorageManager.getDocRef(INDICE_CLAVES, actual.clave);
                    const indiceSnap = await tx.get(indiceRef);
                    const referencias = await this._prepararReferencias(tx, dependencias, actual, actual.clave);

                    tx.delete(ref);
                    StorageManager.marcarEliminado(tx, STORAGE_KEYS.PRODUCTOS, productoId);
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
                return resultadoError(error, 'Error al eliminar producto', 'PRD-006');
            }
        });
    }

    buscar(termino) {
        const busqueda = sinAcentos(termino);
        return this.productos.filter(p =>
            sinAcentos(p.nombre).includes(busqueda) ||
            String(p.clave ?? '').includes(busqueda)
        );
    }

    /**
     * Sugerencias mientras se escribe (UX-02): un solo cuadro para código o
     * nombre. Sin acentos ni mayúsculas; varias palabras deben aparecer todas.
     * Orden: código exacto, código que empieza así, nombre que empieza así,
     * nombre que contiene las palabras.
     */
    buscarSugerencias(termino, limite = 8) {
        const q = sinAcentos(termino);
        if (!q) return [];
        const palabras = q.split(/\s+/);

        const puntuados = [];
        for (const p of this.productos) {
            const clave  = String(p.clave ?? '');
            const nombre = sinAcentos(p.nombre);
            let puntos = 0;
            if (clave === q)                                    puntos = 100;
            else if (/^\d+$/.test(q) && clave.startsWith(q))   puntos = 80;
            else if (nombre.startsWith(q))                      puntos = 60;
            else if (palabras.every(w => nombre.includes(w)))   puntos = nombre.split(/\s+/).some(w => w.startsWith(palabras[0])) ? 45 : 40;
            else if (q.length >= 3 && clave.includes(q))        puntos = 30;
            if (puntos > 0) puntuados.push({ p, puntos });
        }
        return puntuados
            .sort((a, b) => b.puntos - a.puntos || String(a.p.nombre).localeCompare(String(b.p.nombre)))
            .slice(0, limite)
            .map(x => x.p);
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

    // ─── BAJA DE INVENTARIO / MERMAS (N-03) ───────────────────────────────
    // Sacar producto del inventario por una razón (dañado, caducado, consumo
    // propio…) NO es "editar el stock": queda con motivo y con el costo que se
    // perdió, y se ve en el resumen del día. La colección es solo de agregar.

    /** Bajas de un día (el de hoy por omisión) */
    obtenerBajasPorFecha(fecha = new Date()) {
        return this.bajas.filter(b => mismoDia(b.fecha, fecha))
            .sort((a, b) => new Date(b.fecha) - new Date(a.fecha));
    }

    /** Costo que se perdió en mermas de un día */
    costoMermasDelDia(fecha = new Date()) {
        return redondearMoneda(this.obtenerBajasPorFecha(fecha)
            .reduce((s, b) => s + (Number(b.costoPerdido) || 0), 0));
    }

    /** Vista previa del costo perdido para la pantalla (sin guardar nada) */
    costoDeBaja(productoId, cantidad) {
        const producto = this.obtenerPorId(productoId);
        const n = leerNumero(cantidad);
        if (!producto || !(n > 0)) return 0;
        return redondearMoneda(n * (Number(producto.precioCompra) || 0));
    }

    /**
     * @param {{productoId: string, cantidad: number|string, motivo: keyof typeof MOTIVOS_BAJA, nota?: string}} datos
     */
    async registrarBaja({ productoId, cantidad, motivo, nota = '' }) {
        return sinDuplicar(this._enCurso, `baja:${productoId}`, async () => {
            try {
                if (!Object.keys(MOTIVOS_BAJA).includes(motivo)) throw errorNegocio('Elige el motivo de la baja');
                const detalle = String(nota ?? '').trim().replace(/\s+/g, ' ');
                if (detalle.length > 120) throw errorNegocio('La nota no puede pasar de 120 caracteres');
                if (motivo === 'otro' && !detalle) throw errorNegocio('Explica el motivo en la nota');
                const local = this.obtenerPorId(productoId);
                if (!local) throw errorNegocio('Producto no encontrado');
                const n = leerNumero(cantidad);
                if (!(n > 0)) throw errorNegocio('La cantidad debe ser mayor a 0');
                if (!local.esGranel && !Number.isInteger(n)) {
                    throw errorNegocio('Este producto se cuenta por piezas: la cantidad debe ser un número entero');
                }
                const cant = redondearCantidad(n);
                exigirTope(cant, LIMITES.cantidad, 'La cantidad');

                const usuario = perfilActual();
                const productoRef = StorageManager.getDocRef(STORAGE_KEYS.PRODUCTOS, productoId);
                const bajaRef = StorageManager.getDocRef(STORAGE_KEYS.BAJAS);

                const baja = await StorageManager.runTransaction(async (tx) => {
                    const snap = await tx.get(productoRef);
                    if (!snap.exists) throw errorNegocio('El producto ya no existe');
                    const conInventario = await StorageManager.llevaInventarioEn(tx);
                    const actual = snap.data();
                    const stock = Number(actual.stock) || 0;
                    const unidad = actual.esGranel ? 'kg' : 'unidades';
                    if (conInventario && !(stock > 0)) throw errorNegocio(`"${actual.nombre}" no tiene existencias registradas para dar de baja`);
                    if (conInventario && cant > stock) throw errorNegocio(`Solo hay ${redondearCantidad(stock)} ${unidad} de "${actual.nombre}"`);

                    const costoUnitario = Number(actual.precioCompra) || 0;
                    const costoPerdido  = redondearMoneda(cant * costoUnitario);
                    const stockDespues  = redondearCantidad(stock - cant);
                    const documento = {
                        fecha: new Date().toISOString(),
                        productoId, clave: actual.clave, nombre: actual.nombre, esGranel: Boolean(actual.esGranel),
                        cantidad: cant, motivo, ...(detalle && { nota: detalle }),
                        costoUnitario, costoPerdido, ...(conInventario && { stockAntes: redondearCantidad(stock), stockDespues }), usuario
                    };

                    if (conInventario) tx.update(productoRef, { stock: stockDespues, updatedAt: StorageManager.marcaServidor() });
                    tx.set(bajaRef, { ...documento, createdAt: StorageManager.marcaServidor(), updatedAt: StorageManager.marcaServidor() });
                    this._auditoria?.registrarEn(tx, 'BAJA_INVENTARIO', {
                        clave: actual.clave, producto: actual.nombre, cantidad: `${cant} ${unidad}`,
                        motivo: MOTIVOS_BAJA[motivo], ...(detalle && { nota: detalle }),
                        costoPerdido: `$${costoPerdido.toFixed(2)}`,
                        ...(conInventario && { stock: `${redondearCantidad(stock)} → ${stockDespues}` })
                    }, usuario);
                    return documento;
                });
                return {
                    success: true, baja: { ...baja, id: bajaRef.id },
                    message: `Baja registrada: ${baja.cantidad} ${baja.esGranel ? 'kg' : 'u.'} de "${baja.nombre}"${veCostos() ? ` ($${baja.costoPerdido.toFixed(2)} de costo)` : ''}`
                };
            } catch (error) {
                return resultadoError(error, 'No se pudo registrar la baja', 'PRD-007');
            }
        });
    }

    // ─── EXPORTAR INVENTARIO A CSV (F-04) ─────────────────────────────────

    /**
     * Una fila por producto; los importes salen como números para poder sumarlos en la hoja.
     * Costo, valor a costo y margen solo salen para quien puede verlos (P-01).
     * Sin inventario es la lista de precios: no lleva existencias ni su valor.
     */
    generarCSVInventario(conExistencias = llevaInventario()) {
        const conCostos = veCostos();
        const DE_EXISTENCIAS = ['Existencias', 'Por conciliar', 'Mínimo', 'Valor a costo', 'Valor a venta'];
        const columnas = [['Clave'], ['Nombre'], ['Tipo'], ['Costo', true], ['Precio de venta'], ['Existencias'],
            ['Por conciliar'], ['Mínimo'], ['Valor a costo', true], ['Valor a venta'], ['Margen %', true]];
        const visibles = fila => fila.filter((_, i) =>
            (conCostos || !columnas[i][1]) && (conExistencias || !DE_EXISTENCIAS.includes(columnas[i][0])));
        const encabezados = visibles(columnas.map(([titulo]) => titulo));
        const dinero = n => Math.round((Number(n) + Number.EPSILON) * 100) / 100;
        const filas = this.productos.map(p => {
            const visible = stockVisible(p);
            const costo = Number(p.precioCompra) || 0;
            const venta = Number(p.precioVenta) || 0;
            return visibles([
                String(p.clave), p.nombre, p.esGranel ? 'Granel (kg)' : 'Pieza',
                dinero(costo), dinero(venta), visible,
                Number(p.stock) < 0 ? Math.abs(Number(p.stock)) : 0,
                (p.stockMinimo ?? null),
                dinero(costo * visible), dinero(venta * visible),
                costo > 0 ? Math.round(((venta - costo) / costo) * 1000) / 10 : null
            ]);
        });
        return aCSV(encabezados, filas);
    }

    descargarInventarioCSV(conExistencias = llevaInventario()) {
        const f = new Date();
        const nombre = `${conExistencias ? 'INVENTARIO' : 'PRODUCTOS'}_${f.getFullYear()}-${String(f.getMonth() + 1).padStart(2, '0')}-${String(f.getDate()).padStart(2, '0')}.csv`;
        descargarCSV(this.generarCSVInventario(conExistencias), nombre);
        this._auditoria?.registrar('INVENTARIO_EXPORTADO', { formato: 'CSV', productos: this.productos.length });
    }

    /**
     * Productos vendidos sin existencias registradas (stock negativo). Su
     * cantidad real es desconocida hasta que se cuenten y se corrija el stock.
     */
    obtenerPorConciliar() {
        return llevaInventario() ? this.productos.filter(p => Number(p.stock) < 0) : [];
    }

    generarArchivoAlmacen() {
        const conCostos = veCostos();
        const conExistencias = llevaInventario();
        // Un stock negativo (por conciliar) no resta valor al inventario
        const totalCompra = this.productos.reduce((sum, p) => sum + (p.precioCompra * stockVisible(p)), 0);
        const totalVenta  = this.productos.reduce((sum, p) => sum + (p.precioVenta  * stockVisible(p)), 0);

        return `${conExistencias ? 'INVENTARIO COMPLETO DE ALMACÉN' : 'LISTA DE PRODUCTOS Y PRECIOS'}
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
${conCostos ? `Precio Compra: $${p.precioCompra.toFixed(2)}${p.esGranel ? '/kg' : ''}\n` : ''}Precio Venta: ${tipoPrecio}
${conExistencias ? `Stock: ${tipoStock}\n` : ''}${conCostos ? `Margen: $${margen.toFixed(2)} (${porcentaje}%)\n` : ''}------------------------------------------------`;
}).join('\n')}

RESUMEN:
Total de productos: ${this.productos.length}
Productos a granel: ${this.productos.filter(p => p.esGranel).length}
${conExistencias && conCostos ? `Valor de inventario (compra): $${totalCompra.toFixed(2)}\n` : ''}${conExistencias ? `Valor de inventario (venta): $${totalVenta.toFixed(2)}\n` : ''}`;
    }

    descargarArchivoAlmacen() {
        const contenido     = this.generarArchivoAlmacen();
        const fecha         = new Date();
        const nombreArchivo = `${llevaInventario() ? 'ALMACEN' : 'PRODUCTOS'}_${fecha.getDate()}-${fecha.getMonth()+1}-${fecha.getFullYear()}_${fecha.getHours()}-${fecha.getMinutes()}.txt`;

        descargarArchivoTexto(contenido, nombreArchivo);
    }
}