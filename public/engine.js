// Policy rules only: no AI, no page code.
import {REF,GST,EMP,TRIPS,CATS,cityTier} from './data.js';
export const BAN=/\b(beer|wine|whisky|whiskey|rum|vodka|liquor|alcohol|cigarettes?|tobacco|gutka|mini ?bar|movie|in.?room entertainment|traffic fine|fines?|penalties?|personal (?:purchases?|items?|expenses?))\b|शराब|बीयर|तंबाकू|जुर्माना|निजी खरीद|व्यक्तिगत खरीद|మద్యం|బీర్|పొగాకు|వినోదం|జరిమానా|వ్యక్తిగత కొనుగోలు/i;
export const rs=n=>'₹'+(+n||0).toLocaleString('en-IN',{maximumFractionDigits:2}),
norm=s=>String(s||'').toLowerCase().replace(/[^\p{L}\p{M}\p{N}]/gu,''),
name=(id,employees=EMP)=>(employees.find(e=>e.id==id)||{}).n||id;
export function audit(S,employees=EMP){const p=S.p,sum={},seen=[],month={};
return S.claims.map(c=>{const f=[],add=(r,o,t)=>f.push([r,o,t]),amt=+c.amount||0,t=TRIPS[c.trip],city=(c.city||t?.[1]||'').trim().toLowerCase(),tier=cityTier(city),live=c.act!='Reject';
const lines=c.lines||[],ex9=lines.length?lines.filter(l=>l.nr||BAN.test(l.d)).reduce((s,l)=>s+(+l.amt||0),0):+c.excluded||0;
let pay=Math.max(0,amt-ex9);
if(c.unclear)add('Data','INFO','Check unclear on receipt: '+c.unclear);
if(+c.words&&+c.words!=amt)add('Data','INFO',`Amount in words ${rs(c.words)} does not match figures ${rs(amt)}`);
if(lines.length&&Math.abs(lines.reduce((s,l)=>s+(+l.amt||0),0)-amt)>1)add('Data','INFO','Line items do not add up to the total');
const cap=(key,limit,r,label)=>{const used=sum[key]||0,ok=Math.max(0,Math.min(pay,limit-used));if(pay>ok)add(r,'OVER',`${label} limit ${rs(limit)}; ${rs(pay-ok)} over`);pay=ok;if(live)sum[key]=used+ok};
if(amt<=0)add('Data','INFO','Total amount is missing or unreadable; enter it from the receipt');
if(!c.date)add('Data','INFO','Expense date is missing or unreadable; enter it from the receipt');
if(!CATS.includes(c.cat))add('Data','INFO','Select the expense category');
if(!String(c.vendor||'').trim())add('Data','INFO','Vendor name is missing or unreadable; enter it from the receipt');
if(c.date>REF)add('Data','INFO','Expense date is in the future');
if((Date.parse(REF)-Date.parse(c.date))/864e5>p.submission_window)add('P1','INFO',`Older than ${p.submission_window} days; manager approval needed`);
if(!t)add('P11','INFO','No trip, client or project named');
else{if(t[4]!=c.emp)add('Trip','INFO','Trip is assigned to another employee');if(c.date&&(c.date<t[2]||c.date>t[3]))add('Trip','INFO','Date is outside the trip or project dates')}
if(ex9)add('P9',pay?'PART':'NR',`${rs(ex9)} of non-reimbursable items removed`);
const dup=live&&seen.find(d=>(norm(c.bill)&&norm(c.bill)==norm(d.bill))||(norm(c.vendor)&&norm(c.vendor)==norm(d.vendor)&&c.date==d.date&&amt==+d.amount)||(c.hash&&c.hash==d.hash));
if(dup){add('P10','DUP',`Matches claim #${dup.id} by ${name(dup.emp,employees)}`);pay=0}
if(c.cat=='Hotel'){const n=+c.nights,lim=p['hotel_tier'+tier],ex=(+c.exgst||0)*(amt?Math.max(0,amt-ex9)/amt:0);
if(!n||!ex)add('P3','INFO','Enter nights and amount before GST');
else if(ex>lim*n){add('P3','OVER',`Tier ${tier}: ${rs(ex)} before GST against ${rs(lim)} × ${n} night(s)`);pay*=lim*n/ex}
if(String(c.gstin||'').toUpperCase()!=GST)add('P3','INFO','Company GSTIN is missing or different');
if(!norm(c.invname).includes(norm(name(c.emp,employees))))add('P3','INFO','Employee name is missing or different on the invoice')}
if(c.cat=='Meal'&&c.breakfast=='Yes'&&S.claims.some(h=>{const gap=(Date.parse(h.date)-Date.parse(c.date))/864e5;return h.cat=='Hotel'&&h.breakfast=='Yes'&&h.act!='Reject'&&h.emp==c.emp&&gap>=0&&gap<(+h.nights||1)})){add('P4','NR','The hotel invoice already includes breakfast');pay=0}
if(c.cat=='Meal')cap([c.emp,c.date,city,'M'],p['meals_tier'+tier],'P4',`Tier ${tier} daily meal`);
if(c.cat=='Local travel')cap([c.emp,c.date,city,'L'],p.local_travel,'P6','Daily local travel');
if(c.cat=='Client meal'){const h=String(c.attendees||'').split(/[,;\n]/).filter(x=>x.trim()).length;if(!c.purpose)add('P5','INFO','Business purpose is missing');if(!h)add('P5','INFO','Attendee names are missing');else if(pay>h*p.client_meal_per_head&&!c.ref){add('P5','OVER',`Above ${rs(p.client_meal_per_head)} a head with no written approval`);pay=h*p.client_meal_per_head}}
if(c.cat=='Flight'){if(amt>p.flight_preapproval_above&&!c.ref)add('P7','INFO','Prior approval reference needed');if(!c.cls)add('P7','INFO','Flight class is missing');else if(/business|first/i.test(c.cls)){add('P7','NR','Only economy class is allowed');pay=0}}
if(c.cat=='Train'){if(!c.cls)add('P7','INFO','Train class is missing');else if(/1a|first|1st/i.test(c.cls)){add('P7','NR','Train class is above 2nd AC');pay=0}}
if(c.cat=='Laundry'){if(!t||(Date.parse(t[3])-Date.parse(t[2]))/864e5<=p.laundry_min_nights_exceeded){add('P8','NR',`Only for trips over ${p.laundry_min_nights_exceeded} nights`);pay=0}else cap([c.emp,c.date,'W'],p.laundry,'P8','Daily laundry')}
if(!c.hasReceipt){if(amt>p.receipt_required_above){add('P2','INFO',`Receipt required above ${rs(p.receipt_required_above)}`)}cap([c.emp,c.date?.slice(0,7),'N'],p.no_receipt_monthly_cap,'P2','Monthly no-receipt')}
S.rules.forEach((u,i)=>{if(u.cat!='Any'&&u.cat!=c.cat)return;const key=['U',i,c.emp,c.date],used=u.type=='day'?sum[key]||0:0;
const hit=u.type=='word'?norm([c.vendor,c.note,...lines.map(l=>l.d)].join(' ')).includes(norm(u.val)):used+pay>+u.val;
if(u.type=='day'&&live)sum[key]=used+pay;
if(hit){add('R'+(i+1),u.out,u.name);if(u.out=='NR')pay=0;else if(u.out=='OVER'&&u.type!='word')pay=Math.max(0,+u.val-used)}});
if(!dup&&live)seen.push(c);
pay=Math.round(pay*100)/100;const mk=c.emp+c.date?.slice(0,7);if(live)month[mk]=(month[mk]||0)+pay;
const out=['DUP','NR','INFO','OVER','PART'].find(o=>f.some(x=>x[1]==o))||'OK';
return{c,f,pay,out,mk}}).map((r,_,all)=>{r.head=month[r.mk]>p.finance_head_above;const c=r.c,same=c.amt==r.pay;
r.lineResults=(c.lines||[]).map(line=>{const banned=line.nr||BAN.test(line.d),out=banned?'NR':r.out=='PART'?'OK':r.out,issue=banned?['P9','NR','Non-reimbursable item']:r.f.find(item=>item[1]==out);return{...line,out,reason:issue?`${issue[0]}: ${issue[2]}`:'Within policy'}});
r.status=c.act=='Reject'?'Rejected':c.act=='Info'?'Information requested':c.act=='Approve'&&same?(r.head&&!c.fh?'Awaiting finance head':'Approved'):'Pending manager';return r})}
