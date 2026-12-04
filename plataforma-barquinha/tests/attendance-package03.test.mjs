import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";

const live=readFileSync(new URL("../attendance-live.js",import.meta.url),"utf8");
const app=readFileSync(new URL("../app.js",import.meta.url),"utf8");
const css=readFileSync(new URL("../attendance-live.css",import.meta.url),"utf8");
const migration=readFileSync(new URL("../migrations/20261129_pacote03_equipes_chefe_conga_desenvolvedor.sql",import.meta.url),"utf8");
const today=new Intl.DateTimeFormat("sv-SE",{timeZone:"America/Fortaleza",year:"numeric",month:"2-digit",day:"2-digit"}).format(new Date());

function portal(role="recepcao",closed=false){
 const rows={
  barquinha_attendance_guides:[{id:"g1",nome:"Guia Esperança",cor:"#467C9C",ativo:true,chefe_conga_staff_id:"s1"}],
  barquinha_attendance_staff:[
   {id:"s1",nome:"Trabalhador Chefe",ativo:true,member_user_id:null,patient_id:"p1"},
   {id:"s2",nome:"Auxiliar",ativo:true,member_user_id:null,patient_id:null}],
  barquinha_attendance_day_team:[
   {id:"t1",service_date:today,funcao:"guia",guide_id:"g1",staff_id:null}],
  barquinha_attendance_shift_audit:[],
  barquinha_attendance_guide_workers:[],
  barquinha_attendance_patients:[
   {id:"p1",nome:"Ana",nascimento:"1998-03-15",cadastro_modalidade:"trabalhador",guide_id:"g1"},
   {id:"p2",nome:"Carlos",nascimento:"1997-03-15",cadastro_modalidade:"presencial",guide_id:"g1"}],
  barquinha_attendance_visits:[{
   id:"v1",patient_id:"p1",guide_id:"g1",guia_nome_registro:"Guia Esperança",
   service_date:today,ordem:1,ficha_tipo:"N",ficha_numero:1,modalidade:"presencial",
   prioridade:"Normal",status:"Concluído",atendimento_segundos:180,excluded_at:null
  },{
   id:"v0",patient_id:"p1",guide_id:"g1",guia_nome_registro:"Guia Esperança",
   service_date:"2026-10-18",ordem:3,ficha_tipo:"N",ficha_numero:3,modalidade:"presencial",
   prioridade:"Normal",status:"Concluído",atendimento_segundos:300,excluded_at:null
  }],
  barquinha_attendance_events:[],barquinha_attendance_visit_audit:[],
  barquinha_attendance_shifts:[{service_date:today,started_at:new Date().toISOString(),
    started_by:"worker",finished_at:closed?new Date().toISOString():null}],
  barquinha_attendance_closures:closed?[{service_date:today,closed_at:new Date().toISOString(),closed_by:"worker"}]:[]
 };
 const calls=[];
 const client={
  from(table){
   const f={filterId:null,payload:null,kind:null};
   const chain={
    select(){return chain},order(){return chain},
    eq(key,value){if(key==="id")f.filterId=value;return chain;},
    limit(){return Promise.resolve({data:rows[table]||[],error:null})},
    range(){return Promise.resolve({data:[],error:null})},
    maybeSingle(){return Promise.resolve({data:{user_id:"worker",access_role:role,enabled:true},error:null})},
    insert(x){f.kind="insert";f.payload=x;return chain},
    update(x){f.kind="update";f.payload=x;return chain},
    delete(){f.kind="delete";return chain},
    single(){
      const tableRows=rows[table]||[];
      const found=f.kind==="delete"?tableRows.find(x=>x.id===f.filterId):null;
      if(f.kind==="delete"){
       if(found)rows[table]=tableRows.filter(x=>x.id!==f.filterId);
       return Promise.resolve({data:found?{id:found.id}:null,error:found?null:{message:"não encontrado"}});
      }
      let result;
      if(f.kind==="insert"){
       result={id:"new-"+(tableRows.length+1),created_at:new Date().toISOString(),...f.payload};
       tableRows.push(result);rows[table]=tableRows;
      }else if(f.kind==="update"){
       result=tableRows.find(x=>x.id===f.filterId);
       if(result)Object.assign(result,f.payload);
      }
      calls.push({table,kind:f.kind,payload:f.payload});
      return Promise.resolve({data:result,error:result?null:{message:"não encontrado"}});
    },
    then(resolve,reject){return Promise.resolve({data:rows[table]||[],error:null}).then(resolve,reject)}
   };return chain;
  },
  rpc(name,args){
   calls.push({rpc:name,args});
   return {single:()=>{
    if(name==="barquinha_attendance_reopen_shift"){
     rows.barquinha_attendance_closures=[];
     const shift={...rows.barquinha_attendance_shifts[0],finished_at:null,finished_by:null};
     rows.barquinha_attendance_shifts[0]=shift;
     return Promise.resolve({data:shift,error:null});
    }
    if(name==="barquinha_attendance_developer_exclude_visit"){
     const v=rows.barquinha_attendance_visits.find(x=>x.id===args.p_visit_id);
     if(!v)return Promise.resolve({data:null,error:{message:"Atendimento não encontrado"}});
     const changed={...v,excluded_at:new Date().toISOString(),
       exclusion_reason:args.p_reason,excluded_by:"worker"};
     Object.assign(v,changed);
     return Promise.resolve({data:changed,error:null});
    }
    return Promise.resolve({data:null,error:{message:"RPC inválida"}});
   }};
  }
 };
 class FakeFormData{
  constructor(form){this.values=form.values||{}}
  get(k){return this.values[k]??null}
  has(k){return this.values[k]!==undefined}
 }
 const win={PlatformAuth:{user:{id:"worker"},client}};
 const doc={getElementById(){return null},querySelectorAll(){return []}};
 const history=[];
 let prompts=0;
 const location={hash:"#/atendimentos/fila"};
 const ask=()=>{prompts++;return "Ajuste institucional autorizado";};
 new Function("window","document","location","queueMicrotask","FormData","confirm","prompt",live)(
  win,doc,location,queueMicrotask,FakeFormData,()=>true,ask
 );
 win.AttendanceLive.connect(()=>{},route=>history.push(route));
 return {win,rows,calls,history,getPromptCount:()=>prompts};
}
async function load(role,closed){
 const x=portal(role,closed);
 x.win.AttendanceLive.page("/atendimentos/fila","");
 for(let i=0;i<65;i++)await Promise.resolve();
 return x;
}
function eventFor(selector,id){
 return {preventDefault(){},target:{closest(query){
  if(query!==selector)return null;
  const names={"[data-live-reopen-day]":{},
    "[data-live-developer-exclude]":{liveDeveloperExclude:id},
    "[data-live-staff-edit]":{liveStaffEdit:id}};
  return {dataset:names[selector]||{}};
 }}};
}
test("Equipes do Dia apresenta sete papéis, Guia distinto de Aparelho e trabalhador",async()=>{
 const {win}=await load();
 const result=win.AttendanceLive.page("/atendimentos/equipes","");
 for(const role of ["Aparelho","Guia","Chefe de Congá","Assistente","Doutrinador","Recepcionista","Auxiliar de recepção"])
  assert.match(result,new RegExp(role));
 assert.match(result,/data-team-form="aparelho"/);
 assert.match(result,/data-team-form="guia"/);
 assert.doesNotMatch(result,/data-team-form="chefe_conga"/);
 assert.match(result,/data-team-form="auxiliar_cromoterapia"/);
 assert.match(result,/id="live-team-date"/);
 assert.match(result,/Guia Esperança/);
 assert.match(result,/Chefe de Congá vinculado ao Guia: Trabalhador Chefe/);
 assert.doesNotMatch(result,/Banco de trabalhadores da casa/);
 assert.doesNotMatch(result,/live-staff-form/);
});
test("Guias selecionam Chefe de Congá a partir de pessoas cadastradas",async()=>{
 const {win}=await load();
 const guides=win.AttendanceLive.page("/atendimentos/guias","");
 assert.match(guides,/name="chefe_conga_staff_id"/);
 assert.match(guides,/Trabalhador Chefe/);
 assert.match(guides,/Chefe de Congá: Trabalhador Chefe/);
 assert.match(guides,/Função junto ao Guia/);
});
test("Total de pacientes cadastrados aparece antes da coluna e não varia com pesquisa",async()=>{
 const {win}=await load();
 const html=win.AttendanceLive.page("/atendimentos/pacientes","");
 assert.match(html,/attendance-patients-summary/);
 assert.match(html,/<strong>1<\/strong><span>pacientes cadastrados<\/span>/);
 assert.match(html,/>Carlos</);assert.doesNotMatch(html,/>Ana</);
 win.AttendanceLive.handleClick({target:{closest:q=>q==="[data-patient-tab]"?{dataset:{patientTab:"trabalhadores"}}:null}});
 const workers=win.AttendanceLive.page("/atendimentos/pacientes","");
 assert.match(workers,/>Ana</);assert.doesNotMatch(workers,/>Carlos</);
 assert.match(workers,/novo-trabalhador/);
 assert.match(win.AttendanceLive.page("/atendimentos/novo-trabalhador",""),/value="trabalhador" selected/);
 assert.ok(html.indexOf("attendance-patients-summary")<html.indexOf('class="patient-guide-columns"'));
});
test("Recepção não enxerga exclusão manual de Desenvolvedor nem reabertura",async()=>{
 const {win}=await load("recepcao",true);
 const q=win.AttendanceLive.page("/atendimentos/fila","");
 assert.doesNotMatch(q,/data-live-reopen-day/);
 const patient=win.AttendanceLive.page("/atendimentos/paciente/p1","");
 assert.doesNotMatch(patient,/data-live-developer-exclude/);
});
test("Desenvolvedor pode excluir manualmente qualquer atendimento do paciente, com motivo",async()=>{
 const {win,rows,calls,getPromptCount}=await load("desenvolvedor",true);
 const p=win.AttendanceLive.page("/atendimentos/paciente/p1","");
 assert.match(p,/data-live-developer-exclude="v0"/);
 assert.match(p,/data-live-developer-exclude="v1"/);
 assert.equal(win.AttendanceLive.handleClick(eventFor("[data-live-developer-exclude]","v0")),true);
 for(let i=0;i<30;i++)await Promise.resolve();
 const call=calls.find(c=>c.rpc==="barquinha_attendance_developer_exclude_visit");
 assert.ok(call);assert.equal(call.args.p_visit_id,"v0");
 assert.ok(getPromptCount()>0);
 assert.ok(rows.barquinha_attendance_visits[1].excluded_at);
 const after=win.AttendanceLive.page("/atendimentos/paciente/p1","");
 assert.match(after,/Excluído da fila/);
});
test("Desenvolvedor e administrador reabrem somente o expediente do dia",async()=>{
 for(const role of ["administrador","desenvolvedor"]){
  const {win,calls}=await load(role,true);
  const page=win.AttendanceLive.page("/atendimentos/fila","");
  assert.match(page,/data-live-reopen-day/);
  assert.equal(win.AttendanceLive.handleClick(eventFor("[data-live-reopen-day]")),true);
  for(let i=0;i<32;i++)await Promise.resolve();
  const rpc=calls.find(c=>c.rpc==="barquinha_attendance_reopen_shift");
  assert.equal(rpc.args.p_service_date,today);
  assert.match(win.AttendanceLive.page("/atendimentos/fila",""),/data-live-close-day/);
 }
});
test("Recepção pode incluir trabalhador e escalar profissional por função",async()=>{
 const {win,rows,calls}=await load("recepcao",false);
 const staffForm={id:"live-staff-form",dataset:{staffId:""},
  values:{nome:"Doutrinadora",ativo:"on"},querySelector(){return null}};
 const staffEvent={target:staffForm,preventDefault(){}};
 assert.equal(win.AttendanceLive.handleSubmit(staffEvent),true);
 for(let i=0;i<30;i++)await Promise.resolve();
 assert.ok(rows.barquinha_attendance_staff.some(s=>s.nome==="Doutrinadora"));
 const dayForm={dataset:{teamForm:"doutrinador",guide:"g1"},values:{person_id:"s2"},
  querySelector(){return null}};
 assert.equal(win.AttendanceLive.handleSubmit({target:dayForm,preventDefault(){}}),true);
 for(let i=0;i<30;i++)await Promise.resolve();
 assert.ok(rows.barquinha_attendance_day_team.some(s=>s.funcao==="doutrinador"&&s.staff_id==="s2"&&s.guide_id==="g1"));
 assert.ok(calls.some(x=>x.table==="barquinha_attendance_day_team"&&x.kind==="insert"));
});
test("Migração fornece RLS, equipe independente e RPC privilegiada de exclusão auditada",()=>{
 assert.match(migration,/barquinha_attendance_staff/);
 assert.match(migration,/barquinha_attendance_day_team/);
 assert.match(migration,/barquinha_attendance_guides\s+add column if not exists chefe_conga_staff_id/);
 assert.match(migration,/funcao in\(/);
 assert.match(migration,/'aparelho','guia','chefe_conga','assistente','doutrinador','recepcionista','auxiliar_recepcao'/);
 assert.match(migration,/barquinha_attendance_developer_exclude_visit/);
 assert.match(migration,/barquinha_attendance_reopen_shift/);
 assert.match(migration,/private\.barquinha_attendance_permitted\(array\['desenvolvedor'\]\)/);
 assert.match(migration,/p_service_date is distinct from today/);
 assert.match(migration,/barquinha_attendance_visit_audit/);
 assert.match(migration,/attendance_shift_audit_read/);
 assert.match(migration,/revoke all on function public\.barquinha_attendance_developer_exclude_visit\(uuid,text\) from public,anon/);
 assert.match(migration,/Nenhuma conta|nenhuma conta|nenhum.*conta/i);
 assert.doesNotMatch(migration,/delete from public\.barquinha_attendance_visits/);
});
test("A navegação e o layout incluem Equipes do Dia sem tocar em Projetos",()=>{
 assert.match(app,/\/atendimentos\/equipes","Equipes do Dia"/);
 assert.match(live,/else if\(route==="\/atendimentos\/equipes"\)inner=teamPage\(\)/);
 assert.match(css,/attendance-team-grid/);
 assert.match(css,/attendance-developer-panel/);
 assert.match(css,/attendance-patients-summary/);
 assert.match(css,/@media\(max-width:630px\)/);
});

test("Autorizações dispensadas: chegam após 17h com expediente aberto; segurança permanece",()=>{
 assert.doesNotMatch(app,/\["\/atendimentos\/autorizacoes","Autorizações"\]/);
 assert.doesNotMatch(live,/afterArrivalDeadline\(\)/);
 assert.match(live,/isShiftStarted\(\)/);
 assert.match(migration,/create or replace function private\.barquinha_attendance_assign_ticket\(\)/);
 const lateRule=migration.slice(migration.indexOf(
  "create or replace function private.barquinha_attendance_assign_ticket()"));
 assert.doesNotMatch(lateRule,/time '17:00'/);
 assert.match(lateRule,/Inicie os atendimentos antes de registrar chegadas/);
 assert.match(lateRule,/Atendimentos desta data foram encerrados/);
 assert.match(migration,/barquinha_attendance_developer_exclude_visit/);
 assert.match(migration,/revoke all on function public\.barquinha_attendance_developer_exclude_visit/);
});

test("Rodízio exibe atribuições históricas, horários, autor e filtros",async()=>{
 const {win,rows}=await load();
 rows.barquinha_attendance_team_history=[{id:1,service_date:today,funcao:"doutrinador",staff_id:"s2",guide_id:"g1",
  staff_name:"Nome histórico",guide_name:"Guia da época",actor_name:"Operador fictício",action:"Inclusão",entry_id:"t2",changed_at:today+"T00:01:00-03:00"}];
 rows.barquinha_attendance_shifts[0].started_at=today+"T01:00:00-03:00";
 win.AttendanceLive.page("/atendimentos/historico","");
 win.AttendanceLive.handleClick({target:{closest(q){return q==="[data-live-history-view]"?{dataset:{liveHistoryView:"rotation"}}:null;}}});
 for(let i=0;i<64;i++)await Promise.resolve();
 const page=win.AttendanceLive.page("/atendimentos/historico","");
 for(const text of ["Nome histórico","Guia da época","Operador fictício","Data da troca","Encerramento","Em andamento","Horário"])assert.ok(page.includes(text),text);
 for(const key of ["guide","staff","role","from","to"])assert.ok(page.includes('data-rotation-filter="'+key+'"'));
 win.AttendanceLive.handleChange({target:{dataset:{rotationFilter:"role"},value:"aparelho"}});
 assert.doesNotMatch(win.AttendanceLive.page("/atendimentos/historico",""),/Nome histórico/);
});

test("Agendar usa o formulário de chegada mesmo com expediente fechado e recupera os dados na presença",async()=>{
 const {win,rows}=portal("recepcao",true);
 rows.barquinha_attendance_calendar=[{service_date:today}];
 rows.barquinha_attendance_bookings=[{id:"b1",service_date:today,patient_id:"p2",guide_id:"g1",modalidade:"distancia",prioridade:"Acompanhante"}];
 win.AttendanceLive.page("/atendimentos/historico","");
 for(let i=0;i<65;i++)await Promise.resolve();
 const form=win.AttendanceLive.page("/atendimentos/historico/agendar/"+today,"");
 assert.match(form,/Revisar agendamento/);assert.match(form,/Digite nome ou CPF/);
 assert.doesNotMatch(form,/disabled>Revisar agendamento/);
 const arrival=win.AttendanceLive.page("/atendimentos/nova-chegada/b1","");
 assert.match(arrival,/data-booking="b1"/);
 for(const option of ["g1","distancia","Acompanhante"])assert.ok(arrival.includes('value="'+option+'" selected'));
 assert.match(arrival,/value="Carlos"/);
});
test("Pesquisa de trabalhador por CPF oferece somente o nome e exige nova seleção ao digitar",async()=>{
 const {win,rows}=await load();
 rows.barquinha_attendance_patients[0].cpf="12345678900";
 const results={innerHTML:""},hidden={value:"antigo"};
 const target={value:"12345",hasAttribute:n=>n==="data-chief-search",form:{elements:{chefe_conga_staff_id:hidden},querySelector:()=>results}};
 assert.equal(win.AttendanceLive.handleInput({target}),true);
 assert.equal(hidden.value,"");assert.match(results.innerHTML,/data-pick-house="s1"/);
 assert.doesNotMatch(results.innerHTML,/12345|Carlos/);
});

test("Cadastro aberto no agendamento retorna à data com o paciente selecionado e editável",async()=>{
 const {win,rows}=portal("recepcao",true);
 rows.barquinha_attendance_calendar=[{service_date:today}];
 const page=route=>win.AttendanceLive.page(route,"");
 const agenda="/atendimentos/historico/agendar/"+today,cadastro="/atendimentos/novo-paciente/"+today;
 page(agenda);for(let i=0;i<65;i++)await Promise.resolve();
 assert.ok(page(agenda).includes('data-go="'+cadastro+'"'));
 assert.ok(page(cadastro).includes('data-booking-day="'+today+'"'));
 const returned=page(agenda+"/p2");
 assert.match(returned,/value="Carlos"/);
 assert.match(returned,/name="patient_id"[^>]*value="p2"/);
 assert.doesNotMatch(returned,/readonly/);
});
test("Máscaras preservam os dígitos de telefone e CPF",async()=>{
 const {win}=await load();
 for(const [contactMask,value,expected] of [
  ["telefone","987654321","98765-4321"],["telefone","85987654321","(85) 98765-4321"],
  ["telefone","5585987654321","+55 (85) 98765-4321"],["cpf","12345678900","123.456.789-00"]
 ]){
  const target={dataset:{contactMask},value,setSelectionRange(){}};
  win.AttendanceLive.handleInput({target});assert.equal(target.value,expected);
 }
});
