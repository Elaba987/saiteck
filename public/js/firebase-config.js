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
    console.warn('[Persistencia] No se pudo activar el modo sin conexión:', error.code || error);
  });

// ─────────────────────────────────────────────────────────────
// ESTADO GLOBAL DE LA CUENTA
// ─────────────────────────────────────────────────────────────
window.currentUser       = null;
window.cuentaAccesoTotal = false;   // Techo máximo de la cuenta

// ─────────────────────────────────────────────────────────────
// Lee el documento raíz de la cuenta y extrae el plan de suscripción.
// ─────────────────────────────────────────────────────────────
const CLAVE_PLAN = (uid) => `saiteck.plan.${uid}`;

async function cargarSuscripcionCuenta(uid) {
  try {
    const docSnap = await window.db.collection('users').doc(uid).get();

    if (docSnap.exists) {
      const data = docSnap.data();
      // Plan Basic = false | Plan Pro = true
      window.cuentaAccesoTotal = data.accesoTotal === true;
      // Límite de usuarios secundarios controlado desde Firestore Console
      window.cuentaMaxUsuarios = typeof data.maxUsuarios === 'number'
        ? data.maxUsuarios
        : 5;
    } else {
      // Documento aún no creado en el nuevo proyecto → Crearlo con plan Basic por defecto
      await window.db.collection('users').doc(uid).set({
        accesoTotal: false,
        maxUsuarios: 5,
        creadoEn:    firebase.firestore.FieldValue.serverTimestamp()
      });
      window.cuentaAccesoTotal = false;
      window.cuentaMaxUsuarios = 5;
    }

    // Copia local: sin conexión y sin lectura previa, una cuenta Pro bajaría a Basic
    try {
      localStorage.setItem(CLAVE_PLAN(uid), JSON.stringify({
        accesoTotal: window.cuentaAccesoTotal, maxUsuarios: window.cuentaMaxUsuarios
      }));
    } catch (_) { /* almacenamiento lleno o bloqueado: no es crítico */ }

    console.log(
      `[Suscripción] ${uid} → plan: ${window.cuentaAccesoTotal ? 'Pro' : 'Basic'} | maxUsuarios: ${window.cuentaMaxUsuarios}`
    );
  } catch (error) {
    console.error('Error al leer suscripción de cuenta:', error);
    // Último plan conocido en ESTE dispositivo; si no hay, el más restringido
    let guardado = null;
    try { guardado = JSON.parse(localStorage.getItem(CLAVE_PLAN(uid)) || 'null'); } catch (_) { /* dato dañado */ }
    window.cuentaAccesoTotal = guardado?.accesoTotal === true;
    window.cuentaMaxUsuarios = typeof guardado?.maxUsuarios === 'number' ? guardado.maxUsuarios : 5;
    console.warn(`[Suscripción] Sin lectura del servidor: se usa el último plan conocido (${window.cuentaAccesoTotal ? 'Pro' : 'Basic'}).`);
  }
}

// ─────────────────────────────────────────────────────────────
// Observador de autenticación
// ─────────────────────────────────────────────────────────────
let uidConSesion = null;

window.auth.onAuthStateChanged(async (user) => {
  // Al cerrar sesión (o cambiar de cuenta) se recarga la página: así no quedan
  // en memoria datos, perfil activo ni escuchas en vivo de la cuenta anterior.
  if (uidConSesion && uidConSesion !== user?.uid) {
    window.currentUser = null;
    sessionStorage.removeItem('usuarioActual');
    window.location.reload();
    return;
  }
  uidConSesion = user?.uid || null;
  window.currentUser = user;

  if (user) {
    console.log('Usuario autenticado:', user.email);

    // 1. Leer plan de suscripción ANTES de mostrar cualquier pantalla
    await cargarSuscripcionCuenta(user.uid);

    // 2. Mostrar selección de perfil
    mostrarSeleccionPerfil();
  } else {
    console.log('Usuario no autenticado');
    window.cuentaAccesoTotal = false;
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
    loginForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      const email     = document.getElementById('loginEmail').value;
      const password  = document.getElementById('loginPassword').value;
      const errorDiv  = document.getElementById('loginError');

      try {
        await window.auth.signInWithEmailAndPassword(email, password);
        errorDiv.textContent = '';
      } catch (error) {
        console.error('Error en login:', error);
        errorDiv.textContent = obtenerMensajeError(error.code);
      }
    });
  }

  // Botón cerrar sesión desde pantalla de selección de perfil
  const btnLogoutFromProfiles = document.getElementById('btnLogoutFromProfiles');
  if (btnLogoutFromProfiles) {
    btnLogoutFromProfiles.addEventListener('click', async () => {
      // window.dialogos lo define js/modules/dialogos.js (se carga con app.js)
      const confirmado = await window.dialogos.confirmar('¿Cerrar sesión?', {
        titulo: 'Cerrar sesión', textoAceptar: 'Cerrar sesión'
      });
      if (confirmado) {
        try {
          await window.auth.signOut();
        } catch (error) {
          console.error('Error al cerrar sesión:', error);
          window.dialogos.error('Error al cerrar sesión');
        }
      }
    });
  }
});

// ─────────────────────────────────────────────────────────────
// Mensajes de error de autenticación
// ─────────────────────────────────────────────────────────────
function obtenerMensajeError(code) {
  const mensajes = {
    'auth/email-already-in-use':   'Este email ya está registrado',
    'auth/invalid-email':          'Email inválido',
    'auth/user-not-found':         'Usuario no encontrado',
    'auth/wrong-password':         'Contraseña incorrecta',
    'auth/weak-password':          'La contraseña es muy débil',
    'auth/too-many-requests':      'Demasiados intentos. Intenta más tarde',
    'auth/network-request-failed': 'Error de conexión. Verifica tu internet',
    'auth/invalid-credential':     'Credenciales inválidas. Verifica tu email y contraseña'
  };
  return mensajes[code] || 'Error de autenticación. Intenta nuevamente';
}