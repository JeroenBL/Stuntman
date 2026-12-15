// Fake but realistic people for seed data: one consistent record per row index, so name, e-mail, user name, phone, address and
// birth date of a row belong together. European names with their real spelling (umlauts and accents: ä ö ü ß é è ê ë ç å ø ñ ł ž č ř ...);
// e-mail and user names are transliterated to ASCII, as real directories do. Deterministic (no randomness), fictional (example.com).
const ORIGINS = ['NL', 'DE', 'FR', 'BE', 'SE', 'PL', 'ES', 'NL', 'CZ', 'DE'];

const D = { // m/f first names, surnames [tussenvoegsel, surname] or, when gendered, [male form, female form]; streets; cities [name, postal prefix]
  NL: { m: ['Jan', 'Pieter', 'Bram', 'René', 'Sem', 'Thijs', 'Ruben', 'Lars', 'Joost', 'Wouter'], f: ['Anna', 'Zoë', 'Sanne', 'Lotte', 'Fleur', 'Femke', 'Iris', 'Marloes', 'Renée', 'Noor'],
    last: [['', 'Jansen'], ['de', 'Vries'], ['van den', 'Berg'], ['', 'Bakker'], ['', 'Visser'], ['', 'Smit'], ['', 'Meijer'], ['de', 'Boer'], ['', 'Mulder'], ['van', 'Dijk']],
    street: ['Kerkstraat', 'Julianalaan', 'Molenweg', 'Stationsstraat'], city: [['Utrecht', 35], ['Zwolle', 80], ['Breda', 48], ['Eindhoven', 56], ['Groningen', 97]],
    title: ['Medewerker klantenservice', 'Teamleider', 'HR-adviseur', 'Financieel controller', 'Projectmanager'], dept: ['Klantenservice', 'Financiën', 'ICT', 'Personeelszaken'] },
  BE: { m: ['Jef', 'Wouter', 'Maarten', 'Gaëtan', 'Thomas', 'Nicolas'], f: ['Lien', 'Charlotte', 'Séverine', 'Elise', 'Sofie', 'Hélène'],
    last: [['', 'Peeters'], ['', 'Janssens'], ['', 'Maes'], ['', 'Jacobs'], ['', 'Willems'], ['', 'Dubois'], ['', 'Lambert'], ['', 'Claes']],
    street: ['Dorpsstraat', 'Kerkstraat', 'Statiestraat', 'Rue de la Gare'], city: [['Gent', 90], ['Antwerpen', 20], ['Leuven', 30], ['Brugge', 80], ['Liège', 40]],
    title: ['Boekhouder', 'Teamleader', 'Consultant', 'Systeembeheerder'], dept: ['Boekhouding', 'Verkoop', 'ICT', 'HR'] },
  DE: { m: ['Jörg', 'Jürgen', 'Günther', 'Markus', 'Stefan', 'Tobias', 'Lukas', 'Björn'], f: ['Käthe', 'Bärbel', 'Julia', 'Katharina', 'Sabine', 'Laura', 'Jördis', 'Lena'],
    last: [['', 'Müller'], ['', 'Schäfer'], ['', 'Köhler'], ['', 'Weiß'], ['', 'Jäger'], ['', 'Böhm'], ['', 'Hörmann'], ['', 'Groß'], ['', 'Schröder'], ['', 'Fischer']],
    street: ['Hauptstraße', 'Gartenstraße', 'Bahnhofstraße', 'Schulstraße'], city: [['Köln', 50], ['Hamburg', 20], ['München', 80], ['Düsseldorf', 40], ['Würzburg', 97]],
    title: ['Sachbearbeiter', 'Teamleiter', 'Softwareentwickler', 'Personalreferentin'], dept: ['Vertrieb', 'Buchhaltung', 'IT', 'Personal'] },
  FR: { m: ['Julien', 'François', 'Hugo', 'Mathieu', 'Noël', 'Thierry'], f: ['Camille', 'Léa', 'Chloé', 'Hélène', 'Gaëlle', 'Élodie'],
    last: [['', 'Martin'], ['', 'Bernard'], ['', 'Lefèvre'], ['', 'Moreau'], ['', 'Laurent'], ['', 'Thibault'], ['', 'Girard']],
    street: ['Rue de la République', 'Avenue Jean Jaurès', 'Rue Victor Hugo', 'Boulevard Gambetta'], city: [['Lyon', 69], ['Lille', 59], ['Nantes', 44], ['Toulouse', 31]],
    title: ['Chargé de projet', 'Comptable', 'Responsable RH', 'Développeur'], dept: ['Comptabilité', 'Ressources humaines', 'Informatique', 'Commercial'] },
  SE: { m: ['Erik', 'Lars', 'Anders', 'Johan', 'Måns', 'Björn'], f: ['Åsa', 'Märta', 'Sofia', 'Linnéa', 'Maja', 'Ingrid'],
    last: [['', 'Andersson'], ['', 'Johansson'], ['', 'Karlsson'], ['', 'Nilsson'], ['', 'Lindström'], ['', 'Öberg'], ['', 'Håkansson'], ['', 'Sjöberg']],
    street: ['Storgatan', 'Kyrkogatan', 'Drottninggatan', 'Västra Hamngatan'], city: [['Göteborg', 41], ['Malmö', 21], ['Örebro', 70], ['Västerås', 72]],
    title: ['Projektledare', 'Ekonomiassistent', 'Systemutvecklare', 'Personalchef'], dept: ['Ekonomi', 'Personal', 'IT', 'Försäljning'] },
  ES: { m: ['José', 'Álvaro', 'Jesús', 'Andrés', 'Joaquín', 'Raúl'], f: ['María', 'Lucía', 'Inés', 'Cristina', 'Ángela', 'Beatriz'],
    last: [['', 'García'], ['', 'Martínez'], ['', 'Rodríguez'], ['', 'Fernández'], ['', 'López'], ['', 'Muñoz'], ['', 'Núñez'], ['', 'Gómez']],
    street: ['Calle Mayor', 'Avenida de la Constitución', 'Calle del Carmen', 'Plaza de España'], city: [['Sevilla', 41], ['Málaga', 29], ['Zaragoza', 50], ['Valencia', 46]],
    title: ['Jefe de proyecto', 'Contable', 'Desarrollador', 'Responsable de RR. HH.'], dept: ['Contabilidad', 'Recursos humanos', 'Informática', 'Ventas'] },
  PL: { gendered: true, m: ['Łukasz', 'Paweł', 'Michał', 'Grzegorz', 'Krzysztof', 'Mateusz'], f: ['Agnieszka', 'Małgorzata', 'Zofia', 'Katarzyna', 'Żaneta', 'Ewa'],
    last: [['Kowalski', 'Kowalska'], ['Nowak', 'Nowak'], ['Wiśniewski', 'Wiśniewska'], ['Wójcik', 'Wójcik'], ['Kamiński', 'Kamińska'], ['Lewandowski', 'Lewandowska'], ['Zieliński', 'Zielińska']],
    street: ['ul. Długa', 'ul. Kościuszki', 'ul. Słowackiego', 'ul. Piłsudskiego'], city: [['Kraków', 30], ['Łódź', 90], ['Gdańsk', 80], ['Wrocław', 50]],
    title: ['Specjalista ds. sprzedaży', 'Księgowy', 'Administrator systemów', 'Kierownik projektu'], dept: ['Księgowość', 'Kadry', 'Dział IT', 'Sprzedaż'] },
  CZ: { gendered: true, m: ['Jiří', 'Tomáš', 'Václav', 'Ondřej', 'Štěpán', 'Vojtěch'], f: ['Markéta', 'Žaneta', 'Kateřina', 'Eliška', 'Šárka', 'Zuzana'],
    last: [['Novák', 'Nováková'], ['Svoboda', 'Svobodová'], ['Dvořák', 'Dvořáková'], ['Černý', 'Černá'], ['Procházka', 'Procházková'], ['Veselý', 'Veselá'], ['Horáček', 'Horáčková']],
    street: ['Nádražní', 'Masarykova', 'Školní', 'Zahradní'], city: [['Praha', 11], ['Brno', 60], ['Plzeň', 30], ['Ostrava', 70]],
    title: ['Obchodní zástupce', 'Účetní', 'Správce systémů', 'Projektový manažer'], dept: ['Účetnictví', 'Lidské zdroje', 'IT oddělení', 'Obchod'] },
};

// to ASCII for e-mail and user names: ä ö ü become ae oe ue (German), Nordic ä ö become a o, accents drop
const TR = { ä: 'ae', ö: 'oe', ü: 'ue', ß: 'ss', é: 'e', è: 'e', ê: 'e', ë: 'e', ç: 'c', â: 'a', à: 'a', á: 'a', ã: 'a', ô: 'o', ó: 'o', ò: 'o', î: 'i', ï: 'i', í: 'i', û: 'u', ù: 'u', ú: 'u', ñ: 'n', ø: 'o', æ: 'ae', å: 'a', œ: 'oe',
  ł: 'l', ż: 'z', ź: 'z', ą: 'a', ę: 'e', ś: 's', ć: 'c', ń: 'n', š: 's', č: 'c', ř: 'r', ž: 'z', ě: 'e', ů: 'u', ý: 'y', ď: 'd', ť: 't', ň: 'n' };
const NORDIC = { ä: 'a', ö: 'o' };
const ascii = (s, nordic) => [...String(s).toLowerCase()].map((c) => (nordic && NORDIC[c]) || TR[c] || c).join('').replace(/[^a-z0-9]+/g, '');

const rawCache = new Map(), cache = new Map();
function raw(i) {
  if (rawCache.has(i)) return rawCache.get(i);
  const o = ORIGINS[i % ORIGINS.length], d = D[o], f = (i * 3 + Math.floor(i / 10)) % 2 === 1, g = f ? 'f' : 'm';
  let k = 0; for (let j = 0; j < i; j++) if (ORIGINS[j % ORIGINS.length] === o) k++; // how many people of this origin came before: names step through the lists, so they do not repeat
  const first = d[g][(k * 3 + 1) % d[g].length], e = d.last[(k * 5 + 2) % d.last.length];
  const pre = d.gendered ? '' : e[0], last = d.gendered ? e[f ? 1 : 0] : e[1]; // [tussenvoegsel, surname], or [male form, female form]
  const [city, pc] = d.city[(i * 3) % d.city.length], n = 1 + ((i * 7) % 90), s = String(100000000 + ((i + 1) * 7919331) % 899999999);
  const street = d.street[i % d.street.length], pcs = String(pc).padStart(2, '0'), L = 'ABCDEFGHJKLMNPRSTVWXZ';
  const postal = { NL: `${pcs}${String(10 + (i * 13) % 90)} ${L[i % 21]}${L[(i * 5) % 21]}`, BE: `${pcs}00`, DE: `${pcs}${String(100 + (i * 37) % 900)}`, FR: `${pcs}000`,
    SE: `${pcs}${String(i % 10)} ${String(10 + (i * 3) % 90)}`, ES: `${pcs}${String(100 + (i * 7) % 900)}`, PL: `${pcs}-${String(100 + (i * 17) % 900)}`, CZ: `${pcs}${String(i % 10)} ${String(10 + (i * 3) % 90)}` }[o];
  const phone = { NL: `+31 6 ${s.slice(0, 8)}`, BE: `+32 4${s.slice(0, 2)} ${s.slice(2, 4)} ${s.slice(4, 6)} ${s.slice(6, 8)}`, DE: `+49 151 ${s.slice(0, 8)}`, FR: `+33 6 ${s.slice(0, 2)} ${s.slice(2, 4)} ${s.slice(4, 6)} ${s.slice(6, 8)}`,
    SE: `+46 70 ${s.slice(0, 3)} ${s.slice(3, 5)} ${s.slice(5, 7)}`, ES: `+34 6${s.slice(0, 2)} ${s.slice(2, 5)} ${s.slice(5, 8)}`, PL: `+48 5${s.slice(0, 2)} ${s.slice(2, 5)} ${s.slice(5, 8)}`, CZ: `+420 7${s.slice(0, 2)} ${s.slice(2, 5)} ${s.slice(5, 8)}` }[o];
  const handle = ascii(first, o === 'SE') + '.' + ascii(last, o === 'SE');
  const p = {
    origin: o, gender: f ? 'F' : 'M', first, prefix: pre, middle: '', last,
    display: `${first} ${pre ? pre + ' ' : ''}${last}`,
    email: `${handle}@example.com`, user: handle, phone,
    birth: `${1960 + ((i * 11) % 42)}-${String(1 + ((i * 5) % 12)).padStart(2, '0')}-${String(1 + ((i * 7) % 28)).padStart(2, '0')}`,
    city, postal, country: o, street: `${street} ${n}`, title: d.title[i % d.title.length], dept: d.dept[(i * 3) % d.dept.length], company: 'Example Group',
  };
  rawCache.set(i, p); return p;
}
// a repeated name gets a number, like a real directory: anna.meijer, anna.meijer2
function person(i) {
  if (cache.has(i)) return cache.get(i);
  const p = { ...raw(i) }; let k = 0;
  for (let j = 0; j < i; j++) if (raw(j).user === p.user) k++;
  if (k) { p.user += k + 1; p.email = `${p.user}@example.com`; }
  cache.set(i, p); return p;
}

// the value a person record gives for a schema property name, or undefined when the name is not personal
function personField(n, resourceIsPerson, p) {
  if (/partner/i.test(n)) return ''; // a partner's name is rarely filled
  if (/e-?mail/i.test(n)) return p.email;
  if (/prefix|tussenvoegsel/i.test(n)) return p.prefix;
  if (/initials/i.test(n)) return p.first[0] + '.';
  if (/convention/i.test(n)) return 'B';
  if (/first.?name|given.?name|nick.?name|voornaam/i.test(n)) return p.first;
  if (/middle.?name/i.test(n)) return p.middle;
  if (/family.?name/i.test(n)) return p.last; // pairs with a separate prefix field
  if (/last.?name|surname|achternaam/i.test(n)) return p.prefix ? `${p.prefix} ${p.last}` : p.last; // one field: the particle belongs in it
  if (/^(display|full)?.?name$/i.test(n) && resourceIsPerson) return p.display;
  if (/user.?name|login|sam.?account|^upn$/i.test(n)) return p.user;
  if (/phone|mobile|tel(?!e)/i.test(n)) return p.phone;
  if (/birth|dob/i.test(n)) return p.birth;
  if (/gender|^sex$/i.test(n)) return p.gender;
  if (/^(c|C)ity$|^town$|[a-z]City$|_city$|woonplaats/.test(n)) return p.city;
  if (/street|address(line)?1?$|adres$/i.test(n)) return p.street;
  if (/postal|zip/i.test(n)) return p.postal;
  if (/country/i.test(n)) return p.country;
  if (/job.?title|^title$|function|position/i.test(n)) return p.title;
  if (/department|afdeling/i.test(n)) return p.dept;
  if (/company|organi[sz]ation|employer/i.test(n)) return p.company;
  return undefined;
}

module.exports = { person, personField, ascii };
