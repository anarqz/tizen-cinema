// Guess the language of a subtitle track from its text, for tracks that carry no language tag
// ("Undefined" in Jellyfin). Writing system first (Cyrillic, Greek, CJK...), then, for Latin text, the
// share of each language's most common short words. Returns a code the TV translates ('pt-br', 'es', ...).
'use strict';

const WORDS = {
  en: 'the you to and of it is that in what i me this we your my be have not do are was for on with he she they no just know',
  pt: 'que não de o a é e um uma eu você vocês isso se para com do da em os as está mas por meu minha ele ela nós foi tem ser aqui',
  es: 'que de no el la es y en lo un una por qué me se los las con para está pero mi eso su al como yo usted ustedes bien sí',
  fr: 'de je le la les et est pas vous que un une il ne ce qui en tu c\'est on à des du mais moi suis elle nous oui avec pour',
  de: 'ich die der und nicht das du ist zu sie es ein wir was mit den mir auf dich ja mich sich auch eine hier haben bin',
  it: 'che non di è e il la un una per mi ti sono si lo cosa ma ho con io questo hai del bene sei qui come voglio',
  nl: 'de het een ik je niet dat is en van wat we zijn hij maar met op er die het mij jij dit heb ze ben voor',
  sv: 'jag det är du inte att och en som har på vi med för den vad till ska kan han hon mig dig här också',
  da: 'så et om jeg det er du ikke at og en har på vi med til den hvad skal kan han hun mig dig her også noget nu efter',
  no: 'så et om jo hei jeg det er du ikke at og en har på vi med til den hva skal kan han hun meg deg her også noe nå etter',
  fi: 'on en ei se että ja mitä minä sinä hän me te ole oli kun mutta niin tämä nyt vain jos sen olen olet',
  pl: 'nie to się że w i na jest co jak z mnie mi ja tak ty do już jestem był tu go czy może',
  cs: 'to je se že a na v co jsem ne si já jak tak ale mi tady jsi by jsme pro mě jen už',
  hu: 'a az hogy nem és is egy ez van meg mi te én de csak ha már itt most vagy volt nekem mit',
  ro: 'să nu e și în de la ce o a cu mai pe un este eu tu am asta ai ca fi te mă sunt dar',
  tr: 've bir bu da ne ben sen için o mi çok var değil ama evet şey gibi daha seni beni onu',
  hr: 'je i da se u ne to na što sam su ti me mi ja si će li ali ga kako sve ovo bio',
  id: 'yang aku kau ini itu tidak dan di kita apa dia ke ada kamu akan untuk dengan saya tak bisa',
  vi: 'tôi không là có anh em và của một người này được cô cái đó chúng ta những đi',
};
const SETS = Object.fromEntries(Object.entries(WORDS).map(([k, v]) => [k, new Set(v.split(' '))]));

// Characters that only some Latin languages use: a few hits settle close calls (pt vs es, da vs no).
const MARKS = { pt: /[ãõç]/g, es: /[ñ¿¡]/g, de: /[ßäöü]/g, sv: /[åäö]/g, fi: /[äö]/g, da: /[æø]/g, no: /[æø]/g,
  pl: /[łąęśźżń]/g, cs: /[řěů]/g, hu: /[őű]/g, ro: /[șțăîş]/g, tr: /[ğışİ]/g, hr: /[čćđšž]/g, vi: /[ơưđạảấầẩẫậắằẳẵặẹẻẽếềểễệỉịọỏốồổỗộớờởỡợụủứừửữựỳỵỷỹ]/g };

function count(text, re) { const m = text.match(re); return m ? m.length : 0; }
// Whole words, accented letters included (\b treats "ê" as a word break).
const W = (body) => new RegExp('(?<!\\p{L})(?:' + body + ')(?!\\p{L})', 'giu');

function byScript(text) {
  const letters = count(text, /\p{L}/gu) || 1;
  const share = (re) => count(text, re) / letters;
  if (share(/[\u3040-\u30ff]/g) > 0.05) return 'ja';
  if (share(/[\uac00-\ud7af]/g) > 0.2) return 'ko';
  if (share(/[\u4e00-\u9fff]/g) > 0.2) {
    const simp = count(text, /[们这说时会过还个来对发现没吗么让给从]/g), trad = count(text, /[們這說時會過還個來對發現沒嗎麼讓給從]/g);
    return trad > simp ? 'zh-hant' : 'zh-hans';
  }
  if (share(/[\u0400-\u04ff]/g) > 0.3) {
    if (count(text, /[іїєґ]/g) > 5) return 'uk';
    if (count(text, /[ђћџљњј]/g) > 5) return 'sr';
    if (count(text, /[ы]/g) < 3 && count(text, /[ъ]/g) > 10) return 'bg';
    return 'ru';
  }
  if (share(/[\u0370-\u03ff]/g) > 0.3) return 'el';
  if (share(/[\u0590-\u05ff]/g) > 0.3) return 'he';
  if (share(/[\u0600-\u06ff]/g) > 0.3) return count(text, /[پچژگ]/g) > 10 ? 'fa' : 'ar';
  if (share(/[\u0e00-\u0e7f]/g) > 0.3) return 'th';
  if (share(/[\u0900-\u097f]/g) > 0.3) return 'hi';
  return null;
}

// Brazilian or European Portuguese; Latin American or Spain Spanish.
function variant(code, text, words) {
  const has = (re) => count(text, re);
  if (code === 'pt') {
    const br = has(W('(você|vocês|tá|cara|legal|garoto|garota|ônibus|trem)')) + has(W('(estou|está|estava|estamos|estão|ficar|vou|vai) \\p{L}+ndo'));
    const pt = has(W('(estás|tens|vais|podes|queres|sabes|rapariga|miúdo|autocarro|comboio|casa de banho)')) + has(W('(estou|está|estás|estava|estamos|estão) a \\p{L}+(ar|er|ir)'));
    return br >= pt ? 'pt-br' : 'pt-pt';
  }
  if (code === 'es') {
    const spain = has(W('(vosotros|vosotras|vuestro|vuestra|habéis|tenéis|sois|queréis|podéis|estáis|coño|tío|vale)'));
    return spain >= Math.max(3, words / 2000) ? 'es-es' : 'es-419';
  }
  return code;
}

// lines: plain subtitle text, one entry per cue. Returns { lang: code|null, sure: bool }.
function detect(lines) {
  const text = lines.join('\n');
  const script = byScript(text);
  if (script) return { lang: script, sure: true };
  const words = text.toLowerCase().match(/[\p{L}']+/gu) || [];
  if (words.length < 20) return { lang: null, sure: false };
  const score = {};
  for (const w of words) for (const k in SETS) if (SETS[k].has(w)) score[k] = (score[k] || 0) + 1;
  for (const k in MARKS) score[k] = (score[k] || 0) + Math.min(words.length * 0.05, count(text.toLowerCase(), MARKS[k]) * 0.5);
  // Danish and Norwegian share most words: only their own spellings decide.
  const dano = { da: count(text, W('(hvad|noget|mig|dig|nu|efter|hvorfor|nogen)')), no: count(text, W('(hva|noe|meg|deg|nå|etter|hvorfor|noen|ikkje)')) };
  if (score.da || score.no) { score.da = (score.da || 0) + dano.da * 2; score.no = (score.no || 0) + dano.no * 2; }
  const ranked = Object.entries(score).sort((a, b) => b[1] - a[1]);
  if (!ranked.length) return { lang: null, sure: false };
  const [best, bs] = ranked[0], second = ranked[1] ? ranked[1][1] : 0;
  const share = bs / words.length;
  if (share < 0.08) return { lang: null, sure: false };
  return { lang: variant(best, text, words.length), sure: share > 0.15 && bs > second * 1.3 };
}

// Clean cue text for showing: no styling tags or ASS overrides, one line.
const clean = (t) => String(t || '').replace(/\{[^}]*\}/g, '').replace(/<[^>]+>/g, '').replace(/\\[Nn]/g, ' ').replace(/\s+/g, ' ').trim();

// A few real lines of dialogue from the middle of the track (the start is often credits or silence).
function sample(lines, n = 3) {
  const good = lines.map((l, i) => ({ l, i })).filter((x) => x.l.length >= 12 && x.l.length <= 90 && !/^[♪#*\[(].*[♪#*\])]$/.test(x.l) && /\p{L}{2}/u.test(x.l));
  if (!good.length) return lines.filter(Boolean).slice(0, n);
  const out = [];
  for (let k = 0; k < n; k++) {
    const at = good[Math.min(good.length - 1, Math.floor(good.length * (0.25 + k * 0.2)))];
    if (at && out.indexOf(at.l) === -1) out.push(at.l);
  }
  return out;
}

// Many cues in brackets or with "NAME:" speaker tags: a hearing-impaired (SDH) track.
const hearingImpaired = (lines) => lines.length > 20 && lines.filter((l) => /\[[^\]]+\]|\([A-Z ]{3,}\)|^[A-Z][A-Z .']{2,}:/.test(l)).length / lines.length > 0.08;

module.exports = { detect, sample, clean, hearingImpaired };
