create or replace function private.barquinha_worker_call_order() returns trigger
language plpgsql security definer set search_path='' as $$
declare grupo integer;
begin
 if new.excluded_at is not null or new.guide_id is null then return new; end if;
 select case when new.modalidade='trabalhador' or p.cadastro_modalidade='trabalhador' then 2
             when new.modalidade='distancia' then 1 else 0 end into grupo
 from public.barquinha_attendance_patients p where p.id=new.patient_id;
 if grupo=0 then return new; end if;
 if exists (
   select from public.barquinha_attendance_visits v
   join public.barquinha_attendance_patients p on p.id=v.patient_id
   where v.service_date=new.service_date and v.guide_id=new.guide_id and v.id<>new.id
     and v.status='Aguardando' and v.excluded_at is null and
     (case when v.modalidade='trabalhador' or p.cadastro_modalidade='trabalhador' then 2
           when v.modalidade='distancia' then 1 else 0 end,
      case when v.ficha_tipo='P' then 0 else 1 end,coalesce(v.ficha_numero,v.ordem),v.ordem)
     < (grupo,case when new.ficha_tipo='P' then 0 else 1 end,coalesce(new.ficha_numero,new.ordem),new.ordem)
 ) then raise exception 'Há pessoas aguardando antes deste atendimento na fila do Guia. Confira a próxima chamada.'; end if;
 return new;
end $$;
