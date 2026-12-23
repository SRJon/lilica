import { useEffect, useState } from 'react';
import { readFileSync } from 'fs';
import { join } from 'path';
import * as rn from '@testing-library/react-native';
import {
  type CamposProps,
  FORMULARIOS,
  ORDEM_DOS_TIPOS,
  refeicaoDaHora,
  type Erros,
  type Formulario,
  type TipoDeCuidado,
  type Valores,
} from './formularios';

const { render, fireEvent } = rn;

// O jest-expo resolve `yaml` para o build de navegador, que é ESM. O caminho direto carrega o CJS.
const { parse } = jest.requireActual<typeof import('yaml')>(
  join(__dirname, '../../node_modules/yaml/dist/index.js'),
);

jest.mock('react-native/Libraries/Utilities/useColorScheme', () => ({
  __esModule: true,
  default: () => 'light',
}));

jest.mock('@react-native-async-storage/async-storage', () => ({
  __esModule: true,
  default: {
    getItem: jest.fn(async () => null),
    setItem: jest.fn(async () => undefined),
  },
}));

// O contrato sai do YAML: o teste falha se o servidor ganhar um tipo ou uma opção sem formulário.
interface Esquema {
  enum?: string[];
  properties?: Record<string, Esquema>;
  $ref?: string;
}

const esquemas = (
  parse(readFileSync(join(__dirname, '../../../docs/api/openapi.yaml'), 'utf8')) as {
    components: { schemas: Record<string, Esquema> };
  }
).components.schemas;

function resolver(esquema: Esquema): Esquema {
  return esquema.$ref ? esquemas[esquema.$ref.split('/').at(-1) ?? ''] : esquema;
}

function enumDe(nome: string, campo: string): string[] {
  const propriedade = esquemas[nome].properties?.[campo];
  if (!propriedade) throw new Error(`${nome}.${campo} não existe no YAML`);
  return resolver(propriedade).enum ?? [];
}

const TIPOS_DO_CONTRATO = (esquemas.TipoDeRegistro.enum ?? []).filter((tipo) => tipo !== 'dose');

// Opções que o servidor aceita, por tipo de cuidado: campo e valores.
function opcoesDoYaml(tipo: TipoDeCuidado): { campo: string; valores: string[] }[] {
  switch (tipo) {
    case 'refeicao':
      return [
        { campo: 'refeicao', valores: enumDe('DadosDeRefeicao', 'refeicao') },
        { campo: 'comeu', valores: enumDe('DadosDeRefeicao', 'comeu') },
      ];
    case 'diario':
      return [{ campo: 'como_passou', valores: enumDe('DadosDeDiario', 'como_passou') }];
    case 'sinal_vital':
      return [
        { campo: 'medida', valores: [...enumDe('DadosDePressao', 'medida'), ...enumDe('DadosDeMedida', 'medida')] },
      ];
    case 'higiene':
      return [{ campo: 'opcao', valores: enumDe('DadosDeHigiene', 'opcao') }];
    case 'evacuacao':
      return [{ campo: 'opcao', valores: enumDe('DadosDeEvacuacao', 'opcao') }];
    case 'sono':
      return [{ campo: 'opcao', valores: enumDe('DadosDeSono', 'opcao') }];
    case 'ocorrencia':
      return [{ campo: 'ocorrencia', valores: enumDe('DadosDeOcorrencia', 'ocorrencia') }];
    case 'liquido':
      return [];
  }
}

// Resposta completa e válida, por tipo. Cada teste troca um campo.
const COMPLETO: Record<TipoDeCuidado, Valores> = {
  refeicao: { refeicao: 'cafe', comeu: 'tudo' },
  diario: { como_passou: 'bem' },
  liquido: { ml: '200' },
  sinal_vital: { medida: 'pressao', sistolica: '130', diastolica: '80' },
  higiene: { opcao: 'banho' },
  evacuacao: { opcao: 'normal' },
  sono: { opcao: 'bem' },
  ocorrencia: { ocorrencia: 'queda' },
};

function respostaCom(tipo: TipoDeCuidado, campo: string, valor: string): Valores {
  if (tipo === 'sinal_vital') {
    return valor === 'pressao'
      ? { medida: 'pressao', sistolica: '130', diastolica: '80' }
      : { medida: valor, valor: '110' };
  }
  return { ...COMPLETO[tipo], [campo]: valor };
}

function erroDe(resultado: ReturnType<Formulario['montar']>): Erros {
  if ('erros' in resultado) return resultado.erros;
  throw new Error('esperava erro, veio dados');
}

interface CasoProps {
  tipo: TipoDeCuidado;
  inicial?: Valores;
  erros?: Erros;
  aoMudar?: (valores: Valores) => void;
  alvo?: CamposProps['alvo'];
}

// O pai guarda os valores, como na tela. Cada alteração entra pelo caminho de `aoAlterar`.
function Caso({ tipo, inicial = {}, erros = {}, aoMudar, alvo = () => () => undefined }: CasoProps) {
  const formulario = FORMULARIOS[tipo];
  const [valores, setValores] = useState<Valores>({ ...formulario.vazio, ...inicial });
  useEffect(() => {
    aoMudar?.(valores);
  }, [valores, aoMudar]);
  return (
    <formulario.Campos
      valores={valores}
      erros={erros}
      alvo={alvo}
      aoAlterar={(campo, valor) => setValores((atual) => ({ ...atual, [campo]: valor }))}
    />
  );
}

async function abrir(tipo: TipoDeCuidado): Promise<{ valores: () => Valores }> {
  let atuais: Valores = {};
  const guardar = (valores: Valores) => {
    atuais = valores;
  };
  await render(<Caso tipo={tipo} aoMudar={guardar} />);
  return { valores: () => atuais };
}

async function escolher(seletor: string, opcao: string): Promise<void> {
  await fireEvent.press(rn.screen.getByRole('combobox', { name: seletor }));
  await fireEvent.press(rn.screen.getByRole('option', { name: opcao }));
}

describe('formularios', () => {
  it('todos os tipos: a lista é a do contrato, menos dose, e cada opção do YAML volta nos dados', async () => {
    expect([...ORDEM_DOS_TIPOS].sort()).toEqual([...TIPOS_DO_CONTRATO].sort());
    expect(Object.keys(FORMULARIOS).sort()).toEqual([...TIPOS_DO_CONTRATO].sort());

    for (const tipo of ORDEM_DOS_TIPOS) {
      await render(<Caso tipo={tipo} />);
      for (const { campo, valores } of opcoesDoYaml(tipo)) {
        for (const valor of valores) {
          const resultado = FORMULARIOS[tipo].montar(respostaCom(tipo, campo, valor));
          expect(resultado).toEqual({ dados: expect.objectContaining({ [campo]: valor }) });
        }
      }
      await rn.cleanup();
    }
  });

  // O que a pessoa lê e o que o servidor grava, pelo protótipo.
  const ROTULOS: [TipoDeCuidado, string, Record<string, string>][] = [
    ['refeicao', 'comeu', { Tudo: 'tudo', Metade: 'metade', Pouco: 'pouco', Nada: 'nada' }],
    ['higiene', 'opcao', { Banho: 'banho', 'Banho no leito': 'banho_no_leito', 'Troca de fralda': 'troca_de_fralda', Dentes: 'dentes' }],
    ['evacuacao', 'opcao', { Normal: 'normal', Mole: 'mole', Dura: 'dura', 'Não evacuou': 'nao_evacuou' }],
    ['sono', 'opcao', { Bem: 'bem', Acordou: 'acordou', Mal: 'mal', Cochilo: 'cochilo' }],
    ['diario', 'como_passou', { Bem: 'bem', Normal: 'normal', Mal: 'mal' }],
    ['ocorrencia', 'ocorrencia', { Queda: 'queda', Vômito: 'vomito', Dor: 'dor', Febre: 'febre', Outra: 'outra' }],
  ];
  const REFEICOES = {
    Café: 'cafe',
    'Lanche da manhã': 'lanche_manha',
    Almoço: 'almoco',
    'Lanche da tarde': 'lanche_tarde',
    Jantar: 'jantar',
    Ceia: 'ceia',
  };
  const MEDIDAS = { Pressão: 'pressao', Glicemia: 'glicemia', Temperatura: 'temperatura', Saturação: 'saturacao', Peso: 'peso' };

  it.each(ROTULOS)('%s: cada opção lida em %s grava o valor dela', async (tipo, campo, rotulos) => {
    expect(Object.values(rotulos).sort()).toEqual([...(opcoesDoYaml(tipo).find((o) => o.campo === campo)?.valores ?? [])].sort());
    const tela = await abrir(tipo);
    expect(rn.screen.getAllByRole('radio')).toHaveLength(Object.keys(rotulos).length);
    for (const [rotulo, valor] of Object.entries(rotulos)) {
      await fireEvent.press(rn.screen.getByRole('radio', { name: rotulo }));
      expect(tela.valores()[campo]).toBe(valor);
    }
  });

  it.each([
    ['refeicao', 'refeicao', 'Qual refeição', REFEICOES],
    ['sinal_vital', 'medida', 'Qual sinal', MEDIDAS],
  ] as const)('%s: cada opção do seletor de %s grava o valor dela', async (tipo, campo, seletor, rotulos) => {
    expect(Object.values(rotulos).sort()).toEqual([...(opcoesDoYaml(tipo).find((o) => o.campo === campo)?.valores ?? [])].sort());
    const tela = await abrir(tipo);
    for (const [rotulo, valor] of Object.entries(rotulos)) {
      await escolher(seletor, rotulo);
      expect(tela.valores()[campo]).toBe(valor);
    }
  });

  it('refeição respondida na tela vira os dados do contrato', async () => {
    const tela = await abrir('refeicao');
    await escolher('Qual refeição', 'Almoço');
    await fireEvent.press(rn.screen.getByRole('radio', { name: 'Metade' }));
    expect(FORMULARIOS.refeicao.montar(tela.valores())).toEqual({ dados: { refeicao: 'almoco', comeu: 'metade' } });
  });

  it('líquido digitado na tela vira ml inteiro', async () => {
    const tela = await abrir('liquido');
    await fireEvent.changeText(rn.screen.getByLabelText('Quantidade em ml'), '250');
    expect(FORMULARIOS.liquido.montar(tela.valores())).toEqual({ dados: { ml: 250 } });
  });

  it('pressão digitada na tela: cada número vai para o seu campo', async () => {
    const tela = await abrir('sinal_vital');
    await escolher('Qual sinal', 'Pressão');
    await fireEvent.changeText(rn.screen.getByLabelText('Sistólica em mmHg'), '130');
    await fireEvent.changeText(rn.screen.getByLabelText('Diastólica em mmHg'), '80');
    expect(FORMULARIOS.sinal_vital.montar(tela.valores())).toEqual({
      dados: { medida: 'pressao', sistolica: 130, diastolica: 80 },
    });

    // Ir a outra medida e voltar não traz o número antigo.
    await escolher('Qual sinal', 'Glicemia');
    await escolher('Qual sinal', 'Pressão');
    expect(Object.keys(erroDe(FORMULARIOS.sinal_vital.montar(tela.valores()))).sort()).toEqual(['diastolica', 'sistolica']);
  });

  it.each([
    ['Glicemia', 'glicemia', 'mg/dL', '110', '110'],
    ['Temperatura', 'temperatura', '°C', '36,5', '36.5'],
    ['Saturação', 'saturacao', '%', '97', '97'],
    ['Peso', 'peso', 'kg', '62,35', '62.35'],
  ])('%s: a unidade está no nome do campo, e o valor digitado chega inteiro', async (rotulo, medida, unidade, digitado, valor) => {
    const tela = await abrir('sinal_vital');
    await escolher('Qual sinal', rotulo);
    await fireEvent.changeText(rn.screen.getByLabelText(`Valor medido em ${unidade}`), digitado);
    expect(FORMULARIOS.sinal_vital.montar(tela.valores())).toEqual({ dados: { medida, valor } });
  });

  it('todos os tipos: sem resposta, montar devolve erro no campo certo', () => {
    const semResposta: Record<TipoDeCuidado, { valores: Valores; campos: string[] }> = {
      refeicao: { valores: FORMULARIOS.refeicao.vazio, campos: ['comeu', 'refeicao'] },
      diario: { valores: FORMULARIOS.diario.vazio, campos: ['como_passou'] },
      liquido: { valores: { ml: '' }, campos: ['ml'] },
      sinal_vital: { valores: FORMULARIOS.sinal_vital.vazio, campos: ['medida'] },
      higiene: { valores: FORMULARIOS.higiene.vazio, campos: ['opcao'] },
      evacuacao: { valores: FORMULARIOS.evacuacao.vazio, campos: ['opcao'] },
      sono: { valores: FORMULARIOS.sono.vazio, campos: ['opcao'] },
      ocorrencia: { valores: FORMULARIOS.ocorrencia.vazio, campos: ['ocorrencia'] },
    };
    for (const tipo of ORDEM_DOS_TIPOS) {
      const { valores, campos } = semResposta[tipo];
      const erros = erroDe(FORMULARIOS[tipo].montar(valores));
      expect(Object.keys(erros).sort()).toEqual([...campos].sort());
      for (const mensagem of Object.values(erros)) expect(mensagem.length).toBeGreaterThan(0);
    }
  });

  it('liquido: 1 e 5000 passam, 0 e 5001 voltam erro, e fração não entra', () => {
    expect(FORMULARIOS.liquido.montar({ ml: '1' })).toEqual({ dados: { ml: 1 } });
    expect(FORMULARIOS.liquido.montar({ ml: '5000' })).toEqual({ dados: { ml: 5000 } });
    expect(Object.keys(erroDe(FORMULARIOS.liquido.montar({ ml: '0' })))).toEqual(['ml']);
    expect(Object.keys(erroDe(FORMULARIOS.liquido.montar({ ml: '5001' })))).toEqual(['ml']);
    expect(Object.keys(erroDe(FORMULARIOS.liquido.montar({ ml: '200,5' })))).toEqual(['ml']);
  });

  it('pressão: sistólica e diastólica de 1 a 400 passam, e fora disso volta erro no campo', () => {
    const ok = FORMULARIOS.sinal_vital.montar({ medida: 'pressao', sistolica: '1', diastolica: '400' });
    expect(ok).toEqual({ dados: { medida: 'pressao', sistolica: 1, diastolica: 400 } });
    expect(Object.keys(erroDe(FORMULARIOS.sinal_vital.montar({ medida: 'pressao', sistolica: '0', diastolica: '80' })))).toEqual([
      'sistolica',
    ]);
    expect(Object.keys(erroDe(FORMULARIOS.sinal_vital.montar({ medida: 'pressao', sistolica: '130', diastolica: '401' })))).toEqual([
      'diastolica',
    ]);
  });

  it('medida decimal: valor é texto canônico, com até nove dígitos e maior que zero', () => {
    expect(FORMULARIOS.sinal_vital.montar({ medida: 'temperatura', valor: '0.001' })).toEqual({
      dados: { medida: 'temperatura', valor: '0.001' },
    });
    expect(FORMULARIOS.sinal_vital.montar({ medida: 'temperatura', valor: '999999999' })).toEqual({
      dados: { medida: 'temperatura', valor: '999999999' },
    });
    expect(FORMULARIOS.sinal_vital.montar({ medida: 'temperatura', valor: '36,5' })).toEqual({
      dados: { medida: 'temperatura', valor: '36.5' },
    });
    expect(Object.keys(erroDe(FORMULARIOS.sinal_vital.montar({ medida: 'temperatura', valor: '0' })))).toEqual(['valor']);
    expect(Object.keys(erroDe(FORMULARIOS.sinal_vital.montar({ medida: 'temperatura', valor: '1000000000' })))).toEqual([
      'valor',
    ]);
  });

  it('nascimento: nenhum rádio vem escolhido, sinal vital nasce sem valor e líquido nasce com 200 ml', () => {
    expect(FORMULARIOS.liquido.vazio.ml).toBe('200');
    expect(FORMULARIOS.sinal_vital.vazio.medida).toBeNull();
    expect(FORMULARIOS.sinal_vital.vazio.valor).toBeNull();
    expect(FORMULARIOS.higiene.vazio.opcao).toBeNull();
    expect(FORMULARIOS.refeicao.vazio.comeu).toBeNull();
  });

  it('radio sem escolha: nenhum item nasce marcado', async () => {
    await render(<Caso tipo="sono" />);
    expect(rn.screen.queryByRole('radio', { checked: true })).toBeNull();
  });

  it('erro que chega do servidor aparece no campo', async () => {
    await render(<Caso tipo="liquido" erros={{ ml: 'Digite de 1 a 5000 ml.' }} />);
    expect(rn.screen.getByText('Digite de 1 a 5000 ml.')).toBeTruthy();
  });

  it('trocar a medida limpa o valor medido', async () => {
    const aoMudar = jest.fn();
    await render(<Caso tipo="sinal_vital" inicial={{ medida: 'temperatura', valor: '36.5' }} aoMudar={aoMudar} />);
    await fireEvent.press(rn.screen.getByRole('combobox', { name: 'Qual sinal' }));
    await fireEvent.press(rn.screen.getByRole('option', { name: 'Glicemia' }));
    const ultimo = aoMudar.mock.lastCall?.[0] as Valores;
    expect(ultimo.medida).toBe('glicemia');
    expect(ultimo.valor || '').toBe('');
  });

  it('pressão: mostra os dois campos em mmHg e o exemplo é 130 por 80', async () => {
    await render(<Caso tipo="sinal_vital" inicial={{ medida: 'pressao', sistolica: null, diastolica: null }} />);
    expect(rn.screen.getByLabelText('Sistólica em mmHg')).toBeTruthy();
    expect(rn.screen.getByLabelText('Diastólica em mmHg')).toBeTruthy();
    expect(rn.screen.getByText(/130 por 80/)).toBeTruthy();
    expect(rn.screen.queryByText(/13 por 8/)).toBeNull();
  });

  it.each(TIPOS_DO_CONTRATO as TipoDeCuidado[])('%s: todo campo que pode ter erro recebe foco', async (tipo) => {
    const casos: Valores[] =
      tipo === 'sinal_vital' ? [{}, { medida: 'pressao' }, { medida: 'peso' }] : [tipo === 'liquido' ? { ml: '' } : {}];
    for (const inicial of casos) {
      const alvos = new Map<string, { focus(): void }>();
      const alvo: CamposProps['alvo'] = (campo) => (elemento) => {
        if (elemento) alvos.set(campo, elemento);
      };
      await render(<Caso tipo={tipo} inicial={inicial} alvo={alvo} />);
      const comErro = Object.keys(erroDe(FORMULARIOS[tipo].montar({ ...FORMULARIOS[tipo].vazio, ...inicial })));
      for (const campo of comErro) expect([campo, typeof alvos.get(campo)?.focus]).toEqual([campo, 'function']);
      await rn.cleanup();
    }
  });

  it('ordem: a grade segue o protótipo', () => {
    expect(ORDEM_DOS_TIPOS.map((tipo) => FORMULARIOS[tipo].rotulo)).toEqual([
      'Refeição',
      'Líquido',
      'Sinal vital',
      'Higiene',
      'Evacuação',
      'Sono',
      'Diário',
      'Ocorrência',
    ]);
  });

  it.each(['sistolica', 'diastolica'])('pressão: %s aceita de 1 a 400', (campo) => {
    const montar = (valor: string) =>
      FORMULARIOS.sinal_vital.montar({ medida: 'pressao', sistolica: '130', diastolica: '80', [campo]: valor });
    for (const dentro of ['1', '400']) expect(montar(dentro)).toHaveProperty('dados');
    for (const fora of ['0', '401']) expect(Object.keys(erroDe(montar(fora)))).toEqual([campo]);
  });

  it('líquido: o botão de mais soma 50 ml', async () => {
    const tela = await abrir('liquido');
    await fireEvent.press(rn.screen.getByRole('button', { name: 'Aumentar Quantidade em ml' }));
    expect(tela.valores().ml).toBe('250');
  });

  it('trocar a medida limpa também o texto que o app não conseguiu ler', async () => {
    await abrir('sinal_vital');
    await escolher('Qual sinal', 'Peso');
    await fireEvent.changeText(rn.screen.getByLabelText('Valor medido em kg'), '1,500');
    await escolher('Qual sinal', 'Glicemia');
    expect(rn.screen.getByLabelText('Valor medido em mg/dL')).toHaveProp('value', '');
  });

  it('refeicaoDaHora: hora impossível é erro de programação', () => {
    for (const hora of ['24:00', '99:99', '12:60', '8:00']) expect(() => refeicaoDaHora(hora)).toThrow(RangeError);
  });

  it('refeicaoDaHora: cada fronteira cai na refeição certa', () => {
    const casos: [string, string][] = [
      ['00:00', 'ceia'],
      ['04:59', 'ceia'],
      ['05:00', 'cafe'],
      ['09:59', 'cafe'],
      ['10:00', 'lanche_manha'],
      ['11:59', 'lanche_manha'],
      ['12:00', 'almoco'],
      ['14:59', 'almoco'],
      ['15:00', 'lanche_tarde'],
      ['17:59', 'lanche_tarde'],
      ['18:00', 'jantar'],
      ['21:59', 'jantar'],
      ['22:00', 'ceia'],
      ['23:59', 'ceia'],
    ];
    for (const [hora, refeicao] of casos) {
      expect([hora, refeicaoDaHora(hora)]).toEqual([hora, refeicao]);
    }
  });
});
