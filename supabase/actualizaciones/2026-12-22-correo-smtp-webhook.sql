-- ─────────────────────────────────────────────────────────────────────────────
-- 2026-12-22 · Puente SMTP: envío REAL con el SMTP de Ajustes del panel
--
-- Hasta ahora la Bandeja de salida (oms_outbox) era el destino final de los
-- correos cuando no había clave de Resend: quedaban «pendientes» descargables
-- como .eml. Con este puente, el SMTP configurado en Ajustes → SMTP del panel
-- (p. ej. smtp.gmail.com:587 con contraseña de aplicación de Gmail) envía de
-- verdad cada correo nuevo de la bandeja:
--
--   1. Trigger AFTER INSERT sobre oms_outbox: cuando entra un correo
--      «pendiente», llama a la Edge Function «oms-correo-smtp», que lo envía
--      con el SMTP del panel (nodemailer) y lo marca «enviado».
--   2. Seguridad: la función solo acepta el token compartido guardado en
--      vault con el nombre «correo_smtp_token» (el mismo valor debe estar en
--      el secreto CORREO_SMTP_TOKEN de las Edge Functions). Sin ese token en
--      vault, el trigger no llama a nada y el comportamiento es el de siempre.
--   3. Si el SMTP está inactivo o falla, el correo queda «pendiente» y puede
--      reenviarse con el botón «Reintentar (SMTP)» de la bandeja.
--
-- Instalación (2 pasos):
--   a) Este fichero completo en el SQL Editor de Supabase.
--   b) Crear el token compartido (valor cualquiera largo) en los DOS sitios:
--        · SQL Editor:  select vault.create_secret('EL_VALOR', 'correo_smtp_token');
--        · Dashboard → Edge Functions → Secrets: CORREO_SMTP_TOKEN = EL_VALOR
--      y desplegar la función «oms-correo-smtp» (CLI o Deploy from editor).
--   c) En el panel: Ajustes → SMTP → activar «SMTP activo». Con Gmail,
--      la contraseña debe ser una CONTRASEÑA DE APLICACIÓN de Google.
-- ─────────────────────────────────────────────────────────────────────────────

-- ─── 1 · Función del trigger: llama a «oms-correo-smtp» con el token ───────

create or replace function public.oms_outbox_enviar_smtp()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  token text;
begin
  -- Solo los correos nuevos pendientes (los insertados ya «enviados» no
  -- necesitan salida). La actualización posterior de estado es un UPDATE:
  -- este trigger es de INSERT, así que no hay recursión.
  if new.estado is distinct from 'pendiente' then
    return new;
  end if;

  -- Sin pg_net no hay llamada HTTP: queda en la bandeja como hasta ahora
  if to_regproc('net.http_post') is null and to_regproc('extensions.http_post') is null then
    return new;
  end if;

  -- Token compartido en vault (mismo valor que el secreto CORREO_SMTP_TOKEN)
  begin
    select decrypted_secret into token
      from vault.decrypted_secrets
     where name = 'correo_smtp_token'
     limit 1;
  exception when others then
    token := null;
  end;
  if coalesce(token, '') = '' then
    return new;
  end if;

  begin
    perform (
      case
        when to_regproc('net.http_post') is not null then
          (select net.http_post(
            url := 'https://zjzqbugpdpfuttdwagai.supabase.co/functions/v1/oms-correo-smtp',
            headers := jsonb_build_object(
              'Content-Type', 'application/json',
              'Authorization', 'Bearer ' || token),
            body := jsonb_build_object('id', new.id)))
        else
          (select extensions.http_post(
            url := 'https://zjzqbugpdpfuttdwagai.supabase.co/functions/v1/oms-correo-smtp',
            headers := jsonb_build_object(
              'Content-Type', 'application/json',
              'Authorization', 'Bearer ' || token),
            body := jsonb_build_object('id', new.id)))
      end
    );
  exception when others then
    -- Un fallo del envío nunca debe romper quien insertó el correo
    null;
  end;

  return new;
end;
$$;

drop trigger if exists oms_outbox_smtp on public.oms_outbox;
create trigger oms_outbox_smtp
  after insert on public.oms_outbox
  for each row
  execute function public.oms_outbox_enviar_smtp();

-- ─── 2 · Comprobaciones rápidas ────────────────────────────────────────────
--  · Con vault «correo_smtp_token» + función desplegada + SMTP activo:
--    cada correo nuevo de la bandeja sale por SMTP y pasa a «enviado».
--  · Sin token/función: todo sigue igual (bandeja con .eml descargables).
-- ─────────────────────────────────────────────────────────────────────────────
