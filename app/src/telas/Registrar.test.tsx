import * as React from 'react';
import { AccessibilityInfo, BackHandler, Platform } from 'react-native';
import * as rn from '@testing-library/react-native';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { FalhaDaApi, SemRede } from '../api/cliente';
import { ProvedorDeRecado } from '../componentes/Recado';
import { Registrar } from './Registrar';

const mockRoteador = { dismissTo: jest.fn() };
const mockParametros: { tipo?: string } = {};
const mockEnviar = jest.fn();
const mockRegistros = jest.fn();
let mockFoco: { entrar: () => void; sair: () => void };
const mockPaciente = { id: 'pac-1', papel: 'cuidadora', fuso: 'America/Manaus' };

jest.mock('expo-router', () => {
  const { useEffect } = jest.requireActual('react');
  return {
    useRouter: () => mockRoteador,
    useLocalSearchParams: () => mockParametros,
    usePathname: () => '/registrar',
    Link: ({ children }: { children: unknown }) => children,
    // Todo efeito de foco da tela, para o teste tirar e devolver o foco.
    useFocusEffect: (efeito: () => undefined | (() => void)) =>
      useEffect(() => {
        let sair = efeito();
        const anterior = mockFoco;
        mockFoco = {
          sair: () => {
            anterior?.sair();
            sair?.();
            sair = undefined;
          },
          entrar: () => {
            anterior?.entrar();
            sair = efeito();
          },
        };
        return () => sair?.();
      }, [efeito]),
  };
});
jest.mock('../api/cliente', () => ({
  ...jest.requireActual('../api/cliente'),
  usarPaciente: () => mockPaciente,
}));
jest.mock('../api/sessao', () => ({ usarSessao: () => ({ estado: 'dentro', eu: { usuario: { id: 'bia' } } }) }));
jest.mock('../api/fila', () => ({ enviar: (...args: unknown[]) => mockEnviar(...args) }));
jest.mock('../api/consultas', () => ({ usarRegistros: (...args: unknown[]) => mockRegistros(...args) }));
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

// 13h30 em Manaus, onde a pessoa cuidada mora: a refeição da hora é o almoço. O fuso é outro de
// propósito: nem o desta máquina, nem UTC.
const AGORA = '2026-12-22T17:30:00Z';
let cliente: QueryClient;

async function montar() {
  const tela = await rn.render(
    <QueryClientProvider client={cliente}>
      <ProvedorDeRecado>
        <Registrar />
      </ProvedorDeRecado>
    </QueryClientProvider>,
  );
  await rn.screen.findByRole('radio', { name: 'Refeição' });
  return tela;
}

// O recado mora no layout e continua na tela depois que Registrar fecha.
async function montarComSaida() {
  const arvore = (aberta: boolean) => (
    <QueryClientProvider client={cliente}>
      <ProvedorDeRecado>{aberta ? <Registrar /> : null}</ProvedorDeRecado>
    </QueryClientProvider>
  );
  const tela = await rn.render(arvore(true));
  return { fecharRegistrar: () => tela.rerender(arvore(false)) };
}

beforeEach(() => {
  jest.useFakeTimers({ now: new Date(AGORA) });
  cliente = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
  mockParametros.tipo = undefined;
  mockFoco = { entrar: () => undefined, sair: () => undefined };
  mockRoteador.dismissTo.mockReset();
  mockEnviar.mockReset().mockResolvedValue('gravado');
  mockRegistros.mockReset().mockReturnValue(consulta([]));
});

afterEach(() => {
  jest.useRealTimers();
});

const consulta = (itens: object[]) => ({
  data: { itens, proximo_cursor: null },
  isError: false,
  isFetching: false,
  fetchStatus: 'idle',
});

const relato = {
  id: 'r-1',
  tipo: 'refeicao',
  autor: { id: 'ana', nome: 'Ana' },
  ocorrido_em: '2026-12-22T15:10:00Z',
  dados: { refeicao: 'almoco', comeu: 'metade' },
  dose: null,
  anulacao: null,
};

const tocar = (papel: 'radio' | 'button' | 'checkbox', nome: string) => rn.fireEvent.press(rn.screen.getByRole(papel, { name: nome }));
const salvar = () => rn.fireEvent.press(rn.screen.getByTestId('registrar-acao'));
const escrever = (campo: string, texto: string) => rn.fireEvent.changeText(rn.screen.getByLabelText(campo), texto);
async function escolherHora(hora: string): Promise<void> {
  await escrever('Hora', hora);
  await rn.fireEvent(rn.screen.getByLabelText('Hora'), 'blur');
}
function envioPreso(): { concluir: (valor: string) => Promise<void>; recusar: (erro: Error) => Promise<void> } {
  let resolver!: (valor: string) => void;
  let rejeitar!: (erro: Error) => void;
  mockEnviar.mockReturnValueOnce(
    new Promise((ok, falha) => {
      resolver = ok;
      rejeitar = falha;
    }),
  );
  return { concluir: (valor) => rn.act(async () => resolver(valor)), recusar: (erro) => rn.act(async () => rejeitar(erro)) };
}
const corpo = (vez = 0) => mockEnviar.mock.calls[vez][0].corpo;

describe('Registrar', () => {
  it.each([
    ['refeicao', 'Refeição'],
    ['sono', 'Sono'],
    ['nao_existe', 'Refeição'],
    ['dose', 'Refeição'],
  ])('?tipo=%s abre em %s', async (tipo, rotulo) => {
    mockParametros.tipo = tipo;
    await montar();
    expect(rn.screen.getByRole('radio', { name: rotulo, checked: true })).toBeTruthy();
  });

  it('tres toques: a resposta e Salvar gravam a refeição da hora', async () => {
    await montar();
    await tocar('radio', 'Metade');
    await salvar();

    expect(mockEnviar).toHaveBeenCalledTimes(1);
    const [envio] = mockEnviar.mock.calls[0];
    expect(envio.rota).toBe('/api/pacientes/pac-1/registros');
    expect(envio.corpo).toEqual({
      id: envio.id,
      tipo: 'refeicao',
      ocorrido_em: expect.any(String),
      dados: { refeicao: 'almoco', comeu: 'metade' },
    });
    expect(Date.parse(envio.corpo.ocorrido_em)).toBe(Date.parse(AGORA));
    expect(mockRoteador.dismissTo).toHaveBeenCalledWith('/');
    expect(rn.screen.getByText('Almoço, comeu metade, às 13h30')).toBeTruthy();
  });

  it.each([
    ['Higiene', 'Banho', 'higiene', { opcao: 'banho' }],
    ['Evacuação', 'Mole', 'evacuacao', { opcao: 'mole' }],
    ['Sono', 'Acordou', 'sono', { opcao: 'acordou' }],
    ['Diário', 'Bem', 'diario', { como_passou: 'bem' }],
    ['Ocorrência', 'Queda', 'ocorrencia', { ocorrencia: 'queda' }],
    ['Líquido', null, 'liquido', { ml: 200 }],
  ])('todos os tipos: %s leva a resposta e o texto escrito antes da troca', async (rotulo, resposta, tipo, dados) => {
    await montar();
    await escrever('Observação', 'no quarto');
    await tocar('radio', rotulo);
    if (resposta) await tocar('radio', resposta);
    await salvar();
    expect(corpo()).toMatchObject({ tipo, dados, texto: 'no quarto' });
  });

  it('sinal vital: pressão digitada chega inteira', async () => {
    mockParametros.tipo = 'sinal_vital';
    await montar();
    await rn.fireEvent.press(rn.screen.getByRole('combobox', { name: 'Qual sinal' }));
    await rn.fireEvent.press(rn.screen.getByRole('option', { name: 'Pressão' }));
    await rn.fireEvent.changeText(rn.screen.getByLabelText('Sistólica em mmHg'), '130');
    await rn.fireEvent.changeText(rn.screen.getByLabelText('Diastólica em mmHg'), '80');
    await salvar();
    expect(corpo().dados).toEqual({ medida: 'pressao', sistolica: 130, diastolica: 80 });
  });

  it('dose: escolher explica, e o botão leva a Hoje, onde a pessoa escolhe qual', async () => {
    await montar();
    await tocar('radio', 'Dose');
    // Pelo teclado, a seta já escolhe: escolher não pode tirar a pessoa da tela.
    expect(mockRoteador.dismissTo).not.toHaveBeenCalled();
    expect(rn.screen.queryByRole('button', { name: 'Salvar' })).toBeNull();
    await tocar('button', 'Ver doses de hoje');
    expect(mockRoteador.dismissTo).toHaveBeenCalledWith('/');
    expect(mockEnviar).not.toHaveBeenCalled();
  });

  it('relato anterior: mostra quem, quando e o quê, sem o anulado', async () => {
    mockRegistros.mockReturnValue(
      consulta([relato, { ...relato, id: 'r-2', autor: { id: 'rita', nome: 'Rita' }, anulacao: { motivo: 'engano' } }]),
    );
    await montar();
    expect(mockRegistros).toHaveBeenLastCalledWith('pac-1', { dia: '2026-12-22', tipo: 'refeicao', refeicao: 'almoco' });
    expect(rn.screen.getByText('Ana, às 11h10: comeu metade')).toBeTruthy();
    expect(rn.screen.getByText(/os dois relatos ficam visíveis/)).toBeTruthy();
    expect(rn.screen.queryByText(/Rita/)).toBeNull();

    await rn.fireEvent.press(rn.screen.getByRole('combobox', { name: 'Qual refeição' }));
    await rn.fireEvent.press(rn.screen.getByRole('option', { name: 'Jantar' }));
    expect(mockRegistros).toHaveBeenLastCalledWith('pac-1', expect.objectContaining({ refeicao: 'jantar' }));
  });

  it('relato anterior: falha da consulta avisa e não impede salvar', async () => {
    mockRegistros.mockReturnValue({ ...consulta([]), data: undefined, isError: true });
    await montar();
    expect(rn.screen.getByText(/Não deu para conferir/)).toBeTruthy();
    await tocar('radio', 'Tudo');
    await salvar();
    expect(mockEnviar).toHaveBeenCalledTimes(1);
  });

  it('importante: a ocorrência marcada avisa o responsável', async () => {
    mockParametros.tipo = 'ocorrencia';
    await montar();
    await tocar('radio', 'Queda');
    await tocar('checkbox', 'Importante: avisar o responsável agora');
    await salvar();
    expect(corpo()).toMatchObject({ tipo: 'ocorrencia', importante: true });
  });

  it('importante: a marca não vai em outro tipo', async () => {
    mockParametros.tipo = 'ocorrencia';
    await montar();
    await tocar('checkbox', 'Importante: avisar o responsável agora');
    await tocar('radio', 'Sono');
    expect(rn.screen.queryByRole('checkbox')).toBeNull();
    await tocar('radio', 'Bem');
    await salvar();
    expect(corpo()).not.toHaveProperty('importante');
  });

  it('sem rede: a tela diz Não enviado, e não que salvou', async () => {
    mockEnviar.mockResolvedValue('pendente');
    await montar();
    await tocar('radio', 'Tudo');
    await salvar();
    expect(rn.screen.getByText(/^Não enviado: Almoço, comeu tudo/)).toBeTruthy();
    expect(mockRoteador.dismissTo).toHaveBeenCalledWith('/');
  });

  it('nao perde texto: a recusa mantém tudo, e a nova tentativa leva o mesmo id', async () => {
    mockEnviar.mockRejectedValueOnce(new FalhaDaApi(403, 'sem_permissao'));
    await montar();
    await tocar('radio', 'Tudo');
    await rn.fireEvent.changeText(rn.screen.getByLabelText('Observação'), 'no quarto');
    await salvar();
    expect(rn.screen.getByText('Não salvou')).toBeTruthy();
    expect(rn.screen.getByRole('radio', { name: 'Tudo', checked: true })).toBeTruthy();
    expect(rn.screen.getByDisplayValue('no quarto')).toBeTruthy();
    expect(mockRoteador.dismissTo).not.toHaveBeenCalled();

    await salvar();
    expect(corpo(1)).toEqual(corpo(0));
  });

  it('422: o campo do detalhe fica marcado', async () => {
    mockEnviar.mockRejectedValueOnce(new FalhaDaApi(422, 'entrada_invalida', 'ml'));
    mockParametros.tipo = 'liquido';
    await montar();
    await salvar();
    expect(rn.screen.getByText('Confira este campo.')).toBeTruthy();
    expect(rn.screen.getByText('Falta corrigir um campo')).toBeTruthy();
  });

  it('dois campos errados: o aviso conta os dois', async () => {
    mockParametros.tipo = 'sinal_vital';
    await montar();
    await rn.fireEvent.press(rn.screen.getByRole('combobox', { name: 'Qual sinal' }));
    await rn.fireEvent.press(rn.screen.getByRole('option', { name: 'Pressão' }));
    await salvar();
    expect(rn.screen.getByText('Falta corrigir 2 campos')).toBeTruthy();
  });

  it('sem resposta, não envia e diz o que falta', async () => {
    await montar();
    await salvar();
    expect(mockEnviar).not.toHaveBeenCalled();
    expect(rn.screen.getByText('Escolha quanto comeu.')).toBeTruthy();
  });

  it('hora: até 5 minutos no futuro passa, e mais que isso não', async () => {
    await montar();
    await tocar('radio', 'Tudo');
    const campo = rn.screen.getByLabelText('Hora');
    await rn.fireEvent.changeText(campo, '13:36');
    await rn.fireEvent(campo, 'blur');
    await salvar();
    expect(mockEnviar).not.toHaveBeenCalled();
    expect(rn.screen.getByText(/mais de 5 minutos no futuro/)).toBeTruthy();

    await rn.fireEvent.changeText(campo, '13:35');
    await rn.fireEvent(campo, 'blur');
    await salvar();
    expect(mockEnviar).toHaveBeenCalledTimes(1);
  });

  it('observação: 2000 caracteres passam, e 2001 não', async () => {
    await montar();
    await tocar('radio', 'Tudo');
    await rn.fireEvent.changeText(rn.screen.getByLabelText('Observação'), 'á'.repeat(2001));
    await salvar();
    expect(mockEnviar).not.toHaveBeenCalled();
    await rn.fireEvent.changeText(rn.screen.getByLabelText('Observação'), 'á'.repeat(2000));
    await salvar();
    expect(mockEnviar).toHaveBeenCalledTimes(1);
  });

  it('toque duplo grava uma vez', async () => {
    let concluir!: (valor: string) => void;
    mockEnviar.mockReturnValue(new Promise((resolver) => (concluir = resolver)));
    await montar();
    await tocar('radio', 'Tudo');
    await salvar();
    await salvar();
    expect(mockEnviar).toHaveBeenCalledTimes(1);
    await rn.act(async () => concluir('gravado'));
  });

  it('sair: pergunta só quando algo foi preenchido', async () => {
    await montar();
    await tocar('button', 'Voltar para Hoje');
    expect(mockRoteador.dismissTo).toHaveBeenCalledTimes(1);

    await tocar('radio', 'Tudo');
    await tocar('button', 'Voltar para Hoje');
    expect(mockRoteador.dismissTo).toHaveBeenCalledTimes(1);
    await tocar('button', 'Sair sem salvar');
    expect(mockRoteador.dismissTo).toHaveBeenCalledTimes(2);
  });

  it('sair: o botão de voltar do Android também pergunta', async () => {
    const sistema = jest.replaceProperty(Platform, 'OS', 'android');
    const ouvir = jest.spyOn(BackHandler, 'addEventListener');
    try {
      await montar();
      expect(ouvir.mock.calls.filter(([evento]) => evento === 'hardwareBackPress')).toHaveLength(0);
      await tocar('radio', 'Tudo');
      let segurou: boolean | null | undefined;
      await rn.act(async () => {
        segurou = ouvir.mock.lastCall?.[1]();
      });
      expect(segurou).toBe(true);
      expect(rn.screen.getByRole('button', { name: 'Sair sem salvar' })).toBeTruthy();
    } finally {
      ouvir.mockRestore();
      sistema.restore();
    }
  });

  it('sair durante o envio: não diz que nada foi salvo, e o fim do envio não navega outra vez', async () => {
    const envio = envioPreso();
    const tela = await montar();
    await tocar('radio', 'Tudo');
    await salvar();
    await tocar('button', 'Voltar para Hoje');
    expect(rn.screen.queryByText(/não foi salvo/)).toBeNull();
    expect(rn.screen.getByText(/O envio continua/)).toBeTruthy();
    expect(mockRoteador.dismissTo).toHaveBeenCalledTimes(1);

    await tela.unmount();
    await envio.concluir('gravado');
    expect(mockRoteador.dismissTo).toHaveBeenCalledTimes(1);
  });

  it('outra tela por cima durante o envio: ela não fecha, e a volta para cá segue para Hoje', async () => {
    const envio = envioPreso();
    await montar();
    await tocar('radio', 'Tudo');
    await salvar();
    await rn.act(async () => mockFoco.sair());
    await envio.concluir('gravado');
    expect(mockRoteador.dismissTo).not.toHaveBeenCalled();
    await rn.act(async () => mockFoco.entrar());
    expect(mockRoteador.dismissTo).toHaveBeenCalledTimes(1);
  });

  it('durante o envio, nada muda no formulário', async () => {
    const envio = envioPreso();
    await montar();
    await tocar('radio', 'Tudo');
    await salvar();
    await tocar('radio', 'Nada');
    await tocar('radio', 'Sono');
    await escrever('Observação', 'mudou');
    expect(rn.screen.getByRole('radio', { name: 'Tudo', checked: true })).toBeTruthy();
    expect(rn.screen.getByRole('radio', { name: 'Refeição', checked: true })).toBeTruthy();
    expect(rn.screen.queryByDisplayValue('mudou')).toBeNull();

    await envio.recusar(new FalhaDaApi(403, 'sem_permissao'));
    await tocar('radio', 'Nada');
    expect(rn.screen.getByRole('radio', { name: 'Nada', checked: true })).toBeTruthy();
  });

  it('fuso: perto da meia-noite, o dia e a hora são os de quem é cuidado', async () => {
    // 23h30 do dia 22 em Manaus. Em São Paulo e em UTC, já é dia 23.
    jest.setSystemTime(new Date('2026-12-23T03:30:00Z'));
    await montar();
    expect(rn.screen.getByRole('button', { name: 'Dia: 22 de dezembro de 2026' })).toBeTruthy();
    expect(mockRegistros).toHaveBeenLastCalledWith('pac-1', { dia: '2026-12-22', tipo: 'refeicao', refeicao: 'ceia' });
    await tocar('radio', 'Tudo');
    await salvar();
    expect(Date.parse(corpo().ocorrido_em)).toBe(Date.parse('2026-12-23T03:30:00Z'));
    expect(rn.screen.getByText(/às 23h30$/)).toBeTruthy();
  });

  it('virada do dia com a tela aberta: a hora digitada cai no dia certo', async () => {
    jest.setSystemTime(new Date('2026-12-23T03:55:00Z'));
    await montar();
    await tocar('radio', 'Tudo');
    // Passam 15 minutos: 0h10 do dia 23 em Manaus.
    await rn.act(async () => jest.advanceTimersByTimeAsync(15 * 60_000));
    // Sem mexer na hora, o fato continua às 23h55 do dia 22.
    expect(rn.screen.getByRole('button', { name: 'Dia: 22 de dezembro de 2026' })).toBeTruthy();
    await escolherHora('00:08');
    expect(rn.screen.getByRole('button', { name: 'Dia: 23 de dezembro de 2026' })).toBeTruthy();
    await escolherHora('23:50');
    expect(rn.screen.getByRole('button', { name: 'Dia: 22 de dezembro de 2026' })).toBeTruthy();
    await escolherHora('00:08');
    await salvar();
    expect(Date.parse(corpo().ocorrido_em)).toBe(Date.parse('2026-12-23T04:08:00Z'));
  });

  it('dia: ontem vale no envio e na consulta, e a hora não troca o dia escolhido', async () => {
    await montar();
    await rn.fireEvent.press(rn.screen.getByRole('button', { name: 'Dia: 22 de dezembro de 2026' }));
    await tocar('button', '21 de dezembro de 2026');
    expect(mockRegistros).toHaveBeenLastCalledWith('pac-1', { dia: '2026-12-21', tipo: 'refeicao', refeicao: 'almoco' });
    await escolherHora('12:00');
    await tocar('radio', 'Tudo');
    await salvar();
    expect(Date.parse(corpo().ocorrido_em)).toBe(Date.parse('2026-12-21T16:00:00Z'));
  });

  it.each([
    ['sem internet e sem resposta', { data: undefined, fetchStatus: 'paused' }, /Não deu para conferir/],
    ['sem internet, com resposta antiga', { fetchStatus: 'paused' }, /Não deu para conferir/],
    ['consultando de novo', { isFetching: true, fetchStatus: 'fetching' }, /Conferindo/],
    ['conferido', {}, /Ninguém registrou/],
  ])('relato anterior: %s', async (_caso, estado, frase) => {
    mockRegistros.mockReturnValue({ ...consulta([]), ...estado });
    await montar();
    expect(rn.screen.getByText(frase)).toBeTruthy();
  });

  it('id: cada preenchimento tem o seu', async () => {
    for (let vez = 0; vez < 2; vez++) {
      const tela = await montar();
      await tocar('radio', 'Tudo');
      await salvar();
      await tela.unmount();
    }
    expect(corpo(0).id).not.toBe(corpo(1).id);
  });

  it('gravado: a fila guarda a hora do fato e relê a tela sozinha', async () => {
    const invalidar = jest.spyOn(cliente, 'invalidateQueries');
    await montar();
    await escolherHora('12:00');
    await tocar('radio', 'Tudo');
    await salvar();
    expect(invalidar).not.toHaveBeenCalled();
    expect(mockEnviar.mock.calls[0][0].feitoEm).toBe(corpo().ocorrido_em);
  });

  it('erro: o aviso sai quando a pessoa corrige o último campo', async () => {
    await montar();
    await salvar();
    expect(rn.screen.getByText('Falta corrigir um campo')).toBeTruthy();
    await tocar('radio', 'Tudo');
    expect(rn.screen.queryByText('Falta corrigir um campo')).toBeNull();
  });

  it('erro: leva a pessoa ao formulário', async () => {
    const levar = jest.spyOn(AccessibilityInfo, 'sendAccessibilityEvent');
    await montar();
    levar.mockClear();
    await salvar();
    expect(levar).toHaveBeenCalledWith(expect.anything(), 'focus');
    levar.mockRestore();
  });

  it('importante: a marca não volta ligada em outra ocorrência', async () => {
    mockParametros.tipo = 'ocorrencia';
    await montar();
    await tocar('checkbox', 'Importante: avisar o responsável agora');
    await tocar('radio', 'Sono');
    await tocar('radio', 'Ocorrência');
    expect(rn.screen.getByRole('checkbox', { checked: false })).toBeTruthy();
  });

  it('saiu durante o envio e ele falhou: o app avisa que não salvou', async () => {
    const envio = envioPreso();
    const tela = await montarComSaida();
    await tocar('radio', 'Tudo');
    await salvar();
    await tocar('button', 'Voltar para Hoje');
    await tela.fecharRegistrar();
    await envio.recusar(new SemRede());
    expect(rn.screen.getByText('Não salvou: Almoço, comeu tudo, às 13h30. Confira em Hoje e registre de novo.')).toBeTruthy();
    expect(mockRoteador.dismissTo).toHaveBeenCalledTimes(1);
  });

  it('virada do dia: segundos depois da meia-noite, a hora já cai no dia novo, e o app avisa', async () => {
    jest.setSystemTime(new Date('2026-12-23T03:59:50Z'));
    await montar();
    await tocar('radio', 'Tudo');
    await rn.act(async () => jest.advanceTimersByTimeAsync(30_000));
    await escolherHora('00:00');
    expect(rn.screen.getByText('Dia ajustado para 23 de dezembro de 2026.')).toBeTruthy();
    await salvar();
    expect(Date.parse(corpo().ocorrido_em)).toBe(Date.parse('2026-12-23T04:00:00Z'));
  });

  it('tela aberta há dois dias: hora que ainda não chegou é de ontem', async () => {
    await montar();
    // 10h01 do dia 24 em Manaus.
    jest.setSystemTime(new Date('2026-12-24T14:01:00Z'));
    await escolherHora('13:00');
    expect(rn.screen.getByRole('button', { name: 'Dia: 23 de dezembro de 2026' })).toBeTruthy();
  });

  it('hora pela metade não troca o dia', async () => {
    await montar();
    jest.setSystemTime(new Date('2026-12-23T17:31:00Z'));
    await escolherHora('12:00');
    await escrever('Hora', '1');
    expect(rn.screen.getByRole('button', { name: 'Dia: 23 de dezembro de 2026' })).toBeTruthy();
  });

  it('erro só na observação leva o foco a ela, e não ao começo', async () => {
    const levar = jest.spyOn(AccessibilityInfo, 'sendAccessibilityEvent');
    await montar();
    await tocar('radio', 'Tudo');
    await escrever('Observação', 'á'.repeat(2001));
    levar.mockClear();
    await salvar();
    expect(rn.screen.getByText(/Encurte a observação/)).toBeTruthy();
    expect(levar).not.toHaveBeenCalledWith(expect.anything(), 'focus');
    levar.mockRestore();
  });

  it('recusa com outra tela por cima: não puxa o foco, e a volta mostra o campo marcado', async () => {
    const levar = jest.spyOn(AccessibilityInfo, 'sendAccessibilityEvent');
    const envio = envioPreso();
    mockParametros.tipo = 'liquido';
    await montar();
    await salvar();
    await rn.act(async () => mockFoco.sair());
    levar.mockClear();
    await envio.recusar(new FalhaDaApi(422, 'entrada_invalida', 'ml'));
    expect(levar).not.toHaveBeenCalledWith(expect.anything(), 'focus');
    expect(rn.screen.getByText(/^Não salvou: Líquido/)).toBeTruthy();
    expect(rn.screen.getByText('Confira este campo.')).toBeTruthy();
    levar.mockRestore();
  });

  it('web: fechar a aba com algo preenchido pede confirmação ao navegador', async () => {
    const sistema = jest.replaceProperty(Platform, 'OS', 'web');
    const ouvintes = new Map<string, (evento: { preventDefault(): void; returnValue?: string }) => void>();
    const original = { ligar: globalThis.addEventListener, desligar: globalThis.removeEventListener };
    Object.assign(globalThis, {
      addEventListener: (nome: string, ouvinte: () => void) => ouvintes.set(nome, ouvinte),
      removeEventListener: (nome: string) => ouvintes.delete(nome),
    });
    try {
      const tela = await montar();
      expect(ouvintes.has('beforeunload')).toBe(false);
      await tocar('radio', 'Tudo');
      const preventDefault = jest.fn();
      const evento: { preventDefault(): void; returnValue?: string } = { preventDefault };
      ouvintes.get('beforeunload')?.(evento);
      expect(evento.returnValue).toBe('');
      expect(preventDefault).toHaveBeenCalledTimes(1);
      await tela.unmount();
      expect(ouvintes.has('beforeunload')).toBe(false);
    } finally {
      Object.assign(globalThis, { addEventListener: original.ligar, removeEventListener: original.desligar });
      sistema.restore();
    }
  });
});
