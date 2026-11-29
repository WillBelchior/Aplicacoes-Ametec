-- Pacote 04. Cadastros e escalas anteriores permanecem no banco.
grant insert(chefe_conga_staff_id) on public.barquinha_attendance_guides to authenticated;
revoke execute on function public.barquinha_attendance_exclude_visit(uuid,text) from public,anon,authenticated;
revoke insert(service_date) on public.barquinha_attendance_closures from authenticated;

create policy attendance_visible_visits on public.barquinha_attendance_visits as restrictive
 for select to authenticated using(excluded_at is null or private.barquinha_attendance_permitted(array['desenvolvedor']));
create policy attendance_visible_events on public.barquinha_attendance_events as restrictive
 for select to authenticated using(exists(select 1 from public.barquinha_attendance_visits v where v.id=visit_id));
create policy attendance_visible_changes on public.barquinha_attendance_visit_audit as restrictive
 for select to authenticated using(private.barquinha_attendance_permitted(array['desenvolvedor']) or
 (operation<>'excluir' and exists(select 1 from public.barquinha_attendance_visits v where v.id=visit_id and v.excluded_at is null)));

create table public.barquinha_attendance_team_history(
 id bigint generated always as identity primary key,
 service_date date not null, funcao text not null, guide_id uuid, staff_id uuid,
 guide_name text, staff_name text, action text not null, actor_id uuid, actor_name text,
 changed_at timestamptz not null default now(), entry_id uuid
);
create index attendance_team_history_date on public.barquinha_attendance_team_history(service_date,id);
alter table public.barquinha_attendance_team_history enable row level security;
revoke all on public.barquinha_attendance_team_history from public,anon,authenticated;
grant select on public.barquinha_attendance_team_history to authenticated;
create policy attendance_team_history_read on public.barquinha_attendance_team_history for select to authenticated
 using(private.barquinha_attendance_permitted(array['administrador','recepcao','guia']));

create function private.barquinha_record_assignment(d date,f text,g uuid,s uuid,a text,e uuid)
returns void language sql security definer set search_path='' as $$
 insert into public.barquinha_attendance_team_history(service_date,funcao,guide_id,staff_id,guide_name,staff_name,action,entry_id,actor_id,actor_name)
 values(d,f,g,s,(select nome from public.barquinha_attendance_guides where id=g),
 (select nome from public.barquinha_attendance_staff where id=s),a,e,auth.uid(),
 (select display_name from public.barquinha_members where user_id=auth.uid()))
$$;
revoke all on function private.barquinha_record_assignment(date,text,uuid,uuid,text,uuid) from public,anon,authenticated;
create function private.barquinha_chief_history() returns trigger language plpgsql security definer set search_path='' as $$
declare d date := (now() at time zone 'America/Fortaleza')::date;
begin
 if tg_op='UPDATE' and old.chefe_conga_staff_id is not distinct from new.chefe_conga_staff_id then return new; end if;
 if tg_op='UPDATE' and old.chefe_conga_staff_id is not null then
 perform private.barquinha_record_assignment(d,'chefe_conga',new.id,old.chefe_conga_staff_id,'Vínculo encerrado',null); end if;
 if new.chefe_conga_staff_id is not null then
 perform private.barquinha_record_assignment(d,'chefe_conga',new.id,new.chefe_conga_staff_id,'Vínculo definido',null); end if;
 return new;
end $$;
create trigger attendance_chief_history after insert or update of chefe_conga_staff_id on public.barquinha_attendance_guides
 for each row execute function private.barquinha_chief_history();

alter table public.barquinha_attendance_shifts add column is_test boolean;
alter table public.barquinha_attendance_shifts alter column is_test set default false;

-- O modelo permanente é independente dos registros efetivos de cada expediente.
create table private.barquinha_team_template(
 id uuid primary key default gen_random_uuid(),funcao text not null,guide_id uuid references public.barquinha_attendance_guides,
 staff_id uuid references public.barquinha_attendance_staff,
 unique nulls not distinct(funcao,guide_id,staff_id)
);
alter table public.barquinha_attendance_day_team drop constraint barquinha_attendance_day_team_funcao_check,
 drop constraint attendance_team_role_identity;
drop index public.attendance_team_guide_unique;
create unique index attendance_team_identity on public.barquinha_attendance_day_team(service_date,funcao,guide_id,staff_id) nulls not distinct;
alter table public.barquinha_attendance_day_team add constraint attendance_team_shape check(
 (funcao='guia' and guide_id is not null and staff_id is null) or
 (funcao in ('doutrinador','assistente','aparelho') and staff_id is not null) or
 (funcao in ('recepcionista','auxiliar_recepcao','auxiliar_cromoterapia','chefe_conga') and staff_id is not null and guide_id is null)
);
-- Não inferir o Guia de uma escala antiga sem essa informação.
insert into private.barquinha_team_template(funcao,guide_id,staff_id)
 select funcao,guide_id,staff_id from public.barquinha_attendance_day_team
 where service_date=(select max(service_date) from public.barquinha_attendance_day_team)
 and funcao in ('guia','recepcionista','auxiliar_recepcao');
insert into public.barquinha_attendance_team_history(service_date,funcao,guide_id,staff_id,guide_name,staff_name,action,entry_id,actor_id,actor_name,changed_at)
 select t.service_date,t.funcao,t.guide_id,t.staff_id,g.nome,s.nome,'Escala anterior',t.id,t.created_by,m.display_name,t.created_at
 from public.barquinha_attendance_day_team t left join public.barquinha_attendance_guides g on g.id=t.guide_id
 left join public.barquinha_attendance_staff s on s.id=t.staff_id left join public.barquinha_members m on m.user_id=t.created_by;
create function private.barquinha_team_change() returns trigger language plpgsql security definer set search_path='' as $$
declare t public.barquinha_attendance_day_team; adding boolean := tg_op='INSERT'; test_day boolean;
begin
 if adding then t:=new; else t:=old; end if;
 perform pg_advisory_xact_lock(804291);
 if t.service_date<>(now() at time zone 'America/Fortaleza')::date or exists(select 1 from public.barquinha_attendance_closures where service_date=t.service_date)
 or exists(select 1 from public.barquinha_attendance_shifts where service_date=t.service_date and finished_at is not null) then raise exception 'A escala deste expediente está fechada'; end if;
 select is_test into test_day from public.barquinha_attendance_shifts where service_date=t.service_date;
 if adding then
 if t.funcao='chefe_conga' or (t.funcao in ('aparelho','assistente','doutrinador') and not exists(
 select 1 from public.barquinha_attendance_day_team where service_date=t.service_date and funcao='guia' and guide_id=t.guide_id))
 then raise exception 'Selecione um Guia escalado'; end if;
 if not coalesce(test_day,false) then insert into private.barquinha_team_template(funcao,guide_id,staff_id) values(t.funcao,t.guide_id,t.staff_id) on conflict do nothing; end if;
 else
 if t.funcao='guia' and exists(select 1 from public.barquinha_attendance_day_team where service_date=t.service_date and guide_id=t.guide_id and staff_id is not null)
 then raise exception 'Retire os trabalhadores desta equipe antes de retirar o Guia'; end if;
 if not coalesce(test_day,false) then delete from private.barquinha_team_template where funcao=t.funcao and guide_id is not distinct from t.guide_id and staff_id is not distinct from t.staff_id; end if;
 end if;
 perform private.barquinha_record_assignment(t.service_date,t.funcao,t.guide_id,t.staff_id,case when adding then 'Inclusão' else 'Retirada' end,t.id);
 return null;
end $$;
create trigger attendance_team_change after insert or delete on public.barquinha_attendance_day_team for each row execute function private.barquinha_team_change();
create function private.barquinha_load_template() returns trigger language plpgsql security definer set search_path='' as $$
begin
 perform pg_advisory_xact_lock(804291);
 insert into public.barquinha_attendance_day_team(service_date,funcao,guide_id,staff_id)
 select new.service_date,t.funcao,t.guide_id,t.staff_id from private.barquinha_team_template t
 left join public.barquinha_attendance_staff s on t.staff_id=s.id
 left join public.barquinha_attendance_guides g on t.guide_id=g.id
 where (t.staff_id is null or s.ativo) and (t.guide_id is null or g.ativo)
 order by (t.funcao='guia') desc on conflict do nothing;
 return new;
end $$;
create trigger attendance_load_template after insert on public.barquinha_attendance_shifts for each row execute function private.barquinha_load_template();

create function private.barquinha_unique_staff() returns trigger language plpgsql set search_path='' as $$
declare normalized text := lower(regexp_replace(trim(new.nome),'\s+',' ','g'));
begin
 if new.patient_id is not null or new.member_user_id is not null then return new; end if;
 if tg_op='UPDATE' and new.nome=old.nome then return new; end if;
 perform pg_advisory_xact_lock(hashtextextended(normalized,804));
 if exists(select 1 from public.barquinha_attendance_staff where id<>new.id and lower(regexp_replace(trim(nome),'\s+',' ','g'))=normalized)
 then raise exception 'Já existe um trabalhador com este nome. Confira o cadastro central.'; end if;
 return new;
end $$;
create trigger attendance_unique_staff before insert or update of nome on public.barquinha_attendance_staff for each row execute function private.barquinha_unique_staff();
create function public.barquinha_attendance_start_test_shift() returns public.barquinha_attendance_shifts
language plpgsql security definer set search_path='' as $$
declare d date:=(now() at time zone 'America/Fortaleza')::date; sh public.barquinha_attendance_shifts;
begin
 if not private.barquinha_attendance_permitted(array['desenvolvedor']) then raise exception 'Exclusivo do Desenvolvedor'; end if;
 if exists(select 1 from public.barquinha_attendance_closures where service_date=d) or exists(
 select 1 from public.barquinha_attendance_visits where service_date=d) then raise exception 'O expediente já possui registros'; end if;
 insert into public.barquinha_attendance_shifts(service_date,started_by,is_test) values(d,auth.uid(),true) returning * into sh;
 return sh;
end $$;
create table private.barquinha_archived_test_days(
 service_date date primary key references public.barquinha_attendance_shifts,
 reason text not null, actor_id uuid not null, changed_at timestamptz not null default now()
);
create function private.barquinha_operational_day(d date) returns boolean language sql stable security definer set search_path='' as $$
 select not exists(select 1 from private.barquinha_archived_test_days where service_date=d)
$$;
revoke all on function private.barquinha_operational_day(date) from public,anon;
grant execute on function private.barquinha_operational_day(date) to authenticated;
create function public.barquinha_attendance_archive_test_day(p_service_date date,p_confirmation text,p_reason text) returns integer
language plpgsql security definer set search_path='' as $$
declare sh public.barquinha_attendance_shifts; v record; n integer:=0;
begin
 if not private.barquinha_attendance_permitted(array['desenvolvedor']) then raise exception 'Exclusivo do Desenvolvedor'; end if;
 if length(trim(coalesce(p_reason,''))) not between 5 and 300 then raise exception 'Confirme a data e informe o motivo'; end if;
 select * into sh from public.barquinha_attendance_shifts where service_date=p_service_date for update;
 if not found or sh.is_test is false or sh.finished_at is null then raise exception 'Selecione um expediente de teste encerrado'; end if;
 if p_confirmation is distinct from (case when sh.is_test is null then 'TESTE ' else '' end||p_service_date::text) then
 raise exception 'Confirme explicitamente o expediente de teste e a data'; end if;
 insert into private.barquinha_archived_test_days values(p_service_date,trim(p_reason),auth.uid(),now());
 for v in select id from public.barquinha_attendance_visits where service_date=p_service_date and excluded_at is null loop
 perform public.barquinha_attendance_developer_exclude_visit(v.id,p_reason); n:=n+1;
 end loop;
 return n;
end $$;
revoke all on function public.barquinha_attendance_start_test_shift(),public.barquinha_attendance_archive_test_day(date,text,text) from public,anon;
grant execute on function public.barquinha_attendance_start_test_shift(),public.barquinha_attendance_archive_test_day(date,text,text) to authenticated;
create policy attendance_day_operational on public.barquinha_attendance_day_team as restrictive for select to authenticated using(private.barquinha_operational_day(service_date));
create policy attendance_shift_operational on public.barquinha_attendance_shifts as restrictive for select to authenticated using(private.barquinha_operational_day(service_date));
create policy attendance_closure_operational on public.barquinha_attendance_closures as restrictive for select to authenticated using(private.barquinha_operational_day(service_date));
create policy attendance_history_operational on public.barquinha_attendance_team_history as restrictive for select to authenticated using(action like 'Vínculo%' or private.barquinha_operational_day(service_date));
create policy attendance_reopen_operational on public.barquinha_attendance_shift_audit as restrictive for select to authenticated using(private.barquinha_operational_day(service_date));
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
 select * into existing_shift from public.barquinha_attendance_shifts where service_date=today for update;
 if not private.barquinha_operational_day(today) then raise exception 'Expediente de teste arquivado'; end if;
 select * into closing from public.barquinha_attendance_closures where service_date=today for update;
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

-- Serializar a chegada com o encerramento da mesma data.
create function private.barquinha_lock_arrival_shift() returns trigger language plpgsql security definer set search_path='' as $$
begin
 perform 1 from public.barquinha_attendance_shifts where service_date=new.service_date and finished_at is null for share;
 if not found then raise exception 'Expediente fechado ou ainda não iniciado'; end if;
 return new;
end $$;
create trigger attendance_00_lock_arrival before insert on public.barquinha_attendance_visits for each row execute function private.barquinha_lock_arrival_shift();
create function private.barquinha_record_shift_time() returns trigger language plpgsql security definer set search_path='' as $$
begin
 if tg_op='UPDATE' and old.finished_at is not distinct from new.finished_at then return new; end if;
 perform private.barquinha_record_assignment(new.service_date,'expediente',null,null,
 case when new.finished_at is null then 'Início' else 'Término' end,null);
 return new;
end $$;
create trigger attendance_record_shift_time after insert or update of finished_at on public.barquinha_attendance_shifts for each row execute function private.barquinha_record_shift_time();
-- A numeração inclui fichas excluídas mesmo quando a recepção não pode consultá-las.
alter function private.barquinha_attendance_assign_ticket() security definer;
revoke all on function private.barquinha_attendance_assign_ticket() from public,anon,authenticated;
create function private.barquinha_register_patient_staff() returns trigger language plpgsql security definer set search_path='' as $$
begin
 if new.cadastro_modalidade='trabalhador' then
 insert into public.barquinha_attendance_staff(nome,patient_id) values(left(new.nome,120),new.id)
 on conflict(patient_id) do update set nome=excluded.nome;
 end if;
 return new;
end $$;
create trigger attendance_register_patient_staff after insert or update of nome,cadastro_modalidade on public.barquinha_attendance_patients for each row execute function private.barquinha_register_patient_staff();
insert into public.barquinha_attendance_staff(nome,patient_id)
 select left(nome,120),id from public.barquinha_attendance_patients where cadastro_modalidade='trabalhador' on conflict(patient_id) do nothing;
-- Uma leitura pequena informa se é preciso recarregar a tela em outros aparelhos.
create table public.barquinha_attendance_revision(singleton boolean primary key check(singleton),revision uuid not null);
insert into public.barquinha_attendance_revision values(true,gen_random_uuid());
alter table public.barquinha_attendance_revision enable row level security;
revoke all on public.barquinha_attendance_revision from public,anon,authenticated;
grant select on public.barquinha_attendance_revision to authenticated;
create policy attendance_revision_read on public.barquinha_attendance_revision for select to authenticated
 using(private.barquinha_attendance_permitted(array['administrador','recepcao','guia']));
create function private.barquinha_touch_revision() returns trigger language plpgsql security definer set search_path='' as $$
begin
 update public.barquinha_attendance_revision set revision=gen_random_uuid() where singleton;
 return null;
end $$;
do $$
declare t text;
begin
 foreach t in array array['access','guides','staff','patients','day_team','visits','shifts','closures','guide_workers'] loop
 execute format('create trigger attendance_touch_revision after insert or update or delete on public.%I for each statement execute function private.barquinha_touch_revision()', 'barquinha_attendance_'||t);
 end loop;
end $$;
