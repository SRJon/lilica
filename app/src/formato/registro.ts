import type { components } from '../api/tipos';
import { comUnidade, mostrarQuantidade } from './quantidade';

type Registro = components['schemas']['Registro'];
type DoseDoDia = components['schemas']['DoseDoDia'];
type Resultado = components['schemas']['ResultadoDaDose'];

const REFEICAO = {
  cafe: 'Café',
  lanche_manha: 'Lanche da manhã',
  almoco: 'Almoço',
  lanche_tarde: 'Lanche da tarde',
  jantar: 'Jantar',
  ceia: 'Ceia',
};
const MEDIDA = {
  glicemia: ['Glicemia', 'mg/dL'],
  temperatura: ['Temperatura', '°C'],
  saturacao: ['Saturação', '%'],
  peso: ['Peso', 'kg'],
};
const HIGIENE = { banho: 'banho', banho_no_leito: 'banho no leito', troca_de_fralda: 'troca de fralda', dentes: 'dentes' };
const EVACUACAO = { normal: 'normal', mole: 'mole', dura: 'dura', nao_evacuou: 'não evacuou' };
const SONO = { bem: 'dormiu bem', acordou: 'acordou', mal: 'dormiu mal', cochilo: 'cochilo' };
const OCORRENCIA = { queda: 'queda', vomito: 'vômito', dor: 'dor', febre: 'febre', outra: 'outra' };
export const RESULTADO: Record<Resultado, string> = { dada: 'dada', recusada: 'recusada', nao_dada: 'não dada' };

// Sem quantidade, a dose é variável. O app não sugere valor.
export function quantidadeDaDose({ quantidade, unidade }: Pick<DoseDoDia, 'quantidade' | 'unidade'>): string {
  return quantidade === null ? 'Dose variável' : comUnidade(quantidade, unidade);
}

// O relato que vale: sem anulação, fora de conflito, e com o resultado que o servidor escolheu.
export function relatoValido({ registros, situacao }: DoseDoDia): Registro | undefined {
  const deste = registros.filter(({ anulacao, dose }) => !anulacao && dose?.resultado === situacao);
  return (
    // Com a dose dada anulada, o relato que estava em conflito com ela passa a valer.
    deste.findLast(({ conflito }) => !conflito || conflito.resolucao === 'dose_anulada') ??
    // Só a dose a mais sobrou, porque a original foi anulada.
    deste.findLast(({ conflito }) => conflito?.resolucao === 'dose_a_mais')
  );
}

type Partes = { rotulo: string; valor: string };

// O que foi registrado, em rótulo e valor: Almoço, comeu metade. O aplicativo pode ser mais antigo que o
// servidor: tipo ou opção que ele não conhece não pode derrubar a tela.
export function partesDoRegistro(registro: Registro): Partes {
  const { rotulo, valor } = partesConhecidas(registro);
  return rotulo && valor ? { rotulo, valor } : { rotulo: 'Outro cuidado', valor: 'atualize o aplicativo para ver' };
}

function partesConhecidas({ tipo, dados, dose }: Registro): Partial<Partes> {
  if (dose) return { rotulo: dose.remedio_nome, valor: RESULTADO[dose.resultado] };
  if (!dados) return {};
  if ('refeicao' in dados) return { rotulo: REFEICAO[dados.refeicao], valor: `comeu ${dados.comeu}` };
  if ('como_passou' in dados) return { rotulo: 'Diário', valor: `passou ${dados.como_passou}` };
  if ('ml' in dados) return { rotulo: 'Líquido', valor: `${dados.ml} ml` };
  if ('sistolica' in dados) return { rotulo: 'Pressão', valor: `${dados.sistolica} por ${dados.diastolica}` };
  if ('valor' in dados) {
    const [rotulo, unidade] = (MEDIDA as Partial<typeof MEDIDA>)[dados.medida] ?? [];
    return { rotulo, valor: `${mostrarQuantidade(dados.valor)} ${unidade}` };
  }
  if ('ocorrencia' in dados) return { rotulo: 'Ocorrência', valor: OCORRENCIA[dados.ocorrencia] };
  // As três têm o mesmo campo `opcao`: quem decide é o tipo.
  if (tipo === 'higiene') return { rotulo: 'Higiene', valor: HIGIENE[dados.opcao as keyof typeof HIGIENE] };
  if (tipo === 'evacuacao') return { rotulo: 'Evacuação', valor: EVACUACAO[dados.opcao as keyof typeof EVACUACAO] };
  if (tipo === 'sono') return { rotulo: 'Sono', valor: SONO[dados.opcao as keyof typeof SONO] };
  return {};
}

// Recebe do mais novo para o mais antigo. Dose e líquido somam, e o resto mostra o último relato.
export function resumoDoTurno(registros: Registro[]): { rotulo: string; valor: string }[] {
  const doses = (['dada', 'recusada', 'nao_dada'] as const).flatMap((resultado) => {
    const quantas = registros.filter((r) => r.dose?.resultado === resultado).length;
    if (quantas === 0) return [];
    return [`${quantas} ${RESULTADO[resultado]}${quantas > 1 ? 's' : ''}`];
  });
  const ml = registros.reduce((soma, { dados }) => soma + (dados && 'ml' in dados ? dados.ml : 0), 0);
  const ultimos = new Map<string, string>();
  for (const registro of registros) {
    if (registro.dose || registro.tipo === 'liquido') continue;
    const { rotulo, valor } = partesDoRegistro(registro);
    if (!ultimos.has(rotulo)) ultimos.set(rotulo, valor);
  }
  return [
    ...(doses.length > 0 ? [{ rotulo: 'Doses', valor: doses.join(', ') }] : []),
    ...(ml > 0 ? [{ rotulo: 'Líquido', valor: `${ml} ml` }] : []),
    ...[...ultimos].map(([rotulo, valor]) => ({ rotulo, valor })),
  ];
}
