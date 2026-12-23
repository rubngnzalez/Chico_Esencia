-- ============================================================================
-- 2026-12-22 · Notificación REAL al cliente/socio al cambiar el estado
-- ============================================================================
-- PROBLEMA (probado con el socio el 22-12-2026): al cambiar el estado de un
-- pedido en el panel el cliente no recibía ningún correo porque:
--   · «pagado» y «cancelado» no programaban ningún correo (solo «enviado» y
--     «entregado», y «entregado» solo los post-venta de días después).
--   · El guard de 2026-11-19 excluía a los pedidos canal='distribuidor'
--     (socios de la zona VIP) de TODO el journey: nunca les salía nada.
--   · Los correos programados solo salían con el cron horario de pg_cron (o el
--     botón «Procesar pendientes ahora»), no en el momento del cambio de estado.
--   · BUG en oms_procesar_seguimientos: buscaba la clave «emails_automaticos»
--     DENTRO del propio jsonb → siempre NULL y las plantillas editadas en
--     Ajustes → Emails automáticos nunca se aplicaban (siempre las de defecto).
--
-- QUÉ HACE (idempotente: se puede re-ejecutar):
--   1. oms_seguimientos admite también tipos de estado: pendiente, pagado,
--      entregado y cancelado (además de envio / cuidado / opinion).
--   2. Trigger oms_programar_seguimiento (nueva versión):
--        · TODOS los estados programan su correo con la plantilla del estado,
--          al email del cliente del pedido (para socios, el email de su perfil).
--        · Los socios (canal='distribuidor') SÍ reciben los correos de estado;
--          siguen SIN recibir el post-venta de cliente final (cuidado/opinión).
--        · «pagado» solo avisa cuando el pago NO lo notificó ya Redsys
--          (respuesta_redsys vacía): proformas de socio por transferencia,
--          transferencias y contrarrembolso. Los pagos Redsys ya tienen su
--          correo de confirmación de la compra (mensaje 1 y 1b).
--        · Si un estado se re-marca tras haberse cancelado, el correo se
--          re-programa (no se duplica si ya se envió).
--   3. Plantillas por defecto nuevas por estado (editables en Ajustes →
--      Emails automáticos): estadoPendiente, estadoPagado, estadoPagadoProforma,
--      estadoEntregado y estadoCancelado.
--   4. oms_procesar_seguimientos corregido y ampliado: clave de plantilla por
--      tipo (con estadoPagadoProforma para la proforma del socio), todas las
--      variables anteriores y envío con Resend si hay clave en vault.
--   5. Trigger AFTER UPDATE que procesa los correos pendientes AL MOMENTO del
--      cambio de estado: el correo sale al instante al cambiar el estado desde
--      el panel. El cron horario «oms-seguimientos» queda como red de seguridad
--      para los programados a futuro (consejos/opinión) y reintentos.
--
-- ENVÍO REAL: necesita pg_net y la clave de Resend en vault (una sola vez):
--     select vault.create_secret('re_tu_api_key_de_resend', 'resend_api_key');
-- Sin clave, cada correo queda en oms_outbox (Panel → Correo → Bandeja de
-- salida) descargable como .eml, igual que hasta ahora.
--
-- INSTALACIÓN: Supabase → SQL Editor → pegar TODO → Run.
-- ============================================================================

-- ─── 1 · Tipos de seguimiento: añadir los correos «de estado» ──────────────

do $tipo$
declare
  restriccion text;
begin
  select conname into restriccion
    from pg_constraint
   where conrelid = 'public.oms_seguimientos'::regclass
     and contype = 'c'
     and pg_get_constraintdef(oid) like '%tipo%';
  if restriccion is not null then
    execute format('alter table public.oms_seguimientos drop constraint %I', restriccion);
  end if;
exception when others then null;
end $tipo$;

alter table public.oms_seguimientos
  drop constraint if exists oms_seguimientos_tipo_check;

do $tipo$
begin
  if not exists (
    select 1 from pg_constraint
     where conrelid = 'public.oms_seguimientos'::regclass
       and conname = 'oms_seguimientos_tipo_check'
  ) then
    alter table public.oms_seguimientos
      add constraint oms_seguimientos_tipo_check
      check (tipo in ('pendiente', 'pagado', 'envio', 'entregado', 'cuidado', 'opinion', 'cancelado'));
  end if;
end $tipo$;

comment on column public.oms_seguimientos.tipo is
  'pendiente/pagado/entregado/cancelado = correo del estado (inmediato); envio = «en camino» (inmediato); cuidado/opinion = post-venta programado (solo canal web).';

-- ─── 2 · Plantillas por defecto por estado ─────────────────────────────────

create or replace function public.oms_plantilla_seguimiento_defecto(tipo text)
returns jsonb
language sql
stable
as $$
select case tipo
  when 'pendiente' then jsonb_build_object(
    'asunto', 'Tu pedido {{pedido}} quedó registrado — SHADDAI · Esencia de Umbral',
    'html', $tpl$<p>Hola, {{nombre}}:</p>
<p>Tu pedido <strong>{{pedido}}</strong> figura ahora como <strong>pendiente</strong> a la espera del pago o de su confirmación.</p>
<p>Detalle del pedido:</p>
{{articulos}}
<p style="margin:12px 0 0;font-size:1.05rem;"><strong>Total:</strong> {{total}}</p>
<p>En cuanto se confirme el pago te escribimos de nuevo con el siguiente paso.</p>
<p>Un saludo,<br>SHADDAI · Esencia de Umbral</p>$tpl$)
  when 'pagado' then jsonb_build_object(
    'asunto', 'Pago confirmado: {{pedido}} está en preparación — SHADDAI · Esencia de Umbral',
    'html', $tpl$<p>Hola, {{nombre}}:</p>
<p>Hemos recibido el pago de tu pedido <strong>{{pedido}}</strong>: ya está en preparación y te avisaremos en cuanto salga de nuestras manos.</p>
<p>Detalle del pedido:</p>
{{articulos}}
<p style="margin:12px 0 0;font-size:1.05rem;"><strong>Total:</strong> {{total}}</p>
<p>Gracias por confiar en SHADDAI · Esencia de Umbral.</p>$tpl$)
  when 'pagado_proforma' then jsonb_build_object(
    'asunto', 'Transferencia recibida: {{pedido}} en preparación — SHADDAI',
    'html', $tpl$<p>Hola, {{nombre}}:</p>
<p>Hemos recibido el importe de tu pedido <strong>{{pedido}}</strong> por transferencia. Ya está en preparación y te avisaremos cuando salga.</p>
<p>Detalle del pedido:</p>
{{articulos}}
<p style="margin:12px 0 0;font-size:1.05rem;"><strong>Total:</strong> {{total}}</p>
<p>Gracias por confiar en SHADDAI · Esencia de Umbral.</p>$tpl$)
  when 'envio' then jsonb_build_object(
    'asunto', 'Tu pedido {{pedido}} ya va en camino 📦',
    'html', $tpl$<p>Hola, {{nombre}}:</p>
<p>Tu paquete acaba de salir. Queremos que el trayecto sea tan fluido como esperas.</p>
{{bloqueSeguimiento}}
<p>Tiempo estimado de entrega: {{plazo}}.</p>
<p>Prepara un momento de calma para cuando lo recibas; nos hemos asegurado de cuidar cada detalle del embalaje.</p>
<p>Nos seguimos leyendo,<br>SHADDAI · Esencia de Umbral</p>$tpl$)
  when 'entregado' then jsonb_build_object(
    'asunto', 'Tu pedido {{pedido}} ha sido entregado — SHADDAI · Esencia de Umbral',
    'html', $tpl$<p>Hola, {{nombre}}:</p>
<p>Tu pedido <strong>{{pedido}}</strong> figura como <strong>entregado</strong>. Esperamos que la llegada haya ido sobre ruedas y que el momento de abrirlo haya estado a la altura.</p>
<p>Si algo no ha llegado como debía o tienes cualquier duda, responde a este correo y lo resolvemos enseguida.</p>
<p>Inhala el origen, exhala tu esencia.</p>
<p>Un abrazo,<br>SHADDAI · Esencia de Umbral</p>$tpl$)
  when 'cuidado' then jsonb_build_object(
    'asunto', '¿Cómo ha sido tu primer contacto con tu pedido?',
    'html', $tpl$<p>Hola, {{nombre}}:</p>
<p>Hace unos días que tu pedido debió llegar a tus manos. Esperamos que la llegada haya ido sobre ruedas.</p>
<p>Para que le saques el máximo partido desde el primer momento, hemos preparado una breve guía con algunos consejos esenciales de uso y conservación:</p>
<ul>
<li><strong>Conservación:</strong> guarda tu esencia lejos de la luz solar directa y de fuentes de calor; así el aroma se mantiene intacto mucho más tiempo.</li>
<li><strong>Aplicación:</strong> aplícala sobre piel hidratada (muñecas, cuello o interior de los codos): la fragancia fija mejor y se desarrolla por capas.</li>
<li><strong>Truco:</strong> espera unos segundos tras aplicarla antes de acercarla a la nariz; las notas de salida se abren con la calidez de la piel.</li>
</ul>
<p>Si te ha surgido cualquier duda sobre cómo integrarlo en tu rutina, solo tienes que responder a este mensaje. Estamos aquí para ayudarte.</p>
<p>Con aprecio,<br>SHADDAI · Esencia de Umbral</p>$tpl$)
  when 'opinion' then jsonb_build_object(
    'asunto', 'Tu opinión nos importa (de verdad)',
    'html', $tpl$<p>Hola, {{nombre}}:</p>
<p>Esperamos que estés disfrutando de tu pedido {{pedido}}.</p>
<p>Para nosotros, el trabajo no termina cuando entregamos un pedido; nos importa conocer el impacto real que tiene en quien lo recibe. Tu experiencia nos ayuda a seguir afinando cada fórmula y cada detalle.</p>
<p>¿Nos dedicarías 2 minutos para contarnos tus impresiones?</p>
<p style="text-align:center;margin:24px 0;"><a href="https://omshaddai.com/contacto.html" style="display:inline-block;background:#16261b;color:#f3eee2;font-family:Verdana,Arial,sans-serif;font-size:14px;padding:12px 22px;text-decoration:none;border-radius:4px;">Dejar mi valoración</a></p>
<p>Gracias por formar parte de esto.</p>
<p>Un abrazo,<br>SHADDAI · Esencia de Umbral</p>$tpl$)
  else jsonb_build_object(
    'asunto', 'Tu pedido {{pedido}} ha sido cancelado — SHADDAI · Esencia de Umbral',
    'html', $tpl$<p>Hola, {{nombre}}:</p>
<p>Tu pedido <strong>{{pedido}}</strong> ha quedado <strong>cancelado</strong> y no se enviará.</p>
<p>Si la cancelación no la esperabas, o quieres volver a hacer el pedido o cambiar cualquier dato, responde a este correo y lo retomamos contigo enseguida.</p>
<p>Si habías pagado por transferencia, te devolveremos el importe lo antes posible.</p>
<p>Gracias por tu tiempo,<br>SHADDAI · Esencia de Umbral</p>$tpl$)
end;
$$;

-- ─── 3 · Trigger: programa el correo del estado (clientes y socios) ────────
--     Sustituye a la versión con guard total de distribuidores (2026-11-19):
--     los socios reciben los correos de estado; el post-venta (cuidado y
--     opinión) sigue siendo exclusivo de los clientes finales (canal web).

create or replace function public.oms_programar_seguimiento()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  ajustes_json jsonb := '{}'::jsonb;
  dias_cuidado integer;
  dias_opinion integer;
  correo text;
begin
  if new.estado is not distinct from old.estado then
    return new;
  end if;

  -- Cancelado: se cancelan los correos pendientes (los ya enviados no se
  -- tocan) y se programa el aviso de cancelación al cliente.
  if new.estado = 'cancelado' then
    update public.oms_seguimientos
       set estado = 'cancelado'
     where pedido = new.id and estado = 'pendiente';
  end if;

  correo := coalesce(new.cliente ->> 'email', '');
  if correo = '' then
    return new;
  end if;

  -- Aviso de cancelación al cliente (inmediato; una vez por pedido).
  if new.estado = 'cancelado' then
    insert into public.oms_seguimientos (pedido, tipo, para, enviar_desde, payload)
    values (new.id, 'cancelado', correo, now(), '{}'::jsonb)
    on conflict (pedido, tipo) do update
      set estado = 'pendiente', enviar_desde = excluded.enviar_desde,
          procesado_en = null, payload = excluded.payload
     where public.oms_seguimientos.estado = 'cancelado';
  end if;

  select coalesce(emails_automaticos, '{}'::jsonb) into ajustes_json
    from public.oms_ajustes where id = 'general';
  dias_cuidado := greatest(coalesce(nullif(ajustes_json -> 'seguimiento' ->> 'diasCuidado', '')::int, 4), 0);
  dias_opinion := greatest(coalesce(nullif(ajustes_json -> 'seguimiento' ->> 'diasOpinion', '')::int, 12), 0);

  -- Estado «pendiente» (p. ej. un pedido vuelve a pendiente): aviso inmediato.
  if new.estado = 'pendiente' then
    insert into public.oms_seguimientos (pedido, tipo, para, enviar_desde, payload)
    values (new.id, 'pendiente', correo, now(), '{}'::jsonb)
    on conflict (pedido, tipo) do update
      set estado = 'pendiente', enviar_desde = excluded.enviar_desde,
          procesado_en = null, payload = excluded.payload
     where public.oms_seguimientos.estado = 'cancelado';
  end if;

  -- Estado «pagado»: aviso inmediato SOLO cuando el aviso no lo mandó ya la
  -- notificación de Redsys (que envía confirmación + agradecimiento al
  -- verificar el pago y deja respuesta_redsys). Cubre proformas de socio
  -- (transferencia), transferencias y contrarrembolso marcados desde el panel.
  if new.estado = 'pagado' and new.respuesta_redsys is null then
    insert into public.oms_seguimientos (pedido, tipo, para, enviar_desde, payload)
    values (new.id, 'pagado', correo, now(), '{}'::jsonb)
    on conflict (pedido, tipo) do update
      set estado = 'pendiente', enviar_desde = excluded.enviar_desde,
          procesado_en = null, payload = excluded.payload
     where public.oms_seguimientos.estado = 'cancelado';
  end if;

  -- Mensaje «En camino» (inmediato), clientes y socios.
  if new.estado = 'enviado' then
    if new.enviado_en is null then
      new.enviado_en := now();
    end if;
    insert into public.oms_seguimientos (pedido, tipo, para, enviar_desde, payload)
    values (new.id, 'envio', correo, now(), jsonb_build_object(
      'seguimientoUrl', coalesce(new.seguimiento_url, ''),
      'plazo', coalesce(new.plazo_entrega, '')))
    on conflict (pedido, tipo) do update
      set estado = 'pendiente', enviar_desde = excluded.enviar_desde,
          procesado_en = null, payload = excluded.payload
     where public.oms_seguimientos.estado = 'cancelado';
  end if;

  -- Estado «entregado»: aviso inmediato de entrega (clientes y socios) y,
  -- SOLO para clientes finales (canal web), el post-venta programado
  -- (consejos y opinión a los días configurados).
  if new.estado = 'entregado' then
    if new.entregado_en is null then
      new.entregado_en := now();
    end if;

    insert into public.oms_seguimientos (pedido, tipo, para, enviar_desde, payload)
    values (new.id, 'entregado', correo, now(), jsonb_build_object(
      'seguimientoUrl', coalesce(new.seguimiento_url, ''),
      'plazo', coalesce(new.plazo_entrega, '')))
    on conflict (pedido, tipo) do update
      set estado = 'pendiente', enviar_desde = excluded.enviar_desde,
          procesado_en = null, payload = excluded.payload
     where public.oms_seguimientos.estado = 'cancelado';

    if coalesce(new.canal, 'web') = 'web' then
      insert into public.oms_seguimientos (pedido, tipo, para, enviar_desde, payload)
      values (new.id, 'cuidado', correo, new.entregado_en + make_interval(days => dias_cuidado), jsonb_build_object(
        'seguimientoUrl', coalesce(new.seguimiento_url, ''),
        'plazo', coalesce(new.plazo_entrega, '')))
      on conflict (pedido, tipo) do nothing;

      insert into public.oms_seguimientos (pedido, tipo, para, enviar_desde, payload)
      values (new.id, 'opinion', correo, new.entregado_en + make_interval(days => dias_opinion), jsonb_build_object(
        'seguimientoUrl', coalesce(new.seguimiento_url, ''),
        'plazo', coalesce(new.plazo_entrega, '')))
      on conflict (pedido, tipo) do nothing;
    end if;
  end if;

  return new;
end;
$$;

drop trigger if exists oms_pedidos_seguimiento on public.oms_pedidos;
create trigger oms_pedidos_seguimiento
  before update of estado on public.oms_pedidos
  for each row
  execute function public.oms_programar_seguimiento();

-- ─── 4 · Procesador corregido: plantillas por estado + envío ───────────────
--     Corrige el bug de la clave «emails_automaticos» (antes se buscaba dentro
--     del propio jsonb y las plantillas del panel nunca se aplicaban) y añade
--     los tipos nuevos de estado. Para la proforma pagada del socio usa la
--     plantilla «estadoPagadoProforma» (con «estadoPagado» como alternativa).

create or replace function public.oms_procesar_seguimientos()
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  ajustes_json jsonb := '{}'::jsonb;
  smtp_json jsonb := '{}'::jsonb;
  plantilla jsonb;
  defecto jsonb;
  tipo_defecto text;
  asunto text;
  html text;
  eml text;
  desde text;
  clave_resend text;
  esquema_http text;
  estado_outbox text;
  variables jsonb;
  lineas jsonb;
  url_seguimiento text;
  bloque text;
  total integer := 0;
  fila record;
begin
  select coalesce(emails_automaticos, '{}'::jsonb), coalesce(smtp, '{}'::jsonb)
    into ajustes_json, smtp_json
    from public.oms_ajustes where id = 'general';
  desde := coalesce(nullif(smtp_json ->> 'desde', ''), 'SHADDAI · Esencia de Umbral <sin-configurar@omshaddai.com>');

  -- Clave de Resend en vault (opcional): envío real sin desplegar nada
  begin
    select decrypted_secret into clave_resend
      from vault.decrypted_secrets
     where name = 'resend_api_key'
     limit 1;
  exception when others then
    clave_resend := null;
  end;
  esquema_http := case
    when to_regproc('net.http_post') is not null then 'net'
    when to_regproc('extensions.http_post') is not null then 'extensions'
    else null
  end;

  for fila in
    select s.id, s.pedido, s.tipo, s.para,
           p.numero,
           coalesce(nullif(p.numero_publico, ''), p.numero) as numero_mostrar,
           p.cliente, p.total, p.seguimiento_url, p.plazo_entrega,
           p.canal, p.metodo,
           p.id as pedido_id
      from public.oms_seguimientos s
      join public.oms_pedidos p on p.id = s.pedido
     where s.estado = 'pendiente' and s.enviar_desde <= now()
     order by s.enviar_desde
     limit 50
     for update of s skip locked
  loop
    url_seguimiento := coalesce(fila.seguimiento_url, '');
    if btrim(url_seguimiento) <> '' then
      bloque := '<p>Puedes seguir la entrega en tiempo real desde este enlace:</p>' ||
        '<p style="text-align:center;margin:24px 0;">' ||
        '<a href="' || url_seguimiento || '" style="display:inline-block;background:#16261b;color:#f3eee2;font-family:Verdana,Arial,sans-serif;font-size:14px;padding:12px 22px;text-decoration:none;border-radius:4px;">👉 Seguir mi envío</a></p>';
    else
      bloque := '<p>El transporte te mantendrá informado del trayecto; para cualquier cambio de dirección o incidencia con la entrega, responde directamente a este correo y te ayudamos enseguida.</p>';
    end if;

    select coalesce(jsonb_agg(
             jsonb_build_object('cantidad', l.cantidad, 'nombre', l.nombre, 'precio_unitario', l.precio_unitario)
             order by l.creado_en), '[]'::jsonb)
      into lineas
      from public.oms_pedidos_lineas l
     where l.pedido = fila.pedido_id;

    -- Clave de la plantilla editable (Ajustes → Emails automáticos).
    -- La proforma pagada de un socio (transferencia) tiene plantilla propia.
    tipo_defecto := case fila.tipo
      when 'pendiente' then 'estadoPendiente'
      when 'pagado' then 'estadoPagado'
      when 'envio' then 'seguimientoEnvio'
      when 'entregado' then 'estadoEntregado'
      when 'cuidado' then 'seguimientoCuidado'
      when 'opinion' then 'seguimientoOpinion'
      else 'estadoCancelado'
    end;
    if fila.tipo = 'pagado' and coalesce(fila.canal, 'web') = 'distribuidor' and fila.metodo = 'transferencia' then
      plantilla := coalesce(ajustes_json -> 'estadoPagadoProforma', ajustes_json -> 'estadoPagado');
      tipo_defecto := 'pagado_proforma';
    else
      plantilla := ajustes_json -> tipo_defecto;
    end if;

    -- Plantilla desactivada en ajustes: el correo se cancela sin enviar
    if coalesce(plantilla ->> 'activo', 'true')::boolean = false then
      update public.oms_seguimientos
         set estado = 'cancelado', procesado_en = now()
       where id = fila.id;
      continue;
    end if;

    defecto := public.oms_plantilla_seguimiento_defecto(tipo_defecto);
    asunto := coalesce(nullif(btrim(coalesce(plantilla ->> 'asunto', '')), ''), defecto ->> 'asunto');
    html := coalesce(nullif(btrim(coalesce(plantilla ->> 'html', '')), ''), defecto ->> 'html');

    variables := jsonb_build_object(
      'nombre', coalesce(fila.cliente ->> 'nombre', ''),
      'pedido', fila.numero_mostrar,
      'total', replace(to_char(fila.total, 'FM999999990.00'), '.', ',') || ' €',
      'articulos', public.oms_lista_articulos(lineas),
      'seguimientoUrl', url_seguimiento,
      'plazo', coalesce(fila.plazo_entrega, ''),
      'bloqueSeguimiento', bloque
    );
    asunto := public.oms_reemplazar_variables(asunto, variables);
    html := public.oms_reemplazar_variables(html, variables);

    -- Envío real con Resend (pg_net) si está configurado; si no, a la bandeja
    estado_outbox := 'pendiente';
    begin
      if clave_resend is not null and esquema_http is not null then
        execute format('select %I.http_post(url := $1, headers := $2, body := $3)', esquema_http)
          using 'https://api.resend.com/emails',
                jsonb_build_object('Authorization', 'Bearer ' || clave_resend, 'Content-Type', 'application/json'),
                jsonb_build_object('from', desde, 'to', jsonb_build_array(fila.para), 'subject', asunto, 'html', html);
        estado_outbox := 'enviado';
      end if;
    exception when others then
      estado_outbox := 'pendiente';
    end;

    eml := concat(
      'From: ', desde, E'\r\n',
      'To: ', fila.para, E'\r\n',
      'Subject: ', asunto, E'\r\n',
      'MIME-Version: 1.0', E'\r\n',
      'Content-Type: text/html; charset=UTF-8', E'\r\n',
      'Content-Transfer-Encoding: 8bit', E'\r\n',
      'Date: ', to_char(now() at time zone 'UTC', 'Dy, DD Mon YYYY HH24:MI:SS "GMT"'), E'\r\n',
      'X-SHADDAI-Estado: ', estado_outbox, E'\r\n',
      E'\r\n',
      html, E'\r\n'
    );

    insert into public.oms_outbox (para, asunto, html, eml, estado, ref_pedido)
    values (fila.para, asunto, html, eml, estado_outbox, fila.numero);

    update public.oms_seguimientos
       set estado = 'enviado', procesado_en = now()
     where id = fila.id;
    total := total + 1;
  end loop;

  return total;
end;
$$;

grant execute on function public.oms_procesar_seguimientos() to authenticated;

-- ─── 5 · Envío AL MOMENTO: procesa los pendientes justo tras cambiar estado ─

create or replace function public.oms_procesar_seguimientos_al_cambiar_estado()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  perform public.oms_procesar_seguimientos();
  return null;
exception when others then
  -- El aviso de correo nunca debe romper el cambio de estado del pedido.
  return null;
end;
$$;

drop trigger if exists oms_pedidos_seguimiento_envio on public.oms_pedidos;
create trigger oms_pedidos_seguimiento_envio
  after update of estado on public.oms_pedidos
  for each row
  execute function public.oms_procesar_seguimientos_al_cambiar_estado();

-- ─── 6 · Cron horario como red de seguridad (si pg_cron está activa) ───────

do $$
begin
  if not exists (select 1 from pg_extension where extname = 'pg_cron') then
    raise notice 'pg_cron no está activa: los correos salen al cambiar el estado (trigger); el cron solo era necesario para el post-venta diferido.';
    return;
  end if;
  begin
    perform cron.unschedule(jobid) from cron.job where jobname = 'oms-seguimientos';
  exception when others then null;
  end;
  perform cron.schedule('oms-seguimientos', '9 * * * *', 'select public.oms_procesar_seguimientos();');
exception when others then
  raise notice 'No se pudo reprogramar el cron de seguimientos (no es bloqueante).';
end $$;

-- ─── 7 · Comprobaciones rápidas ────────────────────────────────────────────
--  · oms_seguimientos acepta tipos pendiente/pagado/entregado/cancelado.
--  · Cambiar el estado de un pedido desde el panel genera el correo del
--    estado en el momento (fila en oms_outbox; «enviado» si Resend está en
--    vault) dirigido al email del cliente del pedido.
--  · La proforma pagada del socio usa «estadoPagadoProforma» y ya NO necesita
--    la llamada «notificar-proforma» del panel (retirada).
-- ============================================================================

-- --- 8 · FIX extra (23-12-2026): oms_reemplazar_variables ambigua ----------
--     El FOR de plpgsql choca con la variable «clave» (42702 ambiguous) y el
--     procesador fallaba SIEMPRE al aplicar plantillas: los correos quedaban
--     pendientes. Cualificamos las columnas del SELECT para evitarlo.

create or replace function public.oms_reemplazar_variables(plantilla text, variables jsonb)
returns text
language plpgsql
stable
as $fix$
declare
  texto text := coalesce(plantilla, '');
  clave text;
  valor text;
begin
  for clave, valor in
    select t.clave, t.valor from jsonb_each_text(variables) as t(clave, valor)
  loop
    texto := replace(texto, '{{' || clave || '}}', coalesce(valor, ''));
  end loop;
  return texto;
end;
$fix$;
