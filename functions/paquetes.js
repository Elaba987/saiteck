// paquetes.js - Paquetes de productos que se venden con clave de un solo uso (V 1.1).
//
// SaikiTeck prepara listas de productos (por giro: abarrotes, papelería…) y vende
// claves de canje. Al canjear una clave, la lista se copia a la cuenta del
// cliente, que la revisa, corrige lo que quiera y la carga a su inventario.
//
//   paquetesProductos/{paqueteId}   { nombre, descripcion, productos[], total, creadoEn, creadoPor, activo }
//   clavesCanje/{sha256(clave)}     { paqueteId, paqueteNombre, sufijo, estado, creadaEn, lote,
//                                     canjeadaPor, canjeadaEn }
//   canjeIntentos/{uid}             { fallos, desde }          (freno a quien prueba claves al azar)
//   users/{uid}/paquetesCanjeados/{hash}  copia de la lista para revisar y cargar
//
// La clave nunca se guarda: solo su huella SHA-256. Se muestra completa una
// única vez, al generarla.
//
// Formato de la lista (una fila por producto; separador tabulador, | ; o ,):
//   Clave | Nombre | Precio de compra | Precio de venta | Stock | Granel
// Clave, compra, stock y granel son opcionales. Granel: "si", "kg" o "granel".
// La primera fila puede ser de encabezados (se detecta sola).

const crypto = require('crypto');

// Base32 de Crockford: sin I, L, O ni U para que no se confundan al dictarla
const ALFABETO = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const LARGO_CLAVE = 16;                    // 16 × 5 bits = 80 bits
const PREFIJO = 'SAI';

const MAX_PRODUCTOS = 3000;                // cabe holgado en un documento (1 MiB)
const MAX_CLAVES_POR_LOTE = 200;
const MAX_NOMBRE = 80;                     // igual que LIMITES.nombreProducto de la app
const MAX_PRECIO = 999999.99;
const MAX_STOCK = 999999;
const MAX_CLAVE_PRODUCTO = 999999999999999; // 15 dígitos, como leerClave() de la app

const FALLOS_PERMITIDOS = 10;
const VENTANA_FALLOS_MS = 60 * 60 * 1000;  // 10 claves incorrectas por hora

/** Clave nueva, p. ej. SAI-7KQ2-M9XD-4TRB-HZ3N */
function generarClave(aleatorio = crypto.randomBytes) {
    const bytes = aleatorio(LARGO_CLAVE);
    let cuerpo = '';
    for (let i = 0; i < LARGO_CLAVE; i++) cuerpo += ALFABETO[bytes[i] & 31];
    return formatearClave(cuerpo);
}

function formatearClave(cuerpo) {
    return [PREFIJO, ...cuerpo.match(/.{4}/g)].join('-');
}

/**
 * Lo que escribió el cliente → los 16 caracteres de la clave, o null.
 * Acepta minúsculas, espacios, sin guiones y las letras que se confunden.
 */
function normalizarClave(texto) {
    let s = String(texto ?? '').toUpperCase().replace(/[\s\-_.]/g, '');
    if (s.startsWith(PREFIJO) && s.length === LARGO_CLAVE + PREFIJO.length) s = s.slice(PREFIJO.length);
    s = s.replace(/O/g, '0').replace(/[IL]/g, '1').replace(/U/g, 'V');
    if (s.length !== LARGO_CLAVE) return null;
    for (const c of s) if (!ALFABETO.includes(c)) return null;
    return s;
}

/** Huella con la que se guarda la clave (id del documento) */
function huellaClave(normalizada) {
    return crypto.createHash('sha256').update(`saiteck-paquete:${normalizada}`).digest('hex');
}

/** Últimos 4 caracteres: para reconocer una clave sin poder usarla */
function sufijoClave(normalizada) {
    return normalizada.slice(-4);
}

// ─── Lista de productos ────────────────────────────────────────────────────

const sinAcentos = v => String(v ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();

const COLUMNAS = {
    clave:        ['clave', 'codigo', 'código', 'codigo de barras', 'sku', 'id'],
    nombre:       ['nombre', 'nombre producto', 'nombre del producto', 'producto', 'descripcion', 'descripción'],
    precioCompra: ['precio de compra', 'precio compra', 'compra', 'costo', 'precio costo'],
    precioVenta:  ['precio de venta', 'precio venta', 'venta', 'precio', 'precio publico', 'precio público'],
    stock:        ['stock', 'existencia', 'existencias', 'cantidad', 'inventario'],
    esGranel:     ['granel', 'tipo', 'a granel', 'unidad']
};
const ORDEN_POR_DEFECTO = ['clave', 'nombre', 'precioCompra', 'precioVenta', 'stock', 'esGranel'];

function detectarSeparador(lineas) {
    // C-18: no basta con que el símbolo aparezca (un «|» o «;» dentro de un
    // nombre cambiaba el separador). Se elige el que produce un número de
    // columnas constante (>1) en la muestra; en empate, el de más columnas.
    const muestra = lineas.slice(0, 5).filter(l => String(l).trim() !== '');
    if (muestra.length === 0) return ',';
    let mejor = ',', mejorPuntaje = -1;
    for (const sep of [',', ';', '\t', '|']) {
        const cuentas = muestra.map(l => partirLinea(l, sep).length);
        const modal = cuentas.slice().sort((a, b) =>
            cuentas.filter(n => n === b).length - cuentas.filter(n => n === a).length)[0];
        if (!(modal > 1)) continue;
        const consistentes = cuentas.filter(n => n === modal).length;
        const puntaje = consistentes * 100 + modal;
        if (puntaje > mejorPuntaje) { mejorPuntaje = puntaje; mejor = sep; }
    }
    return mejor;
}

/** Parte una línea respetando comillas dobles (CSV de Excel) */
function partirLinea(linea, sep) {
    if (sep === '|') {
        // Formato de tabla: | a | b | c |  → quita los bordes
        return linea.replace(/^\s*\|/, '').replace(/\|\s*$/, '').split('|').map(c => c.trim());
    }
    const celdas = [];
    let actual = '', comillas = false;
    for (let i = 0; i < linea.length; i++) {
        const c = linea[i];
        if (comillas) {
            if (c === '"' && linea[i + 1] === '"') { actual += '"'; i++; }
            else if (c === '"') comillas = false;
            else actual += c;
        } else if (c === '"') comillas = true;
        else if (c === sep) { celdas.push(actual.trim()); actual = ''; }
        else actual += c;
    }
    celdas.push(actual.trim());
    return celdas;
}

/** ¿Es una fila de encabezados? Devuelve el orden de columnas o null */
function leerEncabezados(celdas) {
    const orden = celdas.map(c => {
        const t = sinAcentos(c).replace(/[*:]/g, '').trim();
        return Object.keys(COLUMNAS).find(campo => COLUMNAS[campo].some(a => sinAcentos(a) === t)) || null;
    });
    return orden.includes('nombre') ? orden : null;
}

/** "$1,234.50" → 1234.5 ; con separador ; acepta coma decimal ("12,50") */
function leerNumeroLista(valor, sep) {
    let s = String(valor ?? '').replace(/[$\s]/g, '');
    if (s === '') return null;
    if (sep !== ',' && /^\d+,\d{1,3}$/.test(s) && !/^\d{1,3},\d{3}$/.test(s)) s = s.replace(',', '.');
    else s = s.replace(/,/g, '');
    const n = Number(s);
    return Number.isFinite(n) ? n : NaN;
}

const redondear = (n, d) => Math.round(n * 10 ** d) / 10 ** d;

function leerGranel(valor) {
    const t = sinAcentos(valor);
    return ['si', 'sí', 's', 'x', 'kg', 'granel', 'a granel', 'true', '1', 'peso'].includes(t);
}

/**
 * Convierte el texto de la lista en productos validados.
 * @returns {{ productos: object[], errores: string[], avisos: string[] }}
 */
function parsearLista(texto) {
    const lineas = String(texto ?? '').replace(/^\uFEFF/, '').split(/\r?\n/)
        .filter(l => l.trim() !== '' && !/^\s*\|?\s*:?-{3,}/.test(l));   // quita la raya de tablas Markdown
    const errores = [], avisos = [], productos = [];
    if (lineas.length === 0) return { productos, errores: ['La lista está vacía'], avisos };

    const sep = detectarSeparador(lineas);
    let orden = leerEncabezados(partirLinea(lineas[0], sep));
    let inicio = 1;
    if (!orden) { orden = ORDEN_POR_DEFECTO; inicio = 0; }

    const claves = new Map();
    for (let i = inicio; i < lineas.length; i++) {
        const fila = i + 1;
        const celdas = partirLinea(lineas[i], sep);
        const v = {};
        orden.forEach((campo, j) => { if (campo && v[campo] === undefined) v[campo] = celdas[j] ?? ''; });

        const nombre = String(v.nombre ?? '').trim().replace(/\s+/g, ' ');
        if (!nombre) { errores.push(`Fila ${fila}: falta el nombre`); continue; }
        if (nombre.length > MAX_NOMBRE) { errores.push(`Fila ${fila}: el nombre pasa de ${MAX_NOMBRE} caracteres`); continue; }

        const p = { nombre };
        const claveTxt = String(v.clave ?? '').replace(/\s/g, '');
        if (claveTxt !== '') {
            if (!/^\d{1,15}$/.test(claveTxt) || Number(claveTxt) > MAX_CLAVE_PRODUCTO || Number(claveTxt) <= 0) {
                errores.push(`Fila ${fila} (${nombre}): la clave debe ser un número entero de hasta 15 dígitos`);
                continue;
            }
            p.clave = Number(claveTxt);
            if (claves.has(p.clave)) {
                errores.push(`Fila ${fila} (${nombre}): la clave ${claveTxt} se repite (fila ${claves.get(p.clave)})`);
                continue;
            }
            claves.set(p.clave, fila);
        }

        p.esGranel = v.esGranel !== undefined ? leerGranel(v.esGranel) : false;

        const venta = leerNumeroLista(v.precioVenta, sep);
        if (venta === null || Number.isNaN(venta) || venta < 0 || venta > MAX_PRECIO || (p.esGranel && venta === 0)) {
            errores.push(`Fila ${fila} (${nombre}): precio de venta inválido`);
            continue;
        }
        p.precioVenta = redondear(venta, 2);

        const compra = leerNumeroLista(v.precioCompra, sep);
        if (Number.isNaN(compra) || (compra !== null && (compra < 0 || compra > MAX_PRECIO))) {
            errores.push(`Fila ${fila} (${nombre}): precio de compra inválido`);
            continue;
        }
        p.precioCompra = compra === null ? 0 : redondear(compra, 2);
        if (p.precioCompra > p.precioVenta && p.precioVenta > 0) {
            avisos.push(`Fila ${fila} (${nombre}): el precio de compra es mayor que el de venta`);
        }

        const stock = leerNumeroLista(v.stock, sep);
        if (Number.isNaN(stock) || (stock !== null && (stock < 0 || stock > MAX_STOCK)) || (stock !== null && !p.esGranel && !Number.isInteger(stock))) {
            errores.push(`Fila ${fila} (${nombre}): stock inválido${p.esGranel ? '' : ' (por pieza debe ser entero)'}`);
            continue;
        }
        p.stock = stock === null ? 0 : redondear(stock, 3);

        productos.push(p);
    }

    if (productos.length > MAX_PRODUCTOS) {
        errores.push(`La lista tiene ${productos.length} productos; el máximo por paquete es ${MAX_PRODUCTOS}`);
    }
    if (productos.length === 0 && errores.length === 0) errores.push('La lista no tiene productos');
    return { productos, errores, avisos };
}

// ─── Solicitudes ───────────────────────────────────────────────────────────

const ACCIONES = ['canjear', 'soyAdmin', 'validarLista', 'crearPaquete', 'listarPaquetes',
                  'generarClaves', 'listarClaves', 'anularClave', 'activarPaquete'];

function validarSolicitud(datos) {
    const d = datos && typeof datos === 'object' ? datos : {};
    if (!ACCIONES.includes(d.accion)) return { ok: false, error: 'Acción no válida' };
    const s = { ok: true, accion: d.accion };
    if (d.accion === 'canjear') {
        s.clave = normalizarClave(d.clave);
        if (!s.clave) return { ok: false, codigo: 'clave-formato', error: 'La clave no tiene el formato correcto (SAI-XXXX-XXXX-XXXX-XXXX)' };
    }
    if (['validarLista', 'crearPaquete'].includes(d.accion)) {
        if (typeof d.lista !== 'string' || d.lista.length > 2_000_000) return { ok: false, error: 'Lista no válida' };
        s.lista = d.lista;
    }
    if (d.accion === 'crearPaquete') {
        s.nombre = String(d.nombre ?? '').trim().slice(0, 80);
        s.descripcion = String(d.descripcion ?? '').trim().slice(0, 300);
        if (!s.nombre) return { ok: false, error: 'Escribe el nombre del paquete' };
    }
    if (['generarClaves', 'listarClaves', 'activarPaquete'].includes(d.accion)) {
        if (typeof d.paqueteId !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(d.paqueteId)) {
            return { ok: false, error: 'Paquete no válido' };
        }
        s.paqueteId = d.paqueteId;
    }
    if (d.accion === 'generarClaves') {
        s.cantidad = Number(d.cantidad);
        if (!Number.isInteger(s.cantidad) || s.cantidad < 1 || s.cantidad > MAX_CLAVES_POR_LOTE) {
            return { ok: false, error: `Pide entre 1 y ${MAX_CLAVES_POR_LOTE} claves` };
        }
        s.nota = String(d.nota ?? '').trim().slice(0, 120);
    }
    if (d.accion === 'anularClave') {
        if (typeof d.id !== 'string' || !/^[a-f0-9]{64}$/.test(d.id)) return { ok: false, error: 'Clave no válida' };
        s.id = d.id;
    }
    if (d.accion === 'activarPaquete') s.activo = d.activo === true;
    return s;
}

/** UIDs de administración de SaikiTeck (functions/.env: SAITECK_ADMIN_UIDS=uid1,uid2) */
function leerAdmins(texto) {
    return new Set(String(texto ?? '').split(/[,\s]+/).map(s => s.trim()).filter(Boolean));
}

/** Freno a quien prueba claves: ¿está bloqueado? y el registro tras un fallo */
function bloqueoCanje(registro, ahora) {
    if (!registro || ahora - Number(registro.desde || 0) > VENTANA_FALLOS_MS) return { bloqueado: false, fallos: 0 };
    const fallos = Number(registro.fallos) || 0;
    return { bloqueado: fallos >= FALLOS_PERMITIDOS, fallos, minutos: Math.ceil((Number(registro.desde) + VENTANA_FALLOS_MS - ahora) / 60000) };
}
function registrarFalloCanje(registro, ahora) {
    const vigente = registro && ahora - Number(registro.desde || 0) <= VENTANA_FALLOS_MS;
    return vigente ? { fallos: (Number(registro.fallos) || 0) + 1, desde: Number(registro.desde) }
                   : { fallos: 1, desde: ahora };
}

module.exports = {
    ALFABETO, LARGO_CLAVE, MAX_PRODUCTOS, MAX_CLAVES_POR_LOTE, FALLOS_PERMITIDOS,
    generarClave, formatearClave, normalizarClave, huellaClave, sufijoClave,
    parsearLista, validarSolicitud, leerAdmins, bloqueoCanje, registrarFalloCanje
};
