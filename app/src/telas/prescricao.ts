import type { EnvioNaFila } from '../api/fila';
import type { components } from '../api/tipos';
import { FalhaDaApi } from '../api/cliente';
import type { ParFicha } from '../componentes/Ficha';
import { compararQuantidade, comUnidade, lerQuantidade, mostrarQuantidade } from '../formato/quantidade';
import { diaDaSemana, diaEHora, horaCurta, somarDias } from '../formato/tempo';
import { conflitoAberto } from './Conflito';
import { podeMudar, primeiroDia, valeHoje } from './FichaDoRemedio';
import { corpoDaDose } from './envioDaDose';
import { erroDeQuantidade, erroDeTexto } from './FormRemedio';
import { contar, diaEscrito, diasEscritos, DOSE_VARIAVEL, duracaoEscrita, horariosEscritos, trocasDe, type Contexto, type Troca } from './Historico';

type Schemas = components['schemas'];
export type DadosDaFicha = Schemas['FichaDoRemedio'];
export type Prescricao = Schemas['Prescricao'];
export type DosesDoDia = Schemas['DosesDoDia'];
export type Tipo = Prescricao['tipo'];
type Unidade = Schemas['Unidade'];
type Registro = Schemas['Registro'];
type NovaPrescricao = Omit<Schemas['NovaPrescricao'], 'id'>;
type PrescricaoAlterada = Omit<Schemas['PrescricaoAlterada'], 'id'>;
export type Corpo = NovaPrescricao | PrescricaoAlterada;

// O que a receita diz, sem começo nem autor.
export type Regra = Pick<
  Prescricao,
  'tipo' | 'quantidade' | 'horarios' | 'dias_semana' | 'intervalo_minimo_min' | 'maximo_dia' | 'orientacao' | 'referencia_dia' | 'fim'
>;

export interface Campos {
  tipo: Tipo | null;
  quantidade: string;
  horarios: string[];
  dias: number[];
  horas: string;
  minutos: string;
  maximo: string;
  orientacao: string;
  referencia: string;
  // `null` enquanto ninguém escolheu: o silêncio viraria uso contínuo.
  ate: 'continuo' | 'data' | null;
  fim: string;
  quando: 'amanha' | 'agora';
  // Horários marcados para hoje. Só valem no dia em que foram marcados.
  faltam: string[];
  marcadosEm: string;
  motivo: string;
}
export type ComErro = Exclude<keyof Campos, 'minutos' | 'ate' | 'quando' | 'marcadosEm'>;
export type Erros = Partial<Record<ComErro, string>>;
// Em que dia a tela está, e se ela altera ou cadastra.
export interface Momento {
  alterando: boolean;
  hoje: string;
}

export interface Dada {
  id: string;
  // Hora prevista. Vazia em dose só se necessário.
  hora: string;
  conflito: boolean;
  texto: string;
}

export const TODOS_OS_DIAS = [0, 1, 2, 3, 4, 5, 6];
const TAMANHO_DO_MOTIVO = 500;
const TAMANHO_DA_ORIENTACAO = 2000;
// O contrato não traz teto. Os dois limites cabem no inteiro do banco.
const MAXIMO_DE_HORAS = 99_999;
const MAXIMO_DE_DOSES = 999_999_999;
const RECUSA_DO_CAMPO = 'O servidor não aceitou este valor. Confira e salve de novo.';

// Na ordem da tela, para o foco ir ao primeiro.
export const ORDEM: Record<Tipo, ComErro[]> = {
  fixa: ['tipo', 'quantidade', 'horarios', 'dias', 'orientacao', 'fim', 'faltam', 'motivo'],
  variavel: ['tipo', 'orientacao', 'referencia', 'horarios', 'dias', 'fim', 'faltam', 'motivo'],
  se_necessario: ['tipo', 'quantidade', 'horas', 'maximo', 'orientacao', 'fim', 'motivo'],
};

// Dia que ninguém escolheu transformaria o remédio semanal em diário.
function diasDe(atual?: Prescricao): number[] {
  return atual && atual.tipo !== 'se_necessario' ? ordenados(atual.dias_semana) : [];
}

// Nenhuma dose nasce pronta: tudo vem da prescrição atual ou fica vazio.
export function camposDe(atual?: Prescricao): Campos {
  const intervalo = atual?.intervalo_minimo_min ?? null;
  return {
    tipo: atual?.tipo ?? null,
    quantidade: atual?.quantidade ? mostrarQuantidade(atual.quantidade) : '',
    horarios: [...(atual?.horarios ?? [])].sort(),
    dias: diasDe(atual),
    horas: intervalo === null ? '' : String(Math.floor(intervalo / 60)),
    minutos: intervalo === null || intervalo % 60 === 0 ? '' : String(intervalo % 60),
    maximo: atual?.maximo_dia ? String(atual.maximo_dia) : '',
    orientacao: atual?.orientacao ?? '',
    referencia: atual?.referencia_dia ? mostrarQuantidade(atual.referencia_dia) : '',
    ate: atual ? (atual.fim ? 'data' : 'continuo') : null,
    fim: atual?.fim ?? '',
    quando: 'amanha',
    faltam: [],
    marcadosEm: '',
    motivo: '',
  };
}

// Campos que só fazem sentido juntos: quem mexe num deles leva o grupo.
const DO_TIPO: (keyof Campos)[] = ['tipo', 'quantidade', 'horarios', 'dias', 'horas', 'minutos', 'maximo', 'orientacao', 'referencia'];
const JUNTOS: (keyof Campos)[][] = [['tipo'], ['quantidade'], ['horarios'], ['dias'], ['horas', 'minutos'], ['maximo'], ['orientacao'], ['referencia'], ['ate', 'fim']];

// Outra pessoa alterou a prescrição durante o preenchimento: vale o que ela gravou, com o que foi mexido aqui.
// Começo, marcas de hoje e motivo não vêm da prescrição, e ficam.
export function reaplicar(campos: Campos, partida: Campos, base: Campos): Campos {
  const mudou = (campo: keyof Campos) => JSON.stringify(campos[campo]) !== JSON.stringify(partida[campo]);
  // Quem trocou o tipo escreveu a regra dele inteira, mesmo com o número igual ao de antes.
  const daqui = new Set([...JUNTOS.filter((grupo) => grupo.some(mudou)).flat(), ...(mudou('tipo') ? DO_TIPO : [])]);
  const alheios = JUNTOS.flat().filter((campo) => !daqui.has(campo));
  return { ...campos, ...Object.fromEntries(alheios.map((campo) => [campo, base[campo]])) };
}

// As marcas de hoje são sobre estes horários, nestes dias.
export function mesmosHorarios(a: Campos, b: Campos): boolean {
  return JSON.stringify([a.tipo, a.horarios, ordenados(a.dias)]) === JSON.stringify([b.tipo, b.horarios, ordenados(b.dias)]);
}

export function ordenados(dias: number[]): number[] {
  return [...dias].sort((a, b) => a - b);
}

// Passou do último dia e ninguém trocou: ainda pode ser alterada, mas não gera dose.
function jáTerminou({ fim }: Prescricao, hoje: string): boolean {
  return fim !== null && fim < hoje;
}

export type Abertura = { modo: 'nova' } | { modo: 'alterar'; alvo: Prescricao } | { modo: 'trocada'; atual?: Prescricao };

// Nunca abre outra prescrição calado: a pedida que já foi trocada tem tela própria.
export function abertura({ prescricoes }: DadosDaFicha, pedida: string | undefined, nova: boolean, hoje: string): Abertura {
  const alteraveis = prescricoes.filter(podeMudar);
  if (pedida) {
    const alvo = alteraveis.find(({ id }) => id === pedida);
    if (alvo) return { modo: 'alterar', alvo };
    const antiga = prescricoes.find(({ id }) => id === pedida);
    return { modo: 'trocada', atual: antiga && atualDaSerie(prescricoes, antiga.serie_id) };
  }
  const alvo = alteraveis.find((prescricao) => valeHoje(prescricao, hoje)) ?? alteraveis.find((prescricao) => !jáTerminou(prescricao, hoje));
  return nova || !alvo ? { modo: 'nova' } : { modo: 'alterar', alvo };
}

export function atualDaSerie(prescricoes: Prescricao[], serie: string): Prescricao | undefined {
  return prescricoes.find((prescricao) => prescricao.serie_id === serie && podeMudar(prescricao));
}

// Mesma hora em dias que nunca coincidem é receita alternada, e não dose dobrada.
export function comHorarioIgual(prescricoes: Prescricao[], { tipo, horarios, dias }: Pick<Campos, 'tipo' | 'horarios' | 'dias'>, hoje: string, serie?: string): Prescricao[] {
  if (tipo === null || tipo === 'se_necessario') return [];
  return prescricoes.filter(
    (outra) =>
      podeMudar(outra) &&
      outra.serie_id !== serie &&
      !jáTerminou(outra, hoje) &&
      outra.tipo !== 'se_necessario' &&
      outra.horarios.some((hora) => horarios.includes(hora)) &&
      outra.dias_semana.some((dia) => dias.includes(dia)),
  );
}

// --- leitura e validação ------------------------------------------------------

function erroDeInteiro(texto: string, minimo: number, maximo: number, erro: string): string | undefined {
  const limpo = texto.trim();
  return /^\d+$/.test(limpo) && Number(limpo) >= minimo && Number(limpo) <= maximo ? undefined : erro;
}

function erroDoIntervalo({ horas, minutos }: Campos): string | undefined {
  if (horas.trim() === '' && minutos.trim() === '') return 'Copie o intervalo mínimo da receita.';
  const erro =
    (horas.trim() && erroDeInteiro(horas, 0, MAXIMO_DE_HORAS, 'Escreva as horas em número inteiro.')) ||
    (minutos.trim() && erroDeInteiro(minutos, 0, 59, 'Escreva os minutos de 0 a 59.'));
  if (erro) return erro;
  return intervaloLido(horas, minutos) > 0 ? undefined : 'O intervalo precisa ser maior que zero.';
}

// Só depois de conferido. Campo vazio vale zero quando o outro está preenchido.
function intervaloLido(horas: string, minutos: string): number {
  return Number(horas.trim() || '0') * 60 + Number(minutos.trim() || '0');
}

function erroDaOrientacao(campos: Campos): string | undefined {
  if (campos.tipo !== 'variavel' && campos.orientacao.trim() === '') return undefined;
  return erroDeTexto(
    campos.orientacao,
    TAMANHO_DA_ORIENTACAO,
    'Copie a orientação da receita.',
    `Encurte a orientação para até ${TAMANHO_DA_ORIENTACAO} caracteres.`,
  );
}

// A troca comum vale a partir de amanhã. O cadastro e `Começar agora` valem hoje.
function comeco({ quando }: Campos, { alterando, hoje }: Momento): string {
  return alterando && quando === 'amanha' ? somarDias(hoje, 1) : hoje;
}

// Data que não serve, para mostrar sem esperar a revisão. Alterar o começo pode invalidar o fim.
export function fimAntesDoComeco(campos: Campos, momento: Momento): string | undefined {
  const primeiro = comeco(campos, momento);
  if (campos.ate !== 'data' || campos.fim === '' || campos.fim >= primeiro) return undefined;
  return `Esta prescrição começa em ${diaEscrito(primeiro, momento.hoje)}. Escolha esse dia ou um depois dele.`;
}

function erroDoFim(campos: Campos, momento: Momento): string | undefined {
  if (campos.ate === null) return 'Escolha até quando vale.';
  if (campos.ate === 'data' && campos.fim === '') return 'Escolha o último dia com dose.';
  return fimAntesDoComeco(campos, momento);
}

function errosDoTipo(campos: Campos, tipo: Tipo): Erros {
  const quantidade = () => erroDeQuantidade(campos.quantidade, 'Copie da receita a quantidade por dose.');
  if (tipo === 'se_necessario') {
    return {
      quantidade: quantidade(),
      horas: erroDoIntervalo(campos),
      maximo: erroDeInteiro(campos.maximo, 1, MAXIMO_DE_DOSES, 'Escreva um número inteiro, de 1 para cima.'),
    };
  }
  return {
    ...(tipo === 'fixa'
      ? { quantidade: quantidade() }
      : { referencia: erroDeQuantidade(campos.referencia, 'Escreva quanto costuma ser usado por dia.') }),
    horarios: campos.horarios.length > 0 ? undefined : 'Adicione um horário.',
    dias: campos.dias.length > 0 ? undefined : 'Escolha um dia.',
  };
}

// Com erro, não há regra: nada sai antes de tudo estar certo.
export function ler(campos: Campos, momento: Momento): { erros: Erros } | { regra: Regra } {
  const { tipo } = campos;
  const achados: Erros = {
    tipo: tipo ? undefined : 'Escolha o tipo de dose.',
    ...(tipo ? { ...errosDoTipo(campos, tipo), orientacao: erroDaOrientacao(campos) } : {}),
    fim: erroDoFim(campos, momento),
    motivo: momento.alterando
      ? erroDeTexto(campos.motivo, TAMANHO_DO_MOTIVO, 'Escreva o motivo da alteração.', `Encurte o motivo para até ${TAMANHO_DO_MOTIVO} caracteres.`)
      : undefined,
  };
  const erros: Erros = Object.fromEntries(Object.entries(achados).filter(([, texto]) => texto));
  if (Object.keys(erros).length > 0 || !tipo) return { erros };
  return { regra: regraLida(campos, tipo) };
}

function regraLida(campos: Campos, tipo: Tipo): Regra {
  const comum = { tipo, orientacao: campos.orientacao.trim(), fim: campos.ate === 'data' ? campos.fim : null };
  if (tipo === 'se_necessario') {
    return {
      ...comum,
      quantidade: lerQuantidade(campos.quantidade),
      horarios: [],
      dias_semana: TODOS_OS_DIAS,
      intervalo_minimo_min: intervaloLido(campos.horas, campos.minutos),
      maximo_dia: Number(campos.maximo.trim()),
      referencia_dia: null,
    };
  }
  return {
    ...comum,
    quantidade: tipo === 'fixa' ? lerQuantidade(campos.quantidade) : null,
    horarios: campos.horarios,
    dias_semana: campos.dias,
    intervalo_minimo_min: null,
    maximo_dia: null,
    referencia_dia: tipo === 'variavel' ? lerQuantidade(campos.referencia) : null,
  };
}

// Só os campos do tipo: o servidor recusa os outros. Sem `fim`, o uso é contínuo.
function daRegra({ tipo, quantidade, horarios, dias_semana, intervalo_minimo_min, maximo_dia, orientacao, referencia_dia, fim }: Regra): NovaPrescricao {
  const corpo: NovaPrescricao = { tipo };
  if (tipo !== 'se_necessario') Object.assign(corpo, { horarios, dias_semana });
  if (quantidade !== null) corpo.quantidade = quantidade;
  if (intervalo_minimo_min !== null) corpo.intervalo_minimo_min = intervalo_minimo_min;
  if (maximo_dia !== null) corpo.maximo_dia = maximo_dia;
  if (referencia_dia !== null) corpo.referencia_dia = referencia_dia;
  if (orientacao) corpo.orientacao = orientacao;
  if (fim !== null) corpo.fim = fim;
  return corpo;
}

export function corpoDe(regra: Regra, campos: Campos, { alterando, hoje }: Momento): Corpo {
  if (!alterando) return daRegra(regra);
  const agora = campos.quando === 'agora';
  return {
    ...daRegra(regra),
    motivo: campos.motivo.trim(),
    comecar_agora: agora,
    // Lista vazia também vai: sem o campo, a dose já dada voltaria como pendente.
    ...(agora && regra.tipo !== 'se_necessario' ? { horarios_primeiro_dia: faltamHoje(campos, hoje) } : {}),
  };
}

export function hojeÉDiaDeDose({ dias }: Campos, hoje: string): boolean {
  return dias.includes(diaDaSemana(hoje));
}

// Marca de ontem, de horário tirado ou em dia sem dose não vale.
export function faltamHoje(campos: Campos, hoje: string): string[] {
  if (campos.marcadosEm !== hoje || !hojeÉDiaDeDose(campos, hoje)) return [];
  return campos.horarios.filter((hora) => campos.faltam.includes(hora));
}

export function mesmaRegra(a: Regra, b: Regra): boolean {
  if (a.tipo !== b.tipo || a.orientacao.trim() !== b.orientacao.trim() || a.fim !== b.fim) return false;
  if (!mesmaQuantidade(a.quantidade, b.quantidade) || !mesmaQuantidade(a.referencia_dia, b.referencia_dia)) return false;
  if (a.tipo === 'se_necessario') return a.intervalo_minimo_min === b.intervalo_minimo_min && a.maximo_dia === b.maximo_dia;
  return mesmaLista(a.horarios, b.horarios) && mesmaLista(a.dias_semana, b.dias_semana);
}

function mesmaQuantidade(a: string | null, b: string | null): boolean {
  return a === null || b === null ? a === b : compararQuantidade(a, b) === 0;
}

function mesmaLista(a: readonly (string | number)[], b: readonly (string | number)[]): boolean {
  return [...a].sort().join() === [...b].sort().join();
}

// A gravada é a que este corpo pediu? O motivo não volta na resposta.
export function gravouOutra(gravada: Prescricao, regra: Regra, corpo: Corpo, dia: string): boolean {
  if (!mesmaRegra(gravada, regra)) return true;
  if (outroComeco(gravada, corpo, dia)) return true;
  if (!('comecar_agora' in corpo)) return false;
  return corpo.horarios_primeiro_dia !== undefined && !mesmaLista(corpo.horarios_primeiro_dia, gravada.horarios_primeiro_dia ?? gravada.horarios);
}

// `dia` é o da revisão. A repetição depois da meia-noite recebe a gravada na véspera.
export function outroComeco({ inicio }: Prescricao, corpo: Corpo, dia: string): boolean {
  return 'comecar_agora' in corpo && inicio !== (corpo.comecar_agora ? dia : somarDias(dia, 1));
}

// Em `entrada_invalida`, `detalhe` traz o nome do campo no contrato.
const DO_CONTRATO = new Map<string, ComErro>([
  ['tipo', 'tipo'],
  ['quantidade', 'quantidade'],
  ['horarios', 'horarios'],
  ['dias_semana', 'dias'],
  ['intervalo_minimo_min', 'horas'],
  ['maximo_dia', 'maximo'],
  ['orientacao', 'orientacao'],
  ['referencia_dia', 'referencia'],
  ['fim', 'fim'],
  ['horarios_primeiro_dia', 'faltam'],
  ['motivo', 'motivo'],
]);

export function errosDaRecusa(erro: unknown): Erros {
  if (!(erro instanceof FalhaDaApi) || erro.codigo !== 'entrada_invalida') return {};
  const campo = DO_CONTRATO.get(erro.detalhe ?? '');
  return campo ? { [campo]: RECUSA_DO_CAMPO } : {};
}

// --- doses já dadas hoje ------------------------------------------------------

export function dadasHoje({ doses, se_necessario }: DosesDoDia, remedio: string, contexto: Contexto, naFila: EnvioNaFila[]): Dada[] {
  const { fuso, hoje } = contexto;
  const comHora = doses
    .filter(({ remedio_id }) => remedio_id === remedio)
    .flatMap(({ prevista_para, registros }) => {
      const hora = diaEHora(prevista_para, fuso).hora;
      const conflito = registros.some(conflitoAberto);
      return registros.filter(foiDada).map((registro) => ({ id: registro.id, hora, conflito, texto: dadaEscrita(registro, hora, conflito, fuso) }));
    });
  const semHora = se_necessario.flatMap(({ remedio_id, ultima_dose: ultima }): Dada[] => {
    if (remedio_id !== remedio || !ultima || diaEHora(ultima.ocorrido_em, fuso).dia !== hoje) return [];
    const texto = `Se necessário, a última por ${ultima.autor.nome} às ${horaCurta(diaEHora(ultima.ocorrido_em, fuso).hora)}`;
    return [{ id: ultima.registro_id, hora: '', conflito: false, texto }];
  });
  const vistas = [...comHora, ...semHora];
  const deste = [...doses, ...se_necessario].filter(({ remedio_id }) => remedio_id === remedio).map(({ prescricao_id }) => prescricao_id);
  return [...vistas, ...porEnviar(naFila, vistas, new Set(deste), contexto)];
}

// A dose dada sem internet ainda não chegou ao servidor, e uma marca a mais daria outra. A de prescrição já
// encerrada fica de fora: o envio não diz o remédio, e o servidor pede `conferir_antes` quando ela chega.
function porEnviar(naFila: EnvioNaFila[], vistas: Dada[], deste: Set<string>, { fuso, hoje, unidade }: Contexto): Dada[] {
  return naFila.flatMap((envio): Dada[] => {
    const { id, prescricao_id, prevista_para, ocorrido_em, resultado, quantidade } = corpoDaDose(envio);
    if (resultado !== 'dada' || !deste.has(prescricao_id) || vistas.some((dada) => dada.id === id)) return [];
    if (diaEHora(prevista_para ?? ocorrido_em, fuso).dia !== hoje) return [];
    const hora = prevista_para ? diaEHora(prevista_para, fuso).hora : '';
    const quanto = quantidade ? `${comUnidade(quantidade, unidade)}, ` : '';
    const quando = `${quanto}por você às ${horaCurta(diaEHora(ocorrido_em, fuso).hora)}`;
    return [{ id, hora, conflito: false, texto: `${hora ? `Dose das ${horaCurta(hora)}` : 'Se necessário'}: ${quando}${envio.gravado ? '' : '. Falta enviar'}` }];
  });
}

// O segundo relato da mesma dose não conta como outra dose.
function foiDada({ dose, anulacao, conflito }: Registro): boolean {
  return dose?.resultado === 'dada' && anulacao === null && conflito?.resolucao !== 'mesma_dose';
}

function dadaEscrita({ dose, autor, ocorrido_em }: Registro, hora: string, conflito: boolean, fuso: string): string {
  const quanto = dose?.quantidade ? `${comUnidade(dose.quantidade, dose.unidade)}, ` : '';
  const frase = `Dose das ${horaCurta(hora)}: ${quanto}por ${autor.nome} às ${horaCurta(diaEHora(ocorrido_em, fuso).hora)}`;
  return conflito ? `${frase}. Em conflito` : frase;
}

export function rotuloDaCaixa(hora: string, dadas: Dada[]): string {
  const iguais = dadas.filter((dada) => dada.hora === hora);
  if (iguais.length === 0) return horaCurta(hora);
  return `${horaCurta(hora)}. A dose das ${horaCurta(hora)} ${iguais.some(({ conflito }) => conflito) ? 'está em conflito' : 'já foi dada hoje'}`;
}

// --- texto --------------------------------------------------------------------

function doseEscrita({ tipo, quantidade }: Regra, unidade: Unidade): string {
  return tipo === 'variavel' || quantidade === null ? 'Dose variável' : comUnidade(quantidade, unidade);
}

function quandoDar({ tipo, horarios, dias_semana, intervalo_minimo_min: intervalo, maximo_dia: maximo }: Regra): string {
  if (tipo === 'se_necessario') {
    return ['só se necessário', intervalo ? `a cada ${duracaoEscrita(intervalo)}` : '', maximo ? `até ${contar(maximo, 'dose', 'doses')} por dia` : '']
      .filter(Boolean)
      .join(', ');
  }
  const dias = diasEscritos(dias_semana);
  return [horariosEscritos(horarios), dias === 'todos' ? '' : dias].filter(Boolean).join(', ');
}

export function resumoDe(regra: Regra, { unidade, hoje }: Contexto): string {
  const fim = regra.fim ? `, até ${diaEscrito(regra.fim, hoje)}` : '';
  return `${doseEscrita(regra, unidade)}, ${quandoDar(regra)}${fim}`;
}

export function oQueVale(atual: Prescricao, contexto: Contexto): string {
  const { hoje, unidade } = contexto;
  if (atual.inicio > hoje) return `Vale a partir de ${diaEscrito(atual.inicio, hoje)}: ${resumoDe(atual, contexto)}`;
  if (jáTerminou(atual, hoje)) return `Valeu até ${fimEscrito(atual, hoje)}: ${resumoDe({ ...atual, fim: null }, contexto)}`;
  const primeiro = atual.inicio === hoje ? primeiroDia(atual, hoje) : null;
  if (primeiro) return `Hoje vale: ${doseEscrita(atual, unidade)}, ${primeiro}. Depois: ${resumoDe(atual, contexto)}`;
  return `Hoje vale: ${resumoDe(atual, contexto)}`;
}

export function fimEscrito({ fim }: Regra, hoje: string): string {
  return fim ? diaEscrito(fim, hoje) : 'uso contínuo';
}

export function paresDe(regra: Regra, { unidade, hoje }: Contexto): ParFicha[] {
  const seNecessario = regra.tipo === 'se_necessario';
  const { intervalo_minimo_min: intervalo, maximo_dia: maximo, referencia_dia: referencia } = regra;
  return [
    { rotulo: 'Dose', valor: regra.quantidade ? comUnidade(regra.quantidade, unidade) : DOSE_VARIAVEL },
    { rotulo: 'Horários', valor: seNecessario ? 'só se necessário' : horariosEscritos(regra.horarios) },
    { rotulo: 'Dias', valor: seNecessario ? null : diasEscritos(regra.dias_semana) },
    { rotulo: 'Intervalo mínimo', valor: seNecessario && intervalo ? duracaoEscrita(intervalo) : null },
    { rotulo: 'Máximo por dia', valor: seNecessario && maximo ? contar(maximo, 'dose', 'doses') : null },
    { rotulo: 'Previsão de estoque', valor: referencia ? `${comUnidade(referencia, unidade)} por dia` : null },
    { rotulo: 'Orientação do médico', valor: regra.orientacao },
    { rotulo: 'Até', valor: fimEscrito(regra, hoje) },
  ];
}

export function trocasDaRegra(atual: Prescricao, nova: Regra, contexto: Contexto): Troca[] {
  return trocasDe(lado(atual, atual), lado(nova, atual), contexto);
}

// Só se necessário não tem dias: sem a cópia, a folha diria que eles mudaram.
function lado(regra: Regra, atual: Regra): Record<string, unknown> {
  const { tipo, quantidade, horarios, intervalo_minimo_min, maximo_dia, orientacao, referencia_dia, fim } = regra;
  const dias_semana = tipo === 'se_necessario' ? atual.dias_semana : regra.dias_semana;
  return { tipo, quantidade, horarios, dias_semana, intervalo_minimo_min, maximo_dia, referencia_dia, fim, orientacao: orientacao.trim() };
}
