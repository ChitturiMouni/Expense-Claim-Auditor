import {COMPANY,EMP,TRIPS,CATS,DEFAULTS,T1,T2,REF} from './data.js';
import {audit,rs,name} from './engine.js';
import {normalizeReceiptText,parseReceiptText} from './receipt.js';
import {DEMO_CLAIMS} from './demo.js';
import {getLanguage,localizeDOM,setLanguage,translate} from './i18n.js';
let queue=[],S=structuredClone(DEFAULTS),employeeList=EMP.map(e=>({...e})),backendVersion=0,backendReady=false,currentUser=null,saveQueue=Promise.resolve();
const $=i=>document.getElementById(i),esc=v=>String(v??'').replace(/[&<>"']/g,c=>'&#'+c.charCodeAt(0)+';');
let lastStatus='';
const say=text=>{lastStatus=text;$('msg').textContent=translate(text);$('status').hidden=!text};
let workerPromise=null,ocrText='',processingReceipt=false;
let tab='New claim',draft={},month='2026-12',canSave=true;
const LABEL={OK:'Within policy',OVER:'Over limit',INFO:'Needs info',DUP:'Possible duplicate',NR:'Not reimbursable',PART:'Partly reimbursable'};
const ACTIVITY_FIELDS={amount:'Claim amount',amt:'Eligible amount',exgst:'Amount before GST',excluded:'Excluded amount',hasReceipt:'Receipt included',nights:'Hotel nights',city:'City',attendees:'Attendees',purpose:'Business purpose',breakfast:'Breakfast included',words:'Amount in words',unclear:'Unclear receipt details',cls:'Travel class',ref:'Approval reference',gstin:'Invoice GSTIN',invname:'Invoice employee name',lines:'Line items',note:'Employee note',infoRequest:'Information requested','payment.amount':'Paid amount','payment.status':'Payment status','payment.date':'Payment date','payment.reference':'Payment reference',act:'Decision',fh:'Finance approval',emp:'Employee',trip:'Trip / project',cat:'Category',vendor:'Vendor',bill:'Bill number',date:'Expense date',name:'Name',n:'Name',email:'Email',dept:'Department',designation:'Designation',m:'Manager'};
const F=(k,l,type=k=='words'?'number':'text')=>`<label>${l}<input data-k="${k}" type="${type}" value="${esc(draft[k])}"></label>`;
const sel=(k,l,o)=>{const options=k=='cat'?[['','Select category'],...o]:o;return `<label>${l}<select data-k="${k}">${options.map(([v,t])=>`<option value="${esc(v)}"${draft[k]==v?' selected':''}>${esc(t)}</option>`).join('')}</select></label>`};
async function api(path,options={}){const response=await fetch(path,{...options,headers:{'Content-Type':'application/json',...(options.headers||{})},credentials:'same-origin',cache:'no-store'});let result={};try{result=await response.json()}catch{}if(!response.ok)throw Error(result.error||`Request failed (${response.status}).`);return result}
function renderAuth(mode='login',message=''){
 const register=mode=='register',panel=$('authPanel');
 $('appShell').hidden=true;panel.hidden=false;
 panel.innerHTML=`<h1 id="authTitle">Expense claim auditor</h1><p>${register?'Create a workspace or join one with an invitation code.':'Sign in to access your workspace claims.'}</p><form id="authForm" data-mode="${mode}">
 ${register?`<label>Your name<input name="name" autocomplete="name" required maxlength="100"></label><label>Company / workspace<input name="workspace" autocomplete="organization" maxlength="120"></label><label>Invitation code (optional)<input name="invite" autocomplete="off"></label>`:''}
 <label>Email<input name="email" type="email" autocomplete="email" required maxlength="254"></label>
 <label>Password<input name="password" type="password" autocomplete="${register?'new-password':'current-password'}" required minlength="${register?12:1}" maxlength="1024"></label>
 <div class="auth-actions"><button class="on" type="submit">${register?'Create account':'Sign in'}</button><button type="button" data-auth="${register?'login':'register'}">${register?'I already have an account':'Create account'}</button></div>
 </form><p class="auth-error" role="status">${esc(message)}</p>`;
 localizeDOM(document.body);
}
function setAccount(user){
 currentUser=user;$('appShell').hidden=false;$('authPanel').hidden=true;
 $('accountLabel').textContent=`${user.name} · ${user.workspace.name}`;$('accountLabel').hidden=false;
 $('logoutButton').hidden=false;$('inviteButton').hidden=user.role!='admin';
 $('appQrButton').hidden=false;
 $('updateButton').hidden=false;
}
function reviewCard({c,f,pay,out,status,head,lineResults}){
 const lines=lineResults.map(line=>`<li><strong class="${line.out}">${LABEL[line.out]}</strong> · ${esc(line.d)} ${rs(line.amt)} — ${esc(line.reason)}</li>`).join('');
 const payment=c.payment,paid=payment?.status=='Paid';
 return `<article class="${out}"><b>#${c.id} ${esc(name(c.emp,employeeList))}: ${esc(c.cat||'Category needed')}, ${esc(c.vendor||'Vendor needed')}</b><br>Claimed ${rs(c.amount)}, eligible ${rs(pay)}. ${LABEL[out]}. <span class="claim-status ${status=='Approved'?'approved':status=='Rejected'?'rejected':'pending'}">${esc(status)}</span><ul>${f.map(x=>`<li>${esc(x[0])}: ${esc(x[2])}</li>`).join('')}</ul>${lines?`<h3>Line-by-line audit</h3><ul>${lines}</ul>`:''}${c.note?`<small>Employee note: ${esc(c.note)}</small><br>`:''}${status=='Information requested'?`<p class="info-request"><strong>Information requested:</strong> ${esc(c.infoRequest||c.log||'Please update the claim details.')}</p>`:''}<small>${status=='Awaiting finance head'?'Finance head E028':'Manager '+name(employeeList.find(e=>e.id==c.emp)?.m,employeeList)}${head?'. Monthly total needs finance head approval':''}${c.log?'. '+esc(c.log):''}</small><section class="payment-record"><strong>Payment: ${paid?`Paid ${rs(payment.amount)} on ${esc(payment.date)}${payment.reference?` · Ref ${esc(payment.reference)}`:''}`:'Not paid'}</strong>${status=='Approved'&&!paid?`<div class="g"><label>Paid amount<input id="paymentAmount${esc(c.id)}" type="number" min="0" step="0.01" value="${esc(pay)}"></label><label>Payment date<input id="paymentDate${esc(c.id)}" type="date"></label><label>Transaction reference<input id="paymentReference${esc(c.id)}" maxlength="200"></label><button data-pay="${esc(c.id)}">Record payment</button></div>`:''}</section><p><label class="decision-note">Decision note<input id="n${esc(c.id)}" placeholder="${status=='Information requested'?'Message to employee':'Add a note before deciding'}" aria-label="Decision note"></label><small class="decision-guidance">A note is required to reject or request information. Flagged claims also need a note for approval.</small> ${status=='Information requested'?`<button data-edit="${esc(c.id)}">Respond to request</button>`:`<button data-edit="${esc(c.id)}">Edit</button>`} ${['Approve','Reject','Info'].map(a=>`<button data-act="${a}" data-id="${esc(c.id)}">${a=='Info'?'Request information':a}</button>`).join(' ')}</p></article>`
}
function renderData(v){
 const employees=employeeList.map(e=>`<tr><td>${esc(e.id)}<td>${esc(e.n)}<td>${esc(e.email)}<td>${esc(e.dept)}<td>${esc(e.designation)}<td>${esc(e.city)}<td>${esc(name(e.m,employeeList))}<td><button data-employee-delete="${esc(e.id)}">Remove</button></tr>`).join('');
 const trips=Object.entries(TRIPS).map(([id,t])=>`<tr><td>${esc(id)}<td>${esc(t[5])}<td>${esc(t[0])}<td>${esc(t[1])}<td>${esc(t[2])} – ${esc(t[3])}<td>${esc(name(t[4],employeeList))}</tr>`).join('');
 v.innerHTML=`<h2>Reference data</h2><p><strong>${esc(COMPANY.name)}</strong> · ${esc(COMPANY.headOffice)} · ${esc(COMPANY.currency)} · Company GSTIN ${esc(COMPANY.gstin)} · Reference date ${esc(REF)}</p><div class="data-sections"><section><h3>Employees and approvers</h3><div class="x"><table><tr><th>ID<th>Employee<th>Email<th>Department<th>Designation<th>Base city<th>Manager<th>Action</tr>${employees}</table></div><h3>Add employee</h3><div class="g"><label>Employee ID<input id="employeeId" maxlength="32"></label><label>Name<input id="employeeName" maxlength="100"></label><label>Email<input id="employeeEmail" type="email" maxlength="254"></label><label>Department<input id="employeeDept" maxlength="100"></label><label>Designation<input id="employeeDesignation" maxlength="100"></label><label>Base city<input id="employeeCity" maxlength="100"></label><label>Manager<select id="employeeManager"><option value="">None</option>${employeeList.map(e=>`<option value="${esc(e.id)}">${esc(e.id+' '+e.n)}</option>`).join('')}</select></label><button data-employee-add>Add employee</button></div></section><section><h3>Trips and projects</h3><div class="x"><table><tr><th>Reference<th>Type<th>Name<th>City<th>Dates<th>Owner</tr>${trips}</table></div></section><section><h3>City tiers</h3><p><strong>Tier 1</strong> · ${esc(T1.join(', '))}</p><p><strong>Tier 2</strong> · ${esc(T2.join(', '))}</p><p><strong>Tier 3</strong> · All other cities</p></section><section><h3>Current policy limits</h3><div class="limit-grid">${Object.entries(S.p).map(([key,value])=>`<div><span>${esc(key.replace(/_/g,' '))}</span><strong>${esc(value)}</strong></div>`).join('')}</div><p><button data-tab="Policy">Edit policy limits</button></p></section></div>`
}
function renderReport(R,v){
 const rows=R.filter(r=>r.c.date?.startsWith(month)),sum=(items,key)=>items.reduce((n,x)=>n+(+key(x)||0),0);
 const claimed=sum(rows,r=>r.c.amount),approved=sum(rows,r=>r.status=='Approved'?r.pay:0),pending=rows.filter(r=>!['Approved','Rejected'].includes(r.status)).length,flagged=rows.filter(r=>r.out!='OK').length;
 const labels=['Within 30 days','31–60 days','61–90 days','91–120 days','Over 120 days'];
 const aging=labels.map((label,i)=>({label,value:rows.filter(r=>{const days=Math.floor((Date.parse(REF)-Date.parse(r.c.date))/864e5);return i==0?days>=0&&days<=30:i==4?days>120:days>i*30&&days<=(i+1)*30}).length}));
 const categories=[...new Set([...CATS,...rows.map(r=>r.c.cat).filter(Boolean)])].map(label=>({label,value:sum(rows,r=>r.c.cat==label?r.c.amount:0)})).filter(x=>x.value>0).sort((a,b)=>b.value-a.value);
 const policies={P1:'Stale claims',P2:'Receipt requirements',P3:'Hotel',P4:'Meals',P5:'Client meals',P6:'Local travel',P7:'Intercity travel',P8:'Laundry',P9:'Non-reimbursable items',P10:'Duplicate bills',P11:'Business purpose',Trip:'Trip or project',Data:'Missing or unclear details'};
 const exceptionMap={};rows.forEach(r=>r.f.forEach(([rule])=>{const label=policies[rule]||(/^R\d+$/.test(rule)?'Custom rule':'Other checks');exceptionMap[label]=(exceptionMap[label]||0)+1}));
 const exceptions=Object.entries(exceptionMap).map(([label,value])=>({label,value})).sort((a,b)=>b.value-a.value).slice(0,6);
 const people={};rows.forEach(r=>{const person=people[r.c.emp]||={claimed:0,approved:0,exceptions:0};person.claimed+=+r.c.amount||0;if(r.status=='Approved')person.approved+=r.pay;if(r.out!='OK')person.exceptions++});
 const leaders=Object.entries(people).sort((a,b)=>b[1].claimed-a[1].claimed).slice(0,10);
 const statuses=[['Pending manager',rows.filter(r=>r.status=='Pending manager').length,'pending'],['Needs information',rows.filter(r=>r.status=='Information requested').length,'info'],['Finance head',rows.filter(r=>r.status=='Awaiting finance head').length,'finance'],['Approved',rows.filter(r=>r.status=='Approved').length,'approved'],['Rejected',rows.filter(r=>r.status=='Rejected').length,'rejected']];
 const maxAging=Math.max(1,...aging.map(x=>x.value)),maxCategory=Math.max(1,...categories.map(x=>x.value)),maxException=Math.max(1,...exceptions.map(x=>x.value));
 const kpis=[['Claims pending approval',pending,'of '+rows.length+' claims'],['Total claimed',rs(claimed),'for selected month'],['Approved amount',rs(approved),'manager-approved claims'],['Policy exceptions',flagged,'claims with a flag']];
 v.innerHTML=`<div class="report-toolbar"><div><h2>Expense Management Overview</h2><p>Amounts in INR · ${esc(COMPANY.name)}</p></div><div class="report-actions"><label>Report month<input id="month" type="month" value="${esc(month)}"></label><button data-csv>Download CSV</button><button data-print>Print / save PDF</button><button data-demo>Add demo claims</button></div></div>
 <div class="dashboard-kpis">${kpis.map(([label,value,note])=>`<section class="dashboard-kpi"><span>${esc(label)}</span><strong>${esc(value)}</strong><small>${esc(note)}</small></section>`).join('')}</div>
 ${rows.length?'':`<div class="dashboard-empty"><p>No claims for ${esc(month)} yet. Use Add demo claims or submit a receipt to populate this overview.</p></div>`}
 <div class="dashboard-grid dashboard-half"><section class="dashboard-panel"><h3>Review status</h3><p class="panel-caption">Claim count by current workflow stage</p><div class="status-list">${statuses.map(([label,value,kind])=>`<div><span class="status-key"><i class="${kind}"></i>${esc(label)}</span><strong>${value}</strong></div>`).join('')}</div></section>
 <section class="dashboard-panel"><h3>Claim aging</h3><p class="panel-caption">Days since expense date · as of ${esc(REF)}</p><div class="vertical-chart">${aging.map(x=>`<div class="vertical-column"><span class="bar-value">${x.value}</span><div class="vertical-track"><i style="height:${Math.round(x.value/maxAging*100)}%"></i></div><span class="bar-label">${esc(x.label)}</span></div>`).join('')}</div></section></div>
 <section class="dashboard-panel"><h3>Claimed amount by category</h3><p class="panel-caption">Submitted amounts · ${esc(month)}</p>${categories.length?`<div class="horizontal-chart">${categories.map(x=>`<div class="horizontal-row"><span>${esc(x.label)}</span><div class="horizontal-track"><i style="width:${Math.round(x.value/maxCategory*100)}%"></i></div><strong>${rs(x.value)}</strong></div>`).join('')}</div>`:'<p class="panel-empty">Category totals will appear when claims are submitted.</p>'}</section>
 <div class="dashboard-grid dashboard-half"><section class="dashboard-panel"><h3>Top spending employees</h3><p class="panel-caption">Selected month · claimed vs approved</p><div class="x"><table><thead><tr><th>Employee</th><th>Employee ID</th><th>Department</th><th>Claimed</th><th>Approved</th></tr></thead><tbody>${leaders.map(([id,b])=>{const e=employeeList.find(x=>x.id==id)||{};return `<tr><td>${esc(e.n||id)}</td><td>${esc(id)}</td><td>${esc(e.dept||'—')}</td><td>${rs(b.claimed)}</td><td>${rs(b.approved)}</td></tr>`}).join('')||'<tr><td colspan="5" class="panel-empty">No employee totals yet.</td></tr>'}</tbody></table></div></section>
 <section class="dashboard-panel"><h3>Policy exceptions by type</h3><p class="panel-caption">Flag occurrences · top six</p>${exceptions.length?`<div class="horizontal-chart exception-chart">${exceptions.map(x=>`<div class="horizontal-row"><span>${esc(x.label)}</span><div class="horizontal-track"><i style="width:${Math.round(x.value/maxException*100)}%"></i></div><strong>${x.value}</strong></div>`).join('')}</div>`:'<p class="panel-empty">No policy exceptions for this month.</p>'}</section></div>
 <p class="dashboard-footnote">All totals are based on saved claims. Approved amounts reflect manager decisions; payment records are tracked separately.</p>`;
}
function activityValue(value,field){if(value===null||value===undefined)return'—';if(['amount','amt','exgst','excluded','payment.amount'].includes(field)&&Number.isFinite(Number(value)))return rs(value);return typeof value=='object'?translate('Details updated'):String(value)}
function activitySummary(item){
 if(getLanguage()=='en')return item.summary;
 const entity=translate(item.entityType=='claim'?'Claim':item.entityType=='employee'?'Employee':'Policy');
 if(['claim.updated','payment.updated','employee.updated','policy.updated'].includes(item.action)){
  const identifier=item.entityType=='policy'?item.entityId:'#'+item.entityId;
  const label=translate(ACTIVITY_FIELDS[item.field]||item.field);
  return `${entity} ${identifier}: ${label} ${translate('changed from')} ${activityValue(item.before,item.field)} ${translate('to')} ${activityValue(item.after,item.field)}`;
 }
 if(item.action=='claim.created')return `${entity} #${item.entityId} ${translate('created with amount')} ${activityValue(item.after,'amount')}`;
 if(item.action=='claim.deleted')return `${entity} #${item.entityId} ${translate('deleted')}`;
 if(item.action=='employee.created')return `${entity} ${item.entityId} ${translate('added')}`;
 if(item.action=='employee.deleted')return `${entity} ${item.entityId} ${translate('removed')}`;
 return translate(item.summary);
}
function renderActivity(v){
 v.innerHTML='<h2>Activity log</h2><p>Who changed claim, employee, policy, and payment details—and when.</p><p>Loading recent activity…</p>';
 api('/api/activity?limit=100').then(({activities})=>{
  if(tab!='Activity log')return;
  if(!activities.length){v.innerHTML='<h2>Activity log</h2><p>No changes recorded yet. Updates will appear here with the member and time.</p>';localizeDOM(v);return}
  v.innerHTML=`<h2>Activity log</h2><p>Most recent ${activities.length} changes in this workspace.</p><div class="x"><table class="activity-table"><thead><tr><th>When</th><th>Who</th><th>Change</th><th>Before</th><th>After</th></tr></thead><tbody>${activities.map(item=>`<tr><td><time datetime="${new Date(item.createdAt*1000).toISOString()}">${new Date(item.createdAt*1000).toLocaleString()}</time></td><td><strong>${esc(item.actorName)}</strong><br><small>${esc(item.actorEmail)}</small></td><td>${esc(activitySummary(item))}<br><small>${esc(translate(item.entityType=='claim'?'Claim':item.entityType=='employee'?'Employee':'Policy'))} ${esc(item.entityId)} · ${esc(translate(ACTIVITY_FIELDS[item.field]||item.field))}</small></td><td>${esc(activityValue(item.before,item.field))}</td><td>${esc(activityValue(item.after,item.field))}</td></tr>`).join('')}</tbody></table></div>`;
  localizeDOM(v);
 }).catch(error=>{if(tab=='Activity log'){v.innerHTML='<h2>Activity log</h2><p>Activity could not be loaded.</p>';localizeDOM(v);say(error.message)}});
}
function renderMembers(v){
 v.innerHTML='<h2>Workspace members</h2><p>People with accounts in this workspace.</p><p>Loading members…</p>';
 api('/api/members').then(({members})=>{
  if(tab!='Members')return;
  if(!members.length){v.innerHTML='<h2>Workspace members</h2><p>No members found.</p>';localizeDOM(v);return}
  v.innerHTML=`<h2>Workspace members</h2><p>Signed-in workspace accounts and their access role.</p><div class="x"><table class="members-table"><thead><tr><th>Name</th><th>Email</th><th>Role</th><th>Account created</th></tr></thead><tbody>${members.map(member=>`<tr><td>${esc(member.name)}${member.isCurrentUser?` <small>(You)</small>`:''}</td><td>${esc(member.email)}</td><td>${esc(member.role=='admin'?'Admin':'Member')}</td><td><time datetime="${new Date(member.createdAt*1000).toISOString()}">${new Date(member.createdAt*1000).toLocaleDateString()}</time></td></tr>`).join('')}</tbody></table></div>`;
  localizeDOM(v);
 }).catch(error=>{if(tab=='Members'){v.innerHTML='<h2>Workspace members</h2><p>Members could not be loaded.</p>';localizeDOM(v);say(error.message)}});
}
function render(){$('appShell').classList.toggle('report-mode',tab=='Report');$('nav').innerHTML=['New claim','Review queue','Data','Policy','Report','Activity log','Members'].map(t=>`<button class="${t==tab?'on':''}" data-tab="${t}">${t}</button>`).join('');
const R=audit(S,employeeList),v=$('view');
if(tab=='New claim'){draft.emp||='E001';draft.cat??='';draft.trip??='';
v.innerHTML=`<p><label>Receipt (photos or PDF)<input id="file" type="file" multiple accept="image/*,application/pdf"></label></p><small>Upload one or more receipts. OCR supports English, Hindi and Telugu; review the extracted details before submitting.</small><div class="g">${sel('emp','Employee',employeeList.map(e=>[e.id,e.id+' '+e.n]))}${sel('trip','Trip or project',[['','None'],...Object.entries(TRIPS).map(([k,t])=>[k,k+' '+t[0]])])}${sel('cat','Category',CATS.map(c=>[c,c]))}${F('vendor','Vendor')}${F('bill','Bill number')}${F('date','Expense date','date')}${F('amount','Total with GST','number')}${F('exgst','Amount before GST','number')}${F('excluded','Non-reimbursable amount','number')}${F('city','City')}${F('nights','Hotel nights','number')}${F('attendees','Attendee names, comma separated')}${F('purpose','Business purpose')}${sel('breakfast','Breakfast included, or a breakfast bill',[['','No'],['Yes','Yes']])}${F('words','Amount in words, as a number')}${F('unclear','Unclear on receipt (clear once checked)')}${F('cls','Travel class')}${F('ref','Written approval reference')}${F('gstin','GSTIN on invoice')}${F('invname','Employee name on invoice')}${F('note','Employee note')}</div>${(draft.lines||[]).map((l,i)=>`<div class="g"><input data-i="${i}" data-l="d" value="${esc(l.d)}" aria-label="Item"><input data-i="${i}" data-l="amt" type="number" value="${esc(l.amt)}" aria-label="Item amount"><span><input type="checkbox" data-i="${i}" data-l="nr"${l.nr?' checked':''}> Not reimbursable</span><button data-del="${i}">Remove line</button></div>`).join('')}<button data-line>Add line item</button> <button data-add class="on">Submit claim</button>`}
if(tab=='Review queue')v.innerHTML=R.length?R.slice().reverse().map(reviewCard).join(''):'<p>No claims yet. Add one under New claim.</p>';
if(tab=='Data')renderData(v);
if(tab=='Activity log')renderActivity(v);
if(tab=='Members')renderMembers(v);
if(tab=='Policy')v.innerHTML='<p>Changes re-run every audit at once, using the saved receipt data. Approvals whose amount changes go back to pending.</p><div class="g">'+Object.entries(S.p).map(([k,n])=>`<label>${k.replace(/_/g,' ')}<input type="number" min="0" data-p="${k}" value="${n}"></label>`).join('')+'</div><h2>Extra rules</h2><ul>'+S.rules.map((u,i)=>`<li>R${i+1} ${esc(u.name)}: ${esc(u.cat)}, ${u.type} ${esc(u.val)}, ${LABEL[u.out]} <button data-unrule="${i}">Remove</button></li>`).join('')+`</ul><div class="g"><input id="rn" placeholder="Rule reason" aria-label="Rule reason"><select id="rc" aria-label="Category">${['Any',...CATS].map(x=>`<option>${x}</option>`).join('')}</select><select id="rt" aria-label="Condition"><option value="claim">One bill above ₹</option><option value="day">Day total above ₹</option><option value="word">Text contains</option></select><input id="rv" placeholder="Amount or word" aria-label="Amount or word"><select id="ro" aria-label="Outcome"><option value="OVER">Over limit</option><option value="INFO">Needs info</option><option value="NR">Not reimbursable</option></select><button data-rule>Add rule</button></div>`;
if(tab=='Report')renderReport(R,v);localizeDOM(document.body)}
function save(){if(!canSave||!backendReady)return;saveQueue=saveQueue.then(async()=>{const result=await api('/api/state',{method:'PUT',body:JSON.stringify({state:S,version:backendVersion})});backendVersion=result.version}).catch(error=>{backendReady=false;say(error.message.includes('changed')?'Workspace data changed in another session. Refresh the page before continuing.':`Could not save to the server: ${error.message}`)})}
async function loadWorkspace(){const saved=await api('/api/state');S=saved.state||structuredClone(DEFAULTS);if(!Array.isArray(S.employees))S.employees=EMP.map(e=>({...e}));employeeList=S.employees;backendVersion=saved.version;backendReady=true;if(!saved.state||!Array.isArray(saved.state.employees))save()}
function withTimeout(promise,milliseconds){return new Promise((resolve,reject)=>{let timedOut=false;const timer=setTimeout(()=>{timedOut=true;reject(Error('OCR setup timed out. Check your internet connection and retry.'))},milliseconds);promise.then(worker=>{clearTimeout(timer);if(timedOut)worker.terminate();else resolve(worker)},error=>{clearTimeout(timer);if(!timedOut)reject(error)})})}
function getOcrWorker(){if(!workerPromise){const logger=m=>{if(m.status=='loading language traineddata')say(`Downloading OCR language files: ${Math.round((m.progress||0)*100)}%`);else if(m.status=='recognizing text')say(`Reading receipt: ${Math.round((m.progress||0)*100)}%`)};workerPromise=withTimeout(window.Tesseract.createWorker(['eng','hin','tel'],1,{workerPath:'https://cdn.jsdelivr.net/npm/tesseract.js@5.1.1/dist/worker.min.js',langPath:'https://raw.githubusercontent.com/tesseract-ocr/tessdata_fast/main',corePath:'https://cdn.jsdelivr.net/npm/tesseract.js-core@5.1.1',gzip:false,logger,errorHandler:error=>say(`OCR setup failed: ${error.message||error}`)}),180000).catch(error=>{workerPromise=null;throw error})}return workerPromise}
function enhanceOcrCanvas(source,width,height){
 const longest=Math.max(width,height),scale=Math.min(3,Math.max(1,1800/longest),2600/longest);
 const canvas=document.createElement('canvas');canvas.width=Math.max(1,Math.round(width*scale));canvas.height=Math.max(1,Math.round(height*scale));
 const context=canvas.getContext('2d',{willReadFrequently:true});if(!context)throw Error('Could not prepare the receipt image for OCR.');
 context.fillStyle='#fff';context.fillRect(0,0,canvas.width,canvas.height);context.drawImage(source,0,0,canvas.width,canvas.height);
 const pixels=context.getImageData(0,0,canvas.width,canvas.height),data=pixels.data;
 for(let i=0;i<data.length;i+=4){const gray=.2126*data[i]+.7152*data[i+1]+.0722*data[i+2],contrast=Math.max(0,Math.min(255,(gray-128)*1.25+128));data[i]=data[i+1]=data[i+2]=contrast;data[i+3]=255}
 context.putImageData(pixels,0,0);return canvas
}
async function recognizeReceipt(file,worker){if(file.type!='application/pdf'){
if(typeof createImageBitmap!='function'){say('Image enhancement is unavailable; reading the original receipt…');return(await worker.recognize(file)).data.text}
let bitmap;try{bitmap=await createImageBitmap(file)}catch{say('Could not enhance this image; trying the original receipt…');return(await worker.recognize(file)).data.text}
try{let enhanced;try{enhanced=enhanceOcrCanvas(bitmap,bitmap.width,bitmap.height)}catch{say('Could not enhance this image; trying the original receipt…');return(await worker.recognize(file)).data.text}
return(await worker.recognize(enhanced)).data.text}finally{bitmap.close()}}
if(!window.pdfjsLib)throw Error('PDF reader could not load');
pdfjsLib.GlobalWorkerOptions.workerSrc='https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js';
const pdf=await pdfjsLib.getDocument({data:await file.arrayBuffer()}).promise,text=[];
for(let n=1;n<=Math.min(pdf.numPages,3);n++){say(`Reading receipt page ${n} of ${Math.min(pdf.numPages,3)}…`);const page=await pdf.getPage(n),viewport=page.getViewport({scale:1.75}),canvas=document.createElement('canvas');canvas.width=viewport.width;canvas.height=viewport.height;await page.render({canvasContext:canvas.getContext('2d'),viewport}).promise;text.push((await worker.recognize(enhanceOcrCanvas(canvas,canvas.width,canvas.height))).data.text)}
return text.join('\n')}
async function read(file){if(file.size>10e6){say('Choose a file under 10 MB.');return}
processingReceipt=true;
for(const key of 'vendor,bill,date,amount,exgst,excluded,city,nights,attendees,breakfast,words,unclear,cls,ref,gstin,invname,hash,cat'.split(','))delete draft[key];draft.lines=[];draft.hasReceipt=true;ocrText='';
try{try{if(globalThis.crypto&&crypto.subtle)draft.hash=[...new Uint8Array(await crypto.subtle.digest('SHA-256',await file.arrayBuffer()))].map(b=>b.toString(16).padStart(2,'0')).join('')}catch{delete draft.hash}
say('Preparing local multilingual OCR…');const text=await recognizeReceipt(file,await getOcrWorker());ocrText=normalizeReceiptText(text);
const extracted=parseReceiptText(ocrText);Object.assign(draft,extracted);render();
if(ocrText){$('view').insertAdjacentHTML('beforeend',`<details class="ocr-text" open><summary>Recognized receipt text — check before submitting</summary><pre>${esc(ocrText)}</pre></details>`);say(Object.keys(extracted).length?'Receipt read locally. Review and correct the extracted fields before submitting.':'Receipt text was recognized, but no claim fields matched. Check the text below and enter the details manually.')}
else say('No readable text found. Enter the receipt details manually; the file is still marked as provided.')}
catch(error){render();const detail=error instanceof Error?error.message:'OCR service unavailable';say(`Local OCR could not finish (${detail}). Enter the details manually; no receipt data was uploaded.`)}
finally{processingReceipt=false}}
document.addEventListener('input',e=>{const d=e.target.dataset;if(d.k)draft[d.k]=e.target.value;if(d.l)draft.lines[d.i][d.l]=d.l=='nr'?e.target.checked:e.target.value});
document.addEventListener('change',e=>{const t=e.target;if(t.id=='languageSelect'){setLanguage(t.value);if(!$('appShell').hidden)render();else localizeDOM(document.body);say(lastStatus);return}if(t.id=='file'&&t.files[0]){if(processingReceipt)return say('Wait for receipt processing to finish first.');queue=[...t.files];read(queue.shift())}if(t.dataset.p&&t.value!==''&&+t.value>=0){S.p[t.dataset.p]=+t.value;save();say('Policy updated and claims re-audited.')}if(t.id=='month'){month=t.value;render()}});
document.addEventListener('click',async e=>{const b=e.target.closest('button');if(!b)return;const d=b.dataset;
if(d.auth){renderAuth(d.auth);return}
if(b.id=='inviteButton'){try{const result=await api('/api/invitations',{method:'POST',body:'{}'});window.prompt(`Share this one-use invitation to ${result.workspace}. It expires in ${result.expiresInHours} hours.`,result.code)}catch(error){say(error.message)}return}
if(b.id=='logoutButton'){try{await api('/api/auth/logout',{method:'POST',body:'{}'});backendReady=false;currentUser=null;renderAuth()}catch(error){say(error.message)}return}
if(b.id=='appQrButton'){
 const target=new URL('./',location.href).href;
 try{
  const response=await fetch(`/api/app-qr?url=${encodeURIComponent(target)}`,{credentials:'same-origin',cache:'no-store'});
  if(!response.ok){
   let result={};
   try{result=await response.json()}catch{}
   throw Error(result.error||`Could not create QR code (${response.status}).`);
  }
  const image=$('appQrImage');
  if(image.dataset.objectUrl)URL.revokeObjectURL(image.dataset.objectUrl);
  image.dataset.objectUrl=URL.createObjectURL(await response.blob());
  image.src=image.dataset.objectUrl;
  $('appQrLink').href=target;
  $('appQrLink').textContent=target;
  $('appQrLink').setAttribute('aria-label',translate('Open app link'));
  $('appQrWarning').hidden=location.protocol=='https:'&&location.hostname!='localhost'&&location.hostname!='127.0.0.1';
  $('appQrDialog').showModal();
 }catch(error){say(error.message)}
 return
}
if(b.dataset.reloadUpdate=='true'){
 if(navigator.serviceWorker?.controller)navigator.serviceWorker.controller.postMessage({type:'SKIP_WAITING'});
 setTimeout(()=>window.location.reload(),150);
 return
}
if(b.id=='updateButton'){
 b.disabled=true;
 b.textContent='Checking…';
 delete b.dataset.reloadUpdate;
 try{
  const status=await api('/api/update/status');
  const registration='serviceWorker'in navigator?await navigator.serviceWorker.getRegistration():null;
  await registration?.update();
  if(status.updateAvailable){
   b.textContent='Reload app';
   b.dataset.reloadUpdate='true';
   say(`A newer GitHub commit is available (${status.latestCommit.slice(0,7)}). Redeploy or pull it, then reload the app.`);
  }else if(status.commitKnown){
   b.textContent='Check updates';
   say('The deployed app matches the latest GitHub commit.');
  }else{
   b.textContent='Check updates';
   say(`Latest GitHub commit: ${status.latestCommit.slice(0,7)}. This deployment does not expose its commit ID.`);
  }
 }catch(error){
  b.textContent='Check updates';
  say(error.message);
 }finally{
  b.disabled=false;
 }
 return
}
if('employeeAdd'in d){
 const employee={id:$('employeeId').value.trim().toUpperCase(),n:$('employeeName').value.trim(),email:$('employeeEmail').value.trim(),dept:$('employeeDept').value.trim(),designation:$('employeeDesignation').value.trim(),city:$('employeeCity').value.trim(),m:$('employeeManager').value};
 if(!/^[A-Z0-9_-]{1,32}$/.test(employee.id)||!employee.n)return say('Enter a valid employee ID and name.');
 if(employee.email&&!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(employee.email))return say('Enter a valid employee email address.');
 if(employeeList.some(item=>item.id==employee.id))return say('That employee ID already exists.');
 employeeList=[...employeeList,employee];S.employees=employeeList;save();render();say(`Employee ${employee.id} added and saved.`);return
}
if(d.employeeDelete){
 if(S.claims.some(claim=>claim.emp==d.employeeDelete)||employeeList.some(employee=>employee.m==d.employeeDelete))return say('This employee is referenced by a claim or manager record and cannot be removed.');
 employeeList=employeeList.filter(employee=>employee.id!=d.employeeDelete);S.employees=employeeList;save();render();say(`Employee ${d.employeeDelete} removed.`);return
}
if(d.tab){if(processingReceipt)return say('Wait for receipt processing to finish first.');tab=d.tab;say('');render()}
if('add'in d&&processingReceipt)return say('Wait for receipt processing to finish before submitting.');
if('add'in d&&(draft.lines||[]).some(line=>+line.amt<0))return say('Line item amounts cannot be negative.');
if('add'in d){if(+draft.amount<0||+draft.excluded<0)return say('Amounts cannot be negative.');const c={...draft,id:draft.id||S.claims.length+1};if(c.infoRequest)c.log=`${c.log?c.log+' | ':''}Claim resubmitted with updated information`;delete c.infoRequest;delete c.act;delete c.fh;const i=S.claims.findIndex(x=>x.id==c.id);i<0?S.claims.push(c):S.claims[i]=c;draft={emp:c.emp,trip:c.trip};save();
if(queue.length){render();read(queue.shift())}else{tab='Review queue';render();say('Claim audited.')}}
if(d.edit){draft=structuredClone(S.claims.find(x=>x.id==d.edit));tab='New claim';render()}
if('line'in d){(draft.lines||=[]).push({d:'',amt:'',nr:false});render()}
if('del'in d){draft.lines.splice(d.del,1);render()}
if('demo'in d){if(S.claims.some(c=>String(c.id).startsWith('D')))return say('Demo claims are already loaded.');S.claims.push(...DEMO_CLAIMS.map(c=>structuredClone(c)));save();render();say('12 sample claims added. Review the queue to see policy flags and outcomes.')}
if(d.pay){const result=audit(S,employeeList).find(r=>String(r.c.id)==d.pay);if(!result||result.status!='Approved')return say('Only approved claims can be marked paid.');const amount=Number($('paymentAmount'+d.pay).value),date=$('paymentDate'+d.pay).value,reference=$('paymentReference'+d.pay).value.trim();if(!Number.isFinite(amount)||amount<0||amount>result.pay)return say('Enter a payment amount from zero up to the eligible amount.');if(!date)return say('Enter the payment date.');result.c.payment={status:'Paid',amount,date,reference};save();render();say(`Payment recorded for claim #${d.pay}.`)}
if('rule'in d){const u={name:$('rn').value.trim(),cat:$('rc').value,type:$('rt').value,val:$('rv').value.trim(),out:$('ro').value};if(!u.name||!u.val||(u.type!='word'&&!(+u.val>=0)))return say('Enter a reason and a valid amount or word.');S.rules.push(u);save();render();say('Rule added and claims re-audited.')}
if(d.unrule){S.rules.splice(d.unrule,1);save();render()}
if(d.act){const r=audit(S,employeeList).find(r=>r.c.id==d.id),c=r.c,note=$('n'+d.id).value.trim();
if((d.act!='Approve'||r.out!='OK')&&!note){$('n'+d.id).focus();return say(`Add a decision note for claim #${c.id}.`)}
if(d.act=='Approve'&&r.out=='DUP')return say('A possible duplicate cannot be approved. Reject it or request information.');
const second=r.status=='Awaiting finance head'&&d.act=='Approve';c.fh=second;c.act=d.act;
if(d.act=='Info')c.infoRequest=note;else delete c.infoRequest;
if(d.act=='Approve')c.amt=audit(S,employeeList).find(x=>x.c.id==d.id).pay;
c.log=`${c.log?c.log+' | ':''}${second?'Finance head':'Manager'} ${d.act=='Info'?'requested information':d.act}: ${note||'no note'}`;save();render();say(`Claim #${c.id} updated.`)}
if('print'in d){window.print()}
if('csv'in d){const q=v=>{v=String(v??'');if(/^[=+\-@]/.test(v))v="'"+v;return'"'+v.replace(/"/g,'""')+'"'};
const data='\ufeff'+[['Claim','Employee','Date','Trip','Category','Vendor','Bill','Claimed','Eligible','Approved','Payment status','Paid amount','Payment date','Payment reference','Audit','Status','Reasons','Decisions'],...audit(S,employeeList).filter(r=>r.c.date?.startsWith(month)).map(({c,f,pay,out,status})=>[c.id,name(c.emp,employeeList),c.date,c.trip,c.cat,c.vendor,c.bill,c.amount,pay,status=='Approved'?pay:0,c.payment?.status||'Unpaid',c.payment?.amount||0,c.payment?.date||'',c.payment?.reference||'',LABEL[out],status,f.map(x=>x[0]+': '+x[2]).join('; '),c.log])].map(r=>r.map(q).join(',')).join('\n');
try{const a=document.createElement('a');a.href=URL.createObjectURL(new Blob([data],{type:'text/csv'}));a.download=`expenses-${month}.csv`;a.click()}catch{say('The download was not saved.')}}});
document.addEventListener('submit',async e=>{const form=e.target;if(form.id!='authForm')return;e.preventDefault();const values=Object.fromEntries(new FormData(form));const mode=form.dataset.mode;try{const endpoint=mode=='register'?'/api/auth/register':'/api/auth/login',result=await api(endpoint,{method:'POST',body:JSON.stringify(values)});setAccount(result.user);await loadWorkspace();render();say(`Connected to ${currentUser.workspace.name}. Claims are saved securely on this server.`)}catch(error){renderAuth(mode,error.message)}});
$('languageSelect').value=getLanguage();localizeDOM(document.body);
async function start(){try{const session=await api('/api/auth/me');setAccount(session.user);await loadWorkspace();render()}catch(error){if(error.message.includes('Sign in'))renderAuth();else renderAuth('login',`Backend connection failed: ${error.message}`)}}
start();
let installPrompt=null;
const installApp=$('installApp');
const appQrDialog=$('appQrDialog');
appQrDialog.addEventListener('close',()=>{
 const image=$('appQrImage');
 if(image.dataset.objectUrl){URL.revokeObjectURL(image.dataset.objectUrl);delete image.dataset.objectUrl}
 image.removeAttribute('src');
});
window.addEventListener('beforeinstallprompt',event=>{event.preventDefault();installPrompt=event;installApp.hidden=false});
window.addEventListener('appinstalled',()=>{installPrompt=null;installApp.hidden=true;say('Expense Auditor installed. You can open it from your apps.')});
installApp.addEventListener('click',async()=>{if(!installPrompt)return;try{await installPrompt.prompt();const result=await installPrompt.userChoice;say(result.outcome=='accepted'?'Expense Auditor installed.':'Installation cancelled.')}catch(error){say(`Could not install the app: ${error.message||error}`)}finally{installPrompt=null;installApp.hidden=true}});
if('serviceWorker'in navigator)navigator.serviceWorker.register('./sw.js').catch(error=>say(`App offline setup failed: ${error.message||error}`));
