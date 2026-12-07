# MEJORAS

Cambios propios sobre OpenReply original (diwennee/openreply). Si actualizas desde `upstream`, vuelve a aplicarlos.

## 2026-12-07 · Actualización de seguridad de dependencias

Base: commit `553bd17` de upstream. `npm audit` daba 37 vulnerabilidades (5 críticas); ahora da 0.

- `npm audit fix`: actualiza dentro de los rangos permitidos `next`, `next-auth`, `@auth/*`, `prisma`, `zod` y otras.
- `nodemailer` pasa de `^7.0.13` a `^10.6.4`, con un `overrides` para que `@auth/core` y `next-auth` usen esa misma versión. Su peerDependency solo admite 7 u 8, pero ninguna de las dos está libre de vulnerabilidades. Solo se usa en el proveedor de email de Auth.js (`lib/auth.ts`).
- `overrides.effect`: `^3.22.6`. Prisma 7.10.1 fija `effect@3.20.0`, afectada por GHSA-7589-6fvf-x4pw.

Verificado: `npm run typecheck` sin errores, `npm test` con 416 pruebas superadas y `npm run build` correcto.
Pendiente de comprobar en producción que llega el correo de acceso enviado con `EMAIL_SERVER` (Gmail).
