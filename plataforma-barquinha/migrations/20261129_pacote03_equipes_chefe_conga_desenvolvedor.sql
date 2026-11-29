-- Pacote 03 — Atendimentos Barquinha.
-- STAGED ONLY: aplicar em janela coordenada com a próxima publicação, nunca isoladamente.
-- Preserva pacientes, atendimentos, fotos, Guias e Projetos Barquinha.
--
-- Perfis: acrescenta desenvolvedor sem atribuí-lo automaticamente a ninguém.
-- A atribuição da função requer ação administrativa explícita e usuário já ativo.

alter table public.barquinha_attendance_access
  drop constraint if exists barquinha_attendance_access_access_role_check;
alter table public.barquinha_attendance_access
  add constraint barquinha_attendance_access_access_role_check
  check(access_role in ('administrador','recepcao','guia','desenvolvedor'));

-- O desenvolvedor exerce as permissões de recepção e administrador do módulo,
-- porém a função extraordinária de exclusão abaixo confere SOMENTE desenvolvedor.
create or replace function private.barquinha_attendance_permitted(p_roles text[])
returns boolean language sql stable set search_path=''
as $$
 select exists(
  select 1 from public.barquinha_attendance_access a
  join public.barquinha_members m on m.user_id=a.user_id
  where a.user_id=(select auth.uid()) and a.enabled and m.status='active'
  and (
    a.access_role=any(p_roles)
    or (a.access_role='desenvolvedor' and p_roles && array['administrador','recepcao']::text[])
  )
 );
$$;

-- Trabalhadores cadastrados: separados dos Guias e dos pacientes.
-- Usuários cadastrados e pacientes marcados como trabalhadores são incorporados
-- uma única vez; outros trabalhadores podem ser adicionados pela recepção.
create table if not exists public.barquinha_attendance_staff (
 id uuid primary key default gen_random_uuid(),
 nome text not null check(length(trim(nome)) between 2 and 120),
 member_user_id uuid unique references public.barquinha_members(user_id) on delete restrict,
 patient_id uuid unique references public.barquinha_attendance_patients(id) on delete restrict,
 ativo boolean not null default true,
 created_at timestamptz not null default now(),
 created_by uuid references auth.users(id),
 constraint attendance_staff_one_source check(member_user_id is null or patient_id is null)
);
create index if not exists attendance_staff_nome_idx on public.barquinha_attendance_staff(nome);
alter table public.barquinha_attendance_staff enable row level security;
revoke all on public.barquinha_attendance_staff from public,anon,authenticated;
grant select on public.barquinha_attendance_staff to authenticated;
grant insert(nome,ativo),update(nome,ativo) on public.barquinha_attendance_staff to authenticated;
create policy attendance_staff_read on public.barquinha_attendance_staff
 for select to authenticated using(
  (select private.barquinha_attendance_permitted(array['administrador','recepcao','guia']))
 );
create policy attendance_staff_insert on public.barquinha_attendance_staff
 for insert to authenticated with check(
  (select private.barquinha_attendance_permitted(array['administrador','recepcao']))
  and member_user_id is null and patient_id is null
 );
create policy attendance_staff_update on public.barquinha_attendance_staff
 for update to authenticated
 using((select private.barquinha_attendance_permitted(array['administrador','recepcao'])))
 with check((select private.barquinha_attendance_permitted(array['administrador','recepcao'])));

insert into public.barquinha_attendance_staff(nome,member_user_id,ativo)
 select left(trim(m.display_name),120),m.user_id,true
 from public.barquinha_members m
 where m.status='active' and length(trim(m.display_name))>=2
 on conflict(member_user_id) do nothing;
insert into public.barquinha_attendance_staff(nome,patient_id,ativo)
 select left(trim(p.nome),120),p.id,true
 from public.barquinha_attendance_patients p
 where p.cadastro_modalidade='trabalhador' and length(trim(p.nome))>=2
 on conflict(patient_id) do nothing;

-- Chefe de Congá: associação permanente do Guia com trabalhador
-- responsável por recebê-lo. Não deriva das funções da equipe do dia.
alter table public.barquinha_attendance_guides
 add column if not exists chefe_conga_staff_id uuid
 references public.barquinha_attendance_staff(id) on delete restrict;
grant update(chefe_conga_staff_id) on public.barquinha_attendance_guides to authenticated;

create or replace function private.barquinha_attendance_validate_chief()
returns trigger language plpgsql security invoker set search_path=''
as $$
begin
 if new.chefe_conga_staff_id is not null and not exists(
  select 1 from public.barquinha_attendance_staff s
  where s.id=new.chefe_conga_staff_id and s.ativo
 ) then raise exception 'Selecione um Chefe de Congá ativo no cadastro de trabalhadores'; end if;
 return new;
end
$$;
drop trigger if exists attendance_guides_validate_chief on public.barquinha_attendance_guides;
create trigger attendance_guides_validate_chief
 before insert or update of chefe_conga_staff_id on public.barquinha_attendance_guides
 for each row execute function private.barquinha_attendance_validate_chief();

-- Equipe por dia: todas as categorias independentes, sem criar logins.
create table if not exists public.barquinha_attendance_day_team (
 id uuid primary key default gen_random_uuid(),
 service_date date not null,
 funcao text not null check(funcao in(
  'aparelho','guia','chefe_conga','assistente','doutrinador','recepcionista','auxiliar_recepcao'
 )),
 staff_id uuid references public.barquinha_attendance_staff(id) on delete restrict,
 guide_id uuid references public.barquinha_attendance_guides(id) on delete restrict,
 created_at timestamptz not null default now(),
 created_by uuid not null default auth.uid() references auth.users(id),
 constraint attendance_team_role_identity check(
  (funcao='guia' and guide_id is not null and staff_id is null) or
  (funcao<>'guia' and staff_id is not null and guide_id is null)
 )
);
create unique index if not exists attendance_team_staff_unique
 on public.barquinha_attendance_day_team(service_date,funcao,staff_id)
 where staff_id is not null;
create unique index if not exists attendance_team_guide_unique
 on public.barquinha_attendance_day_team(service_date,funcao,guide_id)
 where guide_id is not null;
create index if not exists attendance_team_date_idx
 on public.barquinha_attendance_day_team(service_date,funcao);
alter table public.barquinha_attendance_day_team enable row level security;
revoke all on public.barquinha_attendance_day_team from public,anon,authenticated;
grant select,delete on public.barquinha_attendance_day_team to authenticated;
grant insert(service_date,funcao,staff_id,guide_id) on public.barquinha_attendance_day_team to authenticated;
create policy attendance_team_read on public.barquinha_attendance_day_team
 for select to authenticated using(
  (select private.barquinha_attendance_permitted(array['administrador','recepcao','guia']))
 );
create policy attendance_team_insert on public.barquinha_attendance_day_team
 for insert to authenticated with check(
  created_by=(select auth.uid()) and
  (select private.barquinha_attendance_permitted(array['administrador','recepcao']))
 );
create policy attendance_team_delete on public.barquinha_attendance_day_team
 for delete to authenticated using(
  (select private.barquinha_attendance_permitted(array['administrador','recepcao']))
 );

create or replace function private.barquinha_attendance_validate_day_team()
returns trigger language plpgsql security invoker set search_path=''
as $$
begin
 if new.funcao='guia' then
  if not exists(select 1 from public.barquinha_attendance_guides g
                where g.id=new.guide_id and g.ativo) then
    raise exception 'Selecione um Guia ativo'; end if;
 else
  if not exists(select 1 from public.barquinha_attendance_staff s
                where s.id=new.staff_id and s.ativo) then
    raise exception 'Selecione um trabalhador ativo'; end if;
 end if;
 return new;
end
$$;
drop trigger if exists attendance_day_team_validate on public.barquinha_attendance_day_team;
create trigger attendance_day_team_validate before insert or update
 on public.barquinha_attendance_day_team for each row
 execute function private.barquinha_attendance_validate_day_team();

-- Reabertura controlada: somente hoje; motivo e autor obrigatórios; preserva
-- uma trilha permanente e permite reencerrar o dia sem duplicar encerramentos.
create table if not exists public.barquinha_attendance_shift_audit(
 id bigint generated always as identity primary key,
 service_date date not null,
 action text not null check(action='reabrir'),
 reason text not null check(length(trim(reason)) between 5 and 300),
 previous_closure jsonb,
 previous_shift jsonb,
 actor_id uuid not null references auth.users(id),
 changed_at timestamptz not null default now()
);
create index if not exists attendance_shift_audit_date_idx
 on public.barquinha_attendance_shift_audit(service_date,changed_at);
alter table public.barquinha_attendance_shift_audit enable row level security;
revoke all on public.barquinha_attendance_shift_audit from public,anon,authenticated;
grant select on public.barquinha_attendance_shift_audit to authenticated;
create policy attendance_shift_audit_read on public.barquinha_attendance_shift_audit
 for select to authenticated using(
  (select private.barquinha_attendance_permitted(array['administrador','recepcao']))
 );

create or replace function public.barquinha_attendance_reopen_shift(
 p_service_date date,p_reason text
) returns public.barquinha_attendance_shifts
language plpgsql security definer set search_path=''
as $$
declare closing public.barquinha_attendance_closures%rowtype;
        existing_shift public.barquinha_attendance_shifts%rowtype;
        reopened public.barquinha_attendance_shifts%rowtype;
        today date:=(now() at time zone 'America/Fortaleza')::date;
begin
 if (select auth.uid()) is null or not
  (select private.barquinha_attendance_permitted(array['administrador','desenvolvedor'])) then
  raise exception 'Somente administrador ou desenvolvedor pode reabrir atendimentos';
 end if;
 if p_service_date is distinct from today then
   raise exception 'A reabertura manual só é permitida para o expediente de hoje';
 end if;
 if length(trim(coalesce(p_reason,''))) not between 5 and 300 then
   raise exception 'Informe o motivo da reabertura (5 a 300 caracteres)';
 end if;
 select * into closing from public.barquinha_attendance_closures
  where service_date=today for update;
 select * into existing_shift from public.barquinha_attendance_shifts
  where service_date=today for update;
 if closing.service_date is null and existing_shift.finished_at is null then
   raise exception 'O expediente ainda não foi encerrado';
 end if;
 insert into public.barquinha_attendance_shift_audit
  (service_date,action,reason,previous_closure,previous_shift,actor_id)
 values(today,'reabrir',trim(p_reason),
   case when closing.service_date is null then null else to_jsonb(closing) end,
   case when existing_shift.service_date is null then null else to_jsonb(existing_shift) end,
   auth.uid());
 if existing_shift.service_date is null then
   insert into public.barquinha_attendance_shifts
    (service_date,started_at,started_by)
   values(today,coalesce(closing.closed_at,now()),coalesce(closing.closed_by,auth.uid()))
   returning * into reopened;
 else
   update public.barquinha_attendance_shifts
    set finished_at=null,finished_by=null where service_date=today
    returning * into reopened;
 end if;
 delete from public.barquinha_attendance_closures where service_date=today;
 return reopened;
end
$$;
revoke all on function public.barquinha_attendance_reopen_shift(date,text) from public,anon;
grant execute on function public.barquinha_attendance_reopen_shift(date,text) to authenticated;

-- Exclusão excepcional feita manualmente pelo DESENVOLVEDOR:
-- retira atendimento da fila, nunca apaga o paciente nem o histórico.
-- O motivo é armazenado também na trilha de auditoria de visitas.
create or replace function public.barquinha_attendance_developer_exclude_visit(
 p_visit_id uuid,p_reason text
) returns public.barquinha_attendance_visits
language plpgsql security definer set search_path=''
as $$
declare v public.barquinha_attendance_visits%rowtype;
        before_visit public.barquinha_attendance_visits%rowtype;
begin
 if (select auth.uid()) is null or not
  (select private.barquinha_attendance_permitted(array['desenvolvedor'])) then
   raise exception 'Apenas o Desenvolvedor pode excluir manualmente atendimentos anteriores';
 end if;
 if length(trim(coalesce(p_reason,''))) not between 5 and 300 then
   raise exception 'Informe o motivo da exclusão (5 a 300 caracteres)';
 end if;
 if p_visit_id is null then raise exception 'Atendimento inválido'; end if;
 select * into v from public.barquinha_attendance_visits
 where id=p_visit_id for update;
 if not found or v.excluded_at is not null then
   raise exception 'Atendimento não encontrado ou já excluído';
 end if;
 before_visit:=v;
 update public.barquinha_attendance_visits
  set atendimento_segundos=atendimento_segundos+
    case when timer_started_at is null then 0
     else greatest(0,extract(epoch from(now()-timer_started_at))::integer) end,
      timer_started_at=null,
      excluded_at=now(),excluded_by=auth.uid(),exclusion_reason=trim(p_reason)
  where id=v.id returning * into v;
 insert into public.barquinha_attendance_visit_audit(
  visit_id,operation,previous_data,current_data,reason,actor_id)
 values(v.id,'excluir',to_jsonb(before_visit),to_jsonb(v),trim(p_reason),auth.uid());
 return v;
end
$$;
revoke all on function public.barquinha_attendance_developer_exclude_visit(uuid,text) from public,anon;
grant execute on function public.barquinha_attendance_developer_exclude_visit(uuid,text) to authenticated;

-- ATENÇÃO: nenhuma conta é promovida automaticamente a desenvolvedor.
-- Um administrador do banco deverá atribuir explicitamente o papel
-- na tabela barquinha_attendance_access a um usuário ativo e identificado.


-- Autorização temporariamente dispensada para todas as modalidades e horários.
-- A recepção continua obrigada a INICIAR os atendimentos e respeitar o
-- ENCERRAMENTO do expediente; nenhum perfil ou permissão de segurança é removido.
-- Preserva a triagem da primeira visita, a prioridade e as fichas independentes.
create or replace function private.barquinha_attendance_assign_ticket()
returns trigger language plpgsql security invoker set search_path=''
as $$
declare birth_date date;
begin
 if new.modalidade not in ('presencial','distancia','trabalhador') then
   raise exception 'Modalidade inválida';
 end if;
 if not exists(select 1 from public.barquinha_attendance_shifts sh
    where sh.service_date=new.service_date and sh.finished_at is null) then
   raise exception 'Inicie os atendimentos antes de registrar chegadas';
 end if;
 if exists(select 1 from public.barquinha_attendance_closures c
    where c.service_date=new.service_date) then
   raise exception 'Atendimentos desta data foram encerrados';
 end if;
 select p.nascimento into birth_date
   from public.barquinha_attendance_patients p where p.id=new.patient_id;
 if birth_date is not null
    and age(new.service_date,birth_date)>=interval '60 years'
    and new.prioridade='Normal' then
   new.prioridade='Idoso';
 end if;
 if new.guide_id is null then
   if exists(select 1 from public.barquinha_attendance_visits v
     where v.patient_id=new.patient_id and v.excluded_at is null) then
     raise exception 'Triagem somente na primeira chegada do paciente';
   end if;
   new.ficha_tipo=null;
   new.ficha_numero=null;
   new.guia_nome_registro=null;
   return new;
 end if;
 new.ficha_tipo:=case when new.prioridade='Normal' then 'N' else 'P' end;
 perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(
   new.service_date::text||':'||new.guide_id::text||':'||new.ficha_tipo,0));
 select coalesce(max(v.ficha_numero),0)+1 into new.ficha_numero
 from public.barquinha_attendance_visits v
 where v.service_date=new.service_date and v.guide_id=new.guide_id
   and v.ficha_tipo=new.ficha_tipo;
 return new;
end
$$;
