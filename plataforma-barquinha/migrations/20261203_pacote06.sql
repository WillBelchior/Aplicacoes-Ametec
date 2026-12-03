create function private.barquinha_valid_priority(p text) returns boolean language sql immutable set search_path='' as $$
 select p in ('Normal','Idoso','Gestante','Deficiência','Outra','Acompanhante') or
 (left(p,7)='Outros:' and length(trim(substr(p,8))) between 1 and 120)
$$;
alter table public.barquinha_attendance_patients drop constraint barquinha_attendance_patients_prioridade_cadastro_check,
 add check(private.barquinha_valid_priority(prioridade_cadastro));
alter table public.barquinha_attendance_visits drop constraint barquinha_attendance_visits_prioridade_check,
 add check(private.barquinha_valid_priority(prioridade));

create table public.barquinha_attendance_bookings (
 id uuid primary key default gen_random_uuid(),
 service_date date not null references public.barquinha_attendance_calendar on delete cascade,
 patient_id uuid not null references public.barquinha_attendance_patients,
 unique(service_date,patient_id)
);
alter table public.barquinha_attendance_bookings enable row level security;
revoke all on public.barquinha_attendance_bookings from public,anon,authenticated;
grant select,insert(patient_id,service_date),delete on public.barquinha_attendance_bookings to authenticated;
create policy bookings_staff on public.barquinha_attendance_bookings for all to authenticated
 using(private.barquinha_attendance_permitted(array['recepcao','administrador']))
 with check(private.barquinha_attendance_permitted(array['recepcao','administrador']) and service_date >= (now() at time zone 'America/Fortaleza')::date);
create trigger bookings_revision after insert or delete on public.barquinha_attendance_bookings for each statement execute function private.barquinha_touch_revision();

create table private.barquinha_daily_order(service_date date primary key, last_number bigint not null);
lock table public.barquinha_attendance_visits in share row exclusive mode;
insert into private.barquinha_daily_order select service_date,max(ordem) from public.barquinha_attendance_visits group by service_date;
create function private.barquinha_daily_arrival() returns trigger language plpgsql security definer set search_path='' as $$
begin
 insert into private.barquinha_daily_order as counter values(new.service_date,1)
 on conflict(service_date) do update set last_number=counter.last_number+1 returning last_number into new.ordem;
 return new;
end $$;
create trigger attendance_zz_daily_order before insert on public.barquinha_attendance_visits for each row execute function private.barquinha_daily_arrival();
create function private.barquinha_link_arrival_guide() returns trigger language plpgsql security definer set search_path='' as $$
begin
 update public.barquinha_attendance_patients set guide_id=new.guide_id where id=new.patient_id and guide_id is null;
 return null;
end $$;
create trigger attendance_link_guide after insert or update of guide_id on public.barquinha_attendance_visits for each row when(new.guide_id is not null) execute function private.barquinha_link_arrival_guide();
update public.barquinha_attendance_patients p set guide_id=last_seen.guide_id
 from (select distinct on(v.patient_id) v.patient_id,v.guide_id from public.barquinha_attendance_visits v
 join public.barquinha_attendance_guides g on g.id=v.guide_id and g.ativo
 where v.excluded_at is null and v.status in ('Em atendimento','Concluído')
 order by v.patient_id,v.service_date desc,v.ordem desc) last_seen
 where last_seen.patient_id=p.id and p.guide_id is null;

create table private.barquinha_cleanup_log(service_date date,operation text,actor_id uuid,changed_at timestamptz default now(),reason text,affected integer);
create function public.barquinha_attendance_cleanup(p_day date,p_operation text,p_confirmation text,p_reason text,p_remove_calendar boolean default false)
returns integer language plpgsql security definer set search_path='' as $$
declare ids uuid[]; visit_id uuid; n integer:=0;
begin
 if auth.uid() is null or not private.barquinha_attendance_permitted(array['desenvolvedor']) then raise exception 'Exclusivo do desenvolvedor'; end if;
 if p_day is null or p_confirmation is distinct from to_char(p_day,'YYYY-MM-DD') or length(trim(coalesce(p_reason,''))) not between 5 and 300 then raise exception 'Confirme a data e o motivo'; end if;
 perform pg_advisory_xact_lock(84306,p_day-date '2000-01-01');
 if p_operation='arquivar' then
 perform 1 from public.barquinha_attendance_shifts where service_date=p_day and finished_at is not null for update;
 if not found then raise exception 'Selecione um expediente encerrado'; end if;
 insert into private.barquinha_archived_test_days values(p_day,p_reason,auth.uid(),now());
 for visit_id in select id from public.barquinha_attendance_visits where service_date=p_day and excluded_at is null for update loop
 perform public.barquinha_attendance_developer_exclude_visit(visit_id,p_reason); n:=n+1;
 end loop;
 if p_remove_calendar then delete from public.barquinha_attendance_calendar where service_date=p_day; end if;
 elsif p_operation='apagar' then
 select array(select id from public.barquinha_attendance_visits where service_date=p_day and excluded_at is not null for update) into ids;
 delete from public.barquinha_attendance_events e where e.visit_id=any(ids);
 delete from public.barquinha_attendance_visit_audit a where a.visit_id=any(ids);
 delete from public.barquinha_attendance_visits where id=any(ids) and excluded_at is not null;
 get diagnostics n=row_count;
 else raise exception 'Operação inválida'; end if;
 insert into private.barquinha_cleanup_log(service_date,operation,actor_id,reason,affected) values(p_day,p_operation,auth.uid(),p_reason,n);
 return n;
end $$;
revoke all on function public.barquinha_attendance_cleanup(date,text,text,text,boolean) from public,anon;
grant execute on function public.barquinha_attendance_cleanup(date,text,text,text,boolean) to authenticated;
create or replace function public.barquinha_attendance_edit_visit(
 p_visit_id uuid,p_patient_id uuid,p_guide_id uuid,
 p_modalidade text,p_prioridade text,p_status text
)
returns public.barquinha_attendance_visits
language plpgsql security definer set search_path=''
as $$
declare v public.barquinha_attendance_visits%rowtype;
        old_visit public.barquinha_attendance_visits%rowtype;
        g public.barquinha_attendance_guides%rowtype;
        new_kind text;
        new_number integer;
        dob date;
begin
 if (select auth.uid()) is null or not (select private.barquinha_attendance_permitted(array['administrador','recepcao'])) then
  raise exception 'Sem permissão para corrigir atendimentos';
 end if;
 select * into v from public.barquinha_attendance_visits where id=p_visit_id for update;
 if not found or v.excluded_at is not null then raise exception 'Registro indisponível para edição'; end if;
 old_visit:=v;
 if v.service_date<>(now() at time zone 'America/Fortaleza')::date or
    exists(select 1 from public.barquinha_attendance_closures where service_date=v.service_date) or
    not exists(select 1 from public.barquinha_attendance_shifts sh
      where sh.service_date=v.service_date and sh.finished_at is null) then
   raise exception 'Somente registros do turno atual em andamento podem ser editados';
 end if;
 if p_modalidade not in('presencial','distancia','trabalhador') or
    not private.barquinha_valid_priority(p_prioridade) or
    p_status not in('Aguardando','Chamado','Em atendimento','Concluído','Não compareceu','Desistente') then
   raise exception 'Modalidade, prioridade ou situação inválida';
 end if;
 select nascimento into dob from public.barquinha_attendance_patients where id=p_patient_id;
 if not found then raise exception 'Paciente não encontrado'; end if;
 if dob is not null and age(v.service_date,dob)>=interval '60 years' and p_prioridade='Normal' then
   p_prioridade:='Idoso';
 end if;
 if p_guide_id is null then
   if p_status<>'Aguardando' then raise exception 'Triagem somente em situação Aguardando'; end if;
   if exists(select 1 from public.barquinha_attendance_visits x
       where x.patient_id=p_patient_id and x.id<>v.id and x.excluded_at is null) then
     raise exception 'Triagem restrita à primeira chegada';
   end if;
   new_kind:=null;new_number:=null;
 else
   select * into g from public.barquinha_attendance_guides where id=p_guide_id and ativo for share;
   if not found then raise exception 'Selecione um Guia ativo'; end if;
   new_kind:=case when p_prioridade='Normal' then 'N' else 'P' end;
   if v.guide_id is distinct from p_guide_id or v.ficha_tipo is distinct from new_kind then
     perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(
       v.service_date::text||':'||p_guide_id::text||':'||new_kind,0));
     select coalesce(max(x.ficha_numero),0)+1 into new_number
       from public.barquinha_attendance_visits x
       where x.service_date=v.service_date and x.guide_id=p_guide_id and x.ficha_tipo=new_kind;
   else
     new_number:=v.ficha_numero;
   end if;
 end if;
 update public.barquinha_attendance_visits
 set patient_id=p_patient_id,guide_id=p_guide_id,modalidade=p_modalidade,
     prioridade=p_prioridade,status=p_status,ficha_tipo=new_kind,
     ficha_numero=new_number,guia_nome_registro=case when p_guide_id is null then null else g.nome end
 where id=v.id returning * into v;
 if p_guide_id is not null then
   update public.barquinha_attendance_patients set guide_id=p_guide_id where id=p_patient_id and guide_id is null;
 end if;
 insert into public.barquinha_attendance_visit_audit(
  visit_id,operation,previous_data,current_data,actor_id)
 values(v.id,'editar',to_jsonb(old_visit),to_jsonb(v),auth.uid());
 return v;
end
$$;
