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

## 2026-12-10 · Canal de YouTube (respuesta en el comentario, sin DM)

Un canal de YouTube se conecta como una cuenta META más, con `metaLogin = YOUTUBE`. El ID del canal (UC…) va en `instagramId` y el **refresh token de Google**, cifrado, en `accessToken`. Reutiliza las campañas, la cola, los logs y el reconciliador. YouTube no tiene webhooks ni mensajes privados: los comentarios se leen por polling (el reconciliador del worker, cada 5 min) y la única respuesta es pública, en el propio comentario.

**Conexión.** Se usa un cliente OAuth Web de Google Cloud, con la pantalla de consentimiento en **producción**; en modo Testing el refresh token caducaría a los 7 días. Variables nuevas: `YOUTUBE_CLIENT_ID` y `YOUTUBE_CLIENT_SECRET`, en Vercel y en el worker. El botón *Connect YouTube channel* de Settings lleva a `GET /api/youtube/connect`, que redirige a Google con el scope `youtube.force-ssl`, `access_type=offline` y `prompt=consent`. `GET /api/youtube/callback` canjea el código, lee el canal (`channels.list mine=true`) y guarda la cuenta. El token de acceso (1 h) se pide con el refresh token y se guarda en memoria.

**Respuesta.** La respuesta usa el texto de la *respuesta pública* de la campaña si está activada. Si no, usa el *mensaje del DM*. Si se publica, el log queda `SENT` con `dmSentAt` y `publicReplySentAt`. Si YouTube la rechaza, cuenta como intento (máximo 3); la cuota agotada no cuenta. Si el resultado es dudoso, no se reintenta, para no responder dos veces.

**Cuota** (10.000 unidades/día):
- Listar comentarios de un video cuesta 1 unidad, y la lista de videos, 2 (`playlistItems` del playlist UU… + `videos` para contadores; nunca `search.list`, que cuesta 100).
- Cada respuesta cuesta 50.
- Una campaña "cualquier video" revisa los 5 últimos videos (Instagram revisa 10): unas 2.000 unidades/día de lectura, que dejan sitio para unas 150 respuestas diarias.

**Archivos:**
- `prisma/schema.prisma` y la migración `20261210120000_youtube_channel_login`: valor `YOUTUBE` en el enum `MetaLogin`.
- `lib/youtube/client.ts` (nuevo): OAuth (URL, canje del código, renovación del token con caché), canal, videos, comentarios y respuesta, convertidos a los tipos de Instagram. Los errores de Google se traducen a las clases de Meta: 401 → `TokenExpiredError`, cuota → `RateLimitError`, y 400/403/404 → `PermissionError`.
- `lib/instagram/context.ts`: `youtube` en el contexto META.
- `lib/meta/client.ts`: `isYouTube()`.
  - Respuesta pública, comentarios, perfil y videos → `lib/youtube/client.ts`.
  - Los envíos de DM lanzan `PermissionError`.
  - Seguimiento → `null`; conversaciones → `[]`; webhooks → `{success:false}`; estadísticas → `PermissionError`. Nada de esto llama a ninguna API.
- `lib/queue/dm-worker.ts`: `replyOnYouTube()`, llamado en `processComment` antes de la rama de Instagram. `followGateApplies()` excluye YouTube.
- `lib/polling/comment-reconciler.ts`: tipo ampliado y `YOUTUBE_RECENT_MEDIA_LIMIT = 5`.
- `lib/automation/attach-next-reel.ts`: en YouTube, "el próximo video" admite cualquier video.
- `app/api/youtube/connect/route.ts` y `app/api/youtube/callback/route.ts` (nuevos).
- Panel:
  - `lib/account-label.ts` muestra "YouTube · nombre" e incluye `isYouTubeAccount()`.
  - `campaign-builder` oculta el follow-gate.
  - `components/youtube-connect-notice.tsx` (nuevo).
  - Botón en Settings.
  - 6 textos nuevos en los 4 catálogos.
- Tests: `__tests__/youtube.test.ts` (nuevo).

**Para activarlo:**
1. Redesplegar en Vercel: la migración la aplica `vercel-build`.
2. `YOUTUBE_CLIENT_ID` y `YOUTUBE_CLIENT_SECRET` en Vercel y en el worker.
3. Settings → *Connect YouTube channel*, entrando con la cuenta del canal. Google avisa de "app no verificada": Configuración avanzada → Ir a la app.

**Limitaciones:**
- Sin DM.
- Sin estadísticas por video en Overview (solo likes y número de comentarios).
- La respuesta puede tardar hasta 5 minutos.
- Las respuestas con enlaces pueden quedar retenidas como spam por YouTube, así que conviene remitir a la descripción o al comentario fijado.

Verificado: `typecheck`, `lint` y `build` correctos; `npm test` con 438 pruebas superadas (9 nuevas).

## 2026-12-10 · Métricas extra en Overview (tiempo de visualización, tasa de salto, seguidores ganados)

Overview pide una **segunda petición de insights**, aparte, para las 50 publicaciones más recientes, así que si Meta rechaza una de estas métricas no se pierden las de siempre:
- **Reels** (`media_product_type = REELS`): `ig_reels_avg_watch_time`, que viene en milisegundos (verificado con datos reales: 10836 → 10,8 s), y `reels_skip_rate` (porcentaje de reproducciones saltadas en los 3 primeros segundos; verificado: 59.6).
- **Fotos y carruseles** (`FEED`): `follows`. Según la documentación de Meta, `follows` solo existe para FEED y STORY, **no para reels**. Tampoco hay ningún campo con la duración del video, así que no se puede calcular el "% visto".
- Si la petición conjunta falla, se repite métrica a métrica. No se piden para Páginas de Facebook, YouTube, Zernio ni cuentas sin permiso de insights.

**Archivos:**
- `lib/meta/client.ts`: campos nuevos en `InstagramMediaInsights`.
- `app/api/instagram/overview/route.ts`: `EXTRA_INSIGHTS_LIMIT = 50` y la segunda petición. En cada post se añaden `avgWatchSeconds`, `skipRate` y `follows`; en los totales, `follows` (suma) y `avgWatchSeconds` (media de los reels).
- `app/(dashboard)/overview/page.tsx`: 2 tarjetas nuevas (8 en total, en 2 filas de 4) y 3 columnas nuevas en la tabla, con una explicación al pasar el ratón.
- 8 textos nuevos en los 4 catálogos.

Verificado: `typecheck`, `lint` y `build` correctos; `npm test` con 438 pruebas superadas.

**Nota (10 de diciembre de 2026):** Meta bloqueó la app ("API access blocked", subcode 5258005) hasta que **todos** los administradores de la app y del portafolio confirmaron su cuenta del portal para desarrolladores, incluido el perfil secundario. Si vuelve a pasar, empieza por ahí.

## 2026-12-10 · Métricas de Overview en la API y el MCP (solo lectura)

Con las mismas claves de servicio (`Authorization: Bearer orp_…`, scope `campaigns:read`) y el mismo límite de 120 peticiones/min:
- `GET /api/v1/metrics?limit=1-100` (50 por defecto) y la herramienta MCP `get_post_metrics` `{ limit? }`. Devuelven las publicaciones más recientes de cada cuenta de Instagram y de cada Página de Facebook conectada (YouTube no se incluye), cada una con: `id`, `permalink`, `timestamp`, `caption`, `type` (reel/photo/carousel/video), `views`, `reach`, `likes`, `comments`, `saved`, `shares`, `avgWatchSeconds` y `skipRatePercent`. `null` significa que la plataforma no da esa métrica (watch time y skip rate solo existen en reels y solo para los 50 más recientes; las Páginas no tienen insights). Si una cuenta falla, lleva `error` y no oculta las demás.
- `GET /api/v1/followers` y la herramienta MCP `get_followers`: seguidores actuales de cada cuenta (suscriptores en YouTube) y la serie diaria guardada (90 días). **No escribe**: a diferencia de Overview, no guarda instantánea; la serie la rellenan el cron diario y Overview. Si la plataforma falla, devuelve el último total guardado y un `error`.
- Las tres herramientas de antes (`list_campaigns`, `get_campaign`, `get_campaign_stats`) y `/api/v1/campaigns` no cambian.

**Archivos:**
- `lib/reports/post-metrics.ts` (nuevo): `collectPostMetrics()`, el cálculo por publicación que antes estaba dentro de la ruta de Overview. Lo usan Overview y la API, así que dan las mismas cifras.
- `app/api/instagram/overview/route.ts`: usa `collectPostMetrics` y su respuesta no cambia (caption recortado a 120 caracteres).
- `lib/integrations/metrics.ts` (nuevo): `getPostMetrics()`, `getFollowers()` y `parseMetricsLimit()`.
- `app/api/v1/metrics/route.ts` y `app/api/v1/followers/route.ts` (nuevos).
- `lib/integrations/mcp.ts`: 2 herramientas nuevas. `app/api/mcp/route.ts`: `maxDuration = 60`.
- `app/(dashboard)/integrations/page.tsx` y `docs/integrations.md`: rutas nuevas documentadas.
- Tests: `__tests__/integrations-metrics.test.ts` (nuevo). En `integrations.test.ts`, la lista esperada de herramientas incluye las 2 nuevas.

Verificado: `typecheck`, `lint` y `build` correctos; `npm test` con 445 pruebas superadas (7 nuevas).

## 2026-12-13 · Worker sin servidor: una pasada por llamada desde un cron externo

Para no depender de una VM siempre encendida (Oracle no se pudo crear). Un programador externo gratuito (cron-job.org) llama cada 5 minutos a `GET /api/cron/run-worker` con `Authorization: Bearer <CRON_SECRET>`. Cada llamada:
1. Marca el heartbeat.
2. Hace la misma pasada de sondeo que el worker: `attachPendingNextReels()` y `reconcileComments()`. Si falla, sigue con la cola.
3. Procesa la cola `dm-processing` con el mismo `processJob` (concurrencia 5) hasta que se vacía (`drained`) o se agotan unos 40 s. `worker.close()` deja terminar los envíos en curso; `maxDuration = 60`.
4. Vuelve a marcar el heartbeat, con una caducidad de 7 minutos (en vez de 2) para que `/api/health` no lo dé por caído entre llamadas.

Los jobs retrasados (follow-ups, re-comprobación del follow-gate, ritmo de DMs y reintentos) salen en la primera pasada después de que venzan, así que pueden tardar hasta 5 minutos más. El worker permanente (`npm run worker`) sigue funcionando igual; no hay que usar los dos a la vez, aunque es seguro hacerlo (BullMQ reparte los jobs).

**Archivos:**
- `lib/queue/serverless-run.ts` (nuevo): `runWorkerPass()`.
- `app/api/cron/run-worker/route.ts` (nuevo): comprueba el secreto con `timingSafeEqual`; acepta GET y POST.
- `lib/queue/dm-worker.ts`: `createDMWorker({ autorun })`, que por defecto sigue siendo `true`.
- `lib/ops/worker-health.ts`: el heartbeat acepta `ttlSeconds`, que se guarda en el propio heartbeat; `getWorkerHealth()` lo respeta.
- Tests: `__tests__/serverless-worker.test.ts` (nuevo, 5).

Verificado: `typecheck`, `lint` y `build` correctos; `npm test` con 450 pruebas superadas.
