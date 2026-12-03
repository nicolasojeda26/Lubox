(() => {
  const STORAGE_KEY = 'lubox-cross-v1';
  const SYNC_KEY = 'lubox-cross-sync';
  const BASE_KEY = 'lubox-cross-base';
  const DB_NAME = 'lubox-cross-files';
  const BILLING_DAYS = 30;
  const {normalizePhone, formatPhone} = window.LuboxPhone;
  let remoteAuthenticated = false;
  let remoteLoading = false;
  let remoteSaving = false;
  let saveAgain = false;
  let changeSeq = 0;
  let cloudSaveTimer = null;
  let sync = loadSync();
  let whatsappLog = new Map();
  const receiptUrls = new Map();
  let state = loadState();
  let selectedFile = null;
  let selectedPreviewUrl = null;
  let deferredInstallPrompt = null;
  let toastTimer;
  const $ = (selector, root = document) => root.querySelector(selector);
  const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];

  function localISO(date = new Date()) {
    const d = new Date(date.getTime() - date.getTimezoneOffset() * 60000);
    return d.toISOString().slice(0, 10);
  }
  function shiftDate(days) { const d = new Date(); d.setDate(d.getDate() + days); return localISO(d); }
  function dateOffset(days) { const d = new Date(); d.setDate(d.getDate() - days); return localISO(d); }
  function seedState() {
    const students = [
      {id:'s1',name:'Sofía Martínez',phone:'11 4582 9031',plan:'Libre · mensual',fee:35000,lastPayment:dateOffset(12)},
      {id:'s2',name:'Tomás Fernández',phone:'11 6091 7430',plan:'3 veces por semana',fee:32000,lastPayment:dateOffset(45)},
      {id:'s3',name:'Camila Rodríguez',phone:'11 3177 2608',plan:'Libre · mensual',fee:35000,lastPayment:dateOffset(30)},
      {id:'s4',name:'Mateo González',phone:'11 5530 8142',plan:'2 veces por semana',fee:28000,lastPayment:dateOffset(38)},
      {id:'s5',name:'Valentina López',phone:'11 3884 1095',plan:'Libre · mensual',fee:35000,lastPayment:dateOffset(4)},
      {id:'s6',name:'Joaquín Díaz',phone:'11 2675 8890',plan:'3 veces por semana',fee:32000,lastPayment:dateOffset(55)},
      {id:'s7',name:'Lucía Benítez',phone:'11 4460 5127',plan:'2 veces por semana',fee:28000,lastPayment:dateOffset(22)}
    ];
    const payments = [
      {id:'p1',studentId:'s5',date:dateOffset(4),amount:35000,note:'Transferencia',receiptId:null},
      {id:'p2',studentId:'s1',date:dateOffset(12),amount:35000,note:'Cuota mensual',receiptId:null},
      {id:'p3',studentId:'s4',date:dateOffset(38),amount:28000,note:'',receiptId:null},
      {id:'p4',studentId:'s3',date:dateOffset(30),amount:35000,note:'',receiptId:null}
    ];
    return {students,payments,settings:defaultSettings(),demo:true};
  }
  function defaultSettings() { return {whatsappRemindersEnabled:false,reminderDays:14}; }
  function loadSync() { try { return {version:null,dirty:false,...JSON.parse(localStorage.getItem(SYNC_KEY)||'{}')}; } catch { return {version:null,dirty:false}; } }
  function saveSync() { try { localStorage.setItem(SYNC_KEY,JSON.stringify(sync)); } catch {} }
  function storeLocal() { try { localStorage.setItem(STORAGE_KEY,JSON.stringify(state)); return true; } catch { showToast('El almacenamiento del dispositivo está lleno: no se pudo guardar.'); return false; } }
  function normalizeState(value) {
    value.students=Array.isArray(value.students)?value.students:[];
    value.payments=Array.isArray(value.payments)?value.payments:[];
    value.settings={...defaultSettings(),...(value.settings||{})};
    value.students.forEach(s=>{s.whatsappOptIn=Boolean(s.whatsappOptIn);delete s.lastReminderForDueDate;});
    if(typeof value.demo!=='boolean')value.demo=!(value.students.some(s=>!/^s[1-7]$/.test(s.id))||value.payments.some(p=>!/^p[1-4]$/.test(p.id)));
    return value;
  }
  function loadState() {
    try { const saved = localStorage.getItem(STORAGE_KEY); if (saved) { const parsed = JSON.parse(saved); if (parsed.students && parsed.payments) return normalizeState(parsed); } } catch {}
    const fresh = seedState(); localStorage.setItem(STORAGE_KEY, JSON.stringify(fresh)); return fresh;
  }
  function persist() {
    storeLocal();
    if(state.demo)return;
    changeSeq++;
    if(!sync.dirty){sync.dirty=true;saveSync();}
    if(remoteAuthenticated&&!remoteLoading){clearTimeout(cloudSaveTimer);cloudSaveTimer=setTimeout(saveRemoteState,650);}
  }
  function escapeHTML(value = '') { return String(value).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c])); }
  function formatDate(iso) {
    if (!iso) return '—';
    const [y,m,d] = iso.split('-').map(Number);
    return new Date(y,m-1,d).toLocaleDateString('es-AR',{day:'2-digit',month:'short',year:'numeric'}).replace('.', '');
  }
  function money(value) { return new Intl.NumberFormat('es-AR',{style:'currency',currency:'ARS',maximumFractionDigits:0}).format(Number(value)||0); }
  function dayDiff(fromISO, toISO = localISO()) {
    if (!fromISO) return 9999;
    const [fy,fm,fd] = fromISO.split('-').map(Number), [ty,tm,td] = toISO.split('-').map(Number);
    return Math.round((Date.UTC(ty,tm-1,td)-Date.UTC(fy,fm-1,fd))/86400000);
  }
  function dueISO(student) {
    if (!student.lastPayment) return '';
    const [y,m,d] = student.lastPayment.split('-').map(Number);
    return new Date(Date.UTC(y,m-1,d+Math.max(1,Number(student.billingDays)||BILLING_DAYS))).toISOString().slice(0,10);
  }
  function reminderThreshold() { const v=Number(state.settings?.reminderDays); return Number.isFinite(v)?Math.max(0,Math.min(180,Math.round(v))):14; }
  function studentStatus(student) {
    if (!student.lastPayment) return {key:'unpaid',label:'Sin pagos',detail:'Sin pagos registrados'};
    const overdue = dayDiff(dueISO(student));
    const threshold=reminderThreshold();
    if (overdue > threshold) return {key:'late',label:'Atrasada',detail:`${overdue} días de atraso`};
    if (overdue > 0) return {key:'grace',label:'Vencida',detail:`${overdue} ${overdue === 1 ? 'día' : 'días'} de atraso`};
    if (overdue >= -7) return {key:'soon',label:overdue === 0 ? 'Vence hoy' : 'Vence pronto',detail:overdue === 0 ? 'Vence hoy' : `Vence en ${Math.abs(overdue)} días`};
    return {key:'current',label:'Al día',detail:'Cuota vigente'};
  }
  function statusPill(student) {
    const s=studentStatus(student); const cls=s.key==='late'?'status-late':s.key==='current'?'status-current':s.key==='grace'?'status-grace':s.key==='unpaid'?'status-neutral':'status-soon';
    return `<span class="status ${cls}"><i></i>${escapeHTML(s.label.toUpperCase())}</span>`;
  }
  function initials(name='?') { return name.trim().split(/\s+/).slice(0,2).map(x=>x[0]||'').join('').toUpperCase(); }
  function person(student, index=0) {
    const avatarClass=['','pinkish','yellowish'][index%3];
    return `<div class="person"><span class="person-avatar ${avatarClass}">${escapeHTML(initials(student.name))}</span><span class="person-info"><b>${escapeHTML(student.name)}</b><small>${escapeHTML(student.phone?formatPhone(normalizePhone(student.phone)||student.phone):'Sin teléfono')}</small></span></div>`;
  }
  function whatsappLink(student) {
    const number=normalizePhone(student.phone);if(!number)return '';
    return `https://wa.me/${number}?text=${encodeURIComponent(reminderMessage(student))}`;
  }
  // Mismo texto que la plantilla aprobada en Meta (lubox_cuota_atrasada).
  // ---- Textos de los avisos (editables desde Avisos → Editar mensaje) ----
  const DEFAULT_MESSAGES={
    late:'Hola {nombre}, tu cuota está vencida hace {dias}. Te escribimos de Lubox Cross para que, cuando puedas, regularices tu situación en el gimnasio o nos envíes el comprobante por este medio. Si ya abonaste, desestimá este mensaje. ¡Gracias!',
    soon:'Hola {nombre}, te recordamos que tu cuota de Lubox Cross {cuando}. Podés abonarla en el gimnasio o enviarnos el comprobante por este medio. Si ya abonaste, desestimá este mensaje. ¡Gracias!'
  };
  const MESSAGE_SETTING={late:'messageLate',soon:'messageSoon'};
  const MESSAGE_TAGS=[
    ['{nombre}','Nombre','Martina'],
    ['{nombre_completo}','Nombre y apellido','Martina López'],
    ['{dias}','Días de atraso','20 días'],
    ['{cuando}','Cuándo vence','vence mañana'],
    ['{vencimiento}','Fecha de vencimiento','06/12'],
    ['{monto}','Valor de la cuota','$ 33.000']
  ];
  function messageTemplate(kind) { const t=state.settings?.[MESSAGE_SETTING[kind]];return typeof t==='string'&&t.trim()?t:DEFAULT_MESSAGES[kind]; }
  function fillMessage(template,student) {
    const name=String(student.name||'').trim(),first=name.split(/\s+/)[0]||'';
    const overdue=Math.max(0,dayDiff(dueISO(student)));
    const [,m,d]=(dueISO(student)||'--').split('-');
    const values={nombre:first,nombre_completo:name,dias:`${overdue} ${overdue===1?'día':'días'}`,cuando:dueWords(student),vencimiento:d&&m?`${d}/${m}`:'',monto:student.fee?money(student.fee):''};
    return template.replace(/\{(nombre_completo|nombre|dias|cuando|vencimiento|monto)\}/gi,(_,key)=>values[key.toLowerCase()]).replace(/[ \t]{2,}/g,' ').trim();
  }
  function reminderMessage(student) { return fillMessage(messageTemplate('late'),student); }
  // Aviso preventivo: unos días antes de que venza la cuota.
  function preReminderDays() { const v=Number(state.settings?.preReminderDays); return Number.isFinite(v)?Math.max(1,Math.min(10,Math.round(v))):3; }
  function dueWords(student) {
    const left=-dayDiff(dueISO(student));
    if(left<0){const ago=-left;return `venció hace ${ago} ${ago===1?'día':'días'}`;}
    if(left===0)return 'vence hoy';
    if(left===1)return 'vence mañana';
    const [y,m,d]=dueISO(student).split('-').map(Number);
    const weekday=new Date(y,m-1,d).toLocaleDateString('es-AR',{weekday:'long'});
    return `vence el ${weekday} ${String(d).padStart(2,'0')}/${String(m).padStart(2,'0')} (en ${left} días)`;
  }
  function preReminderMessage(student) { return fillMessage(messageTemplate('soon'),student); }
  // ---- Avisos del día (se envían a mano desde el WhatsApp del gimnasio) ----
  // Dos tipos: 'late' (cuota atrasada) y 'soon' (vence en los próximos días).
  const NOTICE={
    late:{sent:'manualReminder',skip:'skipReminder',message:reminderMessage,
      candidates:()=>state.students.filter(s=>studentStatus(s).key==='late'),
      detail:s=>{const d=dayDiff(dueISO(s));return `${d} ${d===1?'día':'días'} de atraso`;},
      empty:'✓ No hay cuotas atrasadas para avisar.'},
    soon:{sent:'preReminder',skip:'preSkip',message:preReminderMessage,
      candidates:()=>state.students.filter(s=>{const d=dayDiff(dueISO(s));return s.lastPayment&&d<=0&&d>=-preReminderDays();}),
      detail:s=>{const w=dueWords(s);return w.charAt(0).toUpperCase()+w.slice(1);},
      empty:'✓ No hay cuotas por vencer para avisar.'}
  };
  let noticeTab='late';
  function noticeRecord(student,kind,field) { const r=student[NOTICE[kind][field]];return r&&r.dueDate===dueISO(student)?r:null; }
  function manualSentFor(student) { return noticeRecord(student,'late','sent'); }
  function skippedFor(student) { return noticeRecord(student,'late','skip'); }
  function noticeCandidates(kind='late') {
    return NOTICE[kind].candidates().filter(s=>normalizePhone(s.phone)&&!s.whatsappOptOutAt)
      .sort((a,b)=>kind==='late'?dayDiff(dueISO(b))-dayDiff(dueISO(a)):dueISO(a).localeCompare(dueISO(b))||a.name.localeCompare(b.name,'es'));
  }
  function pendingNotices(kind='late') { return noticeCandidates(kind).filter(s=>!noticeRecord(s,kind,'sent')&&!noticeRecord(s,kind,'skip')); }
  function noticeLink(student,kind) {
    const number=normalizePhone(student.phone);if(!number)return '';
    return `https://wa.me/${number}?text=${encodeURIComponent(NOTICE[kind].message(student))}`;
  }
  function renderNotices() {
    const kind=noticeTab,cfg=NOTICE[kind];
    const all=noticeCandidates(kind),sentOf=s=>noticeRecord(s,kind,'sent'),skipOf=s=>noticeRecord(s,kind,'skip');
    const pending=all.filter(s=>!sentOf(s)&&!skipOf(s)),done=all.filter(s=>sentOf(s)),skipped=all.filter(s=>!sentOf(s)&&skipOf(s));
    $$('[data-notice-tab]').forEach(b=>{const on=b.dataset.noticeTab===kind;b.classList.toggle('active',on);b.setAttribute('aria-selected',on);});
    $('#notice-tab-late-count').textContent=pendingNotices('late').length;
    $('#notice-tab-soon-count').textContent=pendingNotices('soon').length;
    $('#notice-tab-soon-label').textContent=`Por vencer · ${preReminderDays()} días`;
    const gym=state.settings.gymWhatsapp?formatPhone(normalizePhone(state.settings.gymWhatsapp)):'';
    $('#notice-from').innerHTML=(kind==='soon'?`Recordatorio para quienes tienen la cuota por vencer en los próximos ${preReminderDays()} días. `:'')+(gym?`Se envían desde el WhatsApp abierto en este dispositivo. Usá el del gimnasio: <b>${escapeHTML(gym)}</b>.`:'Se envían desde el WhatsApp abierto en este dispositivo. Cargá el número del gimnasio en la configuración de avisos.');
    const row=(s,state_)=>{
      const rec=state_==='sent'?sentOf(s):null;
      const when=rec?new Date(rec.sentAt).toLocaleString('es-AR',{day:'2-digit',month:'2-digit',hour:'2-digit',minute:'2-digit'}):'';
      const who=`<div class="notice-who"><b>${escapeHTML(s.name)}</b><span>${escapeHTML(cfg.detail(s))} · ${escapeHTML(formatPhone(normalizePhone(s.phone)))}</span></div>`;
      const id=escapeHTML(s.id);
      if(state_==='skip')return `<li class="notice-row sent">${who}<span class="notice-skipped">No se avisa</span><button class="link-button notice-undo" type="button" data-notice-unskip="${id}">Volver a la lista</button></li>`;
      if(state_==='sent')return `<li class="notice-row sent">${who}<span class="notice-done">✓ Avisado ${escapeHTML(when)}</span><button class="link-button notice-undo" type="button" data-notice-undo="${id}">Deshacer</button></li>`;
      return `<li class="notice-row">${who}<div class="notice-actions"><a class="button button-primary notice-send" href="${escapeHTML(noticeLink(s,kind))}" target="_blank" rel="noopener" data-notice-send="${id}">Enviar por WhatsApp <span>↗</span></a><button class="button button-quiet notice-skip" type="button" data-notice-skip="${id}">No avisar</button></div></li>`;
    };
    $('#notice-pending').innerHTML=pending.length?pending.map(s=>row(s,null)).join(''):`<li class="notice-empty">${cfg.empty}</li>`;
    $('#notice-done-title').classList.toggle('hidden',done.length===0);
    $('#notice-done').innerHTML=done.map(s=>row(s,'sent')).join('');
    $('#notice-skip-title').classList.toggle('hidden',skipped.length===0);
    $('#notice-skip').innerHTML=skipped.map(s=>row(s,'skip')).join('');
    $('#notice-count').textContent=pendingNotices('late').length+pendingNotices('soon').length;
    if($('#message-editor').open||editorKind!==noticeTab)renderMessageEditor();
  }
  // Editor del mensaje de la pestaña actual, con vista previa en vivo.
  let editorKind=null;
  function sampleStudent(kind) {
    const real=pendingNotices(kind)[0]||noticeCandidates(kind)[0];
    if(real)return real;
    const due=new Date();due.setDate(due.getDate()+(kind==='soon'?1:20));
    const last=new Date(due);last.setDate(last.getDate()-BILLING_DAYS);
    return {name:'Martina López',fee:33000,lastPayment:localISO(last),phone:''};
  }
  function renderMessageEditor(force) {
    const kind=noticeTab,box=$('#message-text');
    if(force||editorKind!==kind){box.value=messageTemplate(kind);editorKind=kind;}
    $('#message-editor-title').textContent=kind==='soon'?'Mensaje de "Por vencer"':'Mensaje de "Atrasadas"';
    const example=sampleStudent(kind);
    $('#message-preview-who').textContent=example.phone?example.name:'un alumno de ejemplo';
    $('#message-preview').textContent=fillMessage(box.value.trim()?box.value:DEFAULT_MESSAGES[kind],example);
    const changed=box.value!==messageTemplate(kind);
    $('#message-save').disabled=!changed||!box.value.trim();
    $('#message-dirty').classList.toggle('hidden',!changed);
    $('#message-reset').classList.toggle('hidden',box.value===DEFAULT_MESSAGES[kind]);
    $('#message-count').textContent=`${box.value.length}/1000`;
  }
  function insertTag(tag) {
    const box=$('#message-text'),start=box.selectionStart??box.value.length,end=box.selectionEnd??start;
    const before=box.value.slice(0,start),after=box.value.slice(end);
    const pad=before&&!/\s$/.test(before)?' ':'';
    box.value=(before+pad+tag+after).slice(0,1000);
    const pos=(before+pad+tag).length;box.focus();box.setSelectionRange(pos,pos);renderMessageEditor();
  }
  function saveMessage() {
    const kind=noticeTab,text=$('#message-text').value.trim();
    if(!text){showToast('El mensaje no puede quedar vacío.');return;}
    const key=MESSAGE_SETTING[kind];
    if(text===DEFAULT_MESSAGES[kind])delete state.settings[key];else state.settings[key]=text;
    persist();render();renderNotices();renderMessageEditor(true);
    showToast('Mensaje guardado. Los próximos avisos salen con este texto.');
  }
  function openNotices(kind) {
    noticeTab=kind==='soon'||kind==='late'?kind:(pendingNotices('late').length||!pendingNotices('soon').length?'late':'soon');
    renderNotices(); $('#sidebar').classList.remove('open'); $('#notice-modal').showModal();
  }
  function setNoticeRecord(id,field,value) {
    const student=state.students.find(s=>s.id===id);if(!student)return;
    const key=NOTICE[noticeTab][field];
    if(value)student[key]={dueDate:dueISO(student),[field==='sent'?'sentAt':'at']:new Date().toISOString()};else delete student[key];
    persist();render();renderNotices();
  }
  function skipNotice(id,skip) { setNoticeRecord(id,'skip',skip); }
  function markNotice(id,sent) { setNoticeRecord(id,'sent',sent); }
  // Botón para escribirle a mano desde el WhatsApp del celular (no depende del aviso automático).
  function whatsappAction(student) {
    const key=studentStatus(student).key;
    if(!['grace','late'].includes(key))return '';
    const link=whatsappLink(student);if(!link)return '';
    return `<a class="row-action" title="Escribirle por WhatsApp" href="${escapeHTML(link)}" target="_blank" rel="noopener">☏</a>`;
  }
  const DELIVERY_LABELS={accepted:'Aviso enviado',sent:'Aviso enviado',delivered:'Aviso entregado',read:'Aviso leído',failed:'Aviso fallido'};
  function reminderBadge(student) {
    const manual=manualSentFor(student);
    if(manual)return `<small class="reminder-note ok">Avisado por WhatsApp · ${new Date(manual.sentAt).toLocaleDateString('es-AR',{day:'2-digit',month:'2-digit'})}</small>`;
    if(skippedFor(student))return '<small class="reminder-note">No se avisa por este vencimiento</small>';
    if(!state.settings.whatsappRemindersEnabled)return normalizePhone(student.phone)?'<small class="reminder-note warn">Aviso pendiente</small>':'<small class="reminder-note warn">Sin teléfono para avisar</small>';
    if(!student.whatsappOptIn)return '<small class="reminder-note">Sin aviso automático (no aceptó)</small>';
    if(!normalizePhone(student.phone))return '<small class="reminder-note warn">Teléfono inválido para WhatsApp</small>';
    const entry=whatsappLog.get(`${student.id}|${dueISO(student)}`);
    if(!entry)return state.settings.whatsappRemindersEnabled?'<small class="reminder-note">Aviso automático pendiente</small>':'<small class="reminder-note">Avisos automáticos desactivados</small>';
    const failed=entry.status==='failed'||entry.delivery_status==='failed';
    const label=failed?'Aviso fallido':DELIVERY_LABELS[entry.delivery_status]||(entry.status==='pending'?'Enviando aviso…':'Aviso enviado');
    const when=entry.sent_at?` · ${new Date(entry.sent_at).toLocaleDateString('es-AR',{day:'2-digit',month:'2-digit'})}`:'';
    return `<small class="reminder-note ${failed?'warn':'ok'}" title="${escapeHTML(entry.delivery_error||entry.error||'')}">${label}${when}</small>`;
  }
  function paymentStudent(payment) { return state.students.find(s=>s.id===payment.studentId); }
  function sortedPayments() { return [...state.payments].sort((a,b)=>b.date.localeCompare(a.date)); }

  function render() {
    const counts={current:0,soon:0,grace:0,late:0,unpaid:0};
    state.students.forEach(s=>counts[studentStatus(s).key]++);
    $('#stat-total').textContent=state.students.length; $('#stat-current').textContent=counts.current;
    $('#stat-soon').textContent=counts.soon; $('#stat-late').textContent=counts.late;
    $('#late-count').textContent=counts.late; $('#nav-students').textContent=state.students.length;
    const lateCount=pendingNotices('late').length,soonCount=pendingNotices('soon').length,pendingCount=lateCount+soonCount;
    $$('.whatsapp-count').forEach(el=>{el.textContent=pendingCount;el.classList.toggle('hidden',pendingCount===0);});
    $('#notices-open-count').textContent=lateCount;$('#notices-open').classList.toggle('hidden',lateCount===0);
    $('#notices-soon-count').textContent=soonCount;$('#notices-soon').classList.toggle('hidden',soonCount===0);
    const threshold=reminderThreshold();
    const lateText=threshold===0?'Cuota vencida':`Más de ${threshold} ${threshold===1?'día':'días'} de vencida`;
    $('#late-caption').textContent=threshold===0?'Desde el día siguiente al vencimiento':`Más de ${threshold} ${threshold===1?'día':'días'} desde su vencimiento`;
    $('#late-empty-caption').textContent=threshold===0?'No hay cuotas vencidas.':`No hay cuotas con más de ${threshold} ${threshold===1?'día':'días'} de atraso.`;
    $('#stat-late-caption').textContent=lateText;
    renderLate(); renderRecent(); renderStudents(); renderDues(); renderReceipts(); renderPaymentSelect();
    $('#today-label').textContent=new Date().toLocaleDateString('es-AR',{weekday:'short',day:'numeric',month:'short',year:'numeric'}).replace('.', '');
  }
  function renderLate() {
    const late=state.students.filter(s=>studentStatus(s).key==='late').sort((a,b)=>dayDiff(dueISO(b))-dayDiff(dueISO(a)));
    $('#late-table').innerHTML=late.slice(0,5).map((s,i)=>`<tr class="status-row-late"><td class="c-person">${person(s,i)}</td><td class="c-plan">${escapeHTML(s.plan||'—')}</td><td class="c-due" data-label="Venció">${formatDate(dueISO(s))}</td><td class="late-days c-late">${studentStatus(s).detail}<br>${reminderBadge(s)}</td><td class="c-actions">${whatsappAction(s)}<button class="row-action" title="Registrar pago" aria-label="Registrar pago" data-pay="${s.id}">＋</button></td></tr>`).join('');
    $('#late-empty').classList.toggle('hidden',late.length>0); $('.attention-panel .table-wrap').classList.toggle('hidden',late.length===0);
  }
  function paymentRow(p, compact=false) {
    const s=paymentStudent(p); if (!s) return '';
    return compact?`<div class="recent-item"><span class="pay-check">✓</span>${person(s,Math.abs(s.name.length))}<span class="recent-date">${formatDate(p.date)}</span><span class="recent-amount">${money(p.amount)}<small> ARS</small>${p.note?`<div class="recent-note">${escapeHTML(p.note)}</div>`:''}</span></div>`:'';
  }
  function renderRecent() {
    const list=sortedPayments().slice(0,4); $('#recent-list').innerHTML=list.map(p=>paymentRow(p,true)).join('');
    $('#payments-empty').classList.toggle('hidden',list.length>0); $('#recent-list').classList.toggle('hidden',list.length===0);
  }
  function rosterRows(items, type) {
    return items.map((s,i)=>`<tr class="status-row-${studentStatus(s).key}"><td class="c-person">${person(s,i)}</td><td class="c-plan">${escapeHTML(s.plan||'—')}<br><small class="muted">${s.fee?money(s.fee):'Sin valor definido'}</small></td><td class="c-last" data-label="Último pago">${formatDate(s.lastPayment)}</td><td class="c-due" data-label="Vence">${formatDate(dueISO(s))}</td><td class="c-status">${statusPill(s)}<small class="status-detail">${escapeHTML(studentStatus(s).detail)}</small></td><td class="c-actions">${whatsappAction(s)}<button class="row-action" title="Editar alumno" aria-label="Editar alumno" data-edit="${s.id}">✎</button><button class="row-action" title="Registrar pago" aria-label="Registrar pago" data-pay="${s.id}">＋</button></td></tr>`).join('');
  }
  function filterStudents(query, filter) {
    const q=query.trim().toLocaleLowerCase('es');
    const qDigits=q.replace(/\D/g,'');
    return state.students.filter(s=>{
      const text=normalize(`${s.name} ${s.plan||''}`);
      const matches=!q||text.includes(normalize(q))||(qDigits.length>=3&&String(s.phone||'').replace(/\D/g,'').includes(qDigits));
      const key=studentStatus(s).key;
      return matches&&(filter==='all'||key===filter||(filter==='owing'&&(key==='grace'||key==='late')));
    }).sort(urgencySort(filter));
  }
  // Orden útil según el filtro: lo más urgente primero.
  function urgencySort(filter) {
    const byName=(a,b)=>a.name.localeCompare(b.name,'es');
    if(filter==='current'||filter==='soon')return (a,b)=>dueISO(a).localeCompare(dueISO(b))||byName(a,b);
    if(filter==='grace'||filter==='late'||filter==='owing')return (a,b)=>dueISO(a).localeCompare(dueISO(b))||byName(a,b);
    const rank={late:0,grace:1,soon:2,unpaid:3,current:4};
    return (a,b)=>rank[studentStatus(a).key]-rank[studentStatus(b).key]||dueISO(a).localeCompare(dueISO(b))||byName(a,b);
  }
  const FILTERS=[['all','Todos'],['owing','Deben'],['late','Atrasadas'],['grace','Vencidas'],['soon','Vencen pronto'],['current','Al día'],['unpaid','Sin pagos']];
  function statusCounts() {
    const c={all:state.students.length,current:0,soon:0,grace:0,late:0,unpaid:0,owing:0};
    state.students.forEach(s=>{const k=studentStatus(s).key;c[k]++;if(k==='grace'||k==='late')c.owing++;});
    return c;
  }
  function renderChips(prefix) {
    const box=$(`[data-chips-for="${prefix}"]`);if(!box)return;
    const current=$(`#${prefix}-filter`).value,c=statusCounts();
    box.innerHTML=FILTERS.filter(([k])=>k==='all'||c[k]>0||k===current).map(([k,label])=>`<button type="button" role="tab" class="chip chip-${k}${k===current?' active':''}" aria-selected="${k===current}" data-filter="${k}">${label} <b>${c[k]}</b></button>`).join('');
    const active=$('.chip.active',box);if(active)box.scrollLeft=Math.max(0,active.offsetLeft-box.offsetLeft-12);
  }
  function applyFilter(prefix,value) {
    $(`#${prefix}-filter`).value=value;
    if(prefix==='student')renderStudents();else renderDues();
  }
  function renderStudents() {
    renderChips('student');
    const search=$('#student-search').value,filter=$('#student-filter').value,rows=filterStudents(search,filter);
    $('#student-table').innerHTML=rosterRows(rows,'students'); $('#students-empty').classList.toggle('hidden',rows.length>0); $('.roster-panel .table-wrap', $('#view-alumnos')).classList.toggle('hidden',rows.length===0);
  }
  function renderDues() {
    const counts={current:0,soon:0,grace:0,late:0,unpaid:0}; state.students.forEach(s=>counts[studentStatus(s).key]++);
    const threshold=reminderThreshold();
    const f=$('#due-filter').value;
    $('#due-summary').innerHTML=`<button type="button" data-filter="current" class="sum-current${f==='current'?' active':''}"><b>${counts.current}</b><span>Al día</span></button><button type="button" data-filter="soon" class="sum-soon${f==='soon'?' active':''}"><b>${counts.soon}</b><span>Vencen en 7 días</span></button><button type="button" data-filter="grace" class="sum-grace${f==='grace'?' active':''}"><b>${counts.grace}</b><span>Vencidas · período de gracia</span></button><button type="button" data-filter="late" class="sum-late${f==='late'?' active':''}"><b>${counts.late}</b><span>${threshold===0?'Vencidas':`Más de ${threshold} días`}</span></button>`;
    renderChips('due');
    const rows=filterStudents($('#due-search').value,$('#due-filter').value);
    $('#due-table').innerHTML=rosterRows(rows,'dues'); $('#dues-empty').classList.toggle('hidden',rows.length>0); $('.roster-panel .table-wrap',$('#view-cuotas')).classList.toggle('hidden',rows.length===0);
  }
  function renderPaymentSelect(selected='') {
    const select=$('#payment-student'); const previous=selected||select.value;
    select.innerHTML='<option value="">Seleccionar alumno…</option>'+state.students.slice().sort((a,b)=>a.name.localeCompare(b.name,'es')).map(s=>`<option value="${s.id}">${escapeHTML(s.name)} · ${escapeHTML(s.plan||'Sin plan')}</option>`).join('');
    if (state.students.some(s=>s.id===previous)) select.value=previous;
  }
  function renderReceipts() {
    const q=$('#payment-search').value.trim().toLocaleLowerCase('es');
    const list=sortedPayments().filter(p=>{const s=paymentStudent(p);return s&&(!q||s.name.toLocaleLowerCase('es').includes(q));});
    $('#payment-total').textContent=`${list.length} ${list.length===1?'pago':'pagos'}`;
    $('#receipt-list').innerHTML=list.map(p=>{const s=paymentStudent(p);const thumb=p.receiptId?`<img class="receipt-thumb" data-image="${escapeHTML(p.receiptId)}" alt="Abrir comprobante" />`:'<span class="receipt-placeholder">▧</span>';return `<div class="receipt-row">${thumb}<div class="receipt-info"><b>${escapeHTML(s.name)}</b><span>${formatDate(p.date)}${p.note?` · ${escapeHTML(p.note)}`:''}</span></div><span class="receipt-amount">${money(p.amount)}</span>${p.receiptId?`<button class="receipt-detail" data-image="${escapeHTML(p.receiptId)}">Ver foto ↗</button>`:''}<button class="row-action receipt-delete" title="Eliminar pago" data-delete-payment="${escapeHTML(p.id)}">×</button></div>`;}).join('');
    $('#receipts-empty').classList.toggle('hidden',list.length>0); $('#receipt-list').classList.toggle('hidden',list.length===0);
    list.filter(p=>p.receiptId).forEach(async p=>{const img=$(`img[data-image="${p.receiptId}"]`,$('#receipt-list'));if(!img)return;const url=await receiptUrl(p.receiptId);if(url){img.src=url;img.dataset.loaded='1';}else img.replaceWith(Object.assign(document.createElement('span'),{className:'receipt-placeholder',title:'La foto quedó guardada en otro dispositivo',textContent:'▧'}));});
  }

  function openDB() { return new Promise((resolve,reject)=>{const req=indexedDB.open(DB_NAME,1);req.onupgradeneeded=()=>req.result.createObjectStore('receipts');req.onsuccess=()=>resolve(req.result);req.onerror=()=>reject(req.error);}); }
  async function saveFile(id,blob) { try { const db=await openDB(); return await new Promise((resolve,reject)=>{const tx=db.transaction('receipts','readwrite');tx.objectStore('receipts').put(blob,id);tx.oncomplete=()=>{db.close();resolve(true)};tx.onerror=()=>{db.close();reject(tx.error)};}); } catch { return false; } }
  async function receiptUrl(id) {
    if(receiptUrls.has(id))return receiptUrls.get(id);
    const blob=await getFile(id);if(!blob)return null;
    const url=URL.createObjectURL(blob);receiptUrls.set(id,url);return url;
  }
  async function deleteFile(id) { try { const db=await openDB(); await new Promise((resolve,reject)=>{const tx=db.transaction('receipts','readwrite');tx.objectStore('receipts').delete(id);tx.oncomplete=()=>{db.close();resolve()};tx.onerror=()=>{db.close();reject(tx.error)};}); } catch {} if(receiptUrls.has(id)){URL.revokeObjectURL(receiptUrls.get(id));receiptUrls.delete(id);} }
  async function getFile(id) { try { const db=await openDB();return await new Promise((resolve,reject)=>{const req=db.transaction('receipts').objectStore('receipts').get(id);req.onsuccess=()=>{db.close();resolve(req.result||null)};req.onerror=()=>{db.close();reject(req.error)};}); } catch { return null; } }

  function showToast(message) { const toast=$('#toast');toast.textContent=message;toast.classList.add('show');clearTimeout(toastTimer);toastTimer=setTimeout(()=>toast.classList.remove('show'),2800); }
  function setCloudStatus(message) { const el=$('#cloud-status');if(el)el.textContent=message; }
  function updateAccountUI() {
    if(!$('#reminders-enabled'))return;
    $('#reminders-enabled').checked=Boolean(state.settings?.whatsappRemindersEnabled);
    $('#reminder-days').value=reminderThreshold();
    $('#pre-reminder-days').value=preReminderDays();
    $('#gym-whatsapp').value=state.settings.gymWhatsapp?formatPhone(normalizePhone(state.settings.gymWhatsapp)):'';
    $('#reminders-enabled').disabled=!remoteAuthenticated;
    $('#cloud-login').classList.add('hidden');
    $('#cloud-logout').classList.toggle('hidden',!remoteAuthenticated);
    $('#cloud-username').parentElement.classList.add('hidden');
    $('#cloud-password').parentElement.classList.add('hidden');
    $('#reset-demo')?.classList.toggle('hidden',remoteAuthenticated);
    $('#whatsapp-panel').classList.toggle('hidden',!remoteAuthenticated);
  }
  // Copia de lo último sincronizado: sirve para saber qué cambió en este equipo y combinarlo
  // con lo que cambió en otro, en lugar de descartar uno de los dos.
  function snapshot(data) { return JSON.stringify({students:data.students||[],payments:data.payments||[],settings:data.settings||{}}); }
  function saveBase(data) { try { localStorage.setItem(BASE_KEY,snapshot(data)); } catch {} }
  function loadBase() { try { return JSON.parse(localStorage.getItem(BASE_KEY)||'null'); } catch { return null; } }
  function mergeById(baseList,localList,remoteList) {
    const base=new Map((baseList||[]).map(x=>[x.id,JSON.stringify(x)]));
    const local=new Map(localList.map(x=>[x.id,x])),remote=new Map(remoteList.map(x=>[x.id,x]));
    const out=[];const seen=new Set();
    const decide=id=>{
      if(seen.has(id))return;seen.add(id);
      const lv=local.get(id),rv=remote.get(id),inBase=base.has(id);
      const changedHere=inBase?(!lv||JSON.stringify(lv)!==base.get(id)):Boolean(lv);
      if(changedHere){if(lv)out.push(lv);}   // cambiado o borrado en este equipo
      else if(rv)out.push(rv);                // sin cambios acá: vale lo del otro equipo
    };
    remoteList.forEach(x=>decide(x.id));localList.forEach(x=>decide(x.id));base.forEach((_,id)=>decide(id));
    return out;
  }
  function mergeStates(base,local,remote) {
    remote=normalizeState(JSON.parse(JSON.stringify(remote)));
    const b=base||{students:[],payments:[],settings:remote.settings};
    const settingsChanged=JSON.stringify(local.settings)!==JSON.stringify(b.settings);
    return {students:mergeById(b.students,local.students,remote.students),payments:mergeById(b.payments,local.payments,remote.payments),settings:settingsChanged?{...remote.settings,...local.settings}:remote.settings,demo:false};
  }
  function adoptRemote(data,version) {
    state=normalizeState(data);state.demo=false;
    sync={version,dirty:false};saveSync();saveBase(state);storeLocal();render();
  }
  async function saveRemoteState() {
    if(!remoteAuthenticated||remoteLoading||state.demo)return false;
    if(remoteSaving){saveAgain=true;return false;}
    clearTimeout(cloudSaveTimer);
    remoteSaving=true;saveAgain=false;
    const seq=changeSeq;
    try{
      const sent=snapshot(state);
      const response=await fetch('/api/state',{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify({data:state,baseVersion:sync.version})});
      const result=await response.json().catch(()=>({}));
      if(response.status===409&&result.data){
        // Otro equipo guardó antes: se combinan los cambios de los dos y se vuelve a guardar.
        state=mergeStates(loadBase(),state,result.data);
        saveBase(normalizeState(JSON.parse(JSON.stringify(result.data))));
        sync={version:result.version,dirty:true};saveSync();storeLocal();render();
        changeSeq++;saveAgain=true;
        setCloudStatus('Se combinaron tus cambios con los de otro dispositivo.');
        return false;
      }
      if(!response.ok){
        if(response.status===401){remoteAuthenticated=false;setCloudStatus('La sesión venció. Iniciá sesión de nuevo; los cambios quedan guardados en este dispositivo.');showLogin('La sesión venció. Ingresá de nuevo: los cambios quedaron guardados en este dispositivo.');}
        else setCloudStatus(result.error||'No se pudo sincronizar con Neon. Los cambios quedan en este dispositivo.');
        updateAccountUI();return false;
      }
      sync.version=result.version||sync.version;
      if(changeSeq===seq)sync.dirty=false;
      saveSync();try{localStorage.setItem(BASE_KEY,sent);}catch{}
      setCloudStatus(`Sincronizado con Neon · ${new Date().toLocaleTimeString("es-AR",{hour:"2-digit",minute:"2-digit"})}`);
      return true;
    }catch(e){setCloudStatus('Sin conexión. Los cambios quedan guardados en este dispositivo y se suben al volver la conexión.');return false;}
    finally{
      remoteSaving=false;
      if((saveAgain||(sync.dirty&&changeSeq!==seq))&&remoteAuthenticated){saveAgain=false;cloudSaveTimer=setTimeout(saveRemoteState,300);}
    }
  }
  async function loadRemoteState() {
    if(!remoteAuthenticated)return false;
    remoteLoading=true;setCloudStatus('Cargando datos compartidos desde Neon…');
    let response,result;
    try{response=await fetch('/api/state',{cache:'no-store'});result=await response.json();}
    catch(e){remoteLoading=false;setCloudStatus('No se pudo conectar con Neon.');return false;}
    remoteLoading=false;
    if(!response.ok){if(response.status===401)remoteAuthenticated=false;setCloudStatus(result.error||'Error al leer los datos compartidos.');updateAccountUI();return false;}
    if(result.data){
      // Cambios hechos sin conexión sobre la misma versión: se suben en lugar de pisarse.
      if(sync.dirty&&!state.demo&&sync.version&&sync.version===result.version){
        render();const saved=await saveRemoteState();updateAccountUI();refreshWhatsappStatus();return saved;
      }
      // Este dispositivo nunca sincronizó y tiene datos reales: se combinan con los de Neon
      // en lugar de descartarlos (alumnos y pagos por id; si un alumno está en los dos, gana este dispositivo).
      if(!state.demo&&!sync.version&&(state.students.length||state.payments.length)){
        const remote=normalizeState(result.data);
        const byId=(remoteList,localList)=>{const map=new Map(remoteList.map(x=>[x.id,x]));localList.forEach(x=>map.set(x.id,x));return [...map.values()];};
        state={students:byId(remote.students,state.students),payments:byId(remote.payments,state.payments),settings:{...remote.settings},demo:false};
        sync={version:result.version,dirty:true};saveSync();storeLocal();render();
        const saved=await saveRemoteState();
        setCloudStatus('Se combinaron los datos de este dispositivo con los de Neon.');
        updateAccountUI();refreshWhatsappStatus();return saved;
      }
      // Cambios pendientes en este equipo y también en otro: se combinan.
      if(sync.dirty&&!state.demo){
        state=mergeStates(loadBase(),state,result.data);
        saveBase(normalizeState(JSON.parse(JSON.stringify(result.data))));
        sync={version:result.version,dirty:true};saveSync();storeLocal();render();
        const saved=await saveRemoteState();
        setCloudStatus('Se combinaron tus cambios con los de otro dispositivo.');
        updateAccountUI();refreshWhatsappStatus();return saved;
      }
      adoptRemote(result.data,result.version);
      setCloudStatus('Conectado a Neon. Los datos están sincronizados.');
      updateAccountUI();refreshWhatsappStatus();return true;
    }
    // Base vacía: se sube lo que haya en este dispositivo (sin los datos de ejemplo).
    if(state.demo){state={students:[],payments:[],settings:{...state.settings},demo:false};}
    sync={version:null,dirty:true};saveSync();storeLocal();render();
    const saved=await saveRemoteState();updateAccountUI();refreshWhatsappStatus();return saved;
  }
  // Mantiene cada equipo al día: trae lo que se cambió en otro (cada 30 s con la app a la vista
  // y al volver a ella) y recalcula los estados cuando cambia el día.
  let renderedDay=localISO();
  async function pullRemote() {
    if(localISO()!==renderedDay){renderedDay=localISO();render();}
    if(!remoteAuthenticated||remoteLoading||remoteSaving||document.visibilityState!=='visible')return;
    if(sync.dirty){saveRemoteState();return;}
    try{
      const response=await fetch('/api/state',{cache:'no-store'});
      if(response.status===401){remoteAuthenticated=false;showLogin('La sesión venció. Ingresá de nuevo.');return;}
      if(!response.ok)return;
      const result=await response.json();
      if(result.data&&result.version&&result.version!==sync.version&&!sync.dirty&&!remoteSaving){
        adoptRemote(result.data,result.version);
        if($('#notice-modal').open)renderNotices();
        setCloudStatus(`Actualizado con cambios de otro dispositivo · ${new Date().toLocaleTimeString('es-AR',{hour:'2-digit',minute:'2-digit'})}`);
      }
    }catch{}
  }
  setInterval(pullRemote,30000);
  document.addEventListener('visibilitychange',()=>{if(document.visibilityState==='visible')pullRemote();});
  window.addEventListener('focus',pullRemote);

  // ---- Pantalla de inicio de sesión ----
  function setAuthMode(mode) {
    document.body.classList.remove('auth-checking','authenticated','offline-local');
    if(mode)document.body.classList.add(mode);
  }
  function showLogin(message='') {
    setAuthMode('');
    $('#login-error').textContent=message;
    $$('dialog[open]').forEach(d=>d.close());
    setTimeout(()=>($('#login-username').value?$('#login-password'):$('#login-username')).focus(),50);
  }
  async function login(username,password) {
    const response=await fetch('/api/auth/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({username,password})});
    const result=await response.json().catch(()=>({}));
    if(!response.ok)throw new Error(response.status===401?'Usuario o contraseña incorrectos.':(result.error||'No se pudo iniciar sesión.'));
    remoteAuthenticated=true;
    setAuthMode('authenticated');
    await loadRemoteState();
    updateAccountUI();refreshWhatsappStatus();
  }
  async function setupRemoteSync() {
    let response;
    try{response=await fetch('/api/auth/session',{cache:'no-store'});}
    catch(e){
      // Sin internet: quien ya usó la app en este dispositivo puede seguir viendo sus datos.
      if(sync.version){setAuthMode('offline-local');setCloudStatus('Sin conexión. Los cambios se guardan en este dispositivo y se suben al volver la conexión.');}
      else showLogin('No hay conexión a internet. Conectate para ingresar.');
      return;
    }
    if(response.status===404){setAuthMode('offline-local');setCloudStatus('Modo local: esta copia no tiene servidor.');return;}
    const result=await response.json().catch(()=>({}));
    if(result.authenticated){
      remoteAuthenticated=true;setAuthMode('authenticated');
      if(!(await loadRemoteState()))setCloudStatus('No se pudieron cargar los datos de Neon. Se muestran los de este dispositivo.');
      updateAccountUI();
    }else showLogin();
  }

  // ---- Panel de WhatsApp ----
  function deliveryText(entry) {
    if(entry.status==='failed'||entry.delivery_status==='failed')return 'Falló';
    if(entry.status==='pending')return 'Enviando';
    return {delivered:'Entregado',read:'Leído'}[entry.delivery_status]||'Enviado';
  }
  function renderWhatsappPanel(info) {
    const box=$('#whatsapp-config'),list=$('#whatsapp-log');
    if(!info){box.innerHTML='<span class="wa-line">No se pudo consultar el estado de WhatsApp.</span>';list.innerHTML='';return;}
    const c=info.config||{};
    const line=(ok,text)=>`<span class="wa-line ${ok?'ok':'warn'}">${ok?'✓':'!'} ${text}</span>`;
    box.innerHTML=[
      line(c.configured,c.configured?`Conectado a WhatsApp Cloud API (${escapeHTML(c.graphVersion)}, plantilla <b>${escapeHTML(c.template)}</b> · ${escapeHTML(c.language)})`:`Falta configurar en Vercel: ${escapeHTML((c.missing||[]).join(', '))}`),
      line(c.cronSecret,c.cronSecret?'Revisión automática diaria a las 10:00':'Falta CRON_SECRET: el envío diario no va a correr'),
      line(c.webhook,c.webhook?(c.webhookSigned?'Webhook activo: se registra si cada aviso se entregó o se leyó':'Webhook activo, sin WHATSAPP_APP_SECRET (recomendado para validar a Meta)'):'Webhook sin configurar: no vas a ver si el aviso se entregó'),
      line(state.settings.whatsappRemindersEnabled,state.settings.whatsappRemindersEnabled?'Avisos automáticos activados':'Avisos automáticos desactivados')
    ].join('');
    const log=info.log||[];
    list.innerHTML=log.length?log.slice(0,12).map(e=>`<li class="${deliveryText(e)==='Falló'?'warn':''}"><b>${escapeHTML(e.student_name||e.student_id)}</b><span>${formatDate(e.due_date)}${e.overdue_days!=null?` · ${e.overdue_days} días`:''}</span><em title="${escapeHTML(e.delivery_error||e.error||'')}">${deliveryText(e)}</em>${(e.delivery_error||e.error)&&deliveryText(e)==='Falló'?`<small>${escapeHTML(e.delivery_error||e.error)}</small>`:''}</li>`).join(''):'<li class="empty">Todavía no se envió ningún aviso.</li>';
  }
  async function refreshWhatsappStatus() {
    if(!remoteAuthenticated)return;
    try{
      const response=await fetch('/api/whatsapp/status',{cache:'no-store'});
      if(!response.ok)throw new Error();
      const info=await response.json();
      whatsappLog=new Map((info.log||[]).map(e=>[`${e.student_id}|${e.due_date}`,e]));
      renderWhatsappPanel(info);render();
    }catch{renderWhatsappPanel(null);}
  }
  async function runWhatsappNow() {
    const button=$('#whatsapp-run');
    if(sync.dirty){await saveRemoteState();}
    button.disabled=true;button.textContent='Revisando…';
    try{
      const response=await fetch('/api/whatsapp/run',{method:'POST'});
      const result=await response.json().catch(()=>({}));
      if(!response.ok){showToast(result.error||'No se pudo revisar los avisos.');return;}
      if(result.skipped)showToast(result.skipped);
      else if(result.failed)showToast(`${result.sent} ${result.sent===1?'aviso enviado':'avisos enviados'} · ${result.failed} con error (ver detalle).`);
      else showToast(result.sent?`${result.sent} ${result.sent===1?'aviso enviado':'avisos enviados'} por WhatsApp.`:'No hay avisos nuevos para enviar.');
      await refreshWhatsappStatus();
    }catch{showToast('Sin conexión con el servidor.');}
    finally{button.disabled=false;button.textContent='Revisar y enviar ahora';}
  }
  function isIOS() { return /iPhone|iPad|iPod/i.test(navigator.userAgent)||(navigator.platform==='MacIntel'&&navigator.maxTouchPoints>1); }
  function isAndroid() { return /Android/i.test(navigator.userAgent); }
  function isStandalone() { return navigator.standalone===true||window.matchMedia('(display-mode: standalone)').matches; }
  function openInstallGuide() {
    $('#install-android').classList.remove('hidden');
    $('#install-iphone').classList.remove('hidden');
    $('#install-desktop').classList.toggle('hidden',isAndroid()||isIOS());
    $('#start-install').classList.toggle('hidden',!(isAndroid()&&deferredInstallPrompt));
    if(isAndroid()&&deferredInstallPrompt)$('#android-auto-copy').textContent='Tu navegador permite instalar Lubox Cross directamente.';
    $('#install-modal').showModal();
  }
  async function installApp() {
    if(!deferredInstallPrompt)return;
    deferredInstallPrompt.prompt();
    const choice=await deferredInstallPrompt.userChoice;
    deferredInstallPrompt=null;
    if(choice?.outcome==='accepted')showToast('Instalación iniciada.');
    $('#start-install').classList.add('hidden');
  }
  function setView(name) {
    $$('.view').forEach(v=>v.classList.toggle('active',v.id===`view-${name}`));
    $$('.nav-item').forEach(b=>b.classList.toggle('active',b.dataset.view===name));
    const labels={inicio:'Resumen',alumnos:'Alumnos',cuotas:'Cuotas',comprobantes:'Comprobantes'};
    $('#crumb-current').textContent=labels[name]||'Resumen'; $('#sidebar').classList.remove('open');
    if(location.hash!==`#${name}`) history.replaceState(null,'',`#${name}`);
  }
  function openStudent(student=null) {
    $('#student-form').reset(); $('#student-id').value=student?.id||'';
    $('#student-last-payment').max=localISO();
    $('#student-modal-title').textContent=student?'Editar alumno':'Nuevo alumno';
    $('#student-name').value=student?.name||'';$('#student-phone').value=student?.phone||'';$('#student-plan').value=student?.plan||'';$('#student-fee').value=student?.fee||'';$('#student-last-payment').value=student?.lastPayment||'';
    $('#student-whatsapp-optin').checked=Boolean(student?.whatsappOptIn);
    $('#student-phone').setCustomValidity('');
    $('#student-delete').classList.toggle('hidden',!student);
    updateDueHint();
    $('#student-modal').showModal();
  }
  function openPayment(studentId='') {
    if(!state.students.length){showToast('Primero agregá un alumno para registrar un pago.');openStudent();return;}
    resetPaymentForm(); renderPaymentSelect(studentId);$('#payment-date').value=localISO();$('#payment-date').max=localISO();$('#payment-amount').value=state.students.find(s=>s.id===studentId)?.fee||'';$('#payment-modal').showModal();
  }
  function resetPaymentForm() {
    $('#payment-form').reset(); selectedFile=null;
    if(selectedPreviewUrl)URL.revokeObjectURL(selectedPreviewUrl);selectedPreviewUrl=null;
    $('#upload-empty').classList.remove('hidden');$('#upload-preview').classList.add('hidden');$('#receipt-file').value='';$('#ocr-status').textContent='Imagen lista para revisar';
  }
  function compressImage(file) {
    return new Promise(resolve=>{const img=new Image(),url=URL.createObjectURL(file);img.onload=()=>{const scale=Math.min(1,1400/Math.max(img.width,img.height));const canvas=document.createElement('canvas');canvas.width=Math.round(img.width*scale);canvas.height=Math.round(img.height*scale);canvas.getContext('2d').drawImage(img,0,0,canvas.width,canvas.height);canvas.toBlob(blob=>{URL.revokeObjectURL(url);resolve(blob||file)},'image/jpeg',.76)};img.onerror=()=>{URL.revokeObjectURL(url);resolve(file)};img.src=url;});
  }
  function normalize(text) { return text.toLocaleLowerCase('es').normalize('NFD').replace(/[\u0300-\u036f]/g,'').replace(/[^a-z0-9\s]/g,' ').replace(/\s+/g,' ').trim(); }
  const MONTHS={ene:1,feb:2,mar:3,abr:4,may:5,jun:6,jul:7,ago:8,sep:9,set:9,oct:10,nov:11,dic:12};
  function validReceiptDate(y,mo,d) {
    if(!(d>0&&d<=31&&mo>0&&mo<=12))return '';
    const iso=`${y}-${String(mo).padStart(2,'0')}-${String(d).padStart(2,'0')}`;
    const check=new Date(Date.UTC(y,mo-1,d)).toISOString().slice(0,10);
    // Se ignoran fechas imposibles, futuras o de hace más de un año (vencimientos, CUIT, etc.).
    return check===iso&&iso<=localISO()&&dayDiff(iso)<=366?iso:'';
  }
  function extractReceiptDate(text) {
    const found=[];
    for(const m of text.matchAll(/\b(\d{1,2})[\/.-](\d{1,2})[\/.-](20\d{2}|\d{2})\b/g)){const y=m[3].length===2?2000+Number(m[3]):Number(m[3]);found.push(validReceiptDate(y,+m[2],+m[1]));}
    for(const m of text.matchAll(/\b(20\d{2})[\/.-](\d{1,2})[\/.-](\d{1,2})\b/g))found.push(validReceiptDate(+m[1],+m[2],+m[3]));
    for(const m of normalize(text).matchAll(/\b(\d{1,2}) (?:de )?(ene|feb|mar|abr|may|jun|jul|ago|sep|set|oct|nov|dic)[a-z]* (?:de )?(20\d{2})\b/g))found.push(validReceiptDate(+m[3],MONTHS[m[2]],+m[1]));
    return found.find(Boolean)||'';
  }
  function recognizeStudent(text) {
    const normalized=normalize(text);let best=null,score=0;
    for(const s of state.students){const full=normalize(s.name);if(full.length>5&&normalized.includes(full))return s;const parts=full.split(' ').filter(p=>p.length>2);const matched=parts.filter(p=>normalized.includes(p)).length;const ratio=parts.length?matched/parts.length:0;if(ratio>score&&ratio>=.67){best=s;score=ratio;}}
    return best;
  }
  function extractAmount(text) {
    const read=m=>Number(m[2].replace(/[.,]/g,''));
    const all=[...text.matchAll(/(\$\s*)?\b(\d{1,3}(?:[.,]\d{3})+|\d{4,7})(?:,\d{2}|\.\d{2}(?!\d))?\b/g)].filter(m=>{const n=read(m);return n>=1000&&n<=2000000;});
    // Se prefieren los importes con signo $; si no hay, el mayor número con formato de importe.
    const withSign=all.filter(m=>m[1]).map(read);
    if(withSign.length)return Math.max(...withSign);
    const formatted=all.filter(m=>/[.,]/.test(m[2])).map(read);
    return formatted.length?Math.max(...formatted):null;
  }
  async function runOCR(file) {
    const status=$('#ocr-status');
    if(!window.Tesseract){status.textContent='No se pudo iniciar OCR; completá los datos manualmente.';return;}
    status.textContent='Leyendo comprobante… puede tardar unos segundos';
    try{
      const worker=await Tesseract.createWorker('spa');const result=await worker.recognize(file);await worker.terminate();if(selectedFile!==file)return;const text=result.data.text||'';
      let found=0;const student=recognizeStudent(text);if(student){$('#payment-student').value=student.id;$('#payment-amount').value=student.fee||$('#payment-amount').value;found++;}
      const date=extractReceiptDate(text);if(date){$('#payment-date').value=date;found++;}
      const amount=extractAmount(text);if(amount){$('#payment-amount').value=amount;found++;}
      status.textContent=found?`Lectura sugerida · ${found} dato${found===1?'':'s'} detectado${found===1?'':'s'}; revisá antes de guardar`:'No encontramos nombre, fecha o monto con claridad. Completalos manualmente.';
    }catch(e){if(selectedFile===file)status.textContent='No se pudo leer automáticamente; completá los datos manualmente.';}
  }
  async function selectReceipt(file) {
    if(!file)return;if(!file.type.startsWith('image/')){showToast('Elegí una imagen JPG o PNG.');return;}
    selectedFile=await compressImage(file);selectedPreviewUrl=URL.createObjectURL(selectedFile);
    $('#receipt-preview').src=selectedPreviewUrl;$('#receipt-filename').textContent=file.name;$('#upload-empty').classList.add('hidden');$('#upload-preview').classList.remove('hidden');
    runOCR(selectedFile);
  }

  $$('.nav-item').forEach(b=>b.addEventListener('click',()=>{if(b.dataset.view)setView(b.dataset.view);else if(b.dataset.action==='notices')openNotices();}));
  $('#notices-open').addEventListener('click',()=>openNotices('late'));
  $('#notices-soon').addEventListener('click',()=>openNotices('soon'));
  $$('[data-notice-tab]').forEach(b=>b.addEventListener('click',()=>{
    if(noticeTab!==b.dataset.noticeTab&&$('#message-text').value!==messageTemplate(noticeTab)&&!confirm('Tenés cambios sin guardar en el mensaje. ¿Descartarlos?'))return;
    noticeTab=b.dataset.noticeTab;editorKind=null;renderNotices();
  }));
  $('#message-tags').innerHTML=MESSAGE_TAGS.map(([tag,label,example])=>`<button type="button" class="chip" data-insert="${tag}" title="Ej.: ${escapeHTML(example)}">+ ${label}</button>`).join('');
  $('#message-tags').addEventListener('click',e=>{const b=e.target.closest('[data-insert]');if(b)insertTag(b.dataset.insert);});
  $('#message-text').addEventListener('input',()=>renderMessageEditor());
  $('#message-editor').addEventListener('toggle',()=>{if($('#message-editor').open)renderMessageEditor();});
  $('#message-save').addEventListener('click',saveMessage);
  $('#message-reset').addEventListener('click',()=>{$('#message-text').value=DEFAULT_MESSAGES[noticeTab];renderMessageEditor();});
  $('#notice-modal').addEventListener('close',()=>{editorKind=null;$('#message-editor').open=false;});
  $('#notice-settings').addEventListener('click',()=>{$('#notice-modal').close();openAccount();});
  $('#notice-modal').addEventListener('click',e=>{
    const send=e.target.closest('[data-notice-send]');
    if(send){setTimeout(()=>markNotice(send.dataset.noticeSend,true),300);return;}
    const undo=e.target.closest('[data-notice-undo]');if(undo){markNotice(undo.dataset.noticeUndo,false);return;}
    const skip=e.target.closest('[data-notice-skip]');if(skip){skipNotice(skip.dataset.noticeSkip,true);return;}
    const unskip=e.target.closest('[data-notice-unskip]');if(unskip)skipNotice(unskip.dataset.noticeUnskip,false);
  });
  $$('[data-goto]').forEach(b=>b.addEventListener('click',()=>setView(b.dataset.goto)));
  const backdrop=Object.assign(document.createElement('div'),{className:'sidebar-backdrop'});document.body.appendChild(backdrop);
  const syncBackdrop=()=>backdrop.classList.toggle('show',$('#sidebar').classList.contains('open'));
  new MutationObserver(syncBackdrop).observe($('#sidebar'),{attributes:true,attributeFilter:['class']});
  backdrop.addEventListener('click',()=>$('#sidebar').classList.remove('open'));
  $('#menu-toggle').addEventListener('click',()=>$('#sidebar').classList.toggle('open'));
  function openAccount(){updateAccountUI();$('#account-modal').showModal();refreshWhatsappStatus();}
  $('#account-open').addEventListener('click',openAccount);
  $('#login-form').addEventListener('submit',async e=>{
    e.preventDefault();
    const username=$('#login-username').value.trim(),password=$('#login-password').value;
    if(!username){$('#login-error').textContent='Escribí tu usuario.';$('#login-username').focus();return;}
    if(!password){$('#login-error').textContent='Escribí tu contraseña.';$('#login-password').focus();return;}
    const button=$('#login-submit');button.disabled=true;button.firstChild.textContent='Ingresando… ';$('#login-error').textContent='';
    try{await login(username,password);$('#login-password').value='';showToast('¡Hola! Ya podés usar Lubox.');}
    catch(err){$('#login-error').textContent=err.message==='Failed to fetch'?'No hay conexión. Revisá internet y probá de nuevo.':err.message;$('#login-password').select();}
    finally{button.disabled=false;button.firstChild.textContent='Ingresar ';}
  });
  $('#login-toggle').addEventListener('click',()=>{
    const input=$('#login-password'),show=input.type==='password';
    input.type=show?'text':'password';$('#login-toggle').textContent=show?'Ocultar':'Mostrar';
    $('#login-toggle').setAttribute('aria-label',show?'Ocultar contraseña':'Mostrar contraseña');input.focus();
  });
  $('#cloud-login').addEventListener('click',async()=>{
    const username=$('#cloud-username').value.trim();
    const password=$('#cloud-password').value;
    if(!username||!password){setCloudStatus('Ingresá tu usuario y contraseña administradora.');return;}
    setCloudStatus('Conectando…');
    try{
      const response=await fetch('/api/auth/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({username,password})});
      const result=await response.json().catch(()=>({}));
      if(!response.ok){setCloudStatus(result.error||'No se pudo iniciar sesión.');return;}
      remoteAuthenticated=true;const synced=await loadRemoteState();if(!synced){remoteAuthenticated=false;await fetch('/api/auth/logout',{method:'POST'}).catch(()=>{});updateAccountUI();return;}updateAccountUI();$('#cloud-password').value='';showToast('Conectado a Neon.');refreshWhatsappStatus();
    }catch(e){setCloudStatus('No se pudo conectar. Revisá la publicación en Vercel.');}
  });
  $('#cloud-logout').addEventListener('click',async()=>{
    if(sync.dirty)await saveRemoteState();
    if(sync.dirty&&!confirm('Hay cambios que todavía no se subieron a Neon. ¿Cerrar sesión igual? Quedan guardados en este dispositivo.'))return;
    await fetch('/api/auth/logout',{method:'POST'}).catch(()=>{});remoteAuthenticated=false;whatsappLog=new Map();updateAccountUI();render();setCloudStatus('Sesión cerrada.');showLogin();
  });
  $('#account-form').addEventListener('submit',e=>{
    e.preventDefault();const days=Number($('#reminder-days').value);
    if($('#reminder-days').value===''||!Number.isInteger(days)||days<0||days>180){showToast('Elegí un plazo entre 0 y 180 días.');return;}
    const enabling=$('#reminders-enabled').checked&&!state.settings.whatsappRemindersEnabled;
    const gymRaw=$('#gym-whatsapp').value.trim(),gymDigits=normalizePhone(gymRaw);
    if(gymRaw&&!gymDigits){showToast('Revisá el WhatsApp del gimnasio: escribilo con característica.');return;}
    const preDays=Number($('#pre-reminder-days').value);
    if(!Number.isInteger(preDays)||preDays<1||preDays>10){showToast('Elegí entre 1 y 10 días para el aviso antes del vencimiento.');return;}
    state.settings={...state.settings,reminderDays:days,preReminderDays:preDays,whatsappRemindersEnabled:$('#reminders-enabled').checked,gymWhatsapp:gymDigits?`+${gymDigits}`:''};
    persist();
    render();$('#account-modal').close();
    showToast(remoteAuthenticated?(enabling?'Avisos activados. Se envían todos los días a las 10:00.':'Configuración sincronizada.'):'Plazo de aviso guardado en este dispositivo.');
  });
  $('#whatsapp-run').addEventListener('click',runWhatsappNow);
  $('#install-app').addEventListener('click',()=>{if(deferredInstallPrompt){installApp();return;}openInstallGuide();});
  $('#start-install').addEventListener('click',installApp);
  window.addEventListener('beforeinstallprompt',event=>{event.preventDefault();deferredInstallPrompt=event;});
  window.addEventListener('appinstalled',()=>{deferredInstallPrompt=null;$('#install-app').classList.add('hidden');showToast('Lubox Cross quedó instalada.');});
  $$('[data-open="student"]').forEach(b=>b.addEventListener('click',()=>openStudent()));
  $$('[data-open="payment"]').forEach(b=>b.addEventListener('click',()=>openPayment()));
  $$('[data-close]').forEach(b=>b.addEventListener('click',()=>b.closest('dialog').close()));
  $$('[data-chips-for]').forEach(box=>box.addEventListener('click',e=>{const b=e.target.closest('[data-filter]');if(b)applyFilter(box.dataset.chipsFor,b.dataset.filter);}));
  $('#due-summary').addEventListener('click',e=>{const b=e.target.closest('[data-filter]');if(!b)return;applyFilter('due',$('#due-filter').value===b.dataset.filter?'all':b.dataset.filter);});
  const openCard=card=>{
    $('#student-search').value='';setView('alumnos');applyFilter('student',card.dataset.cardFilter);
    window.scrollTo({top:0,behavior:'smooth'});
  };
  $$('[data-card-filter]').forEach(card=>{
    card.addEventListener('click',()=>openCard(card));
    card.addEventListener('keydown',e=>{if(e.key==='Enter'||e.key===' '){e.preventDefault();openCard(card);}});
  });
  $('#student-search').addEventListener('input',renderStudents);$('#student-filter').addEventListener('change',renderStudents);
  $('#due-search').addEventListener('input',renderDues);$('#due-filter').addEventListener('change',renderDues);$('#payment-search').addEventListener('input',renderReceipts);
  document.addEventListener('click',e=>{
    const pay=e.target.closest('[data-pay]');if(pay){openPayment(pay.dataset.pay);return;}
    const del=e.target.closest('[data-delete-payment]');if(del){deletePayment(del.dataset.deletePayment);return;}
    const edit=e.target.closest('[data-edit]');if(edit){const student=state.students.find(s=>s.id===edit.dataset.edit);if(student)openStudent(student);return;}
    const image=e.target.closest('[data-image]');if(image){const id=image.dataset.image;getFile(id).then(blob=>{if(!blob){showToast('No encontramos este archivo en el dispositivo.');return;}const url=URL.createObjectURL(blob);$('#large-image').src=url;const payment=state.payments.find(p=>p.receiptId===id),student=payment&&paymentStudent(payment);$('#image-caption').textContent=student?`${student.name} · ${formatDate(payment.date)} · ${money(payment.amount)}`:'Comprobante';$('#image-modal').showModal();$('#image-modal').addEventListener('close',()=>URL.revokeObjectURL(url),{once:true});});}
  });
  function newId(prefix){return `${prefix}${(crypto.randomUUID?crypto.randomUUID():`${Date.now().toString(36)}${Math.random().toString(36).slice(2)}`)}`;}
  function leaveDemo(){
    // Al cargar el primer dato real se descartan los alumnos de ejemplo.
    if(state.demo){state={students:[],payments:[],settings:{...state.settings},demo:false};}
  }
  $('#student-phone').addEventListener('input',()=>$('#student-phone').setCustomValidity(''));
  function updateDueHint() {
    const value=$('#student-last-payment').value,hint=$('#student-due-hint');
    if(!value){hint.textContent='Sin fecha: figura como "Sin pagos".';hint.className='help-copy due-hint';return;}
    const probe={lastPayment:value},st=studentStatus(probe);
    hint.textContent=`Vence el ${formatDate(dueISO(probe))} · ${st.key==='current'?'Al día':st.detail}`;
    hint.className=`help-copy due-hint due-${st.key}`;
  }
  $('#student-last-payment').addEventListener('input',updateDueHint);$('#student-last-payment').addEventListener('change',updateDueHint);
  $('#student-form').addEventListener('submit',e=>{
    e.preventDefault();const id=$('#student-id').value;
    const name=$('#student-name').value.trim();
    if(!name){$('#student-name').focus();return;}
    const rawPhone=$('#student-phone').value.trim();
    const digits=normalizePhone(rawPhone);
    const accepted=$('#student-whatsapp-optin').checked;
    if(rawPhone&&!digits){$('#student-phone').setCustomValidity('Escribí el número con característica, ej. 379 4123456 o 11 4582 9031.');$('#student-phone').reportValidity();return;}
    if(accepted&&!digits){$('#student-phone').setCustomValidity('Para enviar avisos por WhatsApp hace falta el número.');$('#student-phone').reportValidity();return;}
    const wasDemo=state.demo&&!id;
    if(wasDemo)leaveDemo();
    const existing=state.students.find(s=>s.id===id);
    const student={...(existing||{}),id:existing?.id||newId('s'),name,phone:digits?`+${digits}`:'',plan:$('#student-plan').value.trim(),fee:Number($('#student-fee').value)||0,lastPayment:$('#student-last-payment').value||'',whatsappOptIn:accepted,whatsappOptInAt:accepted?(existing?.whatsappOptInAt||localISO()):''};
    if(existing){const i=state.students.indexOf(existing);state.students[i]=student;}else state.students.push(student);
    persist();render();$('#student-modal').close();showToast(existing?'Datos del alumno actualizados.':wasDemo?'Alumno agregado. Se quitaron los datos de ejemplo.':'Alumno agregado.');
  });
  $('#student-delete').addEventListener('click',async()=>{
    const id=$('#student-id').value;const student=state.students.find(s=>s.id===id);if(!student)return;
    const count=state.payments.filter(p=>p.studentId===id).length;
    if(!confirm(`¿Eliminar a ${student.name}${count?` y sus ${count} ${count===1?'pago':'pagos'}`:''}? No se puede deshacer.`))return;
    const receipts=state.payments.filter(p=>p.studentId===id&&p.receiptId).map(p=>p.receiptId);
    state.students=state.students.filter(s=>s.id!==id);state.payments=state.payments.filter(p=>p.studentId!==id);
    receipts.forEach(deleteFile);
    persist();render();$('#student-modal').close();showToast('Alumno eliminado.');
  });
  function deletePayment(id) {
    const payment=state.payments.find(p=>p.id===id);if(!payment)return;
    const student=paymentStudent(payment);
    if(!confirm(`¿Eliminar el pago de ${money(payment.amount)} del ${formatDate(payment.date)}${student?` (${student.name})`:''}?`))return;
    state.payments=state.payments.filter(p=>p.id!==id);
    if(payment.receiptId)deleteFile(payment.receiptId);
    // Si era el último pago, la cuota vuelve a calcularse con el pago anterior.
    if(student&&student.lastPayment===payment.date&&!state.payments.some(p=>p.studentId===student.id&&p.date===payment.date)){
      const previous=state.payments.filter(p=>p.studentId===student.id).map(p=>p.date).sort().pop();
      student.lastPayment=previous||'';
    }
    persist();render();showToast('Pago eliminado.');
  }
  $('#payment-form').addEventListener('submit',async e=>{
    e.preventDefault();const studentId=$('#payment-student').value;const student=state.students.find(s=>s.id===studentId);if(!student)return;
    const date=$('#payment-date').value,amount=Number($('#payment-amount').value);
    if(!date||date>localISO()){showToast('Revisá la fecha: no puede ser posterior a hoy.');return;}
    if(!(amount>0)){showToast('Ingresá un monto mayor a cero.');return;}
    const id=newId('p'),receiptId=selectedFile?newId('r'):null;
    if(selectedFile){const saved=await saveFile(receiptId,selectedFile);if(!saved){showToast('No se pudo guardar la foto; probá con una imagen más chica.');return;}}
    const payment={id,studentId,date,amount,note:$('#payment-note').value.trim(),receiptId};
    state.payments.push(payment);
    const updated=!student.lastPayment||payment.date>=student.lastPayment;
    if(updated)student.lastPayment=payment.date;
    persist();resetPaymentForm();$('#payment-modal').close();render();
    showToast(updated?`Pago registrado. Próximo vencimiento: ${formatDate(dueISO(student))}.`:`Pago registrado. El vencimiento no cambió: ya tenía un pago más reciente (${formatDate(student.lastPayment)}).`);
  });
  $('#choose-file').addEventListener('click',()=>$('#receipt-file').click());$('#receipt-file').addEventListener('change',e=>selectReceipt(e.target.files[0]));
  const upload=$('#upload-box');upload.addEventListener('dragover',e=>{e.preventDefault();upload.style.borderColor='var(--cyan)'});upload.addEventListener('dragleave',()=>upload.style.borderColor='');upload.addEventListener('drop',e=>{e.preventDefault();upload.style.borderColor='';selectReceipt(e.dataTransfer.files[0]);});
  $('#remove-file').addEventListener('click',()=>{selectedFile=null;if(selectedPreviewUrl)URL.revokeObjectURL(selectedPreviewUrl);selectedPreviewUrl=null;$('#receipt-file').value='';$('#upload-preview').classList.add('hidden');$('#upload-empty').classList.remove('hidden')});
  $('#reset-demo').addEventListener('click',()=>{
    if(remoteAuthenticated){showToast('Cerrá sesión para ver los datos de ejemplo.');return;}
    if(!state.demo&&(state.students.length||state.payments.length)&&!confirm('Se van a reemplazar los alumnos y pagos guardados en este dispositivo por datos de ejemplo. ¿Continuar?'))return;
    state=seedState();sync={version:null,dirty:false};saveSync();storeLocal();render();setView('inicio');showToast('Se restauraron los datos de ejemplo.');
  });
  window.addEventListener('hashchange',()=>{const name=location.hash.slice(1);if(['inicio','alumnos','cuotas','comprobantes'].includes(name))setView(name)});
  const initial=location.hash.slice(1);setView(['inicio','alumnos','cuotas','comprobantes'].includes(initial)?initial:'inicio');render();
  updateAccountUI();setupRemoteSync();
  window.addEventListener('online',()=>{
    if(document.body.classList.contains('offline-local')&&!remoteAuthenticated){setupRemoteSync();return;}
    if(remoteAuthenticated&&!state.demo&&sync.dirty)saveRemoteState();
  });
  document.addEventListener('visibilitychange',()=>{if(document.visibilityState==='hidden'&&remoteAuthenticated&&sync.dirty)saveRemoteState();});
  if(isStandalone())$('#install-app').classList.add('hidden');
  if ('serviceWorker' in navigator && location.protocol.startsWith('http')) navigator.serviceWorker.register('./sw.js').catch(()=>{});
})();
