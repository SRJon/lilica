import * as React from 'react';
import * as rn from '@testing-library/react-native';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { FalhaDaApi, SemRede } from '../api/cliente';
import type { components } from '../api/tipos';
import { ProvedorDeRecado } from '../componentes/Recado';
import { Conflito } from './Conflito';

type Dose = components['schemas']['DoseDoDia'];

const mockPedir = jest.fn();
const mockFocar = jest.fn();
const mockPaciente = { id: 'pac/1', papel: 'cuidadora', fuso: 'America/Sao_Paulo' };

jest.mock('../api/cliente', () => ({
  ...jest.requireActual('../api/cliente'),
  pedir: (...args: unknown[]) => mockPedir(...args),
  usarPaciente: () => mockPaciente,
}));
jest.mock('../api/sessao', () => ({ usarSessao: () => ({ estado: 'dentro', eu: { usuario: { id: 'bia' } } }) }));
jest.mock('../componentes/foco', () => ({
  ...jest.requireActual('../componentes/foco'),
  focarTrecho: (trecho: { props: { testID: string } }) => mockFocar(trecho.props.testID),
}));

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

const ANA = { id: 'ana', nome: 'Ana' };
const BIA = { id: 'bia', nome: 'Bia' };
const CELIA = { id: 'celia', nome: 'Célia' };
const ABERTO = { com: 'reg-1', resolucao: null, resolvido_por: null, resolvido_em: null };
const RESOLVIDO = { ...ABERTO, resolucao: 'mesma_dose', resolvido_por: ANA, resolvido_em: '2026-12-22T16:35:00Z' };
const MESMA = 'Foi a mesma dose. O relato de Célia fica marcado como repetido. O estoque continua igual.';
const A_MAIS = 'Foi dose a mais. Sai mais 1 comprimido do estoque, e o app cria uma ocorrência importante.';

function relato(id: string, autor: object, hora: string, mais: object = {}, resultado = 'dada') {
  return {
    id,
    tipo: 'dose',
    autor,
    ocorrido_em: `2026-12-22T${hora}:00Z`,
    gravado_em: `2026-12-22T${hora}:00Z`,
    dose: { resultado, quantidade: resultado === 'dada' ? '1' : null, unidade: 'comprimido' },
    conflito: null,
    anulacao: null,
    ...mais,
  };
}

const PRIMEIRO = relato('reg-1', ANA, '11:04');
const segundo = (mais: object = {}, resultado = 'dada') =>
  relato('reg/2', CELIA, '11:10', { gravado_em: '2026-12-22T12:32:00Z', conflito: ABERTO, ...mais }, resultado);

const dose = (...registros: object[]) =>
  ({
    prescricao_id: 'presc-1',
    remedio_nome: 'Metformina 850 mg',
    unidade: 'comprimido',
    quantidade: '1',
    prevista_para: '2026-12-22T11:00:00Z',
    situacao: 'dada',
    registros,
  }) as unknown as Dose;

let cliente: QueryClient;
let invalidar: jest.SpyInstance;
let plantao: object | null | Error;
let responder: () => Promise<unknown>;
const aoFechar = jest.fn();

// `atual` é a última consulta. A folha guarda a dose da abertura.
let aberturaDaDose: Dose;
const arvore = (atual: Dose, aberta = true) => (
  <QueryClientProvider client={cliente}>
    <ProvedorDeRecado>
      <Conflito dose={aberturaDaDose} registros={atual.registros} aberta={aberta} aoFechar={aoFechar} />
    </ProvedorDeRecado>
  </QueryClientProvider>
);

async function montar(atual = dose(PRIMEIRO, segundo())) {
  aberturaDaDose = atual;
  const tela = await rn.render(arvore(atual));
  // O react-query avisa a tela num temporizador, que aqui é falso.
  await rn.act(async () => jest.advanceTimersByTimeAsync(0));
  return tela;
}

const envios = () => mockPedir.mock.calls.filter(([metodo]) => metodo === 'POST');
const escolher = (nome: string) => rn.fireEvent.press(rn.screen.getByRole('radio', { name: nome }));
const salvar = () => rn.fireEvent.press(rn.screen.getByRole('button', { name: 'Salvar resposta' }));
const invalidadas = () => invalidar.mock.calls.map(([{ queryKey }]) => queryKey[1]);

beforeEach(() => {
  jest.useFakeTimers({ now: new Date('2026-12-22T17:30:00Z') });
  cliente = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
  invalidar = jest.spyOn(cliente, 'invalidateQueries');
  mockPaciente.papel = 'cuidadora';
  plantao = { id: 'pl-1', cuidadora: BIA, inicio: '2026-12-22T10:00:00Z', fim: null };
  responder = async () => ({});
  aoFechar.mockReset();
  mockFocar.mockReset();
  mockPedir.mockReset().mockImplementation(async (metodo: string) => {
    if (metodo === 'POST') return responder();
    if (plantao instanceof Error) throw plantao;
    return plantao;
  });
});

afterEach(async () => {
  await rn.cleanup();
  cliente.clear();
  jest.useRealTimers();
});

describe('Conflito', () => {
  it('dois relatos: mostra autor, hora, quantidade e gravação, sem resposta escolhida', async () => {
    await montar();
    expect(rn.screen.getByText('Dose das 8h')).toBeTruthy();
    const [um, dois] = rn.screen.getAllByTestId('conflito-relato').map((bloco) => rn.within(bloco));
    for (const texto of ['Ana', '8h04', '1 comprimido', 'gravado às 8h04']) expect(um.getByText(texto)).toBeTruthy();
    for (const texto of ['Célia', '8h10', '1 comprimido', 'gravado às 9h32']) expect(dois.getByText(texto)).toBeTruthy();
    for (const opcao of rn.screen.getAllByRole('radio')) expect(opcao).not.toBeChecked();
    expect(rn.screen.getByText('Se não souber, fale com Ana e Célia antes. Em emergência, ligue 192.')).toBeTruthy();
  });

  it('gravado em outro dia: mostra a data; mesmo autor: a hora separa os registros', async () => {
    await montar(dose(PRIMEIRO, segundo({ autor: ANA, gravado_em: '2026-12-23T12:00:00Z' })));
    expect(rn.screen.getByText('gravado em 23 de dezembro, às 9h')).toBeTruthy();
    expect(rn.screen.getByText('O relato de Ana às 8h10 fica marcado como repetido. O estoque continua igual.')).toBeTruthy();
    expect(rn.screen.getByText('Se não souber, fale com Ana antes. Em emergência, ligue 192.')).toBeTruthy();
  });

  it('dois conflitos abertos: resolve o mais antigo primeiro', async () => {
    await montar(dose(PRIMEIRO, segundo(), relato('reg-3', BIA, '11:20', { conflito: ABERTO })));
    expect(rn.screen.getByRole('radio', { name: MESMA })).toBeTruthy();
    expect(rn.screen.getAllByTestId('conflito-relato')).toHaveLength(2);
    expect(rn.screen.getByText(/^Esta dose tem outro conflito\./)).toBeTruthy();
  });

  it('mesmo autor nos dois: o recado diz qual relato é o repetido', async () => {
    await montar(dose(PRIMEIRO, segundo({ autor: ANA })));
    expect(rn.screen.queryByText(/^Esta dose tem outro conflito\./)).toBeNull();
    await escolher('Foi a mesma dose. O relato de Ana às 8h10 fica marcado como repetido. O estoque continua igual.');
    await salvar();
    expect(rn.screen.getByText('Relato de Ana às 8h10 marcado como repetido')).toBeTruthy();
  });

  it('mesma dose: envia mesma_dose só depois de salvar', async () => {
    await montar();
    await escolher(MESMA);
    expect(envios()).toEqual([]);
    await salvar();
    expect(envios()).toEqual([['POST', '/api/pacientes/pac%2F1/doses/reg%2F2/resolver', { resposta: 'mesma_dose' }]]);
    expect(rn.screen.getByText('Relato de Célia marcado como repetido')).toBeTruthy();
    expect(aoFechar).toHaveBeenCalledTimes(1);
    expect(invalidadas()).toEqual(['doses', 'registros', 'resumo', 'remedios']);
  });

  it('dose a mais: avisa que o estoque baixa e envia dose_a_mais', async () => {
    await montar();
    await escolher(A_MAIS);
    await salvar();
    expect(envios()[0][2]).toEqual({ resposta: 'dose_a_mais' });
    expect(rn.screen.getByText('Dose a mais registrada como ocorrência')).toBeTruthy();
  });

  it('sem escolha: mostra o erro no campo e não envia', async () => {
    await montar();
    await salvar();
    expect(rn.screen.getByText('Escolha uma resposta.')).toBeTruthy();
    expect(envios()).toEqual([]);
    await escolher(MESMA);
    expect(rn.screen.queryByText('Escolha uma resposta.')).toBeNull();
  });

  it('dois toques no mesmo instante: envia uma vez', async () => {
    await montar();
    await escolher(MESMA);
    const botao = rn.screen.getByRole('button', { name: 'Salvar resposta' });
    await rn.act(async () => {
      botao.props.onClick?.({ nativeEvent: {}, persist: () => undefined, stopPropagation: () => undefined });
      botao.props.onClick?.({ nativeEvent: {}, persist: () => undefined, stopPropagation: () => undefined });
    });
    expect(envios()).toHaveLength(1);
  });

  it.each([
    ['outra pessoa de plantão', { cuidadora: ANA }, 'Quem responde é a cuidadora de plantão, Ana, ou o responsável.'],
    ['ninguém de plantão', null, 'Quem responde é o responsável, ou a cuidadora que assumir o plantão.'],
    ['plantão sem resposta', new SemRede(), 'Quem responde é a cuidadora de plantão ou o responsável.'],
  ])('sem permissao, %s: vê o conflito, sem os botões', async (_caso, atual, frase) => {
    plantao = atual;
    await montar();
    expect(rn.screen.getAllByTestId('conflito-relato')).toHaveLength(2);
    expect(rn.screen.getByText('Falta resolver')).toBeTruthy();
    expect(rn.screen.getByText(frase)).toBeTruthy();
    expect(rn.screen.queryAllByRole('radio')).toEqual([]);
    expect(rn.screen.queryByRole('button', { name: 'Salvar resposta' })).toBeNull();
  });

  it('responsável: resolve sem estar de plantão', async () => {
    mockPaciente.papel = 'responsavel';
    plantao = null;
    await montar();
    expect(rn.screen.getAllByRole('radio')).toHaveLength(2);
  });

  it('ja resolvido: o 409 mantém a folha aberta e mostra quem resolveu', async () => {
    responder = async () => Promise.reject(new FalhaDaApi(409, 'conflito_resolvido'));
    const tela = await montar();
    await escolher(A_MAIS);
    await salvar();
    expect(rn.screen.getByText('Este conflito já foi resolvido')).toBeTruthy();
    expect(rn.screen.queryByRole('button', { name: 'Salvar resposta' })).toBeNull();
    expect(aoFechar).not.toHaveBeenCalled();
    expect(invalidadas()).toEqual(['doses', 'registros', 'resumo', 'remedios']);
    expect(mockFocar).toHaveBeenLastCalledWith('conflito-situacao');
    await tela.rerender(arvore(dose(PRIMEIRO, segundo({ conflito: RESOLVIDO }))));
    expect(rn.screen.getByText('Foi a mesma dose')).toBeTruthy();
    expect(rn.screen.getByText('Ana respondeu às 13h35. O relato de Célia ficou marcado como repetido e continua na linha do tempo.')).toBeTruthy();
  });

  const anulacao = { autor: CELIA, anulado_em: '2026-12-22T16:40:00Z', motivo: 'engano' };
  it.each([
    ['resolvido', [PRIMEIRO, segundo({ conflito: RESOLVIDO, anulacao: { ...anulacao, autor: ANA } })], /^Ana respondeu às 13h35\./],
    ['anulado pelo próprio autor', [PRIMEIRO, segundo({ conflito: { ...RESOLVIDO, resolvido_por: CELIA }, anulacao })], /^Célia marcou como errado o registro de Célia às 13h40\./],
    ['dose a mais', [PRIMEIRO, segundo({ conflito: { ...RESOLVIDO, resolucao: 'dose_a_mais' } })], /^Ana respondeu às 13h35\. O estoque baixou de novo/],
    ['repetido, pela resposta da própria autora', [PRIMEIRO, segundo({ conflito: { ...RESOLVIDO, resolvido_por: CELIA }, anulacao: { ...anulacao, motivo: 'Mesma dose' } })], /^Célia respondeu às 13h35\. O relato de Célia ficou marcado como repetido/],
    ['recusa resolvida', [PRIMEIRO, segundo({ conflito: RESOLVIDO }, 'recusada')], /^Ana respondeu às 13h35\. A recusa de Célia deixou de valer/],
    ['anulado', [PRIMEIRO, segundo({ anulacao })], /^Célia marcou como errado o registro de Célia às 13h40\./],
    ['dose dada anulada', [{ ...PRIMEIRO, anulacao }, segundo({ conflito: { ...ABERTO, resolucao: 'dose_anulada' } })], /^Célia marcou como errado o registro de Ana às 13h40\./],
    ['fora da consulta', [PRIMEIRO], 'Este conflito já foi resolvido'],
  ])('encerrado por outra pessoa com a folha aberta, %s: os botões saem e o desfecho aparece', async (_caso, registros, texto) => {
    const tela = await montar();
    await escolher(MESMA);
    await tela.rerender(arvore(dose(...registros)));
    expect(rn.screen.getByText(texto)).toBeTruthy();
    expect(rn.screen.queryAllByRole('radio')).toEqual([]);
    expect(rn.screen.queryByRole('button', { name: 'Salvar resposta' })).toBeNull();
    expect(rn.screen.getAllByTestId('conflito-relato')).toHaveLength(2);
    expect(mockFocar).toHaveBeenCalledWith('conflito-situacao');
    expect(envios()).toEqual([]);
  });

  it('recusa: oferece só tirar a recusa', async () => {
    await montar(dose(PRIMEIRO, segundo({}, 'recusada')));
    expect(rn.screen.getByText('Recusada')).toBeTruthy();
    expect(rn.screen.getAllByRole('radio')).toHaveLength(1);
    await escolher('Foi a mesma dose. A recusa de Célia deixa de valer. O estoque continua igual.');
    await salvar();
    expect(envios()[0][2]).toEqual({ resposta: 'mesma_dose' });
    expect(rn.screen.getByText('Recusa de Célia deixou de valer')).toBeTruthy();
  });

  it('403: diz quem resolve e consulta o plantão de novo', async () => {
    responder = async () => Promise.reject(new FalhaDaApi(403, 'papel_insuficiente'));
    await montar();
    await escolher(MESMA);
    plantao = { cuidadora: ANA };
    let soltar = () => undefined as void;
    const espera = new Promise<void>((resolve) => (soltar = resolve));
    const normal = mockPedir.getMockImplementation()!;
    mockPedir.mockImplementation(async (metodo: string) => {
      if (metodo === 'GET') await espera;
      return normal(metodo);
    });
    await salvar();
    expect(rn.screen.getByText('Só o responsável ou quem está de plantão resolve.')).toBeTruthy();
    expect(invalidadas()).toEqual(['plantao']);
    await rn.act(async () => soltar());
    expect(await rn.screen.findByText('Falta resolver')).toBeTruthy();
    expect(rn.screen.queryAllByRole('radio')).toEqual([]);
  });

  describe('409 conflito_aberto', () => {
    const terceiro = (mais: object = {}) => relato('reg-3', BIA, '11:20', { conflito: { ...ABERTO, com: 'reg/2' }, ...mais });
    const MESMA_DA_BIA = 'Foi a mesma dose. O relato de Bia fica marcado como repetido. O estoque continua igual.';
    const respostas = (...fila: (string | null)[]) => {
      responder = async () => {
        const codigo = fila.shift();
        if (codigo) throw new FalhaDaApi(409, codigo);
        return {};
      };
    };

    it('leva ao outro relato, volta com a escolha marcada e só então fecha', async () => {
      respostas('conflito_aberto', null, null);
      const tela = await montar();
      await escolher(MESMA);
      await salvar();
      // O terceiro relato chegou depois da abertura: a lista ainda não o tem.
      expect(rn.screen.getByText('A resposta ainda não foi salva')).toBeTruthy();
      expect(rn.screen.getByRole('radio', { name: MESMA })).toBeChecked();
      expect(invalidadas()).toContain('doses');

      await tela.rerender(arvore(dose(PRIMEIRO, segundo(), terceiro())));
      expect(rn.screen.getByText('Responda este registro antes')).toBeTruthy();
      expect(rn.screen.getByText(/Sua resposta sobre o registro de Célia ainda não foi salva\./)).toBeTruthy();
      expect(mockFocar).toHaveBeenLastCalledWith('conflito-ordem');
      expect(rn.screen.getByRole('radio', { name: MESMA_DA_BIA })).not.toBeChecked();
      await escolher(MESMA_DA_BIA);
      await salvar();
      expect(aoFechar).not.toHaveBeenCalled();

      expect(rn.screen.getByText('Falta salvar esta resposta')).toBeTruthy();
      expect(rn.screen.getByRole('radio', { name: MESMA })).toBeChecked();
      await salvar();
      expect(envios().map(([, rota]) => rota.split('/').at(-2))).toEqual(['reg%2F2', 'reg-3', 'reg%2F2']);
      expect(envios().map(([, , corpo]) => corpo.resposta)).toEqual(['mesma_dose', 'mesma_dose', 'mesma_dose']);
      expect(aoFechar).toHaveBeenCalledTimes(1);
    });

    it('outra pessoa responde o relato que vinha antes: a folha volta à primeira resposta', async () => {
      respostas('conflito_aberto');
      const tela = await montar(dose(PRIMEIRO, segundo(), terceiro()));
      await escolher(MESMA);
      await salvar();
      expect(rn.screen.getByText('Responda este registro antes')).toBeTruthy();
      await tela.rerender(arvore(dose(PRIMEIRO, segundo(), terceiro({ conflito: { ...RESOLVIDO, com: 'reg/2' } }))));
      expect(rn.screen.getByRole('radio', { name: MESMA })).toBeChecked();
      expect(rn.screen.getByText('Falta salvar esta resposta')).toBeTruthy();
      expect(aoFechar).not.toHaveBeenCalled();
    });

    it('o relato que vinha antes já tem resposta no servidor: volta à primeira', async () => {
      respostas('conflito_aberto', 'conflito_resolvido');
      await montar(dose(PRIMEIRO, segundo(), terceiro()));
      await escolher(MESMA);
      await salvar();
      await escolher(MESMA_DA_BIA);
      await salvar();
      expect(rn.screen.getByRole('radio', { name: MESMA })).toBeChecked();
      expect(aoFechar).not.toHaveBeenCalled();
    });

    const QUARTO = relato('reg-4', ANA, '11:30', { conflito: { ...ABERTO, com: 'reg-3' } });
    const escolherDoseAMais = () => rn.fireEvent.press(rn.screen.getByRole('radio', { name: /^Foi dose a mais/ }));

    it('quatro relatos: a ordem se repete até o último', async () => {
      respostas('conflito_aberto', 'conflito_aberto', null, null, null);
      await montar(dose(PRIMEIRO, segundo(), terceiro(), QUARTO));
      await escolher(MESMA);
      await salvar();
      await escolher(MESMA_DA_BIA);
      await salvar();
      await escolherDoseAMais();
      await salvar();
      expect(rn.screen.getByRole('radio', { name: MESMA_DA_BIA })).toBeChecked();
      await salvar();
      expect(rn.screen.getByRole('radio', { name: MESMA })).toBeChecked();
      await salvar();
      expect(aoFechar).toHaveBeenCalledTimes(1);
    });

    it('recusa presa ao mesmo relato não bloqueia: a folha vai à dose dada', async () => {
      respostas('conflito_aberto');
      const recusa = relato('reg-r', ANA, '11:15', { conflito: { ...ABERTO, com: 'reg/2' } }, 'recusada');
      await montar(dose(PRIMEIRO, segundo(), recusa, terceiro()));
      await escolher(MESMA);
      await salvar();
      expect(rn.screen.getByRole('radio', { name: MESMA_DA_BIA })).toBeTruthy();
    });

    it('escolha trocada depois da recusa: volta a nova, e não a enviada', async () => {
      respostas('conflito_aberto', null, null);
      const tela = await montar();
      await escolher(MESMA);
      await salvar();
      await escolherDoseAMais();
      await tela.rerender(arvore(dose(PRIMEIRO, segundo(), terceiro())));
      await escolher(MESMA_DA_BIA);
      await salvar();
      expect(rn.screen.getByRole('radio', { name: MESMA })).not.toBeChecked();
      await salvar();
      expect(envios().at(-1)?.[2].resposta).toBe('dose_a_mais');
    });

    it('adiada mais nova encerrada por fora: a folha segue para a primeira', async () => {
      respostas('conflito_aberto', 'conflito_aberto');
      const tela = await montar(dose(PRIMEIRO, segundo(), terceiro(), QUARTO));
      await escolher(MESMA);
      await salvar();
      await escolher(MESMA_DA_BIA);
      await salvar();
      const resolvido = { conflito: { ...RESOLVIDO, com: 'reg/2' } };
      await tela.rerender(arvore(dose(PRIMEIRO, segundo(), terceiro(resolvido), { ...QUARTO, conflito: { ...RESOLVIDO, com: 'reg-3' } })));
      expect(rn.screen.getByText('Falta salvar esta resposta')).toBeTruthy();
      expect(rn.screen.getByRole('radio', { name: MESMA })).toBeChecked();
    });

    it('resposta gravada com a rede caída: a folha segue para a primeira', async () => {
      respostas('conflito_aberto', 'conflito_aberto', null);
      const tela = await montar(dose(PRIMEIRO, segundo(), terceiro(), QUARTO));
      await escolher(MESMA);
      await salvar();
      await escolher(MESMA_DA_BIA);
      await salvar();
      await escolherDoseAMais();
      await salvar();
      responder = async () => {
        throw new SemRede();
      };
      await salvar();
      await tela.rerender(arvore(dose(PRIMEIRO, segundo(), terceiro({ conflito: { ...RESOLVIDO, com: 'reg/2' } }), QUARTO)));
      expect(rn.screen.getByRole('radio', { name: MESMA })).toBeChecked();
    });

    it('a adiada é resolvida por fora: sai o pedido de responder antes', async () => {
      respostas('conflito_aberto');
      const tela = await montar(dose(PRIMEIRO, segundo(), terceiro()));
      await escolher(MESMA);
      await salvar();
      await tela.rerender(arvore(dose(PRIMEIRO, segundo({ conflito: RESOLVIDO }), terceiro())));
      expect(rn.screen.queryByText('Responda este registro antes')).toBeNull();
      expect(rn.screen.queryByTestId('conflito-acao')).toBeNull();
      expect(rn.screen.getByText(/Esta dose tem outro conflito/)).toBeTruthy();
    });
  });

  it('sem rede: não afirma que falhou, leva o foco ao aviso e deixa tentar de novo', async () => {
    responder = async () => Promise.reject(new SemRede());
    await montar();
    await escolher(MESMA);
    await salvar();
    expect(rn.screen.getByText('A resposta pode ter sido gravada. Confira a internet e tente de novo.')).toBeTruthy();
    expect(mockFocar).toHaveBeenLastCalledWith('conflito-falha');
    await salvar();
    expect(envios()).toHaveLength(2);
    expect(aoFechar).not.toHaveBeenCalled();
    expect(invalidadas()).toContain('doses');
  });

  it.each([
    ['gravou', () => ({}), 'Relato de Célia marcado como repetido'],
    ['falhou', () => Promise.reject(new SemRede()), 'Metformina 850 mg. Sem resposta do servidor. A resposta pode ter sido gravada. Confira a internet e tente de novo.'],
  ])('folha fechada no meio do envio, %s: o recado sai do mesmo jeito', async (_caso, fim, recado) => {
    let soltar = () => undefined as void;
    const espera = new Promise<void>((resolve) => (soltar = resolve));
    responder = () => espera.then(fim);
    const tela = await montar();
    await escolher(MESMA);
    await salvar();
    await tela.rerender(arvore(dose(PRIMEIRO, segundo()), false));
    await rn.act(async () => soltar());
    expect(rn.screen.getByText(recado)).toBeTruthy();
    expect(aoFechar).not.toHaveBeenCalled();
  });

  it('o próprio envio na consulta antes da resposta: o formulário espera', async () => {
    let soltar = () => undefined as void;
    responder = () => new Promise<void>((resolve) => (soltar = resolve));
    const tela = await montar();
    await escolher(MESMA);
    await salvar();
    await tela.rerender(arvore(dose(PRIMEIRO, segundo({ conflito: RESOLVIDO }))));
    expect(rn.screen.getByRole('button', { name: 'Salvar resposta' })).toBeTruthy();
    await rn.act(async () => soltar());
    expect(aoFechar).toHaveBeenCalledTimes(1);
  });
});
