// Versículo bíblico discreto na barra lateral, logo acima de Ajustes. Um novo a cada abertura do app (o Windows abre
// o Alado ao ligar) e sempre que a janela volta de minimizada ou da bandeja. A ordem é embaralhada e guardada:
// todos aparecem uma vez antes de qualquer um se repetir. Textos: pt-BR no estilo Almeida, en KJV, es Reina-Valera.
import { currentLang } from './i18n.js';

// [referência pt, en, es] e o texto em cada idioma
const VERSES = [
  { ref: ['Josué 1:9', 'Joshua 1:9', 'Josué 1:9'],
    pt: 'Sê forte e corajoso; não temas, nem te espantes, porque o Senhor, teu Deus, é contigo por onde quer que andares.',
    en: 'Be strong and of a good courage; be not afraid, for the Lord thy God is with thee whithersoever thou goest.',
    es: 'Esfuérzate y sé valiente; no temas ni desmayes, porque Jehová tu Dios será contigo en dondequiera que fueres.' },
  { ref: ['Filipenses 4:13', 'Philippians 4:13', 'Filipenses 4:13'],
    pt: 'Tudo posso naquele que me fortalece.',
    en: 'I can do all things through Christ which strengtheneth me.',
    es: 'Todo lo puedo en Cristo que me fortalece.' },
  { ref: ['Isaías 41:10', 'Isaiah 41:10', 'Isaías 41:10'],
    pt: 'Não temas, porque eu sou contigo; não te assombres, porque eu sou o teu Deus; eu te fortaleço e te ajudo.',
    en: 'Fear thou not; for I am with thee: be not dismayed; for I am thy God: I will strengthen thee; yea, I will help thee.',
    es: 'No temas, que yo soy contigo; no desmayes, que yo soy tu Dios que te esfuerzo; siempre te ayudaré.' },
  { ref: ['Salmos 23:1', 'Psalm 23:1', 'Salmos 23:1'],
    pt: 'O Senhor é o meu pastor; nada me faltará.',
    en: 'The Lord is my shepherd; I shall not want.',
    es: 'Jehová es mi pastor; nada me faltará.' },
  { ref: ['Salmos 23:4', 'Psalm 23:4', 'Salmos 23:4'],
    pt: 'Ainda que eu ande pelo vale da sombra da morte, não temerei mal nenhum, porque tu estás comigo.',
    en: 'Yea, though I walk through the valley of the shadow of death, I will fear no evil: for thou art with me.',
    es: 'Aunque ande en valle de sombra de muerte, no temeré mal alguno, porque tú estarás conmigo.' },
  { ref: ['Salmos 27:1', 'Psalm 27:1', 'Salmos 27:1'],
    pt: 'O Senhor é a minha luz e a minha salvação; a quem temerei? O Senhor é a força da minha vida.',
    en: 'The Lord is my light and my salvation; whom shall I fear? The Lord is the strength of my life.',
    es: 'Jehová es mi luz y mi salvación; ¿de quién temeré? Jehová es la fortaleza de mi vida.' },
  { ref: ['Salmos 46:1', 'Psalm 46:1', 'Salmos 46:1'],
    pt: 'Deus é o nosso refúgio e fortaleza, socorro bem presente na angústia.',
    en: 'God is our refuge and strength, a very present help in trouble.',
    es: 'Dios es nuestro amparo y fortaleza, nuestro pronto auxilio en las tribulaciones.' },
  { ref: ['Salmos 91:1', 'Psalm 91:1', 'Salmos 91:1'],
    pt: 'Aquele que habita no esconderijo do Altíssimo, à sombra do Onipotente descansará.',
    en: 'He that dwelleth in the secret place of the most High shall abide under the shadow of the Almighty.',
    es: 'El que habita al abrigo del Altísimo morará bajo la sombra del Omnipotente.' },
  { ref: ['Salmos 118:6', 'Psalm 118:6', 'Salmos 118:6'],
    pt: 'O Senhor está comigo; não temerei o que me pode fazer o homem.',
    en: 'The Lord is on my side; I will not fear: what can man do unto me?',
    es: 'Jehová está por mí; no temeré lo que me pueda hacer el hombre.' },
  { ref: ['Salmos 121:2', 'Psalm 121:2', 'Salmos 121:2'],
    pt: 'O meu socorro vem do Senhor, que fez o céu e a terra.',
    en: 'My help cometh from the Lord, which made heaven and earth.',
    es: 'Mi socorro viene de Jehová, que hizo los cielos y la tierra.' },
  { ref: ['Salmos 37:5', 'Psalm 37:5', 'Salmos 37:5'],
    pt: 'Entrega o teu caminho ao Senhor; confia nele, e ele tudo fará.',
    en: 'Commit thy way unto the Lord; trust also in him; and he shall bring it to pass.',
    es: 'Encomienda a Jehová tu camino, y espera en él; y él hará.' },
  { ref: ['Provérbios 3:5', 'Proverbs 3:5', 'Proverbios 3:5'],
    pt: 'Confia no Senhor de todo o teu coração e não te estribes no teu próprio entendimento.',
    en: 'Trust in the Lord with all thine heart; and lean not unto thine own understanding.',
    es: 'Fíate de Jehová de todo tu corazón, y no estribes en tu prudencia.' },
  { ref: ['Provérbios 18:10', 'Proverbs 18:10', 'Proverbios 18:10'],
    pt: 'Torre forte é o nome do Senhor; a ela correrá o justo e estará seguro.',
    en: 'The name of the Lord is a strong tower: the righteous runneth into it, and is safe.',
    es: 'Torre fuerte es el nombre de Jehová; a él correrá el justo, y será levantado.' },
  { ref: ['Isaías 40:31', 'Isaiah 40:31', 'Isaías 40:31'],
    pt: 'Os que esperam no Senhor renovarão as suas forças; subirão com asas como águias.',
    en: 'They that wait upon the Lord shall renew their strength; they shall mount up with wings as eagles.',
    es: 'Los que esperan a Jehová tendrán nuevas fuerzas; levantarán las alas como águilas.' },
  { ref: ['Isaías 40:29', 'Isaiah 40:29', 'Isaías 40:29'],
    pt: 'Ele dá força ao cansado e multiplica as forças ao que não tem nenhum vigor.',
    en: 'He giveth power to the faint; and to them that have no might he increaseth strength.',
    es: 'Él da esfuerzo al cansado, y multiplica las fuerzas al que no tiene ningunas.' },
  { ref: ['Isaías 43:2', 'Isaiah 43:2', 'Isaías 43:2'],
    pt: 'Quando passares pelas águas, estarei contigo; e, quando pelos rios, eles não te submergirão.',
    en: 'When thou passest through the waters, I will be with thee; and through the rivers, they shall not overflow thee.',
    es: 'Cuando pasares por las aguas, yo seré contigo; y por los ríos, no te anegarán.' },
  { ref: ['Isaías 54:17', 'Isaiah 54:17', 'Isaías 54:17'],
    pt: 'Toda arma forjada contra ti não prosperará.',
    en: 'No weapon that is formed against thee shall prosper.',
    es: 'Ninguna arma forjada contra ti prosperará.' },
  { ref: ['Deuteronômio 31:6', 'Deuteronomy 31:6', 'Deuteronomio 31:6'],
    pt: 'Esforçai-vos e tende bom ânimo; o Senhor, teu Deus, é quem vai contigo; não te deixará, nem te desamparará.',
    en: 'Be strong and of a good courage; the Lord thy God, he it is that doth go with thee; he will not fail thee, nor forsake thee.',
    es: 'Esforzaos y cobrad ánimo; Jehová tu Dios es el que va contigo; no te dejará ni te desamparará.' },
  { ref: ['Êxodo 14:14', 'Exodus 14:14', 'Éxodo 14:14'],
    pt: 'O Senhor pelejará por vós, e vós vos calareis.',
    en: 'The Lord shall fight for you, and ye shall hold your peace.',
    es: 'Jehová peleará por vosotros, y vosotros estaréis quietos.' },
  { ref: ['Neemias 8:10', 'Nehemiah 8:10', 'Nehemías 8:10'],
    pt: 'A alegria do Senhor é a vossa força.',
    en: 'The joy of the Lord is your strength.',
    es: 'El gozo de Jehová es vuestra fortaleza.' },
  { ref: ['Jeremias 29:11', 'Jeremiah 29:11', 'Jeremías 29:11'],
    pt: 'Eu sei os planos que tenho para vós, diz o Senhor; planos de paz, e não de mal, para vos dar um futuro e uma esperança.',
    en: 'For I know the thoughts that I think toward you, saith the Lord, thoughts of peace, and not of evil, to give you an expected end.',
    es: 'Yo sé los pensamientos que tengo acerca de vosotros, dice Jehová, pensamientos de paz, y no de mal, para daros el fin que esperáis.' },
  { ref: ['Lamentações 3:22-23', 'Lamentations 3:22-23', 'Lamentaciones 3:22-23'],
    pt: 'As misericórdias do Senhor são a causa de não sermos consumidos; renovam-se cada manhã.',
    en: "It is of the Lord's mercies that we are not consumed, because his compassions fail not. They are new every morning.",
    es: 'Por la misericordia de Jehová no hemos sido consumidos, porque nunca decayeron sus misericordias. Nuevas son cada mañana.' },
  { ref: ['Mateus 11:28', 'Matthew 11:28', 'Mateo 11:28'],
    pt: 'Vinde a mim, todos os que estais cansados e sobrecarregados, e eu vos aliviarei.',
    en: 'Come unto me, all ye that labour and are heavy laden, and I will give you rest.',
    es: 'Venid a mí todos los que estáis trabajados y cargados, y yo os haré descansar.' },
  { ref: ['Mateus 19:26', 'Matthew 19:26', 'Mateo 19:26'],
    pt: 'Para os homens é impossível, mas para Deus tudo é possível.',
    en: 'With men this is impossible; but with God all things are possible.',
    es: 'Para con los hombres imposible es esto; mas para con Dios todo es posible.' },
  { ref: ['Mateus 28:20', 'Matthew 28:20', 'Mateo 28:20'],
    pt: 'Eis que estou convosco todos os dias, até à consumação dos séculos.',
    en: 'Lo, I am with you alway, even unto the end of the world.',
    es: 'He aquí, yo estoy con vosotros todos los días, hasta el fin del mundo.' },
  { ref: ['Marcos 9:23', 'Mark 9:23', 'Marcos 9:23'],
    pt: 'Tudo é possível ao que crê.',
    en: 'All things are possible to him that believeth.',
    es: 'Al que cree todo es posible.' },
  { ref: ['João 14:27', 'John 14:27', 'Juan 14:27'],
    pt: 'Deixo-vos a paz, a minha paz vos dou. Não se turbe o vosso coração, nem se atemorize.',
    en: 'Peace I leave with you, my peace I give unto you. Let not your heart be troubled, neither let it be afraid.',
    es: 'La paz os dejo, mi paz os doy. No se turbe vuestro corazón, ni tenga miedo.' },
  { ref: ['João 16:33', 'John 16:33', 'Juan 16:33'],
    pt: 'No mundo tereis aflições, mas tende bom ânimo: eu venci o mundo.',
    en: 'In the world ye shall have tribulation: but be of good cheer; I have overcome the world.',
    es: 'En el mundo tendréis aflicción; mas confiad, yo he vencido al mundo.' },
  { ref: ['João 8:12', 'John 8:12', 'Juan 8:12'],
    pt: 'Eu sou a luz do mundo; quem me segue não andará em trevas.',
    en: 'I am the light of the world: he that followeth me shall not walk in darkness.',
    es: 'Yo soy la luz del mundo; el que me sigue, no andará en tinieblas.' },
  { ref: ['Romanos 8:28', 'Romans 8:28', 'Romanos 8:28'],
    pt: 'Todas as coisas contribuem juntamente para o bem daqueles que amam a Deus.',
    en: 'All things work together for good to them that love God.',
    es: 'A los que aman a Dios, todas las cosas les ayudan a bien.' },
  { ref: ['Romanos 8:31', 'Romans 8:31', 'Romanos 8:31'],
    pt: 'Se Deus é por nós, quem será contra nós?',
    en: 'If God be for us, who can be against us?',
    es: 'Si Dios es por nosotros, ¿quién contra nosotros?' },
  { ref: ['Romanos 8:37', 'Romans 8:37', 'Romanos 8:37'],
    pt: 'Em todas estas coisas somos mais do que vencedores, por aquele que nos amou.',
    en: 'In all these things we are more than conquerors through him that loved us.',
    es: 'En todas estas cosas hacemos más que vencer por medio de aquel que nos amó.' },
  { ref: ['1 Coríntios 16:13', '1 Corinthians 16:13', '1 Corintios 16:13'],
    pt: 'Vigiai, estai firmes na fé, portai-vos varonilmente, fortalecei-vos.',
    en: 'Watch ye, stand fast in the faith, quit you like men, be strong.',
    es: 'Velad, estad firmes en la fe; portaos varonilmente, y esforzaos.' },
  { ref: ['2 Coríntios 12:9', '2 Corinthians 12:9', '2 Corintios 12:9'],
    pt: 'A minha graça te basta, porque o meu poder se aperfeiçoa na fraqueza.',
    en: 'My grace is sufficient for thee: for my strength is made perfect in weakness.',
    es: 'Bástate mi gracia; porque mi potencia en la flaqueza se perfecciona.' },
  { ref: ['2 Coríntios 5:7', '2 Corinthians 5:7', '2 Corintios 5:7'],
    pt: 'Andamos por fé, e não por vista.',
    en: 'For we walk by faith, not by sight.',
    es: 'Porque por fe andamos, no por vista.' },
  { ref: ['Efésios 6:10', 'Ephesians 6:10', 'Efesios 6:10'],
    pt: 'Fortalecei-vos no Senhor e na força do seu poder.',
    en: 'Be strong in the Lord, and in the power of his might.',
    es: 'Fortaleceos en el Señor, y en la potencia de su fortaleza.' },
  { ref: ['2 Timóteo 1:7', '2 Timothy 1:7', '2 Timoteo 1:7'],
    pt: 'Deus não nos deu o espírito de temor, mas de fortaleza, de amor e de moderação.',
    en: 'God hath not given us the spirit of fear; but of power, and of love, and of a sound mind.',
    es: 'No nos ha dado Dios el espíritu de temor, sino el de fortaleza, y de amor, y de templanza.' },
  { ref: ['Hebreus 13:5', 'Hebrews 13:5', 'Hebreos 13:5'],
    pt: 'Não te deixarei, nem te desampararei.',
    en: 'I will never leave thee, nor forsake thee.',
    es: 'No te desampararé, ni te dejaré.' },
  { ref: ['Hebreus 11:1', 'Hebrews 11:1', 'Hebreos 11:1'],
    pt: 'A fé é o firme fundamento das coisas que se esperam e a prova das coisas que se não veem.',
    en: 'Faith is the substance of things hoped for, the evidence of things not seen.',
    es: 'Es la fe la sustancia de las cosas que se esperan, la demostración de las cosas que no se ven.' },
  { ref: ['Tiago 1:12', 'James 1:12', 'Santiago 1:12'],
    pt: 'Bem-aventurado o homem que suporta a provação, porque, depois de aprovado, receberá a coroa da vida.',
    en: 'Blessed is the man that endureth temptation: for when he is tried, he shall receive the crown of life.',
    es: 'Bienaventurado el varón que sufre la tentación; porque cuando fuere probado, recibirá la corona de vida.' },
  { ref: ['1 Pedro 5:7', '1 Peter 5:7', '1 Pedro 5:7'],
    pt: 'Lançando sobre ele toda a vossa ansiedade, porque ele tem cuidado de vós.',
    en: 'Casting all your care upon him; for he careth for you.',
    es: 'Echando toda vuestra solicitud en él, porque él tiene cuidado de vosotros.' },
  { ref: ['1 João 4:4', '1 John 4:4', '1 Juan 4:4'],
    pt: 'Maior é o que está em vós do que o que está no mundo.',
    en: 'Greater is he that is in you, than he that is in the world.',
    es: 'Mayor es el que está en vosotros, que el que está en el mundo.' },
  { ref: ['1 João 5:4', '1 John 5:4', '1 Juan 5:4'],
    pt: 'Esta é a vitória que vence o mundo: a nossa fé.',
    en: 'This is the victory that overcometh the world, even our faith.',
    es: 'Esta es la victoria que vence al mundo, nuestra fe.' },
  { ref: ['Apocalipse 21:4', 'Revelation 21:4', 'Apocalipsis 21:4'],
    pt: 'E Deus limpará de seus olhos toda lágrima, e não haverá mais morte, nem pranto, nem clamor, nem dor.',
    en: 'And God shall wipe away all tears from their eyes; and there shall be no more death, neither sorrow, nor crying.',
    es: 'Y limpiará Dios toda lágrima de los ojos de ellos; y la muerte no será más; y no habrá más llanto, ni clamor, ni dolor.' }
];

const KEY = 'alado.verse';
// Compatibilidade: até a 26.12.12 a ordem embaralhada ficava em 'hydraflow.verse' (nome antigo do app). Ela passa
// para a chave nova na primeira leitura, para não recomeçar a volta de quem já tinha o app.
const OLD_KEY = 'hydraflow.verse';
const LANG_COL = { 'pt-BR': ['pt', 0], en: ['en', 1], es: ['es', 2] };

function shuffled(n, avoidFirst) {
  const a = [...Array(n).keys()];
  for (let i = n - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
  if (n > 1 && a[0] === avoidFirst) [a[0], a[1]] = [a[1], a[0]]; // a volta nova não começa repetindo o último
  return a;
}

/** Próximo versículo da ordem embaralhada (guardada entre aberturas: não repete até mostrar todos). */
function nextIndex() {
  let s = null;
  try {
    if (localStorage.getItem(KEY) == null && localStorage.getItem(OLD_KEY) != null) {
      localStorage.setItem(KEY, localStorage.getItem(OLD_KEY));
      localStorage.removeItem(OLD_KEY);
    }
    s = JSON.parse(localStorage.getItem(KEY));
  } catch {}
  if (!s || !Array.isArray(s.order) || s.order.length !== VERSES.length) s = { order: shuffled(VERSES.length, -1), pos: 0 };
  if (s.pos >= s.order.length) s = { order: shuffled(VERSES.length, s.order[s.order.length - 1]), pos: 0 };
  const i = s.order[s.pos++];
  try { localStorage.setItem(KEY, JSON.stringify(s)); } catch {}
  return i;
}

/** Monta o versículo em `el` e troca por outro a cada volta da janela.
 *  `enabled` (Ajustes → "Mostrar versículo na barra lateral", ui.showVerse): desligado, o versículo some e nada é
 *  sorteado — a volta da janela não mexe na ordem guardada. Religado, mostra um versículo na hora. */
export function mountVerse(el, { enabled = true } = {}) {
  let idx = -1, last = 0, on = enabled;
  const text = document.createElement('p');
  const ref = document.createElement('span');
  text.className = 'verse-text'; ref.className = 'verse-ref';
  el.replaceChildren(text, ref);

  function paint() {
    if (idx < 0) return;
    const v = VERSES[idx], [field, col] = LANG_COL[currentLang()] || LANG_COL['pt-BR'];
    text.textContent = `“${v[field]}”`;
    ref.textContent = v.ref[col];
  }
  function next(force = false) {
    if (!on) return;
    const now = Date.now();
    if (!force && now - last < 1500) return; // restaurar e mostrar chegam juntos (bandeja + minimizada): conta uma vez
    last = now;
    idx = nextIndex();
    el.classList.remove('in');
    void el.offsetWidth; // reinicia a animação de entrada
    paint();
    el.classList.add('in');
  }
  function setEnabled(v) {
    v = !!v;
    if (v === on) return;
    on = v;
    el.classList.toggle('hidden', !on);
    if (on) next(true);
  }
  el.classList.toggle('hidden', !on);
  next(true);
  window.api.onVerse(() => next());
  return { repaint: paint, setEnabled };
}
