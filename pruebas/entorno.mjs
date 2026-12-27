// entorno.mjs - Prepara Node para cargar los módulos del navegador (public/js/modules)
// y los conecta al emulador de Firestore con las reglas reales (firestore.rules).
//
// Cada prueba usa una cuenta (uid) propia, así no se pisan entre sí.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import firebase from 'firebase/compat/app';
import 'firebase/compat/firestore';
import { initializeTestEnvironment } from '@firebase/rules-unit-testing';

const AQUI = path.dirname(fileURLToPath(import.meta.url));
export const RAIZ = path.join(AQUI, '..');
export const MODULOS = path.join(RAIZ, 'public', 'js', 'modules');

/** localStorage mínimo (Node no lo trae sin banderas) */
class AlmacenMemoria {
    constructor() { this._m = new Map(); }
    getItem(k) { return this._m.has(k) ? this._m.get(k) : null; }
    setItem(k, v) { this._m.set(k, String(v)); }
    removeItem(k) { this._m.delete(k); }
    clear() { this._m.clear(); }
}

export function instalarGlobales() {
    globalThis.window = globalThis;
    globalThis.firebase = firebase;
    if (!globalThis.localStorage || typeof globalThis.localStorage.getItem !== 'function') {
        Object.defineProperty(globalThis, 'localStorage', { value: new AlmacenMemoria(), configurable: true, writable: true });
    }
    globalThis.persistenciaOffline = 'activa';
    globalThis.persistenciaLista = Promise.resolve();
}

/** Importa un módulo de public/js/modules */
export async function modulo(nombre) {
    // En Node la caché vive en memoria y se vacía al soltar una consulta: aquí no hay
    // copia en disco de la que seguir, así que no se releva la lectura completa.
    (await import(path.join(MODULOS, 'storage.js'))).StorageManager.relevarLecturaCompleta = false;
    return import(path.join(MODULOS, nombre));
}

let contador = 0;
export const uidNuevo = (prefijo = 'cuenta') => `${prefijo}-${Date.now().toString(36)}-${++contador}`;

export async function crearEntorno() {
    instalarGlobales();
    const [host, port] = (process.env.FIRESTORE_EMULATOR_HOST || '127.0.0.1:8080').split(':');
    return initializeTestEnvironment({
        projectId: 'demo-saikiteck',
        firestore: {
            rules: fs.readFileSync(path.join(RAIZ, 'firestore.rules'), 'utf8'),
            host, port: Number(port)
        }
    });
}

/** Claims que emite nipPerfil tras verificar el NIP (functions/nip.js calcularClaims) */
export function claimsDe({ perfilId = 'principal', rol = 'administrador', editar = true, eliminar = true, proveedores = true,
    anular = true, crear = true, recibir = true, provCrear = true, provEditar = true, pedidos = true, colores = true, horas = 2 } = {}) {
    return {
        perfilId,
        perfilRol: rol,
        perfilHasta: Date.now() + horas * 3600 * 1000,
        pEditar: editar, pEliminar: eliminar, pProveedores: proveedores,
        pAnular: anular, pCrear: crear, pRecibir: recibir, pProvCrear: provCrear, pProvEditar: provEditar,
        pPedidos: pedidos, pColores: colores
    };
}

/**
 * Conecta los módulos a la base del emulador como la cuenta `uid` (con los
 * claims dados) y devuelve esa instancia de Firestore (API compat, la misma
 * que usa la app).
 */
export function usarCuenta(entorno, uid, claims = undefined) {
    const db = (claims ? entorno.authenticatedContext(uid, claims) : entorno.authenticatedContext(uid)).firestore();
    globalThis.db = db;
    globalThis.currentUser = { uid };
    return db;
}

/** Siembra datos sin pasar por las reglas */
export async function sembrar(entorno, fn) {
    await entorno.withSecurityRulesDisabled(async (ctx) => fn(ctx.firestore()));
}

/** Perfil activo de la app (lo que usan perfilActual() y los permisos) */
export function perfilEnUso({ id = 'principal', nombre = 'Dueño', rol = 'administrador', permisos = null } = {}) {
    globalThis.appInstance = {
        usuariosManager: {
            obtenerUsuarioActual: () => ({ id, nombre, rol }),
            tienePermiso: (p) => (permisos ? permisos.includes(p) : true),
            esAdministrador: () => rol === 'administrador',
            puedeVerCostos: () => (permisos ? permisos.includes('costos') : true),
            asegurarAutorizacion: async () => ({ ok: true })
        },
        notificarVentaNoSincronizada: (...args) => { (globalThis.__avisos ||= []).push(args); }
    };
}
