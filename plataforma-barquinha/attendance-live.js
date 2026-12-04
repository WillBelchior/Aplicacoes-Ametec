"use strict";
/* Atendimentos Barquinha: módulo persistente isolado do Projetos.
   Dados pessoais ficam no Supabase com RLS; sem localStorage nem dados fictícios. */
(() => {
  const STATUSES=["Aguardando","Chamado","Em atendimento","Concluído","Não compareceu","Desistente"];
  const PRIORITIES=["Normal","Idoso","Gestante","Deficiência","Acompanhante","Outra"];
  const MODES=[["presencial","Presencial"],["distancia","À distância"],["trabalhador","Trabalhador da casa"]];
  const CLOSED=new Set(["Concluído","Não compareceu","Desistente","Cancelado"]);
  const PHOTO_BUCKET="barquinha-attendance-photos";
  const state={userId:null,loaded:false,loading:false,error:"",notice:"",access:null,
    guides:[],workers:[],staff:[],dayTeam:[],shiftAudit:[],patients:[],visits:[],events:[],audit:[],shifts:[],closures:[],teamDate:"",staffEditingId:null,filter:"todos",search:"",queueSearch:"",historyDate:"",historyGuide:"todos",historyPatient:"",historyReportVisible:false,historyIncludeExcluded:false,guideEditingId:null,workerEditingId:null,profileTab:"dados",arrivalSearch:"",arrivalSelectedId:"",arrivalMatches:[],webcamStream:null,webcamBlob:null,editId:null,
    photoUrls:new Map(),photoRequests:new Map(),photoErrors:new Set(),busy:false,currentRoute:null};
  let renderCallback=()=>{},navigateCallback=route=>{location.hash="#"+route;};
  const auth=()=>window.PlatformAuth;
  const client=()=>auth()?.client;
  const esc=v=>String(v??"").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
  const person=id=>state.patients.find(p=>p.id===id);
  const guide=id=>state.guides.find(g=>g.id===id);
  const currentDay=()=>new Intl.DateTimeFormat("sv-SE",{timeZone:"America/Fortaleza",year:"numeric",month:"2-digit",day:"2-digit"}).format(new Date());
  const fmtDay=date=>date?new Date(date+"T12:00:00").toLocaleDateString("pt-BR"):"—";
  const fmtTime=date=>date?new Date(date).toLocaleString("pt-BR",{timeZone:"America/Fortaleza",dateStyle:"short",timeStyle:"short"}):"—";
  const pill=status=>'<span class="pill '+(status==="Concluído"?"green":status==="Chamado"?"blue":status==="Cancelado"?"red":"")+'">'+esc(status)+'</span>';
  const alertBox=text=>'<div class="note warn" role="alert">'+esc(text)+'</div>';
  const field=(name,label,type,required,extra)=>'<label>'+esc(label)+(required?" *":"")+
    '<input name="'+name+'" type="'+type+'" '+(required?"required ":"")+(extra||"")+'></label>';
  const nav=(tabs)=>tabs||"";
  const canWrite=()=>["administrador","recepcao","desenvolvedor"].includes(state.access?.access_role);
  const canManualExclude=()=>state.access?.access_role==="desenvolvedor";
  const canReopenShift=()=>["administrador","desenvolvedor"].includes(state.access?.access_role);
  const canEditTeam=()=>canWrite();
  const TEAM_ROLES=[
    ["guia","Guia"],["doutrinador","Doutrinador"],["assistente","Assistente do Congá"],["aparelho","Aparelho"],
    ["recepcionista","Recepcionista"],["auxiliar_recepcao","Auxiliar de recepção"],["auxiliar_cromoterapia","Auxiliar de Cromoterapia"]
  ];
  const staffMember=id=>state.staff.find(s=>s.id===id);
  const guideRoles=[["chefe_conga","Chefe de Congá"],...TEAM_ROLES.slice(1)];
  const guideRoleName=g=>guideRoles.find(([key])=>key===(g?.funcao_vinculo||"chefe_conga"))?.[1]||"";
  const houseStaff=()=>state.staff.filter(w=>!w.patient_id||person(w.patient_id)?.cadastro_modalidade==="trabalhador");
  const chiefForGuide=g=>staffMember(g?.chefe_conga_staff_id);
  const staffOptions=(selected="")=>houseStaff().filter(s=>s.ativo||s.id===selected)
    .map(s=>'<option value="'+esc(s.id)+'"'+(selected===s.id?' selected':'')+
      '>'+esc(s.nome)+'</option>').join("");
  const canChangeStatus=()=>["administrador","recepcao","guia","desenvolvedor"].includes(state.access?.access_role);
  const isClosed=()=>state.closures.some(c=>c.service_date===currentDay())||!!shiftForDay()?.finished_at;
  const shiftForDay=(date=currentDay())=>state.shifts.find(s=>s.service_date===date);
  const isShiftStarted=()=>!!shiftForDay()&&!shiftForDay().finished_at&&!isClosed();
  const liveVisits=()=>state.visits.filter(v=>!v.excluded_at);
  const durationSeconds=(v,at=Date.now())=>
    Math.max(0,Number(v.atendimento_segundos||0)+
      (v.timer_started_at?Math.max(0,Math.floor((at-Date.parse(v.timer_started_at))/1000)):0));
  const durationLabel=seconds=>{
    seconds=Math.max(0,Math.floor(seconds||0));
    return String(Math.floor(seconds/3600)).padStart(2,"0")+":"+
      String(Math.floor((seconds%3600)/60)).padStart(2,"0")+":"+
      String(seconds%60).padStart(2,"0");
  };
  function visitEnd(v,now){
    return Math.min(now,...[v.excluded_at,CLOSED.has(v.status)?v.status_changed_at:null,shiftForDay(v.service_date)?.finished_at]
      .filter(Boolean).map(Date.parse).filter(Number.isFinite));
  }
  const elapsed=(v,now=Date.now())=>Math.max(0,(visitEnd(v,now)-Date.parse(v.created_at))/1000);
  function stages(v){
    const end=visitEnd(v,Date.now()),totals=new Map();
    let at=Date.parse(v.created_at),status="Aguardando";
    const add=until=>{totals.set(status,(totals.get(status)||0)+Math.max(0,(until-at)/1000));at=until;};
    for(const e of state.events.filter(e=>e.visit_id===v.id).sort((a,b)=>Date.parse(a.changed_at)-Date.parse(b.changed_at))){
      const next=Date.parse(e.changed_at);if(next<at||next>end)continue;
      add(next);status=e.next_status;
    }
    add(end);
    return '<details><summary>Tempos por etapa</summary>'+Array.from(totals,([label,time])=>'<div>'+esc(label)+' · '+durationLabel(time)+'</div>').join("")+'</details>';
  }
  function lastVisitsByPatient(){
    const latest=new Map();
    for(const visit of liveVisits()){
      if(["Não compareceu","Desistente","Cancelado","Aguardando","Chamado"].includes(visit.status))continue;
      const previous=latest.get(visit.patient_id);
      if(!previous||visit.service_date>previous.service_date||
        (visit.service_date===previous.service_date&&visit.ordem>previous.ordem))latest.set(visit.patient_id,visit);
    }
    return latest;
  }
  const lastAttendanceDate=id=>lastVisitsByPatient().get(id)?.service_date;
  function patientPriority(p,last){
    const priority=p.prioridade_cadastro||last?.prioridade||"Normal";
    return priority==="Normal"&&agePriority(p.nascimento)?"Idoso":priority;
  }
  function suggestedGuide(p,last){
    return [p.guide_id,last?.guide_id].find(id=>guide(id)?.ativo)||"";
  }
  const officialTicket=v=>!v.guide_id?"Triagem":(v.ficha_tipo==="P"?"P":"")+String(v.ficha_numero||v.ordem||0).padStart(2,"0");
  function ageYears(date,at=currentDay()){
    if(!date)return null;
    const birth=String(date).split("-").map(Number),today=String(at).split("-").map(Number);
    if(birth.length!==3||birth.some(x=>!x))return null;
    return today[0]-birth[0]-(today[1]<birth[1]||(today[1]===birth[1]&&today[2]<birth[2])?1:0);
  }
  const agePriority=date=>ageYears(date)!==null&&ageYears(date)>=60;
  function selectGuide(selected="",placeholder="Sem Guia definido"){
    return '<option value="">'+placeholder+'</option>'+state.guides.filter(g=>g.ativo||g.id===selected)
      .map(g=>'<option value="'+esc(g.id)+'"'+(g.id===selected?" selected":"")+'>'+esc(g.nome)+'</option>').join("");
  }
  const priorityOptions=(selected="Normal")=>PRIORITIES.map(p=>'<option value="'+esc(p)+'"'+(p===priorityKey(selected)?" selected":"")+'>'+(p==="Outra"?"Outros":esc(p))+'</option>').join("");

  const priorityKey=value=>value?.startsWith("Outros:")?"Outra":value;
  function customPriority(value=""){
    const active=priorityKey(value)==="Outra";
    return '<label data-custom-priority'+(active?'':' hidden')+'>Qual a outra prioridade?<input name="custom_priority" maxlength="120" value="'+
      esc(value?.startsWith("Outros:")?value.slice(7).trim():"")+'"'+(active?' required':' disabled')+'></label>';
  }
  function readPriority(data,key){
    const value=data.get(key);
    return value==="Outra"?"Outros: "+String(data.get("custom_priority")||"").trim():value;
  }
  function updateCustom(select,value){
    const label=select?.form?.querySelector("[data-custom-priority]");
    if(!label)return;
    const field=label.querySelector("input"),active=select.value==="Outra";
    label.hidden=!active;field.disabled=!active;field.required=active;
    if(value!==undefined)field.value=value.startsWith("Outros:")?value.slice(7).trim():"";
  }
  function connect(render,navigate){renderCallback=render;navigateCallback=navigate;}
  function resetFor(userId){
    state.patientTab="visitantes";state.bookings=[];state.calendar=[];state.subguides=[];state.calendarYear=Number(currentDay().slice(0,4));state.calendarEditing=false;state.subguideEdit=null;state.revision=null;state.rotation=false;state.teamHistory=[];state.rotationFilters={};state.userId=userId;state.loaded=false;state.loading=false;state.error="";state.access=null;
    stopWebcam();state.guides=[];state.workers=[];state.staff=[];state.dayTeam=[];state.shiftAudit=[];state.patients=[];state.visits=[];state.events=[];state.audit=[];state.shifts=[];state.closures=[];state.teamDate="";state.staffEditingId=null;state.notice="";state.arrivalSearch="";state.arrivalSelectedId="";state.arrivalMatches=[];state.editId=null;
    photoObserver?.disconnect();photoDialog?.close();
    state.photoUrls.clear();state.photoRequests.clear();state.photoErrors.clear();state.filter="todos";state.search="";state.queueSearch="";state.historyDate="";state.historyGuide="todos";state.historyPatient="";state.historyReportVisible=false;state.historyIncludeExcluded=false;state.guideEditingId=null;state.workerEditingId=null;
  }
  // Consultas paginadas evitam perder atendimentos antigos por causa do limite
  // de linhas por resposta da API Supabase (geralmente 1.000).
  async function readAllPages(table,fields,orderKey,ascending=true){
    const pageSize=1000,all=[];
    for(let offset=0;offset<100000;offset+=pageSize){
      let q=client().from(table).select(fields).order(orderKey,{ascending});
      if(orderKey!=="id"&&(orderKey!=="service_date"||table==="barquinha_attendance_day_team"))q=q.order("id",{ascending:true});
      const response=await (offset===0?q.limit(pageSize):q.range(offset,offset+pageSize-1));
      if(response.error)return response;
      const entries=response.data||[];
      all.push(...entries);
      if(entries.length<pageSize)return {data:all,error:null};
    }
    throw Error("O histórico ultrapassou 100 mil registros. É necessário ampliar a paginação do módulo.");
  }
  async function load(){
    if(state.loading)return;
    const user=auth()?.user;
    if(!user||!client())return;
    const userId=user.id;state.loading=true;state.error="";
    try{
      const {data:permission,error:accessError}=await client().from("barquinha_attendance_access")
        .select("user_id,access_role,enabled").eq("user_id",userId).maybeSingle();
      if(accessError)throw accessError;
      if(auth()?.user?.id!==userId)return;
      state.access=permission?.enabled?permission:null;
      if(!state.access){state.loaded=true;return;}
      const revision=await client().from("barquinha_attendance_revision").select("revision").maybeSingle();
      if(revision.error)throw revision.error;
      const requests=[
        client().from("barquinha_attendance_guides").select("id,nome,cor,ativo,created_at,chefe_conga_staff_id,especialidade,funcao_vinculo").order("nome"),
        readAllPages("barquinha_attendance_staff","id,nome,member_user_id,patient_id,ativo,created_at","nome"),
        readAllPages("barquinha_attendance_day_team","id,service_date,funcao,staff_id,guide_id,created_at","service_date",false),
        readAllPages("barquinha_attendance_shift_audit","id,service_date,action,reason,actor_id,changed_at","changed_at",false),
        readAllPages("barquinha_attendance_guide_workers","id,guide_id,nome,funcao,ativo,created_at","created_at"),
        readAllPages("barquinha_attendance_patients",
          "id,nome,nascimento,telefone,cpf,encaminhamento,foto_path,created_at,cadastro_modalidade,endereco,guide_id,prioridade_cadastro","nome"),
        readAllPages("barquinha_attendance_visits",
          "id,ordem,ficha_tipo,ficha_numero,guia_nome_registro,patient_id,guide_id,service_date,modalidade,prioridade,status,created_at,status_changed_at,atendimento_iniciado_em,atendimento_finalizado_em,timer_started_at,atendimento_segundos,excluded_at,excluded_by,exclusion_reason",
          "created_at",false),
        readAllPages("barquinha_attendance_events",
          "id,visit_id,previous_status,next_status,changed_at","changed_at",false),
        readAllPages("barquinha_attendance_visit_audit",
          "id,visit_id,operation,previous_data,current_data,reason,actor_id,changed_at","changed_at",false),
        readAllPages("barquinha_attendance_shifts",
          "service_date,started_at,started_by,finished_at,finished_by,is_test","service_date",false),
        readAllPages("barquinha_attendance_closures",
          "service_date,closed_at,closed_by","service_date",false),
        readAllPages("barquinha_attendance_calendar","service_date","service_date"),
        readAllPages("barquinha_attendance_subguides","id,guide_id,nome,especialidade,staff_id","nome"),
        readAllPages("barquinha_attendance_bookings","id,service_date,patient_id,guide_id,modalidade,prioridade","id")
      ];
      if(state.rotation&&state.currentRoute==="/atendimentos/historico")requests.push(readAllPages("barquinha_attendance_team_history","*","id",false));
      const results=await Promise.all(requests);
      for(const result of results)if(result.error)throw result.error;
      if(auth()?.user?.id!==userId)return;
      [state.guides,state.staff,state.dayTeam,state.shiftAudit,state.workers,state.patients,state.visits,state.events,state.audit,state.shifts,state.closures,state.calendar,state.subguides,state.bookings]=results.map(r=>r.data||[]);
      state.revision=revision.data?.revision;
      if(results[14])state.teamHistory=results[14].data||[];
      state.loaded=true;
    }catch(error){state.error="Falha ao consultar Atendimentos: "+(error.message||error);state.loaded=true;}
    finally{state.loading=false;if(auth()?.user?.id===userId)renderCallback();}
  }
  function refresh(){
    state.loaded=false;state.error="";state.photoErrors.clear();load();
    renderCallback();
  }
  function info(){
    return '<div class="attendance-info">'+(state.notice?'<div class="note" role="status">'+esc(state.notice)+'</div>':"")+
      (state.error?alertBox(state.error)+'<button type="button" class="button ghost" data-live-refresh>Repetir consulta</button>':"")+'</div>';
  }
  function page(route,tabs){
    const user=auth()?.user;
    if(!user)return "";
    if(state.userId!==user.id)resetFor(user.id);
    if(state.currentRoute!==route){
      document.querySelector?.(".attendance-arrival-confirm")?.close();photoDialog?.close();photoObserver?.disconnect();
      if(state.currentRoute?.includes("paciente")){stopWebcam();state.webcamBlob=null;}
      if(route!=="/atendimentos/historico")state.rotation=false;
      if(route.startsWith("/atendimentos/nova-chegada")||route.startsWith("/atendimentos/historico/agendar/")){
        state.arrivalSearch="";state.arrivalSelectedId="";
        if(route.startsWith("/atendimentos/historico/agendar/"))state.arrivalSelectedId=route.split("/")[5]||"";
      }
      state.currentRoute=route;
    }
    if(!state.loaded&&!state.loading)queueMicrotask(load);
    if(!state.loaded)return nav(tabs)+'<div class="panel attendance-placeholder">Carregando dados protegidos de Atendimentos…</div>';
    if(state.error)return nav(tabs)+info();
    if(!state.access)return nav(tabs)+alertBox("Este usuário não possui autorização para acessar os dados de Atendimentos. Solicite liberação à administração.");
    let inner;
    if(route==="/atendimentos/novo-paciente"||route==="/atendimentos/novo-trabalhador")inner=patientForm();
    else if(/^\/atendimentos\/novo-paciente\/\d{4}-\d{2}-\d{2}$/.test(route))inner=patientForm(null,route.split("/")[3]);
    else if(route.startsWith("/atendimentos/editar-paciente/"))inner=patientForm(person(route.split("/")[3]));
    else if(route.startsWith("/atendimentos/historico/agendar/"))inner=arrivalForm(route.split("/")[4]);
    else if(route.startsWith("/atendimentos/nova-chegada/")){
      const booking=state.bookings.find(b=>b.id===route.split("/")[3]&&b.service_date===currentDay());
      inner=booking?arrivalForm("",booking):alertBox("Agendamento indisponível para hoje.");
    }else if(route==="/atendimentos/nova-chegada")inner=arrivalForm();
    else if(route.startsWith("/atendimentos/editar-atendimento/"))inner=editVisitForm(route.split("/")[3]);
    else if(route.startsWith("/atendimentos/paciente/"))inner=patientDetail(route);
    else if(route==="/atendimentos/pacientes")inner=patientsPage();
    else if(route==="/atendimentos/guias")inner=guidesPage();
    else if(route==="/atendimentos/equipes")inner=teamPage();
    else if(route==="/atendimentos/autorizacoes")inner=queuePage(); // Rota legada, sem aba de autorizações.
    else if(route==="/atendimentos/expediente"||route==="/atendimentos/historico")inner=shiftPage();
    else inner=queuePage();
    const priorityBanner='<aside class="note" aria-label="Escala de prioridade por Guia"><strong>Escala de prioridade por Guia</strong> · Prioritários › Doadores de sangue › Atendimento geral'+
      '<details><summary>Ver critérios</summary><p>Têm prioridade pessoas com 60 anos completos ou mais (homens e mulheres), pessoas autistas, pessoas com deficiência, gestantes, lactantes, pessoas com criança de colo, pessoas com obesidade ou mobilidade reduzida.</p>'+
      '<p>Entre as pessoas idosas, maiores de 80 anos têm preferência especial. A pessoa com criança de colo pode ser pai, mãe ou outro responsável. Acompanhantes e atendentes pessoais são atendidos junto com a pessoa prioritária que auxiliam.</p>'+
      '<p>O doador apresenta comprovante de doação válido por 120 dias. Se também pertencer ao primeiro grupo, vale a prioridade desse grupo. Em condições equivalentes, siga a ordem de chegada ao mesmo Guia.</p>'+
      '<p>Suspeita de urgência ou emergência médica exige acolhimento imediato. Em caso de dor forte no peito, dificuldade para respirar, convulsão ou perda de consciência, ligue 192 e siga a orientação da central.</p></details><strong>Emergência médica? SAMU 192.</strong></aside>';
    const previewNotice=route==="/atendimentos/fila"?priorityBanner:'<div class="note" role="status"><strong>Atendimentos Barquinha.</strong> Fichas por Guia: 01, 02… e prioritárias P01, P02…. Por enquanto, não há fluxo de autorizações para chegadas ou modalidades. As chegadas exigem expediente iniciado e não encerrado.</div>';
    return nav(tabs)+previewNotice+(shiftForDay()?.is_test?alertBox("Expediente de teste em andamento ou encerrado nesta data."):"")+info()+inner;
  }
  function deferred(title,detail){return '<section class="intro"><div class="eyebrow">EM PREPARAÇÃO</div><h1>'+esc(title)+'</h1><p>'+esc(detail)+'</p></section>';}
  function title(t,description){return '<section class="intro"><div class="eyebrow">ATENDIMENTOS BARQUINHA</div><h1>'+esc(t)+'</h1><p>'+esc(description)+'</p></section>';}
  function queuePage(){
    queueMicrotask(observePatientPhotos);
    const day=currentDay(),today=liveVisits().filter(v=>v.service_date===day);
    const pending=today.filter(v=>!CLOSED.has(v.status));
    const completed=today.filter(v=>CLOSED.has(v.status));
    const needle=normalize(state.queueSearch);
    const matches=needle?today.filter(v=>normalize(person(v.patient_id)?.nome||"").includes(needle)):today;
    // Guias inativos com atendimentos hoje continuam visíveis.
    const available=state.guides.filter(g=>g.ativo||today.some(v=>v.guide_id===g.id));
    const selected=available.filter(g=>(state.filter==="todos"||g.id===state.filter)&&
      (!needle||matches.some(v=>v.guide_id===g.id)));
    const triageVisits=matches.filter(v=>!v.guide_id).sort((a,b)=>a.ordem-b.ordem);
    const showTriage=(state.filter==="todos"||state.filter==="triagem")&&
      (!needle||triageVisits.length>0);
    const filter='<option value="todos">Todos os Guias e Triagem</option>'+
      '<option value="triagem"'+(state.filter==="triagem"?' selected':'')+'>Triagem — sem Guia</option>'+available.map(g=>
      '<option value="'+esc(g.id)+'"'+(g.id===state.filter?' selected':'')+'>'+esc(g.nome)+'</option>').join("");
    const locked=isClosed()||!isShiftStarted();
    const triageBody=triageVisits.map(v=>{
      const p=person(v.patient_id);if(!p)return "";
      const priority=v.prioridade!=="Normal";
      const guideOptions=state.guides.filter(g=>g.ativo).map(g=>
        '<option value="'+esc(g.id)+'">'+esc(g.nome)+'</option>').join("");
      return '<div class="queue-card queue-triage-card'+(priority?' queue-card-priority':'')+'">'+
        '<div class="patient-photo-row">'+patientThumbnail(p)+'<button type="button" class="queue-card-open" data-go="/atendimentos/paciente/'+esc(p.id)+'/'+esc(v.id)+
        '"><span class="queue-inner"><strong class="ticket triage-ticket">Chegada '+v.ordem+
        '</strong><span class="queue-details"><strong>'+esc(p.nome)+'</strong><small>'+
        esc(v.prioridade)+' · Aguardando Guia</small></span></span></button></div>'+
        '<div class="queue-status-line"><span class="queue-priority-flag'+(priority?' is-priority':'')+'">'+
        (priority?'PRIORITÁRIO':'TRIAGEM')+'</span>'+
        '<label class="triage-route-label">Encaminhar para o Guia'+
        '<select class="queue-inline-status" data-live-route-triage="'+esc(v.id)+'"'+
        (!canWrite()||locked?' disabled':'')+'>'+
        '<option value="">Selecionar Guia…</option>'+guideOptions+'</select></label><span title="Tempo desde a chegada" data-live-visit-timer="'+esc(v.id)+'">'+durationLabel(elapsed(v))+'</span></div></div>';
    }).join("");
    const triageColumn=showTriage?'<section class="queue-guide-column queue-triage-column">'+
      '<div class="queue-guide-header"><div class="queue-guide-info"><span class="guide-dot"></span>'+
      '<h3>Triagem</h3></div><span class="pill amber">'+triageVisits.length+' aguardando Guia</span></div>'+
      '<div class="queue-guide-body">'+(triageBody||'<div class="queue-empty">Nenhum paciente na Triagem.</div>')+
      '</div><div class="queue-guide-total">Em Triagem: <strong>'+triageVisits.length+'</strong></div></section>':"";
    const housePatients=new Set(state.patients.filter(p=>p.cadastro_modalidade==="trabalhador").map(p=>p.id));
    const isHouse=v=>v.modalidade==="trabalhador"||housePatients.has(v.patient_id);
    const callGroup=v=>isHouse(v)?2:v.modalidade==="distancia"?1:0;
    const stage=v=>CLOSED.has(v.status)?2:v.status==="Aguardando"?1:0;
    const columns=triageColumn+selected.map(g=>{
      const visits=matches.filter(v=>v.guide_id===g.id).sort((a,b)=>
        stage(a)-stage(b)||callGroup(a)-callGroup(b)||
        Number(b.ficha_tipo==="P")-Number(a.ficha_tipo==="P")||
        (a.ficha_numero||a.ordem)-(b.ficha_numero||b.ordem)||a.ordem-b.ordem);
      const body=visits.map(v=>{
        const p=person(v.patient_id);if(!p)return "";
        const priority=v.ficha_tipo==="P";
        return '<div class="queue-card'+(isHouse(v)?' queue-house-worker':'')+(priority?' queue-card-priority':'')+(CLOSED.has(v.status)?' queue-card-finished':'')+'">'+
          '<div class="patient-photo-row">'+patientThumbnail(p)+'<button type="button" class="queue-card-open" data-go="/atendimentos/paciente/'+esc(p.id)+'/'+esc(v.id)+
          '" aria-label="Abrir ficha de '+esc(p.nome)+'"><span class="queue-row"><span class="guide-rail" style="background:'+esc(g.cor)+
          '"></span><span class="queue-inner"><strong class="ticket'+(priority?' priority-ticket':'')+'">'+officialTicket(v)+
          '</strong><span class="queue-details"><strong>'+esc(p.nome)+'</strong><small>'+
          esc(v.prioridade)+' · '+(isHouse(v)?'Trabalhador da Casa':esc(MODES.find(m=>m[0]===v.modalidade)?.[1]||v.modalidade))+
          '</small></span><span class="chevron" aria-hidden="true">›</span></span></span></button></div>'+
          '<div class="queue-status-line"><span class="queue-priority-flag'+(priority?' is-priority':'')+'">'+
          (priority?'PRIORITÁRIO':'NORMAL')+'</span>'+
          '<select class="queue-inline-status" data-live-status="'+esc(v.id)+'" aria-label="Situação de '+esc(p.nome)+'"'+
          (!canChangeStatus()||locked?' disabled':'')+'>'+
          STATUSES.map(st=>'<option value="'+st+'"'+(v.status===st?' selected':'')+'>'+st+'</option>').join('')+
          (v.status==="Cancelado"?'<option value="Cancelado" selected>Cancelado (histórico)</option>':'')+
          '</select><span class="attendance-live-duration" title="Tempo desde a chegada" data-live-visit-timer="'+esc(v.id)+'">'+
          durationLabel(elapsed(v))+'</span>'+
          (canWrite()?'<button type="button" class="attendance-visit-edit-inline" data-go="/atendimentos/editar-atendimento/'+
            esc(v.id)+'"'+(locked?' disabled':'')+'>Editar</button>':'')+
          '</div></div>';
      }).join("");
      return '<section class="queue-guide-column"><div class="queue-guide-header" style="border-top-color:'+esc(g.cor)+
        '"><div class="queue-guide-info"><span class="guide-dot" style="background:'+esc(g.cor)+'"></span><h3 title="Guia '+esc(g.nome)+'">Guia '+esc(g.nome)+'</h3></div>'+
        '<span class="pill blue">'+visits.length+' registrado(s)</span></div><div class="queue-guide-body">'+
        (body||'<div class="queue-empty">Nenhum atendimento registrado hoje.</div>')+'</div>'+
        '<div class="queue-guide-total">Total do Guia: <strong>'+visits.length+'</strong></div></section>';
    }).join("");
    const visibleCount=selected.length+(showTriage?1:0);
    const session=shiftForDay(day);
    const startStop=canWrite()?isClosed()?'<span class="pill green">Atendimentos encerrados</span>'+
      (canReopenShift()?'<button class="button secondary" type="button" data-live-reopen-day>↺ Reabrir atendimentos de hoje</button>':""):
      isShiftStarted()?'<button class="button danger" type="button" data-live-close-day>■ Finalizar Atendimentos</button>':
      '<button class="button" type="button" data-live-start-day>▶ Iniciar Atendimentos</button>'+(canManualExclude()?'<button class="button ghost" data-live-start-test>Abrir expediente de teste</button>':""):"";
    const sessionTime=session?'<span class="attendance-live-shift-timer" data-live-shift-timer="'+
      esc(session.started_at)+'" data-finished="'+esc(session.finished_at||"")+'">'+
      durationLabel(Math.floor(((session.finished_at?Date.parse(session.finished_at):Date.now())-
        Date.parse(session.started_at))/1000))+'</span>':'<span class="attendance-live-shift-timer">00:00:00</span>';
    const buttons=canWrite()?'<button class="button" type="button" data-go="/atendimentos/nova-chegada"'+
      (locked?' disabled':'')+'>＋ Registrar chegada</button>'+
      '<button class="button secondary" type="button" data-go="/atendimentos/novo-paciente">＋ Cadastrar paciente</button>':"";
    return title("Fila Geral — Atendimento do Dia","Fichas por Guia de "+fmtDay(day)+
      " · Prioritárias P01, P02… e normais 01, 02…, em listas independentes.")+
      (isClosed()?'<div class="note">Expediente encerrado. O relatório está disponível em Histórico de Atendimentos.</div>':
      !isShiftStarted()?'<div class="note warn">A recepção deve iniciar os atendimentos para liberar novas chegadas.</div>':"")+
      '<div class="metrics"><div class="metric"><strong>'+pending.length+'</strong><span>Em andamento</span></div>'+
      '<div class="metric"><strong>'+completed.length+'</strong><span>Finalizados hoje</span></div>'+
      '<div class="metric"><strong>'+today.length+'</strong><span>Total de atendimentos hoje</span></div></div>'+
      '<div class="attendance-shift-main-controls">'+startStop+
        '<div class="attendance-main-clock">Tempo de expediente: <strong>'+sessionTime+'</strong></div></div>'+
      '<div class="filters"><div class="queue-actions"><h3>Fila Geral por Guia e Triagem</h3>'+buttons+
      '<button type="button" class="button ghost" data-live-refresh>↻ Atualizar</button></div>'+
      '<label>Visualizar <select id="live-guide-filter">'+filter+'</select></label>'+
      '<label class="attendance-queue-search">Pesquisar paciente na fila'+
      '<input id="live-queue-search" type="search" value="'+esc(state.queueSearch)+
      '" placeholder="Digite o nome do paciente" autocomplete="off" aria-label="Pesquisar paciente nos atendimentos de hoje">'+
      '</label></div>'+
      (needle?'<p class="queue-search-feedback" role="status">'+
      matches.filter(v=>state.filter==="todos"||state.filter==="triagem"&&!v.guide_id||v.guide_id===state.filter).length+
      ' atendimento(s) encontrado(s) para "'+esc(state.queueSearch)+'".</p>':'')+
      (!state.guides.length?alertBox("Nenhum Guia cadastrado. Abra a aba Guias para começar."):"")+
      (needle&&!visibleCount?'<div class="note">Nenhum paciente encontrado na fila de hoje com esse nome.</div>':"")+
      '<p class="queue-hint">'+(visibleCount>=7?"Use a rolagem horizontal para ver as demais colunas.":"Até seis colunas são exibidas juntas, incluindo a Triagem.")+
      ' Pacientes continuam visíveis independentemente do status; saem somente da fila diária quando muda a data.</p>'+
      '<div class="queue-board-scroll" role="region" tabindex="0" aria-label="Filas de atendimentos por Guia">'+
      '<div class="queue-board'+(visibleCount===1?" single":"")+(visibleCount>=7?" is-scroll":"")+
      '" data-guide-count="'+visibleCount+'" style="--guide-count:'+Math.max(visibleCount,1)+'">'+columns+'</div></div>';
  }
  function patientForm(patient=null,bookingDay=""){
    if(!canWrite())return alertBox("Sua função não permite cadastrar ou editar pacientes.");
    const p=patient||{cadastro_modalidade:state.currentRoute==="/atendimentos/novo-trabalhador"?"trabalhador":"presencial"},edit=!!patient;
    const optionValue=(name,value)=>' value="'+esc(value||"")+'"';
    return '<button class="breadcrumb" type="button" data-go="'+(bookingDay?'/atendimentos/historico/agendar/'+esc(bookingDay):(edit?'/atendimentos/paciente/'+esc(p.id):'/atendimentos/pacientes'))+
      '">← Voltar</button>'+
      title(edit?"Editar paciente":"Cadastrar paciente","Guia sugerido nas próximas chegadas. Cadastro à distância permite nome e endereço sem exigir CPF ou nascimento.")+
      '<form id="live-patient-form" data-booking-day="'+esc(bookingDay)+'" data-edit-id="'+esc(p.id||"")+'" class="panel attendance-form">'+
      '<div class="patient-fields">'+
      '<label>Modalidade de cadastro *<select name="cadastro_modalidade" id="live-patient-mode">'+
      MODES.map(m=>'<option value="'+m[0]+'"'+((p.cadastro_modalidade||"presencial")===m[0]?' selected':'')+'>'+m[1]+'</option>').join("")+'</select></label>'+
      '<label>Nome completo *<input name="nome" type="text" required maxlength="160" autocomplete="name"'+optionValue("nome",p.nome)+'></label>'+
      '<label>Data de nascimento <input name="nascimento" id="live-patient-birth" type="date" max="'+currentDay()+'"'+
      (p.cadastro_modalidade!=="distancia"?' required':'')+optionValue("nascimento",p.nascimento)+'><small>Para pacientes à distância, pode ficar em branco.</small></label>'+
      '<label>Idade calculada automaticamente <output id="live-patient-age" aria-live="polite">'+
      (ageYears(p.nascimento)===null?"Não informada":ageYears(p.nascimento)+" anos"+(agePriority(p.nascimento)?" · Prioridade: IDOSO":""))+
      '</output></label>'+
      (edit?'<div class="attendance-patient-last-date"><span>Último atendimento registrado</span>'+
        '<strong>'+fmtDay(lastAttendanceDate(p.id))+'</strong></div>':"")+
      '<label>Telefone<input name="telefone" type="tel" data-contact-mask="telefone" placeholder="(85) 98765-4321" maxlength="44"'+optionValue("telefone",formatPhone(p.telefone))+'></label>'+
      '<label>CPF<input name="cpf" data-contact-mask="cpf" placeholder="123.456.789-00" type="text" maxlength="14" inputmode="numeric" autocomplete="off"'+optionValue("cpf",formatCpf(p.cpf))+'></label>'+
      '<label>Prioridade cadastrada<select name="prioridade_cadastro"><option value="">Automática (idade e histórico)</option>'+priorityOptions(p.prioridade_cadastro||"")+'</select></label>'+customPriority(p.prioridade_cadastro)+
      '<label>Guia principal <select name="guide_id">'+selectGuide(p.guide_id||"","Selecione o Guia")+'</select></label>'+
      '<label class="patient-address-field">Endereço do paciente'+
      '<textarea name="endereco" id="live-patient-address" maxlength="900" rows="3"'+
      (p.cadastro_modalidade==="distancia"?' required':'')+' placeholder="Rua, número, bairro, cidade, referência…">'+esc(p.endereco||"")+'</textarea>'+
      '<small>Obrigatório para cadastro à distância.</small></label>'+
      '<label>Fotografia<input type="file" name="foto" accept="image/jpeg,image/png,image/webp" capture="environment">'+
      '<small>JPG/PNG/WebP, compactada para armazenamento privado.</small>'+
      (edit&&p.foto_path?'<button type="button" class="button danger attendance-remove-photo" data-live-remove-photo="'+
        esc(p.id)+'">Remover fotografia atual</button>':'')+'</label>'+
      '<div class="webcam-controls"><button type="button" class="button ghost" data-live-camera-start>📷 Abrir webcam</button>'+
      '<button type="button" class="button ghost" data-live-camera-capture hidden>Capturar foto</button>'+
      '<button type="button" class="button ghost" data-live-camera-stop hidden>Fechar câmera</button>'+
      '<video id="live-webcam" autoplay muted playsinline hidden aria-label="Visualização da webcam"></video>'+
      '<div id="live-camera-preview" aria-live="polite"></div></div></div>'+
      '<div class="attendance-form-error" role="alert" hidden></div><div class="patient-form-actions">'+
      '<button type="button" class="button ghost" data-go="'+(bookingDay?'/atendimentos/historico/agendar/'+esc(bookingDay):(edit?'/atendimentos/paciente/'+esc(p.id):'/atendimentos/pacientes'))+'">Cancelar</button>'+
      '<button type="submit" class="button">'+(edit?"Salvar alterações":"Salvar paciente")+'</button></div></form>';
  }
  const searchArrivalPatients=(query,people=state.patients)=>{
    const normalized=normalize(query),digits=cpfDigits(query);
    if(!normalized&&!digits)return [];
    return people
      .map(p=>{
        const name=normalize(p.nome),cpf=cpfDigits(p.cpf);
        const score=name===normalized?0:name.startsWith(normalized)?1:
          digits.length>=3&&cpf.startsWith(digits)?2:
          name.includes(normalized)?3:
          digits.length>=3&&cpf.includes(digits)?4:99;
        return {p,score};
      }).filter(x=>x.score<99).sort((a,b)=>a.score-b.score||
        a.p.nome.localeCompare(b.p.nome,"pt-BR"))
      .slice(0,12).map(x=>x.p);
  };
  const arrivalSuggestItem=p=>'<button type="button" role="option" class="attendance-arrival-option" '+
    'data-live-patient-pick="'+esc(p.id)+'">'+esc(p.nome)+'</button>';
  function arrivalForm(day="",booking=null){
    if(day&&(day<currentDay()||!state.calendar.some(d=>d.service_date===day)))return alertBox("Selecione uma data programada.");
    const pre=booking?person(booking.patient_id):day?person(state.arrivalSelectedId):null;
    if(pre){state.arrivalSelectedId=pre.id;state.arrivalSearch=pre.nome;}
    const chosenGuide=booking?.guide_id??(pre?suggestedGuide(pre,lastVisitsByPatient().get(pre.id)):"");
    const chosenPriority=booking?.prioridade||(pre?patientPriority(pre,lastVisitsByPatient().get(pre.id)):"Normal");
    const back=day||booking?"/atendimentos/historico":"/atendimentos/fila";
    if(!canWrite())return alertBox("Sua função não permite registrar chegadas.");
    const options=!pre&&state.arrivalSearch?searchArrivalPatients(state.arrivalSearch):[];
    const guides=state.guides.filter(g=>g.ativo).map(g=>
      '<option value="'+esc(g.id)+'"'+(g.id===chosenGuide?' selected':'')+'>'+esc(g.nome)+'</option>').join("");
    if(pre)queueMicrotask(observePatientPhotos);
    const locked=!day&&(!isShiftStarted()||isClosed());
    return '<button class="breadcrumb" type="button" data-go="'+back+'">← Voltar</button>'+
      title(day?"Agendar paciente · "+fmtDay(day):"Registrar chegada","Pesquise pelo nome ou CPF. As sugestões mostram somente o nome; o Guia e a prioridade são sugeridos ao selecionar.")+
      (day?'<button type="button" class="button secondary" data-go="/atendimentos/novo-paciente/'+esc(day)+'">Cadastrar novo paciente</button>':'')+
      (!day&&!isShiftStarted()?alertBox("Inicie os atendimentos na Fila Geral antes de registrar chegadas."):'')+
      (!day&&isClosed()?alertBox("O expediente de hoje foi encerrado. Novas chegadas estão bloqueadas."):'')+
      (!state.patients.length?alertBox("Cadastre ao menos um paciente antes de registrar uma chegada."):"")+
      '<form id="live-arrival-form" data-day="'+esc(day)+'" data-booking="'+esc(booking?.id)+'" class="panel attendance-form"><div class="patient-fields">'+
      '<label class="attendance-arrival-search-label">Paciente *'+
      '<input type="search" name="patient_name" id="live-arrival-patient-search"'+
      ' value="'+esc(state.arrivalSelectedId?person(state.arrivalSelectedId)?.nome||"":state.arrivalSearch)+'"'+
      ' '+(booking?'readonly ':'')+'placeholder="Digite nome ou CPF…" autocomplete="off" aria-autocomplete="list"'+
      ' aria-controls="live-arrival-suggestions" aria-expanded="'+(options.length?"true":"false")+'">'+
      '<input type="hidden" name="patient_id" id="live-arrival-selected-id" value="'+esc(state.arrivalSelectedId)+'">'+
      '<div class="attendance-arrival-suggestions" id="live-arrival-suggestions" role="listbox"'+
      (options.length?'':' hidden')+'>'+options.map(arrivalSuggestItem).join("")+'</div>'+
      '<small>Digite parte do nome ou do CPF, depois selecione a sugestão.</small></label>'+
      '<div id="arrival-photo">'+arrivalPhoto(person(state.arrivalSelectedId))+'</div>'+
      '<label>Guia / Triagem<select name="guide_id" id="live-arrival-guide">'+
      '<option value="">Triagem — primeiro atendimento sem Guia</option>'+guides+
      '</select><small>É possível alterar o Guia sugerido antes de registrar a chegada.</small></label>'+
      '<label>Modalidade *<select name="modalidade" id="live-arrival-mode">'+
      MODES.map(m=>'<option value="'+m[0]+'"'+(m[0]===(booking?.modalidade||pre?.cadastro_modalidade)?' selected':'')+'>'+m[1]+'</option>').join("")+'</select>'+
      '<small>Presencial, à distância ou trabalhador da casa.</small></label>'+
      '<label>Prioridade *<select name="prioridade" id="live-arrival-priority">'+priorityOptions(chosenPriority)+'</select>'+
      '<small id="live-arrival-age-hint">A prioridade Idoso é sugerida a partir de 60 anos completos, mas pode ser alterada.</small></label>'+customPriority(chosenPriority)+
      '</div><div class="attendance-form-error" role="alert" hidden></div><div class="patient-form-actions">'+
      '<button class="button ghost" type="button" data-go="'+back+'">Cancelar</button>'+
      '<button class="button" type="submit"'+(locked||!state.patients.length?' disabled':'')+
      '>'+ (day?'Revisar agendamento':'Registrar chegada')+'</button></div></form>';
  }
  function editVisitForm(visitId){
    if(!canWrite())return alertBox("Somente a recepção pode corrigir registros de chegada.");
    const v=state.visits.find(x=>x.id===visitId);
    if(!v)return alertBox("Registro de atendimento não encontrado.");
    const editable=v.service_date===currentDay()&&!isClosed()&&isShiftStarted()&&!v.excluded_at;
    const patients=state.patients.map(p=>
      '<option value="'+esc(p.id)+'"'+(p.id===v.patient_id?' selected':'')+'>'+esc(p.nome)+'</option>').join("");
    const guides=state.guides.filter(g=>g.ativo||g.id===v.guide_id).map(g=>
      '<option value="'+esc(g.id)+'"'+(g.id===v.guide_id?' selected':'')+'>'+esc(g.nome)+'</option>').join("");
    const options=MODES.map(m=>
      '<option value="'+m[0]+'"'+(v.modalidade===m[0]?' selected':'')+'>'+m[1]+'</option>').join("");
    return '<button type="button" class="breadcrumb" data-go="/atendimentos/paciente/'+
      esc(v.patient_id)+'/'+esc(v.id)+'">← Voltar à ficha</button>'+
      title("Editar registro de atendimento","Corrija o paciente, Guia, modalidade, prioridade ou situação. A Ordem Global de Chegada é preservada.")+
      (editable?'':'<div class="note warn">Atendimento anterior, encerrado ou excluído: alterações bloqueadas para proteger o histórico.</div>')+
      '<form id="live-visit-edit-form" data-visit-id="'+esc(v.id)+'" class="panel attendance-form">'+
      '<div class="patient-fields">'+
      '<label>Paciente<select name="patient_id" required'+(editable?'':' disabled')+'>'+patients+'</select></label>'+
      '<label>Guia<select name="guide_id"'+(editable?'':' disabled')+'>'+
      '<option value="">Triagem — sem Guia</option>'+guides+'</select></label>'+
      '<label>Modalidade<select name="modalidade" required'+(editable?'':' disabled')+'>'+options+'</select></label>'+
      '<label>Prioridade<select name="prioridade" required'+(editable?'':' disabled')+'>'+
      priorityOptions(v.prioridade)+'</select></label>'+customPriority(v.prioridade)+
      '<label>Situação<select name="status" required'+(editable?'':' disabled')+'>'+
      STATUSES.map(x=>'<option value="'+x+'"'+(x===v.status?' selected':'')+'>'+x+'</option>').join("")+
      '</select></label>'+
      '<label>Ficha existente<output>'+officialTicket(v)+'</output></label>'+
      '<label>Ordem Global de Chegada<output>'+esc(v.ordem)+'</output></label>'+
      '<label>Tempo de atendimento desde a chegada<output>'+durationLabel(elapsed(v))+'</output></label>'+stages(v)+
      '</div><div class="attendance-form-error" role="alert" hidden></div>'+
      '<div class="patient-form-actions"><button type="button" class="button ghost" data-go="/atendimentos/paciente/'+
      esc(v.patient_id)+'/'+esc(v.id)+'">Voltar</button>'+
      (editable?'<button type="submit" class="button">Salvar correções</button>':'')+
      (canManualExclude()&&!v.excluded_at?'<button type="button" class="button danger" data-live-developer-exclude="'+esc(v.id)+'">Excluir atendimento</button>':'')+
      '</div><p class="attendance-audit-notice">Exclusões não apagam a auditoria: ficam registradas com motivo, usuário e horário.</p></form>';
  }
  function patientsPage(){
    queueMicrotask(observePatientPhotos);
    const workers=state.patientTab==="trabalhadores";
    const list=state.patients.filter(p=>(p.cadastro_modalidade==="trabalhador")===workers);
    const tabs='<nav class="module-tabs" aria-label="Categorias de pacientes">'+[["visitantes","Visitantes"],["trabalhadores","Trabalhadores da Casa"]].map(([key,label])=>
      '<button class="tab '+(state.patientTab===key?'active':'')+'" data-patient-tab="'+key+'">'+label+'</button>').join("")+'</nav>';
    const results=list.filter(p=>String(p.nome||"").toLocaleLowerCase("pt-BR").includes(state.search.toLocaleLowerCase("pt-BR")));
    const latest=lastVisitsByPatient(),groups=new Map();
    for(const p of results){
      const last=latest.get(p.id),group=p.guide_id||last?.guide_id||"";
      if(!groups.has(group))groups.set(group,[]);
      groups.get(group).push('<div class="patient-photo-row'+(workers?' house-worker-row':'')+'">'+patientThumbnail(p)+'<button type="button" class="list-item attendance-patient-row" data-go="/atendimentos/paciente/'+esc(p.id)+'"><div><strong>'+esc(p.nome)+'</strong><small>'+
        (last?'Último atendimento: '+fmtDay(last.service_date)+' · '+esc(guideNameAtVisit(last)):'Sem atendimento registrado')+
        '</small><small>Prioridade: '+esc(patientPriority(p,last))+'</small></div></button></div>');
    }
    const columns=[...state.guides.map(g=>g.id),""].filter(id=>groups.has(id)).map(id=>
      '<section class="panel"><h3>'+esc(guide(id)?.nome||"Sem Guia definido")+'</h3>'+groups.get(id).join("")+'</section>');
    return tabs+title(workers?"Trabalhadores da Casa":"Visitantes",workers?"Banco de Trabalhadores da Casa. Selecione uma pessoa para consultar ou editar o cadastro.":"Selecione um visitante para consultar ou editar o cadastro.")+
      '<div class="attendance-patients-summary" role="status"><strong>'+list.length+
      '</strong><span>pacientes cadastrados</span>'+
      (results.length===list.length?'':'<small>'+results.length+' encontrados na pesquisa</small>')+'</div>'+
      '<div class="filters"><label>Buscar paciente <input id="live-patient-search" value="'+esc(state.search)+'" placeholder="Nome do paciente" autocomplete="off"></label>'+
      (canWrite()?'<button class="button" data-go="/atendimentos/'+(workers?"novo-trabalhador":"novo-paciente")+'">＋ Cadastrar '+(workers?"trabalhador":"paciente")+'</button>':"")+'</div>'+
      '<div class="patient-guide-columns">'+(columns.join("")||'<p>Nenhum paciente encontrado.</p>')+'</div>';
  }
  function guidesPage(){
    const editing=state.guides.find(g=>g.id===state.guideEditingId);
    const selectedChief=editing?.chefe_conga_staff_id||"";
    const form=canWrite()?'<form id="live-guide-form" data-guide-id="'+esc(editing?.id||"")+
      '" class="panel attendance-guide-form">'+
      '<label>Nome do Guia <input name="nome" maxlength="120" required placeholder="Nome do Guia" value="'+
      esc(editing?.nome||"")+'"></label>'+
      '<label>Especialidade (opcional)<input name="especialidade" maxlength="180" value="'+esc(editing?.especialidade)+'"></label>'+
      '<label>Cor da coluna <input name="cor" type="color" value="'+esc(editing?.cor||"#467C9C")+'"></label>'+
      '<label>Pesquisar trabalhador<input type="search" data-chief-search autocomplete="off" placeholder="Digite nome ou CPF…" value="'+esc(staffMember(selectedChief)?.nome)+'">'+
      '<input type="hidden" name="chefe_conga_staff_id" value="'+esc(selectedChief)+'"><span data-house-results></span></label>'+
      '<label>Função junto ao Guia<select name="funcao_vinculo" required>'+guideRoles.map(([key,label])=>'<option value="'+key+'"'+
        (key===(editing?.funcao_vinculo||"chefe_conga")?' selected':'')+'>'+label+'</option>').join("")+'</select></label>'+
      '<label class="attendance-guide-active"><input name="ativo" type="checkbox"'+
      (!editing||editing.ativo?' checked':'')+'> Guia ativo</label>'+
      '<button type="submit" class="button">'+(editing?'Salvar alterações':'＋ Cadastrar Guia')+'</button>'+
      (editing?'<button type="button" class="button ghost" data-live-guide-cancel>Cancelar edição</button>':'')+
      '<div class="attendance-form-error" role="alert" hidden></div></form>':"";
    const rows=state.guides.map(g=>{
      return '<section class="attendance-guide-group"><div class="list-item attendance-guide-row"><div>'+
        '<strong><span class="guide-dot" style="background:'+esc(g.cor)+'"></span> '+esc(g.nome)+'</strong>'+
        '<small>'+(g.ativo?'Ativo':'Inativo')+' · '+esc(guideRoleName(g))+': '+
        esc(chiefForGuide(g)?.nome||"Não definido")+'</small></div>'+
        (canWrite()?'<div class="attendance-guide-buttons"><button type="button" class="button ghost"'+
          ' data-live-guide-edit="'+esc(g.id)+'">Editar Guia</button></div>':'')+'</div>'+
        (g.especialidade?'<p>Especialidade: '+esc(g.especialidade)+'</p>':'')+subguideSection(g)+'</section>';
    }).join("");
    return title("Guias","Selecione um Trabalhador da Casa e a função que exercerá junto ao Guia.")+
      form+'<div class="attendance-guide-list">'+(rows||'<div class="note">Nenhum Guia cadastrado.</div>')+
      '</div>';
  }
  function subguideSection(g){
    const rows=state.subguides.filter(s=>s.guide_id===g.id);
    const editing=rows.find(s=>s.id===state.subguideEdit);
    return '<details'+(editing?' open':'')+'><summary>Demais Trabalhadores ('+rows.length+')</summary>'+
      rows.map(s=>'<p><strong>'+esc(s.nome)+'</strong>'+ (s.especialidade?' · '+esc(s.especialidade):'')+
        ' · Recebido pelo Trabalhador da Casa: '+esc(staffMember(s.staff_id)?.nome)+(canWrite()?' <button class="button ghost" data-edit-subguide="'+esc(s.id)+'">Editar</button>':'')+'</p>').join("")+
      (canWrite()?'<form data-subguide-parent="'+esc(g.id)+'" data-id="'+esc(editing?.id)+'" class="attendance-form">'+
        '<label>Nome do Trabalhador vinculado ao Guia<input required minlength="2" maxlength="120" name="nome" value="'+esc(editing?.nome)+'"></label>'+
        '<label>Especialidade (opcional)<input maxlength="180" name="especialidade" value="'+esc(editing?.especialidade)+'"></label>'+
        '<label>Trabalhador da Casa que o recebe<select required name="staff_id"><option value="">Selecione</option>'+
        staffOptions(editing?.staff_id||g.chefe_conga_staff_id)+'</select></label><button class="button">'+(editing?'Salvar alterações':'Cadastrar Trabalhador')+
        '</button><div class="attendance-form-error" role="alert" hidden></div></form>':'')+'</details>';
  }
  async function saveSubguide(form){
    if(!canWrite()||state.busy)return;
    const data=new FormData(form),id=form.dataset.id,values={nome:data.get("nome").trim(),
      especialidade:data.get("especialidade").trim()||null,staff_id:data.get("staff_id")};
    if(!staffMember(values.staff_id)?.ativo)return fail(form,"Selecione um trabalhador ativo.");
    state.busy=true;
    try{
      const table=client().from("barquinha_attendance_subguides");
      const result=id?await table.update(values).eq("id",id).select("id").single():
        await table.insert({...values,guide_id:form.dataset.subguideParent});
      if(result.error)throw result.error;
      state.subguideEdit=null;state.notice="Trabalhador salvo.";refresh();
    }catch(e){fail(form,e.code==="23505"?"Trabalhador já cadastrado para este Guia.":e.message);}
    finally{state.busy=false;}
  }
  function teamPage(){
    const date=state.teamDate||currentDay();
    const list=state.dayTeam.filter(t=>t.service_date===date);

    const editable=canEditTeam()&&date===currentDay()&&!isClosed();
    function roleSection(role,group=null){
      const label=TEAM_ROLES.find(r=>r[0]===role)[1];
      const rows=list.filter(x=>x.funcao===role&&(role==="guia"||x.guide_id===group));
      const choices=role==="guia"?selectGuide("","Selecione o Guia"):staffOptions();
      return '<section class="attendance-team-section"><h3>'+esc(label)+'</h3>'+rows.map(entry=>{
        const g=guide(entry.guide_id);
        return '<div class="attendance-team-entry"><span>'+esc(role==="guia"?g?.nome:staffMember(entry.staff_id)?.nome)+
          (role==="guia"&&date===currentDay()?' · '+esc(guideRoleName(g))+' vinculado ao Guia: '+esc(chiefForGuide(g)?.nome||"Não definido"):'')+'</span>'+
          (editable?'<button class="button ghost" data-live-team-remove="'+esc(entry.id)+'">Retirar</button>':'')+'</div>';
      }).join("")+(editable?'<form class="attendance-team-add" data-team-form="'+role+'" data-guide="'+esc(group||"")+'">'+
        '<label>'+esc(label)+'<select name="person_id" required><option value="">Selecione…</option>'+choices+'</select></label>'+
        '<button class="button secondary">Incluir</button><div class="attendance-form-error" hidden></div></form>':'')+'</section>';
    }
    const grouped=list.filter(t=>t.funcao==="guia").map(t=>'<section><h3>Guia '+esc(guide(t.guide_id)?.nome)+'</h3>'+
      ["doutrinador","assistente","aparelho"].map(role=>roleSection(role,t.guide_id)).join("")+'</section>').join("");
    const legacy=list.filter(t=>!t.guide_id&&["chefe_conga","aparelho","assistente","doutrinador"].includes(t.funcao));
    const roleRows=roleSection("guia")+grouped+'<section><h3>Equipe geral</h3>'+
      TEAM_ROLES.slice(4).map(([role])=>roleSection(role)).join("")+'</section>'+
      (legacy.length?'<section><h3>Escala anterior sem Guia registrado</h3>'+legacy.map(t=>'<p>'+esc(t.funcao)+' · '+esc(staffMember(t.staff_id)?.nome)+'</p>').join("")+'</section>':'');
    return title("Equipes do Dia","A composição é carregada ao iniciar cada expediente. Alterações na escala de hoje valem também para os próximos expedientes.")+
      '<div class="attendance-team-toolbar"><label>Data da escala<input type="date" id="live-team-date" '+
      'value="'+esc(date)+'"></label><div class="attendance-team-count"><strong>'+list.length+
      '</strong> integrantes/funções registrados nesta data</div></div>'+
      '<div class="attendance-team-grid">'+roleRows+'</div>';
  }

  function maskCpf(cpf){const x=String(cpf||"");return x.length===11?"***.***.***-"+x.slice(-2):"Não informado";}
  function patientDetail(route){
    const segments=route.split("/"),p=person(segments[3]);if(!p)return alertBox("Paciente não encontrado.")+
      '<button class="button" type="button" data-go="/atendimentos/pacientes">Voltar</button>';
    const selected=state.visits.find(v=>v.id===segments[4]&&v.patient_id===p.id);
    const visits=liveVisits().filter(v=>v.patient_id===p.id).sort((a,b)=>b.ordem-a.ordem);
    const allVisits=state.visits.filter(v=>v.patient_id===p.id).sort((a,b)=>b.service_date.localeCompare(a.service_date)||b.ordem-a.ordem);
    const developerPanel=canManualExclude()?'<section class="attendance-developer-panel">'+
      '<h3>Gestão manual de atendimentos — Desenvolvedor</h3>'+
      '<p>A exclusão mantém o histórico de auditoria e não apaga o cadastro do paciente.</p>'+
      (allVisits.map(v=>'<div class="attendance-developer-visit"><span>'+
        fmtDay(v.service_date)+' · '+esc(guide(v.guide_id)?.nome||"Triagem")+
        ' · '+officialTicket(v)+' · '+esc(v.status)+(v.excluded_at?' · Excluído':'')+'</span>'+
        (!v.excluded_at?'<button class="button danger" type="button" data-live-developer-exclude="'+
           esc(v.id)+'">Excluir atendimento</button>':'<span class="muted">Excluído da fila</span>')+
        '</div>').join("")||'<div class="note">Nenhum atendimento deste paciente.</div>')+'</section>':"";
    let details="";
    if(state.profileTab==="dados")details='<dl><div><dt>Modalidade</dt><dd>'+
      esc(MODES.find(m=>m[0]===p.cadastro_modalidade)?.[1]||"Presencial")+'</dd></div>'+
      '<div><dt>Nascimento</dt><dd>'+fmtDay(p.nascimento)+'</dd></div>'+
      '<div><dt>Idade</dt><dd>'+(ageYears(p.nascimento)===null?"Não informada":ageYears(p.nascimento)+" anos")+'</dd></div>'+
      '<div><dt>Último atendimento</dt><dd>'+fmtDay(lastAttendanceDate(p.id))+'</dd></div>'+
      '<div><dt>Telefone</dt><dd>'+esc(formatPhone(p.telefone)||"Não informado")+'</dd></div>'+
      '<div><dt>CPF</dt><dd>'+esc(maskCpf(p.cpf))+'</dd></div>'+
      '<div><dt>Guia associado</dt><dd>'+esc(guide(p.guide_id)?.nome||"Não definido")+'</dd></div>'+
      '<div><dt>Endereço</dt><dd>'+esc(p.endereco||"Não informado")+'</dd></div>'+
      '<div><dt>Atendimentos</dt><dd>'+visits.length+'</dd></div></dl>';
    if(state.profileTab==="historico")details='<div class="list-box">'+(visits.map(v=>{
      const g=guide(v.guide_id),changes=state.events.filter(e=>e.visit_id===v.id);
      return '<div class="attendance-history-entry"><strong>'+fmtDay(v.service_date)+' · Guia '+esc(g?.nome||"Não encontrado")+'</strong> '+
        pill(v.status)+'<div class="muted">Ficha '+officialTicket(v)+' · Chegada '+v.ordem+' · '+esc(v.prioridade)+'</div>'+
        '<div class="attendance-event-list">'+changes.map(e=>'<small>'+fmtTime(e.changed_at)+' · '+esc(e.previous_status||"Entrada")+' → '+esc(e.next_status)+'</small>').join("")+'</div></div>';
    }).join("")||'<div class="note">Este paciente ainda não possui atendimentos.</div>')+'</div>';
    if(state.profileTab==="materiais")details='<div class="note">O controle de materiais e devoluções será implementado em uma próxima etapa.</div>';
    const url=cachedPhoto(p.foto_path);
    if(p.foto_path&&!url&&!state.photoRequests.has(p.foto_path)&&!state.photoErrors.has(p.foto_path)){
      const user=state.userId;
      signedPhoto(p.foto_path).then(()=>{if(user===state.userId&&state.currentRoute===route)renderCallback();});
    }
    const img=url?'<img class="avatar patient-avatar" alt="Foto de '+esc(p.nome)+'" src="'+esc(url)+'">':
      '<div class="avatar patient-avatar attendance-avatar-fallback" aria-label="Sem fotografia">♙</div>';
    const current=selected?'<div class="attendance-current"><div class="guide-highlight"><i style="background:'+esc(guide(selected.guide_id)?.cor||"#b58b45")+'"></i>'+
      '<div><strong>Atendimento selecionado · '+esc(guide(selected.guide_id)?.nome?"Guia "+guide(selected.guide_id).nome:"Triagem — aguardando Guia")+'</strong>'+
      '<div class="muted">Ficha '+officialTicket(selected)+' · Chegada '+selected.ordem+' · '+fmtDay(selected.service_date)+' · '+esc(selected.prioridade)+'</div></div></div>'+
      stages(selected)+(selected.guide_id?'<div class="attendance-status-control"><label>Situação do atendimento <select data-live-status="'+esc(selected.id)+'">'+STATUSES.map(st=>
      '<option value="'+esc(st)+'"'+(selected.status===st?" selected":"")+'>'+esc(st)+'</option>').join("")+'</select></label>'+
      pill(selected.status)+'</div>':
        '<div class="note">Paciente na Triagem. Selecione um Guia pela Fila Geral para emitir sua ficha.</div>')+
      (canWrite()&&selected.service_date===currentDay()&&!isClosed()&&isShiftStarted()?
        '<button type="button" class="button ghost attendance-visit-detail-edit" data-go="/atendimentos/editar-atendimento/'+
          esc(selected.id)+'">Editar registro de atendimento</button>':'')+
      '</div>':"";
    return '<button class="breadcrumb" data-go="/atendimentos/pacientes">← Voltar aos pacientes</button>'+
      '<section class="profile"><div class="profile-header">'+img+'<div><h2>'+esc(p.nome)+'</h2>'+
      '<div class="muted">Ficha individual · dados protegidos</div></div></div>'+current+
      '<div class="module-tabs" role="group" aria-label="Seções da ficha">'+[["dados","Dados"],["historico","Histórico"],["materiais","Materiais"]].map(t=>
      '<button class="tab '+(state.profileTab===t[0]?"active":"")+'" data-live-tab="'+t[0]+'">'+t[1]+'</button>').join("")+'</div>'+details+
      (canWrite()?'<div class="attendance-detail-actions"><button class="button ghost" type="button" data-go="/atendimentos/editar-paciente/'+esc(p.id)+'">✎ Editar informações</button><button class="button" type="button" data-go="/atendimentos/nova-chegada">＋ Novo atendimento</button></div>':"")+
      developerPanel+'</section>';
  }

  function guideNameAtVisit(v){
    return !v.guide_id?"Triagem — sem Guia":v.guia_nome_registro||guide(v.guide_id)?.nome||"Guia não encontrado";
  }
  function historyMatches(){
    const needle=normalize(state.historyPatient);
    return (canManualExclude()&&state.historyIncludeExcluded?state.visits:liveVisits()).filter(v=>
      (!state.historyDate||v.service_date===state.historyDate)&&
      (state.historyGuide==="todos"||state.historyGuide==="triagem"&&!v.guide_id||v.guide_id===state.historyGuide)&&
      (!needle||normalize(person(v.patient_id)?.nome||"").includes(needle)));
  }
  function historySorted(visits){
    return visits.slice().sort((a,b)=>
      b.service_date.localeCompare(a.service_date)||
      guideNameAtVisit(a).localeCompare(guideNameAtVisit(b),"pt-BR")||
      (a.ficha_tipo==="P"?0:1)-(b.ficha_tipo==="P"?0:1)||
      (a.ficha_numero||a.ordem)-(b.ficha_numero||b.ordem));
  }
  function reportTable(visits,{official=false,caption=""}={}){
    const sorted=historySorted(visits);
    const groups=new Map();
    sorted.forEach(v=>{
      const key=JSON.stringify([v.service_date,v.guide_id,guideNameAtVisit(v)]);
      if(!groups.has(key))groups.set(key,{date:v.service_date,title:guideNameAtVisit(v),visits:[]});
      groups.get(key).visits.push(v);
    });
    const body=[...groups.values()].map(group=>
      group.visits.map(v=>'<tr><td>'+officialTicket(v)+'</td><td>'+
        esc(person(v.patient_id)?.nome||"Paciente não encontrado")+'</td><td>'+
        esc(guideNameAtVisit(v))+'</td><td>'+fmtDay(v.service_date)+'</td><td>'+
        esc(v.excluded_at?'Excluído':v.status)+'</td><td>'+durationLabel(durationSeconds(v))+'</td></tr>').join("")+
      '<tr class="attendance-report-subtotal"><td colspan="5">Total — Guia '+esc(group.title)+
      ' · '+fmtDay(group.date)+'</td><td>'+group.visits.length+'</td></tr>'
    ).join("");
    const empty=sorted.length?"":'<tr><td colspan="6">Nenhum atendimento encontrado.</td></tr>';
    const dates=[...new Set(sorted.map(v=>v.service_date))].sort().reverse();
    const period=dates.length===1?fmtDay(dates[0]):dates.length?fmtDay(dates.at(-1))+
      " a "+fmtDay(dates[0]):"Sem data selecionada";
    const heading=official?"Barquinha — Lista oficial de atendimentos":"Barquinha — Histórico de Atendimentos";
    const signDate=dates.length===1?fmtDay(dates[0]):"____/____/________";
    return '<section id="attendance-print-report" class="attendance-report">'+
      '<h2>'+heading+'</h2>'+
      '<p>Período consultado: <strong>'+esc(period)+'</strong>'+
      (caption?' · '+esc(caption):'')+'</p>'+
      (!official?'<p class="attendance-report-caveat">Extrato de consulta. Atendimentos de dias não encerrados ainda podem sofrer alterações.</p>':'')+
      '<table><thead><tr><th>Ordem de Atendimento</th><th>Nome Paciente</th><th>Guia</th>'+
      '<th>Data</th><th>Situação</th><th>Tempo de atendimento</th></tr></thead><tbody>'+
      body+empty+'<tr class="attendance-report-total"><td colspan="5">TOTAL GERAL DE ATENDIMENTOS</td>'+
      '<td>'+sorted.length+'</td></tr></tbody></table>'+
      '<p class="attendance-report-duration">Tempo total contabilizado: '+
      durationLabel(sorted.reduce((seconds,v)=>seconds+durationSeconds(v),0))+'</p>'+
      '<div class="attendance-report-signature"><div>____________________________________________</div>'+
      '<strong>Assinatura do(a) Recepcionista</strong><span>Data: '+signDate+'</span></div></section>';
  }
  function exportHistoryXlsx(){
    const visits=historySorted(historyMatches().filter(v=>!v.excluded_at));
    if(!visits.length)return;
    if(!window.BarquinhaAttendanceXlsx?.download){
      state.error="O exportador Excel não foi carregado. Atualize a página e tente novamente.";
      renderCallback();return;
    }
    const headers=["Data","Ficha","Paciente","Guia","Modalidade","Prioridade",
      "Situação","Duração HH:MM:SS","Ordem de chegada"];
    const groups=new Map();
    for(const v of visits){
      const key=v.service_date+"|"+v.guide_id;
      if(!groups.has(key))groups.set(key,[]);
      groups.get(key).push(v);
    }
    const rows=[];
    for(const group of groups.values()){
      for(const v of group){
        rows.push([fmtDay(v.service_date),officialTicket(v),person(v.patient_id)?.nome||"Paciente",
          guideNameAtVisit(v),MODES.find(m=>m[0]===v.modalidade)?.[1]||v.modalidade,
          v.prioridade,v.status,durationLabel(durationSeconds(v)),v.ordem]);
      }
      rows.push(["Subtotal do Guia",group.length,"","","","","",
        durationLabel(group.reduce((n,v)=>n+durationSeconds(v),0)),""]);
    }
    rows.push(["TOTAL GERAL",visits.length,"","","","","",
      durationLabel(visits.reduce((n,v)=>n+durationSeconds(v),0)),""]);
    const name="historico-atendimentos-"+(state.historyDate||currentDay())+".xlsx";
    try{
      window.BarquinhaAttendanceXlsx.download(headers,rows,name);
      state.notice="Planilha Excel gerada localmente com os filtros selecionados.";
      renderCallback();
    }catch(e){state.error="Falha ao gerar XLSX: "+(e.message||e);renderCallback();}
  }
  function rotationPage(){
    const f=state.rotationFilters;
    const events=[...state.teamHistory].sort((a,b)=>a.changed_at.localeCompare(b.changed_at)||a.id-b.id);
    const menu=(key,label,choices)=>'<label>'+label+'<select data-rotation-filter="'+key+'"><option value="">Todos</option>'+
      choices.map(([id,name])=>'<option value="'+esc(id)+'"'+(f[key]===id?' selected':'')+'>'+esc(name)+'</option>').join("")+'</select></label>';
    const filters=menu("staff","Trabalhador",state.staff.map(s=>[s.id,s.nome]))+
      menu("role","Função",[...TEAM_ROLES,["chefe_conga","Chefe de Congá"]])+
      menu("guide","Guia",state.guides.map(g=>[g.id,g.nome]))+
      [["from","De"],["to","Até"]].map(([key,label])=>'<label>'+label+'<input type="date" data-rotation-filter="'+key+'" value="'+esc(f[key]||"")+'"></label>').join("");
    const matches=e=>(!f.staff||e.staff_id===f.staff)&&(!f.role||e.funcao===f.role)&&(!f.guide||e.guide_id===f.guide)&&
      (!f.from||e.service_date>=f.from)&&(!f.to||e.service_date<=f.to);
    const current=new Map(),lines=[];
    for(const e of events){
      if(!e.staff_id)continue;
      const key=[e.staff_id,e.funcao,e.guide_id||""].join("/");
      if(["Retirada","Vínculo encerrado"].includes(e.action)){
        if(current.has(key)){current.get(key).end=e.service_date;current.delete(key);}
      }else if(!current.has(key)&&["Inclusão","Escala anterior","Vínculo definido"].includes(e.action)){
        const period={e,end:null};current.set(key,period);lines.push(period);
      }
    }
    const roleName=r=>TEAM_ROLES.find(x=>x[0]===r)?.[1]||(r==="chefe_conga"?"Chefe de Congá":r);
    const table=(headers,rows)=>'<div class="attendance-history-results"><table><thead><tr>'+headers.map(h=>'<th>'+esc(h)+'</th>').join("")+
      '</tr></thead><tbody>'+(rows.map(cells=>'<tr>'+cells.map(v=>'<td>'+esc(v)+'</td>').join("")+'</tr>').join("")||
      '<tr><td colspan="'+headers.length+'">Nenhum registro para os filtros.</td></tr>')+'</tbody></table></div>';
    return title("Rodízio de Trabalhadores","Cada vínculo começa na data da troca e termina quando o trabalhador é retirado daquela função.")+
      '<div class="attendance-history-filters">'+filters+'</div>'+
      table(["Trabalhador","Função","Guia","Data da troca","Encerramento"],
        lines.reverse().filter(({e,end})=>matches({...e,service_date:f.from&&e.service_date<f.from&&(!end||end>=f.from)?f.from:e.service_date}))
          .map(({e,end})=>[e.staff_name,roleName(e.funcao),e.guide_name||"—",fmtDay(e.service_date),end?fmtDay(end):"Em andamento"]))+
      '<h3>Histórico das alterações</h3>'+table(["Alteração","Data do expediente","Trabalhador","Função","Guia","Responsável","Horário"],
        events.filter(e=>e.funcao!=="expediente"&&matches(e)).reverse().map(e=>[e.action,fmtDay(e.service_date),e.staff_name||"—",roleName(e.funcao),e.guide_name||"—",e.actor_name||e.actor_id||"Não registrado",fmtTime(e.changed_at)]));
  }
  function annualCalendar(){
    const year=state.calendarYear,scheduled=new Set(state.calendar.map(r=>r.service_date));
    const worked=new Set([...state.shifts.filter(s=>!s.is_test),...state.closures,...liveVisits()].map(r=>r.service_date));
    for(const shift of state.shifts)if(shift.is_test)worked.delete(shift.service_date);
    const months=Array.from({length:12},(_,month)=>{
      const first=new Date(year,month,1),length=new Date(year,month+1,0).getDate();
      const days=Array.from({length},(_,i)=>{
        const day=String(year)+'-'+String(month+1).padStart(2,"0")+'-'+String(i+1).padStart(2,"0");
        const marked=scheduled.has(day),opened=worked.has(day);
        const label=fmtDay(day)+(marked?' · programado':'')+(opened?' · expediente registrado':'');
        return '<button type="button" data-calendar-day="'+day+'" aria-label="'+label+'" title="'+label+
          '" class="calendar-day'+(opened?' worked':'')+(marked?' scheduled':'')+(state.historyDate===day?' selected':'')+
          '"'+(i===0?' style="grid-column-start:'+(first.getDay()+1)+'"':'')+'>'+(i+1)+'</button>';
      });
      return '<section><h4>'+first.toLocaleString("pt-BR",{month:"long"})+'</h4><div class="calendar-days">'+
        ["D","S","T","Q","Q","S","S"].map(d=>'<small>'+d+'</small>').join("")+days.join("")+'</div></section>';
    });
    return '<details class="panel annual-calendar" open>'+
      '<summary>Calendário anual de atendimentos · '+year+'</summary><div class="filters">'+
      '<button class="button ghost" data-calendar-year="'+(year-1)+'">← '+(year-1)+'</button><strong>'+year+'</strong>'+
      '<button class="button ghost" data-calendar-year="'+(year+1)+'">'+(year+1)+' →</button>'+
      (canWrite()?'<button class="button" data-calendar-edit>'+(state.calendarEditing?'Concluir edição':'Editar datas programadas')+'</button>':'')+
      '</div><p>'+(state.calendarEditing?'Clique nos dias para marcar ou desmarcar a programação. Cada alteração é salva.':'Clique em um dia para filtrar o histórico.')+
      ' Círculo azul: dia programado. Círculo verde: expediente registrado.</p><div class="calendar-months">'+months.join("")+'</div></details>';
  }
  async function toggleScheduled(day){
    if(state.busy||!canWrite())return;
    state.busy=true;
    try{
      const table=client().from("barquinha_attendance_calendar");
      const remove=state.calendar.some(row=>row.service_date===day);
      if(remove&&state.bookings.some(b=>b.service_date===day)&&!confirm("Retirar a data do calendário e cancelar os agendamentos desse dia?"))return;
      const result=remove?await table.delete().eq("service_date",day):await table.insert({service_date:day});
      if(result.error&&!(result.error.code==="23505"&&!remove))throw result.error;
      state.calendar=state.calendar.filter(r=>r.service_date!==day);
      if(!remove)state.calendar.push({service_date:day});else state.bookings=state.bookings.filter(b=>b.service_date!==day);
      renderCallback();
    }catch(e){state.error="Falha ao salvar o calendário: "+e.message;renderCallback();}
    finally{state.busy=false;}
  }
  function dayManagement(){
    const day=state.historyDate;if(!day)return "";
    const scheduled=state.calendar.some(r=>r.service_date===day),rows=state.bookings.filter(b=>b.service_date===day);
    const editable=scheduled&&day>=currentDay()&&canWrite();
    const agenda=scheduled?'<section class="panel"><h3>Agendamentos · '+fmtDay(day)+'</h3>'+
      (rows.map(b=>'<p>'+esc(person(b.patient_id)?.nome||"Paciente")+
        (liveVisits().some(v=>v.patient_id===b.patient_id&&v.service_date===day)?' · Chegada registrada':' · Agendado')+
        (day===currentDay()&&isShiftStarted()&&canWrite()&&!liveVisits().some(v=>v.patient_id===b.patient_id&&v.service_date===day)?
          ' <button class="button" data-go="/atendimentos/nova-chegada/'+esc(b.id)+'">Registrar chegada</button>':'')+
        (editable?' <button type="button" class="button ghost" data-cancel-booking="'+esc(b.id)+'">Cancelar agendamento</button>':'')+'</p>').join("")||'<p>Nenhum paciente agendado.</p>')+
      (editable?'<button type="button" class="button" data-go="/atendimentos/historico/agendar/'+day+'">Agendar paciente</button>':'')+'</section>':'';
    return agenda+(canManualExclude()?'<div class="attendance-history-actions">'+
      (shiftForDay(day)?.finished_at?'<button class="button danger" data-cleanup="arquivar">Excluir dia de atendimento</button>':'')+
      '<button class="button ghost" data-cleanup="apagar">Apagar definitivamente atendimentos excluídos</button></div>':'');
  }
  async function cancelBooking(id){
    if(state.busy||!canWrite()||!id||!confirm("Cancelar o agendamento selecionado?"))return;
    state.busy=true;
    try{
      const table=client().from("barquinha_attendance_bookings");
      const {error}=await table.delete().eq("id",id);
      if(error)throw error;
      state.notice="Agendamento cancelado.";await load();
    }catch(e){state.error=e.message;renderCallback();}finally{state.busy=false;}
  }
  async function cleanupDay(operation){
    if(state.busy||!canManualExclude())return;
    const day=state.historyDate;
    const remove=operation==="arquivar"&&state.calendar.some(r=>r.service_date===day)&&confirm("Retirar também a data programada e seus agendamentos do calendário?");
    const action=operation==="arquivar"?"Excluir o expediente e seus atendimentos":"Apagar definitivamente os atendimentos já excluídos";
    if(prompt(action+" de "+fmtDay(day)+". Digite "+day+" para confirmar.")!==day)return;
    const reason=prompt("Informe o motivo (5 a 300 caracteres).");if(!reason)return;
    state.busy=true;
    try{
      const {data,error}=await client().rpc("barquinha_attendance_cleanup",{p_day:day,p_operation:operation,p_confirmation:day,p_reason:reason,p_remove_calendar:remove});
      if(error)throw error;
      state.notice="Operação concluída. Atendimentos afetados: "+data;await load();
    }catch(e){state.error=e.message;renderCallback();}finally{state.busy=false;}
  }
  function shiftPage(){
    const today=currentDay(),closed=state.closures.find(c=>c.service_date===today)||
      (shiftForDay()?.finished_at?{closed_at:shiftForDay().finished_at}:null);
    const tabs='<nav class="module-tabs"><button class="tab" data-live-history-view="patients">Atendimentos</button><button class="tab" data-live-history-view="rotation">Rodízio de Trabalhadores</button></nav>';
    if(state.rotation)return tabs+rotationPage();
    const visits=historySorted(historyMatches());
    const activeVisits=visits.filter(v=>!v.excluded_at);
    const options='<option value="todos">Todos os Guias e Triagem</option>'+
      '<option value="triagem"'+(state.historyGuide==="triagem"?' selected':'')+'>Triagem — sem Guia</option>'+
      state.guides.map(g=>'<option value="'+esc(g.id)+'"'+
        (state.historyGuide===g.id?' selected':'')+'>'+esc(g.nome)+
        (g.ativo?'':' (inativo)')+'</option>').join("");
    const uniqueDates=[...new Set(visits.map(v=>v.service_date))];
    const header=title("Histórico de Atendimentos",
      "Pesquise atendimentos pelo dia, pelo Guia ou pelo nome do paciente e emita relatórios filtrados. Os registros permanecem no histórico.");
    const filters='<section class="attendance-history-filters" aria-label="Filtros do Histórico">'+
      '<label>Dia do atendimento<input type="date" id="live-history-date" value="'+esc(state.historyDate)+'"></label>'+
      '<label>Guia<select id="live-history-guide">'+options+'</select></label>'+
      '<label class="attendance-history-patient-search">Pesquisar paciente'+
      '<input type="search" id="live-history-patient" value="'+esc(state.historyPatient)+
      '" placeholder="Digite o nome do paciente" autocomplete="off"></label>'+
      (canManualExclude()?'<label class="attendance-show-excluded"><input id="live-history-excluded" type="checkbox"'+
      (state.historyIncludeExcluded?' checked':'')+'> Mostrar registros excluídos (auditoria)</label>':'')+
      '<button type="button" class="button ghost" data-live-history-clear>Limpar filtros</button>'+
      '</section>';
    const summary='<div class="attendance-history-summary"><strong>'+visits.length+
      ' atendimento(s) encontrado(s)</strong><span>'+uniqueDates.length+' dia(s) de atendimento</span>'+
      '<span>'+new Set(visits.map(v=>v.guide_id)).size+' Guia(s)</span></div>';
    const body=visits.map(v=>{
      const priority=v.ficha_tipo==="P",excluded=!!v.excluded_at;
      const color=guide(v.guide_id)?.cor||"#c39d55";
      return '<tr class="attendance-history-card-row'+(excluded?' is-excluded':'')+'">'+
        '<td>'+fmtDay(v.service_date)+'</td>'+
        '<td><span class="attendance-history-ticket'+(priority?' is-priority':'')+'">'+
        officialTicket(v)+'</span></td>'+
        '<td><button type="button" class="attendance-history-patient-link" data-go="/atendimentos/paciente/'+
        esc(v.patient_id)+'/'+esc(v.id)+'">'+esc(person(v.patient_id)?.nome||"Paciente não encontrado")+'</button>'+
        '<small>'+esc(v.prioridade)+'</small></td>'+
        '<td><span class="attendance-history-guide" style="border-left:4px solid '+esc(color)+'">'+
        esc(guideNameAtVisit(v))+'</span></td>'+
        '<td>'+esc(MODES.find(m=>m[0]===v.modalidade)?.[1]||v.modalidade)+'</td>'+
        '<td><span class="attendance-history-status'+(excluded?' is-excluded':v.status==="Concluído"?' is-done':
          v.status==="Em atendimento"?' is-running':"")+'">'+esc(excluded?"Excluído":v.status)+'</span></td>'+
        '<td class="attendance-history-time">'+durationLabel(durationSeconds(v))+'</td></tr>';
    }).join("");
    const results='<div class="attendance-history-results" role="region" tabindex="0" aria-label="Atendimentos encontrados">'+
      '<table><thead><tr><th>Data</th><th>Ficha</th><th>Nome Paciente</th><th>Guia</th>'+
      '<th>Modalidade</th><th>Situação</th><th>Tempo</th></tr></thead><tbody>'+
      (body||'<tr><td colspan="7">Nenhum atendimento corresponde aos filtros selecionados.</td></tr>')+
      '</tbody></table></div>';
    const dayCount=liveVisits().filter(v=>v.service_date===today).length;
    const closing='<section class="attendance-shift-controls">'+
      (closed?'<div class="note">Expediente de '+fmtDay(today)+' encerrado em '+fmtTime(closed.closed_at)+
      '. A lista oficial do dia pode ser consultada e emitida.</div>':
      '<div class="note warn">Atendimentos de hoje: '+dayCount+
      '. Finalize o expediente somente após o último paciente.</div>'+
      (canWrite()?isShiftStarted()?'<button type="button" class="button danger" data-live-close-day>Finalizar Atendimentos</button>':
        '<button type="button" class="button" data-live-start-day>Iniciar Atendimentos</button>':'') )+
      '</section>';
    const fullClosedDay=Boolean(state.historyDate&&
      state.closures.some(c=>c.service_date===state.historyDate)&&
      state.historyGuide==="todos"&&!normalize(state.historyPatient));
    const preview=state.historyReportVisible&&activeVisits.length>0;
    const autoOfficial=Boolean(closed&&!state.historyDate&&state.historyGuide==="todos"&&
      !normalize(state.historyPatient));
    const reportRows=preview?activeVisits:autoOfficial?liveVisits().filter(v=>v.service_date===today):[];
    const official=preview?fullClosedDay:autoOfficial;
    const caption=state.historyDate?"Dia: "+fmtDay(state.historyDate):"Todos os dias";
    const actions='<div class="attendance-history-actions">'+
      '<button type="button" class="button secondary" data-live-history-generate'+(activeVisits.length?'':' disabled')+
      '">Preparar relatório da pesquisa</button>'+
      '<button type="button" class="button ghost" data-live-history-xlsx'+
      (activeVisits.length?'':' disabled')+'>Exportar Excel (.xlsx)</button>'+
      (reportRows.length?'<button type="button" class="button" data-live-print>Imprimir ou salvar em PDF</button>':'')+
      '</div>';
    return tabs+header+annualCalendar()+dayManagement()+closing+(closed&&canReopenShift()?'<button class="button secondary" data-live-reopen-day>Reabrir expediente de hoje</button>':'')+filters+(canManualExclude()&&state.shifts.some(sh=>sh.is_test!==false&&sh.finished_at&&sh.service_date===state.historyDate)?'<button class="button danger" data-live-archive>Excluir expediente de teste selecionado</button>':'')+summary+results+actions+
      (reportRows.length?reportTable(reportRows,{official,caption:preview?caption:"Encerramento do dia"}):'');
  }
  async function archiveTestDay(){
    const date=state.historyDate;
    if(!canManualExclude()||state.busy||!state.shifts.some(sh=>sh.is_test!==false&&sh.finished_at&&sh.service_date===date))return;
    const confirmation=(shiftForDay(date)?.is_test?"":"TESTE ")+date;
    if(prompt("Confirme que este expediente foi usado exclusivamente para testes. Para excluir, digite "+confirmation)!==confirmation)return;
    const reason=prompt("Motivo da exclusão do expediente (5 a 300 caracteres)")?.trim();
    if(!reason||reason.length<5||reason.length>300)return;
    state.busy=true;
    try{
      const {error}=await client().rpc("barquinha_attendance_archive_test_day",{p_service_date:date,p_confirmation:confirmation,p_reason:reason});
      if(error)throw error;
      state.notice="Expediente de teste excluído dos relatórios. Auditoria preservada.";refresh();
    }catch(e){state.error=e.message;renderCallback();}
    finally{state.busy=false;}
  }
  async function startDay(test=false){
    if(!canWrite()||state.busy||isClosed()||isShiftStarted())return;
    if(test&&(!canManualExclude()||!confirm("Abrir hoje como expediente exclusivo de testes?")))return;
    state.busy=true;
    try{
      const {data,error}=await client().rpc(test?"barquinha_attendance_start_test_shift":"barquinha_attendance_start_shift").single();
      if(error)throw error;
      const existing=state.shifts.findIndex(x=>x.service_date===data.service_date);
      if(existing>=0)state.shifts[existing]=data;else state.shifts.push(data);
      state.notice="Atendimentos iniciados em "+fmtTime(data.started_at)+". Registro de chegadas liberado.";
      refresh();
    }catch(e){state.error="Falha ao iniciar o expediente: "+(e.message||e);renderCallback();}
    finally{state.busy=false;}
  }
  async function closeDay(){
    if(!canWrite()||state.busy||isClosed()||!isShiftStarted())return;
    if(!confirm("Finalizar os atendimentos de "+fmtDay(currentDay())+
      "? O horário será registrado, as chegadas serão bloqueadas e o relatório poderá ser emitido."))return;
    state.busy=true;
    try{
      const {data,error}=await client().rpc("barquinha_attendance_finish_shift").single();
      if(error)throw error;
      const index=state.shifts.findIndex(x=>x.service_date===data.service_date);
      if(index>=0)state.shifts[index]=data;else state.shifts.push(data);
      if(!state.closures.some(x=>x.service_date===data.service_date))
        state.closures.push({service_date:data.service_date,closed_at:data.finished_at});
      for(const v of state.visits)if(v.service_date===data.service_date&&v.timer_started_at){
        v.atendimento_segundos=durationSeconds(v);
        v.timer_started_at=null;
      }
      state.historyDate=currentDay();state.historyGuide="todos";state.historyPatient="";state.historyReportVisible=true;
      state.notice="Expediente finalizado em "+fmtTime(data.finished_at)+
        ". Tempo total: "+durationLabel((Date.parse(data.finished_at)-Date.parse(data.started_at))/1000)+".";
      navigateCallback("/atendimentos/historico");
    }catch(e){state.error="Não foi possível finalizar: "+(e.message||e);renderCallback();}
    finally{state.busy=false;}
  }
  function tickTimers(){
    if(!state.loaded||!state.access||!document?.querySelectorAll)return;
    const now=Date.now();
    document.querySelectorAll("[data-live-visit-timer]").forEach(node=>{
      const visit=state.visits.find(v=>v.id===node.dataset.liveVisitTimer);
      if(visit)node.textContent=durationLabel(elapsed(visit,now));
    });
    document.querySelectorAll("[data-live-shift-timer]").forEach(node=>{
      const start=Date.parse(node.dataset.liveShiftTimer);
      const end=Date.parse(node.dataset.finished||"");
      if(Number.isFinite(start))
        node.textContent=durationLabel(((Number.isFinite(end)?end:now)-start)/1000);
    });
  }
  async function removePatientPhoto(patientId){
    if(!canWrite()||state.busy)return;
    const p=person(patientId);
    if(!p?.foto_path)return;
    if(!confirm("Remover a fotografia deste paciente? Os demais dados e atendimentos serão mantidos."))return;
    state.busy=true;
    const original=p.foto_path;
    try{
      const {data,error}=await client().from("barquinha_attendance_patients")
        .update({foto_path:null}).eq("id",p.id)
        .select("id,foto_path").single();
      if(error)throw error;
      p.foto_path=data.foto_path;
      state.photoUrls.delete(original);state.photoErrors.delete(original);
      state.notice="Fotografia removida da ficha. Os dados do paciente foram mantidos.";
      const remove=await client().storage.from(PHOTO_BUCKET).remove([original]);
      if(remove.error)state.notice+=" A imagem não pôde ser excluída do armazenamento; solicite revisão ao administrador.";
      renderCallback();
    }catch(e){
      state.error="Não foi possível remover a foto: "+(e.message||e);renderCallback();
    }finally{state.busy=false;}
  }
  let photoObserver=null,photoDialog=null;
  function cachedPhoto(path){
    const entry=state.photoUrls.get(path);
    return entry&&entry.expires>Date.now()?entry.url:"";
  }
  function signedPhoto(path){
    const cached=cachedPhoto(path);
    if(cached)return Promise.resolve(cached);
    if(state.photoRequests.has(path))return state.photoRequests.get(path);
    const user=state.userId;
    const request=Promise.resolve().then(async()=>{
      const {data,error}=await client().storage.from(PHOTO_BUCKET).createSignedUrl(path,600);
      if(error)throw error;
      if(state.userId!==user||auth()?.user?.id!==user)return "";
      state.photoUrls.set(path,{url:data.signedUrl,expires:Date.now()+540000});
      return data.signedUrl;
    }).catch(()=>{if(state.userId===user)state.photoErrors.add(path);return "";})
      .finally(()=>{if(state.photoRequests.get(path)===request)state.photoRequests.delete(path);});
    state.photoRequests.set(path,request);
    return request;
  }
  function patientThumbnail(p){
    const initials=esc((p.nome||"").trim().split(/\s+/u).slice(0,2).map(word=>Array.from(word)[0]).join(""));
    if(!p.foto_path)return '<span class="patient-thumb" title="Sem fotografia">'+initials+'</span>';
    return '<button type="button" class="patient-thumb" data-patient-photo="'+esc(p.id)+'" aria-label="Ampliar foto de '+esc(p.nome)+'">'+initials+'</button>';
  }
  async function showThumbnail(button){
    const p=person(button.dataset.patientPhoto);
    if(!p?.foto_path)return;
    const url=await signedPhoto(p.foto_path);
    if(!url||!button.isConnected)return;
    const img=new Image();
    img.alt="";img.onload=()=>button.replaceChildren(img);img.src=url;
  }
  function observePatientPhotos(){
    photoObserver?.disconnect();
    const buttons=document.querySelectorAll?.("[data-patient-photo]")||[];
    if(!buttons.length)return;
    if(!window.IntersectionObserver){buttons.forEach(showThumbnail);return;}
    photoObserver=new window.IntersectionObserver(entries=>{
      for(const entry of entries)if(entry.isIntersecting){
        photoObserver?.unobserve(entry.target);void showThumbnail(entry.target);
      }
    },{rootMargin:"120px"});
    buttons.forEach(button=>photoObserver.observe(button));
  }
  async function zoomPhoto(id){
    const p=person(id);
    if(!p?.foto_path)return;
    photoDialog?.close();
    const dialog=document.createElement("dialog");
    photoDialog=dialog;dialog.className="patient-photo-dialog";dialog.setAttribute("aria-label","Foto de "+p.nome);
    dialog.innerHTML='<header><strong>'+esc(p.nome)+'</strong><button type="button" class="button ghost">Fechar</button></header><p role="status">Carregando foto…</p>';
    dialog.querySelector("button").onclick=()=>dialog.close();
    dialog.onclick=e=>{if(e.target===dialog)dialog.close();};
    dialog.addEventListener("close",()=>{dialog.remove();if(photoDialog===dialog)photoDialog=null;},{once:true});
    document.body.append(dialog);dialog.showModal();
    const url=await signedPhoto(p.foto_path);
    if(!dialog.open)return;
    const status=dialog.querySelector("p");
    if(!url){status.textContent="Foto indisponível no momento.";return;}
    const img=new Image();img.alt="Foto de "+p.nome;
    img.onload=()=>status.replaceWith(img);
    img.onerror=()=>{status.textContent="Foto indisponível no momento.";state.photoUrls.delete(p.foto_path);};
    img.src=url;
  }
  function formatCpf(value){
    const d=cpfDigits(value);
    return d.slice(0,3)+(d.length>3?"."+d.slice(3,6):"")+(d.length>6?"."+d.slice(6,9):"")+(d.length>9?"-"+d.slice(9):"");
  }
  function formatPhone(value){
    let d=cpfDigits(value),prefix="";
    if(/^55\d{10,11}$/.test(d)){prefix="+55 ";d=d.slice(2);}
    if(d.length>11)return d;
    if(d.length>=10){prefix+="("+d.slice(0,2)+") ";d=d.slice(2);}
    return prefix+(d.length>=8?d.slice(0,-4)+"-"+d.slice(-4):d);
  }
  function cpfDigits(v){return String(v||"").replace(/\D/g,"");}
  function validCpf(v){
    const cpf=cpfDigits(v);if(cpf.length!==11||/^(\d)\1{10}$/.test(cpf))return false;
    for(let length=9;length<=10;length++){let sum=0;for(let i=0;i<length;i++)sum+=Number(cpf[i])*(length+1-i);
      const digit=(sum*10)%11%10;if(digit!==Number(cpf[length]))return false;
    }return true;
  }
  const normalize=s=>String(s||"").normalize("NFD").replace(/[\u0300-\u036f]/g,"").toLowerCase().replace(/\s+/g," ").trim();
  function fail(form,message){
    const element=form.querySelector(".attendance-form-error");
    if(element){element.textContent=message;element.hidden=false;}
  }
  async function imageBlob(file){
    if(!file||!file.size)return null;
    if(!["image/jpeg","image/png","image/webp"].includes(file.type)||file.size>12000000)throw Error("Use JPG, PNG ou WebP de até 12 MB na origem.");
    const image=await createImageBitmap(file);
    const size=Math.min(image.width,image.height);
    const canvas=document.createElement("canvas");canvas.width=420;canvas.height=420;
    const context=canvas.getContext("2d");
    if(!context){image.close();throw Error("Não foi possível preparar a fotografia.");}
    context.fillStyle="#fff";context.fillRect(0,0,420,420);
    context.drawImage(image,(image.width-size)/2,(image.height-size)/2,size,size,0,0,420,420);
    image.close();
    const blob=await new Promise(resolve=>canvas.toBlob(resolve,"image/jpeg",.76));
    if(!blob||blob.size>2097152)throw Error("A foto compactada ultrapassou 2 MB.");
    return blob;
  }
  function stopWebcam(){
    if(state.webcamStream)state.webcamStream.getTracks().forEach(t=>t.stop());
    state.webcamStream=null;
    const video=document?.getElementById?.("live-webcam");
    if(video){video.pause();video.srcObject=null;video.hidden=true;}
    for(const key of ["data-live-camera-capture","data-live-camera-stop"]){
      const b=document?.querySelector?.("["+key+"]");if(b)b.hidden=true;
    }
  }
  async function startWebcam(){
    const video=document.getElementById("live-webcam");
    if(!video||!navigator.mediaDevices?.getUserMedia){
      const msg=document.getElementById("live-camera-preview");
      if(msg)msg.textContent="Este navegador não permite usar webcam. Utilize o campo de fotografia.";
      return;
    }
    stopWebcam();
    try{
      state.webcamStream=await navigator.mediaDevices.getUserMedia({video:{facingMode:"user"},audio:false});
      video.srcObject=state.webcamStream;video.hidden=false;await video.play();
      document.querySelector("[data-live-camera-capture]").hidden=false;
      document.querySelector("[data-live-camera-stop]").hidden=false;
      const status=document.getElementById("live-camera-preview");
      if(status)status.textContent="Câmera ativa. Posicione o paciente e clique em Capturar foto.";
    }catch(e){
      stopWebcam();
      const status=document.getElementById("live-camera-preview");
      if(status)status.textContent="Não foi possível acessar a câmera: "+(e.message||e);
    }
  }
  async function captureWebcam(){
    const video=document.getElementById("live-webcam");
    if(!video||!video.videoWidth)return;
    const canvas=document.createElement("canvas");canvas.width=420;canvas.height=420;
    const ctx=canvas.getContext("2d"),side=Math.min(video.videoWidth,video.videoHeight);
    if(!ctx)return;
    ctx.drawImage(video,(video.videoWidth-side)/2,(video.videoHeight-side)/2,side,side,0,0,420,420);
    const blob=await new Promise(ok=>canvas.toBlob(ok,"image/jpeg",0.8));
    if(!blob)return;
    state.webcamBlob=blob;
    stopWebcam();
    const display=document.getElementById("live-camera-preview");
    if(display)display.textContent="Fotografia capturada e pronta para salvar.";
  }
  async function patientSubmit(form){
    if(state.busy||!canWrite())return;
    const data=new FormData(form),
      id=String(form.dataset.editId||""),
      mode=String(data.get("cadastro_modalidade")||"presencial"),
      nome=String(data.get("nome")||"").trim().replace(/\s+/g," "),
      nascimento=String(data.get("nascimento")||""),
      telefone=cpfDigits(data.get("telefone")),
      cpf=cpfDigits(data.get("cpf")),
      endereco=String(data.get("endereco")||"").trim(),
      guide_id=String(data.get("guide_id")||"")||null;
    if(nome.length<2||nome.length>160)return fail(form,"Informe o nome completo do paciente.");
    if(!MODES.some(m=>m[0]===mode))return fail(form,"Modalidade inválida.");
    if(mode!=="distancia"&&!nascimento)return fail(form,"Informe a data de nascimento para atendimento presencial.");
    if(nascimento&&nascimento>currentDay())return fail(form,"Nascimento não pode ser uma data futura.");
    if(mode==="distancia"&&endereco.length<5)return fail(form,"Informe o endereço para cadastrar paciente à distância.");
    if(endereco.length>900)return fail(form,"O endereço ultrapassa 900 caracteres.");
    if(cpf&&!validCpf(cpf))return fail(form,"CPF inválido.");
    if(guide_id&&!guide(guide_id))return fail(form,"Selecione um Guia cadastrado.");
    const exists=state.patients.find(p=>p.id!==id&&((cpf&&p.cpf===cpf)||
      (nascimento&&normalize(p.nome)===normalize(nome)&&p.nascimento===nascimento)));
    if(exists)return fail(form,"Possível duplicidade: "+exists.nome+". Consulte a ficha antes de continuar.");
    const payload={nome,nascimento:nascimento||null,telefone:telefone||null,cpf:cpf||null,
      cadastro_modalidade:mode,endereco:endereco||null,guide_id,prioridade_cadastro:readPriority(data,"prioridade_cadastro")||null};
    const submit=form.querySelector('[type="submit"]');state.busy=true;if(submit)submit.disabled=true;
    try{
      const file=data.get("foto"),blob=state.webcamBlob||(file?.size?await imageBlob(file):null);
      const request=id?client().from("barquinha_attendance_patients").update(payload).eq("id",id):
        client().from("barquinha_attendance_patients").insert(payload);
      const {data:saved,error}=await request
        .select("id,nome,nascimento,telefone,cpf,encaminhamento,foto_path,created_at,cadastro_modalidade,endereco,guide_id,prioridade_cadastro").single();
      if(error)throw error;
      const index=state.patients.findIndex(p=>p.id===saved.id);
      if(index>=0)state.patients[index]=saved;else state.patients.push(saved);
      state.notice=id?"Informações do paciente atualizadas.":"Paciente cadastrado com segurança.";
      if(blob){
        try{
          const path=saved.id+"/"+crypto.randomUUID()+".jpg";
          const upload=await client().storage.from(PHOTO_BUCKET).upload(path,blob,{upsert:false,contentType:"image/jpeg"});
          if(upload.error)throw upload.error;
          const updated=await client().from("barquinha_attendance_patients").update({foto_path:path}).eq("id",saved.id)
            .select("id,foto_path").single();
          if(updated.error)throw updated.error;
          saved.foto_path=path;state.photoUrls.clear();state.photoErrors.clear();
        }catch(uploadError){state.notice+=" A fotografia não foi salva: "+uploadError.message;}
      }
      stopWebcam();state.webcamBlob=null;state.profileTab="dados";
      state.patientTab=saved.cadastro_modalidade==="trabalhador"?"trabalhadores":"visitantes";
      if(saved.cadastro_modalidade==="trabalhador")await load();
      navigateCallback(form.dataset.bookingDay?"/atendimentos/historico/agendar/"+form.dataset.bookingDay+"/"+saved.id:"/atendimentos/paciente/"+saved.id);
    }catch(e){
      fail(form,e.code==="23505"?"Já existe um paciente com este CPF. Confira a ficha antes de cadastrar.":
        "Não foi possível salvar o cadastro: "+(e.message||e));
    }finally{state.busy=false;if(submit?.isConnected)submit.disabled=false;}
  }
  async function saveStaff(form){
    if(!canEditTeam()||state.busy)return;
    const values=new FormData(form);
    const id=String(form.dataset.staffId||"");
    const nome=String(values.get("nome")||"").trim().replace(/\s+/g," ");
    const ativo=values.has("ativo");
    if(nome.length<2||nome.length>120)return fail(form,"Informe o nome do trabalhador (2 a 120 caracteres).");
    if(id&&!staffMember(id))return fail(form,"Trabalhador não encontrado.");
    state.busy=true;
    try{
      const request=id?client().from("barquinha_attendance_staff")
        .update({nome,ativo}).eq("id",id):
        client().from("barquinha_attendance_staff").insert({nome,ativo});
      const {data,error}=await request.select("id,nome,member_user_id,patient_id,ativo,created_at").single();
      if(error)throw error;
      const index=state.staff.findIndex(w=>w.id===data.id);
      if(index>=0)state.staff[index]=data;else state.staff.push(data);
      state.staff.sort((a,b)=>a.nome.localeCompare(b.nome,"pt-BR"));
      state.staffEditingId=null;
      state.notice=id?"Cadastro do trabalhador atualizado.":"Trabalhador incluído no banco de dados da casa.";
      renderCallback();
    }catch(e){fail(form,"Erro ao salvar trabalhador: "+(e.message||e));}
    finally{state.busy=false;}
  }
  async function addDayTeam(form){
    if(!canEditTeam()||state.busy)return;
    const role=form.dataset.teamForm;
    const date=state.teamDate||currentDay();
    const value=String(new FormData(form).get("person_id")||"");
    if(!TEAM_ROLES.some(r=>r[0]===role)||!/^\d{4}-\d{2}-\d{2}$/.test(date))
      return fail(form,"Informe uma data e uma função válidas.");
    const g=role==="guia"?guide(value):null;
    const worker=role==="guia"?null:staffMember(value);
    if(["doutrinador","assistente","aparelho"].includes(role)&&!guide(form.dataset.guide)?.ativo)
      return fail(form,"Selecione um Guia ativo para a equipe.");
    if(role==="guia"&&!g?.ativo||role!=="guia"&&!worker?.ativo)
      return fail(form,"Selecione uma pessoa ativa para esta função.");
    if(state.dayTeam.some(x=>x.service_date===date&&x.funcao===role&&
      (role==="guia"?x.guide_id===value:x.staff_id===value)))
      return fail(form,"Esta pessoa já consta nesta função do dia.");
    state.busy=true;
    try{
      const payload={service_date:date,funcao:role,
        guide_id:role==="guia"?value:form.dataset.guide||null,staff_id:role==="guia"?null:value};
      const {data,error}=await client().from("barquinha_attendance_day_team")
        .insert(payload).select("id,service_date,funcao,guide_id,staff_id,created_at").single();
      if(error)throw error;
      state.dayTeam.push(data);
      state.notice="Integrante incluído na equipe de "+fmtDay(date)+".";
      renderCallback();
    }catch(e){fail(form,e.code==="23505"?"Este nome já está escalado na função.":"Erro ao incluir na equipe: "+(e.message||e));}
    finally{state.busy=false;}
  }
  async function removeDayTeam(id){
    if(!canEditTeam()||state.busy)return;
    const entry=state.dayTeam.find(t=>t.id===id);
    if(!entry)return;
    if(!confirm("Retirar este integrante da Equipe do Dia? Isso não altera o cadastro do trabalhador ou do Guia."))return;
    state.busy=true;
    try{
      const {data,error}=await client().from("barquinha_attendance_day_team")
        .delete().eq("id",id).select("id").single();
      if(error)throw error;
      if(!data?.id)throw Error("A exclusão não foi confirmada pelo banco.");
      state.dayTeam=state.dayTeam.filter(t=>t.id!==id);
      state.notice="Integrante retirado apenas da escala do dia.";
      renderCallback();
    }catch(e){state.error="Erro ao remover da Equipe do Dia: "+(e.message||e);renderCallback();}
    finally{state.busy=false;}
  }
  async function reopenDay(){
    if(!canReopenShift()||state.busy||!isClosed())return;
    if(!confirm("Reabrir o expediente de hoje? A recepção voltará a registrar chegadas e o ato ficará na auditoria."))return;
    const raw=prompt("Motivo obrigatório para reabrir os atendimentos:");
    if(raw===null)return;
    const reason=raw.trim();
    if(reason.length<5||reason.length>300){
      state.notice="Informe um motivo de 5 a 300 caracteres para a reabertura.";renderCallback();return;
    }
    state.busy=true;
    try{
      const {data,error}=await client().rpc("barquinha_attendance_reopen_shift",{
        p_service_date:currentDay(),p_reason:reason
      }).single();
      if(error)throw error;
      if(!data||data.finished_at!==null||data.service_date!==currentDay())
        throw Error("O banco não confirmou a reabertura do expediente.");
      state.shifts=state.shifts.filter(s=>s.service_date!==data.service_date);
      state.shifts.push(data);
      state.closures=state.closures.filter(c=>c.service_date!==data.service_date);
      state.notice="Atendimentos reabertos em "+fmtTime(new Date().toISOString())+
        ". O motivo foi registrado e agora será possível registrar novas chegadas.";
      renderCallback();
    }catch(e){state.error="Não foi possível reabrir o expediente: "+(e.message||e);renderCallback();}
    finally{state.busy=false;}
  }
  async function developerExcludeVisit(id){
    if(!canManualExclude()||state.busy)return;
    const visit=state.visits.find(v=>v.id===id);
    if(!visit||visit.excluded_at)return;
    if(!confirm("Excluir o atendimento de "+fmtDay(visit.service_date)+" (ficha "+officialTicket(visit)+")? O paciente será mantido e o registro permanecerá na auditoria."))return;
    const raw=prompt("Informe o motivo da exclusão manual (5 a 300 caracteres):");
    if(raw===null)return;
    const reason=raw.trim();
    if(reason.length<5||reason.length>300){
      state.notice="Informe um motivo entre 5 e 300 caracteres.";renderCallback();return;
    }
    state.busy=true;
    try{
      const {data,error}=await client().rpc("barquinha_attendance_developer_exclude_visit",{
        p_visit_id:visit.id,p_reason:reason
      }).single();
      if(error)throw error;
      if(!data?.excluded_at)throw Error("O banco não confirmou a exclusão.");
      Object.assign(visit,data);
      state.notice="Atendimento excluído manualmente. Paciente e auditoria preservados.";
      renderCallback();
    }catch(e){state.error="Falha na exclusão manual: "+(e.message||e);renderCallback();}
    finally{state.busy=false;}
  }
  async function guideSubmit(form){
    if(state.busy||!canWrite())return;
    const values=new FormData(form),
      id=String(form.dataset.guideId||""),
      nome=String(values.get("nome")||"").trim().replace(/\s+/g," "),
      cor=String(values.get("cor")||"#467C9C"),
      ativo=values.get("ativo")!==null,
      chefe_conga_staff_id=String(values.get("chefe_conga_staff_id")||"")||null;
    const funcao_vinculo=String(values.get("funcao_vinculo")||"chefe_conga");
    const especialidade=String(values.get("especialidade")||"").trim()||null;
    if(!chefe_conga_staff_id||!state.staff.some(x=>x.id===chefe_conga_staff_id&&x.ativo))
      return fail(form,"Selecione um Trabalhador da Casa ativo na lista de sugestões."); 
    if(nome.length<2||nome.length>120)return fail(form,"Informe um nome de Guia entre 2 e 120 caracteres.");
    if(!/^#[0-9a-fA-F]{6}$/.test(cor))return fail(form,"Selecione uma cor válida.");
    if(id&&!guide(id))return fail(form,"Guia não encontrado para edição.");
    if(state.guides.some(g=>g.id!==id&&normalize(g.nome)===normalize(nome)))
      return fail(form,"Já existe um Guia cadastrado com esse nome.");
    const submit=form.querySelector('[type="submit"]');state.busy=true;if(submit)submit.disabled=true;
    try{
      const request=id?client().from("barquinha_attendance_guides")
        .update({nome,cor,ativo,chefe_conga_staff_id,especialidade,funcao_vinculo}).eq("id",id):
        client().from("barquinha_attendance_guides").insert({nome,cor,ativo,chefe_conga_staff_id,especialidade,funcao_vinculo});
      const {data:saved,error}=await request.select("id,nome,cor,ativo,created_at,chefe_conga_staff_id,especialidade,funcao_vinculo").single();
      if(error)throw error;
      const index=state.guides.findIndex(g=>g.id===saved.id);
      if(index>=0)state.guides[index]=saved;else state.guides.push(saved);
      state.guideEditingId=null;
      state.notice=id?"Guia atualizado. Os atendimentos anteriores permanecem preservados.":"Guia cadastrado.";
      renderCallback();
    }catch(e){fail(form,e.code==="23505"?"Já existe um Guia com esse nome.":"Não foi possível salvar o Guia: "+(e.message||e));}
    finally{state.busy=false;if(submit?.isConnected)submit.disabled=false;}
  }
  async function workerSubmit(form){
    if(state.busy||!canWrite())return;
    const values=new FormData(form),id=String(form.dataset.workerId||"");
    const old=state.workers.find(w=>w.id===id);
    const guideId=old?.guide_id||String(values.get("guide_id")||"");
    const name=String(values.get("nome")||"").trim().replace(/\s+/g," ");
    const funcao=String(values.get("funcao")||"").trim();
    const ativo=values.get("ativo")!==null;
    if(name.length<2||name.length>120||funcao.length>120)return fail(form,"Confira o nome e a função.");
    if(!guide(guideId))return fail(form,"Selecione um Guia válido.");
    if(state.workers.some(w=>w.id!==id&&w.guide_id===guideId&&normalize(w.nome)===normalize(name)))
      return fail(form,"Esse trabalhador já está vinculado ao Guia.");
    state.busy=true;
    try{
      const payload={nome:name,funcao:funcao||null,ativo};
      const request=old?client().from("barquinha_attendance_guide_workers")
          .update(payload).eq("id",old.id):
        client().from("barquinha_attendance_guide_workers")
          .insert({guide_id:guideId,...payload});
      const {data,error}=await request.select("id,guide_id,nome,funcao,ativo,created_at").single();
      if(error)throw error;
      const index=state.workers.findIndex(w=>w.id===data.id);
      if(index>=0)state.workers[index]=data;else state.workers.push(data);
      state.workerEditingId=null;state.workerGuideId=guideId;
      state.notice=old?"Trabalhador atualizado.":"Trabalhador vinculado ao Guia.";
      renderCallback();
    }catch(e){fail(form,"Não foi possível salvar o trabalhador: "+(e.message||e));}
    finally{state.busy=false;}
  }
  function confirmArrival(form,patient,guideId,mode,priority,day=""){
    const label=day?"Confirmar agendamento":"Confirmar chegada";
    const dialog=document.createElement("dialog");
    dialog.className="panel attendance-arrival-confirm";
    dialog.setAttribute("aria-label",label);
    dialog.innerHTML='<h2>'+label+'</h2>'+(day?'<p><strong>Data agendada · '+fmtDay(day)+'</strong></p>':'')+patientThumbnail(patient)+'<p><strong>'+esc(patient.nome)+'</strong></p><p>'+
      esc(guideId?"Guia "+guide(guideId).nome:"Triagem")+' · '+esc(MODES.find(m=>m[0]===mode)[1])+'</p><p>Prioridade: '+esc(priority)+
      '</p><form method="dialog"><button class="button ghost" value="corrigir" autofocus>Corrigir</button> <button class="button" value="confirmar">'+label+'</button></form>';
    document.body.append(dialog);
    const photo=dialog.querySelector("[data-patient-photo]");
    if(photo)void showThumbnail(photo);
    return new Promise(resolve=>{
      dialog.addEventListener("close",()=>{dialog.remove();resolve(form.isConnected&&dialog.returnValue==="confirmar");},{once:true});
      dialog.showModal();
    });
  }
  async function arrivalSubmit(form){
    if(state.busy||!canWrite())return;
    const data=new FormData(form);
    const day=form.dataset.day||"",bookingId=form.dataset.booking;
    const patient=person(String(data.get("patient_id")||""));
    const guideId=String(data.get("guide_id")||""),
      modalidade=String(data.get("modalidade")||"presencial"),
      prioridade=String(readPriority(data,"prioridade")||"Normal");
    if(!patient)return fail(form,"Selecione um paciente válido na lista de sugestões pelo nome.");
    if(!PRIORITIES.includes(priorityKey(prioridade))||guideId&&(!guide(guideId)||!guide(guideId).ativo))
      return fail(form,"Selecione um Guia ativo ou a Triagem e informe a prioridade.");
    if(!guideId&&state.visits.some(v=>v.patient_id===patient.id))
      return fail(form,"Triagem somente na primeira visita. Para atendimentos posteriores, selecione um Guia.");
    if(!MODES.some(m=>m[0]===modalidade))return fail(form,"Modalidade de atendimento inválida.");
    if(!day&&isClosed())return fail(form,"O expediente de hoje já foi encerrado.");
    if(!day&&!isShiftStarted())return fail(form,"Inicie os atendimentos na Fila Geral antes de registrar chegadas.");
    const priority=agePriority(patient.nascimento)&&prioridade==="Normal"?"Idoso":prioridade;
    const submit=form.querySelector('[type="submit"]');state.busy=true;if(submit)submit.disabled=true;
    try{
      if(!await confirmArrival(form,patient,guideId,modalidade,priority,day))return;
      if(day){
        const {error}=await client().from("barquinha_attendance_bookings").insert({service_date:day,patient_id:patient.id,guide_id:guideId||null,modalidade,prioridade:priority});
        if(error)throw error;
        state.historyDate=day;state.notice="Paciente agendado para "+fmtDay(day)+".";await load();navigateCallback("/atendimentos/historico");return;
      }
      const {data:saved,error}=await client().from("barquinha_attendance_visits")
        .insert({patient_id:patient.id,guide_id:guideId||null,modalidade,prioridade:priority,...(bookingId?{booking_id:bookingId}:{})})
        .select("id,ordem,ficha_tipo,ficha_numero,guia_nome_registro,patient_id,guide_id,service_date,modalidade,prioridade,status,created_at,status_changed_at,atendimento_iniciado_em,atendimento_finalizado_em,timer_started_at,atendimento_segundos,excluded_at,excluded_by,exclusion_reason").single();
      if(error)throw error;
      state.visits.unshift(saved);if(guideId&&!patient.guide_id)patient.guide_id=guideId;
      state.notice=guideId?"Chegada registrada. Ficha "+officialTicket(saved)+" do Guia "+
        (guide(guideId)?.nome||"")+" (chegada "+saved.ordem+").":
        "Chegada registrada na Triagem (ordem de chegada "+saved.ordem+
        "). A ficha de atendimento será emitida quando o Guia for escolhido.";
      navigateCallback("/atendimentos/fila");void reloadEvents();
    }catch(e){fail(form,e.code==="23505"&&day?"Este paciente já está agendado para essa data.":(day?"Falha ao agendar: ":"Falha ao registrar chegada: ")+(e.message||e));}
    finally{state.busy=false;if(submit?.isConnected)submit.disabled=false;}
  }
  async function reloadEvents(){
    const {data,error}=await readAllPages("barquinha_attendance_events","id,visit_id,previous_status,next_status,changed_at","changed_at",false);
    if(!error)state.events=data||[];
  }
  async function saveVisitEdit(form){
    if(!canWrite()||state.busy||!isShiftStarted())return;
    const data=new FormData(form),id=String(form.dataset.visitId||"");
    const v=state.visits.find(x=>x.id===id);
    if(!v||v.excluded_at)return fail(form,"Registro não disponível.");
    const payload={
      p_visit_id:id,
      p_patient_id:String(data.get("patient_id")||""),
      p_guide_id:String(data.get("guide_id")||"")||null,
      p_modalidade:String(data.get("modalidade")||""),
      p_prioridade:String(readPriority(data,"prioridade")||""),
      p_status:String(data.get("status")||"")
    };
    if(!person(payload.p_patient_id)||!MODES.some(m=>m[0]===payload.p_modalidade))
      return fail(form,"Revise o paciente e a modalidade.");
    if(!payload.p_guide_id&&payload.p_status!=="Aguardando")
      return fail(form,"Registros em Triagem devem permanecer como Aguardando.");
    state.busy=true;
    try{
      const {data:saved,error}=await client().rpc("barquinha_attendance_edit_visit",payload).single();
      if(error)throw error;
      Object.assign(v,saved);
      if(saved.guide_id){const p=person(saved.patient_id);if(p&&!p.guide_id)p.guide_id=saved.guide_id;}
      state.notice="Registro corrigido. A alteração foi preservada na auditoria.";
      navigateCallback("/atendimentos/paciente/"+saved.patient_id+"/"+saved.id);
    }catch(e){fail(form,"Falha ao corrigir registro: "+(e.message||e));}
    finally{state.busy=false;}
  }
  async function routeTriage(select){
    if(state.busy||!canWrite()||isClosed()||!isShiftStarted())return;
    const visit=state.visits.find(v=>v.id===select.dataset.liveRouteTriage);
    const newGuide=guide(select.value);
    if(!visit||visit.guide_id||!newGuide?.ativo)return;
    state.busy=true;select.disabled=true;
    try{
      const {data,error}=await client().rpc("barquinha_attendance_route_triage",{
        p_visit_id:visit.id,p_guide_id:newGuide.id
      }).single();
      if(error)throw error;
      if(!data||data.guide_id!==newGuide.id||!data.ficha_numero)
        throw Error("A ficha não foi confirmada pelo banco. Atualize a fila.");
      Object.assign(visit,data);
      const p=person(visit.patient_id);
      if(p&&!p.guide_id)p.guide_id=newGuide.id;
      state.notice="Paciente encaminhado da Triagem para Guia "+newGuide.nome+
        ". Ficha "+officialTicket(visit)+" emitida.";
      renderCallback();
    }catch(e){
      select.value="";
      state.notice="Não foi possível encaminhar a Triagem: "+(e.message||e)+
        ". Atualize a fila e confira o paciente antes de tentar novamente.";
      renderCallback();
    }finally{
      state.busy=false;
      if(select.isConnected)select.disabled=false;
    }
  }
  async function changeStatus(select){
    if(state.busy||!canChangeStatus()||isClosed()||!isShiftStarted()||!STATUSES.includes(select.value))return;
    const visit=state.visits.find(v=>v.id===select.dataset.liveStatus);
    if(!visit)return;
    const before=visit.status,newStatus=select.value;
    if(before===newStatus)return;
    select.disabled=true;state.busy=true;
    try{
      const {data,error}=await client().from("barquinha_attendance_visits")
        .update({status:newStatus}).eq("id",visit.id).eq("status",before)
        .select("id,status,status_changed_at,timer_started_at,atendimento_segundos,atendimento_iniciado_em,atendimento_finalizado_em").maybeSingle();
      if(error)throw error;
      if(!data)throw Error("A situação já foi alterada por outra pessoa. Atualize e tente novamente.");
      Object.assign(visit,data);
      await reloadEvents();state.notice="Situação alterada de "+before+" para "+newStatus+".";
      renderCallback();
    }catch(e){select.value=before;state.error="Não foi possível alterar a situação: "+(e.message||e);renderCallback();}
    finally{state.busy=false;if(select.isConnected)select.disabled=false;}
  }
  function arrivalPhoto(p){
    if(!p)return "";
    return patientThumbnail(p)+(p.foto_path?"":' <button type="button" class="button ghost" data-go="/atendimentos/editar-paciente/'+esc(p.id)+'">Adicionar foto no cadastro</button>');
  }
  function syncArrivalPatient(){
    const input=document?.getElementById?.("live-arrival-patient-search");
    const hidden=document?.getElementById?.("live-arrival-selected-id");
    const results=document?.getElementById?.("live-arrival-suggestions");
    if(!input)return;
    const selected=person(state.arrivalSelectedId);
    const photo=document.getElementById?.("arrival-photo");
    if(photo){photo.innerHTML=arrivalPhoto(selected);const button=photo.querySelector("button[data-patient-photo]");if(button)void showThumbnail(button);}
    const candidates=selected?[]:searchArrivalPatients(input.value);
    if(results){
      results.innerHTML=candidates.map(arrivalSuggestItem).join("");
      results.hidden=!candidates.length;
    }
    input.setAttribute?.("aria-expanded",String(candidates.length>0));
    if(hidden)hidden.value=selected?.id||"";
    const guideSelect=document?.getElementById?.("live-arrival-guide");
    const priority=document?.getElementById?.("live-arrival-priority");
    const hint=document?.getElementById?.("live-arrival-age-hint");
    if(selected){
      const mode=document.getElementById?.("live-arrival-mode");if(mode)mode.value=selected.cadastro_modalidade||"presencial";
      const last=lastVisitsByPatient().get(selected.id);
      if(guideSelect)guideSelect.value=suggestedGuide(selected,last);
      if(priority){const value=patientPriority(selected,last);priority.value=priorityKey(value);updateCustom(priority,value);}
      if(hint)hint.textContent="Classificação sugerida: "+patientPriority(selected,last)+". Ajuste se necessário.";
    }else if(hint)hint.textContent="Selecione uma sugestão para preencher automaticamente Guia e prioridade.";
  }
  function pickArrivalPatient(id){
    const p=person(id);if(!p)return;
    state.arrivalSelectedId=p.id;
    state.arrivalSearch=p.nome;
    const input=document?.getElementById?.("live-arrival-patient-search");
    if(input)input.value=p.nome;
    syncArrivalPatient();
  }
  function handleKeydown(event){
    if(event.target?.hasAttribute?.("data-chief-search")){
      const area=event.target.form.querySelector("[data-house-results]"),options=area.querySelectorAll("button");
      if(event.key==="Escape")area.replaceChildren();
      else if(event.key==="ArrowDown"&&options.length){event.preventDefault();options[0].focus();}
      else if(event.key==="Enter"&&options.length===1){event.preventDefault();options[0].click();}
      else return false;
      return true;
    }
    if(event.target?.id!=="live-arrival-patient-search")return false;
    const items=searchArrivalPatients(event.target.value);
    if(event.key==="Escape"){
      const area=document?.getElementById?.("live-arrival-suggestions");
      if(area)area.hidden=true;
      event.preventDefault();return true;
    }
    if(event.key==="ArrowDown"){
      const first=document?.querySelector?.("[data-live-patient-pick]");
      if(first){event.preventDefault();first.focus();return true;}
    }
    if(event.key==="Enter"&&items.length===1&&!state.arrivalSelectedId){
      event.preventDefault();pickArrivalPatient(items[0].id);return true;
    }
    return false;
  }
  function syncPatientForm(){
    const mode=document.getElementById("live-patient-mode")?.value||"presencial";
    const birth=document.getElementById("live-patient-birth");
    const address=document.getElementById("live-patient-address");
    const age=document.getElementById("live-patient-age");
    if(birth)birth.required=mode!=="distancia";
    if(address)address.required=mode==="distancia";
    if(age&&birth){
      const years=ageYears(birth.value);
      age.textContent=years===null?"Não informada":years+" anos"+(years>=60?" · PRIORIDADE: IDOSO":"");
    }
  }
  function rerenderSearchInput(id,target){
    const pos=target.selectionStart;
    renderCallback();
    const next=document?.getElementById?.(id);
    if(next){next.focus();try{next.setSelectionRange(pos,pos);}catch(e){}}
  }
  function handleClick(event){
    const match=selector=>event.target?.closest?.(selector);
    const cleanup=match("[data-cleanup]");
    if(cleanup){void cleanupDay(cleanup.dataset.cleanup);return true;}
    const cancel=match("[data-cancel-booking]");
    if(cancel){void cancelBooking(cancel.dataset.cancelBooking);return true;}
    const patientTab=match("[data-patient-tab]");
    if(patientTab){state.patientTab=patientTab.dataset.patientTab;state.search="";renderCallback();return true;}
    const worker=match("[data-pick-house]");
    if(worker){
      const w=staffMember(worker.dataset.pickHouse),form=worker.closest("form");
      form.elements.chefe_conga_staff_id.value=w.id;form.querySelector("[data-chief-search]").value=w.nome;
      form.querySelector("[data-house-results]").replaceChildren();return true;
    }
    const thumbnail=match("[data-patient-photo]");
    if(thumbnail){event.preventDefault();void zoomPhoto(thumbnail.dataset.patientPhoto);return true;}
    const sub=match("[data-edit-subguide]");
    if(sub){state.subguideEdit=sub.dataset.editSubguide;renderCallback();return true;}
    const year=match("[data-calendar-year]");
    if(year){state.calendarYear=Number(year.dataset.calendarYear);renderCallback();return true;}
    if(match("[data-calendar-edit]")){state.calendarEditing=!state.calendarEditing;renderCallback();return true;}
    const date=match("[data-calendar-day]");
    if(date){
      if(state.calendarEditing&&canWrite())void toggleScheduled(date.dataset.calendarDay);
      else{state.historyDate=date.dataset.calendarDay;state.historyReportVisible=false;renderCallback();}
      return true;
    }
    const view=match("[data-live-history-view]");
    if(view){state.rotation=view.dataset.liveHistoryView==="rotation";if(state.rotation)refresh();else renderCallback();return true;}
    if(match("[data-live-start-test]")){void startDay(true);return true;}
    if(match("[data-live-archive]")){void archiveTestDay();return true;}
    const candidate=match("[data-live-patient-pick]");
    if(candidate){event.preventDefault();pickArrivalPatient(candidate.dataset.livePatientPick);return true;}
    if(match("[data-live-refresh]")){event.preventDefault();refresh();return true;}
    const tab=match("[data-live-tab]");
    if(tab){event.preventDefault();state.profileTab=tab.dataset.liveTab;renderCallback();return true;}
    const editGuide=match("[data-live-guide-edit]");
    if(editGuide){event.preventDefault();state.guideEditingId=guide(editGuide.dataset.liveGuideEdit)?.id||null;renderCallback();return true;}
    if(match("[data-live-guide-cancel]")){event.preventDefault();state.guideEditingId=null;renderCallback();return true;}
    const editStaff=match("[data-live-staff-edit]");
    if(editStaff){event.preventDefault();state.staffEditingId=editStaff.dataset.liveStaffEdit;renderCallback();return true;}
    if(match("[data-live-staff-cancel]")){event.preventDefault();state.staffEditingId=null;renderCallback();return true;}
    const removeTeam=match("[data-live-team-remove]");
    if(removeTeam){event.preventDefault();void removeDayTeam(removeTeam.dataset.liveTeamRemove);return true;}
    const devExclude=match("[data-live-developer-exclude]");
    if(devExclude){event.preventDefault();void developerExcludeVisit(devExclude.dataset.liveDeveloperExclude);return true;}
    if(match("[data-live-reopen-day]")){event.preventDefault();void reopenDay();return true;}
    const editWorker=match("[data-live-worker-edit]");
    if(editWorker){event.preventDefault();state.workerEditingId=editWorker.dataset.liveWorkerEdit;renderCallback();return true;}
    const addWorker=match("[data-live-worker-guide]");
    if(addWorker){
      event.preventDefault();state.workerGuideId=addWorker.dataset.liveWorkerGuide;
      state.workerEditingId=null;renderCallback();return true;
    }
    if(match("[data-live-worker-cancel]")){
      event.preventDefault();state.workerEditingId=null;renderCallback();return true;
    }
    if(match("[data-live-history-clear]")){
      event.preventDefault();
      state.historyDate="";state.historyGuide="todos";state.historyPatient="";
      state.historyReportVisible=false;state.historyIncludeExcluded=false;renderCallback();return true;
    }
    if(match("[data-live-history-generate]")){
      event.preventDefault();if(historyMatches().some(v=>!v.excluded_at)){
        state.historyReportVisible=true;renderCallback();
      }return true;
    }
    if(match("[data-live-history-xlsx]")){event.preventDefault();exportHistoryXlsx();return true;}
    const photo=match("[data-live-remove-photo]");
    if(photo){event.preventDefault();void removePatientPhoto(photo.dataset.liveRemovePhoto);return true;}
    if(match("[data-live-camera-start]")){event.preventDefault();void startWebcam();return true;}
    if(match("[data-live-camera-capture]")){event.preventDefault();void captureWebcam();return true;}
    if(match("[data-live-camera-stop]")){event.preventDefault();stopWebcam();return true;}
    if(match("[data-live-start-day]")){event.preventDefault();void startDay();return true;}
    if(match("[data-live-close-day]")){event.preventDefault();void closeDay();return true;}
    if(match("[data-live-print]")){event.preventDefault();window.print();return true;}
    return false;
  }
  function handleSubmit(event){
    const form=event.target;
    if(form?.dataset?.subguideParent){event.preventDefault();void saveSubguide(form);return true;}
    if(form?.id==="live-patient-form"){event.preventDefault();void patientSubmit(form);return true;}
    if(form?.id==="live-guide-form"){event.preventDefault();void guideSubmit(form);return true;}
    if(form?.id==="live-staff-form"){event.preventDefault();void saveStaff(form);return true;}
    if(form?.dataset?.teamForm){event.preventDefault();void addDayTeam(form);return true;}
    if(form?.id==="live-worker-form"){event.preventDefault();void workerSubmit(form);return true;}
    if(form?.id==="live-visit-edit-form"){event.preventDefault();void saveVisitEdit(form);return true;}
    if(form?.id==="live-arrival-form"){event.preventDefault();void arrivalSubmit(form);return true;}
    return false;
  }
  function handleChange(event){
    const target=event.target;
    if(["prioridade","prioridade_cadastro"].includes(target?.name)){updateCustom(target);return true;}
    if(target?.dataset?.rotationFilter){state.rotationFilters[target.dataset.rotationFilter]=target.value;renderCallback();return true;}
    if(target?.id==="live-guide-filter"){state.filter=target.value;renderCallback();return true;}
    if(target?.id==="live-team-date"){state.teamDate=target.value||currentDay();renderCallback();return true;}
    if(target?.id==="live-history-date"){
      state.historyDate=target.value;state.historyReportVisible=false;renderCallback();return true;
    }
    if(target?.id==="live-history-guide"){
      state.historyGuide=target.value;state.historyReportVisible=false;renderCallback();return true;
    }
    if(target?.id==="live-history-excluded"){
      state.historyIncludeExcluded=!!target.checked;state.historyReportVisible=false;renderCallback();return true;
    }
    if(target?.name==="foto"){state.webcamBlob=null;return true;}
    if(target?.id==="live-patient-mode"||target?.id==="live-patient-birth"){syncPatientForm();return true;}
    if(target?.matches?.("[data-live-route-triage]")){void routeTriage(target);return true;}
    if(target?.matches?.("[data-live-status]")){void changeStatus(target);return true;}
    return false;
  }
  function handleInput(event){
    const t=event.target;
    if(t?.dataset?.contactMask){
      const before=t.value,index=t.selectionStart??before.length,count=cpfDigits(before.slice(0,index)).length;
      const after=t.dataset.contactMask==="cpf"?formatCpf(before):formatPhone(before);
      if(after!==before){
        t.value=after;
        let pos=0,seen=0;
        while(pos<after.length&&seen<count){if(/[0-9]/.test(after[pos]))seen++;pos++;}
        t.setSelectionRange(pos,pos);
      }
      return true;
    }
    if(t?.hasAttribute?.("data-chief-search")){
      t.form.elements.chefe_conga_staff_id.value="";
      const people=houseStaff().filter(w=>w.ativo).map(w=>({...w,cpf:person(w.patient_id)?.cpf}));
      t.form.querySelector("[data-house-results]").innerHTML=searchArrivalPatients(t.value,people).map(w=>
        '<button class="attendance-arrival-option" type="button" data-pick-house="'+esc(w.id)+'">'+esc(w.nome)+'</button>').join("");
      return true;
    }
    if(t?.id==="live-patient-birth"||t?.id==="live-patient-mode"){syncPatientForm();return true;}
    if(t?.id==="live-arrival-patient-search"){
      state.arrivalSelectedId="";state.arrivalSearch=t.value;
      const guideEl=document?.getElementById?.("live-arrival-guide");
      const priorityEl=document?.getElementById?.("live-arrival-priority");
      if(guideEl)guideEl.value="";
      if(priorityEl){priorityEl.value="Normal";updateCustom(priorityEl,"Normal");}
      syncArrivalPatient();return true;
    }
    if(t?.id==="live-queue-search"){
      state.queueSearch=t.value;rerenderSearchInput("live-queue-search",t);return true;
    }
    if(t?.id==="live-history-patient"){
      state.historyPatient=t.value;state.historyReportVisible=false;
      rerenderSearchInput("live-history-patient",t);return true;
    }
    if(t?.id!=="live-patient-search")return false;
    state.search=t.value;rerenderSearchInput("live-patient-search",t);return true;
  }
  let checkingRevision=false;
  async function syncQuietly(){
    if(checkingRevision||!state.loaded||!state.access||state.loading||state.busy||document.activeElement?.closest?.("form"))return;
    checkingRevision=true;
    const id=state.userId;
    try{
      const {data,error}=await client().from("barquinha_attendance_revision").select("revision").maybeSingle();
      if(!error&&id===state.userId&&data?.revision!==state.revision)await load();
    }finally{checkingRevision=false;}
  }
  window.AttendanceLive={connect,page,handleClick,handleSubmit,handleChange,handleInput,handleKeydown,tickTimers,syncQuietly,clear:()=>resetFor(null)};
})();