const TOTAL_LABEL = String.raw`(?:\b(?:grand\s*total|bill\s*total|invoice\s*total|total(?:\s+(?:amount|due|payable|with\s+gst))?|amount\s+due|net\s+payable|kul\s*(?:rashi|raashi|dey)?|dey\s*rashi|mott(?:am|ham)(?:\s*(?:chellimpu|rupaayalu))?|chelinchavalasina\s*mottam)\b|कुल\s*(?:राशि|देय)?|देय\s*राशि|మొత్తం\s*(?:చెల్లింపు|రూపాయలు)?|చెల్లించవలసిన\s*మొత్తం)`;
const MONEY = String.raw`(?:₹\s*|INR\s*|Rs\.?\s*)?([\d][\d,]*(?:\.\d{1,2})?)`;
const EXCLUDED_ITEM = /\b(beer|wine|whisky|whiskey|rum|vodka|liquor|alcohol|cigarettes?|tobacco|minibar|movie|in.?room entertainment|fines?|penalties?|personal (?:purchases?|items?|expenses?)|sharaab|sharab|tambaku|jurmana|nij(?:i|ee) kharid|madira|madya|vinodam|vyaktigata konugolu)\b|शराब|बीयर|तंबाकू|जुर्माना|निजी खरीद|व्यक्तिगत खरीद|मदिरा|మద్యం|బీర్|పొగాకు|వినోదం|జరిమానా|వ్యక్తిగత కొనుగోలు/iu;
const NUMBER_WORDS = new Map(Object.entries({
  zero:0,one:1,two:2,three:3,four:4,five:5,six:6,seven:7,eight:8,nine:9,ten:10,
  eleven:11,twelve:12,thirteen:13,fourteen:14,fifteen:15,sixteen:16,seventeen:17,eighteen:18,nineteen:19,
  twenty:20,thirty:30,forty:40,fifty:50,sixty:60,seventy:70,eighty:80,ninety:90,
  hundred:100,thousand:1000,lakh:100000,crore:10000000,
  शून्य:0,एक:1,दो:2,तीन:3,चार:4,पाँच:5,छह:6,सात:7,आठ:8,नौ:9,दस:10,ग्यारह:11,बारह:12,तेरह:13,
  बीस:20,इक्कीस:21,बाईस:22,तेईस:23,चौबीस:24,पच्चीस:25,छब्बीस:26,सत्ताईस:27,अट्ठाईस:28,उनतीस:29,
  तीस:30,इकतीस:31,बत्तीस:32,तैंतीस:33,चौंतीस:34,पैंतीस:35,छत्तीस:36,सैंतीस:37,अड़तीस:38,उनतालीस:39,
  चालीस:40,पैंतालीस:45,पचास:50,साठ:60,सत्तर:70,अस्सी:80,नब्बे:90,
  शंभर:100,सौ:100,हजार:1000,लाख:100000,करोड़:10000000,
  సున్నా:0,ఒకటి:1,రెండు:2,మూడు:3,నాలుగు:4,ఐదు:5,ఆరు:6,ఏడు:7,ఎనిమిది:8,తొమ్మిది:9,పది:10,
  పదకొండు:11,పన్నెండు:12,ఇరవై:20,ముప్పై:30,నలభై:40,యాభై:50,అరవై:60,డెబ్బై:70,ఎనభై:80,తొంభై:90,
  వంద:100,వందల:100,వెయ్యి:1000,వేయి:1000,లక్ష:100000,కోటి:10000000
}));
const NUMBER_FILLERS = new Set(['and','only','rupee','rupees','inr','rs','रुपये','रुपया','मात्र','केवल','रूपాయలు','రూపాయలు','మాత్రమే']);

const ROMAN_NUMBER_WORDS = {
  ek:1,do:2,teen:3,chaar:4,char:4,paanch:5,panch:5,chhah:6,chhe:6,cheh:6,saat:7,aath:8,nau:9,das:10,
  gyarah:11,baarah:12,barah:12,terah:13,chaudah:14,pandrah:15,solah:16,satrah:17,atharah:18,unnees:19,
  bees:20,ikkis:21,baais:22,bais:22,teis:23,chaubees:24,pachis:25,pachchees:25,chhabis:26,sattais:27,athaais:28,untis:29,
  tees:30,ikattis:31,battis:32,taintees:33,chauntis:34,paintees:35,chhattis:36,saintis:37,adtees:38,untalis:39,
  chaalis:40,pachaas:50,pachas:50,saath:60,sattar:70,assi:80,nabbe:90,sau:100,hazaar:1000,hajar:1000,lakh:100000,crore:10000000,
  okati:1,oka:1,rendu:2,moodu:3,naalugu:4,nalugu:4,aidu:5,ayidu:5,aaru:6,aru:6,edu:7,enimidi:8,tommidi:9,padi:10,
  padakondu:11,pannendu:12,iravai:20,muppai:30,nalabhai:40,yaabhai:50,yabhai:50,aravai:60,debbaai:70,debba:70,
  enabhai:80,tombhai:90,vanda:100,vandala:100,veyyi:1000,veyi:1000,laksha:100000,koti:10000000
};
for (const [word,value] of Object.entries(ROMAN_NUMBER_WORDS)) NUMBER_WORDS.set(word,value);
const ROMAN_NUMBER_FILLERS = new Set(['rupaye','rupaya','roopaye','rupaayalu','rupayalu','matra','keval','matrame']);

function labeledAmount(text, labels) {
  const match = text.match(new RegExp(`(?:${labels})\\s*[:：;=-]?\\s*${MONEY}`, 'iu'));
  if (!match) return '';
  const amount = Number(match[1].replace(/,/g, ''));
  return Number.isFinite(amount) && amount > 0 ? String(amount) : '';
}

function labeledText(text, labels) {
  const match = text.match(new RegExp(`(?:${labels})\\s*[:：;=-]\\s*([^\\n]+)`, 'iu'));
  return match?.[1]?.trim() || '';
}

function normalizeDigits(text) {
  return text.replace(/[०-९]/g, digit => String(digit.charCodeAt(0) - 0x0966))
    .replace(/[౦-౯]/g, digit => String(digit.charCodeAt(0) - 0x0c66));
}

function parseAmountWords(phrase) {
  const tokens = phrase.toLowerCase().replace(/[^\p{L}\p{M}]+/gu, ' ').trim().split(/\s+/);
  if (!tokens.length || tokens.some(token => token == 'paise' || token == 'पैसे' || token == 'పైసలు')) return '';
  let total = 0, current = 0, recognized = false;
  for (const token of tokens) {
    if (NUMBER_FILLERS.has(token) || ROMAN_NUMBER_FILLERS.has(token)) continue;
    const value = NUMBER_WORDS.get(token);
    if (value === undefined) return '';
    recognized = true;
    if (value == 100) current = (current || 1) * 100;
    else if (value >= 1000) { total += (current || 1) * value; current = 0; }
    else current += value;
  }
  const amount = total + current;
  return recognized && amount > 0 ? String(amount) : '';
}

function parseDate(text) {
  const iso = text.match(/\b(20\d{2})[-/.](\d{1,2})[-/.](\d{1,2})\b/);
  const parts = iso ? [iso[1], iso[2], iso[3]] : (() => {
    const local = text.match(/\b(\d{1,2})[-/.](\d{1,2})[-/.](20\d{2})\b/);
    return local ? [local[3], local[2], local[1]] : null;
  })();
  if (!parts) return '';
  const [year, month, day] = parts.map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return '';
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

export function normalizeReceiptText(text) {
  return String(text || '')
    .replace(/[\u200B-\u200D\uFEFF]/g, '')
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '')
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map(line => line.replace(/[ \t]+/g, ' ').trim())
    .filter(Boolean)
    .join('\n');
}

export function parseReceiptText(text) {
  const source = normalizeDigits(String(text || '').replace(/\r/g, '\n'));
  const result = {};
  const amount = labeledAmount(source, TOTAL_LABEL);
  if (amount) result.amount = amount;

  const exgst = labeledAmount(source, String.raw`(?:subtotal|sub\s*total|taxable\s+value|amount\s+before\s+gst|total\s+(?:before|excluding|excl\.?)\s*gst|kar\s+yogya\s+(?:rashi|moolya)|kar\s+poorv\s+rashi|pannu\s+mundu\s+(?:mottam|viluva)|pannu\s+viluva|कर\s*योग्य\s*(?:राशि|मूल्य)|कर\s*पूर्व\s*राशि|పన్ను\s*ముందు\s*(?:మొత్తం|విలువ)|పన్ను\s*విలువ)`);
  if (exgst) result.exgst = exgst;
  const attendees = labeledText(source, String.raw`(?:attendees?(?:\s+names?)?|attendee\s+names)`);
  if (attendees) result.attendees = attendees;
  const purpose = labeledText(source, String.raw`(?:business\s+purpose|purpose)`);
  if (purpose) result.purpose = purpose;
  const note = labeledText(source, String.raw`(?:employee\s+note|claimant\s+note)`);
  if (note) result.note = note;
  const words = source.match(/(?:amount\s+in\s+words|in\s+words|rashi\s+shabdon\s+mein|aksharon\s+mein|mottam\s+aksharallo|mottam\s+aksharalalo|राशि\s+शब्दों\s+में|अक्षरों\s+में|మొత్తం\s+అక్షరాల్లో)\s*[:：-]?\s*([^\n]+)/iu);
  const wordsLine = words?.[1] || source.split('\n').find(line =>
    /(?:rupees?|रुपये|रुपया|రూపాయలు|మాత్రమే)/iu.test(line) && !/\d/.test(line)
  );
  if (wordsLine) {
    const amountInWords = parseAmountWords(wordsLine);
    if (amountInWords) result.words = amountInWords;
  }

  const bill = source.match(/(?:invoice|receipt|billu|bill|bil|rasid|raseed|parchi|inv|बिल|रसीद|ఇన్వాయిస్|బిల్లు)[ \t]*(?:number|no\.?|sankhya|nambaru|namberu|num|#|संख्या|నంబరు|నం)?[ \t]*[:#：-]?[ \t]*([A-Z0-9][A-Z0-9/-]{2,})/iu);
  if (bill) result.bill = bill[1];

  const categoryText = source.toLowerCase();
  if (/\b(client meal|business meal|grahak bhojan|client bhojanam)\b|ग्राहक भोजन|క్లయింట్ భోజనం/u.test(categoryText)) result.cat = 'Client meal';
  else if (/\b(hotel|lodging|vasati|vasathi)\b|होटल|వసతి|హోటల్/u.test(categoryText)) result.cat = 'Hotel';
  else if (/\b(restaurant|cafe|food|meal|bhojan|khana|khaana|bhojanam|aaharam|aahaaram|tindi)\b|भोजन|खाना|रेस्तरां|ఆహారం|భోజనం|రెస్టారెంట్/u.test(categoryText)) result.cat = 'Meal';
  else if (/\b(taxi|cab|ride|local travel|yatra|prayanam|prayaanam)\b|टैक्सी|यात्रा|టాక్సీ|ప్రయాణం/u.test(categoryText)) result.cat = 'Local travel';
  else if (/\b(flight|airline|viman|vimaanam|udaan)\b|विमान|उड़ान|విమాన/u.test(categoryText)) result.cat = 'Flight';
  else if (/\b(train|railway|rail|railu)\b|रेल|రైలు/u.test(categoryText)) result.cat = 'Train';

  const firstLine = source.split('\n').map(line => line.trim()).find(line =>
    line.length >= 2 && /[\p{L}]/u.test(line) &&
    !/^(?:invoice|bill|billu|bil|receipt|tax invoice|subtotal|sub\s*total|gstin|date|total|tax|cgst|sgst|igst|payment|amount|rupees?|inr|rs\.?|kul|dey|rashi\s+shabdon|tareekh|tarikh|mott(?:am|ham)|pannu|mottam\s+aksharallo)\b|^(?:कुल|देय|राशि\s*शब्दों|दिनांक|तारीख|बिल|रसीद|बिल संख्या|कर|जीएसटी|మొత్తం|తేదీ|పన్ను|జీఎస్టీ)/iu.test(line)
  );
  if (firstLine) result.vendor = firstLine.slice(0, 100);

  const gstin = source.match(/\b(\d{2}[A-Z0-9]{13})\b/i);
  if (gstin) result.gstin = gstin[1].toUpperCase();

  const invoiceName = source.match(/(?:bill\s*to|invoice\s*to|customer\s*name|employee\s*name|karmachari\s+ka\s+naam|udyogi\s+peru|कर्मचारी\s*का\s*नाम|कर्मचारी\s*नाम|ఉద్యోగి\s*పేరు)\s*[:：-]\s*([^\n]+)/iu);
  if (invoiceName) result.invname = invoiceName[1].trim().slice(0, 100);

  const nights = source.match(/(\d{1,2})\s*(?:nights?|raatein?|raat|ratrulu|రాత్రులు|रातें?)/iu) ||
    source.match(/(?:hotel\s+)?nights?\s*[:：=-]?\s*(\d{1,2})/iu);
  if (nights) result.nights = nights[1];

  if (/breakfast\s+included|nashta\s+shamil|alpaharam\s+undi|నాశ్తా\s+శామిల్|नाश्ता\s+शामिल|అల్పాహారం\s+ఉంది/iu.test(source)) result.breakfast = 'Yes';

  const travelClass = source.match(/(?:class|travel class|vargam|taragati|वर्ग|తరగతి)\s*[:：-]\s*(economy|business|first|2nd\s*ac|1st\s*ac|aarthik|vyapaar|modati|rendo\s*ac|इकोनॉमी|बिज़नेस|आर्थिक|ఎకానమీ|బిజినెస్|సెకండ్\s*ఏసీ)/iu);
  if (travelClass) result.cls = travelClass[1];
  const approval = source.match(/(?:approval|approved\s*by|anumodan|anumodhan|aamodam|अनुमोदन|ఆమోదం)\s*(?:ref(?:erence)?|no\.?|number|sankhya|num|संख्या|నం)?\s*[:#：-]\s*([A-Z0-9/-]{3,})/iu);
  if (approval) result.ref = approval[1];

  const lines = source.split('\n').map(line => {
    const match = line.trim().match(/^(.{2,80}?)\s+(?:₹\s*|INR\s*|Rs\.?\s*)?([\d][\d,]*(?:\.\d{1,2})?)\s*$/iu);
    if (!match || /subtotal|sub\s*total|tax|gst|total|balance|change|discount|non[-\s]?reimbursable|excluded\s+amount|hotel\s+nights?|\b(?:kul|dey|mott(?:am|ham)|pannu)\b|కుల\s*మొత్తం|మొత్తం|कुल|कर/iu.test(match[1])) return null;
    const amount = Number(match[2].replace(/,/g, ''));
    if (!Number.isFinite(amount) || amount <= 0) return null;
    return {d: match[1].trim(), amt: amount, nr: EXCLUDED_ITEM.test(match[1])};
  }).filter(Boolean);
  if (lines.length) {
    result.lines = lines;
    const excluded = lines.filter(line => line.nr).reduce((sum, line) => sum + line.amt, 0);
    if (excluded) result.excluded = String(Math.round(excluded * 100) / 100);
  }
  const excluded = labeledAmount(source, String.raw`(?:non[-\s]?reimbursable(?:\s+amount)?|excluded\s+amount)`);
  if (excluded) result.excluded = excluded;

  const date = parseDate(source);
  if (date) result.date = date;
  const city = labeledText(source, String.raw`city(?:\s+of\s+expense)?`) ||
    'Mumbai,Delhi NCR,Bengaluru,Hyderabad,Chennai,Kolkata,Pune,Ahmedabad,Jaipur,Visakhapatnam,Kochi,Lucknow,Chandigarh'.split(',').find(name => new RegExp(`\\b${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i').test(source));
  if (city) result.city = city;
  return result;
}
