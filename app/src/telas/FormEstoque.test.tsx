import * as rn from '@testing-library/react-native';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { FalhaDaApi, SemRede } from '../api/cliente';
import RotaDoEstoque from '../app/remedios/[remedio]/estoque';
import { ProvedorDeRecado } from '../componentes/Recado';

const mockRoteador = { dismissTo: jest.fn(), push: jest.fn(), replace: jest.fn() };
const mockPedir = jest.fn();
const mockPaciente = { id: 'pac/1', papel: 'cuidadora', fuso: 'America/Sao_Paulo' };
const mockEfeitos = new Set<{ entrar: () => void; sair: () => void }>();
// Outra tela por cima: esta perde o foco e continua montada.
const mockSairDoFoco = () => [...mockEfeitos].forEach(({ sair }) => sair());
const mockVoltarAoFoco = () => [...mockEfeitos].forEach(({ entrar }) => entrar());
let mockParametros: Record<string, string | string[]>;

jest.mock('expo-router', () => {
  const { useEffect } = jest.requireActual('react');
  return {
    useRouter: () => mockRoteador,
    useLocalSearchParams: () => mockParametros,
    usePathname: () => '/remedios/rem/estoque',
    useFocusEffect: (efeito: () => undefined | (() => void)) =>
      useEffect(() => {
        let limpar: undefined | (() => void);
        const vida = {
          entrar: () => {
            limpar = efeito();
          },
          sair: () => {
            limpar?.();
            limpar = undefined;
          },
        };
        vida.entrar();
        mockEfeitos.add(vida);
        return () => {
          mockEfeitos.delete(vida);
          vida.sair();
        };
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
  focarTrecho: jest.fn(),
}));
jest.mock('react-native/Libraries/Utilities/useColorScheme', () => ({ __esModule: true, default: () => 'light' }));
jest.mock('@react-native-async-storage/async-storage', () => ({
  __esModule: true,
  default: { getItem: jest.fn(async () => null), setItem: jest.fn(async () => undefined) },
}));

const ANA = { id: 'ana', nome: 'Ana' };
const comprimidos = {
  id: 'rem/1',
  nome: 'Losartana 50 mg',
  unidade: 'comprimido',
  via: 'oral',
  rendimento: '30',
  validade_aberto_dias: null as number | null,
  exige_receita: false,
  prazo_aviso_dias: 10,
  saldo_minimo_doses: null,
  saldo: '12',
  dias_restantes: 6,
  doses_restantes: null,
  baixo: false,
  prescricoes: [],
  embalagem_aberta: null as object | null,
  ultimo_local: null,
};
const gotas = { ...comprimidos, nome: 'Dipirona gotas', unidade: 'gota', rendimento: '200', saldo: '150', validade_aberto_dias: 30 };
const frasco = { id: 'fr-1', aberta_em: '2026-12-10T12:00:00Z', vence_em: '2027-01-09', encerrada_em: null, autor: ANA };

// O relógio falso anda alguns milésimos a cada toque.
const AS_12H = expect.stringMatching(/^2026-12-22T15:00:00\.\d+Z$/);

type Corpo = Record<string, string | number>;
let ficha: () => Promise<object>;
let gravar: jest.Mock;
let cliente: QueryClient;

beforeEach(() => {
  // 12h em São Paulo.
  jest.useFakeTimers({ now: new Date('2026-12-22T15:00:00Z') });
  cliente = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
  for (const funcao of Object.values(mockRoteador)) funcao.mockReset();
  gravar = jest.fn();
  mockPedir.mockReset().mockImplementation((metodo: string, rota: string, corpo: Corpo) => (metodo === 'GET' ? ficha() : gravar(rota, corpo)));
});
afterEach(async () => {
  await rn.cleanup();
  cliente.clear();
  jest.useRealTimers();
});

const passar = (ms = 10) => rn.act(async () => void (await jest.advanceTimersByTimeAsync(ms)));
const Rota = () => (
  <QueryClientProvider client={cliente}>
    <ProvedorDeRecado>
      <RotaDoEstoque />
    </ProvedorDeRecado>
  </QueryClientProvider>
);
async function abrir(modo: string | string[] | undefined, remedio: object = comprimidos) {
  ficha = async () => remedio;
  mockParametros = { remedio: 'rem/1', ...(modo === undefined ? {} : { modo }) };
  await rn.render(<Rota />);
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
const botao = (nome: string) => tocarEm(tela().getByRole('button', { name: nome }));
const opcao = (nome: string | RegExp) => tocarEm(tela().getByRole('radio', { name: nome }));
const salvar = () => tocarEm(tela().getByTestId('remedio-estoque-acao'));
const saldo = () => rn.within(tela().getByTestId('remedio-estoque-saldo'));
const enviados = (): Corpo[] => gravar.mock.calls.map(([, corpo]) => corpo);
const entrou = (quantidade: string, saldoNovo = '72') => ({ id: 'x', quantidade, saldo: saldoNovo, dias_restantes: 9 });
const contou = (quantidade: string, diferenca: string) => ({ id: 'x', quantidade, diferenca, saldo: quantidade, dias_restantes: 9 });
const abriu = (corpo: Corpo, extra: object = {}) => ({ ...frasco, id: corpo.id, aberta_em: corpo.aberta_em, vence_em: '2027-01-21', ...extra });

describe('entrada', () => {
  it('duas embalagens mostram o total em unidades antes de salvar', async () => {
    await abrir('entrada');
    expect(tela().getByTestId('remedio-estoque-quantidade').props.value).toBe('1');
    expect(texto('1 embalagem de 30 comprimidos: 30 comprimidos')).toBeTruthy();
    await botao('Aumentar Embalagens');
    expect(texto('2 embalagens de 30 comprimidos: 60 comprimidos')).toBeTruthy();
    expect(gravar).not.toHaveBeenCalled();
  });

  it('a conta do total é exata', async () => {
    await abrir('entrada', { ...comprimidos, unidade: 'ml', rendimento: '0.7' });
    await escrever('Embalagens', '3');
    expect(texto('3 embalagens de 0,7 ml: 2,1 ml')).toBeTruthy();
  });

  it('salva e diz o que entrou e o saldo da resposta', async () => {
    gravar.mockResolvedValue(entrou('60'));
    const invalidar = jest.spyOn(cliente, 'invalidateQueries');
    await abrir('entrada');
    await escrever('Embalagens', '2');
    invalidar.mockClear();
    await salvar();
    expect(gravar).toHaveBeenCalledWith('/api/pacientes/pac%2F1/remedios/rem%2F1/entradas', {
      id: expect.any(String),
      embalagens: 2,
      ocorrido_em: AS_12H,
    });
    expect(texto('Entraram 60 comprimidos. Saldo de 72 comprimidos.')).toBeTruthy();
    expect(mockRoteador.dismissTo).toHaveBeenCalledWith('/remedios/rem%2F1');
    expect(invalidar.mock.calls.map(([filtro]) => filtro?.queryKey)).toEqual([
      ['pac/1', 'remedios'],
      ['pac/1', 'reposicoes'],
      ['pac/1', 'doses'],
    ]);
  });

  it.each([
    ['1,5', 'Escreva um número inteiro, sem vírgula.'],
    ['0', 'Escreva um número de 1 a 1000.'],
    ['1001', 'Escreva um número de 1 a 1000.'],
    ['', 'Escreva quantas embalagens entraram.'],
  ])('recusa %p', async (valor, frase) => {
    await abrir('entrada');
    await escrever('Embalagens', valor);
    await salvar();
    expect(texto(frase)).toBeTruthy();
    expect(texto('Falta corrigir um campo')).toBeTruthy();
    expect(gravar).not.toHaveBeenCalled();
  });

  it('total acima do que o servidor guarda é erro no campo', async () => {
    await abrir('entrada', { ...comprimidos, rendimento: '999999999' });
    await escrever('Embalagens', '2');
    await salvar();
    expect(texto(/O total ficou grande demais/)).toBeTruthy();
    expect(gravar).not.toHaveBeenCalled();
  });

  it('resposta diferente do conferido vira aviso, mesmo sem tentativa anterior', async () => {
    gravar.mockResolvedValue(entrou('56'));
    await abrir('entrada');
    await escrever('Embalagens', '2');
    await salvar();
    expect(texto(/^Entraram 56 comprimidos, e a tela mostrava 60 comprimidos\./)).toBeTruthy();
  });

  it('embalagem de outro tamanho leva ao cadastro', async () => {
    await abrir('entrada');
    await botao('Corrigir nome ou dados');
    expect(mockRoteador.push).toHaveBeenCalledWith('/remedios/rem%2F1/cadastro');
  });
});

describe('contagem de frasco', () => {
  it.each([
    ['Cheio', 'cheio', '600 gotas'],
    ['Três quartos', 'tres_quartos', '550 gotas'],
    ['Metade', 'metade', '500 gotas'],
    ['Um quarto', 'um_quarto', '450 gotas'],
    [/^Vazio/, 'vazio', '400 gotas'],
  ])('%s mais as fechadas', async (nome, fracao, total) => {
    gravar.mockResolvedValue(contou(total.split(' ')[0], '0'));
    await abrir('contagem', gotas);
    await escrever('Frascos fechados', '2');
    await opcao(nome);
    expect(texto(`Total contado: ${total}`)).toBeTruthy();
    await salvar();
    expect(gravar.mock.calls[0][0]).toBe('/api/pacientes/pac%2F1/remedios/rem%2F1/contagens');
    expect(enviados()[0]).toEqual({ id: expect.any(String), fechadas: 2, fracao, ocorrido_em: AS_12H });
  });

  it('nada vem escolhido, e os dois campos são pedidos', async () => {
    await abrir('contagem', gotas);
    expect(tela().getAllByRole('radio', { checked: true })).toHaveLength(1);
    expect(tela().getByRole('radio', { name: 'Por frasco', checked: true })).toBeTruthy();
    await salvar();
    expect(texto('Escreva quantos frascos fechados há. Se não há nenhum, escreva 0.')).toBeTruthy();
    expect(texto('Escolha quanto resta.')).toBeTruthy();
    expect(gravar).not.toHaveBeenCalled();
  });

  it('arredonda como o servidor, em três casas', async () => {
    await abrir('contagem', { ...gotas, unidade: 'ml', rendimento: '1.25' });
    await escrever('Frascos fechados', '0');
    await opcao('Um quarto');
    expect(texto('Total contado: 0,313 ml')).toBeTruthy();
  });

  it('a troca de forma envia só a forma escolhida', async () => {
    gravar.mockResolvedValue(contou('0', '-150'));
    await abrir('contagem', gotas);
    await escrever('Frascos fechados', '2');
    await opcao('Em gotas');
    await escrever('Quantas gotas há agora', '0');
    await salvar();
    expect(enviados()[0]).toEqual({ id: expect.any(String), quantidade: '0', ocorrido_em: expect.any(String) });
  });
});

describe('diferenca', () => {
  it.each([
    ['9', '-3', '12 comprimidos', 'faltam 3 comprimidos'],
    ['15', '3', '12 comprimidos', 'sobram 3 comprimidos'],
    ['12', '0', '12 comprimidos', 'bateu com o app'],
    ['2', '5', '-3 comprimidos', 'sobram 5 comprimidos'],
    ['1', '-1', '2 comprimidos', 'falta 1 comprimido'],
  ])('contado %s com diferença %s', async (contado, diferenca, tinha, frase) => {
    gravar.mockResolvedValue(contou(contado, diferenca));
    // O saldo guardado é outro: a diferença é a da resposta.
    await abrir('contagem', { ...comprimidos, saldo: '99' });
    await escrever('Quantos comprimidos há agora', contado);
    await salvar();
    const resultado = rn.within(tela().getByTestId('remedio-estoque-resultado'));
    expect(resultado.getByLabelText(`O app tinha: ${tinha}`)).toBeTruthy();
    expect(resultado.getByLabelText(`Diferença: ${frase}`)).toBeTruthy();
    expect(mockRoteador.dismissTo).not.toHaveBeenCalled();
    // Um segundo toque no lugar de Salvar não pode fechar o resultado.
    expect(tela().queryByTestId('remedio-estoque-acao')).toBeNull();
    await botao('Ver a ficha');
    expect(mockRoteador.dismissTo).toHaveBeenCalledWith('/remedios/rem%2F1');
  });

  it('campo vazio não vira zero', async () => {
    await abrir('contagem');
    await salvar();
    expect(texto('Escreva quanto há agora. Se acabou, escreva 0.')).toBeTruthy();
    expect(gravar).not.toHaveBeenCalled();
  });

  it('a primeira tentativa gravada é a que ficou, e dá para contar de novo', async () => {
    gravar.mockRejectedValueOnce(new SemRede()).mockResolvedValue(contou('9', '-3'));
    await abrir('contagem');
    await escrever('Quantos comprimidos há agora', '9');
    await salvar();
    await escrever('Quantos comprimidos há agora', '10');
    await salvar();
    expect(texto('A primeira tentativa é a que ficou')).toBeTruthy();
    await botao('Contar de novo');
    await escrever('Quantos comprimidos há agora', '10');
    await salvar();
    expect(enviados()[2].id).not.toBe(enviados()[0].id);
  });
});

describe('abertura', () => {
  it('RF-38: mostra quando o frasco vence', async () => {
    gravar.mockImplementation(async (_rota, corpo) => abriu(corpo));
    await abrir('abertura', { ...gotas, embalagem_aberta: frasco });
    expect(texto('Vence em 21 de janeiro de 2027')).toBeTruthy();
    expect(texto(/^O frasco em uso, aberto em 10 de dezembro, às 9h, deixa de estar em uso\./)).toBeTruthy();
    expect(texto(/não altera o saldo/)).toBeTruthy();
    await salvar();
    expect(gravar).toHaveBeenCalledWith('/api/pacientes/pac%2F1/remedios/rem%2F1/aberturas', {
      id: expect.any(String),
      aberta_em: '2026-12-22T15:00:00Z',
    });
    expect(texto('Abertura salva. Vence em 21 de janeiro de 2027.')).toBeTruthy();
  });

  it('o dia é o do paciente, e prazo passado diz venceu', async () => {
    jest.setSystemTime(new Date('2026-12-23T01:00:00Z'));
    await abrir('abertura', { ...gotas, validade_aberto_dias: 1 });
    expect(texto('Vence em 23 de dezembro')).toBeTruthy();
    await tocarEm(tela().getByRole('button', { name: /^Dia: / }));
    await tocarEm(tela().getByRole('button', { name: /^20 de dezembro/ }));
    expect(texto('Venceu em 21 de dezembro')).toBeTruthy();
  });

  it('sem validade no cadastro, diz que não há prazo', async () => {
    await abrir('abertura', { ...gotas, validade_aberto_dias: null });
    expect(texto(/^Os dados do remédio não dizem quanto dura depois de aberto/)).toBeTruthy();
    await botao('Corrigir nome ou dados');
    expect(mockRoteador.push).toHaveBeenCalledWith('/remedios/rem%2F1/cadastro');
  });

  it.each([
    ['12:30', 'Esta hora ainda não chegou.'],
    ['', 'Escreva a hora em que foi aberto.'],
    ['08:00', 'O frasco em uso foi aberto em 22 de dezembro, às 9h. Escolha um momento depois desse.'],
  ])('hora %p é erro no campo', async (hora, frase) => {
    await abrir('abertura', { ...gotas, embalagem_aberta: { ...frasco, aberta_em: '2026-12-22T12:00:00Z' } });
    await escrever('Hora', hora);
    await salvar();
    expect(texto(frase)).toBeTruthy();
    expect(gravar).not.toHaveBeenCalled();
  });

  it('outro frasco aberto depois deste: avisa que ele já não está em uso', async () => {
    gravar.mockImplementation(async (_rota, corpo) => abriu(corpo, { encerrada_em: '2026-12-22T15:01:00Z' }));
    await abrir('abertura', gotas);
    await salvar();
    expect(texto('Abertura salva, mas outro frasco já foi aberto depois deste. Confira a ficha.')).toBeTruthy();
  });

  it('erro na hora depois de tentativa sem resposta: a dúvida continua à vista', async () => {
    gravar.mockRejectedValueOnce(new SemRede());
    await abrir('abertura', gotas);
    await salvar();
    await escrever('Hora', '12:30');
    await salvar();
    expect(texto('Esta hora ainda não chegou.')).toBeTruthy();
    expect(texto(/^Uma tentativa anterior pode ter salvado a abertura\./)).toBeTruthy();
  });

  it('resposta com outra hora vira aviso', async () => {
    gravar.mockRejectedValueOnce(new SemRede()).mockImplementation(async (_rota, corpo) => abriu(corpo, { aberta_em: '2026-12-22T15:00:00Z' }));
    await abrir('abertura', gotas);
    // A ficha já traz o frasco que a tentativa sem resposta gravou.
    ficha = async () => ({ ...gotas, embalagem_aberta: { ...frasco, id: enviados()[0].id, aberta_em: '2026-12-22T15:00:00Z' } });
    await salvar();
    await escrever('Hora', '11:00');
    await salvar();
    expect(texto(/^A primeira tentativa já tinha salvado a abertura em 22 de dezembro, às 12h\./)).toBeTruthy();
  });
});

describe('dois toques em salvar', () => {
  it('no mesmo instante, envia uma vez', async () => {
    gravar.mockReturnValue(new Promise(() => undefined));
    await abrir('entrada');
    const acao = tela().getByTestId('remedio-estoque-acao');
    const { onClick } = acao.props;
    await rn.act(async () => {
      onClick({ stopPropagation: () => undefined });
      onClick({ stopPropagation: () => undefined });
    });
    await passar();
    expect(gravar).toHaveBeenCalledTimes(1);
  });

  it('o mesmo id e o mesmo instante vão nos dois envios, mesmo depois da meia-noite', async () => {
    jest.setSystemTime(new Date('2026-12-23T02:58:00Z'));
    gravar.mockRejectedValueOnce(new SemRede()).mockResolvedValue(entrou('30', '42'));
    await abrir('entrada');
    await salvar();
    expect(texto('Não deu para saber se salvou')).toBeTruthy();
    expect(texto(/^A tentativa de 22 de dezembro, às 23h58, pode ter salvado\./)).toBeTruthy();
    jest.setSystemTime(new Date('2026-12-23T03:05:00Z'));
    await salvar();
    expect(enviados()[1]).toEqual(enviados()[0]);
    expect(texto('Entraram 30 comprimidos. Saldo de 42 comprimidos. Vale para 22 de dezembro, às 23h58.')).toBeTruthy();
  });

  it('quantidade alterada depois da dúvida: avisa que a primeira é a que ficou', async () => {
    gravar.mockRejectedValueOnce(new FalhaDaApi(500, 'erro_interno')).mockResolvedValue(entrou('30', '42'));
    await abrir('entrada');
    await salvar();
    await escrever('Embalagens', '2');
    await salvar();
    expect(enviados()[1].id).toBe(enviados()[0].id);
    expect(texto(/^A primeira tentativa já tinha salvado: entraram 30 comprimidos\. O que você mudou depois não entrou\./)).toBeTruthy();
  });

  it('resposta 200 que não é da API também deixa dúvida', async () => {
    gravar.mockRejectedValue(new FalhaDaApi(200, 'erro_desconhecido'));
    await abrir('entrada');
    await salvar();
    expect(texto('Não deu para saber se salvou')).toBeTruthy();
  });

  it('recusa certa solta o instante: a próxima vale na hora do toque', async () => {
    gravar.mockRejectedValueOnce(new FalhaDaApi(422, 'entrada_invalida', 'embalagens')).mockResolvedValue(entrou('30'));
    await abrir('entrada');
    await salvar();
    expect(texto('O servidor não aceitou este valor. Confira e salve de novo.')).toBeTruthy();
    jest.setSystemTime(new Date('2026-12-22T16:00:00Z'));
    await salvar();
    expect(enviados()[1]).toMatchObject({ id: enviados()[0].id, ocorrido_em: '2026-12-22T16:00:00.000Z' });
  });

  it('id em uso: id novo só no próximo toque', async () => {
    gravar.mockRejectedValueOnce(new FalhaDaApi(409, 'id_em_uso')).mockResolvedValue(entrou('30'));
    await abrir('entrada');
    await salvar();
    expect(gravar).toHaveBeenCalledTimes(1);
    await salvar();
    expect(enviados()[1].id).not.toBe(enviados()[0].id);
  });
});

describe('recusa', () => {
  it.each([
    [new FalhaDaApi(422, 'entrada_invalida', 'ocorrido_em'), 'O relógio do aparelho parece errado'],
    [new FalhaDaApi(403, 'proibido'), 'Você não pode mexer neste estoque'],
    [new FalhaDaApi(404, 'nao_encontrado'), 'Remédio não encontrado'],
    [new FalhaDaApi(400, 'outro'), 'Não salvou'],
  ])('%s diz o motivo', async (erro, titulo) => {
    gravar.mockRejectedValue(erro);
    await abrir('entrada');
    await salvar();
    expect(texto(titulo)).toBeTruthy();
  });

  it('depois de uma dúvida, a recusa não afirma que nada entrou', async () => {
    gravar.mockRejectedValueOnce(new SemRede()).mockRejectedValue(new FalhaDaApi(403, 'proibido'));
    await abrir('entrada');
    await salvar();
    await salvar();
    expect(texto(/Uma tentativa anterior pode ter salvado/)).toBeTruthy();
    expect(texto(/Nada foi salvo/)).toBeNull();
  });

  it.each([
    [[new FalhaDaApi(403, 'proibido')], /^Não salvou a entrada de Losartana 50 mg\./],
    [[new FalhaDaApi(422, 'entrada_invalida', 'embalagens')], /^Não salvou a entrada de Losartana 50 mg\./],
    [[new SemRede()], /^Não deu para saber se salvou a entrada de Losartana 50 mg\./],
    [[new SemRede(), new FalhaDaApi(403, 'proibido')], /^Não deu para saber se salvou a entrada de Losartana 50 mg\./],
  ])('quem saiu durante o envio sabe o resultado (%#)', async (erros, frase) => {
    await abrir('entrada');
    for (const anterior of erros.slice(0, -1)) {
      gravar.mockRejectedValueOnce(anterior);
      await salvar();
    }
    let recusar: (erro: Error) => void = () => undefined;
    gravar.mockReturnValueOnce(new Promise((_, rejeitar) => (recusar = rejeitar)));
    await salvar();
    await rn.act(async () => mockSairDoFoco());
    await rn.act(async () => recusar(erros[erros.length - 1]));
    await passar();
    expect(texto(frase)).toBeTruthy();
  });

  it('quem saiu durante a contagem sabe a diferença', async () => {
    let responder: (dados: object) => void = () => undefined;
    gravar.mockReturnValueOnce(new Promise((resolver) => (responder = resolver)));
    await abrir('contagem');
    await escrever('Quantos comprimidos há agora', '9');
    await salvar();
    await rn.act(async () => mockSairDoFoco());
    await rn.act(async () => responder(contou('9', '-3')));
    await passar();
    expect(texto('Contagem de Losartana 50 mg salva: faltam 3 comprimidos.')).toBeTruthy();
  });
});

describe('saldo e saída', () => {
  it.each(['entrada', 'contagem', 'abertura'])('%s mostra o nome e o saldo do app', async (modo) => {
    await abrir(modo, { ...gotas, saldo: '-5' });
    expect(texto('Dipirona gotas')).toBeTruthy();
    expect(saldo().getByText('Saldo negativo de 5 gotas. Conte o que tem.')).toBeTruthy();
  });

  it('ao voltar o foco, o saldo atualiza sem apagar o que foi escrito', async () => {
    await abrir('entrada');
    await escrever('Embalagens', '3');
    ficha = async () => ({ ...comprimidos, saldo: '11' });
    await rn.act(async () => mockSairDoFoco());
    await rn.act(async () => mockVoltarAoFoco());
    await passar();
    expect(saldo().getByText('Saldo de 11 comprimidos')).toBeTruthy();
    expect(tela().getByTestId('remedio-estoque-quantidade').props.value).toBe('3');
  });

  it('sem nada escrito sai direto', async () => {
    await abrir('contagem');
    await botao('Voltar para Ficha do remédio');
    expect(mockRoteador.dismissTo).toHaveBeenCalledWith('/remedios/rem%2F1');
  });

  it('com algo escrito, a saída pede confirmação', async () => {
    await abrir('contagem');
    await escrever('Quantos comprimidos há agora', '3');
    await botao('Voltar para Ficha do remédio');
    expect(mockRoteador.dismissTo).not.toHaveBeenCalled();
    await botao('Sair sem salvar');
    expect(mockRoteador.dismissTo).toHaveBeenCalledWith('/remedios/rem%2F1');
  });

  it('tentativa sem resposta também segura a saída', async () => {
    gravar.mockRejectedValue(new SemRede());
    await abrir('entrada');
    await salvar();
    await botao('Voltar para Ficha do remédio');
    expect(texto('Sair sem salvar?')).toBeTruthy();
    expect(texto(/^Não deu para saber se salvou\. Confira/)).toBeTruthy();
  });

  it('depois de salvo, não pede', async () => {
    gravar.mockResolvedValue(contou('9', '-3'));
    await abrir('contagem');
    await escrever('Quantos comprimidos há agora', '9');
    await salvar();
    await botao('Voltar para Ficha do remédio');
    expect(mockRoteador.dismissTo).toHaveBeenCalledWith('/remedios/rem%2F1');
  });
});

describe('rota', () => {
  it.each([undefined, 'outro', 'toString'])('modo %p oferece os três', async (modo) => {
    await abrir(modo);
    expect(tela().queryByTestId('remedio-estoque-acao')).toBeNull();
    expect(saldo().getByText('Saldo de 12 comprimidos')).toBeTruthy();
    expect(tela().getByRole('button', { name: 'Chegou remédio' })).toBeTruthy();
    expect(tela().getByRole('button', { name: 'Abrir frasco' })).toBeTruthy();
    await botao('Contar o que tem');
    expect(mockRoteador.replace).toHaveBeenCalledWith('/remedios/rem%2F1/estoque?modo=contagem');
  });

  it('modo em lista usa o primeiro', async () => {
    await abrir(['abertura', 'entrada']);
    expect(tela().getByRole('heading', { name: 'Abrir frasco' })).toBeTruthy();
  });

  it('remédio não encontrado', async () => {
    ficha = async () => Promise.reject(new FalhaDaApi(404, 'nao_encontrado'));
    mockParametros = { remedio: 'rem/1', modo: 'entrada' };
    await rn.render(<Rota />);
    await passar();
    expect(texto('Remédio não encontrado')).toBeTruthy();
  });

  it('dado guardado não abre o formulário antes da leitura desta visita', async () => {
    cliente.setQueryData(['pac/1', 'remedios', 'rem/1'], comprimidos, { updatedAt: Date.now() - 60_000 });
    ficha = () => new Promise(() => undefined);
    mockParametros = { remedio: 'rem/1', modo: 'entrada' };
    await rn.render(<Rota />);
    await passar();
    expect(tela().queryByTestId('remedio-estoque-acao')).toBeNull();
  });
});
