import * as React from 'react';
import * as rn from '@testing-library/react-native';
import * as RN from 'react-native';

// O getter do react-native devolve outro Platform dentro do módulo isolado. Este é o único do teste.
const Platform = RN.Platform;
const CHAVE = 'lilica_sessao';
const EU = {
  usuario: { id: 'u1', nome: 'Ana', telefone: '+5500000000000' },
  termo_aceito_em: '2026-12-20T12:00:00Z' as string | null,
  pacientes: [],
};
const BIA = { ...EU, usuario: { ...EU.usuario, id: 'u2', nome: 'Bia' } };

type Pedido = {
  metodo: string;
  rota: string;
  cabecalhos: Record<string, string>;
  responder(status: number, corpo?: unknown): void;
  cair(): void;
};

let pedidos: Pedido[];
let itens: Map<string, string>;
let SecureStore: { getItemAsync: jest.Mock; setItemAsync: jest.Mock; deleteItemAsync: jest.Mock };
// As outras abas do mesmo navegador: o que esta disse, e como falar com ela.
let ditoAsAbas: unknown[];
let ouvirAba: ((evento: { data: unknown }) => void) | undefined;
let armazenamentoWeb: { getItem: jest.Mock; setItem: jest.Mock; removeItem: jest.Mock };

const flush = () => rn.act(async () => {
  for (let i = 0; i < 30; i++) await Promise.resolve();
});

const falha = (codigo: string) => ({ codigo, mensagem: 'frase genérica', detalhe: '' });

// O pedido mais recente da rota. Cada caso decide quando e como ele termina.
function pedido(metodo: string, rota: string): Pedido {
  const achado = pedidos.filter((p) => p.metodo === metodo && p.rota === rota).at(-1);
  if (!achado) throw new Error(`sem pedido ${metodo} ${rota}`);
  return achado;
}

async function abrirOutra(sessao: typeof import('./sessao')) {
  let entrada!: Promise<unknown>;
  await rn.act(async () => {
    entrada = sessao.abrir({ token: 'tok-2' });
  });
  await flush();
  return { entrada };
}

const quantos = (metodo: string, rota: string) =>
  pedidos.filter((p) => p.metodo === metodo && p.rota === rota).length;

async function responder(metodo: string, rota: string, status: number, corpo?: unknown) {
  pedido(metodo, rota).responder(status, corpo);
  await flush();
}

async function cair(metodo: string, rota: string) {
  pedido(metodo, rota).cair();
  await flush();
}

// O estado da sessão mora no módulo, então cada caso abre o app do zero. O React é o do topo.
function carregar(plataforma: 'android' | 'web') {
  jest.replaceProperty(Platform, 'OS', plataforma);
  let sessao!: typeof import('./sessao');
  let cliente!: typeof import('./cliente');
  jest.isolateModules(() => {
    jest.doMock('react', () => React);
    jest.doMock('react-native', () => ({ Platform }));
    jest.doMock('expo-secure-store', () => SecureStore);
    if (plataforma === 'web') jest.doMock('./cofre', () => jest.requireActual('./cofre.web'));
    else jest.dontMock('./cofre');
    cliente = require('./cliente');
    sessao = require('./sessao');
  });
  return { sessao, cliente };
}

async function montar(plataforma: 'android' | 'web') {
  const modulos = carregar(plataforma);
  const { result } = await rn.renderHook(() => modulos.sessao.usarSessao());
  await flush();
  return { ...modulos, estado: () => result.current.estado, eu: () => result.current.eu };
}

async function dentro(plataforma: 'android' | 'web') {
  if (plataforma === 'android') itens.set(CHAVE, 'tok-1');
  const app = await montar(plataforma);
  await responder('GET', '/api/eu', 200, EU);
  expect(app.estado()).toBe('dentro');
  return app;
}

beforeEach(() => {
  jest.useFakeTimers();
  pedidos = [];
  ditoAsAbas = [];
  ouvirAba = undefined;
  Object.assign(globalThis, {
    BroadcastChannel: class {
      set onmessage(ouvir: (evento: { data: unknown }) => void) {
        ouvirAba = ouvir;
      }
      postMessage(dito: unknown) {
        ditoAsAbas.push(dito);
      }
    },
  });
  itens = new Map();
  SecureStore = {
    getItemAsync: jest.fn(async (chave: string) => itens.get(chave) ?? null),
    setItemAsync: jest.fn(async (chave: string, valor: string) => void itens.set(chave, valor)),
    deleteItemAsync: jest.fn(async (chave: string) => void itens.delete(chave)),
  };
  armazenamentoWeb = { getItem: jest.fn(() => null), setItem: jest.fn(), removeItem: jest.fn() };
  Object.assign(globalThis, { localStorage: armazenamentoWeb, sessionStorage: armazenamentoWeb });
  process.env.EXPO_PUBLIC_API_URL = 'https://api.exemplo.test';
  globalThis.fetch = jest.fn(
    (url: string, init: RequestInit) =>
      new Promise((pronto, falhar) => {
        pedidos.push({
          metodo: init.method as string,
          rota: url.replace('https://api.exemplo.test', ''),
          cabecalhos: init.headers as Record<string, string>,
          responder: (status, corpo) =>
            pronto({
              status,
              ok: status < 300,
              text: async () => (corpo === undefined ? '' : JSON.stringify(corpo)),
            }),
          cair: () => falhar(new TypeError('Network request failed')),
        });
      }),
  ) as unknown as typeof fetch;
});

afterEach(async () => {
  await rn.cleanup();
  jest.clearAllTimers();
  jest.useRealTimers();
  jest.restoreAllMocks();
});

describe('web', () => {
  it('web sem token', async () => {
    const app = await montar('web');
    expect(app.estado()).toBe('carregando');
    await responder('GET', '/api/eu', 401, falha('nao_autenticado'));
    expect(app.estado()).toBe('fora');

    const entrada = app.sessao.entrar('+5500000000000', 'segredo');
    await flush();
    await responder('POST', '/api/sessoes', 201, { token: 'tok-que-nao-devia-vir' });
    await responder('GET', '/api/eu', 200, EU);
    await expect(entrada).resolves.toEqual(EU);

    expect(app.estado()).toBe('dentro');
    expect(armazenamentoWeb.setItem).not.toHaveBeenCalled();
    expect(SecureStore.setItemAsync).not.toHaveBeenCalled();
    expect(pedido('GET', '/api/eu').cabecalhos.Authorization).toBeUndefined();
  });

  it.each([
    ['sem rede', (app: { responder: typeof responder; cair: typeof cair }) => app.cair('DELETE', '/api/sessoes/atual'), 'SemRede'],
    ['erro do servidor', (app: { responder: typeof responder; cair: typeof cair }) => app.responder('DELETE', '/api/sessoes/atual', 500, falha('erro_interno')), 'FalhaDaApi'],
  ])('sair na web com %s falha e mantém a sessão', async (_nome, terminar, classe) => {
    const app = await dentro('web');
    const limpar = jest.fn(async () => undefined);
    app.sessao.aoSair(limpar);
    const saida = app.sessao.sair().catch((e: unknown) => e);
    await flush();
    await terminar({ responder, cair });
    expect(await saida).toMatchObject({ name: classe });
    expect(app.estado()).toBe('dentro');
    expect(limpar).not.toHaveBeenCalled();
  });

  it('sair na web com o cookie já vencido limpa tudo', async () => {
    const app = await dentro('web');
    const limpar = jest.fn(async () => undefined);
    app.sessao.aoSair(limpar);
    const saida = app.sessao.sair();
    await flush();
    await responder('DELETE', '/api/sessoes/atual', 401, falha('nao_autenticado'));
    await saida;
    expect(app.estado()).toBe('fora');
    expect(limpar).toHaveBeenCalledTimes(1);
  });
});

describe('outra conta no mesmo navegador', () => {
  it('o GET do Eu que traz outra pessoa encerra a sessão local e relê, sem apagar a fila de quem saiu', async () => {
    const app = await dentro('web');
    const limpar = jest.fn(async () => undefined);
    app.sessao.aoSair(limpar);
    app.sessao.consultas.setQueryData(['pac-1', 'ficha'], { nome: 'Dona' });
    // Qualquer leitor serve: aqui é o da fila.
    void app.cliente.pedir('GET', '/api/eu').catch(() => undefined);
    await flush();
    await responder('GET', '/api/eu', 200, BIA);
    expect(app.estado()).toBe('carregando');
    expect(app.eu()).toBeUndefined();
    expect(app.sessao.consultas.getQueryCache().getAll()).toHaveLength(0);
    expect(limpar).not.toHaveBeenCalled();
    await responder('GET', '/api/eu', 200, BIA);
    expect(app.estado()).toBe('dentro');
    expect(app.eu()).toEqual(BIA);
  });

  it('a mesma pessoa não encerra nada', async () => {
    const app = await dentro('web');
    app.sessao.consultas.setQueryData(['pac-1', 'ficha'], { nome: 'Dona' });
    void app.cliente.pedir('GET', '/api/eu').catch(() => undefined);
    await flush();
    await responder('GET', '/api/eu', 200, EU);
    expect(app.estado()).toBe('dentro');
    expect(app.sessao.consultas.getQueryCache().getAll()).toHaveLength(1);
  });

  it('abrir e sair avisam as outras abas, sem dizer de quem', async () => {
    const app = await montar('web');
    await responder('GET', '/api/eu', 401, falha('nao_autenticado'));
    expect(ditoAsAbas).toEqual([]);
    const { entrada } = await abrirOutra(app.sessao);
    await responder('GET', '/api/eu', 200, BIA);
    await entrada;
    expect(ditoAsAbas).toEqual(['mudou']);
    const saida = app.sessao.sair();
    await flush();
    await responder('DELETE', '/api/sessoes/atual', 204);
    await saida;
    expect(ditoAsAbas).toEqual(['mudou', 'mudou']);
  });

  it('avisada por outra aba, relê: saiu', async () => {
    const app = await dentro('web');
    ouvirAba?.({ data: 'mudou' });
    await flush();
    // Vale também para esta leitura: ela pode ter saído com o cookie anterior.
    await responder('GET', '/api/eu', 401, falha('nao_autenticado'));
    await responder('GET', '/api/eu', 401, falha('nao_autenticado'));
    expect(app.estado()).toBe('fora');
  });

  it('avisada por outra aba, relê até conseguir, e a tela não some à toa', async () => {
    const app = await dentro('web');
    ouvirAba?.({ data: 'mudou' });
    await flush();
    await cair('GET', '/api/eu');
    expect(app.estado()).toBe('dentro');
    await rn.act(async () => jest.advanceTimersByTimeAsync(1_000));
    await responder('GET', '/api/eu', 200, BIA);
    expect(app.estado()).toBe('carregando');
    await responder('GET', '/api/eu', 200, BIA);
    expect(app.eu()).toEqual(BIA);
  });

  it('aba em Entrar entra junto quando a outra entra', async () => {
    const app = await montar('web');
    await responder('GET', '/api/eu', 401, falha('nao_autenticado'));
    ouvirAba?.({ data: 'mudou' });
    await flush();
    await responder('GET', '/api/eu', 200, EU);
    expect(app.estado()).toBe('dentro');
  });

  it('401 atrasado, com sessão nova no navegador: relê antes de encerrar, e a sessão fica', async () => {
    const app = await dentro('web');
    const atrasado = app.cliente.pedir('GET', '/api/pacientes/p1/ficha').catch((erro: unknown) => erro);
    await flush();
    await responder('GET', '/api/pacientes/p1/ficha', 401, falha('nao_autenticado'));
    expect(app.estado()).toBe('dentro');
    await responder('GET', '/api/eu', 200, EU);
    expect(app.estado()).toBe('dentro');
    expect(await atrasado).toMatchObject({ codigo: 'nao_autenticado' });
  });

  it('401 de verdade: relê uma vez, e quem pediu só recebe a falha com a sessão já encerrada', async () => {
    const app = await dentro('web');
    const lidos = quantos('GET', '/api/eu');
    const estados: string[] = [];
    for (const rota of ['/api/a', '/api/b']) void app.cliente.pedir('GET', rota).catch(() => estados.push(app.sessao.lerSessao().estado));
    await flush();
    await responder('GET', '/api/a', 401, falha('nao_autenticado'));
    await responder('GET', '/api/b', 401, falha('nao_autenticado'));
    expect(estados).toEqual([]);
    await responder('GET', '/api/eu', 401, falha('nao_autenticado'));
    expect(quantos('GET', '/api/eu')).toBe(lidos + 1);
    expect(estados).toEqual(['fora', 'fora']);
  });

  it('401 e a rede cai na releitura: ninguém sai sem certeza, e o 401 seguinte confere de novo', async () => {
    const app = await dentro('web');
    for (const desfecho of ['cair', 'fora'] as const) {
      void app.cliente.pedir('GET', '/api/a').catch(() => undefined);
      await flush();
      await responder('GET', '/api/a', 401, falha('nao_autenticado'));
      if (desfecho === 'cair') await cair('GET', '/api/eu');
      else await responder('GET', '/api/eu', 401, falha('nao_autenticado'));
      expect(app.estado()).toBe(desfecho === 'cair' ? 'dentro' : 'fora');
    }
  });

  it('no apk não há outra aba', async () => {
    const app = await dentro('android');
    const { entrada } = await abrirOutra(app.sessao);
    await responder('GET', '/api/eu', 200, BIA);
    await entrada;
    expect(ditoAsAbas).toEqual([]);
    expect(ouvirAba).toBeUndefined();
  });
});

describe('web sem rastro do token', () => {
  it('cofre da web não grava em lugar nenhum', async () => {
    const gravarCookie = jest.fn();
    const antes = Object.getOwnPropertyDescriptor(globalThis, 'document');
    const falso = Object.defineProperty({}, 'cookie', { get: () => '', set: gravarCookie });
    Object.defineProperty(globalThis, 'document', { value: falso, configurable: true });
    try {
      const cofre = jest.requireActual<typeof import('./cofre.web')>('./cofre.web');
      await cofre.guardar('tok-1');
      await expect(cofre.ler()).resolves.toBeUndefined();
      await cofre.apagar();
    } finally {
      if (antes) Object.defineProperty(globalThis, 'document', antes);
      else Reflect.deleteProperty(globalThis, 'document');
    }
    // localStorage e sessionStorage são o mesmo dublê.
    expect(armazenamentoWeb.setItem).not.toHaveBeenCalled();
    expect(gravarCookie).not.toHaveBeenCalled();
  });

  it('cliente na web não envia Authorization nem com token registrado', async () => {
    const { cliente } = carregar('web');
    cliente.registrarSessao(async () => ({ token: 'tok-1', expirou: () => undefined }));
    void cliente.pedir('GET', '/api/x').catch(() => undefined);
    await flush();
    expect(pedido('GET', '/api/x').cabecalhos.Authorization).toBeUndefined();
  });
});

describe('apk', () => {
  it('apk no cofre', async () => {
    const app = await montar('android');
    expect(app.estado()).toBe('fora');
    expect(pedidos).toHaveLength(0);
    const entrada = app.sessao.entrar('+5500000000000', 'segredo');
    await flush();
    await responder('POST', '/api/sessoes', 201, { token: 'tok-1' });
    expect(itens.get(CHAVE)).toBe('tok-1');
    expect(pedido('GET', '/api/eu').cabecalhos.Authorization).toBe('Bearer tok-1');
    await responder('GET', '/api/eu', 200, EU);
    await entrada;
    expect(app.estado()).toBe('dentro');

    // O app fecha e abre: o token volta do cofre.
    pedidos = [];
    const reaberto = await montar('android');
    expect(pedido('GET', '/api/eu').cabecalhos.Authorization).toBe('Bearer tok-1');
    await responder('GET', '/api/eu', 200, EU);
    expect(reaberto.estado()).toBe('dentro');
    expect(reaberto.eu()).toEqual(EU);
  });

  it('cofre ilegível vale como sem sessão e apaga o item', async () => {
    itens.set(CHAVE, 'cifrado');
    SecureStore.getItemAsync.mockRejectedValue(new Error('chave perdida'));
    const app = await montar('android');
    expect(app.estado()).toBe('fora');
    expect(itens.has(CHAVE)).toBe(false);
  });

  it('cofre que não grava abre a sessão em memória e apaga o token antigo', async () => {
    const app = await dentro('android');
    SecureStore.setItemAsync.mockRejectedValue(new Error('cofre cheio'));
    const { entrada } = await abrirOutra(app.sessao);
    expect(pedido('GET', '/api/eu').cabecalhos.Authorization).toBe('Bearer tok-2');
    await responder('GET', '/api/eu', 200, BIA);
    await entrada;
    expect(app.eu()).toEqual(BIA);
    expect(itens.has(CHAVE)).toBe(false);
  });

  it('sessão sem token no apk é recusada', async () => {
    const app = await montar('android');
    await expect(app.sessao.abrir({})).rejects.toMatchObject({ name: 'FalhaDaApi' });
    expect(app.estado()).toBe('fora');
  });

  it('401 encerra', async () => {
    const app = await dentro('android');
    const limpar = jest.fn(async () => undefined);
    app.sessao.aoSair(limpar);
    app.sessao.consultas.setQueryData(['pac-1', 'ficha'], { nome: 'Dona' });
    const chamada = app.cliente.pedir('GET', '/api/x').catch((e: unknown) => e);
    await flush();
    await responder('GET', '/api/x', 401, falha('nao_autenticado'));
    expect(await chamada).toMatchObject({ codigo: 'nao_autenticado' });
    expect(app.estado()).toBe('fora');
    expect(app.eu()).toBeUndefined();
    expect(itens.has(CHAVE)).toBe(false);
    expect(app.sessao.consultas.getQueryCache().getAll()).toHaveLength(0);
    // A fila de envio guarda cuidado ainda não enviado. Sessão vencida não a apaga.
    expect(limpar).not.toHaveBeenCalled();

    void app.cliente.pedir('GET', '/api/y').catch(() => undefined);
    await flush();
    expect(pedido('GET', '/api/y').cabecalhos.Authorization).toBeUndefined();
  });

  it('401 de senha errada chega à tela e não encerra', async () => {
    const app = await dentro('android');
    const entrada = app.sessao.entrar('+5500000000000', 'errada').catch((e: unknown) => e);
    await flush();
    await responder('POST', '/api/sessoes', 401, falha('credencial_invalida'));
    expect(await entrada).toMatchObject({ name: 'FalhaDaApi', codigo: 'credencial_invalida' });
    expect(app.estado()).toBe('dentro');
    expect(itens.get(CHAVE)).toBe('tok-1');
  });

  it('401 atrasado da sessão anterior não derruba a nova', async () => {
    const app = await dentro('android');
    const velho = app.cliente.pedir('GET', '/api/x').catch((e: unknown) => e);
    await flush();
    const { entrada } = await abrirOutra(app.sessao);
    await responder('GET', '/api/eu', 200, BIA);
    await entrada;
    await responder('GET', '/api/x', 401, falha('nao_autenticado'));
    await velho;
    expect(app.estado()).toBe('dentro');
    expect(app.eu()).toEqual(BIA);
    expect(itens.get(CHAVE)).toBe('tok-2');
  });

  it('vários 401 juntos encerram uma vez só', async () => {
    const app = await dentro('android');
    const chamadas = ['/api/a', '/api/b', '/api/c'].map((rota) =>
      app.cliente.pedir('GET', rota).catch((e: unknown) => e),
    );
    await flush();
    for (const rota of ['/api/a', '/api/b', '/api/c']) {
      pedido('GET', rota).responder(401, falha('nao_autenticado'));
    }
    await flush();
    await Promise.all(chamadas);
    expect(app.estado()).toBe('fora');
    expect(SecureStore.deleteItemAsync).toHaveBeenCalledTimes(1);
  });

  it('apagar atrasado não leva o token da sessão seguinte', async () => {
    const app = await dentro('android');
    let soltar!: () => void;
    SecureStore.deleteItemAsync.mockImplementationOnce(async (chave: string) => {
      await new Promise<void>((pronto) => (soltar = pronto));
      itens.delete(chave);
    });
    void app.cliente.pedir('GET', '/api/x').catch(() => undefined);
    await flush();
    await responder('GET', '/api/x', 401, falha('nao_autenticado'));
    const { entrada } = await abrirOutra(app.sessao);
    soltar();
    await flush();
    await responder('GET', '/api/eu', 200, BIA);
    await entrada;
    expect(itens.get(CHAVE)).toBe('tok-2');
  });

  it('sair limpa', async () => {
    const app = await dentro('android');
    const quemSaiu: (string | undefined)[] = [];
    app.sessao.aoSair(() => {
      throw new Error('quebrou na chamada');
    });
    app.sessao.aoSair(async () => {
      throw new Error('quebrou depois');
    });
    app.sessao.aoSair(async () => {
      quemSaiu.push(app.sessao.lerSessao().eu?.usuario.id);
    });
    app.sessao.consultas.setQueryData(['pac-1', 'ficha'], { nome: 'Dona' });
    const saida = app.sessao.sair();
    const segundoToque = app.sessao.sair();
    await flush();
    // Nada sai do aparelho antes da resposta do servidor.
    expect(quantos('DELETE', '/api/sessoes/atual')).toBe(1);
    expect(pedido('DELETE', '/api/sessoes/atual').cabecalhos.Authorization).toBe('Bearer tok-1');
    expect(itens.get(CHAVE)).toBe('tok-1');
    expect(quemSaiu).toEqual([]);
    await responder('DELETE', '/api/sessoes/atual', 204);
    await Promise.all([saida, segundoToque]);
    expect(quemSaiu).toEqual(['u1']);
    expect(app.estado()).toBe('fora');
    expect(itens.has(CHAVE)).toBe(false);
    expect(app.sessao.consultas.getQueryCache().getAll()).toHaveLength(0);
  });

  it('sair no apk sem rede limpa o aparelho', async () => {
    const app = await dentro('android');
    const limpar = jest.fn(async () => undefined);
    app.sessao.aoSair(limpar);
    const saida = app.sessao.sair();
    await flush();
    await cair('DELETE', '/api/sessoes/atual');
    await saida;
    expect(app.estado()).toBe('fora');
    expect(itens.has(CHAVE)).toBe(false);
    expect(limpar).toHaveBeenCalledTimes(1);
  });

  it('sair com 401 ainda diz à limpeza quem saiu', async () => {
    const app = await dentro('android');
    let quem: string | undefined;
    app.sessao.aoSair(async () => {
      quem = app.sessao.lerSessao().eu?.usuario.id;
    });
    const saida = app.sessao.sair();
    await flush();
    await responder('DELETE', '/api/sessoes/atual', 401, falha('nao_autenticado'));
    await saida;
    expect(quem).toBe('u1');
    expect(app.estado()).toBe('fora');
  });

  it('termo', async () => {
    itens.set(CHAVE, 'tok-1');
    const app = await montar('android');
    const pendente = { ...EU, termo_aceito_em: null };
    await responder('GET', '/api/eu', 200, pendente);
    expect(app.estado()).toBe('termo');
    expect(app.eu()).toEqual(pendente);

    const relido = app.sessao.atualizarEu();
    await flush();
    await responder('GET', '/api/eu', 200, EU);
    await relido;
    expect(app.estado()).toBe('dentro');
  });

  it('sem rede na abertura continua carregando e tenta de novo', async () => {
    itens.set(CHAVE, 'tok-1');
    const app = await montar('android');
    await cair('GET', '/api/eu');
    expect(app.estado()).toBe('carregando');
    await rn.act(async () => jest.advanceTimersByTimeAsync(1_000));
    expect(quantos('GET', '/api/eu')).toBe(2);
    await responder('GET', '/api/eu', 500, falha('erro_interno'));
    expect(app.estado()).toBe('carregando');
    await rn.act(async () => jest.advanceTimersByTimeAsync(2_000));
    expect(quantos('GET', '/api/eu')).toBe(3);
    await responder('GET', '/api/eu', 200, EU);
    expect(app.estado()).toBe('dentro');
    expect(itens.get(CHAVE)).toBe('tok-1');
  });

  it('sem resposta na abertura: diz o motivo, e tentar agora não espera o relógio', async () => {
    itens.set(CHAVE, 'tok-1');
    const app = await montar('android');
    expect(app.sessao.lerSessao().motivo).toBeUndefined();
    await cair('GET', '/api/eu');
    expect(app.sessao.lerSessao()).toMatchObject({ estado: 'carregando', motivo: 'rede' });
    app.sessao.tentarAgora();
    await flush();
    expect(quantos('GET', '/api/eu')).toBe(2);
    await responder('GET', '/api/eu', 500, falha('erro_interno'));
    expect(app.sessao.lerSessao()).toMatchObject({ estado: 'carregando', motivo: 'servidor' });
    app.sessao.tentarAgora();
    await flush();
    await responder('GET', '/api/eu', 200, EU);
    expect(app.estado()).toBe('dentro');
    expect(app.sessao.lerSessao().motivo).toBeUndefined();
    // O relógio da espera interrompida não pede de novo.
    await rn.act(async () => jest.advanceTimersByTimeAsync(60_000));
    expect(quantos('GET', '/api/eu')).toBe(3);
  });

  it('rede que cai entre o login e o Eu não perde a sessão', async () => {
    const app = await montar('android');
    const entrada = app.sessao.entrar('+5500000000000', 'segredo').catch((e: unknown) => e);
    await flush();
    await responder('POST', '/api/sessoes', 201, { token: 'tok-1' });
    await cair('GET', '/api/eu');
    expect(await entrada).toMatchObject({ name: 'SemRede' });
    expect(app.estado()).toBe('carregando');
    await rn.act(async () => jest.advanceTimersByTimeAsync(1_000));
    await responder('GET', '/api/eu', 200, EU);
    expect(app.estado()).toBe('dentro');
  });

  it('pedido feito antes da leitura do cofre espera o token', async () => {
    itens.set(CHAVE, 'tok-1');
    const { cliente } = carregar('android');
    void cliente.pedir('GET', '/api/x').catch(() => undefined);
    await flush();
    expect(pedido('GET', '/api/x').cabecalhos.Authorization).toBe('Bearer tok-1');
  });

  it('limpeza lenta de quem saiu não prende a sessão de quem entra', async () => {
    const app = await dentro('android');
    app.sessao.aoSair(() => new Promise<void>(() => undefined));
    void app.sessao.sair();
    await flush();
    await responder('DELETE', '/api/sessoes/atual', 204);
    expect(app.estado()).toBe('fora');
    await abrirOutra(app.sessao);
    await responder('GET', '/api/eu', 200, BIA);
    expect(app.estado()).toBe('dentro');

    void app.sessao.sair();
    await flush();
    expect(quantos('DELETE', '/api/sessoes/atual')).toBe(2);
    expect(pedido('DELETE', '/api/sessoes/atual').cabecalhos.Authorization).toBe('Bearer tok-2');
  });

  it('limpeza lenta de quem saiu não esconde o 401 de quem entra', async () => {
    const app = await dentro('android');
    app.sessao.aoSair(() => new Promise<void>(() => undefined));
    void app.sessao.sair();
    await flush();
    await responder('DELETE', '/api/sessoes/atual', 204);
    await abrirOutra(app.sessao);
    await responder('GET', '/api/eu', 200, BIA);

    void app.cliente.pedir('GET', '/api/x').catch(() => undefined);
    await flush();
    await responder('GET', '/api/x', 401, falha('nao_autenticado'));
    expect(app.estado()).toBe('fora');
    expect(itens.has(CHAVE)).toBe(false);
  });

  it('fim da saída antiga não solta a saída nova em andamento', async () => {
    const app = await dentro('android');
    let soltar!: () => void;
    app.sessao.aoSair(() => new Promise<void>((pronto) => (soltar = pronto)));
    void app.sessao.sair();
    await flush();
    await responder('DELETE', '/api/sessoes/atual', 204);
    await abrirOutra(app.sessao);
    await responder('GET', '/api/eu', 200, BIA);
    void app.sessao.sair();
    await flush();
    expect(quantos('DELETE', '/api/sessoes/atual')).toBe(2);
    soltar();
    await flush();
    void app.sessao.sair();
    await flush();
    expect(quantos('DELETE', '/api/sessoes/atual')).toBe(2);
  });

  it('401 de quem entra durante o DELETE de quem saiu encerra a sessão nova', async () => {
    const app = await dentro('android');
    void app.sessao.sair();
    await flush();
    await abrirOutra(app.sessao);
    await responder('GET', '/api/eu', 200, BIA);
    void app.cliente.pedir('GET', '/api/x').catch(() => undefined);
    await flush();
    await responder('GET', '/api/x', 401, falha('nao_autenticado'));
    expect(app.estado()).toBe('fora');
  });

  it.each([
    [404, false],
    [429, false],
    [500, true],
  ])('consulta com %s: repete %s', async (status, repete) => {
    const app = await dentro('android');
    const recusa = Object.setPrototypeOf(
      Object.assign(new Error('x'), { name: 'FalhaDaApi', status, codigo: 'x' }),
      app.cliente.FalhaDaApi.prototype,
    );
    const retry = app.sessao.consultas.getDefaultOptions().queries?.retry as (falhas: number, erro: Error) => boolean;
    expect(retry(0, recusa)).toBe(repete);
    // Falha de rede repete, e para na terceira.
    expect([retry(2, new Error('rede')), retry(3, new Error('rede'))]).toEqual([true, false]);
  });

  it('abrir sobre outra sessão apaga as consultas da anterior', async () => {
    const app = await dentro('android');
    app.sessao.consultas.setQueryData(['pac-1', 'ficha'], { nome: 'Dona' });
    await abrirOutra(app.sessao);
    expect(app.sessao.consultas.getQueryCache().getAll()).toHaveLength(0);
    expect(app.eu()).toBeUndefined();
  });

  it('Eu atrasado da sessão anterior não entra na nova', async () => {
    const app = await dentro('android');
    void app.sessao.atualizarEu();
    await flush();
    const antigo = pedido('GET', '/api/eu');
    await abrirOutra(app.sessao);
    antigo.responder(200, EU);
    await flush();
    expect(app.estado()).toBe('carregando');
    await responder('GET', '/api/eu', 200, BIA);
    expect(app.eu()).toEqual(BIA);
  });

  it('token que o cofre não apaga não volta na próxima abertura', async () => {
    const app = await dentro('android');
    SecureStore.deleteItemAsync.mockRejectedValue(new Error('cofre travado'));
    const saida = app.sessao.sair();
    await flush();
    await cair('DELETE', '/api/sessoes/atual');
    await saida;
    pedidos = [];
    const reaberto = await montar('android');
    expect(reaberto.estado()).toBe('fora');
    expect(pedidos).toHaveLength(0);
  });
});
