// cifrado.js - Cifrado de los tokens de Mercado Pago guardados en Firestore.
// AES-256-GCM con una llave que vive solo en Secret Manager (MP_TOKEN_KEY).
// Funciones puras para poder probarlas por separado.
//
// Generar la llave (32 bytes en base64) y guardarla:
//   node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"
//   firebase functions:secrets:set MP_TOKEN_KEY

const crypto = require('crypto');

const VERSION = 'v1';

/** Convierte el secreto (base64 o hex) en una llave de 32 bytes */
function leerLlave(valor) {
    const texto = String(valor || '').trim();
    if (!texto) throw new Error('MP_TOKEN_KEY no está configurado');
    const llave = /^[0-9a-fA-F]{64}$/.test(texto)
        ? Buffer.from(texto, 'hex')
        : Buffer.from(texto, 'base64');
    if (llave.length !== 32) throw new Error('MP_TOKEN_KEY debe medir 32 bytes (base64 o hex)');
    return llave;
}

/** @returns {string} "v1:iv:tag:cifrado" (cada parte en base64) */
function cifrar(texto, llave) {
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', llave, iv);
    const cifrado = Buffer.concat([cipher.update(String(texto), 'utf8'), cipher.final()]);
    const tag = cipher.getAuthTag();
    return [VERSION, iv.toString('base64'), tag.toString('base64'), cifrado.toString('base64')].join(':');
}

function descifrar(paquete, llave) {
    const partes = String(paquete || '').split(':');
    if (partes.length !== 4 || partes[0] !== VERSION) throw new Error('Token cifrado con formato desconocido');
    const [, iv, tag, cifrado] = partes.map((p, i) => (i === 0 ? p : Buffer.from(p, 'base64')));
    const decipher = crypto.createDecipheriv('aes-256-gcm', llave, iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(cifrado), decipher.final()]).toString('utf8');
}

module.exports = { leerLlave, cifrar, descifrar };
