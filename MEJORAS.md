# MEJORAS

Cambios propios sobre OpenReply original (diwennee/openreply). Si actualizas desde `upstream`, vuelve a aplicarlos.

## 2026-12-07 · Actualización de seguridad de dependencias

Base: commit `553bd17` de upstream. `npm audit` daba 37 vulnerabilidades (5 críticas); ahora da 0.

- `npm audit fix`: actualiza dentro de los rangos permitidos `next`, `next-auth`, `@auth/*`, `prisma`, `zod` y otras.
- `nodemailer` pasa de `^7.0.13` a `^10.6.4`, con un `overrides` para que `@auth/core` y `next-auth` usen esa misma versión. Su peerDependency solo admite 7 u 8, pero ninguna de las dos está libre de vulnerabilidades. Solo se usa en el proveedor de email de Auth.js (`lib/auth.ts`).
- `overrides.effect`: `^3.22.6`. Prisma 7.10.1 fija `effect@3.20.0`, afectada por GHSA-7589-6fvf-x4pw.

Verificado: `npm run typecheck` sin errores, `npm test` con 416 pruebas superadas y `npm run build` correcto.
Pendiente de comprobar en producción que llega el correo de acceso enviado con `EMAIL_SERVER` (Gmail).

## 2026-12-09 · Páginas de Facebook (comentarios + mensaje privado por Messenger)

Una Página de Facebook se conecta como una cuenta META más, con `metaLogin = FACEBOOK_PAGE`. El ID de la Página va en `instagramId` y su token de Página, cifrado, en `accessToken`. Así se reutilizan las campañas, la cola, los logs, el limitador y el reconciliador.

**Conexión.** No hay diálogo de login: la configuración de Unified login solo admite permisos `instagram_*`. Se usa un **usuario del sistema** del portafolio comercial, con la Página asignada y los permisos `pages_show_list`, `pages_read_engagement`, `pages_read_user_content`, `pages_manage_engagement`, `pages_manage_metadata`, `pages_messaging` y `business_management`. Su token, que nunca caduca, va en la variable nueva `FACEBOOK_SYSTEM_USER_TOKEN`, en Vercel y en el worker. El botón *Connect Facebook Page* de Settings llama a `POST /api/facebook/connect`, que:
1. Lee `/me/accounts` para obtener cada Página y su token.
2. Suscribe la Página a `feed,messages,messaging_postbacks,message_reads`.
3. Guarda la cuenta.

**Archivos:**
- `prisma/schema.prisma` y la migración `20261209120000_facebook_page_login`: valor `FACEBOOK_PAGE` en el enum `MetaLogin`.
- `lib/instagram/context.ts`: `facebookPage` en el contexto META. `unifiedLogin` vale true para `UNIFIED` y `FACEBOOK_PAGE`, de modo que las llamadas van a graph.facebook.com.
- `lib/meta/client.ts`: ramas de Página.
  - Respuesta pública con `/{comment}/comments`.
  - Comentarios con `message`/`created_time`/`comments{from}`, convertidos al formato de Instagram.
  - Publicaciones con `/{page}/posts`, convertidas a `InstagramMedia`.
  - Perfil de la Página.
  - Suscripción a webhooks.
  - Conversaciones con `platform=messenger`.
  - Seguimiento → `null` sin llamar a Meta.
  - Estadísticas → `PermissionError` sin llamar a Meta.
  - `getSystemUserPages()`.
  - Los envíos por Messenger (`/{page}/messages` con `recipient.comment_id` y plantillas de botón) usan el mismo código que Instagram.
- `lib/meta/webhook.ts`: `object: "page"`. Los comentarios llegan en el campo `feed` con `item=comment` y `verb=add`, y se ignoran los de la propia Página. Los parsers de DM, botón y lectura aceptan `page`.
- `lib/queue/process-webhook.ts`: acepta `object: "page"` en cuentas META.
- `lib/queue/dm-worker.ts`: `followGateApplies()`. En una Página no hay follow-gate (Messenger no informa de seguidores) y se envía el enlace directamente.
- `lib/automation/attach-next-reel.ts`: en una Página, "la próxima publicación" admite cualquier tipo de post.
- `lib/polling/comment-reconciler.ts`: tipo ampliado.
- Panel:
  - `lib/account-label.ts` muestra "Facebook · nombre".
  - `account-select`, `settings` y `dashboard` lo usan.
  - `campaign-builder` oculta el follow-gate en Páginas.
  - Botón en Settings.
  - 3 textos nuevos en los 4 catálogos.
- Orden de cuentas: `orderBy [{ metaLogin: "asc" }, { connectedAt: "desc" }]` en `getWorkspaceInstagramAccount`, el layout, `/api/instagram/accounts` y `/api/dashboard/stats`. El enum ordena INSTAGRAM, UNIFIED, FACEBOOK_PAGE, así que Instagram sigue siendo la cuenta por defecto.
- Tests: `__tests__/facebook-page.test.ts` (nuevo). En `webhook.test.ts` y `agency-workspaces.test.ts` se cambiaron dos expectativas por el cambio de comportamiento.

**Para activarlo:**
1. `npm run db:migrate` en Neon.
2. `FACEBOOK_SYSTEM_USER_TOKEN` en Vercel y en el worker, y redesplegar.
3. En la app de Meta, Webhooks → objeto **Page**: callback `/api/webhook`, el mismo verify token y los campos `feed`, `messages`, `messaging_postbacks` y `message_reads`.
4. Settings → *Connect Facebook Page*.

**Limitaciones:** sin estadísticas de posts de Página en Overview (solo likes/reacciones y número de comentarios) y sin follow-gate.

Verificado: `typecheck`, `lint` y `build` correctos; `npm test` con 429 pruebas superadas (13 nuevas).
