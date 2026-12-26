// proveedores.js - Módulo para gestión de proveedores con Firestore

import { StorageManager, STORAGE_KEYS } from './storage.js';
import { VENTANA_COMPRAS_DIAS, inicioDeVentanaISO } from './historial.js';
import {
    leerNumero, leerClave, redondearCantidad, fechaLocalDesdeISO, aFechaISOLocal,
    esFechaISOValida, errorNegocio, resultadoError, sinDuplicar, exigirAutorizacion
} from './util.js';
import { LIMITES, exigirLargo } from './limites.js';

const ETIQUETAS_CAMPO = {
    nombre: 'nombre', telefono: 'teléfono', email: 'email', tipoReparto: 'tipo de reparto',
    diasReparto: 'los días de reparto', frecuenciaReparto: 'la frecuencia',
    fechaVisita: 'la fecha de visita', visitaRealizada: 'el estado de la visita'
};

const igual = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

const normalizarDias = dias => [...new Set((dias || []).map(Number))]
    .filter(d => Number.isInteger(d) && d >= 0 && d <= 6)
    .sort((a, b) => a - b);

/** ¿La entrada de catálogo `ref` corresponde a este producto? */
const mismaReferencia = (ref, clave, productoId) => (ref.productoId && productoId)
    ? ref.productoId === productoId
    : Number(ref.productoClave) === clave;

const inicioDelDia = fecha => new Date(fecha.getFullYear(), fecha.getMonth(), fecha.getDate());
const sumarDias    = (fecha, n) => new Date(fecha.getFullYear(), fecha.getMonth(), fecha.getDate() + n);
const lunesDe      = fecha => sumarDias(fecha, -((fecha.getDay() + 6) % 7));

export class ProveedoresManager {
    constructor() {
        this.proveedores = [];
        this.unsubscribe = null;
        this._auditoria  = null;

        // ── Historial de visitas (colección independiente 'visitasProveedor') ──
        this.visitas            = [];
        this.unsubscribeVisitas = null;

        this._enCurso = new Set();
    }

    setAuditoriaManager(mgr) { this._auditoria = mgr; }

    /** Escucha los proveedores; la promesa se cumple con la primera carga */
    iniciarEscucha(callback) {
        const escucha = StorageManager.escuchar(STORAGE_KEYS.PROVEEDORES, (proveedores) => {
            this.proveedores = proveedores;
            if (callback) callback(proveedores);
        }, { incremental: STORAGE_KEYS.PROVEEDORES, borrables: true });
        this.unsubscribe = escucha.detener;
        return escucha.primera;
    }

    detenerEscucha() {
        if (this.unsubscribe) this.unsubscribe();
    }

    obtenerTodos()   { return this.proveedores; }
    obtenerPorId(id) { return this.proveedores.find(p => p.id === id); }

    esFechaValida(fechaStr) {
        if (!esFechaISOValida(fechaStr)) return false;
        return fechaLocalDesdeISO(fechaStr) >= inicioDelDia(new Date());
    }

    _validarFechaNueva(fecha) {
        if (!esFechaISOValida(fecha)) throw errorNegocio('Indica una fecha de visita válida');
        if (!this.esFechaValida(fecha)) throw errorNegocio('No se pueden agendar visitas en fechas pasadas');
    }

    _validarLargos({ nombre, telefono, email }) {
        exigirLargo(nombre, LIMITES.nombreProveedor, 'El nombre');
        exigirLargo(telefono, LIMITES.telefono, 'El teléfono');
        exigirLargo(email, LIMITES.email, 'El correo');
    }

    async agregar(proveedor) {
        const nombre = String(proveedor.nombre ?? '').trim();
        const denegado = await exigirAutorizacion('crearProveedores', 'registrar proveedores');
        if (denegado) return denegado;

        return sinDuplicar(this._enCurso, `crear:${nombre.toLowerCase()}`, async () => {
            try {
                if (!nombre) throw errorNegocio('El nombre del proveedor es obligatorio');
                this._validarLargos({ nombre, telefono: proveedor.telefono, email: proveedor.email });
                this._validarFechaNueva(proveedor.fechaVisita);

                const nuevoProveedor = {
                    nombre,
                    telefono:          String(proveedor.telefono ?? '').trim(),
                    email:             String(proveedor.email ?? '').trim(),
                    fechaVisita:       proveedor.fechaVisita,
                    visitaRealizada:   false,
                    tipoReparto:       proveedor.tipoReparto === 'constante' ? 'constante' : 'manual',
                    diasReparto:       normalizarDias(proveedor.diasReparto),
                    frecuenciaReparto: Number(proveedor.frecuenciaReparto) || 1,
                    productosAsociados: [],  // catálogo: [{ productoId, productoClave }] — el precio SIEMPRE se lee de Productos
                    listasFrecuentes:   []   // [{ id, nombre, items: [{ productoId, productoClave, cantidad }] }]
                };
                if (nuevoProveedor.tipoReparto === 'constante' && nuevoProveedor.diasReparto.length === 0) {
                    throw errorNegocio('Selecciona al menos un día de reparto');
                }

                const resultado = await StorageManager.add(STORAGE_KEYS.PROVEEDORES, nuevoProveedor);
                if (!resultado.success) return resultadoError(resultado.original, 'Error al registrar proveedor', 'PRV-001');

                this._auditoria?.registrar('PROVEEDOR_CREAR', {
                    nombre:    nuevoProveedor.nombre,
                    tipo:      nuevoProveedor.tipoReparto === 'constante' ? 'Reparto constante' : 'Fecha fija',
                    fecha:     nuevoProveedor.fechaVisita || '-',
                    telefono:  nuevoProveedor.telefono    || '-'
                });
                return { success: true, message: 'Proveedor registrado exitosamente', id: resultado.id };
            } catch (error) {
                return resultadoError(error, 'Error al registrar proveedor', 'PRV-001');
            }
        });
    }

    /** Campos que el formulario realmente cambió respecto a `base` */
    _calcularCambios(datos, base) {
        const nuevos = {};
        if (datos.nombre !== undefined) {
            nuevos.nombre = String(datos.nombre).trim();
            if (!nuevos.nombre) throw errorNegocio('El nombre del proveedor es obligatorio');
        }
        if (datos.telefono !== undefined)    nuevos.telefono    = String(datos.telefono).trim();
        if (datos.email !== undefined)       nuevos.email       = String(datos.email).trim();
        if (datos.tipoReparto)               nuevos.tipoReparto = datos.tipoReparto;
        if (datos.diasReparto !== undefined) nuevos.diasReparto = normalizarDias(datos.diasReparto);
        if (datos.frecuenciaReparto !== undefined) {
            nuevos.frecuenciaReparto = Number(datos.frecuenciaReparto) || 1;
        }
        if (datos.fechaVisita)                  nuevos.fechaVisita     = datos.fechaVisita;
        if (datos.visitaRealizada !== undefined) nuevos.visitaRealizada = datos.visitaRealizada;

        const valorBase = campo => campo === 'diasReparto' ? normalizarDias(base[campo])
            : campo === 'frecuenciaReparto' ? (base[campo] || 1)
            : campo === 'telefono' || campo === 'email' ? (base[campo] || '')
            : base[campo];

        const cambios = Object.fromEntries(
            Object.entries(nuevos).filter(([campo, valor]) => !igual(valor, valorBase(campo))));
        this._validarLargos(cambios);

        const tipo = cambios.tipoReparto || base.tipoReparto;
        const cambioCalendario = ['tipoReparto', 'diasReparto', 'frecuenciaReparto'].some(c => c in cambios);

        if (tipo === 'constante' && cambioCalendario) {
            const dias = cambios.diasReparto ?? normalizarDias(base.diasReparto);
            if (dias.length === 0) throw errorNegocio('Selecciona al menos un día de reparto');
            cambios.fechaVisita     = this.calcularProximaFechaConstante(
                dias, cambios.frecuenciaReparto ?? base.frecuenciaReparto ?? 1);
            cambios.visitaRealizada = false;
        } else if (cambios.fechaVisita !== undefined) {
            // Solo una fecha NUEVA se valida: una visita atrasada no impide
            // corregir el teléfono, ni se "reabre" al guardar otros datos.
            this._validarFechaNueva(cambios.fechaVisita);
            if (datos.visitaRealizada === undefined) cambios.visitaRealizada = false;
        }

        return { cambios, valorBase };
    }

    /**
     * @param {object} [original] copia del proveedor al ABRIR el formulario.
     */
    async actualizar(proveedorId, datos, original = null) {
        const base = original || this.obtenerPorId(proveedorId);
        if (!base) {
            return { success: false, message: 'Proveedor no encontrado' };
        }
        const denegado = await exigirAutorizacion('editarProveedores', 'editar proveedores');
        if (denegado) return denegado;

        return sinDuplicar(this._enCurso, `editar:${proveedorId}`, async () => {
            try {
                const { cambios, valorBase } = this._calcularCambios(datos, base);
                if (Object.keys(cambios).length === 0) {
                    return { success: true, message: 'Sin cambios que guardar' };
                }

                const final = await this._mutarProveedor(proveedorId, actual => {
                    for (const [campo, valor] of Object.entries(cambios)) {
                        const deServidor = campo === 'diasReparto' ? normalizarDias(actual[campo])
                            : campo === 'frecuenciaReparto' ? (actual[campo] || 1)
                            : campo === 'telefono' || campo === 'email' ? (actual[campo] || '')
                            : actual[campo];
                        if (!igual(deServidor, valorBase(campo)) && !igual(deServidor, valor)) {
                            throw errorNegocio(
                                `Cambió ${ETIQUETAS_CAMPO[campo]} mientras editabas. ` +
                                'Cierra el formulario, vuelve a abrirlo y repite el cambio.');
                        }
                    }
                    return cambios;
                });

                this._auditoria?.registrar('PROVEEDOR_EDITAR', {
                    nombre:         final.nombre,
                    tipo:           final.tipoReparto,
                    proximaVisita:  final.fechaVisita || '-',
                    camposEditados: Object.keys(cambios).join(', ')
                });
                return { success: true, message: 'Proveedor actualizado' };
            } catch (error) {
                return resultadoError(error, 'Error al actualizar proveedor', 'PRV-002');
            }
        });
    }

    /**
     * Lee el proveedor del servidor y le aplica `calcularCambios(actual)` en una
     * transacción: dos cambios simultáneos (ej. dos cajas agregando productos al
     * catálogo) se aplican uno sobre otro en lugar de sobrescribirse.
     * Devuelve el proveedor resultante.
     */
    async _mutarProveedor(proveedorId, calcularCambios) {
        const ref = StorageManager.getDocRef(STORAGE_KEYS.PROVEEDORES, proveedorId);
        return StorageManager.runTransaction(async tx => {
            const snap = await tx.get(ref);
            if (!snap.exists) throw errorNegocio('El proveedor ya no existe');
            const actual  = { ...snap.data(), id: proveedorId };
            const cambios = calcularCambios(actual);
            tx.update(ref, { ...cambios, updatedAt: StorageManager.marcaServidor() });
            return { ...actual, ...cambios };
        });
    }

    /**
     * No elimina proveedores con pedidos pendientes. El historial (compras
     * recibidas y visitas) se conserva.
     */
    async eliminar(proveedorId) {
        const proveedor = this.obtenerPorId(proveedorId);
        if (!proveedor) return { success: false, message: 'Proveedor no encontrado' };

        // Borrar exige la autorización de NIP verificada por el servidor (K-05)
        const usuarios = window.appInstance?.usuariosManager;
        if (usuarios?.asegurarAutorizacion) {
            const auth = await usuarios.asegurarAutorizacion('eliminarProveedores', 'eliminar proveedores');
            if (!auth.ok) return { success: false, message: auth.message };
        }

        return sinDuplicar(this._enCurso, `eliminar:${proveedorId}`, async () => {
            try {
                const ref = StorageManager.getDocRef(STORAGE_KEYS.PROVEEDORES, proveedorId);
                await StorageManager.runTransaction(async tx => {
                    const snap = await tx.get(ref);
                    if (!snap.exists) throw errorNegocio('El proveedor ya había sido eliminado');
                    // La consulta va dentro de la función: si alguien crea un pedido
                    // a la vez, la transacción se repite y vuelve a consultar.
                    const pedidos = await StorageManager.queryWhere(
                        STORAGE_KEYS.PEDIDOS, 'proveedorId', proveedorId);
                    const pendientes = pedidos.filter(p => !p.completado).length;
                    if (pendientes > 0) {
                        throw errorNegocio(
                            `No se puede eliminar "${proveedor.nombre}": tiene ${pendientes} pedido(s) pendiente(s). ` +
                            'Recíbelos o elimínalos primero.');
                    }
                    tx.delete(ref);
                    StorageManager.marcarEliminado(tx, STORAGE_KEYS.PROVEEDORES, proveedorId);
                });

                this._auditoria?.registrar('PROVEEDOR_ELIMINAR', {
                    nombre:   proveedor.nombre,
                    telefono: proveedor.telefono || '-'
                });
                return { success: true, message: 'Proveedor eliminado' };
            } catch (error) {
                return resultadoError(error, 'Error al eliminar proveedor', 'PRV-003');
            }
        });
    }

    ordenarPorFecha() {
        return [...this.proveedores].sort((a, b) =>
            new Date(a.fechaVisita) - new Date(b.fechaVisita)
        );
    }

    obtenerProveedoresHoy() {
        const hoy    = new Date();
        const hoyStr = `${hoy.getFullYear()}-${String(hoy.getMonth()+1).padStart(2,'0')}-${String(hoy.getDate()).padStart(2,'0')}`;
        return this.proveedores.filter(p => p.fechaVisita === hoyStr);
    }

    esVisitaHoy(fechaVisita) {
        const hoy    = new Date();
        const hoyStr = `${hoy.getFullYear()}-${String(hoy.getMonth()+1).padStart(2,'0')}-${String(hoy.getDate()).padStart(2,'0')}`;
        return fechaVisita === hoyStr;
    }

    /**
     * Marca la visita y, en la MISMA transacción, la guarda en el historial. En
     * reparto constante también deja programada la siguiente.
     *
     * @param {string} proveedorId
     * @param {string} [fechaEsperada] fecha de visita que el usuario vio al
     *   confirmar; si ya cambió (otra caja la marcó) no se registra de nuevo.
     */
    async marcarVisitaRealizada(proveedorId, fechaEsperada = undefined) {
        const proveedor = this.obtenerPorId(proveedorId);
        if (!proveedor) {
            return { success: false, message: 'Proveedor no encontrado' };
        }
        const esperada = fechaEsperada ?? proveedor.fechaVisita;
        const denegado = await exigirAutorizacion('editarProveedores', 'marcar visitas');
        if (denegado) return denegado;

        return sinDuplicar(this._enCurso, `visita:${proveedorId}`, async () => {
            try {
                const ref       = StorageManager.getDocRef(STORAGE_KEYS.PROVEEDORES, proveedorId);
                const visitaRef = StorageManager.getDocRef(STORAGE_KEYS.VISITAS);

                const { actual, cambios, proximaFecha } = await StorageManager.runTransaction(async tx => {
                    const snap = await tx.get(ref);
                    if (!snap.exists) throw errorNegocio('El proveedor ya no existe');
                    const actual = { ...snap.data(), id: proveedorId };
                    if (actual.visitaRealizada) throw errorNegocio('Esta visita ya estaba registrada');
                    if ((actual.fechaVisita ?? null) !== (esperada ?? null)) {
                        throw errorNegocio('La visita cambió o ya fue registrada. Revisa la fecha actual.');
                    }

                    const esConstante = actual.tipoReparto === 'constante' && actual.diasReparto?.length > 0;
                    const proximaFecha = esConstante
                        ? this.calcularProximaFechaConstante(
                            actual.diasReparto, actual.frecuenciaReparto || 1, actual.fechaVisita)
                        : null;
                    const cambios = esConstante
                        ? { fechaVisita: proximaFecha, visitaRealizada: false }
                        : { visitaRealizada: true };

                    tx.update(ref, { ...cambios, updatedAt: StorageManager.marcaServidor() });
                    tx.set(visitaRef, {
                        proveedorId,
                        proveedorNombre: actual.nombre,
                        fechaProgramada: actual.fechaVisita || null,
                        fechaRealizada:  new Date().toISOString(),
                        createdAt:       StorageManager.marcaServidor(),
                        updatedAt:       StorageManager.marcaServidor()
                    });
                    return { actual, cambios, proximaFecha };
                });

                this._auditoria?.registrar('PROVEEDOR_VISITA_MARCADA', {
                    nombre:       actual.nombre,
                    fechaVisita:  actual.fechaVisita || '-'
                });
                if (proximaFecha) {
                    this._auditoria?.registrar('PROVEEDOR_VISITA_PROGRAMADA', {
                        nombre: actual.nombre, nuevaFecha: proximaFecha
                    });
                }
                return {
                    success:   true,
                    message:   'Visita marcada como realizada',
                    proveedor: { ...actual, ...cambios },
                    proximaFecha
                };
            } catch (error) {
                return resultadoError(error, 'Error al marcar visita', 'PRV-004');
            }
        });
    }

    async programarSiguienteVisita(proveedorId, nuevaFecha) {
        const proveedor = this.obtenerPorId(proveedorId);
        if (!proveedor) {
            return { success: false, message: 'Proveedor no encontrado' };
        }

        let fechaVisita;

        if (proveedor.tipoReparto === 'constante' && proveedor.diasReparto?.length > 0) {
            const frecuencia = proveedor.frecuenciaReparto || 1;
            fechaVisita      = this.calcularProximaFechaConstante(proveedor.diasReparto, frecuencia);
        } else if (nuevaFecha) {
            try {
                this._validarFechaNueva(nuevaFecha);
            } catch (error) {
                return resultadoError(error, 'Error al programar visita', 'PRV-005');
            }
            fechaVisita = nuevaFecha;
        } else {
            return { success: false, message: 'No se puede programar la próxima visita' };
        }

        const denegado = await exigirAutorizacion('editarProveedores', 'programar visitas');
        if (denegado) return denegado;
        const resultado = await StorageManager.update(STORAGE_KEYS.PROVEEDORES, proveedorId, {
            fechaVisita,
            visitaRealizada: false
        });

        if (resultado.success) {
            this._auditoria?.registrar('PROVEEDOR_VISITA_PROGRAMADA', {
                nombre:      proveedor.nombre,
                nuevaFecha:  fechaVisita
            });
            return { success: true, message: 'Próxima visita programada' };
        }

        return resultadoError(resultado.original, 'Error al programar visita', 'PRV-005');
    }

    /**
     * Próxima fecha de un reparto constante.
     *
     * @param {number[]} diasReparto  0 = domingo … 6 = sábado
     * @param {number}   frecuencia   cada cuántas semanas
     * @param {string|null} fechaAncla  visita anterior ('YYYY-MM-DD'). Si se
     *   indica, se respeta el ciclo: solo semanas múltiplo de `frecuencia`
     *   contando desde la semana (lunes a domingo) de esa visita.
     *   Sin ancla (alta o cambio de calendario) se toma la n-ésima coincidencia
     *   a partir de mañana.
     */
    calcularProximaFechaConstante(diasReparto, frecuencia = 1, fechaAncla = null) {
        const hoy  = inicioDelDia(new Date());
        const cada = Math.max(1, Number(frecuencia) || 1);
        const ancla = esFechaISOValida(fechaAncla) ? fechaLocalDesdeISO(fechaAncla) : null;

        if (ancla) {
            const limite     = ancla > hoy ? ancla : hoy;
            const lunesAncla = lunesDe(ancla);
            for (let i = 1; i <= 7 * (cada + 1); i++) {
                const fecha   = sumarDias(limite, i);
                const semanas = Math.round((lunesDe(fecha) - lunesAncla) / (7 * 86400000));
                if (diasReparto.includes(fecha.getDay()) && semanas % cada === 0) {
                    return aFechaISOLocal(fecha);
                }
            }
            return aFechaISOLocal(hoy);
        }

        // Sin ancla (alta o cambio de calendario): el ciclo arranca ahora y la
        // primera visita cae en la semana que está `cada` semanas adelante. Se
        // avanza por semanas completas (no por coincidencias de día) y se toma
        // el primer día marcado de esa semana. Las visitas siguientes usan la
        // fecha guardada como ancla, que respeta el ciclo con todos los días.
        const inicioCiclo = sumarDias(lunesDe(hoy), 7 * cada);
        for (let i = 0; i < 7; i++) {
            const fecha = sumarDias(inicioCiclo, i);
            if (diasReparto.includes(fecha.getDay())) return aFechaISOLocal(fecha);
        }
        return aFechaISOLocal(hoy);
    }

    buscar(termino) {
        const busqueda = termino.toLowerCase();
        return this.proveedores.filter(p =>
            p.nombre.toLowerCase().includes(busqueda)
        );
    }

    ordenar(criterio) {
        const proveedoresOrdenados = [...this.proveedores];

        switch (criterio) {
            case 'proxima': return proveedoresOrdenados.sort((a, b) => new Date(a.fechaVisita) - new Date(b.fechaVisita));
            case 'lejana':  return proveedoresOrdenados.sort((a, b) => new Date(b.fechaVisita) - new Date(a.fechaVisita));
            case 'az':      return proveedoresOrdenados.sort((a, b) => a.nombre.localeCompare(b.nombre));
            case 'za':      return proveedoresOrdenados.sort((a, b) => b.nombre.localeCompare(a.nombre));
            default:        return proveedoresOrdenados;
        }
    }

    // ═══════════════════════════════════════════════════════════════
    // CATÁLOGO DE PRODUCTOS DEL PROVEEDOR
    // Solo guarda la CLAVE del producto — nombre y precio siempre se leen
    // en vivo desde ProductosManager (así un cambio en Productos se
    // refleja automáticamente aquí y en pedidos armados desde el catálogo).
    // ═══════════════════════════════════════════════════════════════

    obtenerProductosAsociados(proveedorId) {
        const proveedor = this.obtenerPorId(proveedorId);
        return proveedor?.productosAsociados || [];
    }

    /**
     * Otro proveedor que ya tiene este producto en su catálogo (o null).
     * Un producto solo puede estar vinculado a UN proveedor.
     */
    proveedorDeProducto(productoClave, productoId = null, excluirProveedorId = null) {
        const claveNum = leerClave(productoClave);
        if (claveNum === null) return null;
        return this.proveedores.find(p => p.id !== excluirProveedorId &&
            (p.productosAsociados || []).some(r => mismaReferencia(r, claveNum, productoId))) || null;
    }

    async agregarProductoAsociado(proveedorId, productoClave, productoId = null) {
        const claveNum = leerClave(productoClave);
        if (claveNum === null) return { success: false, message: 'Selecciona un producto válido' };

        const otro = this.proveedorDeProducto(claveNum, productoId, proveedorId);
        if (otro) {
            return { success: false, message: `Este producto ya está vinculado al proveedor "${otro.nombre}". Quítalo de ahí primero.` };
        }

        const denegado = await exigirAutorizacion('editarProveedores', 'cambiar el catálogo de un proveedor');
        if (denegado) return denegado;
        return sinDuplicar(this._enCurso, `catalogo:${proveedorId}:${claveNum}`, async () => {
            try {
                const final = await this._mutarProveedor(proveedorId, actual => {
                    const catalogo = actual.productosAsociados || [];
                    if (catalogo.some(r => mismaReferencia(r, claveNum, productoId))) {
                        throw errorNegocio('Este producto ya está vinculado a este proveedor');
                    }
                    const entrada = productoId
                        ? { productoId, productoClave: claveNum }
                        : { productoClave: claveNum };
                    return { productosAsociados: [...catalogo, entrada] };
                });

                this._auditoria?.registrar('PROVEEDOR_PRODUCTO_ASOCIAR', { proveedor: final.nombre, clave: claveNum });
                return { success: true, productosAsociados: final.productosAsociados };
            } catch (error) {
                return resultadoError(error, 'Error al vincular producto', 'PRV-006');
            }
        });
    }

    async eliminarProductoAsociado(proveedorId, productoClave, productoId = null) {
        const claveNum = leerClave(productoClave);

        const denegado = await exigirAutorizacion('editarProveedores', 'cambiar el catálogo de un proveedor');
        if (denegado) return denegado;
        return sinDuplicar(this._enCurso, `catalogo:${proveedorId}:${claveNum}`, async () => {
            try {
                const final = await this._mutarProveedor(proveedorId, actual => ({
                    productosAsociados: (actual.productosAsociados || [])
                        .filter(r => !mismaReferencia(r, claveNum, productoId))
                }));

                this._auditoria?.registrar('PROVEEDOR_PRODUCTO_QUITAR', { proveedor: final.nombre, clave: claveNum });
                return { success: true, productosAsociados: final.productosAsociados };
            } catch (error) {
                return resultadoError(error, 'Error al desvincular producto', 'PRV-007');
            }
        });
    }

    // ═══════════════════════════════════════════════════════════════
    // LISTAS FRECUENTES (0 a muchas plantillas persistentes por proveedor)
    //
    // Cada proveedor puede tener varias listas nombradas (ej: "Pedido
    // semanal", "Insumos de limpieza", "Solo bebidas"). Ninguna se borra
    // al completar un pedido — son plantillas reutilizables. Deben estar
    // disponibles como acceso rápido siempre que el proveedor tenga una
    // fechaVisita asignada.
    //
    // NUEVO: el nombre de una lista frecuente debe ser único dentro del
    // mismo proveedor (comparación sin distinguir mayúsculas/minúsculas
    // ni espacios al inicio/final). Se valida tanto al crear como al
    // editar (excluyendo la propia lista que se está editando).
    // ═══════════════════════════════════════════════════════════════

    obtenerListasFrecuentes(proveedorId) {
        const proveedor = this.obtenerPorId(proveedorId);
        return proveedor?.listasFrecuentes || [];
    }

    obtenerListaFrecuentePorId(proveedorId, listaId) {
        return this.obtenerListasFrecuentes(proveedorId).find(l => l.id === listaId);
    }

    tieneListasFrecuentes(proveedorId) {
        return this.obtenerListasFrecuentes(proveedorId).length > 0;
    }

    /** Filas con cantidad vacía o 0 se omiten; un valor inválido rechaza la lista */
    _sanearItemsLista(items = []) {
        const limpios = [];
        for (const item of items) {
            const texto = String(item.cantidad ?? '').trim();
            if (texto === '' || Number(texto) === 0) continue;
            const clave    = leerClave(item.productoClave);
            const cantidad = leerNumero(item.cantidad);
            if (clave === null || !(cantidad > 0) || redondearCantidad(cantidad) === 0) {
                throw errorNegocio('Las cantidades de la lista deben ser números mayores a 0');
            }
            const limpio = { productoClave: clave, cantidad: redondearCantidad(cantidad) };
            if (item.productoId) limpio.productoId = item.productoId;
            limpios.push(limpio);
        }
        if (limpios.length === 0) {
            throw errorNegocio('La lista debe tener al menos un producto con cantidad mayor a 0');
        }
        return limpios;
    }

    /** Nombre limpio y único dentro de las listas indicadas */
    _validarNombreLista(listas, nombre, excluirListaId = null) {
        const nombreLimpio = (nombre || '').trim();
        if (!nombreLimpio) throw errorNegocio('La lista necesita un nombre');
        exigirLargo(nombreLimpio, LIMITES.nombreLista, 'El nombre de la lista');
        const normalizado = nombreLimpio.toLowerCase();
        const repetido = listas.some(l =>
            l.id !== excluirListaId && String(l.nombre).trim().toLowerCase() === normalizado);
        if (repetido) {
            throw errorNegocio(
                `Ya existe ${excluirListaId ? 'otra' : 'una'} lista frecuente llamada "${nombreLimpio}" para este proveedor. Usa otro nombre.`);
        }
        return nombreLimpio;
    }

    /** Crea una NUEVA lista frecuente (no reemplaza las existentes) */
    async crearListaFrecuente(proveedorId, nombre, items = []) {
        const llave = `lista:${proveedorId}:${String(nombre || '').trim().toLowerCase()}`;
        const denegado = await exigirAutorizacion('gestionarPedidos', 'cambiar las listas frecuentes');
        if (denegado) return denegado;
        return sinDuplicar(this._enCurso, llave, async () => {
            try {
                const itemsLimpios = this._sanearItemsLista(items);
                const id = `lf_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
                let nuevaLista;

                const final = await this._mutarProveedor(proveedorId, actual => {
                    const listas = actual.listasFrecuentes || [];
                    nuevaLista = { id, nombre: this._validarNombreLista(listas, nombre), items: itemsLimpios };
                    return { listasFrecuentes: [...listas, nuevaLista] };
                });

                this._auditoria?.registrar('PROVEEDOR_LISTA_FRECUENTE_GUARDAR', {
                    proveedor: final.nombre, lista: nuevaLista.nombre, productos: itemsLimpios.length
                });
                return { success: true, listasFrecuentes: final.listasFrecuentes, lista: nuevaLista };
            } catch (error) {
                return resultadoError(error, 'Error al crear la lista frecuente', 'PRV-008');
            }
        });
    }

    /** Edita una lista frecuente existente (nombre y/o items) */
    async actualizarListaFrecuente(proveedorId, listaId, { nombre, items }) {
        const denegado = await exigirAutorizacion('gestionarPedidos', 'cambiar las listas frecuentes');
        if (denegado) return denegado;
        return sinDuplicar(this._enCurso, `lista:${proveedorId}:${listaId}`, async () => {
            try {
                const itemsLimpios = this._sanearItemsLista(items || []);
                let nombreLimpio;

                const final = await this._mutarProveedor(proveedorId, actual => {
                    const listas = actual.listasFrecuentes || [];
                    if (!listas.some(l => l.id === listaId)) throw errorNegocio('Lista frecuente no encontrada');
                    nombreLimpio = this._validarNombreLista(listas, nombre, listaId);
                    return { listasFrecuentes: listas.map(l =>
                        l.id === listaId ? { ...l, nombre: nombreLimpio, items: itemsLimpios } : l) };
                });

                this._auditoria?.registrar('PROVEEDOR_LISTA_FRECUENTE_GUARDAR', {
                    proveedor: final.nombre, lista: nombreLimpio, productos: itemsLimpios.length
                });
                return { success: true, listasFrecuentes: final.listasFrecuentes };
            } catch (error) {
                return resultadoError(error, 'Error al actualizar la lista frecuente', 'PRV-009');
            }
        });
    }

    async eliminarListaFrecuente(proveedorId, listaId) {
        const denegado = await exigirAutorizacion('gestionarPedidos', 'cambiar las listas frecuentes');
        if (denegado) return denegado;
        return sinDuplicar(this._enCurso, `lista:${proveedorId}:${listaId}`, async () => {
            try {
                let eliminada;
                const final = await this._mutarProveedor(proveedorId, actual => {
                    const listas = actual.listasFrecuentes || [];
                    eliminada = listas.find(l => l.id === listaId);
                    return { listasFrecuentes: listas.filter(l => l.id !== listaId) };
                });

                this._auditoria?.registrar('PROVEEDOR_LISTA_FRECUENTE_ELIMINAR', {
                    proveedor: final.nombre, lista: eliminada?.nombre || listaId
                });
                return { success: true, listasFrecuentes: final.listasFrecuentes };
            } catch (error) {
                return resultadoError(error, 'Error al eliminar la lista frecuente', 'PRV-010');
            }
        });
    }

    // ═══════════════════════════════════════════════════════════════
    // HISTORIAL DE VISITAS
    // ═══════════════════════════════════════════════════════════════

    /**
     * Escucha el historial de visitas del último año (no todo el historial).
     * La promesa se cumple con la primera carga.
     */
    iniciarEscuchaVisitas(callback) {
        const escucha = StorageManager.escuchar(STORAGE_KEYS.VISITAS, (visitas) => {
            this.visitas = [...visitas].sort((a, b) =>
                new Date(b.fechaRealizada || 0) - new Date(a.fechaRealizada || 0));
            if (callback) callback(this.visitas);
        }, {
            donde: [['fechaRealizada', '>=', inicioDeVentanaISO(new Date(), VENTANA_COMPRAS_DIAS)]],
            orden: ['fechaRealizada', 'desc'],
            incremental: `visitas:${VENTANA_COMPRAS_DIAS}`   // las visitas nunca se modifican ni se borran
        });
        this.unsubscribeVisitas = escucha.detener;
        return escucha.primera;
    }

    detenerEscuchaVisitas() {
        if (this.unsubscribeVisitas) this.unsubscribeVisitas();
    }

    obtenerHistorialVisitas(proveedorId) {
        return this.visitas
            .filter(v => v.proveedorId === proveedorId)
            .sort((a, b) => new Date(b.fechaRealizada) - new Date(a.fechaRealizada));
    }
}
