import {PGlite} from '@electric-sql/pglite';
import fs from 'node:fs';
import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';
process.chdir(fileURLToPath(new URL('../../',import.meta.url)));
const db=new PGlite();
const sql=q=>db.exec(q);
const val=async q=>(await db.query(q)).rows[0];
try {
await sql(`create role anon; create role authenticated; create schema auth; create schema storage; create schema private;
create table auth.users(id uuid primary key); create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;
create table public.barquinha_members(user_id uuid primary key,display_name text,status text);
grant usage on schema auth to authenticated; grant select on public.barquinha_members to authenticated;
create table storage.buckets(id text primary key,name text,public boolean,file_size_limit int,allowed_mime_types text[]);
create table storage.objects(bucket_id text,name text);`);
for(const f of ['schema-atendimentos.sql',...['20261119_fichas','20261119_autorizacao','20261119_historico','20261119_triagem','20261122','20261129_pacote03','20261129_pacote04','20261129_pacote05'].map(prefix=>'migrations/'+fs.readdirSync('migrations').find(x=>x.startsWith(prefix)))]){await sql(fs.readFileSync(f,'utf8'));console.log('OK',f);}
const rec='00000000-0000-4000-8000-000000000001',dev='00000000-0000-4000-8000-000000000002';
for(const [id,role] of [[rec,'recepcao'],[dev,'desenvolvedor']]){
 await sql(`insert into auth.users values('${id}'); insert into barquinha_members values('${id}','Fixture','active'); insert into barquinha_attendance_access(user_id,access_role) values('${id}','${role}')`);
}
const login=id=>sql(`reset role; set role authenticated; set request.jwt.claim.sub='${id}'`);
await login(rec);
const patient=(await val("insert into barquinha_attendance_patients(nome,cadastro_modalidade) values('Pessoa fictícia','trabalhador') returning id")).id;
const staff=(await val('select id from barquinha_attendance_staff')).id;
const guide=(await val(`insert into barquinha_attendance_guides(nome,chefe_conga_staff_id) values('Guia fictício','${staff}') returning id`)).id;
assert.equal((await val("select count(*) n from barquinha_attendance_team_history where funcao='chefe_conga'")).n,1);
await sql(`insert into barquinha_attendance_calendar values ('2028-02-29');
 insert into barquinha_attendance_subguides(guide_id,nome,staff_id) values('${guide}','Subguia de teste','${staff}');
 update barquinha_attendance_patients set prioridade_cadastro='Gestante' where id='${patient}';`);
await assert.rejects(val(`insert into barquinha_attendance_subguides(guide_id,nome,staff_id) values('${guide}','SUBGUIA DE TESTE','${staff}')`),/duplicate/);
await sql("delete from barquinha_attendance_calendar where service_date='2028-02-29'");
const arrival=`insert into barquinha_attendance_visits(patient_id,guide_id,modalidade) values('${patient}','${guide}','distancia') returning id`;
await assert.rejects(val(arrival),/fechado/);
await sql(`insert into barquinha_attendance_day_team(service_date,funcao,guide_id) values((now() at time zone 'America/Fortaleza')::date,'guia','${guide}'); insert into barquinha_attendance_day_team(service_date,funcao,guide_id,staff_id) values((now() at time zone 'America/Fortaleza')::date,'doutrinador','${guide}','${staff}');`);
await assert.rejects(val('select public.barquinha_attendance_start_test_shift()'),/Exclusivo/);
await sql("reset role");
await sql(`insert into private.barquinha_team_template(funcao,staff_id) values('recepcionista','${staff}')`);
await login(dev); await val('select public.barquinha_attendance_start_test_shift()');
assert.equal((await val("select count(*) n from barquinha_attendance_day_team where funcao='recepcionista'")).n,1);
await assert.rejects(val(`insert into barquinha_attendance_day_team(service_date,funcao,staff_id) values((now() at time zone 'America/Fortaleza')::date,'recepcionista','${staff}')`),/duplicate/);
await login(rec);const visit=(await val(arrival)).id;
await assert.rejects(val(`select barquinha_attendance_developer_exclude_visit('${visit}','Teste isolado')`),/Desenvolvedor/);
await assert.rejects(val(`select barquinha_attendance_exclude_visit('${visit}','Teste isolado')`),/permission denied/);
await val('select barquinha_attendance_finish_shift()');await assert.rejects(val(arrival),/fechado/);
await login(dev);
await val("select barquinha_attendance_reopen_shift((now() at time zone 'America/Fortaleza')::date,'Teste isolado')");
await val(`select barquinha_attendance_developer_exclude_visit('${visit}','Teste isolado')`);
await login(rec);assert.equal((await val('select count(*) n from barquinha_attendance_visits')).n,0);
await val(arrival);await val('select barquinha_attendance_finish_shift()');
await login(dev);await val("select barquinha_attendance_archive_test_day(service_date,service_date::text,'Teste isolado') from barquinha_attendance_shifts");
await login(rec);for(const table of ['shifts','visits','events','closures','day_team','visit_audit'])assert.equal((await val('select count(*) n from barquinha_attendance_'+table)).n,0,table);
for(const table of ['patients','guides','staff'])assert.equal((await val('select count(*) n from barquinha_attendance_'+table)).n,1,table);
console.log('OK fluxo transacional, RLS, fichas, auditoria, arquivo e integridade');
} catch(e){console.error(e.message,e.detail,e.where);process.exitCode=1;} finally{await db.close();}
