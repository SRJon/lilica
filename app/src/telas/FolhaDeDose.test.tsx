import * as React from 'react';
import * as rnative from 'react-native';
import * as rn from '@testing-library/react-native';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { FalhaDaApi, SemRede } from '../api/cliente';
import type { Envio, EnvioNaFila } from '../api/fila';
import { ProvedorDeRecado, usarContaDosRecados } from '../componentes/Recado';
import { FolhaDeDose, type DoseParaRegistrar } from './FolhaDeDose';

const mockEnviar = jest.fn();
const mockPaciente = { id: 'pac-1', papel: 'cuidadora', fuso: 'America/Sao_Paulo' };
let mockIds = 0;
let mockPendentes: EnvioNaFila[] = [];

jest.mock('../api/cliente', () => ({
  ...jest.requireActual('../api/cliente'),
  usarPaciente: () => mockPaciente,
}));
jest.mock('../api/fila', () => ({
  enviar: (envio: unknown) => mockEnviar(envio),
  usarFila: () => ({ pendentes: mockPendentes }),
}));
jest.mock('../api/uuid', () => ({ novoId: () => `id-${++mockIds}` }));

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

const FIXA = {
  prescricao_id: 'presc-1',
  remedio_id: 'rem-1',
  remedio_nome: 'Losartana 50 mg',
  unidade: 'comprimido',
  via: 'oral',
  tipo: 'fixa',
  quantidade: '1',
  orientacao: '',
  prevista_para: '2026-12-22T17:00:00Z',
  situacao: 'atrasada',
  ultimo_local: null,
  registros: [],
} as DoseParaRegistrar;

const VARIAVEL = {
  ...FIXA,
  remedio_nome: 'Insulina NPH',
  unidade: 'ui',
  tipo: 'variavel',
  quantidade: null,
  orientacao: 'Conforme a glicemia, na tabela da receita.',
} as DoseParaRegistrar;

const INJETAVEL = {
  ...FIXA,
  remedio_nome: 'Enoxaparina',
  via: 'injetavel',
  ultimo_local: { local_aplicacao: 'Coxa, lado direito', ocorrido_em: '2026-12-21T11:04:00Z' },
} as DoseParaRegistrar;

const SE_NECESSARIO = {
  prescricao_id: 'presc-2',
  remedio_id: 'rem-2',
  remedio_nome: 'Dipirona gotas',
  unidade: 'gota',
  via: 'oral',
  quantidade: '30',
  orientacao: 'Se tiver dor.',
  intervalo_minimo_min: 360,
  maximo_dia: 4,
  ultimo_local: null,
  ultima_dose: { registro_id: 'reg-9', autor: ANA, ocorrido_em: '2026-12-22T11:05:00Z' },
} as DoseParaRegistrar;

function comRelato(resultado: 'dada' | 'recusada', id = 'reg-1', autor = ANA): DoseParaRegistrar {
  return {
    ...FIXA,
    situacao: resultado,
    registros: [{ id, autor, ocorrido_em: '2026-12-22T11:05:00Z', dose: { resultado }, conflito: null, anulacao: null }],
  } as unknown as DoseParaRegistrar;
}

// A conta fecha: os recados sabem, e a guarda desmonta a tela.
function Conta({ id }: { id?: string }) {
  const trocar = usarContaDosRecados();
  React.useLayoutEffect(() => trocar(id), [id, trocar]);
  return null;
}

let cliente: QueryClient;
let invalidar: jest.SpyInstance;
const aoFechar = jest.fn();

function arvore(dose: DoseParaRegistrar, aberta = true) {
  return (
    <QueryClientProvider client={cliente}>
      <ProvedorDeRecado>
        <FolhaDeDose dose={dose} aberta={aberta} aoFechar={aoFechar} />
      </ProvedorDeRecado>
    </QueryClientProvider>
  );
}

const tocar = (nome: string | RegExp) => rn.fireEvent.press(rn.screen.getByRole('button', { name: nome }));
const escolher = (nome: string) => rn.fireEvent.press(rn.screen.getByRole('radio', { name: nome }));
const escrever = (rotulo: string, texto: string) => rn.fireEvent.changeText(rn.screen.getByLabelText(rotulo), texto);
const salvar = () => tocar('Salvar dose');
const envios = (): Envio[] => mockEnviar.mock.calls.map(([envio]) => envio);
const doses = () => envios().filter(({ rota }) => rota.endsWith('/doses'));
const registros = () => envios().filter(({ rota }) => rota.endsWith('/registros'));

beforeEach(() => {
  jest.useFakeTimers({ now: new Date(AGORA) });
  cliente = new QueryClient();
  invalidar = jest.spyOn(cliente, 'invalidateQueries');
  mockIds = 0;
  mockPendentes = [];
  mockEnviar.mockReset().mockResolvedValue('gravado');
  aoFechar.mockReset();
});

afterEach(async () => {
  await rn.cleanup();
  cliente.clear();
  jest.useRealTimers();
});

describe('FolhaDeDose', () => {
  it('dois toques: abrir e salvar registra a dose com a hora atual', async () => {
    await rn.render(arvore(FIXA));
    expect(rn.screen.getByText('1 comprimido. Horário da receita: 14h.')).toBeTruthy();
    await salvar();
    expect(envios()).toEqual([
      {
        id: 'id-1',
        rota: '/api/pacientes/pac-1/doses',
        feitoEm: '2026-12-22T17:30:00Z',
        corpo: {
          id: 'id-1',
          prescricao_id: 'presc-1',
          prevista_para: '2026-12-22T17:00:00Z',
          ocorrido_em: '2026-12-22T17:30:00Z',
          resultado: 'dada',
          origem: 'na_hora',
          confirmacoes: [],
        },
      },
    ]);
    expect(aoFechar).toHaveBeenCalledTimes(1);
    expect(rn.screen.getByText('Losartana 50 mg: dose dada às 14h30.')).toBeTruthy();
    // Quem relê é a fila. Duas releituras juntas cancelariam uma à outra.
    expect(invalidar).not.toHaveBeenCalled();
  });

  it('dois toques no mesmo instante enviam uma vez', async () => {
    let responder: (valor: string) => void = () => undefined;
    mockEnviar.mockReturnValue(new Promise((resolver) => (responder = resolver)));
    await rn.render(arvore(FIXA));
    const botao = rn.screen.getByRole('button', { name: 'Salvar dose' });
    await rn.act(async () => {
      botao.props.onClick?.({ nativeEvent: {}, persist: () => undefined, stopPropagation: () => undefined });
      botao.props.onClick?.({ nativeEvent: {}, persist: () => undefined, stopPropagation: () => undefined });
    });
    expect(doses()).toHaveLength(1);
    await rn.act(async () => responder('gravado'));
    expect(aoFechar).toHaveBeenCalledTimes(1);
  });

  it('durante o envio: a quantidade não muda, e a falha devolve o formulário', async () => {
    let recusar: (erro: Error) => void = () => undefined;
    mockEnviar.mockReturnValueOnce(new Promise((_resolver, rejeitar) => (recusar = rejeitar)));
    await rn.render(arvore(VARIAVEL));
    await escrever('Quantidade dada, em UI', '18');
    await salvar();
    await escrever('Quantidade dada, em UI', '20');
    expect(rn.screen.getByLabelText('Quantidade dada, em UI').props.value).toBe('18');
    await rn.act(async () => recusar(new SemRede()));
    await escrever('Quantidade dada, em UI', '20');
    await salvar();
    expect(doses().map(({ corpo }) => (corpo as { quantidade: string }).quantidade)).toEqual(['18', '20']);
  });

  it('pendente: diz que está guardada, e não que registrou', async () => {
    mockEnviar.mockResolvedValue('pendente');
    await rn.render(arvore(FIXA));
    await salvar();
    expect(aoFechar).toHaveBeenCalledTimes(1);
    expect(
      rn.screen.getByText('Losartana 50 mg: dose guardada neste aparelho. O app envia quando a internet voltar.'),
    ).toBeTruthy();
    // O ícone de feito diria que a equipe já vê a dose.
    expect(rn.screen.getByTestId('icone-ocorrencia', { includeHiddenElements: true })).toBeTruthy();
    expect(invalidar).not.toHaveBeenCalled();
  });

  describe('a sessão vence no envio, e a folha some', () => {
    const daConta = (conta: string | undefined, dose = VARIAVEL) => (
      <QueryClientProvider client={cliente}>
        <ProvedorDeRecado>
          <Conta id={conta} />
          {conta ? <FolhaDeDose dose={dose} aberta aoFechar={aoFechar} /> : null}
        </ProvedorDeRecado>
      </QueryClientProvider>
    );
    // Cada envio termina como o caso manda, já sem conta aberta.
    async function salvarEVencer(daDose: unknown, daGlicemia: unknown) {
      const soltar: (() => void)[] = [];
      mockEnviar.mockImplementation(({ rota }: Envio) => {
        const fim = rota.endsWith('/doses') ? daDose : daGlicemia;
        return new Promise((ok, falhar) => soltar.push(() => (typeof fim === 'string' ? ok(fim) : falhar(fim))));
      });
      await rn.render(daConta('ana'));
      await escrever('Quantidade dada, em UI', '10');
      await escrever('Glicemia, em mg/dL', '180');
      await salvar();
      expect(soltar).toHaveLength(2);
      await rn.screen.rerender(daConta(undefined));
      await rn.act(async () => soltar.forEach((solta) => solta()));
      expect(rn.screen.queryByText(/Insulina|internet/)).toBeNull();
    }

    it.each([
      ['pendente', 'pendente'],
      [new FalhaDaApi(409, 'conferir_antes'), 'pendente'],
      [new FalhaDaApi(401, 'nao_autenticado'), new FalhaDaApi(401, 'nao_autenticado')],
    ])('dose %s e glicemia %s: não afirma o que ficou salvo', async (daDose, daGlicemia) => {
      await salvarEVencer(daDose, daGlicemia);
      expect(rn.screen.getByText('Não deu para confirmar o último envio. Entre de novo e confira antes de repetir.')).toBeTruthy();
    });
  });

  it('consulta antes: a dose já dada diz quem deu, e o formulário não aparece', async () => {
    await rn.render(arvore(comRelato('dada')));
    expect(rn.screen.getByText('Já registrada por Ana às 8h05')).toBeTruthy();
    expect(rn.screen.queryByRole('button', { name: 'Salvar dose' })).toBeNull();
    expect(rn.screen.getByText(/^O que aconteceu\?/)).toBeTruthy();
    await tocar('É a mesma dose');
    expect(aoFechar).toHaveBeenCalled();
    expect(mockEnviar).not.toHaveBeenCalled();
  });

  it('consulta antes: relato que chega com a folha aberta também interrompe', async () => {
    const tela = await rn.render(arvore(FIXA));
    await escolher('Recusada');
    await escrever('Motivo', 'Enjoo');
    await tela.rerender(arvore(comRelato('dada')));
    expect(rn.screen.getByText('Já registrada por Ana às 8h05')).toBeTruthy();
    await tocar('Foi dada outra dose');
    expect(rn.screen.getByLabelText('Motivo').props.value).toBe('Enjoo');
    await tela.rerender(arvore(comRelato('dada', 'reg-2', { id: 'celia', nome: 'Célia' })));
    expect(rn.screen.getByText('Já registrada por Célia às 8h05')).toBeTruthy();
  });

  it('segunda dose real: a pessoa confirma que deu outra, e o envio segue', async () => {
    await rn.render(arvore(comRelato('dada')));
    await tocar('Foi dada outra dose');
    expect(rn.screen.getByText('Você está registrando uma dose a mais.')).toBeTruthy();
    await salvar();
    expect(doses()[0].corpo).toMatchObject({ prevista_para: '2026-12-22T17:00:00Z', resultado: 'dada', a_mais_de: ['reg-1'] });
    expect(rn.screen.getByText(/outra dose dada às/)).toBeTruthy();
    expect(aoFechar).toHaveBeenCalledTimes(1);
  });

  it('mostra toda dose dada que vale, e pergunta de novo quando chega outra', async () => {
    const relato = (id: string, nome: string, minuto: string, conflito: object | null = null, anulacao: object | null = null) => ({
      id, autor: { id: nome, nome }, ocorrido_em: `2026-12-22T11:${minuto}:00Z`, dose: { resultado: 'dada' }, conflito, anulacao,
    });
    const com = (...registros: object[]) => arvore({ ...FIXA, situacao: 'dada', registros } as unknown as DoseParaRegistrar);
    const aMais = { com: 'a', resolucao: 'dose_a_mais' };
    const tela = await rn.render(com(relato('a', 'Ana', '05')));
    await tocar('Foi dada outra dose');
    await tela.rerender(com(relato('a', 'Ana', '05'), relato('b', 'Célia', '10', aMais)));
    expect(rn.screen.getByText('Já registrada 2 vezes: por Ana às 8h05, por Célia às 8h10')).toBeTruthy();
    await tocar('Foi dada outra dose');
    // A original anulada não esconde a dose a mais.
    await tela.rerender(com(relato('a', 'Ana', '05', null, { motivo: 'x' }), relato('b', 'Célia', '10', aMais), relato('c', 'Bia', '20', { com: 'b', resolucao: null })));
    expect(rn.screen.getByText('Já registrada 2 vezes: por Célia às 8h10, por Bia às 8h20')).toBeTruthy();
    await tocar('Foi dada outra dose');
    await salvar();
    expect(new Set((doses()[0].corpo as { a_mais_de: string[] }).a_mais_de)).toEqual(new Set(['a', 'b', 'c']));
  });

  it('um "Não sei" desfaz a afirmação', async () => {
    const tela = await rn.render(arvore(comRelato('dada')));
    await tocar('Não sei');
    await tela.rerender(arvore(comRelato('dada', 'reg-2')));
    await tocar('Foi dada outra dose');
    await salvar();
    expect(doses()[0].corpo).not.toHaveProperty('a_mais_de');
  });

  it('quem não sabe registra sem afirmar, e a equipe confere', async () => {
    await rn.render(arvore(comRelato('dada')));
    await tocar('Não sei');
    expect(rn.screen.queryByText('Você está registrando uma dose a mais.')).toBeNull();
    await salvar();
    expect(doses()[0].corpo).not.toHaveProperty('a_mais_de');
  });

  it('quem troca para recusada não manda a dose a mais', async () => {
    await rn.render(arvore(comRelato('dada')));
    await tocar('Foi dada outra dose');
    await escolher('Recusada');
    await escrever('Motivo', 'Enjoo');
    expect(rn.screen.queryByText('Você está registrando uma dose a mais.')).toBeNull();
    await salvar();
    expect(doses()[0].corpo).toMatchObject({ resultado: 'recusada' });
    expect(doses()[0].corpo).not.toHaveProperty('a_mais_de');
  });

  it.each([
    ['Recusada', 'recusada'],
    ['Não dada', 'nao_dada'],
  ])('recusa: %s pede motivo, e não pede local', async (rotulo, resultado) => {
    await rn.render(arvore({ ...INJETAVEL, tipo: 'variavel', quantidade: null } as DoseParaRegistrar));
    await escolher(rotulo);
    expect(rn.screen.queryByText('Local da aplicação')).toBeNull();
    expect(rn.screen.queryByLabelText(/^Quantidade/)).toBeNull();
    await escrever('Motivo', '   ');
    await salvar();
    expect(mockEnviar).not.toHaveBeenCalled();
    expect(rn.screen.getByText('Escreva o motivo.')).toBeTruthy();
    await escrever('Motivo', ' Estava com enjoo ');
    await salvar();
    expect(doses()[0].corpo).toMatchObject({ resultado, motivo: 'Estava com enjoo' });
    expect(doses()[0].corpo).not.toHaveProperty('quantidade');
    expect(doses()[0].corpo).not.toHaveProperty('local_aplicacao');
  });

  it('variavel: a quantidade começa vazia, com a orientação em texto, e é exigida', async () => {
    await rn.render(arvore(VARIAVEL));
    expect(rn.screen.getByText('Conforme a glicemia, na tabela da receita.')).toBeTruthy();
    expect(rn.screen.getByLabelText('Quantidade dada, em UI').props.value).toBe('');
    await salvar();
    expect(rn.screen.getByText('Escreva a quantidade dada.')).toBeTruthy();
    for (const ruim of ['0', '0,0']) {
      await escrever('Quantidade dada, em UI', ruim);
      await salvar();
      expect(rn.screen.getByText('A quantidade precisa ser maior que zero.')).toBeTruthy();
    }
    await escrever('Quantidade dada, em UI', 'dezoito');
    await salvar();
    expect(rn.screen.getByText('Escreva só números, com vírgula. Milhar vai sem ponto.')).toBeTruthy();
    await escrever('Quantidade dada, em UI', '1,500');
    await salvar();
    expect(rn.screen.getByText('Escreva 1,5 ou 1500.')).toBeTruthy();
    expect(mockEnviar).not.toHaveBeenCalled();
    await escrever('Quantidade dada, em UI', '18,5');
    await salvar();
    expect(doses()[0].corpo).toMatchObject({ quantidade: '18.5' });
    expect(registros()).toHaveLength(0);
  });

  it('glicemia: vai junto, em outro envio, com id próprio', async () => {
    await rn.render(arvore(VARIAVEL));
    await escrever('Quantidade dada, em UI', '18');
    await escrever('Glicemia, em mg/dL', 'alta');
    await salvar();
    expect(mockEnviar).not.toHaveBeenCalled();
    await escrever('Glicemia, em mg/dL', '210');
    await salvar();
    expect(doses()).toHaveLength(1);
    const [{ id, rota, corpo }] = registros();
    expect(rota).toBe('/api/pacientes/pac-1/registros');
    expect(id).not.toBe(doses()[0].id);
    expect(corpo).toEqual({
      id,
      tipo: 'sinal_vital',
      ocorrido_em: '2026-12-22T17:30:00Z',
      dados: { medida: 'glicemia', valor: '210' },
    });
    expect(rn.screen.getByText('Insulina NPH: dose dada às 14h30. Glicemia registrada.')).toBeTruthy();
  });

  it('glicemia: só aparece na dose variável', async () => {
    await rn.render(arvore(FIXA));
    expect(rn.screen.queryByLabelText('Glicemia, em mg/dL')).toBeNull();
  });

  it('glicemia que falha: a dose não vai de novo, e a folha diz o que faltou', async () => {
    mockEnviar.mockImplementation(async ({ rota }: Envio) => {
      if (rota.endsWith('/registros')) throw new FalhaDaApi(500, 'erro_interno');
      return 'gravado';
    });
    const tela = await rn.render(arvore(VARIAVEL));
    await escrever('Quantidade dada, em UI', '18');
    await escrever('Glicemia, em mg/dL', '210');
    await salvar();
    expect(aoFechar).not.toHaveBeenCalled();
    expect(rn.screen.getByText('Insulina NPH: dose dada às 14h30.')).toBeTruthy();
    expect(rn.screen.getByText('A glicemia não foi registrada')).toBeTruthy();
    // A própria dose volta na consulta, e não vira pergunta.
    await tela.rerender(arvore({ ...comRelato('dada'), remedio_nome: 'Insulina NPH', tipo: 'variavel', quantidade: null } as DoseParaRegistrar));
    expect(rn.screen.queryByText(/^Já registrada/)).toBeNull();
    mockEnviar.mockResolvedValue('gravado');
    await tocar('Salvar glicemia');
    expect(doses()).toHaveLength(1);
    expect(new Set(registros().map(({ id }) => id)).size).toBe(1);
    expect(registros()).toHaveLength(2);
    expect(aoFechar).toHaveBeenCalledTimes(1);
  });

  it('nova tentativa da glicemia no dia seguinte: vale o instante da dose já gravada', async () => {
    mockEnviar.mockImplementation(async ({ rota }: Envio) => {
      if (rota.endsWith('/registros')) throw new FalhaDaApi(500, 'erro_interno');
      return 'gravado';
    });
    await rn.render(arvore(VARIAVEL));
    await escrever('Hora', '14:00');
    await escrever('Quantidade dada, em UI', '18');
    await escrever('Glicemia, em mg/dL', '210');
    await salvar();
    jest.setSystemTime(new Date('2026-12-23T18:00:00Z'));
    mockEnviar.mockResolvedValue('gravado');
    await tocar('Salvar glicemia');
    expect(registros()[1].corpo).toMatchObject({ ocorrido_em: '2026-12-22T17:00:00Z' });
    expect(rn.screen.getByText('Insulina NPH: dose dada ontem, às 14h. Glicemia registrada.')).toBeTruthy();
  });

  it('dose que falha com a glicemia gravada: só a dose vai de novo', async () => {
    mockEnviar.mockImplementation(async ({ rota }: Envio) => {
      if (rota.endsWith('/doses')) throw new FalhaDaApi(404, 'nao_encontrado');
      return 'gravado';
    });
    await rn.render(arvore(VARIAVEL));
    await escrever('Quantidade dada, em UI', '18');
    await escrever('Glicemia, em mg/dL', '210');
    await salvar();
    expect(aoFechar).not.toHaveBeenCalled();
    expect(rn.screen.getByText('A dose não foi registrada')).toBeTruthy();
    expect(rn.screen.getByText('Glicemia registrada.')).toBeTruthy();
    mockEnviar.mockResolvedValue('gravado');
    await salvar();
    expect(registros()).toHaveLength(1);
    expect(doses().map(({ id }) => id)).toEqual(['id-1', 'id-1']);
  });

  it('injetavel: mostra o último local e exige o de agora', async () => {
    await rn.render(arvore(INJETAVEL));
    expect(rn.screen.getByText('Último local usado: Coxa, lado direito')).toBeTruthy();
    expect(rn.screen.getByText('21 de dezembro, às 8h04')).toBeTruthy();
    expect(rn.screen.getByRole('radio', { name: 'Coxa, lado direito' }).props['aria-checked']).not.toBe(true);
    await salvar();
    expect(mockEnviar).not.toHaveBeenCalled();
    expect(rn.screen.getByText('Escolha o local da aplicação.')).toBeTruthy();
    await escolher('Outro local');
    await salvar();
    expect(mockEnviar).not.toHaveBeenCalled();
    expect(rn.screen.getByText('Escreva o local da aplicação.')).toBeTruthy();
    await escrever('Qual local', ' Glúteo direito ');
    await salvar();
    expect(doses()[0].corpo).toMatchObject({ local_aplicacao: 'Glúteo direito' });
  });

  it('injetavel: o local escolhido na lista vai no envio', async () => {
    await rn.render(arvore({ ...INJETAVEL, ultimo_local: null } as DoseParaRegistrar));
    expect(rn.screen.getByText('Nenhuma aplicação registrada antes desta.')).toBeTruthy();
    await escolher('Abdômen, lado esquerdo');
    await salvar();
    expect(doses()[0].corpo).toMatchObject({ local_aplicacao: 'Abdômen, lado esquerdo' });
  });

  it('fora do limite: o 409 mostra a última dose, e a confirmação usa o mesmo id', async () => {
    mockEnviar.mockRejectedValueOnce(new FalhaDaApi(409, 'fora_do_limite', 'Última dose em 22/12 às 8h05, por Ana.'));
    mockEnviar.mockRejectedValueOnce(new FalhaDaApi(409, 'conferir_antes'));
    await rn.render(arvore(SE_NECESSARIO));
    expect(rn.screen.getByText('Última dose: Ana, 22 de dezembro, às 8h05')).toBeTruthy();
    await salvar();
    expect(aoFechar).not.toHaveBeenCalled();
    expect(rn.screen.getByText('Dose fora do limite da receita')).toBeTruthy();
    expect(rn.screen.getByText(/^Última dose em 22\/12 às 8h05, por Ana\./)).toBeTruthy();
    await tocar('Registrar mesmo assim');
    expect(rn.screen.getByText('Chegou um registro de antes da mudança de dose ou horário. Confira se o remédio já foi dado.')).toBeTruthy();
    // As confirmações somam.
    await tocar('Já conferi, registrar');
    expect(doses().map(({ corpo }) => (corpo as { confirmacoes: string[] }).confirmacoes)).toEqual([
      [],
      ['fora_do_limite'],
      ['fora_do_limite', 'conferir_antes'],
    ]);
    expect(doses().map(({ id }) => id)).toEqual(['id-1', 'id-1', 'id-1']);
    expect(doses()[0].corpo).not.toHaveProperty('prevista_para');
    expect(aoFechar).toHaveBeenCalledTimes(1);
  });

  it('fora do limite: a pergunta toma o lugar do formulário, e voltar não registra', async () => {
    mockEnviar.mockRejectedValueOnce(new FalhaDaApi(409, 'fora_do_limite', 'Última dose em 22/12 às 8h05, por Ana.'));
    await rn.render(arvore(SE_NECESSARIO));
    await salvar();
    expect(rn.screen.getByText('Dose fora do limite da receita')).toBeTruthy();
    expect(rn.screen.queryByRole('button', { name: 'Salvar dose' })).toBeNull();
    await tocar('Voltar sem registrar');
    expect(aoFechar).toHaveBeenCalledTimes(1);
    expect(doses()).toHaveLength(1);
  });

  describe('dose guardada neste aparelho', () => {
    const guardada = (dose: DoseParaRegistrar, mais: object = {}, corpo: object = {}): EnvioNaFila => ({
      id: 'na-fila',
      rota: '/api/pacientes/pac-1/doses',
      feitoEm: AGORA,
      situacao: 'pendente',
      corpo: {
        id: 'na-fila',
        prescricao_id: dose.prescricao_id,
        ...('prevista_para' in dose ? { prevista_para: dose.prevista_para } : {}),
        ocorrido_em: AGORA,
        resultado: 'dada',
        ...corpo,
      },
      ...mais,
    });
    const TITULO = 'Dose dada já guardada neste aparelho, às 14h30';

    it.each([
      ['com horário', FIXA, 'pendente'],
      ['só se necessário', SE_NECESSARIO, 'pendente'],
      ['ainda no primeiro envio', FIXA, 'enviando'],
    ] as const)('%s: pergunta antes do formulário', async (_caso, dose, situacao) => {
      mockPendentes = [guardada(dose, { situacao })];
      await rn.render(arvore(dose));
      expect(rn.screen.getByText(TITULO)).toBeTruthy();
      expect(rn.screen.queryByRole('button', { name: 'Salvar dose' })).toBeNull();
      const comHorario = 'prevista_para' in dose;
      await tocar(comHorario ? 'Foi dada outra dose' : 'Registrar outra dose');
      await salvar();
      expect(doses()).toHaveLength(1);
      expect((doses()[0].corpo as { a_mais_de?: string[] }).a_mais_de).toEqual(comHorario ? ['na-fila'] : undefined);
    });

    it('já gravada, com a tela por atualizar: não promete enviar o que já foi', async () => {
      mockPendentes = [guardada(FIXA, { situacao: 'enviando', gravado: true })];
      await rn.render(arvore(FIXA));
      expect(rn.screen.getByText('Dose dada já registrada, às 14h30')).toBeTruthy();
      expect(rn.screen.getByText(/^O servidor já recebeu, e a tela ainda não atualizou\. O que aconteceu\?/)).toBeTruthy();
      expect(rn.screen.queryByText(/internet/)).toBeNull();
    });

    it('com o relato do servidor também: pergunta uma vez por cada um', async () => {
      const dose = comRelato('dada');
      mockPendentes = [guardada(dose)];
      await rn.render(arvore(dose));
      await tocar('Foi dada outra dose');
      expect(rn.screen.getByText('Já registrada por Ana às 8h05')).toBeTruthy();
      await tocar('Foi dada outra dose');
      await salvar();
      expect(doses()[0].corpo).toMatchObject({ a_mais_de: ['na-fila', 'reg-1'] });
    });

    it.each([
      ['de outro horário', guardada(FIXA, {}, { prevista_para: '2026-12-22T11:00:00Z' })],
      ['de outro remédio', guardada(FIXA, {}, { prescricao_id: 'presc-9' })],
      ['de outra pessoa cuidada', guardada(FIXA, { rota: '/api/pacientes/pac-2/doses' })],
      ['recusada pelo servidor', guardada(FIXA, { situacao: 'recusado' })],
      ['do próprio preenchimento', guardada(FIXA, { id: 'id-1' })],
    ])('%s: não pergunta', async (caso, envio) => {
      const doProprio = caso === 'do próprio preenchimento';
      if (doProprio) mockEnviar.mockRejectedValueOnce(new SemRede());
      else mockPendentes = [envio];
      const tela = await rn.render(arvore(FIXA));
      if (doProprio) {
        await salvar();
        mockPendentes = [envio];
        await tela.rerender(arvore(FIXA));
      }
      expect(rn.screen.getByRole('button', { name: 'Salvar dose' })).toBeTruthy();
    });
  });

  it('conferir antes: a dose marcada pede confirmação já na abertura', async () => {
    await rn.render(arvore({ ...FIXA, situacao: 'conferir_antes' } as DoseParaRegistrar));
    expect(rn.screen.getByText('Conferir antes de dar')).toBeTruthy();
    expect(rn.screen.queryByRole('button', { name: 'Salvar dose' })).toBeNull();
    expect(rn.screen.getByText('Chegou um registro de antes da mudança de dose ou horário. Confira se o remédio já foi dado.')).toBeTruthy();
    await tocar('Já conferi, continuar');
    await salvar();
    expect(doses()).toHaveLength(1);
    expect(doses()[0].corpo).toMatchObject({ confirmacoes: ['conferir_antes'] });
  });

  it('conferir antes por parada: a explicação diz que o remédio estava parado, no lugar da mudança', async () => {
    await rn.render(arvore({ ...FIXA, situacao: 'conferir_antes', conferir_por: 'parada' } as DoseParaRegistrar));
    expect(rn.screen.getByText('Conferir antes de dar')).toBeTruthy();
    expect(rn.screen.getByText('O remédio estava parado neste horário. Confira antes de dar.')).toBeTruthy();
    expect(rn.screen.queryByText('Chegou um registro de antes da mudança de dose ou horário. Confira se o remédio já foi dado.')).toBeNull();
  });

  it('conferir antes por parada de ontem: a explicação pede conferir antes de registrar', async () => {
    await rn.render(arvore({ ...FIXA, situacao: 'conferir_antes', conferir_por: 'parada', prevista_para: '2026-12-21T12:00:00Z' } as DoseParaRegistrar));
    expect(rn.screen.getByText('O remédio estava parado neste horário. Confira antes de registrar.')).toBeTruthy();
  });

  it('conferir antes por mudança: a explicação continua a de mudança de dose', async () => {
    await rn.render(arvore({ ...FIXA, situacao: 'conferir_antes', conferir_por: 'mudanca' } as DoseParaRegistrar));
    expect(rn.screen.getByText('Chegou um registro de antes da mudança de dose ou horário. Confira se o remédio já foi dado.')).toBeTruthy();
  });

  it('409 conferir_antes de dose parada: a pergunta usa a explicação da parada', async () => {
    mockEnviar.mockRejectedValueOnce(new FalhaDaApi(409, 'conferir_antes'));
    await rn.render(arvore({ ...FIXA, conferir_por: 'parada' } as DoseParaRegistrar));
    await salvar();
    expect(rn.screen.getByText('Conferir antes de dar')).toBeTruthy();
    expect(rn.screen.getByText('O remédio estava parado neste horário. Confira antes de dar.')).toBeTruthy();
  });

  it('409 fora_do_limite por parada: a folha mostra a frase que o servidor manda', async () => {
    mockEnviar.mockRejectedValueOnce(new FalhaDaApi(409, 'fora_do_limite', 'Este remédio parou de ser usado às 10h05, por Ana.'));
    await rn.render(arvore(FIXA));
    await salvar();
    expect(rn.screen.getByText('Dose fora do limite da receita')).toBeTruthy();
    expect(rn.screen.getByText(/^Este remédio parou de ser usado às 10h05, por Ana\./)).toBeTruthy();
  });

  it.each(['fora_do_limite', 'conferir_antes'])('%s na tela: o relato que chega depois pergunta antes', async (codigo) => {
    mockEnviar.mockRejectedValueOnce(new FalhaDaApi(409, codigo));
    const tela = await rn.render(arvore(FIXA));
    await salvar();
    await tela.rerender(arvore(comRelato('dada')));
    expect(rn.screen.getByText('Já registrada por Ana às 8h05')).toBeTruthy();
    expect(rn.screen.queryByRole('button', { name: /^(Já conferi, registrar|Registrar mesmo assim)$/ })).toBeNull();
    await tocar('Foi dada outra dose');
    await tocar(/^(Já conferi, registrar|Registrar mesmo assim)$/);
    expect(doses()[1].corpo).toMatchObject({ confirmacoes: [codigo], a_mais_de: ['reg-1'] });
  });

  it('conferir antes: a consulta que traz a mesma marca não repete a pergunta do servidor', async () => {
    mockEnviar.mockRejectedValueOnce(new FalhaDaApi(409, 'conferir_antes'));
    const tela = await rn.render(arvore(FIXA));
    await salvar();
    await tela.rerender(arvore({ ...FIXA, situacao: 'conferir_antes' } as DoseParaRegistrar));
    expect(rn.screen.getByRole('button', { name: 'Já conferi, registrar' })).toBeTruthy();
  });

  it('falha depois de confirmar: o formulário volta, e o foco vai para o aviso', async () => {
    const foco = jest.spyOn(rnative.AccessibilityInfo, 'sendAccessibilityEvent');
    mockEnviar.mockRejectedValueOnce(new FalhaDaApi(409, 'fora_do_limite'));
    mockEnviar.mockRejectedValueOnce(new SemRede());
    await rn.render(arvore(SE_NECESSARIO));
    await salvar();
    foco.mockClear();
    await tocar('Registrar mesmo assim');
    expect(rn.screen.getByText('A dose não foi registrada')).toBeTruthy();
    expect(rn.screen.getByRole('button', { name: 'Salvar dose' })).toBeTruthy();
    expect(foco).toHaveBeenCalledTimes(1);
    foco.mockRestore();
  });

  it('hora no futuro: até 5 minutos passa, mais que isso é erro', async () => {
    await rn.render(arvore(FIXA));
    await escrever('Hora', '14:36');
    await salvar();
    expect(rn.screen.getByText('Essa hora ainda não chegou.')).toBeTruthy();
    await escrever('Hora', '');
    await salvar();
    expect(rn.screen.getByText('Escreva a hora.')).toBeTruthy();
    expect(mockEnviar).not.toHaveBeenCalled();
    await escrever('Hora', '14:35');
    await salvar();
    expect(doses()[0].corpo).toMatchObject({ ocorrido_em: '2026-12-22T17:35:00Z' });
  });

  it('meia-noite: a hora de antes da virada continua no dia em que a folha abriu', async () => {
    jest.setSystemTime(new Date('2026-12-23T02:58:00Z'));
    await rn.render(arvore(FIXA));
    jest.setSystemTime(new Date('2026-12-23T03:02:00Z'));
    await salvar();
    expect(doses()[0]).toMatchObject({ feitoEm: '2026-12-23T02:58:00Z', corpo: { ocorrido_em: '2026-12-23T02:58:00Z' } });
  });

  it.each([
    ['23:30', '2026-12-23T02:30:00Z'],
    ['00:05', '2026-12-23T03:05:00Z'],
  ])('dose da véspera: a hora %s vale para a última vez que ela passou', async (hora, ocorrido_em) => {
    jest.setSystemTime(new Date('2026-12-23T03:10:00Z'));
    await rn.render(arvore({ ...FIXA, prevista_para: '2026-12-23T02:25:00Z' }));
    await escrever('Hora', hora);
    await salvar();
    expect(doses()[0].corpo).toMatchObject({ ocorrido_em });
  });

  it('dose da véspera: a hora começa vazia, e a folha diz em que dia ela entra', async () => {
    jest.setSystemTime(new Date('2026-12-23T11:00:00Z'));
    await rn.render(arvore({ ...FIXA, prevista_para: '2026-12-23T01:00:00Z' }));
    expect(rn.screen.queryByText(/^Vale para/)).toBeNull();
    await salvar();
    expect(doses()).toEqual([]);
    expect(rn.screen.getByText('Escreva a hora.')).toBeTruthy();
    await escrever('Hora', '08:00');
    expect(await rn.screen.findByText('Vale para hoje, às 8h.')).toBeTruthy();
    await escrever('Hora', '10:30');
    expect(await rn.screen.findByText('Vale para ontem, às 10h30.')).toBeTruthy();
    await escrever('Hora', '22:30');
    expect(await rn.screen.findByText('Vale para ontem, às 22h30.')).toBeTruthy();
    await salvar();
    expect(doses()[0].corpo).toMatchObject({ ocorrido_em: '2026-12-23T01:30:00Z' });
    expect(rn.screen.getByText('Losartana 50 mg: dose dada ontem, às 22h30.')).toBeTruthy();
  });

  it.each([
    ['ontem', '2026-12-22T11:00:00Z', '08:00', '2026-12-22T11:00:00Z', 'Vale para ontem, às 8h.'],
    ['ontem, na hora de agora', '2026-12-22T15:00:00Z', '12:00', '2026-12-22T15:00:00Z', 'Vale para ontem, às 12h.'],
    ['três dias atrás', '2026-12-20T11:00:00Z', '08:10', '2026-12-20T11:10:00Z', undefined],
    ['três dias atrás, dada depois da meia-noite', '2026-12-21T02:00:00Z', '00:30', '2026-12-21T03:30:00Z', undefined],
  ])('dose de %s: a hora vale para a passagem mais perto do horário previsto', async (_, prevista_para, hora, ocorrido_em, frase) => {
    jest.setSystemTime(new Date('2026-12-23T15:00:00Z'));
    await rn.render(arvore({ ...FIXA, prevista_para }));
    await escrever('Hora', hora);
    if (frase) expect(await rn.screen.findByText(frase)).toBeTruthy();
    await salvar();
    expect(doses()[0].corpo).toMatchObject({ ocorrido_em, prevista_para });
  });

  it('dose da meia-noite dada antes da virada: a hora entra em ontem, com o dia à vista', async () => {
    jest.setSystemTime(new Date('2026-12-23T03:10:00Z'));
    await rn.render(arvore({ ...FIXA, prevista_para: '2026-12-23T03:00:00Z' }));
    expect(rn.screen.queryByText(/^Vale para/)).toBeNull();
    await escrever('Hora', '23:50');
    expect(await rn.screen.findByText('Vale para ontem, às 23h50.')).toBeTruthy();
    await salvar();
    expect(doses()[0].corpo).toMatchObject({ ocorrido_em: '2026-12-23T02:50:00Z', prevista_para: '2026-12-23T03:00:00Z' });
    expect(rn.screen.getByText('Losartana 50 mg: dose dada ontem, às 23h50.')).toBeTruthy();
  });

  it.each([
    ['22:00', true],
    ['21:59', false],
  ])('dose da meia-noite: %s de ontem é aceita até duas horas antes do horário', async (hora, aceita) => {
    jest.setSystemTime(new Date('2026-12-23T03:10:00Z'));
    await rn.render(arvore({ ...FIXA, prevista_para: '2026-12-23T03:00:00Z' }));
    await escrever('Hora', hora);
    await salvar();
    expect(doses()).toHaveLength(aceita ? 1 : 0);
    expect(rn.screen.queryByText('Essa hora ainda não chegou.') === null).toBe(aceita);
  });

  it('dose da véspera com conferência: a pergunta fala em registrar, e não em dar', async () => {
    jest.setSystemTime(new Date('2026-12-23T03:10:00Z'));
    await rn.render(arvore({ ...FIXA, situacao: 'conferir_antes', prevista_para: '2026-12-23T02:25:00Z' }));
    expect(rn.screen.getByText('Conferir antes de registrar')).toBeTruthy();
    expect(rn.screen.queryByText('Conferir antes de dar')).toBeNull();
  });

  it('dose de hoje: hora que ainda não chegou não vira hora de ontem', async () => {
    jest.setSystemTime(new Date('2026-12-23T03:10:00Z'));
    await rn.render(arvore({ ...FIXA, prevista_para: '2026-12-23T11:00:00Z' }));
    await escrever('Hora', '23:30');
    await salvar();
    expect(doses()).toEqual([]);
    expect(rn.screen.getByText('Essa hora ainda não chegou.')).toBeTruthy();
  });

  it('salva no dia seguinte: a hora que ninguém mudou é do dia em que a folha abriu', async () => {
    await rn.render(arvore(FIXA));
    jest.setSystemTime(new Date('2026-12-23T18:00:00Z'));
    await salvar();
    expect(doses()[0].corpo).toMatchObject({ ocorrido_em: '2026-12-22T17:30:00Z' });
  });

  it('recusa do servidor em um campo: o erro aparece no campo, e a folha continua', async () => {
    mockEnviar.mockRejectedValueOnce(new FalhaDaApi(422, 'entrada_invalida', 'quantidade'));
    await rn.render(arvore(VARIAVEL));
    await escrever('Quantidade dada, em UI', '18');
    await salvar();
    expect(rn.screen.getByText('O servidor não aceitou este valor. Confira e salve de novo.')).toBeTruthy();
    expect(aoFechar).not.toHaveBeenCalled();
  });

  it('sem rede e sem espaço no aparelho: avisa que não registrou', async () => {
    mockEnviar.mockRejectedValueOnce(new SemRede());
    await rn.render(arvore(FIXA));
    await salvar();
    expect(rn.screen.getByText('A dose não foi registrada')).toBeTruthy();
    expect(rn.screen.getByText('Confira a internet e tente de novo. O que você escreveu continua aqui.')).toBeTruthy();
    expect(aoFechar).not.toHaveBeenCalled();
  });

  it('durante o envio a folha não fecha, e diz por quê', async () => {
    let recusar: (erro: Error) => void = () => undefined;
    mockEnviar.mockReturnValueOnce(new Promise((_, falhar) => (recusar = falhar)));
    await rn.render(arvore(SE_NECESSARIO));
    await salvar();
    await tocar('Fechar');
    expect(aoFechar).not.toHaveBeenCalled();
    expect(rn.screen.getByText('Ainda enviando. Espere o resultado para fechar.')).toBeTruthy();
    await rn.act(async () => recusar(new FalhaDaApi(409, 'fora_do_limite')));
    expect(rn.screen.getByText('Dose fora do limite da receita')).toBeTruthy();
    expect(rn.screen.queryByText(/Ainda enviando/)).toBeNull();
    // A confirmação também segura a folha.
    mockEnviar.mockReturnValueOnce(new Promise(() => undefined));
    await tocar('Registrar mesmo assim');
    await tocar('Voltar sem registrar');
    await tocar('Fechar');
    expect(aoFechar).not.toHaveBeenCalled();
    expect(rn.screen.getByText('Ainda enviando. Espere o resultado para fechar.')).toBeTruthy();
  });

  it('depois da resposta, a folha volta a fechar', async () => {
    mockEnviar.mockRejectedValueOnce(new FalhaDaApi(409, 'fora_do_limite'));
    await rn.render(arvore(SE_NECESSARIO));
    await salvar();
    await tocar('Voltar sem registrar');
    expect(aoFechar).toHaveBeenCalledTimes(1);
  });

  it('dose de ontem: a conferência pedida pelo servidor fala em registrar, e não em dar', async () => {
    mockEnviar.mockRejectedValueOnce(new FalhaDaApi(409, 'conferir_antes'));
    await rn.render(arvore({ ...FIXA, prevista_para: '2026-12-22T01:00:00Z' } as DoseParaRegistrar));
    await escrever('Hora', '22:10');
    await salvar();
    expect(rn.screen.getByText('Conferir antes de registrar')).toBeTruthy();
    expect(rn.screen.queryByText('Conferir antes de dar')).toBeNull();
  });

  it('fechada no meio do envio: a pergunta que chega depois não se perde calada', async () => {
    let recusar: (erro: Error) => void = () => undefined;
    mockEnviar.mockReturnValue(new Promise((_resolver, rejeitar) => (recusar = rejeitar)));
    const tela = await rn.render(arvore(SE_NECESSARIO));
    await salvar();
    await tela.rerender(arvore(SE_NECESSARIO, false));
    await rn.act(async () => recusar(new FalhaDaApi(409, 'fora_do_limite')));
    expect(rn.screen.getByText('Dipirona gotas: a dose não foi registrada. Abra de novo para confirmar.')).toBeTruthy();
    expect(aoFechar).not.toHaveBeenCalled();
  });

  it.each([
    ['dose gravada, glicemia não', undefined, new SemRede(), 'Insulina NPH: dose dada às 14h30. A glicemia não foi registrada.'],
    ['as duas falham', new SemRede(), new SemRede(), 'Insulina NPH: a dose não foi registrada. A glicemia não foi registrada.'],
    ['só a dose falha', new SemRede(), undefined, 'Insulina NPH: a dose não foi registrada. Glicemia registrada.'],
  ])('fechada no meio do envio, %s: o recado diz o que houve com cada uma', async (_caso, daDose, daGlicemia, frase) => {
    const soltar: (() => void)[] = [];
    mockEnviar.mockImplementation(
      ({ rota }: Envio) =>
        new Promise((resolver, rejeitar) => {
          const erro = rota.endsWith('/doses') ? daDose : daGlicemia;
          soltar.push(() => (erro ? rejeitar(erro) : resolver('gravado')));
        }),
    );
    const tela = await rn.render(arvore(VARIAVEL));
    await escrever('Quantidade dada, em UI', '18');
    await escrever('Glicemia, em mg/dL', '210');
    await salvar();
    await tela.rerender(arvore(VARIAVEL, false));
    await rn.act(async () => soltar.forEach((solta) => solta()));
    expect(rn.screen.getByText(frase)).toBeTruthy();
  });

  it('reaberta: começa limpa, com id novo', async () => {
    const tela = await rn.render(arvore(VARIAVEL));
    await escrever('Quantidade dada, em UI', '18');
    await salvar();
    await tela.rerender(arvore(VARIAVEL, false));
    await tela.rerender(arvore(VARIAVEL));
    expect(rn.screen.getByLabelText('Quantidade dada, em UI').props.value).toBe('');
    await escrever('Quantidade dada, em UI', '20');
    await salvar();
    expect(doses().map(({ id }) => id)).toEqual(['id-1', 'id-2']);
  });
});
