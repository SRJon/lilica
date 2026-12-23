import * as React from 'react';
import * as rn from '@testing-library/react-native';
import { Ficha } from './Ficha';
import { Aviso } from './Aviso';
import { Estado, type ConsultaEstado } from './Estado';
import { DURACAO_DO_RECADO_MS, ProvedorDeRecado, usarAlturaDoRodape, usarRecado } from './Recado';
import { RegiaoViva } from './RegiaoViva';
import { Botao } from './Botao';
import { SafeAreaInsetsContext } from 'react-native-safe-area-context';
import { Dimensions } from 'react-native';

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

function consulta<T>(parcial: Partial<ConsultaEstado<T>>): ConsultaEstado<T> {
  return {
    data: undefined,
    isPending: false,
    isError: false,
    isFetching: false,
    errorUpdateCount: 0,
    refetch: jest.fn(),
    ...parcial,
  };
}

describe('Estado', () => {
  it('carregando: anuncia o texto, sem marcar a região como ocupada', async () => {
    await rn.render(
      <Estado consulta={consulta<string[]>({ isPending: true, isFetching: true })} vazio={{ quando: () => false, titulo: 'Vazio', frase: 'Nada' }}>
        {() => null}
      </Estado>,
    );
    expect(rn.screen.getByText('Carregando…')).toBeTruthy();
    const regiao = rn.screen.getByTestId('regiao-viva');
    expect(regiao).toHaveTextContent('Carregando…');
    // No Android, `busy` vira a descrição "ocupado" e não sai mais.
    expect(regiao.props['aria-busy'] ?? regiao.props.accessibilityState?.busy).toBeUndefined();
  });

  describe('dado antigo com busca em curso', () => {
    // 11h em São Paulo.
    beforeEach(() => void jest.useFakeTimers({ now: new Date('2026-12-22T14:00:00Z') }));
    afterEach(() => void jest.useRealTimers());
    const mostrar = (parcial: Partial<ConsultaEstado<string[]>>) => (
      <Estado fuso="America/Sao_Paulo" consulta={consulta<string[]>({ data: ['a'], ...parcial })} vazio={{ quando: () => false, titulo: 'Vazio', frase: 'Nada' }}>
        {() => null}
      </Estado>
    );
    const as = (instante: string) => Date.parse(instante);
    const passar = (ms: number) => rn.act(async () => jest.advanceTimersByTime(ms));

    it.each([
      ['2026-12-22T11:02:00Z', 'Atualizando. Os dados abaixo são das 8h02'],
      ['2026-12-22T04:02:00Z', 'Atualizando. Os dados abaixo são da 1h02'],
      ['2026-12-21T11:02:00Z', 'Atualizando. Os dados abaixo são de 21 de dezembro, às 8h02'],
    ])('de %s: %s', async (instante, frase) => {
      const tela = await rn.render(mostrar({ isFetching: true, dataUpdatedAt: as(instante) }));
      // Busca rápida não empurra os botões para baixo do dedo.
      expect(rn.screen.queryByText(/^Atualizando/)).toBeNull();
      await passar(1000);
      expect(rn.screen.getByText(frase)).toBeTruthy();
      await tela.rerender(mostrar({ isFetching: false, dataUpdatedAt: as('2026-12-22T14:00:01Z') }));
      expect(rn.screen.queryByText(/^Atualizando/)).toBeNull();
    });

    it('dado de até 2 minutos, ou sem busca: nada', async () => {
      const tela = await rn.render(mostrar({ isFetching: true, dataUpdatedAt: as('2026-12-22T13:58:30Z') }));
      await passar(1000);
      expect(rn.screen.queryByText(/^Atualizando/)).toBeNull();
      await tela.rerender(mostrar({ isFetching: false, dataUpdatedAt: as('2026-12-22T11:02:00Z') }));
      await passar(1000);
      expect(rn.screen.queryByText(/^Atualizando/)).toBeNull();
    });
  });

  it('erro sem dado: mostra a frase e o botão Tentar de novo, que chama refetch', async () => {
    const refetch = jest.fn();
    await rn.render(
      <Estado consulta={consulta<string[]>({ isError: true, refetch })} vazio={{ quando: () => false, titulo: 'Vazio', frase: 'Nada' }}>
        {() => null}
      </Estado>,
    );
    expect(rn.screen.getByText('Não deu para carregar')).toBeTruthy();
    expect(rn.screen.getByText('Confira a internet. Se ela estiver boa, espere um minuto e tente de novo.')).toBeTruthy();
    await rn.fireEvent.press(rn.screen.getByRole('button', { name: 'Tentar de novo' }));
    expect(refetch).toHaveBeenCalledTimes(1);
  });

  it('leitor de tela: a mesma região viva anuncia a carga e depois o erro', async () => {
    const vazio = { quando: () => false, titulo: 'Vazio', frase: 'Nada' };
    await rn.render(<Estado consulta={consulta<string[]>({ isPending: true })} vazio={vazio}>{() => null}</Estado>);
    const regiao = rn.screen.getByTestId('regiao-viva');
    expect(regiao).toHaveProp('aria-live', 'polite');
    expect(regiao).toHaveTextContent('Carregando…');
    await rn.screen.rerender(<Estado consulta={consulta<string[]>({ isError: true })} vazio={vazio}>{() => null}</Estado>);
    expect(rn.screen.getByTestId('regiao-viva')).toHaveTextContent(/Não deu para carregar/);
  });

  it('nova tentativa sem dado: o erro e o botão ficam na tela, ocupados, até terminar', async () => {
    const vazio = { quando: () => false, titulo: 'Vazio', frase: 'Nada' };
    const mostrar = (parcial: Partial<ConsultaEstado<string[]>>) => (
      <Estado consulta={consulta<string[]>(parcial)} vazio={vazio}>{(d) => <Botao rotulo={d[0]} aoTocar={() => undefined} />}</Estado>
    );
    await rn.render(mostrar({ isError: true }));
    // O TanStack volta para pending ao tentar de novo sem dado.
    await rn.screen.rerender(mostrar({ isPending: true, isFetching: true, errorUpdateCount: 1 }));
    expect(rn.screen.getByRole('button', { name: 'Tentar de novo', busy: true })).toBeTruthy();
    expect(rn.screen.queryByText('Carregando…')).toBeNull();
    // Outra chave, como outro dia no filtro, não herda a falha.
    await rn.screen.rerender(mostrar({ isPending: true, isFetching: true }));
    expect(rn.screen.getByText('Carregando…')).toBeTruthy();
    await rn.screen.rerender(mostrar({ data: ['Dipirona'], errorUpdateCount: 1 }));
    expect(rn.screen.queryByRole('button', { name: 'Tentar de novo' })).toBeNull();
    expect(rn.screen.getByRole('button', { name: 'Dipirona' })).toBeTruthy();
  });

  it('sem internet na primeira carga: diz o motivo em vez de carregar para sempre', async () => {
    await rn.render(
      <Estado consulta={consulta<string[]>({ isPending: true, fetchStatus: 'paused' })} vazio={{ quando: () => false, titulo: 'Vazio', frase: 'Nada' }}>
        {() => null}
      </Estado>,
    );
    expect(rn.screen.getByText('Sem internet')).toBeTruthy();
    expect(rn.screen.queryByText('Carregando…')).toBeNull();
  });

  it('sem internet com dado na tela: avisa que pode estar antigo, e o dado continua', async () => {
    await rn.render(
      <Estado consulta={consulta<string[]>({ data: ['Dipirona'], fetchStatus: 'paused' })} vazio={{ quando: () => false, titulo: 'Vazio', frase: 'Nada' }}>
        {([nome]) => <Botao rotulo={nome} aoTocar={() => undefined} />}
      </Estado>,
    );
    expect(rn.screen.getByText('Sem internet')).toBeTruthy();
    expect(rn.screen.getByText(/^Os dados abaixo podem estar antigos\./)).toBeTruthy();
    expect(rn.screen.getByRole('button', { name: 'Dipirona' })).toBeTruthy();
  });

  it('vazio: mostra título, frase e ação, e não chama o conteúdo', async () => {
    const aoTocar = jest.fn();
    const conteudo = jest.fn(() => null);
    await rn.render(
      <Estado
        consulta={consulta<string[]>({ data: [] })}
        vazio={{ quando: (dado) => dado.length === 0, titulo: 'Nenhum remédio', frase: 'Cadastre o primeiro.', acao: { rotulo: 'Cadastrar remédio', aoTocar } }}
      >
        {conteudo}
      </Estado>,
    );
    expect(rn.screen.getByText('Nenhum remédio')).toBeTruthy();
    expect(rn.screen.getByText('Cadastre o primeiro.')).toBeTruthy();
    await rn.fireEvent.press(rn.screen.getByRole('button', { name: 'Cadastrar remédio' }));
    expect(aoTocar).toHaveBeenCalledTimes(1);
    expect(conteudo).not.toHaveBeenCalled();
  });

  it('falha ao atualizar com dado na tela: o dado continua visível, com o aviso', async () => {
    await rn.render(
      <Estado
        consulta={consulta<string[]>({ data: ['Dose das 8h'], isError: true })}
        vazio={{ quando: () => false, titulo: 'Vazio', frase: 'Nada' }}
      >
        {(dado) => <Botao rotulo={dado[0]} aoTocar={() => undefined} />}
      </Estado>,
    );
    expect(rn.screen.getByRole('button', { name: 'Dose das 8h' })).toBeTruthy();
    expect(rn.screen.getByText('Não atualizamos agora')).toBeTruthy();
  });
});

describe('RegiaoViva', () => {
  it('existe vazia antes do conteúdo, para o primeiro texto ser anunciado', async () => {
    const ordem: string[] = [];
    const Marca = ({ nome, children }: { nome: string; children?: React.ReactNode }) => {
      React.useEffect(() => {
        ordem.push(nome);
      }, [nome]);
      return <>{children}</>;
    };
    await rn.render(<Marca nome="regiao"><RegiaoViva><Marca nome="conteudo" /></RegiaoViva></Marca>);
    expect(ordem).toEqual(['regiao', 'conteudo']);
  });
});

describe('Aviso', () => {
  it('marca: sem role de alerta, com ícone e título em texto', async () => {
    await rn.render(<Aviso tipo="marca" titulo="Confira a dose">Dose registrada por outra pessoa.</Aviso>);
    expect(rn.screen.getByText('Confira a dose')).toBeTruthy();
    expect(rn.screen.getByTestId('aviso-marca')).not.toHaveProp('role', 'alert');
    expect(rn.screen.getByTestId('icone-ocorrencia', { includeHiddenElements: true })).toBeTruthy();
  });

  it('atraso: anuncia com role de alerta e oferece a ação', async () => {
    const aoTocar = jest.fn();
    await rn.render(<Aviso tipo="atraso" titulo="Dose atrasada" acao={{ rotulo: 'Registrar agora', aoTocar }} />);
    expect(rn.screen.getByTestId('aviso-atraso')).toHaveProp('role', 'alert');
    expect(rn.screen.getByText('Registrar agora')).toHaveStyle({ color: '#A81C28' });
    await rn.fireEvent.press(rn.screen.getByRole('button', { name: 'Registrar agora' }));
    expect(aoTocar).toHaveBeenCalledTimes(1);
  });
});

describe('Recado', () => {
  function Disparo({ texto }: { texto: string }) {
    const recado = usarRecado();
    return <Botao rotulo="Salvar" aoTocar={() => recado(texto)} />;
  }

  beforeEach(() => {
    jest.useFakeTimers();
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('recado: a região viva anuncia e a frase some em 4,5 segundos', async () => {
    await rn.render(
      <ProvedorDeRecado>
        <Disparo texto="Dose salva" />
      </ProvedorDeRecado>,
    );
    expect(rn.screen.getByTestId('recado-regiao')).toHaveProp('aria-live', 'polite');
    await rn.fireEvent.press(rn.screen.getByRole('button', { name: 'Salvar' }));
    expect(rn.screen.getByText('Dose salva')).toBeTruthy();
    await rn.act(async () => {
      jest.advanceTimersByTime(4499);
    });
    expect(rn.screen.queryByText('Dose salva')).not.toBeNull();
    await rn.act(async () => {
      jest.advanceTimersByTime(1);
    });
    expect(rn.screen.queryByText('Dose salva')).toBeNull();
  });

  it('recado repetido: o mesmo texto entra de novo na região, e é anunciado', async () => {
    await rn.render(<ProvedorDeRecado><Disparo texto="Dose registrada" /></ProvedorDeRecado>);
    const salvar = rn.screen.getByRole('button', { name: 'Salvar' });
    await rn.fireEvent.press(salvar);
    const primeiro = rn.screen.getByText('Dose registrada');
    await rn.fireEvent.press(salvar);
    expect(rn.screen.getByText('Dose registrada')).not.toBe(primeiro);
  });

  it('posição: acima da navegação, da ação fixa e da barra do sistema', async () => {
    function Rodape({ altura }: { altura: number }) {
      usarAlturaDoRodape(altura);
      return null;
    }
    const original = Dimensions.get('window');
    const largura = (width: number) =>
      rn.act(async () => Dimensions.set({ window: { ...original, width }, screen: { ...original, width } }));
    await largura(360);
    const tela = (acao: number) => (
      <SafeAreaInsetsContext.Provider value={{ top: 0, right: 0, bottom: 48, left: 0 }}>
        <ProvedorDeRecado><Rodape altura={64} /><Rodape altura={acao} /></ProvedorDeRecado>
      </SafeAreaInsetsContext.Provider>
    );
    await rn.render(tela(72));
    expect(rn.screen.getByTestId('recado-camada')).toHaveStyle({ bottom: 64 + 72 + 48 + 8, left: 16 });
    await rn.screen.rerender(tela(0));
    expect(rn.screen.getByTestId('recado-camada')).toHaveStyle({ bottom: 64 + 48 + 8 });
    await largura(1440);
    expect(rn.screen.getByTestId('recado-camada')).toHaveStyle({ bottom: 32, right: 32 });
    await largura(original.width);
  });

  it('desmontar: limpa o temporizador pendente', async () => {
    const tela = await rn.render(
      <ProvedorDeRecado>
        <Disparo texto="Dose salva" />
      </ProvedorDeRecado>,
    );
    const agendar = jest.spyOn(globalThis, 'setTimeout');
    const limpar = jest.spyOn(globalThis, 'clearTimeout');
    await rn.fireEvent.press(rn.screen.getByRole('button', { name: 'Salvar' }));
    const indice = agendar.mock.calls.findIndex(([, atraso]) => atraso === DURACAO_DO_RECADO_MS);
    const id = agendar.mock.results[indice]?.value;
    expect(id).toBeDefined();
    await rn.act(async () => {
      tela.unmount();
    });
    expect(limpar).toHaveBeenCalledWith(id);
  });

  it('usarRecado fora do provedor lança erro com nome claro', async () => {
    function Solto() {
      usarRecado();
      return null;
    }
    const erro = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    await expect(rn.render(<Solto />)).rejects.toThrow('ProvedorDeRecado');
    erro.mockRestore();
  });
});

describe('Ficha', () => {
  it('campo vazio some: sem valor, ou só com espaço, não aparece; zero aparece', async () => {
    await rn.render(
      <Ficha
        pares={[
          { rotulo: 'Quantidade', valor: '0' },
          { rotulo: 'Local', valor: undefined },
          { rotulo: 'Obs', valor: '   ' },
          { rotulo: 'Via', valor: null },
        ]}
      />,
    );
    expect(rn.screen.getByLabelText('Quantidade: 0')).toBeTruthy();
    expect(rn.screen.queryByText('Local')).toBeNull();
    expect(rn.screen.queryByText('Obs')).toBeNull();
    expect(rn.screen.queryByText('Via')).toBeNull();
  });

  it('sem nenhum par com valor: não mostra nada', async () => {
    const tela = await rn.render(<Ficha pares={[{ rotulo: 'Local', valor: '' }]} />);
    expect(tela.toJSON()).toBeNull();
  });
});
