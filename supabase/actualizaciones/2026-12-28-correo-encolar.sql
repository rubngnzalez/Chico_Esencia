-- ───────────────────────────────────────────────────────────────────────────
-- 2026-12-28 · Encolar correos desde el panel (RPC segura)
--
-- Problema que corrige: el botón «Enviar por email» de Facturas insertaba
-- directamente en oms_outbox y la RLS lo rechazaba con
-- «Tu rol no tiene permiso para esta operación» (42501), porque la bandeja
-- no tiene política de INSERT para el personal: históricamente los correos
-- los encolaban funciones security definer y las Edge Functions
-- (service_role).
--
-- Solución: función security definer «oms_encolar_correo» que SOLO el
-- personal (editor o admin, oms_es_editor_o_mas) puede ejecutar y que mete
-- el correo en oms_outbox como «pendiente». El trigger AFTER INSERT existente
-- (puente SMTP 2026-12-22-correo-smtp-webhook.sql) salta igual y lo envía de
-- verdad con el remitente registrado en Ajustes → SMTP (p. ej.
-- info@omshaddai.com). Sin SMTP activo, queda pendiente en la Bandeja.
--
-- Instalación: Supabase → SQL Editor → pegar TODO → Run (idempotente).
-- ───────────────────────────────────────────────────────────────────────────

create or replace function public.oms_encolar_correo(
  p_para text,
  p_asunto text,
  p_html text,
  p_ref_pedido text default null
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  nuevo uuid;
begin
  -- Solo el personal del panel (editor o admin) puede encolar correos
  if not public.oms_es_editor_o_mas() then
    raise exception 'Tu rol no tiene permiso para esta operación.';
  end if;

  if coalesce(trim(p_para), '') = '' then
    raise exception 'Falta el destinatario del correo.';
  end if;

  insert into public.oms_outbox (para, asunto, html, estado, ref_pedido)
  values (trim(p_para), coalesce(p_asunto, ''), coalesce(p_html, ''), 'pendiente', p_ref_pedido)
  returning id into nuevo;

  return nuevo;
end $$;

comment on function public.oms_encolar_correo(text, text, text, text) is
  'Encola un correo en oms_outbox (estado pendiente) para el personal del panel. El puente SMTP lo envía y lo marca enviado. Devuelve el id del correo.';

-- Ejecutable solo por sesiones autenticadas (el panel); nunca anon
revoke all on function public.oms_encolar_correo(text, text, text, text) from public, anon;
grant execute on function public.oms_encolar_correo(text, text, text, text) to authenticated;

-- ─── Comprobación ──────────────────────────────────────────────────────────
-- Debe devolver la función con su definición:

select proname, prosrc is not null as existe
  from pg_proc
 where pronamespace = 'public'::regnamespace
   and proname = 'oms_encolar_correo';
