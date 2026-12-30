import * as rn from '@testing-library/react-native';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { FalhaDaApi, SemRede } from '../api/cliente';
import RotaDaPrescricao from '../app/remedios/[remedio]/prescricao';
import { ProvedorDeRecado } from '../componentes/Recado';

const mockRoteador = { dismissTo: jest.fn(), push: jest.fn(), replace: jest.fn() };
const mockPedir = jest.fn();
const mockPaciente = { id: 'pac/1', papel: 'responsavel', fuso: 'America/Sao_Paulo' };
const mockFocar = jest.fn();
const mockFocos = new Set<() => void>();
// Outra tela por cima: esta perde o foco e continua montada.
const mockSairDoFoco = () => [...mockFocos].forEach((sair) => sair());
let mockParametros: Record<string, string | string[]>;

jest.mock('expo-router', () => {
  const { useEffect } = jest.requireActual('react');
  return {
    useRouter: () => mockRoteador,
    useLocalSearchParams: () => mockParametros,
    usePathname: () => '/remedios/rem/prescricao',
    useFocusEffect: (efeito: () => undefined | (() => void)) =>
      useEffect(() => {
        const sair = efeito();
        const umaVez = () => {
          mockFocos.delete(umaVez);
          sair?.();
        };
        mockFocos.add(umaVez);
        return umaVez;
      }, [efeito]),
  };
});
jest.mock('../api/cliente', () => ({
  ...jest.requireActual('../api/cliente'),
  pedir: (...args: unknown[]) => mockPedir(...args),
  usarPaciente: () => mockPaciente,
}));
let mockPendentes: object[] = [];
jest.mock('../api/fila', () => ({ usarFila: () => ({ pendentes: mockPendentes }) }));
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
const fixa = {
  id: 'pre/1',
  remedio_id: 'rem/1',
  serie_id: 's1',
  tipo: 'fixa',
  quantidade: '1' as string | null,
  horarios: ['08:00', '20:00'],
  horarios_primeiro_dia: null as string[] | null,
  dias_semana: [0, 1, 2, 3, 4, 5, 6],
  inicio: '2026-12-01',
  fim: null as string | null,
  encerrada_em: null as string | null,
  substituida_por: null as string | null,
  intervalo_minimo_min: null as number | null,
  maximo_dia: null as number | null,
  orientacao: 'Dar com água.',
  referencia_dia: null as string | null,
  tem_anterior: false,
  autor: ANA,
};
type Prescricao = typeof fixa;
const seNecessario: Prescricao = { ...fixa, tipo: 'se_necessario', horarios: [], quantidade: '20', intervalo_minimo_min: 390, maximo_dia: 4 };
const losartana = {
  id: 'rem/1',
  nome: 'Losartana 50 mg',
  unidade: 'comprimido',
  via: 'oral',
  rendimento: '30',
  validade_aberto_dias: null,
  exige_receita: true,
  prazo_aviso_dias: 20,
  saldo_minimo_doses: null,
  saldo: '12',
  dias_restantes: 6,
  doses_restantes: null,
  baixo: false,
  prescricoes: [fixa],
  embalagem_aberta: null,
  ultimo_local: null,
};
const relato = (id: string, extra: object = {}, dose: object = {}) => ({
  id,
  tipo: 'dose',
  autor: ANA,
  ocorrido_em: '2026-12-22T11:05:00Z',
  conflito: null,
  anulacao: null,
  dose: { resultado: 'dada', quantidade: '1', unidade: 'comprimido', ...dose },
  ...extra,
});
const das8 = (registros: object[], extra: object = {}) => ({
  prescricao_id: 'pre/1',
  remedio_id: 'rem/1',
  prevista_para: '2026-12-22T11:00:00Z',
  registros,
  ...extra,
});

let ficha: () => Promise<object>;
let doses: (dia: string) => Promise<object>;
let gravar: jest.Mock;
let cliente: QueryClient;

beforeEach(() => {
  jest.useFakeTimers({ now: new Date('2026-12-22T15:00:00Z') });
  cliente = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
  mockParametros = { remedio: 'rem/1' };
  mockPendentes = [];
  for (const funcao of Object.values(mockRoteador)) funcao.mockReset();
  mockFocar.mockReset();
  ficha = async () => losartana;
  doses = async (dia) => ({ dia, doses: [das8([relato('r1')])], se_necessario: [] });
  // O servidor devolve o que gravou.
  gravar = jest.fn(async (_rota: string, { comecar_agora, ...corpo }: Record<string, unknown>) => ({
    ...fixa,
    quantidade: null,
    orientacao: '',
    fim: null,
    inicio: comecar_agora === false ? '2026-12-23' : '2026-12-22',
    ...corpo,
  }));
  mockPedir.mockReset().mockImplementation((metodo: string, rota: string, corpo: object) => {
    if (metodo !== 'GET') return gravar(rota, corpo);
    return rota.includes('/doses') ? doses(new URLSearchParams(rota.split('?')[1]).get('dia') ?? '') : ficha();
  });
});
afterEach(async () => {
  await rn.cleanup();
  cliente.clear();
  jest.useRealTimers();
});

const passar = (ms = 10) => rn.act(async () => void (await jest.advanceTimersByTimeAsync(ms)));
async function abrir(prescricoes?: object[], parametros: Record<string, string | string[]> = {}) {
  if (prescricoes) ficha = async () => ({ ...losartana, prescricoes });
  mockParametros = { remedio: 'rem/1', ...parametros };
  await rn.render(
    <QueryClientProvider client={cliente}>
      <ProvedorDeRecado>
        <RotaDaPrescricao />
      </ProvedorDeRecado>
    </QueryClientProvider>,
  );
  await passar();
  await passar();
}
const tela = () => rn.screen;
const texto = (procurado: string | RegExp) => tela().queryByText(procurado);
const campo = (nome: string) => tela().getByLabelText(nome);
const escrever = (nome: string, valor: string) => rn.fireEvent.changeText(campo(nome), valor);
const tocarEm = async (elemento: Parameters<typeof rn.fireEvent.press>[0]) => {
  await rn.fireEvent.press(elemento);
  await passar();
};
const tocar = (id: string) => tocarEm(tela().getByTestId(id));
const botao = (nome: string) => tocarEm(tela().getByRole('button', { name: nome }));
const opcao = (nome: string | RegExp) => tocarEm(tela().getByRole('radio', { name: nome }));
const caixa = (nome: string | RegExp) => tela().getByRole('checkbox', { name: nome });
async function tipo(nome: RegExp) {
  await tocarEm(tela().getByRole('combobox', { name: 'Tipo de dose' }));
  await tocarEm(tela().getByRole('option', { name: nome }));
}
async function novaHora(hora: string) {
  await tocar('remedio-prescricao-adicionar');
  await escrever('Hora', hora);
  await tocar('remedio-prescricao-hora-adicionar');
}
// O botão de salvar só responde depois que a folha assenta.
const ASSENTAR_MS = 600;
async function revisar() {
  await tocar('remedio-prescricao-acao');
  await passar(ASSENTAR_MS);
}
const salvar = () => tocar('remedio-prescricao-salvar');
const dentro = (id: string) => rn.within(tela().getByTestId(id));
const corpo = (vez = 0) => gravar.mock.calls[vez][1];
const DOSE = 'Quantidade por dose, em comprimidos';
const MOTIVO = 'Motivo da alteração';
const AGORA = /^Começar agora/;
async function mudarDose(quantidade = '2') {
  await escrever(DOSE, quantidade);
  await escrever(MOTIVO, 'O médico aumentou.');
}
async function escolherDia(nome: string) {
  await tocarEm(tela().getByLabelText(/^Último dia com dose/));
  await tocarEm(tela().getByLabelText(nome));
}

describe('vale amanha', () => {
  it('começa amanhã por padrão, mostra o que muda e envia sem horários do primeiro dia', async () => {
    await abrir();
    expect(texto('Hoje vale: 1 comprimido, 8h e 20h')).toBeTruthy();
    expect(tela().getByRole('radio', { name: /^Amanhã/ })).toBeChecked();
    expect(texto('Hoje termina na dose atual.')).toBeTruthy();
    await mudarDose();
    await revisar();
    const revisao = dentro('remedio-prescricao-revisao');
    expect(revisao.getByText('atual 1 comprimido')).toBeTruthy();
    expect(revisao.getByText('passa a ser 2 comprimidos')).toBeTruthy();
    expect(revisao.getByLabelText('Remédio: Losartana 50 mg')).toBeTruthy();
    expect(revisao.getByLabelText('Começa: amanhã, 23 de dezembro')).toBeTruthy();
    expect(gravar).not.toHaveBeenCalled();
    await salvar();
    expect(gravar.mock.calls[0][0]).toBe('/api/pacientes/pac%2F1/prescricoes/pre%2F1/alterar');
    expect(corpo()).toEqual({
      id: expect.any(String),
      motivo: 'O médico aumentou.',
      comecar_agora: false,
      tipo: 'fixa',
      quantidade: '2',
      horarios: ['08:00', '20:00'],
      dias_semana: [0, 1, 2, 3, 4, 5, 6],
      orientacao: 'Dar com água.',
    });
    expect(mockRoteador.dismissTo).toHaveBeenCalledWith('/remedios/rem%2F1');
    expect(texto('Dose e horários mudados. Valem a partir de amanhã')).toBeTruthy();
  });

  it('sem nada diferente, não envia', async () => {
    await abrir();
    await escrever(MOTIVO, 'Conferência');
    await revisar();
    expect(texto('Nada mudou')).toBeTruthy();
    expect(tela().queryByTestId('remedio-prescricao-revisao')).toBeNull();
  });

  it('toque duplo em revisar não salva sem conferência', async () => {
    await abrir();
    await mudarDose();
    await tocar('remedio-prescricao-acao');
    await salvar();
    await passar(ASSENTAR_MS);
    expect(gravar).not.toHaveBeenCalled();
    expect(tela().getByTestId('remedio-prescricao-revisao')).toBeTruthy();
    await salvar();
    expect(gravar).toHaveBeenCalledTimes(1);
  });

  it('dois toques em salvar enviam uma vez', async () => {
    await abrir();
    await mudarDose();
    await revisar();
    const acao = tela().getByTestId('remedio-prescricao-salvar');
    await rn.act(async () => {
      acao.props.onClick?.({ stopPropagation: () => undefined });
      acao.props.onClick?.({ stopPropagation: () => undefined });
    });
    await passar();
    expect(gravar).toHaveBeenCalledTimes(1);
  });
});

describe('comecar agora', () => {
  it('mostra as já dadas de qualquer prescrição do remédio e envia só os marcados', async () => {
    const outro = das8([relato('x', { autor: { id: 'z', nome: 'Zeca' } })], { remedio_id: 'rem/2' });
    const outraPrescricao = das8([relato('r2', { ocorrido_em: '2026-12-22T14:10:00Z' })], { prescricao_id: 'pre/9', prevista_para: '2026-12-22T14:00:00Z' });
    const anulada = das8([relato('r3', { anulacao: { motivo: 'erro' }, autor: { id: 'b', nome: 'Bia' } })]);
    doses = async (dia) => ({
      dia,
      doses: [das8([relato('r1')]), outraPrescricao, anulada, outro],
      se_necessario: [
        { remedio_id: 'rem/1', ultima_dose: { registro_id: 'r4', autor: ANA, ocorrido_em: '2026-12-22T12:00:00Z' } },
        { remedio_id: 'rem/1', ultima_dose: { registro_id: 'r5', autor: ANA, ocorrido_em: '2026-12-21T12:30:00Z' } },
      ],
    });
    await abrir();
    await mudarDose();
    await opcao(AGORA);
    const dadas = dentro('remedio-prescricao-dadas');
    expect(dadas.getByText('Dose das 8h: 1 comprimido, por Ana às 8h05')).toBeTruthy();
    expect(dadas.getByText('Dose das 11h: 1 comprimido, por Ana às 11h10')).toBeTruthy();
    expect(dadas.getByText('Se necessário, a última por Ana às 9h')).toBeTruthy();
    expect(dadas.queryByText(/9h30|Zeca|Bia/)).toBeNull();
    expect(caixa('8h. A dose das 8h já foi dada hoje')).not.toBeChecked();
    expect(caixa('20h')).not.toBeChecked();
    await tocarEm(caixa('20h'));
    await revisar();
    expect(tela().getByLabelText('Faltam hoje: 20h')).toBeTruthy();
    await salvar();
    expect(corpo()).toMatchObject({ comecar_agora: true, horarios_primeiro_dia: ['20:00'] });
  });

  it('a revisão diz a dose mesmo quando só o horário muda', async () => {
    await abrir();
    await novaHora('12:00');
    await escrever(MOTIVO, 'O médico mudou.');
    await revisar();
    expect(dentro('remedio-prescricao-revisao').getByLabelText('Dose: 1 comprimido')).toBeTruthy();
  });

  it('dose com envio pendente neste aparelho também conta como dada', async () => {
    const envio = (id: string, corpo: object) => ({
      id,
      rota: '/api/pacientes/pac%2F1/doses',
      situacao: 'pendente',
      feitoEm: '2026-12-22T11:05:00Z',
      corpo: { id, prescricao_id: 'pre/1', prevista_para: '2026-12-22T11:00:00Z', ocorrido_em: '2026-12-22T11:05:00Z', resultado: 'dada', ...corpo },
    });
    doses = async (dia) => ({ dia, doses: [das8([])], se_necessario: [] });
    mockPendentes = [
      envio('p1', {}),
      envio('p2', { resultado: 'recusada' }),
      envio('p3', { prescricao_id: 'de-outro' }),
      { ...envio('p5', { prevista_para: '2026-12-22T14:00:00Z' }), gravado: true },
      envio('p6', { prevista_para: '2026-12-21T23:00:00Z' }),
      { ...envio('p4', {}), situacao: 'recusado' },
    ];
    await abrir();
    await opcao(AGORA);
    const dadas = dentro('remedio-prescricao-dadas');
    expect(dadas.getAllByText(/^Dose das 8h/)).toHaveLength(1);
    expect(dadas.getByText('Dose das 8h: por você às 8h05. Falta enviar')).toBeTruthy();
    expect(dadas.getByText('Dose das 11h: por você às 8h05')).toBeTruthy();
    // A de ontem não conta como de hoje.
    expect(dadas.queryByText(/^Dose das 20h/)).toBeNull();
    expect(caixa('8h. A dose das 8h já foi dada hoje')).toBeTruthy();
    // A conferência na hora de salvar conta a mesma pendente: não vira `As doses mudaram`.
    await mudarDose();
    await revisar();
    await salvar();
    expect(gravar).toHaveBeenCalledTimes(1);
  });

  it('dose em conflito aparece como em conflito', async () => {
    const segundo = relato('r2', { conflito: { com: 'r1', resolucao: null } });
    doses = async (dia) => ({ dia, doses: [das8([relato('r1'), segundo])], se_necessario: [] });
    await abrir();
    await opcao(AGORA);
    expect(tela().getAllByText(/Em conflito$/)).toHaveLength(2);
    expect(caixa('8h. A dose das 8h está em conflito')).toBeTruthy();
  });

  it.each([
    ['esperando', () => new Promise<object>(() => undefined), 'Buscando as doses de hoje.'],
    ['com falha', () => Promise.reject(new SemRede()), /^Não deu para ler as doses de hoje/],
  ])('%s: não diz Nenhuma, não deixa começar agora, e Amanhã continua livre', async (_nome, leitura, frase) => {
    doses = leitura;
    await abrir();
    await mudarDose();
    await opcao(AGORA);
    expect(texto(frase)).toBeTruthy();
    expect(texto('Nenhuma')).toBeNull();
    await revisar();
    expect(texto('Faltam as doses de hoje')).toBeTruthy();
    expect(tela().queryByTestId('remedio-prescricao-revisao')).toBeNull();
    await opcao(/^Amanhã/);
    await revisar();
    expect(tela().getByTestId('remedio-prescricao-revisao')).toBeTruthy();
  });

  it('dose dada durante a revisão pede outra revisão', async () => {
    await abrir();
    await mudarDose();
    await opcao(AGORA);
    await tocarEm(caixa('20h'));
    await revisar();
    doses = async (dia) => ({ dia, doses: [das8([relato('r1'), relato('r9')])], se_necessario: [] });
    await passar(60_000);
    await passar();
    await salvar();
    expect(gravar).not.toHaveBeenCalled();
    expect(texto('As doses de hoje mudaram')).toBeTruthy();
  });

  it('dose dada há instantes: o toque em salvar lê as doses outra vez', async () => {
    await abrir();
    await mudarDose();
    await opcao(AGORA);
    await tocarEm(caixa('20h'));
    await revisar();
    doses = async (dia) => ({ dia, doses: [das8([relato('r1'), relato('r9')])], se_necessario: [] });
    await salvar();
    expect(gravar).not.toHaveBeenCalled();
    expect(texto('As doses de hoje mudaram')).toBeTruthy();
    await revisar();
    await salvar();
    expect(gravar).toHaveBeenCalledTimes(1);
  });

  it('sem conseguir ler as doses no toque em salvar, não envia e deixa tentar', async () => {
    await abrir();
    await mudarDose();
    await opcao(AGORA);
    await revisar();
    const antes = doses;
    doses = async () => Promise.reject(new SemRede());
    await salvar();
    expect(gravar).not.toHaveBeenCalled();
    expect(texto('Não deu para conferir as doses de hoje')).toBeTruthy();
    doses = antes;
    await salvar();
    expect(gravar).toHaveBeenCalledTimes(1);
  });

  // Salva com a leitura das doses ainda no ar.
  async function salvarComLeituraPresa() {
    await abrir();
    await mudarDose();
    await opcao(AGORA);
    await revisar();
    let responder: (registros: object[]) => void = () => undefined;
    doses = (dia) => new Promise((resolver) => (responder = (registros) => resolver({ dia, doses: [das8(registros)], se_necessario: [] })));
    await salvar();
    return async (registros: object[]) => {
      await rn.act(async () => responder(registros));
      await passar();
    };
  }

  it('o dia vira durante a leitura das doses: não envia', async () => {
    jest.setSystemTime(new Date('2026-12-23T02:59:50Z'));
    const responder = await salvarComLeituraPresa();
    jest.setSystemTime(new Date('2026-12-23T03:00:05Z'));
    await responder([relato('r1')]);
    expect(gravar).not.toHaveBeenCalled();
    expect(texto('O dia virou')).toBeTruthy();
    expect(tela().getByTestId('remedio-prescricao-acao')).not.toBeBusy();
  });

  it('quem saiu durante a leitura das doses sabe que não salvou', async () => {
    const responder = await salvarComLeituraPresa();
    await rn.act(async () => mockSairDoFoco());
    await responder([relato('r1'), relato('r9')]);
    expect(gravar).not.toHaveBeenCalled();
    expect(texto(/^Não salvou a dose e os horários\. As doses de hoje mudaram/)).toBeTruthy();
  });

  it('quem saiu com uma tentativa sem resposta antes: o aviso não afirma que não salvou', async () => {
    gravar.mockRejectedValueOnce(new SemRede());
    const responder = await salvarComLeituraPresa();
    await responder([relato('r1')]);
    expect(texto('Não deu para saber se salvou')).toBeTruthy();
    await salvar();
    await rn.act(async () => mockSairDoFoco());
    await responder([relato('r1'), relato('r9')]);
    expect(texto(/^Não salvou a dose e os horários/)).toBeNull();
    expect(texto(/^Uma tentativa anterior pode ter salvado a dose e os horários/)).toBeTruthy();
  });

  it('marca de ontem não vai como de hoje', async () => {
    jest.setSystemTime(new Date('2026-12-23T02:58:30Z'));
    await abrir();
    await mudarDose();
    await opcao(AGORA);
    await tocarEm(caixa('20h'));
    await revisar();
    jest.setSystemTime(new Date('2026-12-23T03:00:10Z'));
    await salvar();
    expect(gravar).not.toHaveBeenCalled();
    expect(texto('O dia virou')).toBeTruthy();
    await passar();
    expect(caixa(/^20h/)).not.toBeChecked();
    await revisar();
    await salvar();
    expect(corpo().horarios_primeiro_dia).toEqual([]);
  });

  it('a mesma prescrição que só começa amanhã pode começar agora', async () => {
    await abrir([{ ...fixa, inicio: '2026-12-23' }]);
    expect(texto('Vale a partir de 23 de dezembro: 1 comprimido, 8h e 20h')).toBeTruthy();
    await escrever(MOTIVO, 'Antecipar');
    await opcao(AGORA);
    await revisar();
    expect(tela().getByTestId('remedio-prescricao-revisao')).toBeTruthy();
  });
});

describe('nenhum marcado', () => {
  it('diz que hoje não terá outra dose, também na revisão, e envia a lista vazia', async () => {
    await abrir();
    await mudarDose();
    await opcao(AGORA);
    expect(texto('Hoje não terá outra dose.')).toBeTruthy();
    await revisar();
    expect(tela().getByLabelText('Faltam hoje: Hoje não terá outra dose.')).toBeTruthy();
    await salvar();
    expect(corpo().horarios_primeiro_dia).toEqual([]);
  });

  it('tirar o horário tira a marca, e o foco vai para a lista', async () => {
    await abrir();
    await mudarDose();
    await opcao(AGORA);
    await tocarEm(caixa('20h'));
    await botao('Tirar 20h');
    expect(mockFocar).toHaveBeenCalledTimes(1);
    await novaHora('2000');
    expect(caixa('20h')).not.toBeChecked();
  });

  it('hoje fora dos dias: sem caixas, e a lista vai vazia', async () => {
    await abrir();
    await mudarDose();
    await opcao(AGORA);
    await tocarEm(caixa('20h'));
    await tocarEm(caixa('terça'));
    expect(texto(/^Hoje é terça, e não é um dos dias escolhidos/)).toBeTruthy();
    expect(tela().queryByRole('checkbox', { name: '20h' })).toBeNull();
    await revisar();
    await salvar();
    expect(corpo()).toMatchObject({ horarios_primeiro_dia: [], dias_semana: [0, 1, 3, 4, 5, 6] });
  });
});

describe('motivo', () => {
  it.each([
    ['   ', 'Escreva o motivo da alteração.'],
    ['a'.repeat(501), 'Encurte o motivo para até 500 caracteres.'],
  ])('motivo inválido não abre a revisão', async (motivo, erro) => {
    await abrir();
    await escrever(DOSE, '2');
    await escrever(MOTIVO, motivo);
    await revisar();
    expect(texto(erro)).toBeTruthy();
    expect(tela().queryByTestId('remedio-prescricao-revisao')).toBeNull();
  });

  it('conta caracteres inteiros', async () => {
    await abrir();
    await escrever(DOSE, '2');
    await escrever(MOTIVO, '\u{1F48A}'.repeat(500));
    await revisar();
    expect(tela().getByTestId('remedio-prescricao-revisao')).toBeTruthy();
  });
});

describe('variavel', () => {
  it('exige orientação e referência, sem quantidade por dose', async () => {
    await abrir([{ ...fixa, orientacao: '' }]);
    await tipo(/^Variável/);
    await escrever(MOTIVO, 'Mudou');
    expect(tela().queryByTestId('remedio-prescricao-quantidade')).toBeNull();
    expect(texto('Serve só para a previsão de estoque. Não é a dose.')).toBeTruthy();
    expect(campo('Referência por dia, em comprimidos').props.value).toBe('');
    await revisar();
    expect(texto('Copie a orientação da receita.')).toBeTruthy();
    expect(texto('Escreva quanto costuma ser usado por dia.')).toBeTruthy();
    await escrever('Orientação do médico', 'Conforme a glicemia.');
    await escrever('Referência por dia, em comprimidos', '2,5');
    await revisar();
    await salvar();
    expect(corpo()).toMatchObject({ tipo: 'variavel', orientacao: 'Conforme a glicemia.', referencia_dia: '2.5' });
    expect(corpo()).not.toHaveProperty('quantidade');
  });
});

describe('so se necessario', () => {
  it('pede intervalo e máximo, sem horários nem dias, e não reaproveita a dose', async () => {
    await abrir();
    await tipo(/^Se necessário/);
    await escrever(MOTIVO, 'Mudou');
    expect(campo(DOSE).props.value).toBe('');
    expect(tela().queryByTestId('remedio-prescricao-horarios')).toBeNull();
    expect(tela().queryByRole('checkbox', { name: 'segunda' })).toBeNull();
    await revisar();
    expect(texto('Copie da receita a quantidade por dose.')).toBeTruthy();
    expect(texto('Copie o intervalo mínimo da receita.')).toBeTruthy();
    expect(texto('Escreva um número inteiro, de 1 para cima.')).toBeTruthy();
    await escrever(DOSE, '1');
    await escrever('Horas', '6');
    await escrever('Minutos', '30');
    await escrever('Máximo de doses por dia', '4');
    await opcao(AGORA);
    expect(texto('Quais horários ainda faltam hoje?')).toBeNull();
    await revisar();
    await salvar();
    const { id: _id, ...enviado } = corpo();
    expect(enviado).toEqual({
      motivo: 'Mudou',
      comecar_agora: true,
      tipo: 'se_necessario',
      quantidade: '1',
      intervalo_minimo_min: 390,
      maximo_dia: 4,
      orientacao: 'Dar com água.',
    });
  });

  it('390 minutos voltam como 6 horas e 30 minutos', async () => {
    await abrir([seNecessario]);
    expect(campo('Horas').props.value).toBe('6');
    expect(campo('Minutos').props.value).toBe('30');
    expect(texto('Hoje vale: 20 comprimidos, só se necessário, a cada 6 horas e 30 minutos, até 4 doses por dia')).toBeTruthy();
  });
});

describe('desatualizada', () => {
  const nova = { ...fixa, id: 'pre/2', quantidade: '3', inicio: '2026-12-23', autor: { id: 'b', nome: 'Bia' } };
  const trocar = () => {
    ficha = async () => ({ ...losartana, prescricoes: [{ ...fixa, fim: '2026-12-22', substituida_por: 'pre/2' }, nova] });
  };

  it('mostra a prescrição nova, e só envia para ela depois de conferida', async () => {
    gravar.mockImplementationOnce(async () => {
      trocar();
      throw new FalhaDaApi(409, 'prescricao_desatualizada');
    });
    await abrir();
    await mudarDose();
    await revisar();
    await salvar();
    const aviso = dentro('remedio-prescricao-desatualizada');
    expect(aviso.getByLabelText('Dose: 3 comprimidos')).toBeTruthy();
    expect(aviso.getByLabelText('Horários: 8h e 20h')).toBeTruthy();
    expect(aviso.getByLabelText('Registrada por: Bia')).toBeTruthy();
    expect(tela().queryByTestId('remedio-prescricao-salvar')).toBeNull();
    // Fechar a folha não vale como conferir.
    await botao('Fechar');
    await revisar();
    expect(tela().queryByTestId('remedio-prescricao-salvar')).toBeNull();
    await tocar('remedio-prescricao-conferi');
    await passar(ASSENTAR_MS);
    expect(texto('atual 3 comprimidos')).toBeTruthy();
    expect(texto('passa a ser 2 comprimidos')).toBeTruthy();
    expect(gravar).toHaveBeenCalledTimes(1);
    await salvar();
    expect(gravar.mock.calls[1][0]).toBe('/api/pacientes/pac%2F1/prescricoes/pre%2F2/alterar');
    expect(corpo(1).id).not.toBe(corpo(0).id);
    expect(corpo(1).motivo).toBe('O médico aumentou.');
  });

  const recusarCom = (atual: object) =>
    gravar.mockImplementationOnce(async () => {
      ficha = async () => ({ ...losartana, prescricoes: [{ ...fixa, substituida_por: 'pre/2' }, atual] });
      throw new FalhaDaApi(409, 'prescricao_desatualizada');
    });

  it('mantém o que a outra pessoa mudou, e aplica só o que foi mexido aqui', async () => {
    recusarCom({ ...nova, quantidade: '1', horarios: ['09:00', '21:00'], fim: '2026-12-30' });
    await abrir();
    await mudarDose();
    await revisar();
    await salvar();
    await tocar('remedio-prescricao-conferi');
    // O segundo toque cai onde o botão de salvar aparece.
    await salvar();
    expect(gravar).toHaveBeenCalledTimes(1);
    await passar(ASSENTAR_MS);
    await salvar();
    expect(corpo(1)).toMatchObject({ quantidade: '2', horarios: ['09:00', '21:00'], fim: '2026-12-30' });
  });

  it('quem trocou o tipo mantém a dose que digitou, mesmo igual à de antes', async () => {
    recusarCom({ ...nova, quantidade: '2' });
    await abrir();
    await tipo(/^Se necessário/);
    await escrever(DOSE, '1');
    await escrever('Horas', '6');
    await escrever('Máximo de doses por dia', '4');
    await escrever(MOTIVO, 'O médico mudou.');
    await revisar();
    await salvar();
    await tocar('remedio-prescricao-conferi');
    await passar(ASSENTAR_MS);
    await salvar();
    expect(corpo(1)).toMatchObject({ tipo: 'se_necessario', quantidade: '1' });
  });

  it('a revisão mostra a regra inteira, com os horários que vieram da outra pessoa', async () => {
    recusarCom({ ...nova, quantidade: '1', horarios: ['08:00', '12:00', '16:00', '20:00'] });
    await abrir();
    await mudarDose();
    await revisar();
    await salvar();
    expect(texto('Só o que você mudou continua aqui. O resto passa a ser o desta dose. Revise de novo.')).toBeTruthy();
    await tocar('remedio-prescricao-conferi');
    const revisao = dentro('remedio-prescricao-revisao');
    expect(revisao.getByLabelText('Dose: 2 comprimidos')).toBeTruthy();
    expect(revisao.getByLabelText('Horários: 8h, 12h, 16h e 20h')).toBeTruthy();
  });

  it('dois conflitos seguidos: o que veio do primeiro não conta como mudança daqui', async () => {
    recusarCom({ ...nova, quantidade: '1', horarios: ['09:00'], fim: '2026-12-30' });
    await abrir();
    await mudarDose();
    await revisar();
    await salvar();
    await tocar('remedio-prescricao-conferi');
    await passar(ASSENTAR_MS);
    recusarCom({ ...nova, quantidade: '1', horarios: ['10:00'], fim: null });
    await salvar();
    await tocar('remedio-prescricao-conferi');
    await passar(ASSENTAR_MS);
    await salvar();
    expect(corpo(2)).toMatchObject({ quantidade: '2', horarios: ['10:00'] });
    expect(corpo(2)).not.toHaveProperty('fim');
  });

  it('começar agora com horários novos: pede as marcas de hoje outra vez', async () => {
    recusarCom({ ...nova, quantidade: '1', horarios: ['09:00', '21:00'] });
    await abrir();
    await mudarDose();
    await opcao(AGORA);
    await tocarEm(caixa(/^20h/));
    await revisar();
    await salvar();
    await tocar('remedio-prescricao-conferi');
    await passar(ASSENTAR_MS);
    expect(tela().queryByTestId('remedio-prescricao-salvar')).toBeNull();
    expect(texto('Os horários mudaram')).toBeTruthy();
    expect(caixa(/^21h/)).not.toBeChecked();
    await tocarEm(caixa(/^21h/));
    await revisar();
    await salvar();
    expect(corpo(1)).toMatchObject({ quantidade: '2', horarios: ['09:00', '21:00'], horarios_primeiro_dia: ['21:00'] });
  });

  it('depois de tentativa sem resposta, diz que a atual pode ser a dela', async () => {
    gravar.mockRejectedValueOnce(new SemRede()).mockImplementationOnce(async () => {
      trocar();
      throw new FalhaDaApi(409, 'prescricao_desatualizada');
    });
    await abrir();
    await mudarDose();
    await revisar();
    await salvar();
    await salvar();
    expect(texto(/Pode ter sido a sua tentativa anterior/)).toBeTruthy();
  });
});

describe('ate quando', () => {
  const ATE_30 = { ...fixa, fim: '2026-12-30' };

  it('no cadastro, começa sem escolha e exige uma', async () => {
    await abrir([], { modo: 'nova' });
    await tipo(/^Fixa/);
    await escrever(DOSE, '1');
    await novaHora('8:00');
    await botao('Todos os dias');
    expect(tela().getByRole('radio', { name: 'Uso contínuo' })).not.toBeChecked();
    expect(tela().getByRole('radio', { name: 'Até uma data' })).not.toBeChecked();
    await revisar();
    expect(texto('Escolha até quando vale.')).toBeTruthy();
    await opcao('Uso contínuo');
    await revisar();
    expect(tela().getByLabelText('Até: uso contínuo')).toBeTruthy();
    await salvar();
    expect(corpo()).not.toHaveProperty('fim');
  });

  it('no cadastro, a data não vem pronta, hoje serve e ontem não', async () => {
    await abrir([], { modo: 'nova' });
    await tipo(/^Fixa/);
    await escrever(DOSE, '1');
    await novaHora('20:00');
    await botao('Todos os dias');
    await opcao('Até uma data');
    await revisar();
    expect(texto('Escolha o último dia com dose.')).toBeTruthy();
    await escolherDia('21 de dezembro de 2026');
    expect(texto(/^Esta dose começa em 22 de dezembro/)).toBeTruthy();
    await revisar();
    expect(tela().queryByTestId('remedio-prescricao-revisao')).toBeNull();
    await escolherDia('22 de dezembro de 2026, hoje');
    await revisar();
    expect(tela().getByLabelText('Até: 22 de dezembro')).toBeTruthy();
    await salvar();
    expect(corpo().fim).toBe('2026-12-22');
  });

  it('a alteração mantém o fim da atual', async () => {
    await abrir([ATE_30]);
    expect(texto('Hoje vale: 1 comprimido, 8h e 20h, até 30 de dezembro')).toBeTruthy();
    await mudarDose();
    await revisar();
    expect(tela().getByLabelText('Até: 30 de dezembro')).toBeTruthy();
    await salvar();
    expect(corpo().fim).toBe('2026-12-30');
  });

  it('alterar só o fim conta como mudança, e a revisão mostra o que era', async () => {
    await abrir([ATE_30]);
    await escrever(MOTIVO, 'Contínuo');
    await opcao('Uso contínuo');
    await revisar();
    expect(texto('atual 30 de dezembro')).toBeTruthy();
    expect(texto('passa a ser uso contínuo')).toBeTruthy();
    await salvar();
    expect(corpo()).not.toHaveProperty('fim');
  });

  it('fim hoje não serve para amanhã, e serve para começar agora', async () => {
    await abrir([{ ...fixa, fim: '2026-12-22' }]);
    await mudarDose();
    expect(texto(/^Esta dose começa em 23 de dezembro/)).toBeTruthy();
    await revisar();
    expect(tela().queryByTestId('remedio-prescricao-revisao')).toBeNull();
    await opcao(AGORA);
    expect(texto(/^Esta dose começa em/)).toBeNull();
    await revisar();
    await salvar();
    expect(corpo()).toMatchObject({ comecar_agora: true, fim: '2026-12-22' });
  });

  it('422 em fim vai para o campo', async () => {
    gravar.mockRejectedValueOnce(new FalhaDaApi(422, 'entrada_invalida', 'fim'));
    await abrir([ATE_30]);
    await mudarDose();
    await revisar();
    await salvar();
    expect(tela().queryByTestId('remedio-prescricao-revisao')).toBeNull();
    expect(dentro('remedio-prescricao-fim').getByText(/^O servidor não aceitou/)).toBeTruthy();
  });
});

describe('cadastro', () => {
  it('na alteração, avisa de horário igual em outra série, também na revisão', async () => {
    const REPETIDO = 'Já existe dose neste horário';
    await abrir([fixa, { ...fixa, id: 'pre/9', serie_id: 'outra', horarios: ['12:00'] }], { prescricao: 'pre/1' });
    // A própria prescrição não conta.
    expect(texto(REPETIDO)).toBeNull();
    await novaHora('12:00');
    expect(texto(REPETIDO)).toBeTruthy();
    await escrever(MOTIVO, 'O médico mudou.');
    await revisar();
    expect(dentro('remedio-prescricao-revisao').getByText(REPETIDO)).toBeTruthy();
    await salvar();
    expect(gravar).toHaveBeenCalledTimes(1);
  });

  it('avisa de horário igual em outra, abre aquela, e deixa seguir', async () => {
    await abrir([fixa], { modo: 'nova' });
    expect(tela().getByRole('combobox', { name: 'Tipo de dose' })).toBeTruthy();
    expect(texto(MOTIVO)).toBeNull();
    expect(texto('Hoje valem só os horários que ainda não passaram.')).toBeTruthy();
    await tipo(/^Fixa/);
    await escrever(DOSE, '1');
    await opcao('Uso contínuo');
    await botao('Todos os dias');
    await novaHora('9:00');
    expect(texto('Já existe dose neste horário')).toBeNull();
    await novaHora('8:00');
    expect(texto('Já existe dose neste horário')).toBeTruthy();
    await botao('Mudar dose ou horário');
    // O que foi escrito não some sem pergunta.
    expect(mockRoteador.replace).not.toHaveBeenCalled();
    await botao('Sair sem salvar');
    expect(mockRoteador.replace).toHaveBeenCalledWith('/remedios/rem%2F1/prescricao?prescricao=pre%2F1');
    await revisar();
    await salvar();
    expect(gravar.mock.calls[0][0]).toBe('/api/pacientes/pac%2F1/remedios/rem%2F1/prescricoes');
    expect(corpo()).toMatchObject({ horarios: ['08:00', '09:00'] });
    expect(corpo()).not.toHaveProperty('motivo');
    expect(corpo()).not.toHaveProperty('comecar_agora');
  });

  it('nenhum dia vem marcado: o semanal não vira diário por esquecimento', async () => {
    await abrir([], { modo: 'nova' });
    await tipo(/^Fixa/);
    await escrever(DOSE, '1');
    await novaHora('8:00');
    await opcao('Uso contínuo');
    await revisar();
    expect(texto('Escolha um dia.')).toBeTruthy();
    await tocarEm(caixa('segunda'));
    await revisar();
    await salvar();
    expect(corpo().dias_semana).toEqual([1]);
  });

  it('de se necessário para fixa, os dias também são escolhidos', async () => {
    await abrir([seNecessario]);
    await tipo(/^Fixa/);
    expect(caixa('segunda')).not.toBeChecked();
    await botao('Todos os dias');
    expect(caixa('segunda')).toBeChecked();
    expect(tela().queryByRole('button', { name: 'Todos os dias' })).toBeNull();
  });

  it('a que já terminou não conta como horário igual', async () => {
    await abrir([{ ...fixa, fim: '2026-12-10' }], { modo: 'nova' });
    await tipo(/^Fixa/);
    await novaHora('8:00');
    await botao('Todos os dias');
    expect(texto('Já existe dose neste horário')).toBeNull();
  });

  it('horário repetido não entra, e a tela diz por quê', async () => {
    await abrir();
    await novaHora('8:00');
    expect(texto('8h já está na lista.')).toBeTruthy();
  });
});

describe('envio', () => {
  it('sem resposta, repete com o mesmo id, e avisa se o que ficou é a primeira', async () => {
    gravar.mockRejectedValueOnce(new FalhaDaApi(503, 'erro_interno'));
    await abrir();
    await mudarDose('2');
    await revisar();
    await salvar();
    expect(texto('Não deu para saber se salvou')).toBeTruthy();
    await botao('Fechar');
    await mudarDose('4');
    gravar.mockResolvedValueOnce({ ...fixa, id: 'pre/2', quantidade: '2', inicio: '2026-12-23' });
    await revisar();
    await salvar();
    expect(corpo(1).id).toBe(corpo(0).id);
    expect(texto(/^A primeira tentativa já tinha salvado/)).toBeTruthy();
    // A tela não sai antes de a pessoa ver o que vale, e o texto não some sozinho.
    await passar(60_000);
    expect(mockRoteador.dismissTo).not.toHaveBeenCalled();
    const gravada = dentro('remedio-prescricao-gravada');
    expect(gravada.getByLabelText('Dose: 2 comprimidos')).toBeTruthy();
    expect(gravada.getByLabelText('Começa: 23 de dezembro')).toBeTruthy();
    expect(tela().queryByTestId('remedio-prescricao-salvar')).toBeNull();
    await botao('Mudar esta dose');
    expect(mockRoteador.replace).toHaveBeenCalledWith('/remedios/rem%2F1/prescricao?prescricao=pre%2F2');
  });

  it('gravada diferente: a folha diz os horários que ficaram para hoje', async () => {
    gravar.mockResolvedValueOnce({ ...fixa, id: 'pre/2', quantidade: '2', inicio: '2026-12-22', horarios_primeiro_dia: ['20:00'] });
    await abrir();
    await mudarDose('3');
    await revisar();
    await salvar();
    expect(dentro('remedio-prescricao-gravada').getByLabelText('Só em 22 de dezembro: 20h')).toBeTruthy();
  });

  it('gravada diferente: fechar a folha leva à ficha, sem enviar de novo', async () => {
    gravar.mockResolvedValueOnce({ ...fixa, id: 'pre/2', quantidade: '3', inicio: '2026-12-23' });
    await abrir();
    await mudarDose('2');
    await revisar();
    await salvar();
    expect(texto(/diferentes do que você conferiu/)).toBeTruthy();
    await botao('Fechar');
    expect(mockRoteador.dismissTo).toHaveBeenCalledWith('/remedios/rem%2F1');
    expect(gravar).toHaveBeenCalledTimes(1);
  });

  // Sem resposta às 23h58, gravada no dia 22, e repetida igual no dia 23.
  async function repetirDepoisDaMeiaNoite(agora: boolean, gravada: object) {
    jest.setSystemTime(new Date('2026-12-23T02:58:00Z'));
    gravar.mockRejectedValueOnce(new SemRede());
    await abrir();
    await mudarDose('2');
    if (agora) await opcao(AGORA);
    await revisar();
    await salvar();
    expect(texto('Não deu para saber se salvou')).toBeTruthy();
    jest.setSystemTime(new Date('2026-12-23T03:00:10Z'));
    await salvar();
    expect(texto('O dia virou')).toBeTruthy();
    gravar.mockResolvedValueOnce({ ...fixa, id: 'pre/2', quantidade: '2', ...gravada });
    await passar();
    await revisar();
    await salvar();
    expect(corpo(1)).toEqual(corpo(0));
  }

  it('começar agora repetido no dia seguinte: diz que a gravada é a da véspera', async () => {
    await repetirDepoisDaMeiaNoite(true, { inicio: '2026-12-22', horarios_primeiro_dia: [] });
    expect(texto(/o dia virou.*22 de dezembro.*Confira as doses de hoje/)).toBeTruthy();
    expect(texto('Dose e horários mudados. Valem a partir de agora')).toBeNull();
  });

  it('amanhã repetido no dia seguinte: diz que já vale hoje', async () => {
    await repetirDepoisDaMeiaNoite(false, { inicio: '2026-12-23' });
    expect(texto(/o dia virou.*23 de dezembro.*Confira as doses de hoje/)).toBeTruthy();
    expect(texto('Dose e horários mudados. Valem a partir de amanhã')).toBeNull();
  });

  it('o dia vira no caminho do primeiro envio: o recado traz o começo gravado', async () => {
    gravar.mockResolvedValueOnce({ ...fixa, id: 'pre/2', quantidade: '2', inicio: '2026-12-24' });
    await abrir();
    await mudarDose('2');
    await revisar();
    await salvar();
    expect(texto(/o dia virou.*24 de dezembro/)).toBeTruthy();
  });

  it('id em uso: id novo no próximo toque', async () => {
    gravar.mockRejectedValueOnce(new FalhaDaApi(409, 'id_em_uso'));
    await abrir();
    await mudarDose();
    await revisar();
    await salvar();
    expect(gravar).toHaveBeenCalledTimes(1);
    await salvar();
    expect(corpo(1).id).not.toBe(corpo(0).id);
  });

  it.each([
    [422, 'entrada_invalida', 'horarios_primeiro_dia', /^O servidor não aceitou este valor/],
    [403, 'proibido', undefined, 'Você não pode mudar esta dose'],
    [404, 'nao_encontrado', undefined, 'Dose e horários não encontrados'],
  ])('%s diz o motivo', async (status, codigo, detalhe, frase) => {
    gravar.mockRejectedValueOnce(new FalhaDaApi(status, codigo, detalhe));
    await abrir();
    await mudarDose();
    await opcao(AGORA);
    await revisar();
    await salvar();
    expect(texto(frase)).toBeTruthy();
  });
});

describe('rota', () => {
  const trocada = { ...fixa, substituida_por: 'pre/2', fim: '2026-12-22' };
  const atual = { ...fixa, id: 'pre/2', quantidade: '3', inicio: '2026-12-23' };

  it('a pedida que já foi trocada oferece a atual da série', async () => {
    await abrir([trocada, { ...fixa, id: 'pre/7', serie_id: 's7' }, atual], { prescricao: ['pre/1', 'x'] });
    expect(texto('Esta dose já foi trocada')).toBeTruthy();
    expect(tela().queryByLabelText(DOSE)).toBeNull();
    await botao('Mudar a dose atual');
    expect(mockRoteador.replace).toHaveBeenCalledWith('/remedios/rem%2F1/prescricao?prescricao=pre%2F2');
  });

  it('a pedida que não está na ficha leva de volta à ficha', async () => {
    await abrir([fixa], { prescricao: 'sumiu' });
    await botao('Voltar à ficha');
    expect(mockRoteador.dismissTo).toHaveBeenCalledWith('/remedios/rem%2F1');
  });

  it('sem parâmetro, altera a que vale hoje, e sem nenhuma, cadastra', async () => {
    await abrir([atual, { ...fixa, id: 'pre/7', serie_id: 's7', quantidade: '5' }]);
    expect(campo(DOSE).props.value).toBe('5');
    await rn.cleanup();
    cliente.clear();
    await abrir([]);
    expect(tela().getByRole('heading', { name: 'Cadastrar dose e horários' })).toBeTruthy();
  });

  it('a que já terminou não vale hoje: sem parâmetro cadastra, e pedida diz até quando valeu', async () => {
    const terminada = { ...fixa, fim: '2026-12-10' };
    await abrir([terminada]);
    expect(tela().getByRole('heading', { name: 'Cadastrar dose e horários' })).toBeTruthy();
    await rn.cleanup();
    cliente.clear();
    await abrir([terminada], { prescricao: 'pre/1' });
    expect(texto(/^Hoje vale/)).toBeNull();
    expect(texto('Valeu até 10 de dezembro: 1 comprimido, 8h e 20h')).toBeTruthy();
    expect(texto('Hoje termina na dose atual.')).toBeNull();
  });

  it('só abre com a leitura desta visita, e consulta nova não apaga o que foi escrito', async () => {
    cliente.setQueryData(['pac/1', 'remedios', 'rem/1'], losartana);
    let soltar: (dados: object) => void = () => undefined;
    ficha = () => new Promise((resolver) => (soltar = resolver));
    await abrir();
    expect(tela().queryByLabelText(DOSE)).toBeNull();
    await rn.act(async () => soltar({ ...losartana, prescricoes: [{ ...fixa, quantidade: '3' }] }));
    await passar();
    expect(campo(DOSE).props.value).toBe('3');
    await escrever(DOSE, '7');
    ficha = async () => ({ ...losartana, prescricoes: [trocada, atual] });
    await rn.act(async () => void cliente.invalidateQueries());
    await passar();
    expect(campo(DOSE).props.value).toBe('7');
  });

  it('sair com algo escrito pede confirmação', async () => {
    await abrir();
    await escrever(DOSE, '7');
    await botao('Voltar para Ficha do remédio');
    expect(texto('Sair sem salvar?')).toBeTruthy();
    expect(mockRoteador.dismissTo).not.toHaveBeenCalled();
  });
});

describe('voltar a usar', () => {
  const PARADA = {
    id: 'par/1',
    autor: ANA,
    parado_em: '2026-12-20T13:00:00Z',
    motivo: 'Reação na pele',
    desfazer_ate: '2026-12-21T13:00:00Z',
  };
  const ENCERRADA = { ...fixa, encerrada_em: '2026-12-20T13:00:00Z' };
  const ROTA_DOS_REMEDIOS = '/api/pacientes/pac%2F1/remedios/rem%2F1/prescricoes';
  const ROTA_DA_FICHA = '/remedios/rem%2F1';

  // Remédio parado: a ficha traz a parada e a dose que ela encerrou.
  async function abrirParada(prescricoes: object[] = [ENCERRADA], parametros: Record<string, string> = {}, ficha_: object = {}) {
    ficha = async () => ({ ...losartana, prescricoes: [], parada: { ...PARADA, prescricoes }, ...ficha_ });
    await abrir(undefined, parametros);
  }
  async function preencher(horario = '8:00') {
    await tipo(/^Fixa/);
    await escrever(DOSE, '1');
    await novaHora(horario);
    await botao('Todos os dias');
    await opcao('Uso contínuo');
  }
  const titulosVoltar = () => tela().getAllByText('Voltar a usar').length;

  it.each([{}, { modo: 'voltar' }, { modo: 'nova' }, { prescricao: 'pre/1' }] as Record<string, string>[])('ficha com parada abre o formulário de voltar: %j', async (parametros) => {
    await abrirParada(undefined, parametros);
    expect(titulosVoltar()).toBeGreaterThan(0);
    expect(tela().getByTestId('remedio-prescricao-antes')).toBeTruthy();
  });

  it('modo voltar sem parada na ficha mostra que o remédio já está em uso', async () => {
    await abrir([fixa], { modo: 'voltar' });
    expect(tela().getByTestId('remedio-prescricao-em-uso')).toBeTruthy();
    expect(texto('Este remédio já está em uso')).toBeTruthy();
    expect(texto('Veja na ficha a dose e os horários que valem agora.')).toBeTruthy();
    await tocarEm(tela().getByRole('button', { name: 'Ver a ficha' }));
    expect(mockRoteador.dismissTo).toHaveBeenCalledWith(ROTA_DA_FICHA);
  });

  it('a dose de antes aparece só para leitura, com o resumo de cada prescrição da parada', async () => {
    await abrirParada([ENCERRADA, { ...seNecessario, id: 'pre/2', encerrada_em: '2026-12-20T13:00:00Z' }]);
    const antes = dentro('remedio-prescricao-antes');
    expect(antes.getByText('Dose de antes')).toBeTruthy();
    expect(antes.getByText('1 comprimido, 8h e 20h')).toBeTruthy();
    expect(antes.getByText(/, só se necessário, a cada .+, até \d+ doses? por dia$/)).toBeTruthy();
    expect(texto('Copie da receita a dose de agora.')).toBeTruthy();
  });

  it('sem prescrição na parada, não há bloco de dose de antes', async () => {
    await abrirParada([]);
    expect(tela().queryByTestId('remedio-prescricao-antes')).toBeNull();
    expect(titulosVoltar()).toBeGreaterThan(0);
  });

  it('os campos nascem vazios, mesmo com a dose de antes na tela, e nenhum botão copia a dose', async () => {
    await abrirParada();
    // Sem tipo escolhido, nem o campo da dose existe.
    expect(tela().queryByLabelText(DOSE)).toBeNull();
    await tipo(/^Fixa/);
    expect(campo(DOSE).props.value ?? '').toBe('');
    expect(dentro('remedio-prescricao-horarios').queryAllByRole('button', { name: /^Tirar/ })).toHaveLength(0);
    expect(tela().queryByRole('button', { name: /copi/i })).toBeNull();
    expect(tela().queryByRole('button', { name: /usar a dose de antes/i })).toBeNull();
  });

  it('dose com horário igual ao de prescrição da parada não recebe aviso de conflito', async () => {
    await abrirParada([ENCERRADA], {}, { prescricoes: [ENCERRADA] });
    await preencher('8:00');
    expect(tela().queryByText('Já existe dose neste horário')).toBeNull();
  });

  it('o botão da tela é Revisar dose e horários, e a folha traz Voltar a usar', async () => {
    await abrirParada();
    await preencher();
    await revisar();
    expect(tela().getByTestId('remedio-prescricao-revisao')).toBeTruthy();
    expect(tela().getByTestId('remedio-prescricao-salvar')).toBeTruthy();
    expect(tela().getByRole('button', { name: 'Voltar a usar' })).toBeTruthy();
  });

  it('envio: POST com o corpo da dose nova e o id da parada, sem confirma_nome', async () => {
    await abrirParada();
    await preencher();
    await revisar();
    await salvar();
    expect(gravar).toHaveBeenCalledTimes(1);
    expect(gravar.mock.calls[0][0]).toBe(ROTA_DOS_REMEDIOS);
    expect(corpo()).toEqual({
      id: corpo().id,
      parada: 'par/1',
      tipo: 'fixa',
      quantidade: '1',
      horarios: ['08:00'],
      dias_semana: [0, 1, 2, 3, 4, 5, 6],
    });
    expect(corpo()).not.toHaveProperty('confirma_nome');
    expect(mockRoteador.dismissTo).toHaveBeenCalledWith(ROTA_DA_FICHA);
  });

  it('sucesso: recado com o nome e volta à ficha', async () => {
    await abrirParada();
    await preencher();
    await revisar();
    await salvar();
    expect(texto('Losartana 50 mg voltou a ser usado')).toBeTruthy();
  });

  it('nome repetido: o botão passa a Voltar a usar mesmo assim e reenvia com confirma_nome e o mesmo id', async () => {
    gravar.mockRejectedValueOnce(new FalhaDaApi(409, 'nome_repetido'));
    await abrirParada();
    await preencher();
    await revisar();
    await salvar();
    expect(texto('Já existe outro remédio com este nome em uso')).toBeTruthy();
    expect(texto('Confira se não é o mesmo remédio. Com os dois em uso, as doses dos dois aparecem.')).toBeTruthy();
    await tocarEm(tela().getByRole('button', { name: 'Voltar a usar mesmo assim' }));
    expect(gravar).toHaveBeenCalledTimes(2);
    expect(corpo(1).confirma_nome).toBe(true);
    expect(corpo(1).id).toBe(corpo(0).id);
    expect(corpo(1).parada).toBe('par/1');
    expect(corpo(0)).not.toHaveProperty('confirma_nome');
  });

  it('nome repetido: a confirmação some quando a pessoa revisa de novo', async () => {
    gravar.mockRejectedValueOnce(new FalhaDaApi(409, 'nome_repetido'));
    await abrirParada();
    await preencher();
    await revisar();
    await salvar();
    await botao('Fechar');
    await escrever(DOSE, '2');
    await revisar();
    await salvar();
    expect(corpo(1)).not.toHaveProperty('confirma_nome');
  });

  it('remédio em uso depois de resposta: definitivo, leva à ficha', async () => {
    gravar.mockRejectedValueOnce(new FalhaDaApi(409, 'remedio_em_uso'));
    await abrirParada();
    await preencher();
    await revisar();
    await salvar();
    expect(texto('Outra pessoa já voltou a usar este remédio')).toBeTruthy();
    expect(texto('A sua dose não foi salva. Confira a ficha.')).toBeTruthy();
    await tocarEm(tela().getByRole('button', { name: 'Ver a ficha' }));
    expect(mockRoteador.dismissTo).toHaveBeenCalledWith(ROTA_DA_FICHA);
  });

  it('remédio em uso depois de tentativa sem resposta: texto de tentativa anterior', async () => {
    gravar.mockRejectedValueOnce(new SemRede()).mockRejectedValueOnce(new FalhaDaApi(409, 'remedio_em_uso'));
    await abrirParada();
    await preencher();
    await revisar();
    await salvar();
    await salvar();
    expect(texto('Este remédio já está em uso')).toBeTruthy();
    expect(texto('Pode ter sido a sua tentativa anterior. Confira a ficha.')).toBeTruthy();
    expect(gravar.mock.calls[1][1].id).toBe(gravar.mock.calls[0][1].id);
  });

  it('remédio parado: definitivo, com texto e leva à ficha', async () => {
    gravar.mockRejectedValueOnce(new FalhaDaApi(409, 'remedio_parado'));
    await abrirParada();
    await preencher();
    await revisar();
    await salvar();
    expect(texto('Este remédio parou de ser usado')).toBeTruthy();
    expect(texto('A dose e os horários não foram salvos. Confira a ficha.')).toBeTruthy();
    await tocarEm(tela().getByRole('button', { name: 'Ver a ficha' }));
    expect(mockRoteador.dismissTo).toHaveBeenCalledWith(ROTA_DA_FICHA);
  });

  // O reenvio devolve a primeira gravação, que outra pessoa pode ter encerrado no intervalo.
  it.each([
    ['parado de novo', async () => ({ ...losartana, prescricoes: [], parada: { ...PARADA, id: 'par/2', prescricoes: [] } }), 'Losartana 50 mg está parado. Confira a ficha.'],
    ['em uso com outra dose', async () => ({ ...losartana, prescricoes: [fixa], parada: null }), 'Losartana 50 mg já mudou depois da sua tentativa. Confira a ficha.'],
    ['sem leitura', async () => Promise.reject(new SemRede()), 'A dose de Losartana 50 mg que você salvou já não vale. Confira a ficha.'],
  ])('a gravação voltou encerrada, com o remédio %s: não diz que voltou', async (_, depois, recado) => {
    await abrirParada();
    await preencher();
    await revisar();
    gravar.mockImplementationOnce(async (_rota: string, enviado: object) => {
      ficha = depois as typeof ficha;
      return { ...fixa, ...enviado, encerrada_em: '2026-12-22T14:00:00Z' };
    });
    await salvar();
    expect(tela().queryByText(/voltou a ser usado/)).toBeNull();
    expect(texto(recado)).toBeTruthy();
    expect(mockRoteador.dismissTo).toHaveBeenCalledWith(ROTA_DA_FICHA);
  });

  it('sem internet: textos atuais, e o botão continua tentando', async () => {
    gravar.mockRejectedValueOnce(new SemRede());
    await abrirParada();
    await preencher();
    await revisar();
    await salvar();
    expect(texto('Não deu para saber se salvou')).toBeTruthy();
    expect(tela().getByRole('button', { name: 'Tentar de novo' })).toBeTruthy();
  });
});
