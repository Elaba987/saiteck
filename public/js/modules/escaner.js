// escaner.js - Módulo de escaneo de códigos de barras via cámara
// Incluye controles avanzados: zoom, enfoque y linterna (flash)

import { mensajeDeError } from './errores.js';

// El mismo código no se registra otra vez mientras siga a la vista: debe dejar de
// verse este tiempo. Así dos piezas iguales se pasan una por una.
const PAUSA_REPETIDO_MS = 1500;

export class EscanerManager {
    constructor() {
        this.codeReader   = null;
        this.isScanning   = false;
        this.scanCallback = null;

        // Estado de controles avanzados
        this._track       = null;   // MediaStreamTrack activo
        this._flashOn     = false;
        this._zoomActual  = 1;
        this._zoomMin     = 1;
        this._zoomMax     = 1;
        this._soportaZoom  = false;
        this._soportaFlash = false;
        this._soportaFoco  = false;

        // AudioContext reutilizable para el beep de confirmación (evita
        // crear un contexto nuevo — y nunca cerrarlo — cada vez que se
        // escanea un código; se crea una sola vez, de forma perezosa).
        this._audioCtx = null;

        // Cada apertura o cierre inicia una sesión nueva; lo que termine
        // después para una sesión anterior se descarta.
        this._sesion = 0;
    }

    // ─── API PÚBLICA ────────────────────────────────────────────────────

    /**
     * Abre el modal del escáner y llama a callback(codigo) cuando detecta uno.
     * Con `continuo` la cámara sigue abierta para pasar varios productos, y el
     * callback devuelve { ok, texto } para mostrar qué pasó con cada código.
     */
    async abrir(callback, { continuo = false } = {}) {
        this.scanCallback = callback;
        this._continuo    = continuo;
        this._vistos      = new Map();   // código → última vez que se vio
        this._mostrarModal();
        await this._iniciarCamara();
    }

    /** Cierra el escáner y libera la cámara */
    cerrar() {
        this._sesion++;
        this._detenerCamara();
        this._ocultarModal();
        this._resetControles();
    }

    // ─── MODAL ──────────────────────────────────────────────────────────

    _mostrarModal() {
        const modal = document.getElementById('modalEscaner');
        if (modal) { modal.classList.remove('hidden'); modal.style.display = 'flex'; }
    }

    _ocultarModal() {
        const modal = document.getElementById('modalEscaner');
        if (modal) { modal.classList.add('hidden'); modal.style.display = 'none'; }
    }

    // ─── CÁMARA ─────────────────────────────────────────────────────────

    async _iniciarCamara() {
        if (!window.ZXing) {
            this._setStatus('❌ Librería de escaneo no disponible', true);
            return;
        }

        const sesion = ++this._sesion;
        const vigente = () => sesion === this._sesion;

        try {
            this._setStatus('🔍 Iniciando cámara...');

            const lector    = new ZXing.BrowserMultiFormatReader();
            this.codeReader = lector;
            const devices   = await lector.listVideoInputDevices();
            if (!vigente()) return; // se cerró mientras se buscaba la cámara

            if (devices.length === 0) {
                this._setStatus('❌ No se encontró ninguna cámara', true);
                return;
            }

            // Preferir cámara trasera (environment)
            const trasera = devices.find(d => /back|rear|environment/i.test(d.label));
            const deviceId = trasera?.deviceId ?? devices[devices.length - 1]?.deviceId;

            this.isScanning = true;
            this._setStatus(this._continuo
                ? '📷 Pasa los productos uno tras otro. Al terminar, cierra con ✕'
                : '📷 Apunta al código de barras');

            await lector.decodeFromVideoDevice(
                deviceId,
                document.getElementById('escanerVideo'),
                (result, error) => {
                    if (result && vigente() && this.isScanning) {
                        this._alEscanear(result.getText());
                    }
                    // NotFoundException es normal cuando no hay código en el frame; ignorar
                    if (error && !(error instanceof ZXing.NotFoundException)) {
                        console.warn('[Escáner]', error.message);
                    }
                }
            );

            if (!vigente()) {
                try { lector.reset(); } catch (_) {} // no dejar la cámara encendida
                return;
            }

            // Obtener el track activo para los controles avanzados
            const video = document.getElementById('escanerVideo');
            if (video?.srcObject) {
                const tracks = video.srcObject.getVideoTracks();
                if (tracks.length > 0) {
                    this._track = tracks[0];
                    await this._detectarCapacidades();
                    this._renderizarControlesAvanzados();
                }
            }

        } catch (err) {
            if (!vigente()) return;
            const mensajes = {
                'NotAllowedError' : ['ESC-001', '❌ Permiso de cámara denegado. Habilítalo en tu navegador.'],
                'NotFoundError'   : ['ESC-002', '❌ No se encontró ninguna cámara en este dispositivo.'],
                'NotReadableError': ['ESC-003', '❌ La cámara está siendo usada por otra aplicación.'],
            };
            const [codigo, texto] = mensajes[err?.name] ?? ['ESC-004', '❌ No se pudo abrir la cámara.'];
            this._setStatus(mensajeDeError(codigo, texto, err), true);
        }
    }

    _detenerCamara() {
        this.isScanning = false;

        // Apagar flash si estaba encendido
        if (this._flashOn && this._track) {
            try { this._track.applyConstraints({ advanced: [{ torch: false }] }); } catch (_) {}
        }
        this._flashOn = false;

        if (this.codeReader) {
            try { this.codeReader.reset(); } catch (_) {}
            this.codeReader = null;
        }

        // Asegurarnos de apagar el stream aunque reset() falle
        const video = document.getElementById('escanerVideo');
        if (video?.srcObject) {
            video.srcObject.getTracks().forEach(t => t.stop());
            video.srcObject = null;
        }

        this._track = null;
    }

    // ─── CAPACIDADES DE LA CÁMARA ────────────────────────────────────────

    async _detectarCapacidades() {
        if (!this._track) return;

        try {
            const caps = this._track.getCapabilities?.() || {};

            // Zoom
            if (caps.zoom) {
                this._soportaZoom = true;
                this._zoomMin     = caps.zoom.min ?? 1;
                this._zoomMax     = caps.zoom.max ?? 1;
                this._zoomActual  = caps.zoom.min ?? 1;
            }

            // Flash / linterna
            if (caps.torch !== undefined) {
                this._soportaFlash = true;
            }

            // Enfoque
            if (caps.focusMode) {
                this._soportaFoco = true;
            }

        } catch (e) {
            console.warn('[Escáner] No se pudieron leer capacidades de cámara', e);
        }
    }

    // ─── CONTROLES AVANZADOS ────────────────────────────────────────────

    _renderizarControlesAvanzados() {
        const contenedor = document.getElementById('escanerControlesAvanzados');
        if (!contenedor) return;

        // Solo mostrar si hay al menos una capacidad disponible
        if (!this._soportaZoom && !this._soportaFlash && !this._soportaFoco) {
            contenedor.style.display = 'none';
            return;
        }

        contenedor.style.display = 'flex';
        contenedor.innerHTML = '';

        // ── Botón de Flash ──
        if (this._soportaFlash) {
            const btnFlash = document.createElement('button');
            btnFlash.id        = 'escanerBtnFlash';
            btnFlash.className = 'escaner-ctrl-btn';
            btnFlash.title     = 'Encender/Apagar linterna';
            btnFlash.innerHTML = '🔦';
            btnFlash.addEventListener('click', () => this._toggleFlash(btnFlash));
            contenedor.appendChild(btnFlash);
        }

        // ── Slider de Zoom ──
        if (this._soportaZoom && this._zoomMax > this._zoomMin) {
            const zoomWrapper = document.createElement('div');
            zoomWrapper.className = 'escaner-zoom-wrapper';

            const labelZoom = document.createElement('span');
            labelZoom.className   = 'escaner-zoom-label';
            labelZoom.id          = 'escanerZoomLabel';
            labelZoom.textContent = `🔎 ${this._zoomActual.toFixed(1)}×`;

            const sliderZoom = document.createElement('input');
            sliderZoom.type      = 'range';
            sliderZoom.id        = 'escanerSliderZoom';
            sliderZoom.className = 'escaner-slider-zoom';
            sliderZoom.min       = this._zoomMin;
            sliderZoom.max       = this._zoomMax;
            sliderZoom.step      = (this._zoomMax - this._zoomMin) / 20 || 0.1;
            sliderZoom.value     = this._zoomActual;

            sliderZoom.addEventListener('input', (e) => {
                this._aplicarZoom(parseFloat(e.target.value), labelZoom);
            });

            zoomWrapper.appendChild(labelZoom);
            zoomWrapper.appendChild(sliderZoom);
            contenedor.appendChild(zoomWrapper);
        }

        // ── Botón Enfoque automático ──
        if (this._soportaFoco) {
            const btnFoco = document.createElement('button');
            btnFoco.id        = 'escanerBtnFoco';
            btnFoco.className = 'escaner-ctrl-btn';
            btnFoco.title     = 'Reenfocar';
            btnFoco.innerHTML = '🎯';
            btnFoco.addEventListener('click', () => this._reenfocar(btnFoco));
            contenedor.appendChild(btnFoco);
        }
    }

    async _toggleFlash(btn) {
        if (!this._track || !this._soportaFlash) return;
        try {
            this._flashOn = !this._flashOn;
            await this._track.applyConstraints({ advanced: [{ torch: this._flashOn }] });
            btn.classList.toggle('is-on', this._flashOn);
            btn.title = this._flashOn ? 'Apagar linterna' : 'Encender linterna';
        } catch (e) {
            console.warn('[Escáner] Flash no soportado:', e);
            this._flashOn = false;
        }
    }

    async _aplicarZoom(valor, labelEl) {
        if (!this._track || !this._soportaZoom) return;
        try {
            this._zoomActual = valor;
            await this._track.applyConstraints({ advanced: [{ zoom: valor }] });
            if (labelEl) labelEl.textContent = `🔎 ${valor.toFixed(1)}×`;
        } catch (e) {
            console.warn('[Escáner] Zoom no pudo aplicarse:', e);
        }
    }

    async _reenfocar(btn) {
        if (!this._track || !this._soportaFoco) return;
        try {
            btn.disabled = true; // el estado atenuado lo define el CSS (:disabled)

            // Primero forzar "single" (dispara el autofocus una vez)
            await this._track.applyConstraints({ advanced: [{ focusMode: 'single-shot' }] });

            // Volver a continuo después de un instante
            setTimeout(async () => {
                try {
                    await this._track.applyConstraints({ advanced: [{ focusMode: 'continuous' }] });
                } catch (_) {}
                btn.disabled      = false;
            }, 600);

        } catch (e) {
            // Si no existe 'single-shot', intentar 'auto'
            try {
                await this._track.applyConstraints({ advanced: [{ focusMode: 'auto' }] });
            } catch (_) {}
            btn.disabled      = false;
            console.warn('[Escáner] Reenfoque parcial:', e);
        }
    }

    _resetControles() {
        this._flashOn    = false;
        this._zoomActual = this._zoomMin;
        this._soportaZoom  = false;
        this._soportaFlash = false;
        this._soportaFoco  = false;

        const contenedor = document.getElementById('escanerControlesAvanzados');
        if (contenedor) {
            contenedor.style.display = 'none';
            contenedor.innerHTML     = '';
        }
    }

    // ─── DETECCIÓN ──────────────────────────────────────────────────────

    _alEscanear(rawCode) {
        if (!this.isScanning) return;

        // Las claves son numéricas. Solo se quitan separadores; quitar letras
        // convertía "ABC123" en 123, que podía ser OTRO producto.
        const codigo = String(rawCode).replace(/[\s-]/g, '');
        if (!/^\d+$/.test(codigo)) {
            this._setStatus(`⚠️ "${rawCode}" no es una clave numérica. Escanea otro código.`, true);
            return; // seguir escaneando
        }

        if (this._continuo) { this._registrarYSeguir(codigo); return; }

        this.isScanning = false; // evitar doble disparo
        this._setStatus(`✅ ${codigo}`, false);
        this._beep();
        if (navigator.vibrate) navigator.vibrate([40, 20, 40]);

        // Pequeña pausa para que el usuario vea el resultado antes de cerrar
        const sesion = this._sesion;
        setTimeout(() => {
            if (sesion !== this._sesion) return; // el usuario cerró el escáner
            this.cerrar();
            if (this.scanCallback) this.scanCallback(codigo);
        }, 350);
    }

    _registrarYSeguir(codigo) {
        const ahora  = Date.now();
        const ultima = this._vistos.get(codigo);
        this._vistos.set(codigo, ahora);
        if (ahora - ultima < PAUSA_REPETIDO_MS) return;

        const { ok, texto } = this.scanCallback(codigo);
        this._setStatus(texto, !ok);
        this._beep(ok ? 1800 : 400);
        if (navigator.vibrate) navigator.vibrate(ok ? [40, 20, 40] : 300);
        // Agregar un producto enfoca el buscador, y en el celular eso abriría el teclado
        document.getElementById('modalEscaner')?.focus({ preventScroll: true });
    }

    // ─── UTILIDADES ─────────────────────────────────────────────────────

    _setStatus(texto, esError = false) {
        const el = document.getElementById('escanerStatus');
        if (el) {
            el.textContent = texto;
            el.classList.toggle('is-error', esError);
        }
    }

    _beep(frecuencia = 1800) {
        try {
            // Se reutiliza un único AudioContext para todos los beeps del
            // escáner en vez de instanciar uno nuevo cada vez (los navegadores
            // limitan la cantidad de AudioContext simultáneos y el código
            // original nunca los cerraba, acumulándolos en cada escaneo).
            if (!this._audioCtx) {
                this._audioCtx = new (window.AudioContext || window.webkitAudioContext)();
            }
            const ctx = this._audioCtx;
            if (ctx.state === 'suspended') ctx.resume();

            const osc  = ctx.createOscillator();
            const gain = ctx.createGain();
            osc.connect(gain);
            gain.connect(ctx.destination);
            osc.frequency.value = frecuencia;
            osc.type            = 'sine';
            gain.gain.setValueAtTime(0.3, ctx.currentTime);
            gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.15);
            osc.start();
            osc.stop(ctx.currentTime + 0.15);
        } catch (_) {}
    }
}