import type { components } from '../api/tipos';
import { comUnidade } from './quantidade';
import { partesDoRegistro, resumoDoTurno } from './registro';

type Registro = components['schemas']['Registro'];
const de = (tipo: string, dados: object | null, dose: object | null = null) => ({ tipo, dados, dose }) as unknown as Registro;
const dose = (resultado: string) => de('dose', null, { remedio_nome: 'Losartana 50 mg', resultado });

describe('partesDoRegistro', () => {
  it.each([
    [dose('nao_dada'), 'Losartana 50 mg', 'não dada'],
    [de('refeicao', { refeicao: 'lanche_tarde', comeu: 'pouco' }), 'Lanche da tarde', 'comeu pouco'],
    [de('diario', { como_passou: 'mal' }), 'Diário', 'passou mal'],
    [de('liquido', { ml: 200 }), 'Líquido', '200 ml'],
    [de('sinal_vital', { medida: 'pressao', sistolica: 130, diastolica: 80 }), 'Pressão', '130 por 80'],
    [de('sinal_vital', { medida: 'temperatura', valor: '36.5' }), 'Temperatura', '36,5 °C'],
    [de('higiene', { opcao: 'troca_de_fralda' }), 'Higiene', 'troca de fralda'],
    [de('evacuacao', { opcao: 'nao_evacuou' }), 'Evacuação', 'não evacuou'],
    [de('sono', { opcao: 'mal' }), 'Sono', 'dormiu mal'],
    [de('ocorrencia', { ocorrencia: 'vomito' }), 'Ocorrência', 'vômito'],
  ])('caso %#: %s', (registro, rotulo, valor) => {
    expect(partesDoRegistro(registro)).toEqual({ rotulo, valor });
  });

  // Aplicativo antigo com servidor novo: a tela segue, sem o conteúdo que ela não entende.
  it.each([
    ['tipo novo', de('novo', { opcao: 'segredo' })],
    ['opção nova', de('higiene', { opcao: 'segredo' })],
    ['medida nova', de('sinal_vital', { medida: 'segredo', valor: '3' })],
    ['refeição nova', de('refeicao', { refeicao: 'segredo', comeu: 'tudo' })],
    ['sem dados', de('novo', null as never)],
  ])('%s: não derruba o app', (_nome, registro) => {
    expect(partesDoRegistro(registro)).toEqual({ rotulo: 'Outro cuidado', valor: 'atualize o aplicativo para ver' });
    expect(resumoDoTurno([registro])).toEqual([{ rotulo: 'Outro cuidado', valor: 'atualize o aplicativo para ver' }]);
  });
});

describe('resumoDoTurno', () => {
  it('soma dose e líquido, e mostra só o último relato do resto', () => {
    const pressao = (sistolica: number) => de('sinal_vital', { medida: 'pressao', sistolica, diastolica: 80 });
    expect(resumoDoTurno([pressao(130), dose('dada'), de('liquido', { ml: 200 }), dose('dada'), pressao(150), de('liquido', { ml: 150 }), dose('nao_dada')])).toEqual([
      { rotulo: 'Doses', valor: '2 dadas, 1 não dada' },
      { rotulo: 'Líquido', valor: '350 ml' },
      { rotulo: 'Pressão', valor: '130 por 80' },
    ]);
    expect(resumoDoTurno([])).toEqual([]);
  });
});

describe('comUnidade', () => {
  it.each([
    ['1', 'comprimido', '1 comprimido'],
    ['0.5', 'comprimido', '0,5 comprimido'],
    ['1.5', 'comprimido', '1,5 comprimidos'],
    ['20', 'gota', '20 gotas'],
    ['18', 'ui', '18 UI'],
  ] as const)('%s %s', (valor, unidade, esperado) => {
    expect(comUnidade(valor, unidade)).toBe(esperado);
  });
});
