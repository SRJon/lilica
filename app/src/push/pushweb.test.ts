import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';

// O jest não faz import dinâmico.
const mockFirebase = {
  getMessaging: jest.fn(() => 'mensagens'),
  isSupported: jest.fn(async () => true),
  getToken: jest.fn(async (..._args: unknown[]) => 'token-web'),
  onMessage: jest.fn(),
};
jest.mock('./firebase.web', () => ({ carregarFirebase: async () => [{ initializeApp: () => 'app' }, mockFirebase] }));
jest.mock('../api/sessao', () => ({
  lerSessao: jest.fn(() => ({ estado: 'dentro', eu: { usuario: { id: 'ana' } } })),
  assinarSessao: jest.fn(() => () => undefined),
  aoSair: jest.fn(),
}));
jest.mock('../api/cliente', () => ({ ...jest.requireActual('../api/cliente'), pedir: jest.fn(async () => undefined) }));
jest.mock('../api/uuid', () => ({ novoId: () => 'id-1' }));
jest.mock('@react-native-async-storage/async-storage', () => {
  const memoria = new Map<string, string>();
  return {
    __esModule: true,
    default: {
      getItem: async (chave: string) => memoria.get(chave) ?? null,
      setItem: async (chave: string, valor: string) => void memoria.set(chave, valor),
      removeItem: async (chave: string) => void memoria.delete(chave),
    },
  };
});

const PUBLICO = join(__dirname, '../../public');
const ler = (nome: string) => readFileSync(join(PUBLICO, nome), 'utf8');
const CONFIG = {
  EXPO_PUBLIC_FIREBASE_API_KEY: 'chave',
  EXPO_PUBLIC_FIREBASE_PROJECT_ID: 'projeto',
  EXPO_PUBLIC_FIREBASE_SENDER_ID: '123',
  EXPO_PUBLIC_FIREBASE_APP_ID: '1:123:web:abc',
  EXPO_PUBLIC_FIREBASE_VAPID: 'vapid',
};

const desassinar = jest.fn(async () => true);
const mostrar = jest.fn(async (_titulo: string, _opcoes: object) => undefined);
const registroDoSw = { showNotification: mostrar, pushManager: { getSubscription: async () => ({ unsubscribe: desassinar }) } };
const registrarSw = jest.fn(async (_url: string, _opcoes: object) => registroDoSw);
const pedirAoNavegador = jest.fn(async () => 'granted');
let permissao = 'granted';

const antes = Object.getOwnPropertyDescriptors(globalThis);
function navegador({ ua = 'Chrome', comPush = true } = {}): void {
  const definir = (nome: string, valor: unknown) =>
    Object.defineProperty(globalThis, nome, { value: valor, configurable: true, writable: true });
  const ouvintes = new Map<string, (evento: { data: unknown }) => void>();
  definir('navigator', {
    userAgent: ua,
    maxTouchPoints: 0,
    serviceWorker: {
      register: registrarSw,
      ready: Promise.resolve(registroDoSw),
      getRegistration: async () => registroDoSw,
      addEventListener: (nome: string, ouvinte: (evento: { data: unknown }) => void) => ouvintes.set(nome, ouvinte),
      removeEventListener: (nome: string) => ouvintes.delete(nome),
      ouvintes,
    },
  });
  definir('Notification', {
    get permission() {
      return permissao;
    },
    requestPermission: pedirAoNavegador,
  });
  if (comPush) definir('PushManager', function PushManager() {});
}

type Web = typeof import('./registrar.web');
function carregar(): { web: Web; pedir: jest.Mock; sair: () => Promise<void> } {
  let m!: ReturnType<typeof carregar>;
  jest.isolateModules(() => {
    const web = require('./registrar.web');
    m = {
      web,
      pedir: require('../api/cliente').pedir,
      sair: require('../api/sessao').aoSair.mock.calls[0][0],
    };
  });
  return m;
}

beforeEach(() => {
  jest.clearAllMocks();
  permissao = 'granted';
  Object.assign(process.env, CONFIG);
  navegador();
});

afterEach(() => {
  for (const nome of Object.keys(CONFIG)) delete process.env[nome];
  for (const nome of ['navigator', 'Notification', 'PushManager']) {
    Reflect.deleteProperty(globalThis, nome);
    if (antes[nome as keyof typeof antes]) Object.defineProperty(globalThis, nome, antes[nome as keyof typeof antes]);
  }
});

describe('push na web', () => {
  it.each(Object.keys(CONFIG))('sem configuracao: falta %s, volta indisponivel, sem erro no console', async (nome) => {
    delete process.env[nome];
    const erro = jest.spyOn(console, 'error');
    const { web } = carregar();
    await expect(web.registrarAparelho()).resolves.toBe('indisponivel');
    await expect(web.situacaoDosAvisos()).resolves.toBe('indisponivel');
    expect(web.precisaInstalar()).toBe(false);
    expect(registrarSw).not.toHaveBeenCalled();
    expect(erro).not.toHaveBeenCalled();
    erro.mockRestore();
  });

  it('registra: com permissão, envia o token com plataforma web', async () => {
    const { web, pedir } = carregar();
    await expect(web.registrarAparelho()).resolves.toBe('ativo');
    expect(pedir).toHaveBeenCalledWith('PUT', '/api/dispositivos/id-1', { token: 'token-web', plataforma: 'web' });
    const url = new URL(registrarSw.mock.calls[0][0], 'https://lilica.exemplo');
    expect(url.pathname).toBe('/avisos-sw.js');
    expect(registrarSw.mock.calls[0][1]).toEqual({ scope: '/', updateViaCache: 'none' });
    expect(Object.fromEntries(url.searchParams)).toEqual({
      apiKey: 'chave',
      projectId: 'projeto',
      messagingSenderId: '123',
      appId: '1:123:web:abc',
    });
    expect(mockFirebase.getToken).toHaveBeenCalledWith('mensagens', { vapidKey: 'vapid', serviceWorkerRegistration: registroDoSw });
  });

  it('a pedir: só pergunta quando a tela chama', async () => {
    permissao = 'default';
    const { web } = carregar();
    const parar = web.manterRegistro();
    await expect(web.situacaoDosAvisos()).resolves.toBe('pedir');
    expect(pedirAoNavegador).not.toHaveBeenCalled();
    await expect(web.registrarAparelho()).resolves.toBe('ativo');
    expect(pedirAoNavegador).toHaveBeenCalledTimes(1);
    parar();
  });

  it('com permissão, mas sem registro no servidor: a situação não diz que está ativo', async () => {
    const { web, pedir } = carregar();
    pedir.mockRejectedValueOnce(new Error('rede'));
    await expect(web.registrarAparelho()).resolves.toBe('indisponivel');
    await expect(web.situacaoDosAvisos()).resolves.toBe('pendente');
    await web.registrarAparelho();
    await expect(web.situacaoDosAvisos()).resolves.toBe('ativo');
  });

  it('negada: não pergunta de novo', async () => {
    permissao = 'denied';
    const { web } = carregar();
    await expect(web.registrarAparelho()).resolves.toBe('negado');
    expect(pedirAoNavegador).not.toHaveBeenCalled();
  });

  it('desligar: apaga no servidor, encerra a assinatura e lembra a escolha', async () => {
    const { web, pedir } = carregar();
    await web.registrarAparelho();
    await web.desligarAparelho();
    expect(pedir).toHaveBeenLastCalledWith('DELETE', '/api/dispositivos/id-1');
    await new Promise((pronto) => setTimeout(pronto, 0));
    expect(desassinar).toHaveBeenCalledTimes(1);
    await expect(web.situacaoDosAvisos()).resolves.toBe('desligado');
  });

  it('desligar que falha: continua ativo, porque o servidor ainda tem o aparelho', async () => {
    const { web, pedir } = carregar();
    await web.registrarAparelho();
    pedir.mockRejectedValueOnce(new Error('rede'));
    await expect(web.desligarAparelho()).rejects.toThrow('rede');
    await expect(web.situacaoDosAvisos()).resolves.toBe('ativo');
    await web.desligarAparelho();
    await expect(web.situacaoDosAvisos()).resolves.toBe('desligado');
  });

  it('pergunta dispensada: o toque seguinte pergunta de novo', async () => {
    permissao = 'default';
    pedirAoNavegador.mockResolvedValueOnce('default');
    const { web } = carregar();
    await expect(web.registrarAparelho()).resolves.toBe('negado');
    await expect(web.registrarAparelho()).resolves.toBe('ativo');
    expect(pedirAoNavegador).toHaveBeenCalledTimes(2);
  });

  it('sair da conta encerra a assinatura deste navegador', async () => {
    const { sair } = carregar();
    await sair();
    await new Promise((pronto) => setTimeout(pronto, 0));
    expect(desassinar).toHaveBeenCalledTimes(1);
  });

  it('com o app aberto: mostra o aviso com o tipo, e só com ele', async () => {
    const { web } = carregar();
    await web.registrarAparelho();
    const aoReceber = mockFirebase.onMessage.mock.calls[0][1] as (mensagem: object) => void;
    aoReceber({ messageId: 'm-1', notification: { title: 'Dose', body: 'Confira' }, data: { tipo: 'dose_atrasada', extra: 'x' } });
    expect(mostrar).toHaveBeenCalledWith('Dose', { body: 'Confira', icon: '/icone-192.png', tag: 'm-1', data: { tipo: 'dose_atrasada' } });
  });

  it('iPhone sem instalar: indisponivel, e a tela sabe que precisa instalar', async () => {
    Reflect.deleteProperty(globalThis, 'PushManager');
    navegador({ ua: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)', comPush: false });
    const { web } = carregar();
    await expect(web.registrarAparelho()).resolves.toBe('indisponivel');
    expect(web.precisaInstalar()).toBe(true);
  });

  it('toque com o app aberto: leva à tela do tipo e ignora mensagem alheia', () => {
    let ligar!: typeof import('./abrir.web').ligarToqueDoAviso;
    let lerSessaoDoToque!: typeof import('../api/sessao').lerSessao;
    jest.isolateModules(() => {
      ligar = require('./abrir.web').ligarToqueDoAviso;
      lerSessaoDoToque = require('../api/sessao').lerSessao;
    });
    const navegar = jest.fn();
    const soltar = ligar(navegar);
    const { ouvintes } = navigator.serviceWorker as unknown as { ouvintes: Map<string, (evento: { data: unknown }) => void> };
    ouvintes.get('message')?.({ data: { isFirebaseMessaging: true } });
    ouvintes.get('message')?.({ data: null });
    expect(navegar).not.toHaveBeenCalled();
    ouvintes.get('message')?.({ data: { avisoTocado: 'reposicao_aberta' } });
    expect(navegar.mock.calls).toEqual([['/reposicoes']]);
    jest.mocked(lerSessaoDoToque).mockReturnValue({ estado: 'fora' });
    ouvintes.get('message')?.({ data: { avisoTocado: 'reposicao_aberta' } });
    expect(navegar).toHaveBeenCalledTimes(1);
    soltar();
    expect(ouvintes.has('message')).toBe(false);
  });
});

describe('avisos-sw.js', () => {
  type Ouvinte = (evento: Record<string, unknown>) => void;
  function executar(busca: string, abertas: object[] = []) {
    const ouvintes = new Map<string, Ouvinte[]>();
    const openWindow = jest.fn(async () => null);
    const mundo: Record<string, unknown> = {
      location: { href: `https://lilica.exemplo/avisos-sw.js${busca}`, search: busca, origin: 'https://lilica.exemplo' },
      addEventListener: (nome: string, ouvinte: Ouvinte) => ouvintes.set(nome, [...(ouvintes.get(nome) ?? []), ouvinte]),
      // Na primeira visita, a página aberta ainda não é controlada por este service worker.
      clients: {
        matchAll: async (filtro: { includeUncontrolled: boolean }) => (filtro.includeUncontrolled ? abertas : []),
        openWindow,
      },
      registration: {},
      // O Firebase confere estas APIs antes de aceitar o navegador.
      indexedDB: {
        open: () => {
          const pedido: { onsuccess?: () => void; result: object } = { result: { close: () => undefined } };
          setTimeout(() => pedido.onsuccess?.(), 0);
          return pedido;
        },
        deleteDatabase: () => undefined,
      },
      PushManager: class {},
      Notification: class {},
      ServiceWorkerRegistration: class {
        showNotification() {}
      },
      PushSubscription: class {
        getKey() {}
      },
      URL, URLSearchParams, setTimeout, clearTimeout, fetch,
      // O Firebase reclama no console do armazenamento incompleto daqui.
      console: { ...console, warn: () => undefined, error: () => undefined },
      atob, btoa, TextEncoder, TextDecoder,
    };
    mundo.self = mundo;
    mundo.globalThis = mundo;
    runInNewContext(ler('avisos-sw.js'), mundo);
    return { ouvintes, openWindow };
  }
  const BUSCA = '?apiKey=a&projectId=p&messagingSenderId=1&appId=1:1:web:a';

  async function tocar(ouvintes: Map<string, Ouvinte[]>, data: object) {
    const fechar = jest.fn();
    const parar = jest.fn();
    let espera: unknown;
    let parado = false;
    const evento = {
      notification: { data, close: fechar },
      stopImmediatePropagation: () => {
        parar();
        parado = true;
      },
      waitUntil: (tarefa: unknown) => (espera = tarefa),
    };
    for (const ouvinte of ouvintes.get('notificationclick') ?? []) if (!parado) ouvinte(evento);
    await espera;
    expect(fechar).toHaveBeenCalled();
    expect(parar).toHaveBeenCalled();
  }

  it('pacote proprio: traz o Firebase dentro e não importa script de fora', () => {
    expect(ler('avisos-sw.js')).not.toMatch(/importScripts|\bimport\s*\(|\beval\(|new Function/);
    expect(executar(BUSCA).ouvintes.has('push')).toBe(true);
  });

  it('pacote em dia: empacotar de novo dá o mesmo arquivo', () => {
    const gerado = execFileSync('node', [join(__dirname, 'empacotar.mjs'), '--mostrar'], { encoding: 'utf8', maxBuffer: 5e6 });
    expect(gerado === ler('avisos-sw.js')).toBe(true);
  });

  it('sem cache de api: não intercepta pedido nem guarda resposta', () => {
    expect(executar(BUSCA).ouvintes.has('fetch')).toBe(false);
    expect(ler('avisos-sw.js')).not.toMatch(/\bcaches\b/);
  });

  it.each(['apiKey', 'projectId', 'messagingSenderId', 'appId'])('sem %s na URL: recusa a instalação', (nome) => {
    const busca = new URLSearchParams(BUSCA);
    busca.delete(nome);
    expect(() => executar(`?${busca}`)).toThrow(nome);
  });

  it('toque sem janela aberta: abre a tela do tipo', async () => {
    const { ouvintes, openWindow } = executar(BUSCA);
    await tocar(ouvintes, { FCM_MSG: { data: { tipo: 'prescricao_alterada' } } });
    expect(openWindow).toHaveBeenCalledWith('/remedios');
  });

  it('toque com tipo desconhecido: abre Hoje', async () => {
    const { ouvintes, openWindow } = executar(BUSCA);
    await tocar(ouvintes, { tipo: 'https://fora.exemplo' });
    expect(openWindow).toHaveBeenCalledWith('/');
  });

  it('toque com o app aberto: foco negado não impede de ir para a tela', async () => {
    const janela = { focus: jest.fn(async () => Promise.reject(new Error('InvalidAccessError'))), postMessage: jest.fn() };
    const { ouvintes } = executar(BUSCA, [janela]);
    await tocar(ouvintes, { tipo: 'reposicao_parada' });
    expect(janela.postMessage).toHaveBeenCalledWith({ avisoTocado: 'reposicao_parada' });
  });

  it('toque com o app aberto: foca a janela e avisa a página, sem recarregar', async () => {
    const janela = { focus: jest.fn(async () => undefined), postMessage: jest.fn() };
    const { ouvintes, openWindow } = executar(BUSCA, [janela]);
    await tocar(ouvintes, { tipo: 'reposicao_parada' });
    expect(janela.focus).toHaveBeenCalled();
    expect(janela.postMessage).toHaveBeenCalledWith({ avisoTocado: 'reposicao_parada' });
    expect(openWindow).not.toHaveBeenCalled();
  });
});

describe('app instalável', () => {
  it('manifesto: nome, ícones, cor e standalone', () => {
    const manifesto = JSON.parse(ler('manifest.json'));
    expect(manifesto).toMatchObject({ name: 'Lilica', start_url: '/', scope: '/', display: 'standalone', lang: 'pt-BR' });
    expect(manifesto.theme_color).toMatch(/^#/);
    expect(manifesto.icons.map((i: { sizes: string }) => i.sizes)).toEqual(['192x192', '512x512']);
    for (const { src, sizes } of manifesto.icons) {
      const png = readFileSync(join(PUBLICO, src));
      expect(`${png.readUInt32BE(16)}x${png.readUInt32BE(20)}`).toBe(sizes);
    }
  });

  it('pagina: aponta o manifesto, mantém o modelo do Expo e não tem script embutido', () => {
    const pagina = ler('index.html');
    for (const trecho of ['%LANG_ISO_CODE%', '%WEB_TITLE%', '<div id="root"></div>', 'href="/manifest.json"', 'apple-touch-icon']) {
      expect(pagina).toContain(trecho);
    }
    expect(pagina).not.toMatch(/<script|user-scalable=no|maximum-scale/);
  });
});
