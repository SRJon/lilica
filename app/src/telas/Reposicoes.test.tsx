import * as rn from '@testing-library/react-native';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { FalhaDaApi, SemRede } from '../api/cliente';
import RotaDasReposicoes from '../app/reposicoes';
import { focarTrecho } from '../componentes/foco';
import { ProvedorDeRecado } from '../componentes/Recado';

const mockRoteador = { dismissTo: jest.fn(), push: jest.fn(), replace: jest.fn() };
const mockPedir = jest.fn();
const mockPaciente = { id: 'pac/1', papel: 'cuidadora', fuso: 'America/Sao_Paulo' };
const mockEfeitos = new Set<{ entrar: () => void; sair: () => void }>();
// Outra tela por cima: esta perde o foco e continua montada.
const mockSairDoFoco = () => [...mockEfeitos].forEach(({ sair }) => sair());
const mockVoltarAoFoco = () => [...mockEfeitos].forEach(({ entrar }) => entrar());

jest.mock('expo-router', () => {
  const { useEffect } = jest.requireActual('react');
  return {
    useRouter: () => mockRoteador,
    usePathname: () => '/reposicoes',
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
jest.mock('../api/sessao', () => ({ usarSessao: () => ({ estado: 'dentro', eu: { usuario: { id: 'bia' } } }) }));
jest.mock('../componentes/foco', () => ({ ...jest.requireActual('../componentes/foco'), focarTrecho: jest.fn() }));
jest.mock('react-native/Libraries/Utilities/useColorScheme', () => ({ __esModule: true, default: () => 'light' }));
jest.mock('@react-native-async-storage/async-storage', () => ({
  __esModule: true,
  default: { getItem: jest.fn(async () => null), setItem: jest.fn(async () => undefined) },
}));

const BIA = { id: 'bia', nome: 'Bia' };
const CELIA = { id: 'celia', nome: 'Célia' };
const ANA = { id: 'ana', nome: 'Ana' };
const losartana = {
  id: 'rep/1',
  remedio_id: 'rem/1',
  remedio_nome: 'Losartana',
  exige_receita: false,
  dias_restantes: 6 as number | null,
  doses_restantes: null as number | null,
  situacao: 'aberta',
  situacao_desde: '2026-12-19T12:00:00Z',
  responsavel: null as typeof BIA | null,
};
type Item = typeof losartana;
const insulina: Item = { ...losartana, id: 'rep-2', remedio_id: 'rem-2', remedio_nome: 'Insulina', responsavel: CELIA };
const comReceita: Item = { ...losartana, exige_receita: true };

let itens: Item[];
let listar: jest.Mock;
let enviar: jest.Mock;
let cliente: QueryClient;

beforeEach(() => {
  // 12h em São Paulo.
  jest.useFakeTimers({ now: new Date('2026-12-22T15:00:00Z') });
  cliente = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
  for (const funcao of Object.values(mockRoteador)) funcao.mockReset();
  jest.mocked(focarTrecho).mockReset();
  itens = [];
  listar = jest.fn(async () => ({ itens }));
  enviar = jest.fn();
  mockPedir.mockReset().mockImplementation((metodo: string, ...resto: unknown[]) => (metodo === 'GET' ? listar(...resto) : enviar(...resto)));
});
afterEach(async () => {
  await rn.cleanup();
  cliente.clear();
  jest.useRealTimers();
});

const passar = (ms = 10) => rn.act(async () => void (await jest.advanceTimersByTimeAsync(ms)));
async function abrir(...lista: Item[]) {
  itens = lista;
  const montada = await rn.render(
    <QueryClientProvider client={cliente}>
      <ProvedorDeRecado>
        <RotaDasReposicoes />
      </ProvedorDeRecado>
    </QueryClientProvider>,
  );
  await passar();
  await passar();
  return montada;
}
const tela = () => rn.screen;
const texto = (procurado: string | RegExp) => tela().queryByText(procurado);
const acha = (nome: string) => tela().queryByRole('button', { name: nome });
const tocar = async (nome: string) => {
  await rn.fireEvent.press(tela().getByRole('button', { name: nome }));
  await passar();
};
const responsaveis = () => tela().getAllByTestId('reposicao-responsavel');
const recado = () => rn.within(tela().getByTestId('recado-regiao'));
// O servidor grava e devolve o item como ficou.
const gravaCom = (mudanca: Partial<Item>) =>
  enviar.mockImplementation(async (rota: string) => {
    const mudado = itens.find(({ id }) => rota.includes(encodeURIComponent(id))) as Item;
    itens = itens.map((item) => (item === mudado ? { ...item, ...mudanca } : item));
    return { ...mudado, ...mudanca };
  });
function pendente<T>() {
  let resolver!: (valor: T) => void;
  let recusar!: (erro: unknown) => void;
  const promessa = new Promise<T>((sim, nao) => {
    resolver = sim;
    recusar = nao;
  });
  return { promessa, resolver, recusar };
}
const ASSUMIR = 'Assumir a compra de Losartana';
const NO_LUGAR = 'Assumir no lugar de Célia a compra de Insulina';
const RECEITA = 'Já pedi a receita de Losartana';

describe('lista', () => {
  it('mostra prazo, situação com o tempo, receita e quem assumiu', async () => {
    await abrir(
      comReceita,
      { ...insulina, dias_restantes: null, doses_restantes: 1, situacao: 'receita_solicitada', situacao_desde: '2026-12-22T12:05:00Z' },
      { ...insulina, id: 'rep-3', remedio_nome: 'Dipirona', dias_restantes: null, responsavel: BIA, situacao_desde: '2026-12-22T02:00:00Z' },
    );
    expect(listar).toHaveBeenCalledWith('/api/pacientes/pac%2F1/reposicoes');
    expect(tela().getAllByTestId('reposicao-prazo').map((prazo) => rn.within(prazo).queryAllByText(/./).map(({ props }) => props.children))).toEqual([
      ['6', 'dias'],
      ['1', 'dose'],
      ['Sem previsão'],
    ]);
    const situacoes = tela().getAllByTestId('reposicao-situacao');
    expect(situacoes[0]).toHaveTextContent('Aberta há 3 dias. Exige receita');
    expect(situacoes[1]).toHaveTextContent('Receita solicitada hoje, às 9h05');
    // 23h de ontem em São Paulo, embora já seja hoje em UTC.
    expect(situacoes[2]).toHaveTextContent('Aberta ontem, às 23h');
    expect(responsaveis()[0]).toHaveTextContent('Ninguém assumiu a compra');
    expect(responsaveis()[1]).toHaveTextContent('Célia assumiu a compra');
    expect(responsaveis()[2]).toHaveTextContent('Você assumiu a compra');
    expect(texto('A reposição termina quando a compra entra no estoque.')).toBeTruthy();
  });

  it('cada item tem uma ação principal, e quem já assumiu não vê Assumir', async () => {
    await abrir(losartana, insulina, { ...insulina, id: 'rep-3', remedio_nome: 'Dipirona', responsavel: BIA });
    expect(tela().getAllByTestId('reposicao-acao').map(({ props }) => props['aria-label'] ?? props.accessibilityLabel)).toEqual([
      ASSUMIR,
      NO_LUGAR,
      'Registrar compra de Dipirona',
    ]);
    expect(acha('Assumir a compra de Dipirona')).toBeNull();
  });

  it('volta ao foco: consulta de novo', async () => {
    await abrir(losartana);
    itens = [{ ...losartana, responsavel: ANA }];
    await rn.act(async () => mockSairDoFoco());
    await rn.act(async () => mockVoltarAoFoco());
    await passar();
    expect(responsaveis()[0]).toHaveTextContent('Ana assumiu a compra');
  });

  it('a volta leva a Remédios', async () => {
    await abrir(losartana);
    await tocar('Voltar para Remédios');
    expect(mockRoteador.dismissTo).toHaveBeenCalledWith('/remedios');
  });
});

describe('assumir', () => {
  it('o nome de quem assumiu aparece, e o foco vai para ele', async () => {
    gravaCom({ responsavel: BIA });
    await abrir(losartana, insulina);
    const invalidar = jest.spyOn(cliente, 'invalidateQueries');
    await tocar(ASSUMIR);
    expect(enviar.mock.calls).toEqual([['/api/pacientes/pac%2F1/reposicoes/rep%2F1/assumir']]);
    expect(responsaveis()[0]).toHaveTextContent('Você assumiu a compra');
    expect(responsaveis()[1]).toHaveTextContent('Célia assumiu a compra');
    expect(acha(ASSUMIR)).toBeNull();
    expect(recado().getByText('Você assumiu a compra de Losartana')).toBeTruthy();
    expect(invalidar.mock.calls.map(([filtro]) => filtro?.queryKey)).toEqual([
      ['pac/1', 'reposicoes'],
      ['pac/1', 'remedios'],
    ]);
    expect(focarTrecho).toHaveBeenCalledTimes(1);
    expect(jest.mocked(focarTrecho).mock.calls[0][0].props.testID).toBe('reposicao-responsavel');
  });

  it('mostra a resposta antes de a lista voltar', async () => {
    await abrir(losartana);
    enviar.mockResolvedValue({ ...losartana, responsavel: BIA });
    listar.mockResolvedValueOnce({ itens }).mockReturnValue(new Promise(() => undefined));
    await tocar(ASSUMIR);
    expect(responsaveis()[0]).toHaveTextContent('Você assumiu a compra');
  });

  it('diz o que o servidor devolveu, mesmo com outra pessoa no lugar', async () => {
    gravaCom({ responsavel: ANA });
    await abrir(losartana);
    await tocar(ASSUMIR);
    expect(responsaveis()[0]).toHaveTextContent('Ana assumiu a compra');
    expect(recado().getByText('Ana assumiu a compra de Losartana')).toBeTruthy();
    expect(texto(/Você assumiu/)).toBeNull();
  });

  it('outra pessoa assumiu com a lista velha na tela: não envia, e diz quem é', async () => {
    gravaCom({ responsavel: BIA });
    await abrir(losartana);
    itens = [{ ...losartana, responsavel: ANA }];
    await tocar(ASSUMIR);
    expect(enviar).not.toHaveBeenCalled();
    expect(responsaveis()[0]).toHaveTextContent('Ana assumiu a compra');
    expect(texto('O responsável mudou com esta tela aberta')).toBeTruthy();
    expect(texto('Nada foi enviado. Veja acima quem está com a compra antes de tocar de novo.')).toBeTruthy();
    await tocar('Assumir no lugar de Ana a compra de Losartana');
    expect(enviar).not.toHaveBeenCalled();
    await tocar('Assumir no lugar de Ana');
    expect(enviar).toHaveBeenCalledTimes(1);
    expect(responsaveis()[0]).toHaveTextContent('Você assumiu a compra');
    expect(texto('O responsável mudou com esta tela aberta')).toBeNull();
  });

  it('o responsável muda outra vez: o aviso não cita quem já não está com a compra', async () => {
    await abrir(losartana);
    itens = [{ ...losartana, responsavel: ANA }];
    await tocar(ASSUMIR);
    itens = [{ ...losartana, responsavel: CELIA }];
    await passar(60_000);
    expect(responsaveis()[0]).toHaveTextContent('Célia assumiu a compra');
    expect(texto(/Ana/)).toBeNull();
  });

  it('quem saiu antes da releitura sabe quem está com a compra, e que nada foi enviado', async () => {
    await abrir(losartana);
    const leitura = pendente<{ itens: Item[] }>();
    listar.mockReturnValueOnce(leitura.promessa);
    await tocar(ASSUMIR);
    await rn.act(async () => mockSairDoFoco());
    leitura.resolver({ itens: [{ ...losartana, responsavel: ANA }] });
    await passar();
    expect(enviar).not.toHaveBeenCalled();
    expect(recado().getByText('Ana assumiu a compra de Losartana. A sua tentativa não foi enviada.')).toBeTruthy();
  });

  it('a releitura atrasada de um item não desfaz o outro', async () => {
    const semDono = { ...insulina, responsavel: null };
    await abrir(losartana, semDono);
    const leitura = pendente<{ itens: Item[] }>();
    listar.mockReturnValueOnce(leitura.promessa);
    enviar.mockReturnValueOnce(new Promise(() => undefined));
    await tocar(ASSUMIR);
    enviar.mockReset();
    gravaCom({ responsavel: BIA });
    await tocar('Assumir a compra de Insulina');
    expect(responsaveis()[1]).toHaveTextContent('Você assumiu a compra');
    enviar.mockReturnValue(new Promise(() => undefined));
    leitura.resolver({ itens: [losartana, semDono] });
    await passar();
    expect(responsaveis()[1]).toHaveTextContent('Você assumiu a compra');
  });

  it('a tentativa sem resposta tinha gravado: a repetição só confirma', async () => {
    await abrir(losartana);
    enviar.mockRejectedValueOnce(new SemRede());
    await tocar(ASSUMIR);
    itens = [{ ...losartana, responsavel: BIA }];
    await tocar(ASSUMIR);
    expect(enviar).toHaveBeenCalledTimes(1);
    expect(recado().getByText('Você assumiu a compra de Losartana')).toBeTruthy();
    expect(texto(/Não deu para saber/)).toBeNull();
  });

  it('dois toques no mesmo instante enviam uma vez, e o outro item continua livre', async () => {
    const primeiro = pendente<Item>();
    enviar.mockReturnValueOnce(primeiro.promessa);
    await abrir(losartana, { ...insulina, responsavel: null });
    const botao = tela().getByRole('button', { name: ASSUMIR });
    await rn.act(async () => {
      botao.props.onClick?.();
      botao.props.onClick?.();
    });
    await rn.fireEvent.press(botao);
    await passar();
    expect(enviar).toHaveBeenCalledTimes(1);
    gravaCom({ responsavel: BIA });
    await tocar('Assumir a compra de Insulina');
    expect(enviar).toHaveBeenCalledTimes(2);
    expect(responsaveis()[1]).toHaveTextContent('Você assumiu a compra');
    jest.mocked(focarTrecho).mockClear();
    primeiro.resolver({ ...losartana, responsavel: BIA });
    await passar();
    // A pessoa já está no outro item: o foco não volta para este.
    expect(focarTrecho).not.toHaveBeenCalled();
  });
});

describe('receita', () => {
  it('a situação passa a receita solicitada, e nenhum botão ocupa o lugar', async () => {
    gravaCom({ situacao: 'receita_solicitada', situacao_desde: '2026-12-22T15:00:00Z' });
    await abrir(comReceita);
    await tocar(RECEITA);
    expect(enviar.mock.calls).toEqual([['/api/pacientes/pac%2F1/reposicoes/rep%2F1/receita']]);
    expect(tela().getByTestId('reposicao-situacao')).toHaveTextContent('Receita solicitada hoje, às 12h. Exige receita');
    expect(acha(RECEITA)).toBeNull();
    expect(tela().getByTestId('reposicao-receita-feita')).toBeTruthy();
    expect(recado().getByText('Receita de Losartana solicitada')).toBeTruthy();
    expect(focarTrecho).toHaveBeenCalledTimes(1);
  });

  it('só aparece com receita exigida e reposição aberta', async () => {
    await abrir(losartana, { ...insulina, exige_receita: true, situacao: 'receita_solicitada' });
    expect(tela().queryByRole('button', { name: /^Já pedi a receita/ })).toBeNull();
    expect(tela().queryByTestId('reposicao-receita-feita')).toBeNull();
  });
});

describe('comprar', () => {
  it('leva à entrada do remédio', async () => {
    await abrir(losartana);
    await tocar('Registrar compra de Losartana');
    expect(mockRoteador.push).toHaveBeenCalledWith('/remedios/rem%2F1/estoque?modo=entrada');
    expect(enviar).not.toHaveBeenCalled();
  });
});

describe('ja assumida', () => {
  it('outra pessoa vê o responsável e assume no lugar depois de confirmar', async () => {
    gravaCom({ responsavel: BIA });
    await abrir(insulina);
    expect(responsaveis()[0]).toHaveTextContent('Célia assumiu a compra');
    await tocar(NO_LUGAR);
    expect(enviar).not.toHaveBeenCalled();
    expect(texto(/^Célia já assumiu a compra de Insulina\./)).toBeTruthy();
    await tocar('Assumir no lugar de Célia');
    expect(enviar.mock.calls).toEqual([['/api/pacientes/pac%2F1/reposicoes/rep-2/assumir']]);
    expect(responsaveis()[0]).toHaveTextContent('Você assumiu a compra');
    expect(texto(/^Célia já assumiu/)).toBeNull();
    expect(focarTrecho).toHaveBeenCalledTimes(1);
  });

  it('era Célia na confirmação e já é Ana no servidor: não envia', async () => {
    await abrir(insulina);
    await tocar(NO_LUGAR);
    itens = [{ ...insulina, responsavel: ANA }];
    await tocar('Assumir no lugar de Célia');
    expect(enviar).not.toHaveBeenCalled();
    expect(responsaveis()[0]).toHaveTextContent('Ana assumiu a compra');
  });

  it('deixar com a pessoa não envia nada', async () => {
    await abrir(insulina);
    await tocar(NO_LUGAR);
    await tocar('Deixar com Célia');
    expect(texto(/^Célia já assumiu/)).toBeNull();
    expect(enviar).not.toHaveBeenCalled();
  });

  it('a confirmação fecha quando o responsável muda', async () => {
    await abrir(insulina);
    await tocar(NO_LUGAR);
    itens = [{ ...insulina, responsavel: ANA }];
    await passar(60_000);
    expect(texto(/já assumiu a compra de Insulina\./)).toBeNull();
    expect(responsaveis()[0]).toHaveTextContent('Ana assumiu a compra');
  });
});

describe('vazia', () => {
  it('diz que nada está para acabar e leva a Remédios', async () => {
    await abrir();
    const vazia = rn.within(tela().getByTestId('reposicao-vazia'));
    expect(vazia.getByText('Nenhuma compra em curso')).toBeTruthy();
    expect(vazia.getByText('O app abre uma quando um remédio chega ao prazo de aviso.')).toBeTruthy();
    expect(texto('A reposição termina quando a compra entra no estoque.')).toBeNull();
    await tocar('Ver remédios');
    expect(mockRoteador.dismissTo).toHaveBeenCalledWith('/remedios');
  });

  it('falha ao carregar não vira lista vazia', async () => {
    listar.mockRejectedValue(new SemRede());
    await abrir();
    expect(texto('Não deu para carregar')).toBeTruthy();
    expect(tela().queryByTestId('reposicao-vazia')).toBeNull();
  });
});

describe('falha', () => {
  it.each([
    ['rede', new SemRede()],
    ['500', new FalhaDaApi(500, 'erro_interno')],
    ['resposta vazia', undefined],
  ])('%s: não deu para saber, só neste item, e deixa repetir', async (_nome, erro) => {
    enviar.mockImplementationOnce(async () => {
      if (erro) throw erro;
    });
    await abrir(losartana, insulina);
    await tocar(ASSUMIR);
    expect(tela().getAllByText('Não deu para saber se a compra ficou com você')).toHaveLength(1);
    expect(jest.mocked(focarTrecho).mock.calls.map(([trecho]) => trecho.props.testID)).toEqual(['reposicao-falha']);
    gravaCom({ responsavel: BIA });
    await tocar(ASSUMIR);
    expect(texto(/Não deu para saber/)).toBeNull();
    expect(responsaveis()[0]).toHaveTextContent('Você assumiu a compra');
  });

  it('sem resposta, mas gravado: a consulta tira o aviso e o foco vai para o responsável', async () => {
    await abrir(losartana);
    enviar.mockImplementationOnce(async () => {
      itens = [{ ...losartana, responsavel: BIA }];
      throw new SemRede();
    });
    await tocar(ASSUMIR);
    await passar();
    expect(responsaveis()[0]).toHaveTextContent('Você assumiu a compra');
    expect(texto(/Não deu para saber/)).toBeNull();
    expect(jest.mocked(focarTrecho).mock.lastCall?.[0].props.testID).toBe('reposicao-responsavel');
  });

  it('recusa certa diz que não deu; depois de uma dúvida, não afirma', async () => {
    enviar.mockRejectedValue(new FalhaDaApi(403, 'papel_insuficiente'));
    await abrir(comReceita);
    await tocar(RECEITA);
    expect(texto('A receita não foi marcada')).toBeTruthy();
    enviar.mockRejectedValueOnce(new SemRede());
    await tocar(RECEITA);
    expect(texto('Não deu para saber se a receita foi marcada')).toBeTruthy();
    await tocar(RECEITA);
    expect(texto('Não deu para saber se a receita foi marcada')).toBeTruthy();
    expect(texto('A receita não foi marcada')).toBeNull();
  });

  it.each([
    [new SemRede(), 'Não deu para conferir a reposição'],
    [new FalhaDaApi(404, 'nao_encontrado'), 'Você não tem mais acesso a esta reposição'],
  ])('sem conseguir reler a lista, não envia: %s', async (erro, titulo) => {
    await abrir(losartana);
    listar.mockRejectedValueOnce(erro);
    await tocar(ASSUMIR);
    expect(enviar).not.toHaveBeenCalled();
    expect(texto(titulo)).toBeTruthy();
    expect(texto('Esta reposição já terminou')).toBeNull();
  });

  it('a que terminou antes do toque não recebe envio', async () => {
    await abrir(losartana, insulina);
    itens = [insulina];
    await tocar(ASSUMIR);
    expect(enviar).not.toHaveBeenCalled();
    expect(texto('Esta reposição já terminou')).toBeTruthy();
  });

  it('a que termina depois de uma tentativa sem resposta fica na tela, com o motivo', async () => {
    await abrir(losartana, insulina);
    enviar.mockImplementationOnce(async () => {
      itens = [insulina];
      throw new SemRede();
    });
    await tocar(ASSUMIR);
    await passar();
    expect(texto('Losartana')).toBeTruthy();
    expect(texto('Esta reposição já terminou')).toBeTruthy();
    expect(acha(ASSUMIR)).toBeNull();
  });

  it('404: diz que terminou no próprio item, e os outros seguem', async () => {
    await abrir(losartana, insulina);
    enviar.mockImplementationOnce(async () => {
      itens = [insulina];
      throw new FalhaDaApi(404, 'nao_encontrado');
    });
    await tocar(ASSUMIR);
    await passar();
    // A carga, a conferência antes do envio e a consulta depois dele.
    expect(listar).toHaveBeenCalledTimes(3);
    expect(texto('Esta reposição já terminou')).toBeTruthy();
    expect(texto('Losartana')).toBeTruthy();
    expect(acha('Registrar compra de Losartana')).toBeNull();
    expect(acha(NO_LUGAR)).toBeTruthy();
    expect(jest.mocked(focarTrecho).mock.lastCall?.[0].props.testID).toBe('reposicao-falha');
  });

  it('404 na última: mostra o que terminou e a lista vazia', async () => {
    await abrir(losartana);
    enviar.mockImplementationOnce(async () => {
      itens = [];
      throw new FalhaDaApi(404, 'nao_encontrado');
    });
    await tocar(ASSUMIR);
    await passar();
    expect(texto('Esta reposição já terminou')).toBeTruthy();
    expect(tela().getByTestId('reposicao-vazia')).toBeTruthy();
  });
});

describe('quem saiu da tela', () => {
  it.each([
    ['gravou', { ...losartana, responsavel: BIA }, 'Você assumiu a compra de Losartana'],
    ['rede', new SemRede(), 'Não deu para saber se você assumiu a compra de Losartana. Confira em Reposição.'],
    ['404', new FalhaDaApi(404, 'nao_encontrado'), 'A reposição de Losartana já terminou.'],
    ['403', new FalhaDaApi(403, 'papel_insuficiente'), 'Não deu para assumir a compra de Losartana. Tente de novo em Reposição.'],
  ])('%s: recebe o resultado por recado', async (_nome, resultado, dito) => {
    const envio = pendente<unknown>();
    enviar.mockReturnValue(envio.promessa);
    await abrir(losartana);
    await tocar(ASSUMIR);
    await rn.act(async () => mockSairDoFoco());
    if (resultado instanceof Error) envio.recusar(resultado);
    else envio.resolver(resultado);
    await passar();
    expect(recado().getByText(dito)).toBeTruthy();
    expect(focarTrecho).not.toHaveBeenCalled();
  });

  it('o item saiu da lista no meio do envio: o resultado vem por recado', async () => {
    const envio = pendente<unknown>();
    enviar.mockReturnValue(envio.promessa);
    await abrir(losartana, insulina);
    await tocar(ASSUMIR);
    itens = [insulina];
    await passar(60_000);
    expect(texto('Losartana')).toBeNull();
    envio.recusar(new FalhaDaApi(404, 'nao_encontrado'));
    await passar();
    expect(recado().getByText('A reposição de Losartana já terminou.')).toBeTruthy();
  });
});
