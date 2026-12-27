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
// NO se borra si hay escrituras sin sincronizar (p. ej. ventas sin conexión):
// se perderían. En ese caso se conserva la caché y el aviso de C-06 ya advirtió
// al usuario antes de salir.
async function limpiarCacheFirestoreAlSalir() {
  const pendientes = window.appInstance?.ventasManager?.estadoSync?.pendientes || 0;
  if (pendientes > 0) {
    console.warn('[SES-004-D] Hay cambios sin enviar; se conserva la caché local al salir.');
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
    await window.auth.signOut();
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
    btnLogoutFromProfiles.addEventListener('click', async () => {
      // window.dialogos lo define js/modules/dialogos.js (se carga con app.js)
      // C-06: avisar si hay ventas que aún no llegan al servidor
      const pendientes = window.appInstance?.ventasManager?.estadoSync?.pendientes || 0;
      const mensaje = pendientes > 0
        ? `Hay ${pendientes} venta(s) sin enviar al servidor. Si cierras sesión ahora, se quedarán en este equipo hasta que la misma cuenta vuelva a entrar aquí. ¿Cerrar sesión de todos modos?`
        : '¿Cerrar sesión?';
      const confirmado = await window.dialogos.confirmar(mensaje, {
        titulo: 'Cerrar sesión', textoAceptar: 'Cerrar sesión', tipo: pendientes > 0 ? 'advertencia' : 'pregunta'
      });
      if (confirmado) {
        try {
          await window.auth.signOut();
        } catch (error) {
          const codigo = codigoSesion('SES-002', error);
          console.error(`[${codigo}] No se pudo cerrar la sesión`, error);
          window.dialogos.error(`No se pudo cerrar la sesión. Revisa tu conexión e intenta de nuevo. (Código ${codigo})`);
        }
      }
    });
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