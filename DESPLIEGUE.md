# Desplegar SaiTeck

## Solo la primera vez (V 1.5): permiso para la sesión por equipo

Desde la V 1.5, al ingresar un NIP la función `nipPerfil` entrega una sesión con los
permisos de ese perfil **solo a ese equipo** (auditoría A-07). Para firmarla, la cuenta de
servicio de las funciones necesita un permiso que no trae de fábrica.

1. En Google Cloud Console, proyecto `saiteck-pos-db907`, habilita **IAM Service Account
   Credentials API** (`iamcredentials.googleapis.com`).
2. En Cloud Run, abre el servicio `nipperfil` → pestaña **Seguridad** y copia la cuenta de
   servicio (normalmente termina en `-compute@developer.gserviceaccount.com`).
3. En **IAM y administración → IAM**, edita esa cuenta y agrega el rol **Creador de tokens de
   cuenta de servicio** (`roles/iam.serviceAccountTokenCreator`).

O con `gcloud`, sustituyendo `CUENTA`:

```
gcloud services enable iamcredentials.googleapis.com --project saiteck-pos-db907
gcloud projects add-iam-policy-binding saiteck-pos-db907 \
  --member="serviceAccount:CUENTA" --role="roles/iam.serviceAccountTokenCreator"
```

Si falta el permiso la app sigue funcionando, pero como antes: los permisos del NIP se
comparten entre los equipos de la cuenta. Referencia:
https://firebase.google.com/docs/auth/admin/create-custom-tokens

## Cada versión

1. Actualiza `public/js/modules/version.js` y `VERSION` en `public/sw.js`.
2. Despliega todo junto:

```
firebase deploy --only firestore:rules,functions,hosting
```

## Comprobar la sesión por equipo

1. Ingresa tu NIP de administrador en un equipo y el de un empleado en otro.
2. En los logs de `nipPerfil` no debe aparecer `[nipPerfil] A-07: no se pudo firmar…`. Si
   aparece, falta el permiso de arriba (puede tardar unos minutos en aplicarse).
