// eslint.config.mjs - Revisor de código. Se corre desde la carpeta pruebas: npm run revisar
import js from '@eslint/js';
import globals from 'globals';

const propias = {
    firebase: 'readonly', ZXing: 'readonly',
    // Datos de la página de ventas (public/home/js/datos.js)
    CONTACTO: 'writable', PLANES: 'writable', PAQUETES: 'writable', EQUIPO: 'writable',
    FAQ: 'writable', TABLA: 'writable', REPORTES: 'writable', PRODUCTOS: 'writable'
};

export default [
    { ignores: ['**/node_modules/**', 'public/vendor/**'] },
    {
        files: ['public/**/*.js', 'functions/**/*.js', 'pruebas/**/*.mjs'],
        languageOptions: {
            ecmaVersion: 2024, sourceType: 'module',
            globals: { ...globals.browser, ...globals.serviceworker, ...globals.node, ...propias }
        },
        rules: {
            ...js.configs.recommended.rules,
            // Un nombre con _ delante dice que se descarta a propósito
            'no-unused-vars': ['error', { args: 'none', caughtErrors: 'none', ignoreRestSiblings: true, varsIgnorePattern: '^_' }],
            'no-empty': ['error', { allowEmptyCatch: true }],
            'no-unreachable-loop': 'error',
            'no-self-compare': 'error',
            'array-callback-return': 'error',
            'no-constructor-return': 'error',
            'no-template-curly-in-string': 'error'
        }
    },
    // Los usan los otros archivos de la página de ventas
    { files: ['public/home/js/datos.js'], rules: { 'no-unused-vars': 'off' } }
];
