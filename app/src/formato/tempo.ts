// Dia, hora e instante. O aparelho pode estar em outro fuso: tudo passa pelo fuso do paciente,
// nunca por new Date(ano, mes, dia) nem getHours, que leem o fuso do aparelho.

const DIA = 86_400_000;
const REGEX_DIA = /^(\d{4})-(\d{2})-(\d{2})$/;
const REGEX_HORA = /^(\d{2}):(\d{2})$/;
// RFC 3339: o servidor pode mandar fração de segundo ou deslocamento.
const REGEX_INSTANTE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/;
const REGEX_HORA_DIGITADA = /^(\d{1,2})[:h]?(\d{2})$/i;

const MESES = [
  'janeiro',
  'fevereiro',
  'março',
  'abril',
  'maio',
  'junho',
  'julho',
  'agosto',
  'setembro',
  'outubro',
  'novembro',
  'dezembro',
];

const formatadores = new Map<string, Intl.DateTimeFormat>();

function formatador(fuso: string): Intl.DateTimeFormat {
  const existente = formatadores.get(fuso);
  if (existente) return existente;
  let novo: Intl.DateTimeFormat;
  try {
    novo = new Intl.DateTimeFormat('en-US', {
      timeZone: fuso,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
  } catch {
    throw new Error(`Fuso inválido: ${fuso}`);
  }
  formatadores.set(fuso, novo);
  return novo;
}

function partesNoFuso(ms: number, fuso: string): Record<string, number> {
  const saida: Record<string, number> = {};
  for (const parte of formatador(fuso).formatToParts(new Date(ms))) {
    if (parte.type !== 'literal') saida[parte.type] = Number(parte.value);
  }
  // Alguns motores devolvem 24 para meia-noite mesmo com h23. Aqui vira 0.
  if (saida.hour === 24) saida.hour = 0;
  return saida;
}

// Deslocamento do fuso em ms: relógio de parede menos instante UTC, no segundo do instante.
function deslocamento(ms: number, fuso: string): number {
  const segundo = Math.floor(ms / 1000) * 1000;
  const p = partesNoFuso(segundo, fuso);
  return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - segundo;
}

function lerDia(dia: string): [number, number, number] {
  const m = REGEX_DIA.exec(dia);
  if (!m) throw new Error(`Dia inválido: ${dia}`);
  const ano = Number(m[1]);
  const mes = Number(m[2]);
  const diaDoMes = Number(m[3]);
  const data = new Date(Date.UTC(ano, mes - 1, diaDoMes));
  if (data.getUTCMonth() !== mes - 1 || data.getUTCDate() !== diaDoMes) {
    throw new Error(`Dia inválido: ${dia}`);
  }
  return [ano, mes, diaDoMes];
}

function lerHora(hora: string): [number, number] {
  const m = REGEX_HORA.exec(hora);
  if (!m) throw new Error(`Hora inválida: ${hora}`);
  const hh = Number(m[1]);
  const mi = Number(m[2]);
  if (hh > 23 || mi > 59) throw new Error(`Hora inválida: ${hora}`);
  return [hh, mi];
}

function paraInstante(ms: number): string {
  return new Date(ms).toISOString().replace('.000Z', 'Z');
}

// Dia e hora no fuso do paciente viram instante UTC. Hora repetida fica com a primeira;
// hora que não existe vai para o primeiro instante depois da virada.
export function instanteDe(dia: string, hora: string, fuso: string): string {
  const [ano, mes, diaDoMes] = lerDia(dia);
  const [hh, mi] = lerHora(hora);
  formatador(fuso);
  const parede = Date.UTC(ano, mes - 1, diaDoMes, hh, mi);
  const antes = deslocamento(parede - DIA, fuso);
  const depois = deslocamento(parede + DIA, fuso);

  const validos = [parede - antes, parede - depois].filter(
    (candidato) => deslocamento(candidato, fuso) === parede - candidato,
  );
  if (validos.length > 0) return paraInstante(Math.min(...validos));

  // Buraco da virada: busca o primeiro segundo com o deslocamento depois da mudança.
  let baixo = parede - DIA;
  let alto = parede + DIA;
  while (alto - baixo > 1000) {
    const meio = baixo + Math.floor((alto - baixo) / 2000) * 1000;
    if (deslocamento(meio, fuso) === depois) alto = meio;
    else baixo = meio;
  }
  return paraInstante(alto);
}

export function diaEHora(instante: string, fuso: string): { dia: string; hora: string } {
  const ms = REGEX_INSTANTE.test(instante) ? Date.parse(instante) : NaN;
  if (Number.isNaN(ms)) throw new Error(`Instante inválido: ${instante}`);
  const p = partesNoFuso(ms, fuso);
  const dois = (n: number) => String(n).padStart(2, '0');
  return {
    dia: `${p.year}-${dois(p.month)}-${dois(p.day)}`,
    hora: `${dois(p.hour)}:${dois(p.minute)}`,
  };
}

// Soma dias no calendário, sem fuso: Date.UTC sobre ano, mês e dia.
export function somarDias(dia: string, quantidade: number): string {
  const [ano, mes, diaDoMes] = lerDia(dia);
  return new Date(Date.UTC(ano, mes - 1, diaDoMes + quantidade)).toISOString().slice(0, 10);
}

// Aceita 9:30, 0930, 930 e 9h30. Devolve HH:MM, ou null quando não há hora legível.
export function normalizarHora(texto: string): string | null {
  const m = REGEX_HORA_DIGITADA.exec(texto.trim());
  if (!m) return null;
  const hh = Number(m[1]);
  const mi = Number(m[2]);
  if (hh > 23 || mi > 59) return null;
  return `${String(hh).padStart(2, '0')}:${String(mi).padStart(2, '0')}`;
}

// Escreve os dois-pontos por quem digita: "9" vira "09:", e "0930" vira "09:30".
// Só com algarismos, a leitura não depende do texto anterior: no Android ele pode estar atrasado.
// Edição no meio e texto colado ficam como a pessoa escreveu. Completar esses casos trocaria a hora sem aviso.
export function mascararHora(texto: string, anterior: string): string {
  // Apagar no fim: sem isto, os dois-pontos voltariam a cada toque.
  if (anterior.startsWith(texto)) return texto;
  if (/^\d+$/.test(texto)) return separar(texto);
  if (anterior === '' && texto.length > 1) return normalizarHora(texto) ?? texto;
  const digitouNoFim = texto.startsWith(anterior) && texto.length === anterior.length + 1;
  return digitouNoFim ? acrescentar(anterior, texto) : texto;
}

function separar(digitos: string): string {
  // Nenhuma hora de dois algarismos começa por 3 ou mais.
  const completos = Number(digitos[0]) > 2 ? `0${digitos}` : digitos;
  if (completos.length < 2) return completos;
  return completos.length > 4 ? digitos : `${completos.slice(0, 2)}:${completos.slice(2)}`;
}

// A tecla veio no fim, e o texto não é só de algarismos.
function acrescentar(anterior: string, texto: string): string {
  const separador = /^(\d{1,2})[:h]$/i.exec(texto);
  if (separador) return `${separador[1].padStart(2, '0')}:`;
  const cabe = /^\d{2}:\d{0,2}$/.test(texto);
  const mascarado = /^(\d{0,2}|\d{2}:\d{0,2})$/.test(anterior);
  // Tecla que não cabe na hora é ignorada. Fora da máscara, o texto fica como está.
  return cabe || !mascarado ? texto : anterior;
}

// Durante a digitação, só vale a hora completa: "1:30" pode ser "10:30" no meio da correção.
export function horaCompleta(texto: string): string {
  return texto.length === 5 ? (normalizarHora(texto) ?? '') : '';
}

// Já dá para saber que não existe, mesmo antes do último algarismo.
export function horaImpossivel(texto: string): boolean {
  const m = /^(\d{2}):(\d?)/.exec(texto);
  return m !== null && (Number(m[1]) > 23 || Number(m[2]) > 5);
}

// Dia da semana, 0 para domingo, sem fuso.
export function diaDaSemana(dia: string): number {
  const [ano, mes, diaDoMes] = lerDia(dia);
  return new Date(Date.UTC(ano, mes - 1, diaDoMes)).getUTCDay();
}

export function diasNoMes(mes: string): number {
  const m = /^(\d{4})-(\d{2})$/.exec(mes);
  if (!m) throw new Error(`Mês inválido: ${mes}`);
  return new Date(Date.UTC(Number(m[1]), Number(m[2]), 0)).getUTCDate();
}

export function diaPorExtenso(dia: string): string {
  const [ano, mes, diaDoMes] = lerDia(dia);
  return `${diaDoMes} de ${MESES[mes - 1]} de ${ano}`;
}

export function mesPorExtenso(mes: string): string {
  const m = /^(\d{4})-(\d{2})$/.exec(mes);
  if (!m) throw new Error(`Mês inválido: ${mes}`);
  const nome = MESES[Number(m[2]) - 1];
  if (!nome) throw new Error(`Mês inválido: ${mes}`);
  return `${nome.charAt(0).toUpperCase()}${nome.slice(1)} de ${m[1]}`;
}

// Dia sem o ano e hora: 22 de dezembro, às 8h05.
export function diaEHoraPorExtenso(instante: string, fuso: string): string {
  const { dia, hora } = diaEHora(instante, fuso);
  return `${diaPorExtenso(dia).replace(/ de \d{4}$/, '')}, às ${horaCurta(hora)}`;
}

// Hora local como se fala: 08:05 vira 8h05, e 14:00 vira 14h.
export function horaCurta(hora: string): string {
  const [horas, minutos] = hora.split(':');
  return `${Number(horas)}h${minutos === '00' ? '' : minutos}`;
}
