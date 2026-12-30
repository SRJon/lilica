import * as React from 'react';
import { AppState, StyleSheet } from 'react-native';
import * as rn from '@testing-library/react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { SemRede } from '../api/cliente';
import type { EnvioNaFila } from '../api/fila';
import { ProvedorDeRecado, usarContaDosRecados } from '../componentes/Recado';
import { Hoje } from './Hoje';

const mockRoteador = { push: jest.fn() };
const mockPedir = jest.fn();
const mockEnviar = jest.fn();
const mockPaciente = { id: 'pac-1', papel: 'cuidadora', fuso: 'America/Sao_Paulo' };
let mockFila: { pendentes: EnvioNaFila[]; repetir: jest.Mock; descartar: jest.Mock };
let mockFoco: { entrar: () => void; sair: () => void };

jest.mock('expo-router', () => {
  const { useEffect } = jest.requireActual('react');
  return {
    useRouter: () => mockRoteador,
    usePathname: () => '/',
    Link: ({ children }: { children: unknown }) => children,
    useFocusEffect: (efeito: () => () => void) =>
      useEffect(() => {
        let sair: (() => void) | undefined = efeito();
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
  pedir: (...args: unknown[]) => mockPedir(...args),
  usarPaciente: () => mockPaciente,
}));
jest.mock('../api/sessao', () => ({ usarSessao: () => ({ estado: 'dentro', eu: { usuario: { id: 'bia' } } }) }));
jest.mock('../api/fila', () => ({ usarFila: () => mockFila, enviar: (envio: unknown) => mockEnviar(envio) }));
const mockPush = { situacao: jest.fn(), registrar: jest.fn(), instalar: false };
jest.mock('../push/registrar', () => ({
  situacaoDosAvisos: () => mockPush.situacao(),
  registrarAparelho: () => mockPush.registrar(),
  desligarAparelho: jest.fn(),
  retomarRegistro: jest.fn(async () => undefined),
  precisaInstalar: () => mockPush.instalar,
}));
jest.mock('../api/uuid', () => ({ novoId: () => 'id-novo' }));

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

// 14h30 em São Paulo.
const AGORA = '2026-12-22T17:30:00Z';
const ANA = { id: 'ana', nome: 'Ana' };
const PARADO_EM = '2026-12-22T13:05:00Z';
// Parada de quem: o que o servidor manda em /remedios, com o prazo do desfazer.
const parado = (id: string, nome: string, paradoEm: string, mais: object = {}) => ({
  id,
  nome,
  parada: { id: `par-${id}`, autor: ANA, parado_em: paradoEm, motivo: 'O tratamento acabou', desfazer_ate: '2026-12-23T17:30:00Z', ...mais },
});
const plantaoDe = (cuidadora: { id: string; nome: string }, inicio = '2026-12-22T10:00:00Z') => ({ id: 'pl-1', cuidadora, inicio, fim: null });

function dose(remedio_nome: string, hora: string, situacao: string, mais: object = {}) {
  return {
    prescricao_id: `presc-${remedio_nome}`,
    remedio_id: 'rem-1',
    remedio_nome,
    unidade: 'comprimido',
    via: 'oral',
    tipo: 'fixa',
    quantidade: '1',
    orientacao: '',
    prevista_para: `2026-12-22T${hora}:00Z`,
    situacao,
    ultimo_local: null,
    registros: [],
    ...mais,
  };
}

const relato = (autor: object, resultado: string, mais: object = {}) => ({
  id: 'reg',
  tipo: 'dose',
  autor,
  ocorrido_em: '2026-12-22T11:05:00Z',
  dados: null,
  dose: { resultado, quantidade: resultado === 'dada' ? '1' : null, unidade: 'comprimido' },
  conflito: null,
  anulacao: null,
  ...mais,
});

let alergias: string;
let doses: object[];
let seNecessario: object[];
let dosesDeOntem: object[] | 'falha' | 'esperando';
let plantao: object | null;
// 'falha' simula o /remedios fora do ar; undefined simula o servidor de antes, sem o campo.
let parados: object[] | 'falha' | undefined;
let cliente: QueryClient;

// A conta fecha: os recados sabem, e a guarda desmonta a tela.
function Conta({ id }: { id?: string }) {
  const trocar = usarContaDosRecados();
  React.useLayoutEffect(() => trocar(id), [id, trocar]);
  return null;
}

function montar() {
  return rn.render(
    <QueryClientProvider client={cliente}>
      <ProvedorDeRecado>
        <Hoje />
      </ProvedorDeRecado>
    </QueryClientProvider>,
  );
}

const consultasDe = (trecho: string) => mockPedir.mock.calls.filter(([, rota]) => String(rota).includes(trecho)).length;

beforeEach(() => {
  jest.useFakeTimers({ now: new Date(AGORA) });
  cliente = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
  mockPaciente.papel = 'cuidadora';
  mockFila = { pendentes: [], repetir: jest.fn(async () => undefined), descartar: jest.fn() };
  mockRoteador.push.mockReset();
  mockPush.situacao.mockReset().mockResolvedValue('ativo');
  mockPush.registrar.mockReset();
  mockPush.instalar = false;
  jest.mocked(AsyncStorage.getItem).mockReset().mockResolvedValue(null);
  jest.mocked(AsyncStorage.setItem).mockReset().mockResolvedValue(undefined);
  plantao = plantaoDe(ANA);
  seNecessario = [];
  dosesDeOntem = [];
  parados = [];
  alergias = '';
  mockEnviar.mockReset().mockResolvedValue('gravado');
  doses = [
    dose('Losartana 50 mg', '11:00', 'dada', { registros: [relato(ANA, 'dada')] }),
    dose('Cálcio 600 mg', '17:00', 'atrasada'),
    dose('Sinvastatina 20 mg', '23:00', 'pendente'),
  ];
  mockPedir.mockReset().mockImplementation(async (_metodo: string, rota: string) => {
    // A Hoje consulta também a véspera, pelo conflito que ficou sem resposta.
    if (rota.includes('/doses?dia=2026-12-20')) return { dia: '2026-12-20', doses: [], se_necessario: [] };
    if (rota.includes('/doses?dia=2026-12-21')) {
      if (dosesDeOntem === 'falha') throw new Error('falhou');
      if (dosesDeOntem === 'esperando') return new Promise(() => {});
      return { dia: '2026-12-21', doses: dosesDeOntem, se_necessario: [] };
    }
    if (rota.includes('/doses')) return { dia: '2026-12-22', doses, se_necessario: seNecessario };
    if (rota.endsWith('/remedios')) {
      if (parados === 'falha') throw new Error('falhou');
      return { itens: [], ...(parados ? { parados } : {}) };
    }
    if (rota.endsWith('/plantao')) return plantao;
    return { nome: 'Dona Lúcia', alergias };
  });
});

afterEach(async () => {
  await rn.cleanup();
  cliente.clear();
  jest.useRealTimers();
});

describe('Hoje', () => {
  it('atrasada primeiro: aparece antes da próxima, com texto e forma', async () => {
    await montar();
    const atrasadas = await rn.screen.findByTestId('hoje-atrasadas');
    expect(rn.within(atrasadas).getByText('Dose atrasada: Cálcio 600 mg')).toBeTruthy();
    expect(rn.within(atrasadas).getByText('Era às 14h. 1 comprimido.')).toBeTruthy();
    expect(rn.within(atrasadas).getByTestId('icone-doseAtrasada', { includeHiddenElements: true })).toBeTruthy();
    const proxima = rn.screen.getByTestId('hoje-proxima-dose');
    expect(rn.within(proxima).getByText('Próxima dose às 20h')).toBeTruthy();
    expect(rn.within(proxima).getByText('Sinvastatina 20 mg')).toBeTruthy();
    const ordem = JSON.stringify(rn.screen.toJSON());
    expect(ordem.indexOf('hoje-atrasadas')).toBeLessThan(ordem.indexOf('hoje-proxima-dose'));
    expect(rn.screen.getByText('Terça, 22 de dezembro')).toBeTruthy();
    expect(rn.screen.getByText('Dada por Ana às 8h05')).toBeTruthy();
    expect(rn.screen.getByRole('button', { name: 'Tarde, agora: atrasada' })).toBeTruthy();
    expect(rn.screen.getByRole('button', { name: 'Manhã: tudo dado' })).toBeTruthy();
  });

  it('várias atrasadas: um aviso só, que conta as outras', async () => {
    doses = ['11:00', '12:00', '13:00'].map((hora) => dose(`Remédio ${hora}`, hora, 'atrasada'));
    await montar();
    await rn.screen.findByTestId('hoje-atrasadas');
    expect(rn.screen.getAllByTestId('aviso-atraso')).toHaveLength(1);
    expect(rn.screen.getByText('Era às 8h. 1 comprimido. Outras 2 doses também estão atrasadas.')).toBeTruthy();
    expect(rn.screen.getByText('Nenhuma outra dose hoje')).toBeTruthy();
  });

  describe('convite dos avisos', () => {
    const TITULO = 'Receba o lembrete na hora da dose';
    const CHAVE = 'lilica.avisos.convite.adiado';
    const DIA_MS = 86_400_000;
    const adiadoHa = (ms: number) =>
      jest.mocked(AsyncStorage.getItem).mockImplementation(async (chave) => (chave === CHAVE ? new Date(Date.parse(AGORA) - ms).toISOString() : null));
    const tocar = (name: string) => rn.fireEvent.press(rn.screen.getByRole('button', { name }));
    const abrir = async () => {
      await montar();
      await rn.screen.findByTestId('hoje-proxima-dose');
      await rn.act(async () => undefined);
    };

    it('aparelho que não recebe: aparece abaixo da atrasada e da próxima, e só pede a permissão no toque', async () => {
      mockPush.situacao.mockResolvedValue('pedir');
      mockPush.registrar.mockImplementation(async () => {
        mockPush.situacao.mockResolvedValue('ativo');
        return 'ativo';
      });
      await abrir();
      const ordem = JSON.stringify(rn.screen.toJSON());
      expect(ordem.indexOf('hoje-atrasadas')).toBeLessThan(ordem.indexOf('hoje-proxima-dose'));
      expect(ordem.indexOf('hoje-proxima-dose')).toBeLessThan(ordem.indexOf(TITULO));
      expect(mockPush.registrar).not.toHaveBeenCalled();
      await tocar('Ligar avisos');
      expect(mockPush.registrar).toHaveBeenCalledTimes(1);
      expect(rn.screen.queryByText(TITULO)).toBeNull();
      expect(rn.screen.getByText('Avisos ligados neste aparelho')).toBeTruthy();
    });

    it.each(['ativo', 'pendente', 'indisponivel'])('%s: sem convite', async (situacao) => {
      mockPush.situacao.mockResolvedValue(situacao);
      await abrir();
      expect(rn.screen.queryByText(TITULO)).toBeNull();
    });

    it('ligar que falha: o convite fica, com o motivo', async () => {
      mockPush.situacao.mockResolvedValueOnce('pedir').mockResolvedValue('pendente');
      mockPush.registrar.mockResolvedValue('indisponivel');
      await abrir();
      await tocar('Ligar avisos');
      expect(rn.screen.getByText('Não deu para ligar agora. Confira a internet e tente de novo.')).toBeTruthy();
      expect(rn.screen.getByRole('button', { name: 'Ligar avisos' })).toBeTruthy();
      expect(rn.screen.queryByText('Avisos ligados neste aparelho')).toBeNull();
    });

    it('bloqueado: mostra os passos, sem o botão que não funciona', async () => {
      mockPush.situacao.mockResolvedValue('negado');
      await abrir();
      expect(rn.screen.getByText('1. Abra as configurações do aparelho.')).toBeTruthy();
      expect(rn.screen.queryByRole('button', { name: 'Ligar avisos' })).toBeNull();
      expect(rn.screen.getByRole('button', { name: 'Agora não' })).toBeTruthy();
    });

    it('iPhone sem instalar: mostra como instalar', async () => {
      mockPush.situacao.mockResolvedValue('indisponivel');
      mockPush.instalar = true;
      await abrir();
      expect(rn.screen.getByText('2. Escolha Adicionar à Tela de Início.')).toBeTruthy();
    });

    it('Agora não: esconde, guarda o momento e diz onde ligar depois', async () => {
      mockPush.situacao.mockResolvedValue('pedir');
      await abrir();
      await tocar('Agora não');
      expect(rn.screen.queryByText(TITULO)).toBeNull();
      expect(AsyncStorage.setItem).toHaveBeenCalledWith(CHAVE, expect.stringMatching(/^2026-12-22T17:30/));
      expect(rn.screen.getByText('Para ligar depois, abra Mais e toque em Avisos')).toBeTruthy();
      expect(mockPush.registrar).not.toHaveBeenCalled();
    });

    it.each([
      ['7 dias menos um minuto', 7 * DIA_MS - 60_000, false],
      ['7 dias', 7 * DIA_MS, true],
      ['relógio do aparelho voltou no tempo', -30 * DIA_MS, true],
    ])('adiado há %s', async (_caso, ha, aparece) => {
      adiadoHa(ha);
      mockPush.situacao.mockResolvedValue('pedir');
      await abrir();
      expect(rn.screen.queryByText(TITULO) !== null).toBe(aparece);
    });

    it('ligou em Mais: na volta à Hoje, o convite sai', async () => {
      mockPush.situacao.mockResolvedValue('pedir');
      await abrir();
      expect(rn.screen.getByText(TITULO)).toBeTruthy();
      await rn.act(async () => mockFoco.sair());
      mockPush.situacao.mockResolvedValue('ativo');
      await rn.act(async () => mockFoco.entrar());
      expect(rn.screen.queryByText(TITULO)).toBeNull();
    });
  });

  describe('dose com envio na fila', () => {
    const MARCA = 'Registrada neste aparelho, falta enviar';
    const naFila = (nome: string, hora: string | undefined, mais: object = {}, resultado = 'dada'): EnvioNaFila => ({
      id: `fila-${nome}`,
      rota: '/api/pacientes/pac-1/doses',
      feitoEm: AGORA,
      situacao: 'pendente',
      corpo: { prescricao_id: `presc-${nome}`, ...(hora ? { prevista_para: `2026-12-22T${hora}:00Z` } : {}), ocorrido_em: AGORA, resultado },
      ...mais,
    });

    it('sai do aviso de atraso e do porta-comprimidos, e aparece marcada', async () => {
      doses = [dose('Cálcio 600 mg', '17:00', 'atrasada'), dose('Zinco', '17:00', 'atrasada')];
      mockFila.pendentes = [naFila('Cálcio 600 mg', '17:00')];
      await montar();
      const aviso = rn.within(await rn.screen.findByTestId('hoje-atrasadas'));
      expect(aviso.getByText('Dose atrasada: Zinco')).toBeTruthy();
      expect(aviso.queryByText(/Outra dose/)).toBeNull();
      expect(aviso.getByText(`Cálcio 600 mg, às 14h. ${MARCA}.`)).toBeTruthy();
      expect(rn.screen.getByRole('button', { name: `Registrar dose: 14h, Cálcio 600 mg. ${MARCA}` })).toBeTruthy();
      expect(rn.screen.getAllByRole('button', { name: 'Registrar dose' })).toHaveLength(1);
    });

    it('a única atrasada já registrada aqui: nenhuma chamada para registrar de novo', async () => {
      doses = [dose('Cálcio 600 mg', '17:00', 'atrasada')];
      mockFila.pendentes = [naFila('Cálcio 600 mg', '17:00')];
      await montar();
      await rn.screen.findByTestId('hoje-atrasadas');
      expect(rn.screen.queryByText(/Dose atrasada/)).toBeNull();
      expect(rn.screen.queryByRole('button', { name: 'Registrar dose' })).toBeNull();
      expect(rn.screen.getByRole('button', { name: 'Tarde, agora: tudo dado' })).toBeTruthy();
    });

    it('a próxima dada antes da hora sai do cartão, e a seguinte entra', async () => {
      doses = [dose('Sinvastatina 20 mg', '23:00', 'pendente'), dose('Melatonina', '23:30', 'pendente')];
      mockFila.pendentes = [naFila('Sinvastatina 20 mg', '23:00')];
      await montar();
      const cartao = rn.within(await rn.screen.findByTestId('hoje-proxima-dose'));
      expect(cartao.getByText('Melatonina')).toBeTruthy();
      expect(cartao.queryByText('Sinvastatina 20 mg')).toBeNull();
    });

    it('véspera: continua na lista, marcada, e sai do aviso', async () => {
      const deOntem = dose('Melatonina', '01:00', 'atrasada');
      doses = [];
      dosesDeOntem = [deOntem];
      mockFila.pendentes = [naFila('Melatonina', '01:00')];
      jest.setSystemTime(new Date('2026-12-22T11:00:00Z'));
      await montar();
      expect(await rn.screen.findByText(MARCA)).toBeTruthy();
      expect(rn.screen.queryByText(/Dose atrasada|Dose sem registro:/)).toBeNull();
      expect(rn.screen.queryByText('Ontem, sem registro')).toBeNull();
      expect(rn.screen.getByText('Ontem')).toBeTruthy();
    });

    it('já gravada: não diz que falta enviar, e só vira aviso se a releitura falhar', async () => {
      doses = [dose('Cálcio 600 mg', '17:00', 'atrasada')];
      mockFila.pendentes = [naFila('Cálcio 600 mg', '17:00', { situacao: 'enviando', gravado: true })];
      await montar();
      expect(await rn.screen.findByText('Já registrada. Falta atualizar a tela')).toBeTruthy();
      expect(rn.screen.queryByText(/Cálcio 600 mg, às 14h/)).toBeNull();
      expect(rn.screen.queryByTestId('hoje-nao-enviado')).toBeNull();
      expect(rn.screen.queryByText(/falta enviar/)).toBeNull();
    });

    it('o que o servidor já mostra vale mais, e a recusada não marca', async () => {
      doses = [
        dose('Losartana 50 mg', '11:00', 'dada', { registros: [relato(ANA, 'dada')] }),
        dose('Cálcio 600 mg', '17:00', 'atrasada'),
      ];
      mockFila.pendentes = [naFila('Losartana 50 mg', '11:00'), naFila('Cálcio 600 mg', '17:00', { situacao: 'recusado' })];
      await montar();
      expect(await rn.screen.findByText('Dada por Ana às 8h05')).toBeTruthy();
      expect(rn.screen.getByText('Dose atrasada: Cálcio 600 mg')).toBeTruthy();
      expect(rn.screen.queryByText(new RegExp(MARCA))).toBeNull();
    });

    it('recusada por outra pessoa e dada aqui: mostra a dose dada', async () => {
      doses = [dose('Cálcio 600 mg', '17:00', 'recusada', { registros: [relato(ANA, 'recusada')] })];
      mockFila.pendentes = [naFila('Cálcio 600 mg', '17:00')];
      await montar();
      expect(await rn.screen.findByText(MARCA)).toBeTruthy();
      expect(rn.screen.getByText(`Cálcio 600 mg, às 14h. ${MARCA}.`)).toBeTruthy();
      expect(rn.screen.queryByText(/Recusada, com/)).toBeNull();
    });

    it('o próprio registro já chegou na consulta: a marca sai', async () => {
      const nome = 'Cálcio 600 mg';
      doses = [dose(nome, '17:00', 'recusada', { registros: [relato(ANA, 'recusada', { id: `fila-${nome}` })] })];
      mockFila.pendentes = [naFila(nome, '17:00', { gravado: true }, 'recusada')];
      await montar();
      expect(await rn.screen.findByText('Recusada, com Ana às 8h05')).toBeTruthy();
    });

    it('só se necessário: diz a dose que está na fila, com a hora', async () => {
      seNecessario = [{ ...dose('Dipirona', '11:00', ''), prevista_para: undefined, ultima_dose: null }];
      mockFila.pendentes = [naFila('Dipirona', undefined)];
      await montar();
      expect(await rn.screen.findByText(`${MARCA}: dose dada, 22 de dezembro, às 14h30`)).toBeTruthy();
    });
  });

  it('dose variável: diz que é variável e mostra a orientação, sem valor', async () => {
    doses = [dose('Insulina NPH', '23:00', 'pendente', { tipo: 'variavel', quantidade: null, unidade: 'ui', orientacao: 'Conforme a tabela da receita.' })];
    await montar();
    const proxima = await rn.screen.findByTestId('hoje-proxima-dose');
    expect(rn.within(proxima).getByText('Dose variável')).toBeTruthy();
    expect(rn.within(proxima).getByText('Conforme a tabela da receita.')).toBeTruthy();
  });

  it('conflito aberto: pede conferência, e o resolvido volta a mostrar quem deu', async () => {
    const conflito = (resolucao: string | null) => relato({ id: 'celia', nome: 'Célia' }, 'dada', { conflito: { com: 'reg', resolucao } });
    doses = [
      dose('Aberto', '11:00', 'dada', { registros: [relato(ANA, 'dada'), conflito(null)] }),
      dose('Resolvido', '12:00', 'dada', { registros: [relato(ANA, 'dada'), conflito('mesma_dose')] }),
    ];
    await montar();
    expect(await rn.screen.findByText('Dois registros da mesma dose: conferir')).toBeTruthy();
    expect(rn.screen.getByText('Dada por Ana às 8h05')).toBeTruthy();
    expect(rn.screen.getByRole('button', { name: 'Manhã: conferir' })).toBeTruthy();
  });

  it('assumir plantao: assume e mostra o resumo do turno anterior', async () => {
    await montar();
    const assumido = {
      plantao: plantaoDe({ id: 'bia', nome: 'Bia' }, AGORA),
      turno_anterior: {
        plantao: plantaoDe(ANA),
        registros: [
          relato(ANA, '', { tipo: 'refeicao', dose: null, dados: { refeicao: 'almoco', comeu: 'metade' } }),
          relato(ANA, 'dada'),
          relato(ANA, 'dada'),
          relato(ANA, 'recusada'),
        ],
      },
    };
    const botao = await rn.screen.findByRole('button', { name: 'Assumir plantão' });
    mockPedir.mockImplementationOnce(async () => assumido);
    await rn.fireEvent.press(botao);
    expect(mockPedir).toHaveBeenLastCalledWith('POST', '/api/pacientes/pac-1/plantao/assumir');
    expect(await rn.screen.findByText('O turno de Ana teve:')).toBeTruthy();
    expect(rn.screen.getByLabelText('Doses: 2 dadas, 1 recusada')).toBeTruthy();
    expect(rn.screen.getByLabelText('Almoço: comeu metade')).toBeTruthy();
    await rn.fireEvent.press(rn.screen.getByRole('button', { name: 'Entendi' }));
    expect(await rn.screen.findByText('desde 14h30')).toBeTruthy();
    expect(rn.screen.queryByRole('button', { name: 'Assumir plantão' })).toBeNull();
  });

  it('assumir sem rede: avisa, e o plantão continua com quem estava', async () => {
    await montar();
    const botao = await rn.screen.findByRole('button', { name: 'Assumir plantão' });
    mockPedir.mockRejectedValueOnce(new SemRede());
    await rn.fireEvent.press(botao);
    expect(await rn.screen.findByText('Sem resposta do servidor. Confira a internet e tente de novo.')).toBeTruthy();
    expect(rn.screen.getByText('Ana está de plantão')).toBeTruthy();
  });

  it('responsavel sem botao: vê o plantão, sem assumir', async () => {
    mockPaciente.papel = 'responsavel';
    plantao = plantaoDe(ANA, '2026-12-21T22:00:00Z');
    await montar();
    expect(await rn.screen.findByText('Ana está de plantão')).toBeTruthy();
    expect(rn.screen.getByText('desde ontem, 19h')).toBeTruthy();
    expect(rn.screen.queryByRole('button', { name: 'Assumir plantão' })).toBeNull();
  });

  it('nao enviado: mostra o envio da fila e a nova tentativa', async () => {
    const envio = { id: 'e1', rota: '/api/pacientes/pac-1/registros', corpo: {}, feitoEm: '2026-12-22T16:30:00Z' };
    mockFila.pendentes = [{ ...envio, situacao: 'pendente' }, { ...envio, id: 'e2', situacao: 'enviando' }];
    await montar();
    expect(rn.screen.getByText('Não enviado: 1 registro')).toBeTruthy();
    await rn.fireEvent.press(rn.screen.getByRole('button', { name: 'Tentar agora' }));
    expect(mockFila.repetir).toHaveBeenCalled();
    expect(await rn.screen.findByText('Ainda não deu para enviar. O registro está guardado.')).toBeTruthy();
  });

  it.each([
    [{}, 'Não deu para confirmar o último envio. Entre de novo e confira antes de repetir.'],
    [{ gravado: true as const }, null],
  ])('a sessão vence em Tentar agora (%j): só diz o que é verdade, e não manda repetir', async (mais, texto) => {
    const arvore = (conta?: string) => (
      <QueryClientProvider client={cliente}>
        <ProvedorDeRecado>
          <Conta id={conta} />
          {conta ? <Hoje /> : null}
        </ProvedorDeRecado>
      </QueryClientProvider>
    );
    let soltar: (() => void) | undefined;
    mockFila.repetir.mockReturnValue(new Promise<void>((pronto) => (soltar = pronto)));
    mockFila.pendentes = [{ id: 'e1', rota: '/api/pacientes/pac-1/registros', corpo: {}, feitoEm: AGORA, situacao: 'pendente', ...mais }];
    await rn.render(arvore('ana'));
    await rn.fireEvent.press(await rn.screen.findByRole('button', { name: 'Tentar agora' }));
    await rn.screen.rerender(arvore());
    await rn.act(async () => soltar?.());
    if (texto) expect(rn.screen.getByText(texto)).toBeTruthy();
    else expect(rn.screen.getByTestId('recado-regiao')).toBeEmptyElement();
  });

  it('já enviado: com o envio gravado e a tela sem reler, não diz que falta enviar', async () => {
    const envio = { id: 'e1', rota: '/api/pacientes/pac-1/registros', corpo: {}, feitoEm: '2026-12-22T16:30:00Z', situacao: 'pendente' as const };
    mockFila.pendentes = [{ ...envio, gravado: true }];
    await montar();
    expect(rn.screen.getByText('Já enviado. A tela ainda não atualizou.')).toBeTruthy();
    expect(rn.screen.queryByText(/Não enviado/)).toBeNull();
    await rn.fireEvent.press(rn.screen.getByRole('button', { name: 'Tentar agora' }));
    expect(mockFila.repetir).toHaveBeenCalled();
    expect(await rn.screen.findByText('Ainda não deu para atualizar a tela. O registro já foi enviado.')).toBeTruthy();
    // Com um dos dois ainda por enviar, a conta é só dele.
    await rn.cleanup();
    mockFila.pendentes = [{ ...envio, gravado: true }, { ...envio, id: 'e2' }];
    await montar();
    expect(rn.screen.getByText('Não enviado: 1 registro')).toBeTruthy();
  });

  it('recusado: não oferece nova tentativa, e só sai da lista depois de visto', async () => {
    mockFila.pendentes = [
      { id: 'e1', rota: '/api/pacientes/pac-1/doses', corpo: { prescricao_id: 'presc-Dipirona' }, feitoEm: '2026-12-22T16:30:00Z', situacao: 'recusado' },
    ];
    doses = [dose('Losartana 50 mg', '16:30', 'pendente'), dose('Dipirona', '16:30', 'pendente')];
    await montar();
    expect(rn.screen.queryByRole('button', { name: 'Tentar agora' })).toBeNull();
    await rn.fireEvent.press(rn.screen.getByRole('button', { name: 'Ver o registro' }));
    expect(rn.screen.getByText(/^Dipirona, dose de 22 de dezembro, às 13h30\./)).toBeTruthy();
    expect(mockFila.descartar).not.toHaveBeenCalled();
    await rn.fireEvent.press(rn.screen.getByRole('button', { name: 'Tirar da lista' }));
    expect(mockFila.descartar).toHaveBeenCalledWith('e1');
  });

  it('recusado sem a prescrição por perto: diz só a hora', async () => {
    mockFila.pendentes = [
      { id: 'e1', rota: '/api/pacientes/pac-1/doses', corpo: { prescricao_id: 'antiga' }, feitoEm: '2026-12-22T16:30:00Z', situacao: 'recusado' },
    ];
    await montar();
    await rn.fireEvent.press(rn.screen.getByRole('button', { name: 'Ver o registro' }));
    expect(rn.screen.getByText(/^Dose de 22 de dezembro, às 13h30\./)).toBeTruthy();
  });

  it('volta ao app: enquanto busca, a tela diz de que hora são os dados', async () => {
    await montar();
    await rn.screen.findByTestId('hoje-atrasadas');
    const normal = mockPedir.getMockImplementation();
    mockPedir.mockImplementation((metodo: string, rota: string) => (rota.includes('/doses') ? new Promise(() => {}) : normal?.(metodo, rota)));
    jest.setSystemTime(new Date('2026-12-22T20:30:00Z'));
    await rn.act(async () => jest.advanceTimersByTime(61_000));
    expect(await rn.screen.findByText('Atualizando. Os dados abaixo são das 14h30')).toBeTruthy();
  });

  it('só a véspera demora: a tela também diz de que hora são os dados', async () => {
    await montar();
    await rn.screen.findByTestId('hoje-atrasadas');
    const normal = mockPedir.getMockImplementation();
    mockPedir.mockImplementation((metodo: string, rota: string) => (rota.includes('dia=2026-12-21') ? new Promise(() => {}) : normal?.(metodo, rota)));
    jest.setSystemTime(new Date('2026-12-22T20:30:00Z'));
    await rn.act(async () => void (await jest.advanceTimersByTimeAsync(62_000)));
    expect(rn.screen.getByText('Atualizando. Os dados abaixo são das 14h30')).toBeTruthy();
  });

  it('vazio: sem dose no dia, oferece Registrar', async () => {
    doses = [];
    plantao = null;
    await montar();
    expect(await rn.screen.findByTestId('hoje-sem-dose')).toBeTruthy();
    expect(rn.screen.getByText('Ninguém está de plantão')).toBeTruthy();
    expect(rn.screen.getByText('Nenhuma dose atrasada')).toBeTruthy();
    expect(rn.screen.queryByText('Doses de hoje')).toBeNull();
    await rn.fireEvent.press(rn.screen.getByTestId('hoje-acao'));
    expect(mockRoteador.push).toHaveBeenCalledWith('/registrar');
  });

  it('plantão que falha: as doses aparecem mesmo assim', async () => {
    const normal = mockPedir.getMockImplementation();
    mockPedir.mockImplementation(async (metodo: string, rota: string) => {
      if (rota.endsWith('/plantao')) throw new SemRede();
      return normal?.(metodo, rota);
    });
    await montar();
    expect(await rn.screen.findByText('Não deu para ver quem está de plantão')).toBeTruthy();
    expect(rn.screen.getByText('Próxima dose às 20h')).toBeTruthy();
  });

  it('plantão que falha e demora na consulta seguinte: as doses não somem', async () => {
    const normal = mockPedir.getMockImplementation();
    let vezes = 0;
    mockPedir.mockImplementation((metodo: string, rota: string) => {
      if (!rota.endsWith('/plantao')) return normal?.(metodo, rota);
      vezes++;
      return vezes === 1 ? Promise.reject(new SemRede()) : new Promise(() => undefined);
    });
    await montar();
    expect(await rn.screen.findByText('Próxima dose às 20h')).toBeTruthy();
    await rn.act(async () => jest.advanceTimersByTime(60_000));
    expect(vezes).toBe(2);
    expect(rn.screen.getByText('Próxima dose às 20h')).toBeTruthy();
  });

  it('conferir antes: o cartão da próxima dose avisa', async () => {
    doses = [dose('Metoprolol 25 mg', '23:00', 'conferir_antes')];
    await montar();
    const proxima = await rn.screen.findByTestId('hoje-proxima-dose');
    expect(rn.within(proxima).getByText('Conferir antes de dar')).toBeTruthy();
    expect(rn.within(proxima).getByText('Chegou um registro de antes da mudança de dose ou horário.')).toBeTruthy();
    expect(rn.screen.getByRole('button', { name: 'Noite: conferir' })).toBeTruthy();
  });

  it('mesmo horário: o cartão mostra todas as doses daquela hora, e nenhuma de outra', async () => {
    doses = [
      dose('Losartana 50 mg', '23:00', 'pendente'),
      dose('Metoprolol 25 mg', '23:00', 'conferir_antes'),
      dose('Sinvastatina 20 mg', '23:30', 'pendente'),
    ];
    await montar();
    const proxima = rn.within(await rn.screen.findByTestId('hoje-proxima-dose'));
    expect(proxima.getByText('Próximas 2 doses às 20h')).toBeTruthy();
    expect(proxima.getByText('Losartana 50 mg')).toBeTruthy();
    expect(proxima.getByText('Metoprolol 25 mg')).toBeTruthy();
    expect(proxima.getAllByText('Conferir antes de dar')).toHaveLength(1);
    expect(proxima.queryByText('Sinvastatina 20 mg')).toBeNull();
  });

  it('resposta perdida ao assumir: o erro sai quando a consulta mostra o plantão', async () => {
    await montar();
    const botao = await rn.screen.findByRole('button', { name: 'Assumir plantão' });
    mockPedir.mockRejectedValueOnce(new SemRede());
    await rn.fireEvent.press(botao);
    expect(await rn.screen.findByText(/^Sem resposta do servidor/)).toBeTruthy();
    plantao = plantaoDe({ id: 'bia', nome: 'Bia' });
    await rn.act(async () => jest.advanceTimersByTime(60_000));
    expect(await rn.screen.findByText('Você está de plantão')).toBeTruthy();
    expect(rn.screen.queryByText(/^Sem resposta do servidor/)).toBeNull();
    plantao = plantaoDe(ANA);
    await rn.act(async () => jest.advanceTimersByTime(60_000));
    expect(await rn.screen.findByText('Ana está de plantão')).toBeTruthy();
    expect(rn.screen.queryByText(/^Sem resposta do servidor/)).toBeNull();
  });

  it('dose dada anulada: a recusa que passou a valer mostra autor e hora', async () => {
    doses = [
      dose('Cálcio', '11:00', 'recusada', {
        registros: [
          relato(ANA, 'dada', { anulacao: { motivo: 'erro' } }),
          relato({ id: 'celia', nome: 'Célia' }, 'recusada', { conflito: { com: 'reg', resolucao: 'dose_anulada' } }),
        ],
      }),
    ];
    await montar();
    expect(await rn.screen.findByText('Recusada, com Célia às 8h05')).toBeTruthy();
  });

  it('plantão antigo: mostra o dia, e não ontem', async () => {
    plantao = plantaoDe(ANA, '2026-12-20T10:00:00Z');
    await montar();
    expect(await rn.screen.findByText('desde 20 de dezembro, 7h')).toBeTruthy();
  });

  it('atualiza: consulta de novo a cada minuto, na volta ao app e na volta à tela', async () => {
    // O preset do React Native já simula a função.
    const assinar = AppState.addEventListener as unknown as jest.Mock;
    assinar.mockClear();
    await montar();
    await rn.screen.findByTestId('hoje-plantao');
    expect(consultasDe('/doses?dia=2026-12-22')).toBe(1);
    await rn.act(async () => jest.advanceTimersByTime(60_000));
    expect(consultasDe('/doses?dia=2026-12-22')).toBe(2);
    expect(consultasDe('/plantao')).toBe(2);
    // A tela e o convite dos avisos escutam a volta ao app.
    const ouvintes = assinar.mock.calls.filter(([evento]) => evento === 'change').map(([, ouvinte]) => ouvinte as (estado: string) => void);
    const aoMudar = (estado: string) => ouvintes.forEach((ouvinte) => ouvinte(estado));
    await rn.act(async () => aoMudar('background'));
    expect(consultasDe('/doses?dia=2026-12-22')).toBe(2);
    await rn.act(async () => aoMudar('active'));
    expect(consultasDe('/doses?dia=2026-12-22')).toBe(3);
    await rn.act(async () => mockFoco.sair());
    await rn.act(async () => jest.advanceTimersByTime(180_000));
    expect(consultasDe('/doses?dia=2026-12-22')).toBe(3);
    await rn.act(async () => mockFoco.entrar());
    expect(consultasDe('/doses?dia=2026-12-22')).toBe(4);
  });

  it('registrar: com atrasada, o botão fica só no aviso, e abre a folha dela', async () => {
    await montar();
    const aviso = rn.within(await rn.screen.findByTestId('hoje-atrasadas'));
    expect(rn.screen.getAllByRole('button', { name: 'Registrar dose' })).toHaveLength(1);
    await rn.fireEvent.press(aviso.getByRole('button', { name: 'Registrar dose' }));
    expect(rn.screen.getByText('1 comprimido. Horário da receita: 14h.')).toBeTruthy();
    await rn.fireEvent.press(rn.screen.getByRole('button', { name: 'Salvar dose' }));
    expect(mockEnviar.mock.calls[0][0].corpo).toMatchObject({ prescricao_id: 'presc-Cálcio 600 mg', resultado: 'dada' });
    expect(rn.screen.queryByRole('button', { name: 'Salvar dose' })).toBeNull();
    expect(rn.screen.getByText('Cálcio 600 mg: dose dada às 14h30.')).toBeTruthy();
  });

  it('registrar: sem atrasada, cada dose do próximo horário tem o seu botão', async () => {
    doses = [dose('Losartana 50 mg', '23:00', 'pendente'), dose('Metoprolol 25 mg', '23:00', 'pendente')];
    await montar();
    await rn.screen.findByTestId('hoje-proxima-dose');
    expect(rn.screen.getAllByRole('button', { name: 'Registrar dose' })).toHaveLength(2);
    const grupo = rn.within(rn.screen.getByLabelText('Metoprolol 25 mg'));
    await rn.fireEvent.press(grupo.getByRole('button', { name: 'Registrar dose' }));
    await rn.fireEvent.press(rn.screen.getByRole('button', { name: 'Salvar dose' }));
    expect(mockEnviar.mock.calls[0][0].corpo).toMatchObject({ prescricao_id: 'presc-Metoprolol 25 mg' });
  });

  it('conflito: um aviso por dose, e a folha sobrevive à consulta que o tira da lista', async () => {
    plantao = plantaoDe({ id: 'bia', nome: 'Bia' });
    const dois = (resolucao: string | null) => [
      relato(ANA, 'dada', { gravado_em: '2026-12-22T11:05:00Z' }),
      relato({ id: 'celia', nome: 'Célia' }, 'dada', {
        id: 'reg-2',
        gravado_em: '2026-12-22T11:30:00Z',
        conflito: { com: 'reg', resolucao, resolvido_por: ANA, resolvido_em: '2026-12-22T17:30:00Z' },
      }),
    ];
    doses = [
      dose('Losartana 50 mg', '11:00', 'dada', { registros: dois(null) }),
      dose('Cálcio 600 mg', '11:00', 'dada', { registros: dois('dose_a_mais') }),
    ];
    await montar();
    const bloco = rn.within(await rn.screen.findByTestId('hoje-conflito'));
    expect(bloco.getAllByRole('button')).toHaveLength(1);
    doses = [dose('Losartana 50 mg', '11:00', 'dada', { registros: dois('mesma_dose') })];
    await rn.fireEvent.press(bloco.getByRole('button', { name: 'Losartana 50 mg tem dois registros. Ver registros' }));
    expect(await rn.screen.findByText('Foi a mesma dose')).toBeTruthy();
    expect(rn.screen.queryByTestId('hoje-conflito')).toBeNull();
    expect(rn.screen.getAllByTestId('conflito-relato')).toHaveLength(2);
  });

  it('conflito de ontem: continua na Hoje até alguém responder, e a dose comum de ontem não aparece', async () => {
    const prevista_para = '2026-12-21T23:00:00Z';
    const registros = (resolucao: string | null) => [
      relato(ANA, 'dada', { gravado_em: '2026-12-21T23:05:00Z' }),
      relato(ANA, 'dada', { id: 'reg-2', gravado_em: '2026-12-21T23:06:00Z', conflito: { com: 'reg', resolucao, resolvido_por: ANA, resolvido_em: '2026-12-22T17:30:00Z' } }),
    ];
    dosesDeOntem = [
      dose('Losartana 50 mg', '23:00', 'dada', { prevista_para, registros: registros(null) }),
      dose('Dipirona', '23:00', 'atrasada', { prevista_para }),
    ];
    await montar();
    const botao = await rn.screen.findByRole('button', { name: 'Losartana 50 mg, dose de ontem, tem dois registros. Ver registros' });
    expect(rn.screen.queryByText(/Dipirona/)).toBeNull();
    dosesDeOntem = [dose('Losartana 50 mg', '23:00', 'dada', { prevista_para, registros: registros('dose_a_mais') })];
    await rn.fireEvent.press(botao);
    expect(rn.screen.getByText('Dose de 21 de dezembro, às 20h')).toBeTruthy();
    expect(await rn.screen.findByText('Foi dose a mais')).toBeTruthy();
    expect(rn.screen.queryByTestId('hoje-conflito')).toBeNull();
  });

  it('folha aberta na meia-noite: o registro de outra pessoa ainda aparece nela', async () => {
    const prevista_para = '2026-12-21T23:00:00Z';
    jest.setSystemTime(new Date('2026-12-22T02:59:30Z'));
    dosesDeOntem = [dose('Losartana 50 mg', '23:00', 'atrasada', { prevista_para })];
    await montar();
    await rn.fireEvent.press(rn.within(await rn.screen.findByTestId('hoje-atrasadas')).getByRole('button', { name: 'Registrar dose' }));
    const gravado_em = '2026-12-22T03:00:10Z';
    const dela = relato({ id: 'celia', nome: 'Célia' }, 'dada', { ocorrido_em: '2026-12-22T02:50:00Z', gravado_em });
    dosesDeOntem = [dose('Losartana 50 mg', '23:00', 'dada', { prevista_para, registros: [dela] })];
    await rn.act(async () => jest.advanceTimersByTime(60_000));
    expect(await rn.screen.findByText(/^Já registrada por Célia/)).toBeTruthy();
  });

  describe('dose da véspera sem registro', () => {
    // 23h25 do dia 21, em São Paulo.
    const tarde = '2026-12-22T02:25:00Z';
    const deOntem = (nome: string, situacao: string, mais: object = {}) => dose(nome, '02:25', situacao, { prevista_para: tarde, ...mais });

    it('a virada da meia-noite não tira a atrasada da tela', async () => {
      jest.setSystemTime(new Date('2026-12-22T02:59:30Z'));
      dosesDeOntem = [deOntem('Losartana 50 mg', 'atrasada')];
      doses = [];
      await montar();
      expect(await rn.screen.findByText('Dose atrasada: Losartana 50 mg')).toBeTruthy();
      await rn.act(async () => jest.advanceTimersByTime(60_000));
      await rn.waitFor(() => expect(consultasDe('/doses?dia=2026-12-22')).toBeGreaterThan(0));
      const aviso = rn.within(await rn.screen.findByTestId('hoje-atrasadas'));
      expect(aviso.getByText('Dose atrasada: Losartana 50 mg')).toBeTruthy();
      expect(aviso.getByText('Era ontem, às 23h25. 1 comprimido.')).toBeTruthy();
      await rn.fireEvent.press(aviso.getByRole('button', { name: 'Registrar dose' }));
      expect(rn.screen.getByText('1 comprimido. Horário da receita: 21 de dezembro, às 23h25.')).toBeTruthy();
      await rn.fireEvent.changeText(rn.screen.getByLabelText('Hora'), '23:30');
      await rn.fireEvent.press(rn.screen.getByRole('button', { name: 'Salvar dose' }));
      expect(mockEnviar.mock.calls[0][0].corpo).toMatchObject({ prevista_para: tarde, ocorrido_em: '2026-12-22T02:30:00Z' });
    });

    it.each([
      ['11h59 depois', '2026-12-22T14:24:00Z', true],
      ['12h01 depois', '2026-12-22T14:26:00Z', false],
    ])('%s do horário', async (_nome, agora, aparece) => {
      jest.setSystemTime(new Date(agora));
      dosesDeOntem = [deOntem('Dipirona', 'atrasada')];
      doses = [];
      await montar();
      await rn.screen.findByTestId('hoje-atrasadas');
      expect(rn.screen.queryByText('Dose atrasada: Dipirona') !== null).toBe(aparece);
    });

    it('todas têm caminho na lista, e a que já tem registro não aparece', async () => {
      jest.setSystemTime(new Date('2026-12-22T03:10:00Z'));
      dosesDeOntem = [
        deOntem('Dipirona', 'atrasada'),
        deOntem('Cálcio', 'atrasada'),
        deOntem('Sinvastatina', 'recusada', { registros: [relato(ANA, 'recusada')] }),
      ];
      doses = [];
      await montar();
      const grupo = rn.within(await rn.screen.findByLabelText('Ontem, sem registro'));
      expect(grupo.getAllByRole('button')).toHaveLength(2);
      expect(rn.screen.getByText(/Outra dose também está atrasada/)).toBeTruthy();
      expect(rn.screen.queryByText(/Sinvastatina/)).toBeNull();
    });

    it.each(['pendente', 'conferir_antes'])('%s: só diz que falta o registro, e a próxima é a de hoje', async (situacao) => {
      jest.setSystemTime(new Date('2026-12-22T10:30:00Z'));
      dosesDeOntem = [deOntem('Dipirona', situacao)];
      doses = [dose('Enalapril', '11:00', 'pendente')];
      await montar();
      const aviso = rn.within(await rn.screen.findByTestId('hoje-atrasadas'));
      expect(aviso.getByText('Dose sem registro: Dipirona')).toBeTruthy();
      expect(aviso.getByText(`Era ontem, às 23h25. 1 comprimido.${situacao === 'pendente' ? '' : ' Conferir antes de registrar.'}`)).toBeTruthy();
      const proxima = rn.within(rn.screen.getByTestId('hoje-proxima-dose'));
      expect(proxima.getByText('Próxima dose às 8h')).toBeTruthy();
      expect(proxima.getByText('Enalapril')).toBeTruthy();
      expect(proxima.queryByText('Dipirona')).toBeNull();
      // Dois botões não cabem na primeira dobra: o da dose de hoje fica na lista.
      expect(proxima.queryByRole('button', { name: 'Registrar dose' })).toBeNull();
      expect(rn.screen.getByRole('button', { name: /^Registrar dose: 8h, Enalapril/ })).toBeTruthy();
      expect(rn.screen.queryByText(/Conferir antes de dar/)).toBeNull();
    });

    it('a atrasada de hoje vem antes da que só pede conferência', async () => {
      jest.setSystemTime(new Date('2026-12-22T12:00:00Z'));
      dosesDeOntem = [deOntem('Dipirona', 'conferir_antes')];
      doses = [dose('Enalapril', '11:00', 'atrasada')];
      await montar();
      expect(await rn.screen.findByText('Dose atrasada: Enalapril')).toBeTruthy();
      expect(rn.screen.getByText(/Outra dose também está sem registro\./)).toBeTruthy();
    });

    it('com as de hoje registradas, não diz que falta dose hoje', async () => {
      jest.setSystemTime(new Date('2026-12-22T12:00:00Z'));
      dosesDeOntem = [deOntem('Dipirona', 'atrasada')];
      doses = [dose('Enalapril', '11:00', 'dada', { registros: [relato(ANA, 'dada')] })];
      await montar();
      expect(await rn.screen.findByText('Todas as doses de hoje têm registro')).toBeTruthy();
    });
  });

  it('véspera que não carrega: as doses de hoje ficam na tela, e a nova tentativa a busca de novo', async () => {
    dosesDeOntem = 'falha';
    doses = [dose('Enalapril', '20:00', 'pendente')];
    await montar();
    expect(await rn.screen.findByText('Não deu para ver as doses de ontem')).toBeTruthy();
    expect(rn.screen.queryByText('Nenhuma dose atrasada')).toBeNull();
    const antes = consultasDe('/doses?dia=2026-12-21');
    await rn.fireEvent.press(await rn.screen.findByRole('button', { name: 'Tentar de novo' }));
    expect(consultasDe('/doses?dia=2026-12-21')).toBeGreaterThan(antes);
  });

  it('véspera ainda sem resposta: não afirma que não há atraso', async () => {
    dosesDeOntem = 'esperando';
    doses = [dose('Enalapril', '20:00', 'pendente')];
    await montar();
    expect(await rn.screen.findByText('Conferindo as doses de ontem')).toBeTruthy();
    expect(rn.screen.queryByText('Nenhuma dose atrasada')).toBeNull();
  });

  it('conferir antes com a hora vencida: fica no aviso, e a próxima é a que ainda vem', async () => {
    doses = [dose('Losartana 50 mg', '11:00', 'conferir_antes'), dose('Enalapril', '19:00', 'pendente')];
    await montar();
    const aviso = rn.within(await rn.screen.findByTestId('hoje-atrasadas'));
    expect(aviso.getByText('Dose sem registro: Losartana 50 mg')).toBeTruthy();
    expect(aviso.getByText('Era às 8h. 1 comprimido. Conferir antes de dar.')).toBeTruthy();
    const proxima = rn.within(rn.screen.getByTestId('hoje-proxima-dose'));
    expect(proxima.getByText('Próxima dose às 16h')).toBeTruthy();
    expect(proxima.queryByText('Losartana 50 mg')).toBeNull();
  });

  it('só a conferir vencida: a tela não diz que todas as doses de hoje têm registro', async () => {
    doses = [dose('Losartana 50 mg', '11:00', 'conferir_antes')];
    await montar();
    expect(await rn.screen.findByText('Nenhuma outra dose hoje')).toBeTruthy();
  });

  it('conflito: a dose que saiu da lista do dia conta como resolvida', async () => {
    plantao = plantaoDe({ id: 'bia', nome: 'Bia' });
    const gravado_em = '2026-12-22T11:05:00Z';
    doses = [
      dose('Losartana 50 mg', '11:00', 'dada', {
        registros: [relato(ANA, 'dada', { gravado_em }), relato(ANA, 'dada', { id: 'reg-2', gravado_em, conflito: { com: 'reg', resolucao: null } })],
      }),
    ];
    await montar();
    const botao = await rn.screen.findByRole('button', { name: /Ver registros$/ });
    doses = [];
    await rn.fireEvent.press(botao);
    expect(await rn.screen.findByText('Este conflito já foi resolvido')).toBeTruthy();
  });

  it('linha da lista: abre a folha daquela dose, com nome completo', async () => {
    await montar();
    await rn.fireEvent.press(
      await rn.screen.findByRole('button', { name: 'Registrar dose: 8h, Losartana 50 mg. Dada por Ana às 8h05' }),
    );
    expect(rn.screen.getByText('Já registrada por Ana às 8h05')).toBeTruthy();
  });

  it('folha aberta: consulta a dose de novo, e o relato de outra pessoa aparece', async () => {
    await montar();
    const aviso = rn.within(await rn.screen.findByTestId('hoje-atrasadas'));
    doses = [dose('Cálcio 600 mg', '17:00', 'dada', { registros: [relato(ANA, 'dada')] })];
    await rn.fireEvent.press(aviso.getByRole('button', { name: 'Registrar dose' }));
    expect(await rn.screen.findByText('Já registrada por Ana às 8h05')).toBeTruthy();
    expect(rn.screen.queryByRole('button', { name: 'Salvar dose' })).toBeNull();
  });

  it('só se necessário: mostra a última dose e registra sem horário, mesmo sem dose no dia', async () => {
    doses = [];
    seNecessario = [
      {
        prescricao_id: 'presc-dipirona',
        remedio_id: 'rem-9',
        remedio_nome: 'Dipirona gotas',
        unidade: 'gota',
        via: 'oral',
        quantidade: '30',
        orientacao: 'Se tiver dor.',
        intervalo_minimo_min: 360,
        maximo_dia: 4,
        ultimo_local: null,
        ultima_dose: { registro_id: 'reg-9', autor: ANA, ocorrido_em: '2026-12-22T11:05:00Z' },
      },
    ];
    await montar();
    expect(await rn.screen.findByText('Só se necessário')).toBeTruthy();
    expect(rn.screen.getByText('Última dose: Ana, 22 de dezembro, às 8h05')).toBeTruthy();
    const grupo = rn.within(rn.screen.getByLabelText('Dipirona gotas'));
    await rn.fireEvent.press(grupo.getByRole('button', { name: 'Registrar dose' }));
    await rn.fireEvent.press(rn.screen.getByRole('button', { name: 'Salvar dose' }));
    expect(mockEnviar.mock.calls[0][0].corpo).toMatchObject({ prescricao_id: 'presc-dipirona' });
    expect(mockEnviar.mock.calls[0][0].corpo).not.toHaveProperty('prevista_para');
  });

  it('meia-noite: a tela passa para o dia novo sozinha', async () => {
    jest.setSystemTime(new Date('2026-12-23T02:59:30Z'));
    await montar();
    expect(rn.screen.getByText('Terça, 22 de dezembro')).toBeTruthy();
    await rn.act(async () => jest.advanceTimersByTime(60_000));
    expect(rn.screen.getByText('Quarta, 23 de dezembro')).toBeTruthy();
    expect(consultasDe('/doses?dia=2026-12-23')).toBe(1);
  });
});

describe('remédio parado', () => {
  it('linha: mostra o nome, quando parou e por quem, e abre a ficha do remédio', async () => {
    parados = [parado('rem-losartana', 'Losartana 50 mg', PARADO_EM)];
    await montar();
    const linha = await rn.screen.findByTestId('hoje-parado');
    expect(rn.within(linha).getByText('Losartana 50 mg parou de ser usado')).toBeTruthy();
    expect(rn.within(linha).getByText('Às 10h05, por Ana')).toBeTruthy();
    expect(StyleSheet.flatten(linha.props.style).minHeight).toBeGreaterThanOrEqual(48);
    await rn.fireEvent.press(rn.screen.getByRole('button', { name: 'Losartana 50 mg parou de ser usado. Às 10h05, por Ana' }));
    expect(mockRoteador.push).toHaveBeenCalledWith('/remedios/rem-losartana');
  });

  it('dois parados: o mais recente fica em cima', async () => {
    parados = [parado('rem-calcio', 'Cálcio 600 mg', '2026-12-22T12:00:00Z'), parado('rem-losartana', 'Losartana 50 mg', PARADO_EM)];
    await montar();
    const linhas = await rn.screen.findAllByTestId('hoje-parado');
    expect(linhas).toHaveLength(2);
    expect(rn.within(linhas[0]).getByText('Losartana 50 mg parou de ser usado')).toBeTruthy();
    expect(rn.within(linhas[1]).getByText('Cálcio 600 mg parou de ser usado')).toBeTruthy();
  });

  it('some quando o prazo do desfazer passa, sem sair da tela', async () => {
    parados = [parado('rem-losartana', 'Losartana 50 mg', PARADO_EM, { desfazer_ate: '2026-12-22T17:30:30Z' })];
    await montar();
    await rn.screen.findByTestId('hoje-parado');
    await rn.act(async () => jest.advanceTimersByTime(60_000));
    expect(rn.screen.queryByTestId('hoje-parado')).toBeNull();
  });

  it('aparece sem sair da tela quando outra pessoa para o remédio', async () => {
    parados = [];
    await montar();
    await rn.screen.findByTestId('hoje-proxima-dose');
    expect(rn.screen.queryByTestId('hoje-parado')).toBeNull();
    parados = [parado('rem-losartana', 'Losartana 50 mg', PARADO_EM)];
    await rn.act(async () => jest.advanceTimersByTime(60_000));
    expect(await rn.screen.findByTestId('hoje-parado')).toBeTruthy();
  });

  it('consulta com falha: a tela segue com as doses e sem a linha', async () => {
    parados = 'falha';
    await montar();
    expect(await rn.screen.findByTestId('hoje-proxima-dose')).toBeTruthy();
    expect(rn.screen.queryByTestId('hoje-parado')).toBeNull();
  });

  it('servidor sem o campo parados: a tela abre sem a linha', async () => {
    parados = undefined;
    await montar();
    expect(await rn.screen.findByTestId('hoje-proxima-dose')).toBeTruthy();
    expect(rn.screen.queryByTestId('hoje-parado')).toBeNull();
  });

  it('conferir antes por parada: a explicação diz que o remédio estava parado', async () => {
    doses = [dose('Metoprolol 25 mg', '23:00', 'conferir_antes', { conferir_por: 'parada' })];
    await montar();
    const proxima = await rn.screen.findByTestId('hoje-proxima-dose');
    expect(rn.within(proxima).getByText('Conferir antes de dar')).toBeTruthy();
    expect(rn.within(proxima).getByText('O remédio estava parado neste horário. Confira antes de dar.')).toBeTruthy();
    expect(rn.within(proxima).queryByText('Chegou um registro de antes da mudança de dose ou horário.')).toBeNull();
  });

  it('conferir antes por parada, já vencida: o aviso diz que o remédio estava parado', async () => {
    doses = [dose('Metoprolol 25 mg', '11:00', 'conferir_antes', { conferir_por: 'parada' })];
    await montar();
    const aviso = await rn.screen.findByTestId('hoje-atrasadas');
    expect(rn.within(aviso).getByText(/O remédio estava parado neste horário\. Confira antes de dar\./)).toBeTruthy();
  });

  it('conferir antes por mudança: a explicação continua a de mudança de dose', async () => {
    doses = [dose('Metoprolol 25 mg', '23:00', 'conferir_antes', { conferir_por: 'mudanca' })];
    await montar();
    const proxima = await rn.screen.findByTestId('hoje-proxima-dose');
    expect(rn.within(proxima).getByText('Chegou um registro de antes da mudança de dose ou horário.')).toBeTruthy();
  });
});

describe('alergias', () => {
  it('mostra o texto inteiro que a equipe escreveu', async () => {
    alergias = ' Dipirona e frutos do mar ';
    await montar();
    expect(await rn.screen.findByText('Alergias: Dipirona e frutos do mar')).toBeTruthy();
  });

  it('sem alergia anotada, não mostra nada', async () => {
    await montar();
    expect(await rn.screen.findByText('Dona Lúcia')).toBeTruthy();
    expect(rn.screen.queryByTestId('alergias')).toBeNull();
  });

  it('sem conseguir ler, diz que não leu', async () => {
    const normal = mockPedir.getMockImplementation();
    mockPedir.mockImplementation(async (metodo: string, rota: string) => {
      if (rota === '/api/pacientes/pac-1') throw new SemRede();
      return normal?.(metodo, rota);
    });
    await montar();
    expect(await rn.screen.findByText('Não deu para carregar as alergias. Confira a internet.')).toBeTruthy();
  });
});
