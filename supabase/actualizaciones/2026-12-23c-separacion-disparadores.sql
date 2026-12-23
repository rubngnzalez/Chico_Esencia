-- 2026-12-23c — Separación de disparadores entre apps que comparten auth
-- Problema: en el proyecto compartido, cada cuenta nueva de auth.users creaba
-- perfil en la app de Yanira (ya_profiles → sección «Clientas» de su panel)
-- aunque fuera una cuenta interna de omshaddai (distribuidores, pruebas,
-- usuarios del panel), y un volcado posterior trajo clientas de Yanira al
-- listado de usuarios del panel de omshaddai. Esta migración:
--   1. ya_handle_new_user deja de crear perfiles para cuentas de omshaddai.
--   2. sha_handle_new_user solo crea perfiles de autor omshaddai.
--   3. Limpia ya_profiles contaminadas con cuentas internas de omshaddai.
--   4. Quita del panel de omshaddai las clientas reales de Yanira coladas.

-- ── 1 · ya_handle_new_user: saltar cuentas gestionadas por omshaddai ───────
create or replace function public.ya_handle_new_user()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $function$
begin
  if coalesce(new.raw_user_meta_data ->> 'origen', '') = 'oms'
     or lower(coalesce(new.email, '')) like '%@omshaddai.com' then
    return new;
  end if;
  insert into public.ya_profiles (id, nombre, apellidos, telefono)
  values (
    new.id,
    coalesce(new.raw_user_meta_data ->> 'nombre', ''),
    coalesce(new.raw_user_meta_data ->> 'apellidos', ''),
    new.raw_user_meta_data ->> 'telefono'
  );
  return new;
end $function$;

-- ── 2 · sha_handle_new_user: solo autores de omshaddai ─────────────────────
create or replace function public.sha_handle_new_user()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $function$
begin
  if coalesce(new.raw_user_meta_data ->> 'origen', '') <> 'sha'
     and lower(coalesce(new.email, '')) not like '%@omshaddai.com' then
    return new;
  end if;
  insert into public.sha_profiles (id, email, role, display_name)
  values (
    new.id,
    new.email,
    case when lower(new.email) = 'superadmin@omshaddai.com' then 'superadmin' else 'colaborador' end,
    split_part(coalesce(new.email, 'autor'), '@', 1)
  )
  on conflict (id) do nothing;
  return new;
end $function$;

-- ── 3 · Limpieza de ya_profiles: cuentas internas de omshaddai fuera ───────
delete from public.ya_profiles p
using auth.users u
where p.id = u.id and (
  lower(u.email) like '%@omshaddai.com'
  or lower(u.email) in ('prueba@test.com', 'aj.movil73@gmail.com', 'chicogonzalez2026@gmail.com')
);

-- Ruben queda como staff de la app de Yanira (fuera del listado de clientas)
update public.ya_profiles
set rol = 'admin'
where id = (select id from auth.users where email = 'ruben.mdigital@gmail.com');

-- ── 4 · oms_usuarios: fuera las clientas reales de Yanira ──────────────────
delete from public.oms_usuarios u
using auth.users au
where u.id = au.id and lower(au.email) in (
  'yaiza.rr009@gmail.com',
  'alejandrags190101@gmail.com',
  'albacrespoabarca11@gmail.com'
);
