import * as rn from '@testing-library/react-native';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { AppState } from 'react-native';
import { FalhaDaApi, SemRede } from '../api/cliente';
import RotaDoCadastro from '../app/remedios/[remedio]/cadastro';
import RotaDaFicha from '../app/remedios/[remedio]/index';
import { ProvedorDeRecado } from '../componentes/Recado';
import { trocasDe } from './Historico';

const mockRoteador = { dismissTo: jest.fn(), push: jest.fn() };
const mockPedir = jest.fn();
const mockPaciente = { id: 'pac/1', papel: 'responsavel', fuso: 'America/Sao_Paulo' };
const mockFocar = jest.fn();
let mockParametros: { remedio: string | string[] };
let mockFocos: (() => unknown)[];

jest.mock('expo-router', () => {
  const { useEffect } = jest.requireActual('react');
  return {
    useRouter: () => mockRoteador,
    useLocalSearchParams: () => mockParametros,
    usePathname: () => '/remedios/rem',
    useFocusEffect: (efeito: () => undefined | (() => void)) =>
      useEffect(() => {
        mockFocos.push(efeito);
        return efeito();
      }, [efeito]),
  };
});
jest.mock('../api/cliente', () => ({
  ...jest.requireActual('../api/cliente'),
  pedir: (...args: unknown[]) => mockPedir(...args),
  usarPaciente: () => mockPaciente,
}));
jest.mock('../componentes/foco', () => ({
  ...jest.requireActual('../componentes/foco'),
  focarTrecho: (...args: unknown[]) => mockFocar(...args),
}));
jest.mock('react-native/Libraries/Utilities/useColorScheme', () => ({ __esModule: true, default: () => 'light' }));
jest.mock('@react-native-async-storage/async-storage', () => ({
  __esModule: true,
  default: { getItem: jest.fn(async () => null), setItem: jest.fn(async () => undefined) },
}));

const ANA = { id: 'ana', nome: 'Ana' };
const CONTEXTO = { unidade: 'comprimido', fuso: 'America/Sao_Paulo', hoje: '2026-12-22' } as const;
const fixa = {
  id: 'pre/1',
  remedio_id: 'rem/1',
  serie_id: 's1',
  tipo: 'fixa',
  quantidade: '1',
  horarios: ['08:00', '20:00'],
  horarios_primeiro_dia: null as string[] | null,
  dias_semana: [0, 1, 2, 3, 4, 5, 6],
  inicio: '2026-12-01',
  fim: null as string | null,
  encerrada_em: null as string | null,
  substituida_por: null as string | null,
  intervalo_minimo_min: null as number | null,
  maximo_dia: null as number | null,
  orientacao: '',
  referencia_dia: null as string | null,
  tem_anterior: true,
  autor: ANA,
};
const losartana = {
  id: 'rem/1',
  nome: 'Losartana 50 mg',
  unidade: 'comprimido',
  via: 'oral',
  rendimento: '30',
  validade_aberto_dias: null as number | null,
  exige_receita: true,
  prazo_aviso_dias: 20,
  saldo_minimo_doses: null,
  saldo: '12',
  dias_restantes: 6 as number | null,
  doses_restantes: null as number | null,
  baixo: true,
  doses_a_conferir: [] as object[],
  saldo_se_a_mais: '12',
  prescricoes: [fixa] as object[],
  embalagem_aberta: null as object | null,
  ultimo_local: null as object | null,
};
const variavel = {
  ...fixa,
  tipo: 'variavel',
  quantidade: null,
  horarios: ['08:00'],
  orientacao: 'Medir a glicemia antes. Aplicar conforme a tabela.',
  referencia_dia: '20',
};
const troca = {
  id: 'alt1',
  autor: ANA,
  criada_em: '2026-12-18T18:20:00Z',
  motivo: 'O médico reduziu.',
  item_tipo: 'prescricao',
  item_id: 'pre/1',
  valor_antigo: { quantidade: '2', horarios: ['08:00', '20:00'], id: 'pre/0' } as object | null,
  valor_novo: { quantidade: '1', horarios: ['08:00', '20:00'], id: 'pre/1' } as object,
};

let ficha: () => Promise<object>;
let alteracoes: () => Promise<{ itens: object[] }>;
let movimentos: (rota: string) => Promise<{ itens: object[]; proximo_cursor: string | null }>;
let voltar: jest.Mock;
let cliente: QueryClient;

beforeEach(() => {
  jest.useFakeTimers({ now: new Date('2026-12-22T15:00:00Z') });
  cliente = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
  mockPaciente.papel = 'responsavel';
  mockParametros = { remedio: 'rem/1' };
  mockFocos = [];
  mockRoteador.dismissTo.mockReset();
  mockRoteador.push.mockReset();
  mockFocar.mockReset();
  ficha = async () => losartana;
  alteracoes = async () => ({ itens: [troca] });
  movimentos = async () => ({ itens: [], proximo_cursor: null });
  voltar = jest.fn(async () => ({ inicio: '2026-12-23' }));
  mockPedir.mockReset().mockImplementation((metodo: string, rota: string, corpo: object) => {
    if (metodo !== 'GET') return voltar(rota, corpo);
    if (rota === '/api/pacientes/pac%2F1') return Promise.resolve({ alergias: '' });
    if (rota.includes('/movimentos')) return movimentos(rota);
    if (rota.includes('/doses')) return Promise.resolve({ doses: [] });
    return rota.endsWith('/alteracoes') ? alteracoes() : ficha();
  });
});
afterEach(async () => {
  await rn.cleanup();
  cliente.clear();
  jest.useRealTimers();
});

const TOQUE = { stopPropagation: () => undefined, preventDefault: () => undefined, nativeEvent: {} };
const passar = (ms = 10) => rn.act(async () => void (await jest.advanceTimersByTimeAsync(ms)));

async function abrir(dados: Partial<typeof losartana> = {}, Rota = RotaDaFicha) {
  if (Object.keys(dados).length > 0) ficha = async () => ({ ...losartana, ...dados });
  await rn.render(
    <QueryClientProvider client={cliente}>
      <ProvedorDeRecado>
        <Rota />
      </ProvedorDeRecado>
    </QueryClientProvider>,
  );
  await passar();
  await passar();
}
const dentro = (id: string) => rn.within(rn.screen.getByTestId(id));
const botao = (nome: string | RegExp) => rn.screen.getByRole('button', { name: nome });
const tocar = async (nome: string | RegExp) => {
  await rn.fireEvent.press(botao(nome));
  await passar();
};
const comMovimentos = async (dados?: Partial<typeof losartana>) => {
  await abrir(dados);
  await tocar(/^Entradas e saídas/);
};
const comHistorico = async (dados?: Partial<typeof losartana>) => {
  await abrir(dados);
  await tocar(/^Histórico de alterações/);
};
const leituras = () => mockPedir.mock.calls.filter(([metodo, rota]) => metodo === 'GET' && rota.includes('/remedios/') && !/\/(alteracoes|movimentos)/.test(rota)).length;

describe('primeira dobra', () => {
  it('saldo, prazo e horários só aparecem com o dado, antes dos outros blocos', async () => {
    let soltar: (dados: object) => void = () => undefined;
    ficha = () => new Promise((resolver) => (soltar = resolver));
    await abrir();
    expect(rn.screen.queryByTestId('remedio-ficha-saldo')).toBeNull();
    await rn.act(async () => soltar(losartana));
    await passar();
    expect(dentro('remedio-ficha-saldo').getByText('Saldo de 12 comprimidos')).toBeTruthy();
    expect(dentro('remedio-ficha-prazo').getByText('6')).toBeTruthy();
    expect(dentro('remedio-ficha-horarios').getByText('8h e 20h')).toBeTruthy();
    const arvore = JSON.stringify(rn.screen.toJSON());
    expect(arvore.indexOf('remedio-ficha-horarios')).toBeLessThan(arvore.indexOf('O que você quer fazer?'));
    expect(arvore.indexOf('O que você quer fazer?')).toBeLessThan(arvore.indexOf('remedio-ficha-prescricoes'));
  });

  it.each([
    ['Chegou remédio', 'estoque?modo=entrada'],
    ['Contar o que tem', 'estoque?modo=contagem'],
    ['Mudar dose ou horário', 'prescricao?prescricao=pre%2F1'],
    ['Corrigir nome ou dados', 'cadastro'],
    ['Editar nome ou dados', 'cadastro'],
  ])('%s leva à tela da tarefa', async (nome, caminho) => {
    await abrir();
    await tocar(nome);
    expect(mockRoteador.push.mock.calls).toEqual([[`/remedios/rem%2F1/${caminho}`]]);
  });

  it('a ficha não tem ação fixa no rodapé', async () => {
    await abrir();
    expect(rn.screen.queryByTestId('rodape')).toBeNull();
  });

  it('entradas e histórico nascem recolhidos; dose para conferir e orientação, não', async () => {
    await abrir({ prescricoes: [variavel], doses_a_conferir: [{ registro_id: 'r', prescricao_id: 'pre/1', prevista_para: '2026-12-22T11:00:00Z' }] });
    expect(rn.screen.getByTestId('remedio-ficha-conferir')).toBeTruthy();
    expect(dentro('remedio-ficha-orientacao').getByText(variavel.orientacao)).toBeTruthy();
    for (const nome of [/^Entradas e saídas/, /^Histórico de alterações/]) {
      expect(botao(nome).props['aria-expanded'] ?? botao(nome).props.accessibilityState?.expanded).toBe(false);
      await tocar(nome);
      expect(botao(nome).props['aria-expanded'] ?? botao(nome).props.accessibilityState?.expanded).toBe(true);
    }
    expect(rn.screen.getByTestId('remedio-ficha-alteracao')).toBeTruthy();
    await tocar(/^Histórico de alterações/);
    expect(rn.screen.queryByTestId('remedio-ficha-alteracao')).toBeNull();
  });

  it('saldo negativo pede a contagem', async () => {
    await abrir({ saldo: '-3', dias_restantes: 0 });
    expect(rn.screen.getByText('Saldo negativo de 3 comprimidos. Conte o que tem.')).toBeTruthy();
  });

  it('só se necessário conta em doses e mostra os limites', async () => {
    const prescricao = { ...fixa, tipo: 'se_necessario', horarios: [], intervalo_minimo_min: 390, maximo_dia: 4 };
    await abrir({ dias_restantes: null, doses_restantes: 9, prescricoes: [prescricao] });
    expect(dentro('remedio-ficha-prazo').getByText('doses')).toBeTruthy();
    expect(dentro('remedio-ficha-horarios').getByText('Só se necessário')).toBeTruthy();
    expect(rn.screen.getByLabelText('Intervalo mínimo: 6 horas e 30 minutos')).toBeTruthy();
    expect(rn.screen.getByLabelText('Máximo por dia: 4 doses')).toBeTruthy();
  });

  it('sem prescrição, a ação cadastra uma', async () => {
    await abrir({ prescricoes: [] });
    expect(dentro('remedio-ficha-horarios').getByText('Nenhuma dose em vigor')).toBeTruthy();
    await tocar('Cadastrar dose e horários');
    expect(mockRoteador.push).toHaveBeenCalledWith('/remedios/rem%2F1/prescricao?modo=nova');
  });

  it('no dia do início, avisa que os horários de hoje são outros', async () => {
    await abrir({ prescricoes: [{ ...fixa, inicio: '2026-12-22', horarios_primeiro_dia: [] }] });
    expect(dentro('remedio-ficha-horarios').getByText('Hoje, sem dose. Depois, 8h e 20h')).toBeTruthy();
    expect(rn.screen.getByLabelText('Só em 22 de dezembro: sem dose')).toBeTruthy();
  });
});

describe('dose para conferir', () => {
  const aConferir = [{ registro_id: 'd2', prescricao_id: 'pre/1', prevista_para: '2026-12-22T11:00:00Z' }];

  it('ao lado do saldo, diz quanto ele muda e abre a resposta', async () => {
    await abrir({ doses_a_conferir: aConferir, saldo_se_a_mais: '11' });
    const aviso = dentro('remedio-ficha-conferir');
    expect(aviso.getByText('1 dose para conferir')).toBeTruthy();
    expect(aviso.getByText('Há mais de um registro da mesma dose. Se foi dose a mais, o saldo passa a ser de 11 comprimidos.')).toBeTruthy();
    await tocar('Conferir');
    expect(mockPedir).toHaveBeenCalledWith('GET', '/api/pacientes/pac%2F1/doses?dia=2026-12-22');
  });

  it('com duas, o saldo é o de todas serem dose a mais', async () => {
    await abrir({ doses_a_conferir: [...aConferir, { ...aConferir[0], registro_id: 'd3' }], saldo_se_a_mais: '10' });
    expect(rn.screen.getByText('2 doses para conferir')).toBeTruthy();
    expect(rn.screen.getByText(/Se todas foram dose a mais, o saldo passa a ser de 10 comprimidos\./)).toBeTruthy();
  });

  it('contada depois, a dose não muda o saldo; abaixo de zero, o sinal aparece', async () => {
    await abrir({ doses_a_conferir: aConferir });
    expect(rn.screen.getByText(/O estoque foi contado depois, e o saldo não muda/)).toBeTruthy();
    await rn.cleanup();
    cliente.clear();
    await abrir({ saldo: '0', doses_a_conferir: aConferir, saldo_se_a_mais: '-1' });
    expect(rn.screen.getByText(/passa a ser de \u22121 comprimido\./)).toBeTruthy();
  });

  it('sem conflito aberto, não há aviso', async () => {
    await abrir();
    expect(rn.screen.queryByTestId('remedio-ficha-conferir')).toBeNull();
  });
});

describe('entradas e saídas', () => {
  const movimento = (id: string, mais: object = {}) => ({
    id,
    motivo: 'dose',
    quantidade: '-1',
    saldo: '5',
    dose_a_mais: false,
    ocorrido_em: '2026-12-22T11:05:00Z',
    autor: ANA,
    ...mais,
  });

  it('cada linha diz o que foi, quem fez, a hora e o saldo depois', async () => {
    movimentos = async () => ({
      itens: [
        movimento('m5', { dose_a_mais: true }),
        movimento('m4', { saldo: '-2.5' }),
        movimento('m3', { motivo: 'contagem', quantidade: '7', saldo: '7' }),
        movimento('m2', { motivo: 'devolucao', quantidade: '0.5', saldo: '30.5' }),
        movimento('m1', { motivo: 'entrada', quantidade: '30', saldo: '30' }),
      ],
      proximo_cursor: null,
    });
    await comMovimentos();
    const linhas = rn.screen.getAllByTestId('movimento').map((linha) => rn.within(linha).getAllByText(/./).map((texto) => texto.props.children));
    expect(linhas).toEqual([
      ['Dose a mais', 'Ana, 22 de dezembro, às 8h05', '\u22121 comprimido', 'Saldo: 5 comprimidos'],
      ['Dose dada', 'Ana, 22 de dezembro, às 8h05', '\u22121 comprimido', 'Saldo: \u22122,5 comprimidos'],
      ['Contagem', 'Ana, 22 de dezembro, às 8h05', '7 comprimidos'],
      ['Dose marcada como errada, voltou ao estoque', 'Ana, 22 de dezembro, às 8h05', '+0,5 comprimido', 'Saldo: 30,5 comprimidos'],
      ['Entrada', 'Ana, 22 de dezembro, às 8h05', '+30 comprimidos', 'Saldo: 30 comprimidos'],
    ]);
    expect(rn.screen.queryByTestId('movimentos-ver-mais')).toBeNull();
  });

  it('mostra cinco, depois a página, depois a página seguinte, com o foco na primeira linha nova', async () => {
    const pagina = (de: number, ate: number) => Array.from({ length: ate - de }, (_, i) => movimento(`m${de + i}`));
    movimentos = async (rota) =>
      rota.includes('cursor=c2') ? { itens: pagina(8, 10), proximo_cursor: null } : { itens: pagina(0, 8), proximo_cursor: 'c2' };
    await comMovimentos();
    const linhas = () => rn.screen.getAllByTestId('movimento').length;
    expect(linhas()).toBe(5);
    await tocar('Ver mais em Entradas e saídas');
    expect(linhas()).toBe(8);
    expect(mockFocar).toHaveBeenCalledTimes(1);
    await tocar('Ver mais em Entradas e saídas');
    await passar();
    expect(linhas()).toBe(10);
    expect(mockFocar).toHaveBeenCalledTimes(2);
    expect(rn.screen.queryByTestId('movimentos-ver-mais')).toBeNull();
  });
});

describe('dia do início', () => {
  const primeiro = { ...fixa, inicio: '2026-12-22', horarios_primeiro_dia: ['20:00'] };

  it('fora dos dias da prescrição, não anuncia horário para hoje', async () => {
    // 22 de dezembro de 2026 é terça, e o servidor preenche o campo assim mesmo.
    await abrir({ prescricoes: [{ ...primeiro, dias_semana: [1, 3] }] });
    expect(dentro('remedio-ficha-horarios').getByText('8h e 20h, segunda e quarta')).toBeTruthy();
    expect(rn.screen.queryByText(/^Hoje/)).toBeNull();
    expect(rn.screen.queryByLabelText(/^Só em/)).toBeNull();
  });

  it('num dos dias da prescrição, anuncia o que falta hoje', async () => {
    await abrir({ prescricoes: [{ ...primeiro, dias_semana: [2, 3] }] });
    expect(dentro('remedio-ficha-horarios').getByText('Hoje, 20h. Depois, 8h e 20h, terça e quarta')).toBeTruthy();
    expect(rn.screen.getByLabelText('Só em 22 de dezembro: 20h')).toBeTruthy();
  });

  it('com os mesmos horários, não repete a linha', async () => {
    await abrir({ prescricoes: [{ ...primeiro, horarios_primeiro_dia: ['08:00', '20:00'] }] });
    expect(dentro('remedio-ficha-horarios').getByText('8h e 20h')).toBeTruthy();
    expect(rn.screen.queryByLabelText(/^Só em/)).toBeNull();
  });
});

describe('prescricao', () => {
  const antiga = { ...fixa, fim: '2026-12-22', substituida_por: 'pre/2' };
  const nova = { ...fixa, id: 'pre/2', quantidade: '2', inicio: '2026-12-23' };

  it('a trocada diz até quando vale, a de amanhã diz quando começa, e só ela pode mudar', async () => {
    await abrir({ prescricoes: [antiga, nova] });
    expect(rn.screen.getByText('Trocada. Vale até 22 de dezembro')).toBeTruthy();
    expect(rn.screen.getByText('Começa em 23 de dezembro')).toBeTruthy();
    await tocar('Mudar dose ou horário');
    expect(mockRoteador.push).toHaveBeenCalledWith('/remedios/rem%2F1/prescricao?prescricao=pre%2F2');
  });

  it('com duas que podem mudar, pergunta qual', async () => {
    await abrir({ prescricoes: [fixa, { ...nova, inicio: '2026-12-02', horarios: ['14:00'], dias_semana: [3, 1] }] });
    await tocar('Mudar dose ou horário');
    expect(mockRoteador.push).not.toHaveBeenCalled();
    await tocar('2 comprimidos, 14h, segunda e quarta');
    expect(mockRoteador.push).toHaveBeenCalledWith('/remedios/rem%2F1/prescricao?prescricao=pre%2F2');
  });

  it('hoje é o dia no fuso do paciente', async () => {
    // Já é dia 23 em UTC, e ainda dia 22 em São Paulo.
    jest.setSystemTime(new Date('2026-12-23T01:00:00Z'));
    await abrir({ prescricoes: [nova] });
    expect(rn.screen.getByText('Começa em 23 de dezembro')).toBeTruthy();
  });
});

describe('historico', () => {
  it('mostra autor, hora no fuso do paciente, motivo, valor antigo e valor novo', async () => {
    await comHistorico();
    const item = dentro('remedio-ficha-alteracao');
    for (const texto of ['Ana', '18 de dezembro, às 15h20', 'Motivo: O médico reduziu.', 'Dose', 'era 2 comprimidos', 'agora 1 comprimido']) {
      expect(item.getByText(texto)).toBeTruthy();
    }
    expect(item.queryByText('Horários')).toBeNull();
  });

  it('no cadastro, não mostra o motivo interno', async () => {
    alteracoes = async () => ({ itens: [{ ...troca, item_tipo: 'remedio', motivo: 'cadastro', valor_antigo: null }] });
    await comHistorico();
    expect(rn.screen.getByText('Remédio cadastrado')).toBeTruthy();
    expect(rn.screen.queryByText(/Motivo: /)).toBeNull();
  });

  it('campo desconhecido e valor fora da forma aparecem sem o dado cru', () => {
    const trocas = trocasDe(
      { constructor: 1, serie_id: 'a', horarios: ['08:00'], horarios_primeiro_dia: null, inicio: '2026-12-01' },
      { constructor: { x: 1 }, serie_id: 'b', horarios: { x: 1 }, horarios_primeiro_dia: [['08:00']], inicio: '2026-13-45' },
      CONTEXTO,
    );
    expect(trocas).toEqual([
      { campo: 'horarios', rotulo: 'Horários', valores: { era: '8h', agora: 'um valor que o app não sabe mostrar' } },
      {
        campo: 'horarios_primeiro_dia',
        rotulo: 'Horários do primeiro dia',
        valores: { era: 'iguais aos outros dias', agora: 'um valor que o app não sabe mostrar' },
      },
      { campo: 'inicio', rotulo: 'Desde', valores: { era: '1 de dezembro', agora: 'um valor que o app não sabe mostrar' } },
      { campo: 'outro', rotulo: 'Outro dado alterado' },
    ]);
  });

  it('cada lado usa a unidade que traz', () => {
    const [, rendimento] = trocasDe({ unidade: 'gota', rendimento: '400' }, { unidade: 'ml', rendimento: '20' }, CONTEXTO);
    expect(rendimento.valores).toEqual({ era: '400 gotas', agora: '20 ml' });
  });

  it('mostra dez, e Ver mais traz o resto com o foco no primeiro novo', async () => {
    alteracoes = async () => ({ itens: Array.from({ length: 31 }, (_, i) => ({ ...troca, id: `alt${i}` })) });
    await comHistorico();
    expect(rn.screen.getAllByTestId('remedio-ficha-alteracao')).toHaveLength(10);
    expect(mockFocar).not.toHaveBeenCalled();
    await tocar(/^Ver mais/);
    expect(rn.screen.getAllByTestId('remedio-ficha-alteracao')).toHaveLength(31);
    expect(mockFocar).toHaveBeenCalledTimes(1);
  });

  it('a falha do histórico não derruba a ficha', async () => {
    alteracoes = async () => {
      throw new FalhaDaApi(500, 'erro_interno');
    };
    await comHistorico();
    expect(rn.screen.getByText('Não deu para carregar')).toBeTruthy();
    expect(rn.screen.getByTestId('remedio-ficha-saldo')).toBeTruthy();
  });
});

describe('voltar', () => {
  const VOLTAR = 'Voltar à dose e horários de antes';
  const preencher = async () => {
    await tocar(VOLTAR);
    await rn.fireEvent.changeText(rn.screen.getByTestId('remedio-ficha-volta-motivo'), ' Remédio errado ');
  };
  const enviar = async () => {
    await rn.fireEvent.press(rn.screen.getByTestId('remedio-ficha-volta-enviar'));
    await passar();
  };
  const folhaAberta = () => rn.screen.queryByTestId('remedio-ficha-volta-enviar') !== null;

  it('a cuidadora vê a mesma ficha, sem a volta', async () => {
    mockPaciente.papel = 'cuidadora';
    await comHistorico();
    expect(rn.screen.queryByRole('button', { name: VOLTAR })).toBeNull();
    expect(botao('Mudar dose ou horário')).toBeTruthy();
    expect(botao('Corrigir nome ou dados')).toBeTruthy();
    expect(rn.screen.getByTestId('remedio-ficha-alteracao')).toBeTruthy();
  });

  it('não aparece sem prescrição anterior nem na que já foi trocada', async () => {
    await abrir({ prescricoes: [{ ...fixa, tem_anterior: false }, { ...fixa, id: 'pre/2', substituida_por: 'x' }] });
    expect(rn.screen.queryByTestId('remedio-ficha-voltar')).toBeNull();
  });

  it('exige o motivo, mostra o que muda e envia uma vez', async () => {
    await abrir();
    await tocar(VOLTAR);
    // O que ainda não aconteceu não pode dizer `agora`.
    expect(rn.screen.getByText('atual 1 comprimido')).toBeTruthy();
    expect(rn.screen.getAllByText('volta para 2 comprimidos')).toHaveLength(1);
    await enviar();
    expect(rn.screen.getByText('Escreva o motivo da volta.')).toBeTruthy();
    expect(voltar).not.toHaveBeenCalled();
    await preencher();
    const antes = leituras();
    const confirmar = rn.screen.getByTestId('remedio-ficha-volta-enviar');
    await rn.act(async () => {
      // O fireEvent espera o primeiro toque terminar, e aqui os dois chegam juntos.
      confirmar.props.onClick(TOQUE);
      confirmar.props.onClick(TOQUE);
    });
    await passar();
    expect(voltar.mock.calls).toEqual([
      ['/api/pacientes/pac%2F1/prescricoes/pre%2F1/voltar', { id: expect.any(String), motivo: 'Remédio errado' }],
    ]);
    expect(folhaAberta()).toBe(false);
    expect(rn.screen.getByText('A dose e os horários de antes valem a partir de amanhã')).toBeTruthy();
    expect(leituras()).toBeGreaterThan(antes);
  });

  it('o dia vem da resposta: a volta gravada ontem já vale hoje', async () => {
    voltar.mockResolvedValueOnce({ inicio: '2026-12-22' });
    await abrir();
    await preencher();
    await enviar();
    expect(rn.screen.getByText('A dose e os horários de antes valem a partir de 22 de dezembro')).toBeTruthy();
  });

  it('a data de fim da anterior volta junto, e a folha diz', async () => {
    const [antigo, novo] = [troca.valor_antigo, troca.valor_novo];
    alteracoes = async () => ({ itens: [{ ...troca, valor_antigo: { ...antigo, fim: '2026-12-30' }, valor_novo: { ...novo, fim: null } }] });
    await abrir();
    await tocar(VOLTAR);
    expect(rn.screen.getByText('volta para 30 de dezembro')).toBeTruthy();
  });

  it('sem a alteração de origem, não inventa o que muda', async () => {
    alteracoes = async () => ({ itens: [{ ...troca, item_id: 'pre/7', valor_novo: { quantidade: '1', id: 'pre/7' } }] });
    await abrir();
    await tocar(VOLTAR);
    expect(rn.screen.queryByText('atual 1 comprimido')).toBeNull();
    // Sem saber para qual dose volta, não há o que confirmar.
    expect(rn.screen.getByText('Não deu para ler a dose e os horários de antes')).toBeTruthy();
    expect(folhaAberta()).toBe(false);
  });

  it('troca que só adiantou o começo: diz que não há diferença, sem pedir outra leitura', async () => {
    const regra = { ...troca.valor_novo };
    alteracoes = async () => ({ itens: [{ ...troca, valor_antigo: { ...regra, id: 'pre/0', inicio: '2026-12-23' }, valor_novo: { ...regra, id: 'pre/1', inicio: '2026-12-22' } }] });
    await abrir();
    await tocar(VOLTAR);
    expect(rn.screen.getByText('O histórico não mostra diferença entre as duas. Se algo precisa mudar, use Mudar dose ou horário.')).toBeTruthy();
    expect(rn.screen.queryByRole('button', { name: 'Ler de novo' })).toBeNull();
    expect(folhaAberta()).toBe(false);
  });

  it('histórico sem resposta: não deixa voltar, e tentar de novo mostra a prévia na mesma folha', async () => {
    alteracoes = async () => {
      throw new SemRede();
    };
    await abrir();
    await tocar(VOLTAR);
    expect(folhaAberta()).toBe(false);
    alteracoes = async () => ({ itens: [troca] });
    await tocar('Ler de novo');
    await passar();
    expect(rn.screen.getByText('volta para 2 comprimidos')).toBeTruthy();
    expect(folhaAberta()).toBe(true);
  });

  it('sem resposta, não afirma que falhou, e repete com o mesmo id mesmo depois de fechar', async () => {
    voltar.mockRejectedValueOnce(new SemRede()).mockRejectedValueOnce(new FalhaDaApi(503, 'erro_interno'));
    await abrir();
    await preencher();
    await enviar();
    expect(rn.screen.getByText('Não deu para saber se voltou')).toBeTruthy();
    await tocar('Fechar');
    await tocar(VOLTAR);
    await enviar();
    expect(rn.screen.getByText('Não deu para saber se voltou')).toBeTruthy();
    await enviar();
    const ids = voltar.mock.calls.map(([, corpo]) => corpo.id);
    expect(ids).toHaveLength(3);
    expect(new Set(ids).size).toBe(1);
    expect(folhaAberta()).toBe(false);
  });

  it('motivo trocado depois de tentativa sem resposta: manda conferir qual ficou', async () => {
    voltar.mockRejectedValueOnce(new SemRede());
    await abrir();
    await preencher();
    await enviar();
    await rn.fireEvent.changeText(rn.screen.getByTestId('remedio-ficha-volta-motivo'), 'Outro motivo');
    await enviar();
    expect(rn.screen.getByText('A dose e os horários de antes valem a partir de amanhã. Confira no histórico qual motivo ficou.')).toBeTruthy();
  });

  it('prescrição desatualizada: avisa, atualiza a ficha e não reenvia', async () => {
    voltar.mockRejectedValue(new FalhaDaApi(409, 'prescricao_desatualizada'));
    await abrir();
    await preencher();
    const antes = leituras();
    // A ficha atualizada já não traz a prescrição, e o aviso continua na tela.
    ficha = async () => ({ ...losartana, prescricoes: [] });
    await enviar();
    await passar();
    expect(rn.screen.getByText('Outra pessoa já mudou esta dose')).toBeTruthy();
    expect(leituras()).toBeGreaterThan(antes);
    await enviar();
    expect(voltar).toHaveBeenCalledTimes(1);
    expect(folhaAberta()).toBe(false);
  });

  it.each([
    [new FalhaDaApi(422, 'entrada_invalida', 'motivo'), 'O servidor não aceitou este motivo. Confira e tente de novo.'],
    [new FalhaDaApi(422, 'entrada_invalida', 'prescricao'), 'Não há dose nem horário de antes'],
    [new FalhaDaApi(422, 'entrada_invalida', 'fim'), 'A dose de antes não vale depois de hoje'],
    [new FalhaDaApi(403, 'papel_insuficiente'), 'Só o responsável pode voltar'],
  ])('recusa %#: diz o motivo certo', async (recusa, texto) => {
    voltar.mockRejectedValue(recusa);
    await abrir();
    await preencher();
    await enviar();
    expect(rn.screen.getByText(texto)).toBeTruthy();
  });

  it('com a folha fechada antes da resposta, o recado conta a falha', async () => {
    let recusar: (erro: Error) => void = () => undefined;
    voltar.mockImplementation(() => new Promise((_, rejeitar) => (recusar = rejeitar)));
    await abrir();
    await preencher();
    await enviar();
    await tocar('Fechar');
    await rn.act(async () => recusar(new SemRede()));
    await passar();
    expect(rn.screen.getByText('Não deu para saber se voltou. Confira a ficha.')).toBeTruthy();
  });
});

describe('variavel', () => {
  it('a orientação é o texto do médico, e a referência é só previsão de estoque', async () => {
    await abrir({ unidade: 'ui', prescricoes: [variavel] });
    expect(dentro('remedio-ficha-orientacao').getByText(variavel.orientacao)).toBeTruthy();
    expect(rn.screen.getByText('Orientação do médico')).toBeTruthy();
    expect(rn.screen.getByLabelText('Dose: variável, informada na hora')).toBeTruthy();
    expect(rn.screen.getByLabelText('Previsão de estoque: 20 UI por dia')).toBeTruthy();
  });

  it('orientações diferentes dizem de qual prescrição são', async () => {
    const nova = { ...variavel, id: 'pre/2', inicio: '2026-12-23', orientacao: 'Tabela nova.' };
    await abrir({ prescricoes: [{ ...variavel, substituida_por: 'pre/2', fim: '2026-12-22' }, nova] });
    expect(dentro('remedio-ficha-orientacao').getByText('Dose variável, 8h')).toBeTruthy();
    expect(dentro('remedio-ficha-orientacao').getByText('Dose variável, 8h, começa em 23 de dezembro')).toBeTruthy();
  });
});

describe('frasco aberto', () => {
  const frasco = { id: 'f', aberta_em: '2026-11-27T11:00:00Z', vence_em: '2026-12-25', encerrada_em: null, autor: ANA };

  it('mostra o vencimento, quem abriu e quando', async () => {
    await abrir({ validade_aberto_dias: 28, embalagem_aberta: frasco });
    expect(rn.screen.getByText('Vence em 25 de dezembro')).toBeTruthy();
    expect(rn.screen.getByText('Aberto por Ana em 27 de novembro, às 8h.')).toBeTruthy();
    await tocar('Abrir outro frasco');
    expect(mockRoteador.push).toHaveBeenCalledWith('/remedios/rem%2F1/estoque?modo=abertura');
  });

  it('vencido diz que venceu', async () => {
    await abrir({ embalagem_aberta: { ...frasco, vence_em: '2026-12-21' } });
    expect(rn.screen.getByText('Venceu em 21 de dezembro')).toBeTruthy();
  });

  it('sem frasco, diz que não há abertura; sem validade nem frasco, não há bloco', async () => {
    await abrir({ validade_aberto_dias: 28 });
    expect(rn.screen.getByText('Nenhuma abertura registrada.')).toBeTruthy();
    await rn.cleanup();
    cliente.clear();
    await abrir({ validade_aberto_dias: null });
    expect(rn.screen.queryByTestId('remedio-ficha-frasco')).toBeNull();
  });
});

describe('ultimo local', () => {
  it('injetável mostra o local e o dia', async () => {
    await abrir({ via: 'injetavel', ultimo_local: { local_aplicacao: 'Abdômen, lado esquerdo', ocorrido_em: '2026-12-22T01:05:00Z' } });
    expect(rn.screen.getByLabelText('Último local: Abdômen, lado esquerdo, em 21 de dezembro')).toBeTruthy();
  });

  it('injetável sem aplicação diz isso, e outra via não mostra o campo', async () => {
    await abrir({ via: 'injetavel' });
    expect(rn.screen.getByLabelText('Último local: ainda não há aplicação')).toBeTruthy();
    await rn.cleanup();
    cliente.clear();
    await abrir({ via: 'oral' });
    expect(rn.screen.queryByLabelText(/Último local/)).toBeNull();
  });
});

it('histórico: a dose vem antes dos horários, em qualquer ordem do servidor', () => {
  const trocas = trocasDe({ horarios: ['08:00'], quantidade: '1' }, { horarios: ['09:00'], quantidade: '2' }, CONTEXTO);
  expect(trocas.map(({ campo }) => campo)).toEqual(['quantidade', 'horarios']);
});

describe('rotas', () => {
  it('404 diz que não achou, sem tentar de novo, e volta à lista', async () => {
    ficha = async () => {
      throw new FalhaDaApi(404, 'nao_encontrado');
    };
    await abrir();
    expect(rn.screen.getByText('Remédio não encontrado')).toBeTruthy();
    expect(rn.screen.queryByRole('button', { name: 'Tentar de novo' })).toBeNull();
    await tocar('Voltar para Remédios');
    expect(mockRoteador.dismissTo).toHaveBeenCalledWith('/remedios');
  });

  it('404: o aviso fica, sem consultar de novo a cada minuto', async () => {
    ficha = async () => {
      throw new FalhaDaApi(404, 'nao_encontrado');
    };
    await abrir();
    const antes = leituras();
    await passar(125_000);
    expect(leituras()).toBe(antes);
    expect(rn.screen.getByText('Remédio não encontrado')).toBeTruthy();
  });

  it('cadastro: não abre com o dado guardado, só com o que chega agora', async () => {
    cliente.setQueryData(['pac/1', 'remedios', 'rem/1'], losartana);
    let soltar: (dados: object) => void = () => undefined;
    ficha = () => new Promise((resolver) => (soltar = resolver));
    await abrir({}, RotaDoCadastro);
    expect(rn.screen.queryByLabelText('Nome')).toBeNull();
    await rn.act(async () => soltar({ ...losartana, nome: 'Losartana 100 mg' }));
    await passar();
    expect(rn.screen.getByLabelText('Nome').props.value).toBe('Losartana 100 mg');
  });

  it.each([
    [503, 'erro_interno', 'Tentar de novo'],
    [404, 'nao_encontrado', 'Remédio não encontrado'],
  ])('cadastro: leitura com %s não abre o dado guardado', async (status, codigo, texto) => {
    cliente.setQueryData(['pac/1', 'remedios', 'rem/1'], losartana);
    ficha = async () => {
      throw new FalhaDaApi(status, codigo);
    };
    await abrir({}, RotaDoCadastro);
    expect(rn.screen.queryByLabelText('Nome')).toBeNull();
    expect(rn.screen.getByText(texto)).toBeTruthy();
  });

  it('cadastro: falha depois de aberto não tira o formulário', async () => {
    await abrir({}, RotaDoCadastro);
    await rn.fireEvent.changeText(rn.screen.getByLabelText('Nome'), 'Escrito');
    ficha = async () => {
      throw new FalhaDaApi(503, 'erro_interno');
    };
    await rn.act(async () => void cliente.invalidateQueries());
    await passar();
    expect(rn.screen.getByLabelText('Nome').props.value).toBe('Escrito');
  });

  it('o parâmetro pode vir como lista', async () => {
    mockParametros = { remedio: ['rem/1', 'outro'] };
    await abrir();
    expect(mockPedir).toHaveBeenCalledWith('GET', '/api/pacientes/pac%2F1/remedios/rem%2F1');
  });

  it('atualiza ao voltar o foco e ao voltar para o app', async () => {
    const ouvir = jest.spyOn(AppState, 'addEventListener');
    await abrir();
    const inicio = leituras();
    await rn.act(async () => void mockFocos.forEach((efeito) => efeito()));
    await passar();
    const depoisDoFoco = leituras();
    expect(depoisDoFoco).toBeGreaterThan(inicio);
    await rn.act(async () => ouvir.mock.calls.forEach(([, aoMudar]) => aoMudar('active')));
    await passar();
    expect(leituras()).toBeGreaterThan(depoisDoFoco);
    ouvir.mockRestore();
  });

  it('o cadastro guarda o que foi escrito quando a consulta chega de novo', async () => {
    await abrir({}, RotaDoCadastro);
    await rn.fireEvent.changeText(rn.screen.getByLabelText('Nome'), 'Losartana 100 mg');
    ficha = async () => ({ ...losartana, nome: 'Nome do servidor' });
    await rn.act(async () => void cliente.invalidateQueries());
    await passar();
    expect(rn.screen.getByLabelText('Nome').props.value).toBe('Losartana 100 mg');
  });
});
