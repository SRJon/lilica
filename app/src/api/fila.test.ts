import * as React from 'react';
import * as rn from '@testing-library/react-native';
import * as RN from 'react-native';
import type { Envio } from './fila';

const Platform = RN.Platform;
const ROTA_DOSES = '/api/pacientes/p1/doses';
const ROTA_REGISTROS = '/api/pacientes/p1/registros';
const TOQUE = '2026-12-22T11:05:00Z';
const eu = (id: string, termo: string | null = '2026-12-20T12:00:00Z') => ({
  usuario: { id, nome: id, telefone: '+5500000000000' },
  termo_aceito_em: termo,
  pacientes: [],
});

type Resposta = { status: number; corpo?: unknown } | 'cair';
type Pedido = { metodo: string; rota: string; corpo: any; token?: string; responder(r: Resposta): void };
type App = ReturnType<typeof carregar>;

let pedidos: Pedido[];
// Sem resposta marcada, o pedido fica aberto até o caso responder.
let servidor: (p: Pedido) => Resposta | undefined;
let memoria: Map<string, string>;
let armazem: Record<'getItem' | 'setItem' | 'removeItem' | 'getAllKeys' | 'multiGet' | 'multiRemove', jest.Mock>;
let aoVoltar: ((estado: string) => void)[];
let daJanela: Map<string, () => void>;
let conta: ReturnType<typeof eu>;
let segurarEu: boolean;

const flush = () => rn.act(async () => {
  for (let i = 0; i < 200; i++) await Promise.resolve();
});
const passar = (ms: number) => rn.act(async () => jest.advanceTimersByTimeAsync(ms));
const erro = (status: number, codigo: string, detalhe = ''): Resposta => ({
  status,
  corpo: { codigo, mensagem: 'frase genérica', detalhe },
});
const OK: Resposta = { status: 201, corpo: {} };
const posts = () => pedidos.filter((p) => p.metodo === 'POST' && p.rota.startsWith('/api/pacientes'));
const idsEnviados = () => posts().map((p) => p.corpo.id);
const chavesDaFila = () => [...memoria.keys()].filter((c) => c.startsWith('lilica_fila:'));

const dose = (id: string): Envio => ({
  id,
  rota: ROTA_DOSES,
  feitoEm: TOQUE,
  corpo: { id, prescricao_id: 'pr1', ocorrido_em: TOQUE, resultado: 'dada', origem: 'na_hora', confirmacoes: [] },
});
const registro = (id: string): Envio => ({
  id,
  rota: ROTA_REGISTROS,
  feitoEm: TOQUE,
  corpo: { id, tipo: 'liquido', ocorrido_em: TOQUE, dados: { ml: 200 }, texto: '' },
});

// Fila e sessão moram no módulo. Carregar de novo é fechar e abrir o app, com a mesma memória.
function carregar(plataforma: 'android' | 'web') {
  jest.replaceProperty(Platform, 'OS', plataforma);
  let fila!: typeof import('./fila');
  let sessao!: typeof import('./sessao');
  jest.isolateModules(() => {
    jest.doMock('react', () => React);
    jest.doMock('react-native', () => ({
      Platform,
      AppState: { addEventListener: (_: string, f: (e: string) => void) => aoVoltar.push(f) },
    }));
    jest.doMock('@react-native-async-storage/async-storage', () => ({ __esModule: true, default: armazem }));
    jest.doMock('./cofre', () => ({
      ler: async () => undefined,
      guardar: async () => undefined,
      apagar: async () => undefined,
    }));
    sessao = require('./sessao');
    fila = require('./fila');
  });
  return { fila, sessao };
}

async function entrarComo(app: App, quem: ReturnType<typeof eu>) {
  conta = quem;
  await rn.act(async () => {
    await app.sessao.abrir({ token: `tok-${quem.usuario.id}` });
  });
  await flush();
}

async function abrir(plataforma: 'android' | 'web' = 'android', quem = eu('ana')) {
  const app = carregar(plataforma);
  await entrarComo(app, quem);
  const { result } = await rn.renderHook(() => app.fila.usarFila());
  await flush();
  return { ...app, tela: () => result.current };
}

// O app antigo some: temporizador e pedido aberto morrem com ele.
async function fechar() {
  await rn.cleanup();
  jest.clearAllTimers();
  aoVoltar = [];
  daJanela.clear();
  pedidos = [];
}

async function enviar(app: { fila: App['fila'] }, envio: Envio) {
  const fim = app.fila.enviar(envio).catch((e: unknown) => e);
  await flush();
  return { fim };
}

beforeEach(() => {
  jest.useFakeTimers();
  pedidos = [];
  segurarEu = false;
  servidor = () => OK;
  memoria = new Map();
  aoVoltar = [];
  daJanela = new Map();
  armazem = {
    getItem: jest.fn(async (c: string) => memoria.get(c) ?? null),
    setItem: jest.fn(async (c: string, v: string) => void memoria.set(c, v)),
    removeItem: jest.fn(async (c: string) => void memoria.delete(c)),
    getAllKeys: jest.fn(async () => [...memoria.keys()]),
    multiGet: jest.fn(async (cs: string[]) => cs.map((c) => [c, memoria.get(c) ?? null])),
    multiRemove: jest.fn(async (cs: string[]) => cs.forEach((c) => memoria.delete(c))),
  };
  process.env.EXPO_PUBLIC_API_URL = 'https://api.exemplo.test';
  Object.assign(globalThis, {
    // O do Node ligaria um app ao outro, e prenderia o processo.
    BroadcastChannel: undefined,
    addEventListener: (nome: string, f: () => void) => daJanela.set(nome, f),
    fetch: (url: string, init: RequestInit) =>
      new Promise((pronto, falhar) => {
        const p: Pedido = {
          metodo: init.method as string,
          rota: url.replace('https://api.exemplo.test', ''),
          corpo: init.body ? JSON.parse(init.body as string) : undefined,
          token: (init.headers as Record<string, string>).Authorization,
          responder: (r) => {
            if (r === 'cair') falhar(new TypeError('Network request failed'));
            else pronto({ status: r.status, ok: r.status < 300, text: async () => (r.corpo === undefined ? '' : JSON.stringify(r.corpo)) });
          },
        };
        pedidos.push(p);
        const lerEu = segurarEu ? undefined : { status: 200, corpo: conta };
        const r = p.rota === '/api/eu' ? lerEu : p.metodo === 'DELETE' ? { status: 204 } : servidor(p);
        if (r) p.responder(r);
      }),
  });
});

afterEach(async () => {
  await rn.cleanup();
  jest.clearAllTimers();
  jest.useRealTimers();
  jest.restoreAllMocks();
  Reflect.deleteProperty(globalThis, 'addEventListener');
  if (globalThis.navigator) Reflect.deleteProperty(globalThis.navigator, 'locks');
});

describe('repetição', () => {
  it('mesmo id, origem da fila e hora do fato', async () => {
    const app = await abrir();
    servidor = () => 'cair';
    expect(await (await enviar(app, dose('d1'))).fim).toBe('pendente');
    expect(await (await enviar(app, registro('r1'))).fim).toBe('pendente');
    expect(posts()[0].corpo).toEqual(dose('d1').corpo);

    pedidos = [];
    servidor = () => OK;
    await rn.act(() => app.tela().repetir());
    expect(posts().map((p) => [p.rota, p.corpo])).toEqual([
      [ROTA_DOSES, { ...dose('d1').corpo, origem: 'fila' }],
      [ROTA_REGISTROS, registro('r1').corpo],
    ]);
    expect(app.tela().pendentes).toEqual([]);
  });

  it('resposta perdida: repete com o mesmo id e aceita o 200', async () => {
    const app = await abrir();
    const gravados = new Set<string>();
    let perder = true;
    servidor = (p) => {
      const novo = !gravados.has(p.corpo.id);
      gravados.add(p.corpo.id);
      if (perder) return 'cair';
      return { status: novo ? 201 : 200, corpo: {} };
    };
    expect(await (await enviar(app, dose('d1'))).fim).toBe('pendente');
    perder = false;
    await passar(2_000);
    expect(idsEnviados()).toEqual(['d1', 'd1']);
    expect(gravados.size).toBe(1);
    expect(chavesDaFila()).toEqual([]);
  });

  it('dois toques no mesmo envio fazem um pedido só', async () => {
    const app = await abrir();
    servidor = () => undefined;
    const a = await enviar(app, dose('d1'));
    const b = await enviar(app, dose('d1'));
    posts()[0].responder(OK);
    await flush();
    expect([await a.fim, await b.fim]).toEqual(['gravado', 'gravado']);
    expect(posts()).toHaveLength(1);
  });

  it('reenvio de item pendente mantém o corpo original', async () => {
    const app = await abrir();
    servidor = () => 'cair';
    await enviar(app, registro('r1'));
    pedidos = [];
    await enviar(app, { ...registro('r1'), corpo: { ...registro('r1').corpo, texto: 'outro' } });
    expect(posts()[0].corpo).toEqual(registro('r1').corpo);
  });

  it('espera crescente', async () => {
    const app = await abrir();
    servidor = () => 'cair';
    await enviar(app, dose('d1'));
    expect(posts()).toHaveLength(1);
    await passar(1_999);
    expect(posts()).toHaveLength(1);
    await passar(1);
    expect(posts()).toHaveLength(2);
    await passar(3_999);
    expect(posts()).toHaveLength(2);
    await passar(1);
    expect(posts()).toHaveLength(3);
  });

  it('volta do app à frente e rede de volta repetem na hora', async () => {
    const app = await abrir('web');
    servidor = () => 'cair';
    await enviar(app, dose('d1'));
    await rn.act(async () => aoVoltar.forEach((f) => f('background')));
    await flush();
    expect(posts()).toHaveLength(1);
    await rn.act(async () => aoVoltar.forEach((f) => f('active')));
    await flush();
    expect(posts()).toHaveLength(2);
    await rn.act(async () => daJanela.get('online')?.());
    await flush();
    expect(posts()).toHaveLength(3);
  });
});

describe('armazenamento', () => {
  it('sobrevive: grava antes do pedido e sai depois de reabrir', async () => {
    const app = await abrir();
    servidor = () => undefined;
    await enviar(app, dose('d1'));
    expect(posts()).toHaveLength(1);
    expect(chavesDaFila()).toEqual(['lilica_fila:ana:d1']);
    expect(app.tela().pendentes).toMatchObject([{ id: 'd1', situacao: 'enviando', feitoEm: TOQUE }]);

    await fechar();
    servidor = () => OK;
    await abrir();
    expect(posts().map((p) => p.corpo)).toEqual([{ ...dose('d1').corpo, origem: 'fila' }]);
    expect(chavesDaFila()).toEqual([]);
  });

  it('ordem: sai como nasceu, mesmo com o relógio atrasado depois', async () => {
    const app = await abrir();
    servidor = () => 'cair';
    await enviar(app, dose('z'));
    await enviar(app, registro('m'));
    await fechar();
    jest.setSystemTime(Date.now() - 3_600_000);
    const de_novo = await abrir();
    await enviar(de_novo, dose('a'));
    pedidos = [];
    servidor = () => OK;
    await rn.act(() => de_novo.tela().repetir());
    expect(idsEnviados()).toEqual(['z', 'm', 'a']);
  });

  it('item ilegível vai para outra chave e não leva os outros', async () => {
    memoria.set('lilica_fila:ana:x', '{quebrado');
    memoria.set('lilica_fila:ana:y', JSON.stringify({ ...dose('y'), rota: '/api/sessoes', ordem: 1, situacao: 'pendente' }));
    const app = await abrir();
    expect(app.tela().pendentes).toEqual([]);
    expect(memoria.get('lilica_fila_ilegivel:ana:x')).toBe('{quebrado');
    expect(memoria.has('lilica_fila_ilegivel:ana:y')).toBe(true);
    expect(chavesDaFila()).toEqual([]);
    expect(posts()).toEqual([]);
    expect(await (await enviar(app, dose('d1'))).fim).toBe('gravado');
  });

  it('aparelho sem espaço tenta direto e nunca promete pendente', async () => {
    const app = await abrir();
    armazem.setItem.mockRejectedValue(new Error('cheio'));
    expect(await (await enviar(app, dose('d1'))).fim).toBe('gravado');
    servidor = () => 'cair';
    expect(await (await enviar(app, dose('d2'))).fim).toMatchObject({ name: 'SemRede' });
  });

  it('retrato estável sem mudança', async () => {
    const app = await abrir();
    servidor = () => 'cair';
    await enviar(app, dose('d1'));
    const antes = app.tela();
    await rn.act(() => app.tela().repetir());
    expect(app.tela()).toBe(antes);
  });

  it('envio fora do contrato é erro nomeado', async () => {
    const app = await abrir();
    const fora = { ...dose('d1'), rota: '/api/pacientes/p1/remedios' };
    expect(await (await enviar(app, fora)).fim).toMatchObject({ name: 'EnvioInvalido' });
    expect(await (await enviar(app, { ...dose('d1'), id: 'd2' })).fim).toMatchObject({ name: 'EnvioInvalido' });
    expect(memoria.size).toBe(0);
  });
});

describe('resposta do servidor', () => {
  it('recusa do servidor: 422 fica visível, não repete e não prende os seguintes', async () => {
    const app = await abrir();
    servidor = () => 'cair';
    await enviar(app, dose('d1'));
    await enviar(app, registro('r1'));
    pedidos = [];
    servidor = (p) => (p.corpo.id === 'd1' ? erro(422, 'entrada_invalida', 'quantidade') : OK);
    await rn.act(() => app.tela().repetir());
    expect(idsEnviados()).toEqual(['d1', 'r1']);
    expect(app.tela().pendentes).toMatchObject([
      { id: 'd1', situacao: 'recusado', motivo: { status: 422, codigo: 'entrada_invalida', detalhe: 'quantidade' } },
    ]);
    await rn.act(() => app.tela().repetir());
    await passar(120_000);
    expect(posts()).toHaveLength(2);

    await rn.act(async () => app.tela().descartar('d1'));
    await flush();
    expect(app.tela().pendentes).toEqual([]);
    expect(memoria.size).toBe(0);
  });

  it('recusa no primeiro envio lança e fica na fila; corrigido, sai com o mesmo id', async () => {
    const app = await abrir();
    servidor = () => erro(422, 'entrada_invalida', 'texto');
    expect(await (await enviar(app, registro('r1'))).fim).toMatchObject({ status: 422, detalhe: 'texto' });
    expect(app.tela().pendentes).toMatchObject([{ id: 'r1', situacao: 'recusado' }]);
    servidor = () => OK;
    const corrigido = { ...registro('r1'), corpo: { ...registro('r1').corpo, texto: 'certo' } };
    expect(await (await enviar(app, corrigido)).fim).toBe('gravado');
    expect(posts().at(-1)?.corpo).toEqual(corrigido.corpo);
    expect(app.tela().pendentes).toEqual([]);
  });

  it.each(['fora_do_limite', 'conferir_antes'])('409 %s no primeiro envio volta à tela sem fila', async (codigo) => {
    const app = await abrir();
    servidor = () => erro(409, codigo, 'Última dose às 8h05.');
    expect(await (await enviar(app, dose('d1'))).fim).toMatchObject({ name: 'FalhaDaApi', codigo });
    expect(memoria.size).toBe(0);
    expect(app.tela().pendentes).toEqual([]);
  });

  it.each([
    ['sem rede', 'cair' as Resposta],
    ['429', erro(429, 'muitas_tentativas')],
    ['502', { status: 502 }],
    ['503', { status: 503 }],
    ['504', { status: 504 }],
    ['200 que não é da API', { status: 200, corpo: undefined, html: true } as Resposta],
  ])('%s prende a fila e mantém o item', async (nome, resposta) => {
    const app = await abrir();
    servidor = () => 'cair';
    await enviar(app, dose('d1'));
    await enviar(app, registro('r1'));
    pedidos = [];
    servidor = () => resposta;
    if (nome.startsWith('200')) {
      const original = globalThis.fetch;
      globalThis.fetch = (async (url: string, init: RequestInit) => {
        void original(url, init);
        return { status: 200, ok: true, text: async () => '<html>entre na rede</html>' };
      }) as unknown as typeof fetch;
    }
    await rn.act(() => app.tela().repetir());
    expect(idsEnviados()).toEqual(['d1']);
    expect(app.tela().pendentes).toMatchObject([
      { id: 'd1', situacao: 'pendente' },
      { id: 'r1', situacao: 'pendente' },
    ]);
  });

  it('500 de um item fica pendente e não segura os outros', async () => {
    const app = await abrir();
    servidor = (p) => (p.corpo.id === 'd1' ? erro(500, 'erro_interno') : OK);
    expect(await (await enviar(app, dose('d1'))).fim).toBe('pendente');
    expect(await (await enviar(app, registro('r1'))).fim).toBe('gravado');
    expect(app.tela().pendentes).toMatchObject([{ id: 'd1', situacao: 'pendente' }]);
  });

  it('401 para a fila até haver sessão', async () => {
    const app = await abrir();
    servidor = () => erro(401, 'nao_autenticado');
    expect(await (await enviar(app, dose('d1'))).fim).toBe('pendente');
    await passar(120_000);
    expect(posts()).toHaveLength(1);
    servidor = () => OK;
    await entrarComo(app, eu('ana'));
    expect(idsEnviados()).toEqual(['d1', 'd1']);
    expect(chavesDaFila()).toEqual([]);
  });
});

describe('dono da fila', () => {
  it('outro usuario: não vê, não envia e não apaga', async () => {
    const app = await abrir();
    servidor = () => 'cair';
    await enviar(app, dose('d1'));
    await rn.act(() => app.sessao.sair());
    expect(app.tela().pendentes).toEqual([]);
    expect(chavesDaFila()).toEqual(['lilica_fila:ana:d1']);

    pedidos = [];
    servidor = () => OK;
    await entrarComo(app, eu('bia'));
    await rn.act(() => app.tela().repetir());
    expect(app.tela().pendentes).toEqual([]);
    await rn.act(async () => app.tela().descartar('d1'));
    await passar(120_000);
    expect(posts()).toEqual([]);
    expect(chavesDaFila()).toEqual(['lilica_fila:ana:d1']);

    await entrarComo(app, eu('ana'));
    expect(posts()).toMatchObject([{ token: 'Bearer tok-ana', corpo: { id: 'd1' } }]);
  });

  it('termo pendente guarda e não envia', async () => {
    const app = await abrir('android', eu('ana', null));
    expect(await (await enviar(app, dose('d1'))).fim).toBe('pendente');
    await passar(120_000);
    expect(posts()).toEqual([]);
    await entrarComo(app, eu('ana'));
    expect(idsEnviados()).toEqual(['d1']);
  });

  it('sem sessão, o envio falha e nada é gravado sem dono', async () => {
    const app = carregar('android');
    expect(await (await enviar(app, dose('d1'))).fim).toMatchObject({ codigo: 'nao_autenticado' });
    expect(memoria.size).toBe(0);
  });

  it('web: cookie trocado em outra aba não leva o envio', async () => {
    const app = await abrir('web');
    conta = eu('bia');
    expect(await (await enviar(app, dose('d1'))).fim).toBe('pendente');
    expect(posts()).toEqual([]);
    expect(chavesDaFila()).toEqual(['lilica_fila:ana:d1']);
  });

  it('web: sair apaga a fila de quem saiu, e só ela', async () => {
    memoria.set('lilica_fila:bia:b1', 'da bia');
    memoria.set('lilica_fila_ilegivel:ana:x', 'velho');
    const app = await abrir('web');
    servidor = () => 'cair';
    await enviar(app, dose('d1'));
    await rn.act(() => app.sessao.sair());
    await flush();
    expect([...memoria.keys()]).toEqual(['lilica_fila:bia:b1']);
  });
});

describe('chegada de envio guardado', () => {
  // Uma dose guardada sem internet, e a rede de volta.
  async function comPendente() {
    const app = await abrir();
    servidor = () => 'cair';
    await enviar(app, dose('d1'));
    servidor = () => OK;
    const conferir = jest.fn<Promise<void>, [string]>();
    app.fila.assinarChegada(conferir);
    return { app, conferir };
  }

  it('continua à vista até a tela consultar de novo', async () => {
    const { app, conferir } = await comPendente();
    let pronto: () => void = () => undefined;
    conferir.mockImplementation(() => new Promise((resolver) => (pronto = resolver)));
    await passar(2_000);
    expect(idsEnviados()).toEqual(['d1', 'd1']);
    expect(chavesDaFila()).toEqual([]);
    expect(conferir.mock.calls).toEqual([[ROTA_DOSES]]);
    expect(app.tela().pendentes).toMatchObject([{ id: 'd1' }]);
    pronto();
    await flush();
    expect(app.tela().pendentes).toEqual([]);
    await passar(120_000);
    expect(conferir).toHaveBeenCalledTimes(1);
    expect(idsEnviados()).toHaveLength(2);
  });

  it('consulta que falha: não some, e pede outra vez sem reenviar', async () => {
    const { app, conferir } = await comPendente();
    conferir.mockRejectedValueOnce(new Error('rede')).mockResolvedValue(undefined);
    await passar(2_000);
    expect(app.tela().pendentes).toMatchObject([{ id: 'd1' }]);
    await passar(2_000);
    expect(conferir).toHaveBeenCalledTimes(2);
    expect(app.tela().pendentes).toEqual([]);
    expect(idsEnviados()).toHaveLength(2);
  });

  it('duas doses seguidas: uma conferência por vez, e cada item espera a que começou depois dele', async () => {
    const app = await abrir();
    servidor = () => 'cair';
    await enviar(app, dose('d1'));
    await enviar(app, dose('d2'));
    servidor = () => OK;
    const prontos: (() => void)[] = [];
    const conferir = jest.fn(() => new Promise<void>((resolver) => prontos.push(resolver)));
    app.fila.assinarChegada(conferir);
    await passar(4_000);
    expect(chavesDaFila()).toEqual([]);
    expect(conferir).toHaveBeenCalledTimes(1);
    prontos[0]();
    await flush();
    expect(app.tela().pendentes.map(({ id }) => id)).toEqual(['d2']);
    expect(conferir).toHaveBeenCalledTimes(2);
    prontos[1]();
    await flush();
    expect(app.tela().pendentes).toEqual([]);
  });

  it('tentar agora antecipa a conferência que esperava', async () => {
    const { app, conferir } = await comPendente();
    conferir.mockRejectedValueOnce(new Error('rede')).mockResolvedValue(undefined);
    await passar(2_000);
    await rn.act(async () => app.tela().repetir());
    expect(conferir).toHaveBeenCalledTimes(2);
    expect(app.tela().pendentes).toEqual([]);
    await passar(120_000);
    expect(conferir).toHaveBeenCalledTimes(2);
  });

  it('o que espera conferência vem marcado como gravado', async () => {
    const { app, conferir } = await comPendente();
    expect(app.tela().pendentes[0].gravado).toBeUndefined();
    conferir.mockImplementation(() => new Promise(() => undefined));
    await passar(2_000);
    expect(app.tela().pendentes).toMatchObject([{ id: 'd1', situacao: 'pendente', gravado: true }]);
  });

  it('quem sai durante a conferência não deixa nova tentativa para trás', async () => {
    const { app, conferir } = await comPendente();
    let falhar: (erro: Error) => void = () => undefined;
    conferir.mockImplementation(() => new Promise((_, recusar) => (falhar = recusar)));
    await passar(2_000);
    await entrarComo(app, eu('bia'));
    await rn.act(async () => falhar(new Error('rede')));
    await passar(120_000);
    expect(conferir).toHaveBeenCalledTimes(1);
  });

  it('o recusado também pede a consulta, e aparece uma vez só', async () => {
    const { app, conferir } = await comPendente();
    conferir.mockResolvedValue(undefined);
    servidor = () => erro(422, 'entrada_invalida', 'quantidade');
    await passar(2_000);
    expect(conferir).toHaveBeenCalledTimes(1);
    expect(app.tela().pendentes).toMatchObject([{ id: 'd1', situacao: 'recusado' }]);
  });

  it('enviado por outra aba: esta também consulta antes de tirar', async () => {
    const app = await abrir('web');
    servidor = () => 'cair';
    await enviar(app, dose('d1'));
    let pronto: () => void = () => undefined;
    const conferir = jest.fn(() => new Promise<void>((resolver) => (pronto = resolver)));
    app.fila.assinarChegada(conferir);
    memoria.delete('lilica_fila:ana:d1');
    await rn.act(async () => daJanela.get('storage')?.());
    await flush();
    expect(conferir).toHaveBeenCalledTimes(1);
    expect(app.tela().pendentes).toMatchObject([{ id: 'd1' }]);
    pronto();
    await flush();
    expect(app.tela().pendentes).toEqual([]);
  });

  it('descartado pela pessoa sai na hora, sem consulta', async () => {
    const { app, conferir } = await comPendente();
    app.tela().descartar('d1');
    await flush();
    expect(app.tela().pendentes).toEqual([]);
    expect(conferir).not.toHaveBeenCalled();
  });

  it('primeiro envio gravado: a dose fica marcada até a tela reler', async () => {
    const app = await abrir();
    let pronto: () => void = () => undefined;
    const conferir = jest.fn(() => new Promise<void>((resolver) => (pronto = resolver)));
    app.fila.assinarChegada(conferir);
    const { fim } = await enviar(app, dose('d1'));
    expect(await fim).toBe('gravado');
    expect(conferir).toHaveBeenCalledTimes(1);
    // Sem falha na releitura, o item não vira aviso de pendência.
    expect(app.tela().pendentes).toMatchObject([{ id: 'd1', situacao: 'enviando', gravado: true }]);
    pronto();
    await flush();
    expect(app.tela().pendentes).toEqual([]);
  });

  it('primeiro envio gravado, e a rede cai antes da releitura: continua marcada e vira pendência', async () => {
    const app = await abrir();
    const conferir = jest.fn().mockRejectedValueOnce(new Error('rede')).mockResolvedValue(undefined);
    app.fila.assinarChegada(conferir);
    await enviar(app, dose('d1'));
    expect(app.tela().pendentes).toMatchObject([{ id: 'd1', situacao: 'pendente', gravado: true }]);
    await passar(2_000);
    expect(conferir).toHaveBeenCalledTimes(2);
    expect(app.tela().pendentes).toEqual([]);
    expect(idsEnviados()).toEqual(['d1']);
  });

  it('primeiro envio gravado com o aparelho cheio: também espera a releitura', async () => {
    const app = await abrir();
    armazem.setItem.mockRejectedValue(new Error('cheio'));
    app.fila.assinarChegada(() => new Promise(() => undefined));
    const { fim } = await enviar(app, dose('d1'));
    expect(await fim).toBe('gravado');
    expect(app.tela().pendentes).toMatchObject([{ id: 'd1', gravado: true }]);
  });

  it('aparelho cheio, e outra pessoa entra durante o envio: a dose não aparece para ela', async () => {
    const app = await abrir();
    armazem.setItem.mockRejectedValue(new Error('cheio'));
    app.fila.assinarChegada(() => new Promise(() => undefined));
    servidor = () => undefined;
    await enviar(app, dose('d1'));
    await entrarComo(app, eu('bia'));
    posts()[0].responder(OK);
    await flush();
    expect(app.tela().pendentes).toEqual([]);
  });

  describe('prazo do primeiro envio', () => {
    it('fila longa e lenta: em 5 s a tela segue, e a dose sai depois como fila', async () => {
      const app = await abrir();
      servidor = () => 'cair';
      await enviar(app, dose('d1'));
      servidor = () => undefined;
      await passar(2_000);
      const { fim } = await enviar(app, dose('d2'));
      let desfecho: unknown;
      void fim.then((d) => (desfecho = d));
      await passar(4_999);
      expect(desfecho).toBeUndefined();
      await passar(1);
      expect(desfecho).toBe('pendente');
      expect(app.tela().pendentes).toMatchObject([{ id: 'd1' }, { id: 'd2', situacao: 'pendente' }]);
      servidor = () => OK;
      posts().at(-1)!.responder(OK);
      await flush();
      expect(posts().at(-1)!.corpo).toMatchObject({ id: 'd2', origem: 'fila' });
      expect(chavesDaFila()).toEqual([]);
    });

    it.each(['fora_do_limite', 'conferir_antes'])('409 %s depois do prazo não apaga a dose: ela vai de novo, como fila', async (codigo) => {
      const app = await abrir();
      servidor = () => undefined;
      const { fim } = await enviar(app, dose('d1'));
      await passar(5_000);
      expect(await fim).toBe('pendente');
      servidor = () => OK;
      posts()[0].responder(erro(409, codigo));
      await flush();
      expect(app.tela().pendentes).toMatchObject([{ id: 'd1', situacao: 'pendente' }]);
      await passar(2_000);
      expect(posts().map(({ corpo }) => corpo.origem)).toEqual(['na_hora', 'fila']);
      expect(chavesDaFila()).toEqual([]);
    });

    it('422 depois do prazo não recusa a dose: o servidor pode aceitar a mesma dose como fila', async () => {
      const app = await abrir();
      servidor = () => undefined;
      const { fim } = await enviar(app, dose('d1'));
      await passar(5_000);
      expect(await fim).toBe('pendente');
      servidor = () => OK;
      posts()[0].responder(erro(422, 'entrada_invalida'));
      await flush();
      expect(app.tela().pendentes).toMatchObject([{ id: 'd1', situacao: 'pendente' }]);
      await passar(2_000);
      expect(posts().map(({ corpo }) => corpo.origem)).toEqual(['na_hora', 'fila']);
      expect(chavesDaFila()).toEqual([]);
    });

    it('422 depois do prazo, e de novo como fila: aí a recusa vale', async () => {
      const app = await abrir();
      servidor = () => undefined;
      await enviar(app, dose('d1'));
      await passar(5_000);
      servidor = () => erro(422, 'entrada_invalida');
      posts()[0].responder(erro(422, 'entrada_invalida'));
      await flush();
      await passar(2_000);
      expect(app.tela().pendentes).toMatchObject([{ id: 'd1', situacao: 'recusado' }]);
      await passar(120_000);
      expect(posts()).toHaveLength(2);
    });

    it('422 depois do prazo fora de doses: a recusa vale, porque repetir daria no mesmo', async () => {
      const app = await abrir();
      servidor = () => undefined;
      await enviar(app, registro('r1'));
      await passar(5_000);
      posts()[0].responder(erro(422, 'entrada_invalida'));
      await flush();
      expect(app.tela().pendentes).toMatchObject([{ id: 'r1', situacao: 'recusado' }]);
    });

    it('201 que chega com outra pessoa na conta: a dose não aparece para ela', async () => {
      const app = await abrir();
      app.fila.assinarChegada(() => new Promise(() => undefined));
      servidor = () => undefined;
      await enviar(app, dose('d1'));
      await entrarComo(app, eu('bia'));
      posts()[0].responder(OK);
      await flush();
      expect(app.tela().pendentes).toEqual([]);
    });

    it('201 depois do prazo: não envia de novo, e a dose espera a releitura', async () => {
      const app = await abrir();
      app.fila.assinarChegada(() => new Promise(() => undefined));
      servidor = () => undefined;
      const { fim } = await enviar(app, dose('d1'));
      await passar(5_000);
      expect(await fim).toBe('pendente');
      posts()[0].responder(OK);
      await flush();
      await passar(120_000);
      expect(posts()).toHaveLength(1);
      expect(chavesDaFila()).toEqual([]);
      expect(app.tela().pendentes).toMatchObject([{ id: 'd1', gravado: true }]);
    });

    it('201 no mesmo instante do prazo: a dose não some da tela antes da releitura', async () => {
      const app = await abrir();
      app.fila.assinarChegada(() => new Promise(() => undefined));
      servidor = () => undefined;
      await enviar(app, dose('d1'));
      await rn.act(async () => {
        jest.advanceTimersByTime(5_000);
        posts()[0].responder(OK);
      });
      await flush();
      expect(app.tela().pendentes).toMatchObject([{ id: 'd1', gravado: true }]);
    });
  });

  it('primeiro envio que pede confirmação não conta como gravado', async () => {
    const app = await abrir();
    const conferir = jest.fn(async () => undefined);
    app.fila.assinarChegada(conferir);
    servidor = () => erro(409, 'fora_do_limite');
    await enviar(app, dose('d1'));
    expect(app.tela().pendentes).toEqual([]);
    expect(conferir).not.toHaveBeenCalled();
  });
});

describe('duas abas', () => {
  it('uma aba não apaga o item que a outra acabou de gravar', async () => {
    const app = await abrir('web');
    servidor = () => undefined;
    const { fim } = await enviar(app, dose('d1'));
    memoria.set('lilica_fila:ana:d2', JSON.stringify({ ...registro('d2'), ordem: Date.now() + 5, situacao: 'pendente' }));
    servidor = () => 'cair';
    posts()[0].responder(OK);
    await flush();
    expect(await fim).toBe('gravado');
    expect(chavesDaFila()).toEqual(['lilica_fila:ana:d2']);
    expect(app.tela().pendentes).toMatchObject([{ id: 'd2' }]);
  });

  it('mudança feita em outra aba aparece nesta', async () => {
    const app = await abrir('web');
    memoria.set('lilica_fila:ana:d2', JSON.stringify({ ...registro('d2'), ordem: 1, situacao: 'pendente' }));
    expect(app.tela().pendentes).toEqual([]);
    await rn.act(async () => daJanela.get('storage')?.());
    await flush();
    expect(app.tela().pendentes).toMatchObject([{ id: 'd2' }]);
  });

  it('item na tela de outra aba espera por ela', async () => {
    const presas = new Set(['lilica_fila:d2']);
    const pedidas: string[] = [];
    Object.defineProperty(globalThis.navigator, 'locks', {
      configurable: true,
      value: {
        request: async (nome: string, a: any, b?: any) => {
          pedidas.push(nome);
          return b ? b(presas.has(nome) ? null : {}) : a({});
        },
      },
    });
    memoria.set('lilica_fila:ana:d2', JSON.stringify({ ...dose('d2'), ordem: 1, situacao: 'pendente' }));
    const app = await abrir('web');
    expect(pedidas).toContain('lilica_fila');
    expect(posts()).toEqual([]);
    expect(app.tela().pendentes).toMatchObject([{ id: 'd2' }]);
    presas.clear();
    await passar(2_000);
    expect(idsEnviados()).toEqual(['d2']);
  });
});

describe('dose já pendente que volta por enviar', () => {
  const confere = (p: Pedido) => (p.corpo.origem === 'na_hora' ? erro(409, 'conferir_antes') : OK);

  it('sai como fila', async () => {
    const app = await abrir();
    servidor = () => 'cair';
    await enviar(app, dose('d1'));
    servidor = confere;
    expect(await (await enviar(app, dose('d1'))).fim).toBe('gravado');
    expect(posts().map((p) => p.corpo.origem)).toEqual(['na_hora', 'fila']);
  });

  it('sai como fila também depois de fechar e abrir o app', async () => {
    const app = await abrir();
    servidor = () => 'cair';
    await enviar(app, dose('d1'));
    await fechar();
    const reaberto = await abrir();
    servidor = confere;
    pedidos = [];
    expect(await (await enviar(reaberto, dose('d1'))).fim).toBe('gravado');
    expect(posts().map((p) => p.corpo.origem)).toEqual(['fila']);
  });

  it('não sai do aparelho com 409', async () => {
    const app = await abrir();
    servidor = () => 'cair';
    await enviar(app, dose('d1'));
    servidor = () => erro(409, 'conferir_antes');
    expect(await (await enviar(app, dose('d1'))).fim).toMatchObject({ codigo: 'conferir_antes' });
    expect(chavesDaFila()).toEqual(['lilica_fila:ana:d1']);
    expect(app.tela().pendentes).toMatchObject([{ id: 'd1', situacao: 'recusado' }]);
  });

  it('sai como fila quando a passada já tinha lido o item', async () => {
    const app = await abrir('web');
    servidor = () => 'cair';
    await enviar(app, dose('d1'));
    servidor = confere;
    segurarEu = true;
    void app.tela().repetir();
    await flush();
    const { fim } = await enviar(app, dose('d1'));
    segurarEu = false;
    pedidos.at(-1)?.responder({ status: 200, corpo: conta });
    await flush();
    expect(await fim).toBe('gravado');
    expect(posts().at(-1)?.corpo.origem).toBe('fila');
  });

  it('recebe o resultado da repetição que já estava no ar', async () => {
    const app = await abrir();
    servidor = () => 'cair';
    await enviar(app, dose('d1'));
    servidor = () => undefined;
    void app.tela().repetir();
    await flush();
    const { fim } = await enviar(app, dose('d1'));
    posts().at(-1)?.responder(OK);
    await flush();
    expect(await fim).toBe('gravado');
    expect(posts()).toHaveLength(2);
  });
});

describe('falha do armazenamento', () => {
  const cheio = () => armazem.setItem.mockRejectedValue(new Error('cheio'));
  const comEspaco = () => armazem.setItem.mockImplementation(async (c: string, v: string) => void memoria.set(c, v));

  async function doisPendentes() {
    const app = await abrir();
    servidor = () => 'cair';
    await enviar(app, dose('d1'));
    await enviar(app, registro('r1'));
    pedidos = [];
    return app;
  }

  it('recusa que não grava fica visível, não repete e não prende os seguintes', async () => {
    const app = await doisPendentes();
    servidor = (p) => (p.corpo.id === 'd1' ? erro(422, 'entrada_invalida', 'quantidade') : OK);
    cheio();
    await rn.act(() => app.tela().repetir());
    await passar(120_000);
    expect(idsEnviados()).toEqual(['d1', 'r1']);
    expect(app.tela().pendentes).toMatchObject([
      { id: 'd1', situacao: 'recusado', motivo: { status: 422, codigo: 'entrada_invalida', detalhe: 'quantidade' } },
    ]);

    // Com espaço de novo, a recusa chega ao aparelho e vale depois de reabrir.
    comEspaco();
    await rn.act(() => app.tela().repetir());
    await fechar();
    const reaberto = await abrir();
    expect(posts()).toEqual([]);
    expect(reaberto.tela().pendentes).toMatchObject([{ id: 'd1', situacao: 'recusado' }]);
  });

  it('recusa que não gravou pode ser descartada', async () => {
    const app = await doisPendentes();
    servidor = (p) => (p.corpo.id === 'd1' ? erro(422, 'entrada_invalida') : OK);
    cheio();
    await rn.act(() => app.tela().repetir());
    await rn.act(async () => app.tela().descartar('d1'));
    await flush();
    expect(app.tela().pendentes).toEqual([]);
    expect(memoria.size).toBe(0);
  });

  it('gravado que não sai do aparelho some da tela, não repete e não prende os seguintes', async () => {
    const app = await doisPendentes();
    servidor = () => OK;
    armazem.removeItem.mockRejectedValue(new Error('ocupado'));
    await rn.act(() => app.tela().repetir());
    await rn.act(() => app.tela().repetir());
    await passar(120_000);
    expect(idsEnviados()).toEqual(['d1', 'r1']);
    expect(app.tela().pendentes).toEqual([]);

    armazem.removeItem.mockImplementation(async (c: string) => void memoria.delete(c));
    await rn.act(() => app.tela().repetir());
    expect(memoria.size).toBe(0);
  });

  it('leitura que falha na abertura tenta de novo', async () => {
    await doisPendentes();
    await fechar();
    servidor = () => OK;
    armazem.getAllKeys.mockRejectedValue(new Error('ocupado'));
    await abrir();
    expect(posts()).toEqual([]);
    armazem.getAllKeys.mockImplementation(async () => [...memoria.keys()]);
    await passar(60_000);
    expect(idsEnviados()).toEqual(['d1', 'r1']);
  });

  it('item que o aparelho não lê não prende os outros', async () => {
    const app = await doisPendentes();
    const ruim = 'lilica_fila:ana:d1';
    armazem.multiGet.mockImplementation(async (cs: string[]) => {
      if (cs.includes(ruim)) throw new Error('linha grande demais');
      return cs.map((c) => [c, memoria.get(c) ?? null]);
    });
    armazem.getItem.mockImplementation(async (c: string) => {
      if (c === ruim) throw new Error('linha grande demais');
      return memoria.get(c) ?? null;
    });
    servidor = () => OK;
    await rn.act(() => app.tela().repetir());
    expect(idsEnviados()).toEqual(['r1']);
    expect(chavesDaFila()).toEqual([ruim]);
  });

  it('leitura que falha logo depois de gravar não vira envio direto', async () => {
    const app = await abrir();
    armazem.getAllKeys
      .mockImplementationOnce(async () => [...memoria.keys()])
      .mockRejectedValueOnce(new Error('ocupado'));
    servidor = () => erro(409, 'fora_do_limite');
    expect(await (await enviar(app, dose('d1'))).fim).toMatchObject({ codigo: 'fora_do_limite' });
    expect(memoria.size).toBe(0);
  });

  it('corrigido enviado direto, com o aparelho cheio, tira o recusado antigo', async () => {
    const app = await abrir();
    servidor = () => erro(422, 'entrada_invalida', 'texto');
    await enviar(app, registro('r1'));
    cheio();
    servidor = () => OK;
    expect(await (await enviar(app, registro('r1'))).fim).toBe('gravado');
    expect(app.tela().pendentes).toEqual([]);
    expect(memoria.size).toBe(0);
  });
});

describe('leitura que falha não quer dizer que o item não existe', () => {
  const confere = (p: Pedido) => (p.corpo.origem === 'na_hora' ? erro(409, 'conferir_antes') : OK);
  const naoLe = () => armazem.getItem.mockRejectedValue(new Error('ocupado'));
  const voltaALer = () => armazem.getItem.mockImplementation(async (c: string) => memoria.get(c) ?? null);

  async function dosePendente(plataforma: 'android' | 'web' = 'android') {
    const app = await abrir(plataforma);
    servidor = () => 'cair';
    await enviar(app, dose('d1'));
    pedidos = [];
    return app;
  }

  it('dose pendente reenviada com uma leitura do item falhando sai como fila', async () => {
    const app = await dosePendente();
    servidor = confere;
    armazem.getItem.mockRejectedValueOnce(new Error('ocupado'));
    expect(await (await enviar(app, dose('d1'))).fim).toBe('gravado');
    expect(posts().map((p) => p.corpo.origem)).toEqual(['fila']);
  });

  it('dose pendente que segue ilegível sai como fila e não é apagada no 409', async () => {
    const app = await dosePendente();
    const antes = memoria.get('lilica_fila:ana:d1');
    servidor = () => erro(409, 'conferir_antes');
    naoLe();
    expect(await (await enviar(app, dose('d1'))).fim).toMatchObject({ codigo: 'conferir_antes' });
    expect(posts().map((p) => p.corpo.origem)).toEqual(['fila']);
    expect(memoria.get('lilica_fila:ana:d1')).toBe(antes);
  });

  it('dose pendente reenviada com a listagem falhando sai como fila', async () => {
    const app = await dosePendente();
    servidor = confere;
    armazem.getAllKeys.mockRejectedValueOnce(new Error('ocupado'));
    expect(await (await enviar(app, dose('d1'))).fim).toBe('gravado');
    expect(posts().map((p) => p.corpo.origem)).toEqual(['fila']);
    expect(memoria.size).toBe(0);
  });

  it('dose nova com o aparelho cheio continua na_hora', async () => {
    const app = await abrir();
    armazem.setItem.mockRejectedValue(new Error('cheio'));
    servidor = confere;
    expect(await (await enviar(app, dose('d1'))).fim).toMatchObject({ codigo: 'conferir_antes' });
    expect(posts().map((p) => p.corpo.origem)).toEqual(['na_hora']);
  });

  it('dose nova com a listagem falhando continua na_hora', async () => {
    const app = await abrir();
    servidor = confere;
    armazem.getAllKeys.mockRejectedValueOnce(new Error('ocupado'));
    expect(await (await enviar(app, dose('d1'))).fim).toMatchObject({ codigo: 'conferir_antes' });
    expect(posts().map((p) => p.corpo.origem)).toEqual(['na_hora']);
    expect(memoria.size).toBe(0);
  });

  it('item conhecido continua na tela e sai quando a leitura volta', async () => {
    const app = await dosePendente();
    servidor = () => OK;
    naoLe();
    await rn.act(() => app.tela().repetir());
    expect(posts()).toEqual([]);
    expect(app.tela().pendentes).toMatchObject([{ id: 'd1', situacao: 'pendente' }]);
    voltaALer();
    await passar(60_000);
    expect(idsEnviados()).toEqual(['d1']);
  });

  it('item ilegível na abertura agenda nova tentativa', async () => {
    await dosePendente();
    await fechar();
    servidor = () => OK;
    naoLe();
    await abrir();
    expect(posts()).toEqual([]);
    voltaALer();
    await passar(60_000);
    expect(idsEnviados()).toEqual(['d1']);
  });

  it('descartado e reenviado durante a conferência sai com o corpo corrigido', async () => {
    const app = await abrir('web');
    servidor = () => 'cair';
    await enviar(app, registro('r1'));
    pedidos = [];
    servidor = () => OK;
    segurarEu = true;
    void app.tela().repetir();
    await flush();
    app.tela().descartar('r1');
    const corrigido = { ...registro('r1'), corpo: { ...registro('r1').corpo, texto: 'certo' } };
    const { fim } = await enviar(app, corrigido);
    segurarEu = false;
    pedidos.at(-1)?.responder({ status: 200, corpo: conta });
    await flush();
    expect(await fim).toBe('gravado');
    expect(posts().map((p) => p.corpo)).toEqual([corrigido.corpo]);
    expect(memoria.size).toBe(0);
  });
});

describe('descarte', () => {
  it('durante o envio não volta como recusado', async () => {
    const app = await abrir();
    servidor = () => undefined;
    const { fim } = await enviar(app, dose('d1'));
    app.tela().descartar('d1');
    await flush();
    posts()[0].responder(erro(422, 'entrada_invalida'));
    expect(await fim).toMatchObject({ status: 422 });
    await flush();
    expect(memoria.size).toBe(0);
    expect(app.tela().pendentes).toEqual([]);
  });

  it('durante a conferência da sessão impede o envio', async () => {
    const app = await abrir('web');
    servidor = () => 'cair';
    await enviar(app, dose('d1'));
    pedidos = [];
    servidor = () => OK;
    segurarEu = true;
    void app.tela().repetir();
    await flush();
    app.tela().descartar('d1');
    await flush();
    segurarEu = false;
    pedidos.at(-1)?.responder({ status: 200, corpo: conta });
    await flush();
    expect(posts()).toEqual([]);
    expect(memoria.size).toBe(0);
  });
});

describe('uuid', () => {
  const { novoId } = jest.requireActual<typeof import('./uuid')>('./uuid');
  const V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
  const comGlobais = (cripto: unknown, expo: unknown, caso: () => void) => {
    const antes = ['crypto', 'expo'].map((n) => [n, Object.getOwnPropertyDescriptor(globalThis, n)] as const);
    Object.defineProperty(globalThis, 'crypto', { value: cripto, configurable: true });
    Object.defineProperty(globalThis, 'expo', { value: expo, configurable: true });
    try {
      caso();
    } finally {
      for (const [nome, d] of antes) {
        if (d) Object.defineProperty(globalThis, nome, d);
        else Reflect.deleteProperty(globalThis, nome);
      }
    }
  };

  it('v4 com os bits de versão e variante, com qualquer byte', () => {
    for (const byte of [0x00, 0xff]) {
      comGlobais({ getRandomValues: (b: Uint8Array) => b.fill(byte) }, undefined, () => {
        expect(novoId()).toMatch(V4);
      });
    }
  });

  it('sem crypto usa o gerador do Expo, e sem os dois falha sem Math.random', () => {
    // O expect do jest também chama Math.random, então a contagem é lida antes dele.
    const fraco = jest.spyOn(Math, 'random');
    let id = '';
    let falha: unknown;
    comGlobais(undefined, { uuidv4: () => '3F2504E0-4F89-41D3-9A0C-0305E82C3301' }, () => {
      id = novoId();
    });
    comGlobais(undefined, {}, () => {
      try {
        novoId();
      } catch (e) {
        falha = e;
      }
    });
    const vezes = fraco.mock.calls.length;
    fraco.mockRestore();
    expect(vezes).toBe(0);
    expect(id).toBe('3f2504e0-4f89-41d3-9a0c-0305e82c3301');
    expect(falha).toMatchObject({ name: 'SemAleatorio' });
  });
});
