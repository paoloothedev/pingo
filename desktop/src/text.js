// Whisper invents text on silence and music ("Thanks for watching", subtitle credits, a lone "you"). Those lines are dropped.
const JUNK = [
  /^(thanks|thank you)( so much)? for watching[.!]*$/i, /^(please )?subscribe/i, /^you[.!]*$/i, /^\[?(music|applause|silence|laughter|noise)\]?$/i,
  /ترجمة\s*(نانسي|قنقر)/, /^اشتركوا? في القناة/, /^شكرا (لكم )?على المشاهدة/, /^شكرًا (لكم )?على المشاهدة/, /^\.+$/, /^[\s\p{P}\p{S}]*$/u,
  /subtitles? by/i, /amara\.org/i,
];

export function cleanText(t) {
  const s = String(t || '').replace(/\s+/g, ' ').trim();
  if (!s || JUNK.some(re => re.test(s))) return '';
  // The same short phrase over and over is a decoding loop, not speech
  const words = s.split(' ');
  if (words.length >= 8 && new Set(words).size <= 2) return '';
  return s;
}
