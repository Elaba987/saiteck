// firebase-config.js - Configuración de Firebase (Proyecto: saiteck-pos-db907)

const firebaseConfig = {
  apiKey: "AIzaSyAUoRXQtF57BP8xrgC9CinIgNuNmVbnrMg",
  authDomain: "saiteck-pos-db907.firebaseapp.com",
  projectId: "saiteck-pos-db907",
  storageBucket: "saiteck-pos-db907.firebasestorage.app",
  messagingSenderId: "537929339496",
  appId: "1:537929339496:web:a04a12f3984e449f1fe1dd",
  measurementId: "G-HEX187R6BS"
};

// Inicializar Firebase utilizando la sintaxis tradicional (SDK v8) compatible con tu app
firebase.initializeApp(firebaseConfig);

// Referencias globales a los servicios
window.auth = firebase.auth();
window.db   = firebase.firestore();

// ─────────────────────────────────────────────────────────────
// PERSISTENCIA EN EL DISPOSITIVO (ventas sin conexión)
//
// Firestore guarda en el dispositivo lo que ya leyó y las escrituras que no
// pudo enviar, y las manda solo cuando vuelve la red. Debe activarse ANTES de
// cualquier otra operación de Firestore.
//   'activa'            → todo disponible sin conexión
//   'multiples-pestanas'→ otra pestaña la tiene en modo incompatible
//   'no-soportada'      → el navegador no lo permite (modo privado, etc.)
// ─────────────────────────────────────────────────────────────
window.persistenciaOffline = 'pendiente';
window.db.settings({ cacheSizeBytes: firebase.firestore.CACHE_SIZE_UNLIMITED, merge: true });
window.persistenciaLista = window.db.enablePersistence({ synchronizeTabs: true })
  .then(() => { window.persistenciaOffline = 'activa'; })
  .catch((error) => {
    window.persistenciaOffline = error.code === 'failed-precondition' ? 'multiples-pestanas' : 'no-soportada';
    console.warn('[SYN-001] No se pudo activar el modo sin conexión:', error.code || error);
  });

// ─────────────────────────────────────────────────────────────
// ESTADO GLOBAL DE LA CUENTA
// ─────────────────────────────────────────────────────────────
window.currentUser       = null;
window.cuentaAccesoTotal = false;   // Techo máximo de la cuenta
window.cuentaLicenciaCompleta = false;   // Licencia completa (pago único)
window.cuentaUsuariosExtra = 0;          // Usuarios comprados aparte del plan
window.cuentaComplementoTarjeta = false; // Básico con el cobro con tarjeta contratado
window.cuentaIngreso = null;             // Contraseña temporal y términos aceptados (js/modules/bienvenida.js); null = no se pudo leer
window.cuentaAcceso = {};                // Vencimiento de la prueba o del periodo pagado (js/modules/acceso.js)

// ─────────────────────────────────────────────────────────────
// Lee el documento raíz de la cuenta y extrae el plan de suscripción.
// ─────────────────────────────────────────────────────────────
const CLAVE_PLAN = (uid) => `saiteck.plan.${uid}`;

async function cargarSuscripcionCuenta(uid) {
  try {
    const docSnap = await window.db.collection('users').doc(uid).get();

    if (docSnap.exists) {
      const data = docSnap.data();
      // accesoTotal: Básico = false | Pro = true. licenciaCompleta = true también
      // da acceso total. Lo que incluye cada plan está en js/modules/planes.js.
      window.cuentaLicenciaCompleta = data.licenciaCompleta === true;
      window.cuentaUsuariosExtra = data.usuariosExtra ?? 0;
      window.cuentaComplementoTarjeta = data.complementoTarjeta === true;
      window.cuentaAccesoTotal = data.accesoTotal === true || window.cuentaLicenciaCompleta;
      window.cuentaAcceso = {
        accesoHasta: data.accesoHasta ?? null, enPrueba: data.enPrueba === true, licenciaCompleta: window.cuentaLicenciaCompleta
      };
      window.cuentaIngreso = { claveTemporal: data.claveTemporal === true, terminos: data.terminos?.version || null };
    } else {
      // Documento aún no creado → se crea con el plan Básico
      await window.db.collection('users').doc(uid).set({
        accesoTotal: false,
        creadoEn:    firebase.firestore.FieldValue.serverTimestamp()
      });
      window.cuentaAccesoTotal = false;
      window.cuentaLicenciaCompleta = false;
      window.cuentaUsuariosExtra = 0;
      window.cuentaComplementoTarjeta = false;
    }

    // Copia local: sin conexión y sin lectura previa, una cuenta Pro bajaría a Básico
    try {
      localStorage.setItem(CLAVE_PLAN(uid), JSON.stringify({
        accesoTotal: window.cuentaAccesoTotal,
        licenciaCompleta: window.cuentaLicenciaCompleta,
        usuariosExtra: window.cuentaUsuariosExtra,
        complementoTarjeta: window.cuentaComplementoTarjeta,
        acceso: window.cuentaAcceso
      }));
    } catch (_) { /* almacenamiento lleno o bloqueado: no es crítico */ }

  } catch (error) {
    console.error(`[${codigoSesion('SES-003', error)}] No se pudo leer el plan de la cuenta`, error);
    // Último plan conocido en ESTE dispositivo; si no hay, el más restringido
    let guardado = null;
    try { guardado = JSON.parse(localStorage.getItem(CLAVE_PLAN(uid)) || 'null'); } catch (_) { /* dato dañado */ }
    window.cuentaAccesoTotal = guardado?.accesoTotal === true;
    window.cuentaLicenciaCompleta = guardado?.licenciaCompleta === true;
    window.cuentaUsuariosExtra = guardado?.usuariosExtra ?? 0;
    window.cuentaComplementoTarjeta = guardado?.complementoTarjeta === true;
    window.cuentaAcceso = guardado?.acceso || {};
  }
}

// ─────────────────────────────────────────────────────────────
// Observador de autenticación
// ─────────────────────────────────────────────────────────────
let uidConSesion = null;

// V-12: al cerrar sesión se borra la copia local de Firestore (IndexedDB) para
// que los datos de la cuenta anterior no queden legibles en el dispositivo.
// clearPersistence() solo es válido tras terminate() y antes de volver a usar
// Firestore; la página se recarga enseguida, así que se reinicia limpio.
//
// D-01: la copia SOLO se borra si se comprobó, con la sesión todavía abierta,
// que no queda nada por enviar (ventas, gastos, abonos, retiros, lo que sea).
// Después de cerrar la sesión ya no se puede preguntar: Firestore responde por el
// usuario actual. Ante la duda se conserva, y se envía cuando la misma cuenta
// vuelva a entrar en este equipo.
let copiaLocalYaEnviada = false;
const ESPERA_ENVIO_MS = 4000;

/** ¿Todo lo guardado en este equipo ya llegó al servidor? Sin conexión y con algo pendiente, false. */
async function todoEnviado(esperaMs = ESPERA_ENVIO_MS) {
  let temporizador;
  try {
    return await Promise.race([
      window.db.waitForPendingWrites().then(() => true),
      new Promise((resolver) => { temporizador = setTimeout(() => resolver(false), esperaMs); })
    ]);
  } catch (error) {
    console.warn(`[${codigoSesion('SES-004', error)}] No se pudo comprobar si quedan cambios por enviar`, error);
    return false;
  } finally {
    clearTimeout(temporizador);
  }
}

/** Todo cierre de sesión pasa por aquí: decide antes si la copia local se puede borrar */
async function cerrarSesion() {
  copiaLocalYaEnviada = await todoEnviado();
  // V 1.10: sin sesión no deben seguir llegando cantidades del negocio a este equipo
  try {
    const registro = await navigator.serviceWorker?.getRegistration();
    await (await registro?.pushManager?.getSubscription())?.unsubscribe();
  } catch (_) { /* sin avisos activos */ }
  await window.auth.signOut();
}

/** «Cerrar sesión» de cualquier pantalla: pregunta y avisa si falta algo por enviar */
let pidiendoCierre = false;
async function pedirCierreDeSesion() {
  if (pidiendoCierre) return;
  pidiendoCierre = true;
  try { await confirmarYCerrar(); } finally { pidiendoCierre = false; }
}

async function confirmarYCerrar() {
  // window.dialogos lo define js/modules/dialogos.js (se carga con app.js)
  const enviado = await todoEnviado(1500);
  const ventas = window.appInstance?.ventasManager?.estadoSync?.pendientes || 0;
  const confirmado = await window.dialogos.confirmar(enviado
    ? '¿Cerrar sesión?'
    : `Hay ${ventas > 0 ? `${ventas} venta(s) y quizá otros cambios` : 'cambios'} sin enviar al servidor. ` +
      'Si cierras sesión ahora no se pierden: se quedan en este equipo hasta que la misma cuenta vuelva a entrar aquí con internet. ¿Cerrar sesión de todos modos?', {
    titulo: 'Cerrar sesión', textoAceptar: 'Cerrar sesión', tipo: enviado ? 'pregunta' : 'advertencia'
  });
  if (!confirmado) return;
  try {
    await cerrarSesion();
  } catch (error) {
    const codigo = codigoSesion('SES-002', error);
    console.error(`[${codigo}] No se pudo cerrar la sesión`, error);
    window.dialogos.error(`No se pudo cerrar la sesión. Revisa tu conexión e intenta de nuevo. (Código ${codigo})`);
  }
}
window.pedirCierreDeSesion = pedirCierreDeSesion;

async function limpiarCacheFirestoreAlSalir() {
  if (!copiaLocalYaEnviada) {
    console.warn('[SES-004-D] Puede haber cambios sin enviar; se conserva la caché local al salir.');
    return;
  }
  try {
    await window.db.terminate();
    await window.db.clearPersistence();
  } catch (error) {
    console.warn(`[${codigoSesion('SES-004', error)}] No se pudo limpiar la caché local de Firestore`, error);
  }
}

// Cuenta suspendida o eliminada con la app abierta: el SDK no cierra la sesión por
// sí solo, así que se comprueba cada 15 min. Las ventas sin enviar se conservan
// en el equipo (ver limpiarCacheFirestoreAlSalir).
const CADA_CUANTO_REVISAR_CUENTA_MS = 15 * 60 * 1000;
const CLAVE_CIERRE = 'saiteck.motivoCierre';

async function revisarCuentaActiva() {
  const user = window.auth.currentUser;
  if (!user || !navigator.onLine) return;
  try {
    await user.getIdToken(true);
  } catch (error) {
    // Cualquier otra falla (red, servidor) no cierra la sesión
    if (!['auth/user-disabled', 'auth/user-not-found'].includes(error?.code)) return;
    sessionStorage.setItem(CLAVE_CIERRE, error.code);
    await cerrarSesion();
  }
}
setInterval(revisarCuentaActiva, CADA_CUANTO_REVISAR_CUENTA_MS);
window.revisarCuentaActiva = revisarCuentaActiva;

window.auth.onAuthStateChanged(async (user) => {
  // Al cerrar sesión (o cambiar de cuenta) se recarga la página: así no quedan
  // en memoria datos, perfil activo ni escuchas en vivo de la cuenta anterior.
  if (uidConSesion && uidConSesion !== user?.uid) {
    window.currentUser = null;
    sessionStorage.removeItem('usuarioActual');
    await limpiarCacheFirestoreAlSalir();
    window.location.reload();
    return;
  }
  uidConSesion = user?.uid || null;
  window.currentUser = user;

  if (user) {
    // 1. Leer plan de suscripción ANTES de mostrar cualquier pantalla
    await cargarSuscripcionCuenta(user.uid);

    // 2. Mostrar selección de perfil
    mostrarSeleccionPerfil();
  } else {
    window.cuentaAccesoTotal = false;
    window.cuentaLicenciaCompleta = false;
    window.cuentaUsuariosExtra = 0;
    window.cuentaComplementoTarjeta = false;
    mostrarAuth();
  }
});

// ─────────────────────────────────────────────────────────────
// Funciones de navegación entre pantallas
// ─────────────────────────────────────────────────────────────
function mostrarAuth() {
  document.getElementById('authContainer').classList.remove('hidden');
  document.getElementById('profileContainer').classList.add('hidden');
  document.getElementById('appContainer').classList.add('hidden');
}

function mostrarSeleccionPerfil() {
  document.getElementById('authContainer').classList.add('hidden');
  document.getElementById('profileContainer').classList.remove('hidden');
  document.getElementById('appContainer').classList.add('hidden');

  if (window.appInstance && window.appInstance.usuariosManager) {
    window.appInstance.cargarPantallaPerfil();
  } else {
    // La app (módulo ES) todavía no existe: la cargará al iniciar
    window.seleccionPerfilPendiente = true;
  }
}

function mostrarApp() {
  if (window.accesoBloqueado) return;   // terminó la prueba o el periodo pagado (acceso.js)
  document.getElementById('authContainer').classList.add('hidden');
  document.getElementById('profileContainer').classList.add('hidden');
  document.getElementById('appContainer').classList.remove('hidden');

  const userEmailElement = document.getElementById('userEmail');
  if (userEmailElement && window.currentUser) {
    userEmailElement.textContent = window.currentUser.email;
  }

  if (window.appInstance && typeof window.appInstance.onUserAuthenticated === 'function') {
    window.appInstance.onUserAuthenticated();
  }
}

// Exponer globalmente
window.mostrarApp              = mostrarApp;
window.mostrarSeleccionPerfil  = mostrarSeleccionPerfil;

// ─────────────────────────────────────────────────────────────
// DOMContentLoaded: login y logout desde pantalla de perfiles
// ─────────────────────────────────────────────────────────────
document.addEventListener('DOMContentLoaded', () => {

  // Formulario de login
  const loginForm = document.getElementById('loginForm');
  if (loginForm) {
    const motivo = sessionStorage.getItem(CLAVE_CIERRE);
    if (motivo) {
      sessionStorage.removeItem(CLAVE_CIERRE);
      document.getElementById('loginError').textContent = obtenerMensajeError({ code: motivo });
    }
    loginForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      const email     = document.getElementById('loginEmail').value;
      const password  = document.getElementById('loginPassword').value;
      const errorDiv  = document.getElementById('loginError');

      try {
        await window.auth.signInWithEmailAndPassword(email, password);
        errorDiv.textContent = '';
      } catch (error) {
        errorDiv.textContent = obtenerMensajeError(error);
      }
    });
  }

  // Botón cerrar sesión desde pantalla de selección de perfil
  const btnLogoutFromProfiles = document.getElementById('btnLogoutFromProfiles');
  if (btnLogoutFromProfiles) {
    btnLogoutFromProfiles.addEventListener('click', pedirCierreDeSesion);
  }
});

// ─────────────────────────────────────────────────────────────
// Mensajes de error de autenticación
// ─────────────────────────────────────────────────────────────
// Códigos de soporte (ver js/modules/errores.js). Este archivo no es un módulo,
// así que repite aquí la parte mínima: operación + letra de causa.
function codigoSesion(operacion, error) {
  const code = String(error?.code || '');
  const causa = /network|unavailable|deadline/.test(code) ? 'R'
    : /permission|unauthenticated|user-disabled|token/.test(code) ? 'P'
    : /too-many-requests|quota|resource-exhausted/.test(code) ? 'C'
    : /internal|unknown/.test(code) ? 'S'
    : 'E';
  return `${operacion}-${causa}`;
}

function obtenerMensajeError(error) {
  const code = error?.code;
  const mensajes = {
    'auth/email-already-in-use':   'Este email ya está registrado',
    'auth/invalid-email':          'Email inválido',
    'auth/user-not-found':         'Usuario no encontrado',
    'auth/user-disabled':          'Tu cuenta está suspendida. Tus datos siguen guardados: escríbenos por WhatsApp al 56 2774 4203 para reactivarla.',
    'auth/wrong-password':         'Contraseña incorrecta',
    'auth/weak-password':          'La contraseña es muy débil',
    'auth/too-many-requests':      'Demasiados intentos. Intenta más tarde',
    'auth/network-request-failed': 'Error de conexión. Verifica tu internet',
    'auth/invalid-credential':     'Credenciales inválidas. Verifica tu email y contraseña'
  };
  if (mensajes[code] && code !== 'auth/network-request-failed') return mensajes[code];
  // Fallas que el usuario no puede corregir: se muestran con código para soporte
  const codigo = codigoSesion('SES-001', error);
  console.error(`[${codigo}] No se pudo iniciar sesión`, error);
  return `${mensajes[code] || 'No se pudo iniciar sesión. Intenta nuevamente'} (Código ${codigo})`;
}