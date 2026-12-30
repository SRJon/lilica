import { FalhaDaApi } from '../api/cliente';
import { deixaDuvida } from '../api/duvida';
import type { components } from '../api/tipos';
import { motivoDeNaoLer } from '../componentes/Numero';
import type { OpcaoRadio } from '../componentes/Radio';
import { compararQuantidade, comUnidade, lerQuantidade, somarQuantidade, subtrairQuantidade } from '../formato/quantidade';
import { diaEHora, instanteDe, somarDias } from '../formato/tempo';
import { contar, momentoEscrito, type Contexto } from './Historico';

export type DadosDaFicha = components['schemas']['FichaDoRemedio'];
export type EntradaGravada = components['schemas']['EntradaGravada'];
export type ContagemGravada = components['schemas']['ContagemGravada'];
export type EmbalagemAberta = components['schemas']['EmbalagemAberta'];
type Unidade = components['schemas']['Unidade'];
export type Fracao = components['schemas']['ContagemPorFracao']['fracao'];

export const MODOS = ['entrada', 'contagem', 'abertura'] as const;
export type Modo = (typeof MODOS)[number];
export type Forma = 'quantidade' | 'frasco';

export type Campos = {
  embalagens: string;
  forma: Forma;
  quantidade: string;
  // `null` enquanto ninguém mexeu. Vazio é texto apagado ou que não deu para ler.
  fechadas: string | null;
  fracao: Fracao | null;
  dia: string;
  hora: string;
};
export type ComErro = Exclude<keyof Campos, 'forma'>;
export type Erros = Partial<Record<ComErro, string>>;
export type Falha = { titulo: string; frase: string };

// O que vai no envio, sem o id e sem o instante do toque em salvar.
export type Corpo =
  | { embalagens: number }
  | { quantidade: string }
  | { fechadas: number; fracao: Fracao }
  | { aberta_em: string };
// O corpo e o que a tela mostrava, para comparar com o que o servidor gravou.
export type Pedido = { corpo: Corpo; total: string; venceEm: string | null };

const MAXIMO_DE_EMBALAGENS = 1000;
// 999999999.999, em milésimos: o maior valor do contrato.
const TETO = BigInt('999999999999');
// O mesmo piso do servidor, em backend/internal/web/hora.go.
const PRIMEIRA_HORA = Date.parse('2020-01-01T00:00:00Z');
const CENTESIMOS: Record<Fracao, number> = { cheio: 100, tres_quartos: 75, metade: 50, um_quarto: 25, vazio: 0 };

export const TITULOS: Record<Modo, string> = { entrada: 'Chegou remédio', contagem: 'Contar o que tem', abertura: 'Abrir frasco' };
export const NO_RECADO: Record<Modo, string> = { entrada: 'a entrada', contagem: 'a contagem', abertura: 'a abertura' };
export const QUANTO_HA: Record<Unidade, string> = {
  comprimido: 'Quantos comprimidos há agora',
  gota: 'Quantas gotas há agora',
  ml: 'Quantos ml há agora',
  ui: 'Quantas UI há agora',
};
const EM_UNIDADE: Record<Unidade, string> = { comprimido: 'Em comprimidos', gota: 'Em gotas', ml: 'Em ml', ui: 'Em UI' };

export const emFrasco = (unidade: Unidade) => unidade === 'gota' || unidade === 'ml';

export interface Palavras {
  formas: OpcaoRadio<Forma>[];
  fracoes: OpcaoRadio<Fracao>[];
  quantoResta: string;
  fechadas: string;
  naoConte: string;
  faltaFechadas: string;
}

// Comprimido e UI vêm em embalagem. Gota e ml, em frasco.
export function palavrasDe(unidade: Unidade): Palavras {
  const frasco = emFrasco(unidade);
  const quantidade: OpcaoRadio<Forma> = { valor: 'quantidade', rotulo: EM_UNIDADE[unidade] };
  const inteiro: OpcaoRadio<Forma> = { valor: 'frasco', rotulo: frasco ? 'Por frasco' : 'Por embalagem' };
  return {
    formas: frasco ? [inteiro, quantidade] : [quantidade, inteiro],
    fracoes: [
      { valor: 'cheio', rotulo: frasco ? 'Cheio' : 'Cheia' },
      { valor: 'tres_quartos', rotulo: 'Três quartos' },
      { valor: 'metade', rotulo: 'Metade' },
      { valor: 'um_quarto', rotulo: 'Um quarto' },
      frasco
        ? { valor: 'vazio', rotulo: 'Vazio', apoio: 'Ou nenhum frasco aberto' }
        : { valor: 'vazio', rotulo: 'Vazia', apoio: 'Ou nenhuma embalagem aberta' },
    ],
    quantoResta: frasco ? 'Quanto resta no frasco aberto' : 'Quanto resta na embalagem aberta',
    fechadas: frasco ? 'Frascos fechados' : 'Embalagens fechadas',
    naoConte: frasco ? 'O frasco aberto não entra neste número.' : 'A embalagem aberta não entra neste número.',
    faltaFechadas: frasco
      ? 'Escreva quantos frascos fechados há. Se não há nenhum, escreva 0.'
      : 'Escreva quantas embalagens fechadas há. Se não há nenhuma, escreva 0.',
  };
}

export function camposDe(unidade: Unidade, agora: string, fuso: string): Campos {
  return {
    embalagens: '1',
    forma: emFrasco(unidade) ? 'frasco' : 'quantidade',
    quantidade: '',
    fechadas: null,
    fracao: null,
    ...diaEHora(agora, fuso),
  };
}

// Trocar a forma de contar não é escrever nada.
export function mexeu(campos: Campos, partida: Campos): boolean {
  return (Object.keys(partida) as (keyof Campos)[]).some((campo) => campo !== 'forma' && campos[campo] !== partida[campo]);
}

// Na ordem da tela, para o foco ir ao primeiro.
export function naTela(modo: Modo, forma: Forma): ComErro[] {
  if (modo === 'entrada') return ['embalagens'];
  if (modo === 'abertura') return ['dia', 'hora'];
  return forma === 'quantidade' ? ['quantidade'] : ['fechadas', 'fracao'];
}

// Rendimento vezes embalagens, em inteiros e com o arredondamento do servidor. `null` passa do teto.
function vezes(rendimento: string, centesimos: number): string | null {
  const [inteiro, fracao = ''] = rendimento.split('.');
  const produto = BigInt(inteiro + fracao.padEnd(3, '0')) * BigInt(centesimos);
  const milesimos = (produto + BigInt(50)) / BigInt(100);
  if (milesimos > TETO) return null;
  const texto = milesimos.toString().padStart(4, '0');
  const casas = texto.slice(-3).replace(/0+$/, '');
  return casas === '' ? texto.slice(0, -3) : `${texto.slice(0, -3)}.${casas}`;
}

function erroDeInteiro(texto: string, minimo: number, vazio: string): string | undefined {
  if (texto === '') return vazio;
  if (texto.includes('.')) return 'Escreva um número inteiro, sem vírgula.';
  const numero = Number(texto);
  return numero < minimo || numero > MAXIMO_DE_EMBALAGENS ? `Escreva um número de ${minimo} a ${MAXIMO_DE_EMBALAGENS}.` : undefined;
}

const erroDeEmbalagens = (texto: string) => erroDeInteiro(texto, 1, 'Escreva quantas embalagens entraram.');

// Total da entrada ou da contagem por frasco. `null` enquanto falta dado, ou acima do teto.
export function totalDe(modo: Modo, { embalagens, fechadas, fracao }: Campos, { rendimento }: DadosDaFicha): string | null {
  if (modo === 'entrada') return erroDeEmbalagens(embalagens) ? null : vezes(rendimento, Number(embalagens) * 100);
  if (fracao === null || erroDeInteiro(fechadas ?? '', 0, 'vazio')) return null;
  return vezes(rendimento, Number(fechadas) * 100 + CENTESIMOS[fracao]);
}

export function contaDaEntrada(campos: Campos, ficha: DadosDaFicha): string | null {
  const total = totalDe('entrada', campos, ficha);
  if (total === null) return null;
  const { rendimento, unidade } = ficha;
  return `${contar(Number(campos.embalagens), 'embalagem', 'embalagens')} de ${comUnidade(rendimento, unidade)}: ${comUnidade(total, unidade)}`;
}

// O servidor soma os dias ao dia da abertura no fuso do paciente: backend/internal/armario/armario.go, inserirEmbalagem.
export function vencimentoDe(dia: string, { validade_aberto_dias: validade }: DadosDaFicha): string | null {
  return validade === null ? null : somarDias(dia, validade);
}

export interface Momento {
  fuso: string;
  // Instante do toque em salvar.
  agora: string;
  // Frasco em uso aberto por outro envio.
  emUso: EmbalagemAberta | null;
}

type Leitura = { erros: Erros } | Pedido;
const TETO_PASSADO = 'O total ficou grande demais. Confira este número e o tamanho da embalagem nos dados do remédio.';

export function ler(modo: Modo, campos: Campos, ficha: DadosDaFicha, momento: Momento): Leitura {
  if (modo === 'abertura') return lerAbertura(campos, ficha, momento);
  if (modo === 'contagem' && campos.forma === 'quantidade') return lerQuantidadeContada(campos.quantidade);
  if (modo === 'contagem') return lerFrascos(campos, ficha);
  const erro = erroDeEmbalagens(campos.embalagens);
  if (erro) return { erros: { embalagens: erro } };
  const total = totalDe(modo, campos, ficha);
  if (total === null) return { erros: { embalagens: TETO_PASSADO } };
  return { corpo: { embalagens: Number(campos.embalagens) }, total, venceEm: null };
}

function lerQuantidadeContada(texto: string): Leitura {
  if (texto.trim() === '') return { erros: { quantidade: 'Escreva quanto há agora. Se acabou, escreva 0.' } };
  const quantidade = lerQuantidade(texto);
  if (quantidade === null) return { erros: { quantidade: motivoDeNaoLer(texto) } };
  return { corpo: { quantidade }, total: quantidade, venceEm: null };
}

function lerFrascos(campos: Campos, ficha: DadosDaFicha): Leitura {
  const { fracao } = campos;
  const fechadas = erroDeInteiro(campos.fechadas ?? '', 0, palavrasDe(ficha.unidade).faltaFechadas);
  if (fechadas || fracao === null) {
    return { erros: { ...(fechadas ? { fechadas } : {}), ...(fracao === null ? { fracao: 'Escolha quanto resta.' } : {}) } };
  }
  const total = totalDe('contagem', campos, ficha);
  if (total === null) return { erros: { fechadas: TETO_PASSADO } };
  return { corpo: { fechadas: Number(campos.fechadas), fracao }, total, venceEm: null };
}

function lerAbertura({ dia, hora }: Campos, ficha: DadosDaFicha, { fuso, agora, emUso }: Momento): Leitura {
  if (hora === '') return { erros: { hora: 'Escreva a hora em que foi aberto.' } };
  const abertaEm = instanteDe(dia, hora, fuso);
  const ms = Date.parse(abertaEm);
  if (ms < PRIMEIRA_HORA) return { erros: { dia: 'Escolha um dia de 2020 em diante.' } };
  if (ms > Date.parse(agora)) return { erros: { hora: 'Esta hora ainda não chegou.' } };
  if (emUso && ms < Date.parse(emUso.aberta_em)) {
    const quando = momentoEscrito(emUso.aberta_em, { fuso, hoje: diaEHora(agora, fuso).dia });
    return { erros: { hora: `O frasco em uso foi aberto em ${quando}. Escolha um momento depois desse.` } };
  }
  return { corpo: { aberta_em: abertaEm }, total: '0', venceEm: vencimentoDe(diaEHora(abertaEm, fuso).dia, ficha) };
}

// --- resposta -------------------------------------------------------------------

const iguais = (a: string, b: string) => compararQuantidade(a, b) === 0;
const PRIMEIRA_FICOU = 'O que você mudou depois não entrou.';

export interface Resposta {
  pedido: Pedido;
  // Uma tentativa sem resposta levou outro corpo, e pode ser ela a gravada.
  outroPedido: boolean;
  // Instante que foi no envio.
  quando: string;
  contexto: Contexto;
}
export type Dito = { texto: string; atraso: boolean };

export function ditoDaEntrada(gravada: EntradaGravada, saldo: string, { pedido, outroPedido, quando, contexto }: Resposta): Dito {
  const { unidade, fuso, hoje } = contexto;
  const verbo = compararQuantidade(gravada.quantidade, '1') > 0 ? 'Entraram' : 'Entrou';
  const entrou = `${verbo} ${comUnidade(gravada.quantidade, unidade)}`;
  if (!iguais(gravada.quantidade, pedido.total)) {
    const texto = outroPedido
      ? `A primeira tentativa já tinha salvado: ${entrou.toLowerCase()}. ${PRIMEIRA_FICOU} Conte o que tem para corrigir.`
      : `${entrou}, e a tela mostrava ${comUnidade(pedido.total, unidade)}. Confira os dados do remédio e conte o que tem.`;
    return { texto, atraso: true };
  }
  const outroDia = diaEHora(quando, fuso).dia === hoje ? '' : ` Vale para ${momentoEscrito(quando, contexto)}.`;
  return { texto: `${entrou}. ${saldo.replace(/\.$/, '')}.${outroDia}`, atraso: false };
}

export function ditoDaAbertura(gravada: EmbalagemAberta, { pedido, outroPedido, contexto }: Resposta, vence: (dia: string) => string): Dito {
  const pedida = 'aberta_em' in pedido.corpo ? pedido.corpo.aberta_em : '';
  if (Date.parse(gravada.aberta_em) !== Date.parse(pedida)) {
    const quando = momentoEscrito(gravada.aberta_em, contexto);
    const texto = outroPedido
      ? `A primeira tentativa já tinha salvado a abertura em ${quando}. ${PRIMEIRA_FICOU}`
      : `A abertura ficou salva em ${quando}, e não na hora que você conferiu. Confira a ficha.`;
    return { texto, atraso: true };
  }
  if (gravada.encerrada_em !== null) return { texto: 'Abertura salva, mas outro frasco já foi aberto depois deste. Confira a ficha.', atraso: true };
  const prazo = gravada.vence_em ? `${vence(gravada.vence_em)}.` : 'Sem prazo depois de aberto.';
  if (gravada.vence_em !== pedido.venceEm) return { texto: `Abertura salva, mas o prazo não é o que a tela mostrava. ${prazo}`, atraso: true };
  return { texto: `Abertura salva. ${prazo}`, atraso: false };
}

export type Contada = { gravada: ContagemGravada; quando: string; aviso: Falha | null };

export function contadaDe(gravada: ContagemGravada, { pedido, outroPedido, quando }: Resposta): Contada {
  if (iguais(gravada.quantidade, pedido.total)) return { gravada, quando, aviso: null };
  const aviso = outroPedido
    ? { titulo: 'A primeira tentativa é a que ficou', frase: PRIMEIRA_FICOU }
    : { titulo: 'O total salvo não é o que a tela mostrava', frase: 'O tamanho da embalagem pode ter mudado nos dados do remédio.' };
  return { gravada, quando, aviso };
}

// Só o que a resposta traz. O saldo guardado no aparelho pode ser velho.
export function saldoAntes({ quantidade, diferenca }: ContagemGravada): string | null {
  if (diferenca.startsWith('-')) return somarQuantidade(quantidade, diferenca.slice(1));
  if (compararQuantidade(quantidade, diferenca) >= 0) return subtrairQuantidade(quantidade, diferenca);
  return `-${subtrairQuantidade(diferenca, quantidade)}`;
}

export function comSinal(valor: string, unidade: Unidade): string {
  return valor.startsWith('-') ? `-${comUnidade(valor.slice(1), unidade)}` : comUnidade(valor, unidade);
}

export function diferencaEscrita(diferenca: string, unidade: Unidade): string {
  const falta = diferenca.startsWith('-');
  const quanto = falta ? diferenca.slice(1) : diferenca;
  if (iguais(quanto, '0')) return 'bateu com o app';
  const varios = compararQuantidade(quanto, '1') > 0;
  return `${falta ? 'falta' : 'sobra'}${varios ? 'm' : ''} ${comUnidade(quanto, unidade)}`;
}

// --- recusa ---------------------------------------------------------------------

export const éRelogio = (erro: unknown) => erro instanceof FalhaDaApi && erro.codigo === 'entrada_invalida' && erro.detalhe === 'ocorrido_em';
export const éIdEmUso = (erro: unknown) => erro instanceof FalhaDaApi && erro.codigo === 'id_em_uso';

const RECUSA_DO_CAMPO = 'O servidor não aceitou este valor. Confira e salve de novo.';

// Em `entrada_invalida`, `detalhe` traz o nome do campo no contrato. Campo fora da tela vira falha geral.
export function errosDaRecusa(erro: unknown, visiveis: ComErro[]): Erros {
  if (!(erro instanceof FalhaDaApi) || erro.codigo !== 'entrada_invalida') return {};
  if (erro.detalhe === 'aberta_em' && visiveis.includes('hora')) {
    return { hora: 'O servidor não aceitou este dia e esta hora. Confira também o relógio do aparelho.' };
  }
  const campo = visiveis.find((nome) => nome === erro.detalhe);
  return campo ? { [campo]: RECUSA_DO_CAMPO } : {};
}

export function falhaDoEnvio(erro: unknown, incerto: boolean): Falha {
  if (deixaDuvida(erro)) {
    return { titulo: 'Não deu para saber se salvou', frase: 'Confira a internet e salve de novo. O mesmo envio não conta duas vezes.' };
  }
  const resto = incerto ? 'Uma tentativa anterior pode ter salvado. Confira a ficha do remédio.' : 'Nada foi salvo.';
  const { status } = erro as FalhaDaApi;
  if (éRelogio(erro)) return { titulo: 'O relógio do aparelho parece errado', frase: `Acerte o dia e a hora do aparelho e salve de novo. ${resto}` };
  if (status === 403) return { titulo: 'Você não pode mexer neste estoque', frase: `O seu acesso a esta pessoa mudou. ${resto}` };
  if (status === 404) return { titulo: 'Remédio não encontrado', frase: `Ele pode ter sido apagado. ${resto}` };
  if (incerto) return { titulo: 'Não deu para saber se salvou', frase: resto };
  return { titulo: 'Não salvou', frase: 'O que você preencheu continua aqui. Confira e salve de novo.' };
}
