// Roman Hinglish → Devanagari, word by word, for the Maya voice. Maya reads Devanagari as Hindi, but a Roman Hindi
// word ("neeche", "hawa", "seedhi") is read with English sounds. voicescript.js has a fast model rewrite each Hinglish
// line in mixed script; this list then changes any Hindi word the model left in Roman letters. English words ("wing",
// "lift", "vector") stay Roman. hindiCount() also tells maya.js whether a line is Hinglish at all.
// Each entry is "roman|variant|…:देवनागरी".
const WORDS = `
hai:है hain|hein:हैं ho:हो hoon|hu|hun:हूँ tha:था thi:थी thin:थीं hoga:होगा hogi:होगी honge:होंगे hona:होना hone:होने hota:होता hoti:होती hote:होते hua:हुआ hui:हुई hue:हुए
ka:का ki:की ke:के ko:को se:से mein|me|mai|mei:में pe:पे tak:तक liye:लिए wala:वाला wali:वाली wale:वाले
aur|or:और ya:या bhi:भी hi:ही toh|to:तो lekin:लेकिन magar:मगर par:पर agar:अगर jab:जब tab:तब tabhi:तभी jabki:जबकि
kyunki|kyonki|kyuki:क्योंकि isliye|isiliye:इसलिए matlab:मतलब yani|yaani:यानी jaise:जैसे jaisa:जैसा jaisi:जैसी
waise:वैसे aisa:ऐसा aisi:ऐसी aise:ऐसे kaisa:कैसा kaisi:कैसी kaise:कैसे kya:क्या kyun|kyon|kyu:क्यों kab:कब kahan|kaha:कहाँ
kaun:कौन kaunsa:कौनसा kaunsi:कौनसी kitna:कितना kitni:कितनी kitne:कितने jitna:जितना jitni:जितनी utna:उतना utni:उतनी
nahi|nahin|nhi:नहीं na:न mat:मत haan|han:हाँ bilkul:बिल्कुल sahi:सही galat:गलत theek|thik:ठीक accha|acha:अच्छा achha:अच्छा acchi|achhi:अच्छी
main:मैं mera:मेरा meri:मेरी mere:मेरे mujhe:मुझे hum:हम humne:हमने hamara:हमारा hamari:हमारी hume|humein:हमें
tum:तुम tumhe|tumhein:तुम्हें tumhara:तुम्हारा aap:आप aapka:आपका aapki:आपकी aapke:आपके aapko:आपको
yeh|ye|yah:यह woh|wo|vo|vah:वह yahi|yehi:यही wahi|vahi:वही yahan|yaha:यहाँ wahan|waha:वहाँ wahin:वहीं yahin:यहीं
is:इस us:उस iska:इसका iski:इसकी iske:इसके isko|ise:इसे isse:इससे isme|ismein:इसमें isi:इसी
uska:उसका uski:उसकी uske:उसके usko:उसे usse:उससे usme|usmein:उसमें unka:उनका unki:उनकी unke:उनके unhe|unhein:उन्हें unme|unmein:उनमें
inka:इनका inki:इनकी inke:इनके inhe:इन्हें jo:जो jise:जिसे jisme|jismein:जिसमें jiska:जिसका jiske:जिसके
apna:अपना apni:अपनी apne:अपने khud:खुद sab:सब sabhi:सभी sabse:सबसे har:हर koi:कोई kisi:किसी kuch|kuchh:कुछ
ek:एक do:दो teen:तीन chaar|char:चार paanch|panch:पाँच chhe|chhah:छह saat:सात aath:आठ nau:नौ das:दस sau:सौ hazaar|hazar:हज़ार
dono:दोनों teeno|teenon:तीनों pehla|pahla:पहला pehli:पहली pehle|pahle:पहले doosra|dusra:दूसरा doosri|dusri:दूसरी doosre|dusre:दूसरे
teesra|tisra:तीसरा teesri:तीसरी agla:अगला agli:अगली agle:अगले pichla:पिछला pichli:पिछली pichle:पिछले aakhri|akhri:आख़िरी
sirf:सिर्फ़ bas:बस bahut|bohot|bahot:बहुत zyada|jyada|jyaada:ज़्यादा kam:कम thoda:थोड़ा thodi:थोड़ी thode:थोड़े lagbhag:लगभग
phir|fir:फिर ab:अब abhi:अभी kabhi:कभी hamesha:हमेशा baad:बाद dobara|dubara:दोबारा wapas|vapas:वापस aaj:आज kal:कल
upar|oopar:ऊपर neeche|niche:नीचे aage:आगे peeche|piche:पीछे andar:अंदर bahar:बाहर paas|pass:पास door|dur:दूर beech|bich:बीच
saath|sath:साथ bina:बिना taraf:तरफ़ tarah:तरह jagah:जगह baar:बार wajah:वजह tareeka|tarika:तरीका
cheez|chiz:चीज़ cheezein|chizein:चीज़ें cheeze:चीज़ cheezon:चीज़ों baat:बात baatein:बातें kaam:काम naam:नाम sawaal|sawal:सवाल jawab:जवाब
farq|farak:फ़र्क़ fayda|faida:फ़ायदा nuksaan:नुकसान asli:असली naya:नया nayi|nai:नई naye:नए purana:पुराना purani:पुरानी purane:पुराने
bada:बड़ा badi:बड़ी bade:बड़े chhota|chota:छोटा chhoti|choti:छोटी chhote|chote:छोटे lamba:लंबा lambi:लंबी lambe:लंबे
seedha|sidha:सीधा seedhi|sidhi:सीधी seedhe|sidhe:सीधे ulta:उल्टा ulti:उल्टी tez:तेज़ tezi:तेज़ी dheere|dhire:धीरे dheema:धीमा dheemi:धीमी
poora|pura:पूरा poori|puri:पूरी poore:पूरे aadha|adha:आधा alag:अलग barabar:बराबर zaroori|jaruri:ज़रूरी aasaan|asaan:आसान mushkil:मुश्किल
sasta:सस्ता mehenga|mehnga:महंगा keemat|kimat:कीमत gehri:गहरी gehra:गहरा saaf:साफ़ mazedaar:मज़ेदार shuruaati:शुरुआती
hawa:हवा paani|pani:पानी zameen|zamin:ज़मीन aasmaan|asmaan:आसमान hissa:हिस्सा hisse:हिस्से rasta:रास्ता raste:रास्ते haath:हाथ
dhakka:धक्का zor:ज़ोर raftaar|raftar:रफ़्तार niyam:नियम jaadu|jadu:जादू raaz:राज़ khel:खेल bhasha:भाषा ginti:गिनती guna:गुना varg:वर्ग
jahaz|jahaaz:जहाज़ hawai:हवाई taakat|taqat:ताकत taakaton:ताकतों khichaav:खिंचाव dabaav|dabav:दबाव soch:सोच chori:चोरी yaad:याद
duniya:दुनिया log:लोग insaan:इंसान dimaag|dimag:दिमाग shabd:शब्द matlab:मतलब udaharan:उदाहरण misaal:मिसाल
shuru:शुरू khatam|khatm:ख़त्म band|bandh:बंद khul:खुल chahiye:चाहिए chahe:चाहे chahta:चाहता chahti:चाहती chahte:चाहते
karna:करना karne:करने karni:करनी karta:करता karti:करती karte:करते karo:करो kar:कर karke:करके kiya:किया kiye:किए ki:की karenge:करेंगे karega:करेगा karegi:करेगी
dena:देना dene:देने deta:देता deti:देती dete:देते do:दो diya:दिया di:दी de:दे dijiye:दीजिए
lena:लेना lene:लेने leta:लेता leti:लेती lete:लेते lo:लो liya:लिया le:ले
jaana|jana:जाना jaane|jane:जाने jaata|jata:जाता jaati|jati:जाती jaate|jate:जाते ja:जा jao:जाओ gaya:गया gayi|gai:गई gaye:गए jayega|jaayega:जाएगा jayegi|jaayegi:जाएगी jaye|jaaye:जाए
aana|ana:आना aata|ata:आता aati|ati:आती aate|ate:आते aaya|aya:आया aayi|ayi:आई aaye|aye:आए aayega|ayega:आएगा
raha:रहा rahi:रही rahe:रहे rehta|rahta:रहता rehti|rahti:रहती rehte|rahte:रहते
sakta:सकता sakti:सकती sakte:सकते
milta:मिलता milti:मिलती milte:मिलते mila:मिला mile:मिले milne:मिलने milkar:मिलकर
lagta:लगता lagti:लगती lagte:लगते laga:लगा lagakar:लगाकर
banta:बनता banti:बनती bante:बनते bana:बना bani:बनी bane:बने banata:बनाता banati:बनाती banao:बनाओ ban:बन
dekh:देख dekho:देखो dekhte:देखते dekhta:देखता dekhti:देखती dekhein|dekhen|dekhtein:देखें dekhiye:देखिए dekhenge:देखेंगे dikhta:दिखता dikhti:दिखती
samajh:समझ samjho:समझो samjhao:समझाओ samajhte|samjhte:समझते samajhta|samjhta:समझता samjhata:समझाता dikhata:दिखाता dikhati:दिखाती dikhate:दिखाते samajhna:समझना samjhenge|samjhege:समझेंगे samjhega:समझेगा samjhaunga:समझाऊँगा samjhate:समझाते
padh:पढ़ padhna:पढ़ना padhta:पढ़ता padta:पड़ता padti:पड़ती padte:पड़ते
bolta:बोलता bolti:बोलती bolo:बोलो kehta|kahta:कहता kehti:कहती kehte|kahte:कहते batao:बताओ batata:बताता batati:बताती
chal:चल chalo:चलो chalta:चलता chalti:चलती chalte:चलते chalake:चलाके chaliye:चलिए
rakh:रख rakho:रखो rakhta:रखता rakhti:रखती rakhte:रखते
badhta:बढ़ता badhti:बढ़ती badhte:बढ़ते badhata:बढ़ाता badhati:बढ़ाती badhao:बढ़ाओ
badalta:बदलता badalte:बदलते badalna:बदलना badla:बदला badle:बदले
nikalta|nikaalta:निकलता nikalti:निकलती uthata:उठाता utha:उठा uthaya:उठाया ubhra:उभरा
mudta:मुड़ता mudti:मुड़ती mudana:मोड़ना modte:मोड़ते mud:मुड़
dhakel:धकेल dhakelta:धकेलता dhakelti:धकेलती dhakeli:धकेली dhakela:धकेला dhako:धको
kheenchta|khinchta:खींचता kheenchti|khinchti:खींचती udta:उड़ता udti:उड़ती udne:उड़ने udna:उड़ना gir:गिर girta:गिरता
pahunchta:पहुँचता pahunchti:पहुँचती guzar:गुज़र guzarti:गुज़रती guzre:गुज़रे daudta:दौड़ता bhagna|bhaagna:भागना
pakad:पकड़ pakadti:पकड़ती pakadta:पकड़ता jodo:जोड़ो jod:जोड़ todta:तोड़ता tootta:टूटता ladta:लड़ता takraati:टकराती
seekh:सीख seekhne:सीखने seekhte:सीखते sikhata:सिखाता poochta|puchta:पूछता poocho:पूछो bhejta:भेजता bhejna:भेजना maangta:माँगता
kholo:खोलो jaao:जाओ chalao:चलाओ dikhao:दिखाओ uthao:उठाओ kholta:खोलता kholte:खोलते khol:खोल bachata:बचाता rokati:रोकती rokta:रोकता chuka:चुका chuna:चुना paate:पाते
tey|tay:तय maan:मान mod:मोड़ modta:मोड़ता uthta:उठता uthti:उठती uthte:उठते uth:उठ girti:गिरती girte:गिरते chalata:चलाता sochta:सोचता sochte:सोचते socho:सोचो sochiye:सोचिए likh:लिख likhta:लिखता likho:लिखो likha:लिखा ginta:गिनता jodta:जोड़ता jodte:जोड़ते todna:तोड़ना ghoomta|ghumta:घूमता ghoomti|ghumti:घूमती ruk:रुक rukta:रुकता rukti:रुकती bhar:भर bharta:भरता khaali|khali:ख़ाली garam|garm:गरम thanda:ठंडा roshni:रोशनी aawaz|awaz:आवाज़ chalna:चलना rehna:रहना hamein:हमें kehna:कहना sunte:सुनते suno:सुनो jaanta|janta:जानता jaante|jante:जानते pata:पता lagao:लगाओ ghata:घटा ghatta:घटता ghatti:घटती zaada:ज़्यादा laata|lata:लाता laati:लाती laate:लाते baaki|baki:बाकी jahan|jaha:जहाँ bhatakti:भटकती istemal|istemaal:इस्तेमाल dunga:दूँगा gol:गोल neecha:नीचा kis:किस akele:अकेले itne:इतने itna:इतना itni:इतनी kareeb|karib:करीब jud:जुड़ judta:जुड़ता aapas|apas:आपस mil:मिल ud:उड़ kata:कटा banate:बनाते sa:सा si:सी se:से
`;
const MAP = new Map();
for (const entry of WORDS.trim().split(/\s+/)) {
  const [roman, deva] = entry.split(':');
  for (const r of roman.split('|')) if (!MAP.has(r)) MAP.set(r, deva);
}
// Words that are also English ("give me time", "par value", "teen years", "mod operator", "US ka GDP"): written in
// Devanagari only when a Hindi word stands close by — on the same side of any comma or full stop, with at most one
// other word in between ("browser me app kholta" yes; "kya hai, give me time" no). The rest of the list is Hindi
// wherever it stands in a Hinglish line. A word in capitals (US, IS, FIR, PE) is an abbreviation and stays.
const BOTH = new Set(('to do hi me main is us or ban band mat log na di de le lo ja pass door kal das bas ate char gai hum mile mud tab bich sa si '
  + 'thin hue mere par agar jab fir teen beech mil mod ab ho ye yah kar maan gir kata aye bane').split(' '));
const sure = w => MAP.has(w) && !BOTH.has(w);   // a word that is only Hindi
// a line's words with the text before each one, and whether the word is Hindi there
function words(line) {
  const parts = String(line).split(/([A-Za-z]+)/), ws = [];   // odd indexes are words
  for (let i = 1; i < parts.length; i += 2) ws.push({ text: parts[i], before: parts[i - 1], w: /^[A-Z]{2,}$/.test(parts[i]) ? '' : parts[i].toLowerCase() });
  const joined = (a, b) => /^[ -]+$/.test(ws[b].before) && b > a;   // ws[a] and ws[b] (b = a + 1) with only spaces or a hyphen between
  const near = (k, dir) => {
    // "to" also joins English words ("input to output", from an arrow): it needs a Hindi word right beside it
    for (let j = k + dir, skipped = ws[k].w === 'to' ? 1 : 0; j >= 0 && j < ws.length; j += dir) {
      if (!joined(Math.min(j, j - dir), Math.max(j, j - dir))) return false;
      if (sure(ws[j].w)) return true;
      if (BOTH.has(ws[j].w)) continue;
      if (++skipped > 1) return false;
    }
    return false;
  };
  for (let k = 0; k < ws.length; k++) ws[k].hindi = sure(ws[k].w) || (BOTH.has(ws[k].w) && (near(k, -1) || near(k, 1)));
  return { parts, ws };
}
// how many words of a line are surely Hindi (maya.js: two or more make the line Hinglish)
const hindiCount = line => words(line).ws.filter(x => sure(x.w)).length;
// a line → the same line with its Hindi words in Devanagari (punctuation, numbers and English words untouched)
function toDevanagari(line) {
  const { parts, ws } = words(line);
  ws.forEach((x, k) => { if (x.hindi) parts[2 * k + 1] = MAP.get(x.w); });
  return parts.join('');
}
// a Roman word this list writes in Devanagari somewhere (voicescript.js accepts it in a model's answer)
const isHindiWord = w => MAP.has(String(w).toLowerCase());
module.exports = { toDevanagari, hindiCount, isHindiWord };
