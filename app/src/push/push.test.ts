import { readFileSync } from 'fs';
import { join } from 'path';

jest.mock('expo-notifications', () => ({
  __esModule: true,
  setNotificationHandler: jest.fn(),
  setNotificationChannelAsync: jest.fn(async () => null),
  getPermissionsAsync: jest.fn(),
  requestPermissionsAsync: jest.fn(),
  getDevicePushTokenAsync: jest.fn(),
  unregisterForNotificationsAsync: jest.fn(async () => undefined),
  getLastNotificationResponse: jest.fn(() => null),
  addPushTokenListener: jest.fn(() => ({ remove: jest.fn() })),
  addNotificationResponseReceivedListener: jest.fn(() => ({ remove: jest.fn() })),
  PermissionStatus: { GRANTED: 'granted', DENIED: 'denied', UNDETERMINED: 'undetermined' },
  // Valores de node_modules/expo-notifications/build/NotificationChannelManager.types.js
  AndroidImportance: { HIGH: 6 },
  AndroidNotificationVisibility: { PUBLIC: 1, PRIVATE: 2, SECRET: 3 },
}));

jest.mock('../api/sessao', () => ({
  lerSessao: jest.fn(() => ({ estado: 'dentro' })),
  assinarSessao: jest.fn(() => () => undefined),
  aoSair: jest.fn(),
}));

jest.mock('../api/cliente', () => ({
  ...jest.requireActual('../api/cliente'),
  pedir: jest.fn(),
}));

jest.mock('../api/uuid', () => ({ novoId: jest.fn(() => 'id-1') }));

jest.mock('@react-native-async-storage/async-storage', () => {
  const memoria = new Map<string, string>();
  return {
    __esModule: true,
    default: {
      getItem: jest.fn(async (chave: string) => memoria.get(chave) ?? null),
      setItem: jest.fn(async (chave: string, valor: string) => {
        memoria.set(chave, valor);
      }),
      removeItem: jest.fn(async (chave: string) => {
        memoria.delete(chave);
      }),
    },
  };
});

type Modulos = {
  registrar: typeof import('./registrar');
  abrir: typeof import('./abrir');
  notif: typeof import('expo-notifications');
  sessao: typeof import('../api/sessao');
  cliente: typeof import('../api/cliente');
  uuid: typeof import('../api/uuid');
  armazem: typeof import('@react-native-async-storage/async-storage').default;
  rn: typeof import('react-native');
};

// Cada caso carrega módulos novos: o estado de sessão e de permissão mora no módulo.
function carregar(): Modulos {
  let m!: Modulos;
  jest.isolateModules(() => {
    m = {
      registrar: require('./registrar'),
      abrir: require('./abrir'),
      notif: require('expo-notifications'),
      sessao: require('../api/sessao'),
      cliente: require('../api/cliente'),
      uuid: require('../api/uuid'),
      armazem: require('@react-native-async-storage/async-storage').default,
      rn: require('react-native'),
    };
  });
  return m;
}

function android(m: Modulos): void {
  jest.replaceProperty(m.rn.Platform, 'OS', 'android');
}

function permissao(m: Modulos, status: 'granted' | 'denied', podePedir: boolean): void {
  const estado = m.notif.PermissionStatus[status === 'granted' ? 'GRANTED' : 'DENIED'];
  jest.mocked(m.notif.getPermissionsAsync).mockResolvedValue({
    status: estado,
    expires: 'never',
    granted: status === 'granted',
    canAskAgain: podePedir,
  });
  jest.mocked(m.notif.requestPermissionsAsync).mockResolvedValue({
    status: estado,
    expires: 'never',
    granted: status === 'granted',
    canAskAgain: podePedir,
  });
}

function permissaoAceita(m: Modulos): void {
  permissao(m, 'granted', true);
  jest.mocked(m.notif.getDevicePushTokenAsync).mockResolvedValue({ type: 'android', data: 'fcm-1' });
}

function rotasDoBackend(): string[] {
  const texto = readFileSync(join(__dirname, '..', '..', '..', 'backend', 'internal', 'push', 'texto.go'), 'utf8');
  return [...texto.matchAll(/Tipo\w+\s+Tipo\s*=\s*"([a-z_]+)"/g)].map((par) => par[1]);
}

function caminhosDasTelas(): string[] {
  const telas = JSON.parse(readFileSync(join(__dirname, '..', '..', '..', 'sancho-telas.json'), 'utf8')) as {
    telas: Record<string, { rota: string }>;
  };
  return Object.values(telas.telas).map((tela) => tela.rota.split(/[?#]/)[0]);
}

describe('registrar', () => {
  it('registra: permissão aceita envia o token uma vez por sessão', async () => {
    const m = carregar();
    android(m);
    permissaoAceita(m);
    jest.mocked(m.cliente.pedir).mockResolvedValue(undefined);

    expect(await m.registrar.registrarAparelho()).toBe('ativo');
    expect(await m.registrar.registrarAparelho()).toBe('ativo');

    expect(m.cliente.pedir).toHaveBeenCalledTimes(1);
    expect(m.cliente.pedir).toHaveBeenCalledWith('PUT', '/api/dispositivos/id-1', {
      token: 'fcm-1',
      plataforma: 'android',
    });
  });

  it('registra: sessão nova envia de novo, mesmo com o mesmo token', async () => {
    const m = carregar();
    android(m);
    permissaoAceita(m);
    jest.mocked(m.cliente.pedir).mockResolvedValue(undefined);

    await m.registrar.registrarAparelho();
    const ouvinte = jest.mocked(m.sessao.assinarSessao).mock.calls[0][0];
    jest.mocked(m.sessao.lerSessao).mockReturnValue({ estado: 'fora' });
    ouvinte();
    jest.mocked(m.sessao.lerSessao).mockReturnValue({ estado: 'dentro' });
    await m.registrar.registrarAparelho();

    expect(m.cliente.pedir).toHaveBeenCalledTimes(2);
  });

  it('registra: duas chamadas ao mesmo tempo dividem o mesmo pedido', async () => {
    const m = carregar();
    android(m);
    permissaoAceita(m);
    jest.mocked(m.cliente.pedir).mockResolvedValue(undefined);

    const [a, b] = await Promise.all([m.registrar.registrarAparelho(), m.registrar.registrarAparelho()]);

    expect([a, b]).toEqual(['ativo', 'ativo']);
    expect(m.cliente.pedir).toHaveBeenCalledTimes(1);
  });

  it('negado: permissão negada sem poder pedir de novo não abre pedido', async () => {
    const m = carregar();
    android(m);
    permissao(m, 'denied', false);

    expect(await m.registrar.registrarAparelho()).toBe('negado');
    expect(m.notif.requestPermissionsAsync).not.toHaveBeenCalled();
  });

  it('negado: enquanto o Android deixa perguntar, cada toque pergunta', async () => {
    const m = carregar();
    android(m);
    permissao(m, 'denied', true);

    expect(await m.registrar.registrarAparelho()).toBe('negado');
    expect(await m.registrar.registrarAparelho()).toBe('negado');
    expect(m.notif.requestPermissionsAsync).toHaveBeenCalledTimes(2);
  });

  it('canal: o canal Android se chama avisos e vem antes do pedido de permissão', async () => {
    const m = carregar();
    android(m);
    permissaoAceita(m);
    jest.mocked(m.cliente.pedir).mockResolvedValue(undefined);
    permissao(m, 'denied', true);

    await m.registrar.registrarAparelho();

    const canal = jest.mocked(m.notif.setNotificationChannelAsync);
    expect(canal.mock.calls[0][0]).toBe('avisos');
    expect(canal.mock.calls[0][1]).toMatchObject({ importance: m.notif.AndroidImportance.HIGH });
    expect(canal.mock.invocationCallOrder[0]).toBeLessThan(
      jest.mocked(m.notif.getPermissionsAsync).mock.invocationCallOrder[0],
    );
  });

  it('tela bloqueada: o canal esconde o conteúdo na tela bloqueada', async () => {
    const m = carregar();
    android(m);
    permissao(m, 'denied', false);

    await m.registrar.registrarAparelho();

    const [, configuracao] = jest.mocked(m.notif.setNotificationChannelAsync).mock.calls[0];
    expect(configuracao).toMatchObject({
      lockscreenVisibility: m.notif.AndroidNotificationVisibility.PRIVATE,
    });
  });

  it('indisponivel: fora do Android não toca em permissão nem na API', async () => {
    const m = carregar();
    jest.replaceProperty(m.rn.Platform, 'OS', 'ios');
    permissaoAceita(m);

    expect(await m.registrar.registrarAparelho()).toBe('indisponivel');
    expect(m.cliente.pedir).not.toHaveBeenCalled();
    expect(m.notif.getPermissionsAsync).not.toHaveBeenCalled();
  });

  it('indisponivel: sem rede volta indisponivel, e a chamada seguinte tenta de novo', async () => {
    const m = carregar();
    android(m);
    permissaoAceita(m);
    jest.mocked(m.cliente.pedir)
      .mockRejectedValueOnce(new m.cliente.SemRede())
      .mockResolvedValueOnce(undefined);

    expect(await m.registrar.registrarAparelho()).toBe('indisponivel');
    expect(await m.registrar.registrarAparelho()).toBe('ativo');
    expect(m.cliente.pedir).toHaveBeenCalledTimes(2);
  });

  it('indisponivel: token que o FCM não dá volta indisponivel sem lançar', async () => {
    const m = carregar();
    android(m);
    permissao(m, 'granted', true);
    jest.mocked(m.notif.getDevicePushTokenAsync).mockRejectedValue(new Error('sem Play'));

    expect(await m.registrar.registrarAparelho()).toBe('indisponivel');
    expect(m.cliente.pedir).not.toHaveBeenCalled();
  });

  it('409 id_em_uso: gera outro id e tenta uma vez só', async () => {
    const m = carregar();
    android(m);
    permissaoAceita(m);
    jest.mocked(m.uuid.novoId).mockReturnValueOnce('id-1').mockReturnValueOnce('id-2');
    jest.mocked(m.cliente.pedir)
      .mockRejectedValueOnce(new m.cliente.FalhaDaApi(409, 'id_em_uso'))
      .mockResolvedValueOnce(undefined);

    expect(await m.registrar.registrarAparelho()).toBe('ativo');
    expect(m.cliente.pedir).toHaveBeenLastCalledWith('PUT', '/api/dispositivos/id-2', {
      token: 'fcm-1',
      plataforma: 'android',
    });
    expect(m.cliente.pedir).toHaveBeenCalledTimes(2);
  });

  it('sair: desligarAparelho apaga o aparelho no servidor e no FCM', async () => {
    const m = carregar();
    android(m);
    await m.armazem.setItem('lilica.push.aparelho', 'id-1');
    jest.mocked(m.cliente.pedir).mockResolvedValue(undefined);

    await m.registrar.desligarAparelho();

    expect(m.cliente.pedir).toHaveBeenCalledWith('DELETE', '/api/dispositivos/id-1');
    expect(m.notif.unregisterForNotificationsAsync).toHaveBeenCalledTimes(1);
  });

  it('sair: 404 no DELETE conta como desligado', async () => {
    const m = carregar();
    android(m);
    await m.armazem.setItem('lilica.push.aparelho', 'id-1');
    jest.mocked(m.cliente.pedir).mockRejectedValue(new m.cliente.FalhaDaApi(404, 'nao_encontrado'));

    await expect(m.registrar.desligarAparelho()).resolves.toBeUndefined();
    expect(m.notif.unregisterForNotificationsAsync).toHaveBeenCalledTimes(1);
  });

  it('sair: a limpeza de aoSair apaga o token no FCM sem chamar a API', async () => {
    const m = carregar();
    android(m);
    const limpeza = jest.mocked(m.sessao.aoSair).mock.calls[0][0];

    await limpeza();

    expect(m.notif.unregisterForNotificationsAsync).toHaveBeenCalledTimes(1);
    expect(m.cliente.pedir).not.toHaveBeenCalled();
  });

  it('sair: quem entra em seguida espera o FCM apagar o token antigo', async () => {
    const m = pronto();
    const apagar = pendente<void>();
    jest.mocked(m.notif.unregisterForNotificationsAsync).mockReturnValue(apagar.promessa);
    const limpeza = jest.mocked(m.sessao.aoSair).mock.calls[0][0]();

    const registro = m.registrar.registrarAparelho();
    await assentar();
    expect(m.notif.getDevicePushTokenAsync).not.toHaveBeenCalled();

    apagar.resolver();
    await limpeza;
    await expect(registro).resolves.toBe('ativo');
  });

  it('sair: limpeza que não termina volta indisponivel no prazo, e nunca ativo', async () => {
    jest.useFakeTimers();
    try {
      const m = pronto();
      jest.mocked(m.notif.unregisterForNotificationsAsync).mockReturnValue(new Promise(() => undefined));
      void jest.mocked(m.sessao.aoSair).mock.calls[0][0]();
      const registro = m.registrar.registrarAparelho();
      await jest.advanceTimersByTimeAsync(10_000);
      await expect(registro).resolves.toBe('indisponivel');
      expect(m.cliente.pedir).not.toHaveBeenCalled();
    } finally {
      jest.useRealTimers();
    }
  });

  it('desligar: falha do FCM não sobe, e registrar de novo envia outra vez', async () => {
    const m = pronto();
    await m.registrar.registrarAparelho();
    jest.mocked(m.notif.unregisterForNotificationsAsync).mockRejectedValue(new Error('sem firebase'));

    await expect(m.registrar.desligarAparelho()).resolves.toBeUndefined();
    await expect(m.registrar.registrarAparelho()).resolves.toBe('ativo');

    expect(metodos(m)).toEqual(['PUT', 'DELETE', 'PUT']);
  });

  it('desligar: registro em curso não regrava o aparelho depois do DELETE', async () => {
    const m = pronto();
    const token = pendente<{ type: 'android'; data: string }>();
    jest.mocked(m.notif.getDevicePushTokenAsync).mockReturnValue(token.promessa);
    const registro = m.registrar.registrarAparelho();
    await assentar();
    const desligar = m.registrar.desligarAparelho();
    token.resolver({ type: 'android', data: 'fcm-1' });

    await expect(registro).resolves.toBe('indisponivel');
    await desligar;
    expect(metodos(m)).not.toContain('PUT');
  });

  it('desligar: PUT já no ar termina antes do DELETE', async () => {
    const m = pronto();
    const put = pendente<undefined>();
    jest.mocked(m.cliente.pedir).mockReturnValueOnce(put.promessa);
    const registro = m.registrar.registrarAparelho();
    await assentar();
    const desligar = m.registrar.desligarAparelho();
    await assentar();
    expect(metodos(m)).toEqual(['PUT']);

    put.resolver(undefined);
    await Promise.all([registro, desligar]);
    expect(metodos(m)).toEqual(['PUT', 'DELETE']);
  });

  it('token novo durante a sessão vai para o servidor, e o mesmo token não repete', async () => {
    const m = pronto();
    await m.registrar.registrarAparelho();
    const ouvinte = jest.mocked(m.notif.addPushTokenListener).mock.calls[0][0];

    ouvinte({ type: 'android', data: 'fcm-1' });
    await assentar();
    expect(metodos(m)).toEqual(['PUT']);

    ouvinte({ type: 'android', data: 'fcm-2' });
    await assentar();
    expect(m.cliente.pedir).toHaveBeenLastCalledWith('PUT', '/api/dispositivos/id-1', {
      token: 'fcm-2',
      plataforma: 'android',
    });
  });

  it('token novo no ar: desligar espera o PUT dele, e um terceiro token não se perde', async () => {
    const m = pronto();
    await m.registrar.registrarAparelho();
    const ouvinte = jest.mocked(m.notif.addPushTokenListener).mock.calls[0][0];
    const put = pendente<undefined>();
    jest.mocked(m.cliente.pedir).mockReturnValueOnce(put.promessa);
    ouvinte({ type: 'android', data: 'fcm-2' });
    ouvinte({ type: 'android', data: 'fcm-3' });
    await assentar();
    expect(metodos(m)).toEqual(['PUT', 'PUT']);
    put.resolver(undefined);
    await assentar();
    expect(m.cliente.pedir).toHaveBeenLastCalledWith('PUT', '/api/dispositivos/id-1', {
      token: 'fcm-3',
      plataforma: 'android',
    });

    const outro = pendente<undefined>();
    jest.mocked(m.cliente.pedir).mockReturnValueOnce(outro.promessa);
    ouvinte({ type: 'android', data: 'fcm-4' });
    await assentar();
    const desligar = m.registrar.desligarAparelho();
    await assentar();
    expect(metodos(m)).not.toContain('DELETE');
    outro.resolver(undefined);
    await desligar;
    expect(metodos(m).at(-1)).toBe('DELETE');
  });

  it('desligar: registro que nunca responde não segura o DELETE além do prazo', async () => {
    jest.useFakeTimers();
    try {
      const m = pronto();
      jest.mocked(m.notif.getDevicePushTokenAsync).mockReturnValue(new Promise(() => undefined));
      await m.armazem.setItem('lilica.push.aparelho', 'id-1');
      void m.registrar.registrarAparelho();
      await jest.advanceTimersByTimeAsync(0);
      const desligar = m.registrar.desligarAparelho();
      await jest.advanceTimersByTimeAsync(20_000);
      await desligar;
      expect(metodos(m)).toEqual(['DELETE']);
    } finally {
      jest.useRealTimers();
    }
  });

  it('desligar: registro pedido durante o DELETE espera por ele', async () => {
    const m = pronto();
    await m.registrar.registrarAparelho();
    const apagar = pendente<undefined>();
    const noFcm = pendente<void>();
    jest.mocked(m.cliente.pedir).mockReturnValueOnce(apagar.promessa);
    jest.mocked(m.notif.unregisterForNotificationsAsync).mockReturnValue(noFcm.promessa);
    const desligar = m.registrar.desligarAparelho();
    const registro = m.registrar.registrarAparelho();
    await assentar();
    expect(metodos(m)).toEqual(['PUT', 'DELETE']);

    apagar.resolver(undefined);
    await desligar;
    await assentar();
    // O DELETE terminou, mas o FCM ainda apaga o token antigo.
    expect(metodos(m)).toEqual(['PUT', 'DELETE']);
    noFcm.resolver();
    await expect(registro).resolves.toBe('ativo');
    expect(metodos(m)).toEqual(['PUT', 'DELETE', 'PUT']);
  });

  it('manter: sessão nova com permissão já dada registra sem perguntar', async () => {
    const m = pronto();
    entrar(m, 'ana');
    m.registrar.manterRegistro();
    await assentar();
    expect(metodos(m)).toEqual(['PUT']);
    expect(m.notif.requestPermissionsAsync).not.toHaveBeenCalled();
  });

  it('manter: sem permissão não pergunta nem registra', async () => {
    const m = pronto();
    entrar(m, 'ana');
    permissao(m, 'denied', true);
    m.registrar.manterRegistro();
    await assentar();
    expect(m.notif.requestPermissionsAsync).not.toHaveBeenCalled();
    expect(m.cliente.pedir).not.toHaveBeenCalled();
  });

  it('manter: respeita quem desligou, e vale para outra pessoa no mesmo aparelho', async () => {
    const m = pronto();
    entrar(m, 'ana');
    await m.registrar.registrarAparelho();
    await m.registrar.desligarAparelho();
    jest.mocked(m.cliente.pedir).mockClear();

    m.registrar.manterRegistro()();
    await assentar();
    expect(m.cliente.pedir).not.toHaveBeenCalled();

    entrar(m, 'bia');
    m.registrar.manterRegistro();
    await assentar();
    expect(metodos(m)).toEqual(['PUT']);
  });

  it('retomar: não pergunta e respeita quem desligou', async () => {
    const m = pronto();
    entrar(m, 'ana');
    await m.registrar.registrarAparelho();
    await m.registrar.desligarAparelho();
    jest.mocked(m.cliente.pedir).mockClear();
    await m.registrar.retomarRegistro();
    expect(m.cliente.pedir).not.toHaveBeenCalled();
    await sair(m);
    entrar(m, 'bia');
    await m.registrar.retomarRegistro();
    expect(metodos(m)).toEqual(['PUT']);
    expect(m.notif.requestPermissionsAsync).not.toHaveBeenCalled();
  });

  it('situação: DELETE que falhou não passa para outra pessoa, nem para outra sessão da mesma', async () => {
    const m = pronto();
    entrar(m, 'ana');
    await m.registrar.registrarAparelho();
    jest.mocked(m.cliente.pedir).mockRejectedValueOnce(new Error('rede'));
    await expect(m.registrar.desligarAparelho()).rejects.toThrow('rede');
    expect(await m.registrar.situacaoDosAvisos()).toBe('ativo');
    await sair(m);
    entrar(m, 'bia');
    expect(await m.registrar.situacaoDosAvisos()).toBe('pendente');

    await m.registrar.registrarAparelho();
    let falhar: (erro: Error) => void = () => undefined;
    jest.mocked(m.cliente.pedir).mockReturnValueOnce(new Promise((_, erro) => (falhar = erro)));
    const desligamento = m.registrar.desligarAparelho();
    await assentar();
    await sair(m);
    entrar(m, 'bia');
    falhar(new Error('rede'));
    await expect(desligamento).rejects.toThrow('rede');
    expect(await m.registrar.situacaoDosAvisos()).toBe('pendente');
  });

  it('manter: a escolha de uma pessoa não apaga a de outra no mesmo aparelho', async () => {
    const m = pronto();
    entrar(m, 'ana');
    await m.registrar.desligarAparelho();
    entrar(m, 'bia');
    await m.registrar.desligarAparelho();
    jest.mocked(m.cliente.pedir).mockClear();

    entrar(m, 'ana');
    m.registrar.manterRegistro();
    await assentar();
    expect(m.cliente.pedir).not.toHaveBeenCalled();
  });

  it('permissão retirada no sistema: a tela recebe negado, mesmo com o token já enviado', async () => {
    const m = pronto();
    entrar(m, 'ana');
    m.registrar.manterRegistro();
    await assentar();
    permissao(m, 'denied', false);
    await expect(m.registrar.registrarAparelho()).resolves.toBe('negado');
  });

  it('manter: falha de rede tenta de novo em um minuto, e para quando dá certo', async () => {
    jest.useFakeTimers();
    try {
      const m = pronto();
      entrar(m, 'ana');
      jest.mocked(m.cliente.pedir).mockRejectedValueOnce(new m.cliente.SemRede());
      const parar = m.registrar.manterRegistro();
      await jest.advanceTimersByTimeAsync(59_000);
      expect(metodos(m)).toEqual(['PUT']);
      await jest.advanceTimersByTimeAsync(1_000);
      expect(metodos(m)).toEqual(['PUT', 'PUT']);
      await jest.advanceTimersByTimeAsync(300_000);
      expect(metodos(m)).toEqual(['PUT', 'PUT']);
      parar();
    } finally {
      jest.useRealTimers();
    }
  });

  it('manter: ativar pela tela sem rede também tenta de novo em um minuto', async () => {
    jest.useFakeTimers();
    try {
      const m = pronto();
      entrar(m, 'ana');
      permissao(m, 'denied', true);
      const parar = m.registrar.manterRegistro();
      await jest.advanceTimersByTimeAsync(0);
      permissaoAceita(m);
      jest.mocked(m.cliente.pedir).mockRejectedValueOnce(new m.cliente.SemRede());
      expect(await m.registrar.registrarAparelho()).toBe('indisponivel');
      await jest.advanceTimersByTimeAsync(60_000);
      expect(metodos(m)).toEqual(['PUT', 'PUT']);
      expect(await m.registrar.situacaoDosAvisos()).toBe('ativo');
      parar();
    } finally {
      jest.useRealTimers();
    }
  });

  it('token que nunca chega: desiste no prazo, e a tela não fica presa', async () => {
    jest.useFakeTimers();
    try {
      const m = pronto();
      entrar(m, 'ana');
      jest.mocked(m.notif.getDevicePushTokenAsync).mockReturnValue(new Promise(() => undefined));
      const fim = jest.fn();
      void m.registrar.retomarRegistro().then(fim);
      await jest.advanceTimersByTimeAsync(20_000);
      expect(fim).toHaveBeenCalled();
      expect(await m.registrar.situacaoDosAvisos()).toBe('pendente');
      expect(m.cliente.pedir).not.toHaveBeenCalled();
    } finally {
      jest.useRealTimers();
    }
  });

  it('manter: depois de parar, a falha que estava no ar não agenda outra tentativa', async () => {
    jest.useFakeTimers();
    try {
      const m = pronto();
      entrar(m, 'ana');
      jest.mocked(m.cliente.pedir).mockRejectedValue(new m.cliente.SemRede());
      m.registrar.manterRegistro()();
      await jest.advanceTimersByTimeAsync(300_000);
      expect(metodos(m)).toEqual(['PUT']);
    } finally {
      jest.useRealTimers();
    }
  });

  it('manter: permissão dada pelas configurações vale quando o app volta à tela', async () => {
    const m = pronto();
    entrar(m, 'ana');
    permissao(m, 'denied', false);
    const ouvir = jest.spyOn(m.rn.AppState, 'addEventListener');
    m.registrar.manterRegistro();
    await assentar();
    expect(m.cliente.pedir).not.toHaveBeenCalled();

    permissaoAceita(m);
    ouvir.mock.lastCall?.[1]('active');
    await assentar();
    expect(metodos(m)).toEqual(['PUT']);
  });

  it('manter: desligar durante a leitura inicial não deixa PUT depois do DELETE', async () => {
    const m = pronto();
    entrar(m, 'ana');
    await m.armazem.setItem('lilica.push.aparelho', 'id-1');
    const leitura = pendente<Awaited<ReturnType<typeof m.notif.getPermissionsAsync>>>();
    jest.mocked(m.notif.getPermissionsAsync).mockReturnValueOnce(leitura.promessa);
    const parar = m.registrar.manterRegistro();
    await assentar();
    await m.registrar.desligarAparelho();
    leitura.resolver({ status: 'granted', granted: true, canAskAgain: true, expires: 'never' } as never);
    await assentar();
    expect(metodos(m)).toEqual(['DELETE']);
    parar();
  });

  it('desligar: a escolha já está gravada quando o DELETE sai, e se desfaz se ele falha', async () => {
    const m = pronto();
    entrar(m, 'ana');
    await m.registrar.registrarAparelho();
    let noDelete: string | null = null;
    jest.mocked(m.cliente.pedir).mockImplementationOnce(async () => {
      noDelete = await m.armazem.getItem('lilica.push.desligado.ana');
      throw new m.cliente.SemRede();
    });
    await expect(m.registrar.desligarAparelho()).rejects.toBeInstanceOf(m.cliente.SemRede);
    expect(noDelete).toBe('1');
    expect(await m.armazem.getItem('lilica.push.desligado.ana')).toBeNull();
  });

  it('desligar: espera um PUT de até 15 s, e não regrava com id novo depois', async () => {
    jest.useFakeTimers();
    try {
      const m = pronto();
      jest.mocked(m.cliente.pedir).mockImplementationOnce(
        () =>
          new Promise((_, falhar) => {
            setTimeout(() => falhar(new m.cliente.FalhaDaApi(409, 'id_em_uso')), 14_000);
          }),
      );
      void m.registrar.registrarAparelho();
      await jest.advanceTimersByTimeAsync(0);
      const desligar = m.registrar.desligarAparelho();
      await jest.advanceTimersByTimeAsync(13_000);
      expect(metodos(m)).toEqual(['PUT']);
      await jest.advanceTimersByTimeAsync(1_000);
      await desligar;
      expect(metodos(m)).toEqual(['PUT', 'DELETE']);
    } finally {
      jest.useRealTimers();
    }
  });

  it('token novo: a troca presa da sessão anterior não segura a da sessão atual', async () => {
    const m = pronto();
    const { avisar } = assinaturaReal(m);
    entrar(m, 'ana');
    await m.registrar.registrarAparelho();
    const ouvinte = jest.mocked(m.notif.addPushTokenListener).mock.calls[0][0];
    jest.mocked(m.cliente.pedir).mockReturnValueOnce(new Promise(() => undefined));
    ouvinte({ type: 'android', data: 'fcm-2' });
    await assentar();

    jest.mocked(m.sessao.lerSessao).mockReturnValue({ estado: 'fora' });
    avisar();
    entrar(m, 'bia');
    await m.registrar.registrarAparelho();
    ouvinte({ type: 'android', data: 'fcm-3' });
    await assentar();
    expect(m.cliente.pedir).toHaveBeenLastCalledWith('PUT', '/api/dispositivos/id-1', {
      token: 'fcm-3',
      plataforma: 'android',
    });
  });

  it('ligar: se a escolha antiga não sai do aparelho, a tela não diz ativo', async () => {
    const m = pronto();
    entrar(m, 'ana');
    jest.mocked(m.armazem.removeItem).mockRejectedValueOnce(new Error('disco cheio'));
    await expect(m.registrar.registrarAparelho()).resolves.toBe('indisponivel');
  });

  it('ligar: desligar logo em seguida vence, mesmo com a escolha antiga ainda saindo', async () => {
    const m = pronto();
    entrar(m, 'ana');
    await m.armazem.setItem('lilica.push.aparelho', 'id-1');
    const saindo = pendente<void>();
    jest.mocked(m.armazem.removeItem).mockReturnValueOnce(saindo.promessa);
    const registro = m.registrar.registrarAparelho();
    const desligar = m.registrar.desligarAparelho();
    await assentar();
    saindo.resolver();
    await desligar;
    await expect(registro).resolves.toBe('indisponivel');
    expect(metodos(m)).toEqual(['DELETE']);
  });

  it('desligar: quem já tinha desligado continua desligado se a segunda vez falha', async () => {
    const m = pronto();
    entrar(m, 'ana');
    await m.registrar.registrarAparelho();
    await m.registrar.desligarAparelho();
    jest.mocked(m.cliente.pedir).mockRejectedValueOnce(new m.cliente.SemRede());
    await expect(m.registrar.desligarAparelho()).rejects.toBeInstanceOf(m.cliente.SemRede);
    expect(await m.armazem.getItem('lilica.push.desligado.ana')).toBe('1');
  });

  it.each(['troca de token', 'desligar'])('manter: falha em %s tenta de novo em um minuto', async (caso) => {
    jest.useFakeTimers();
    try {
      const m = pronto();
      entrar(m, 'ana');
      const parar = m.registrar.manterRegistro();
      await jest.advanceTimersByTimeAsync(0);
      jest.mocked(m.cliente.pedir).mockClear();
      jest.mocked(m.cliente.pedir).mockRejectedValueOnce(new m.cliente.SemRede());
      if (caso === 'desligar') await m.registrar.desligarAparelho().catch(() => undefined);
      else jest.mocked(m.notif.addPushTokenListener).mock.calls[0][0]({ type: 'android', data: 'fcm-2' });
      await jest.advanceTimersByTimeAsync(60_000);
      expect(metodos(m)).toEqual([caso === 'desligar' ? 'DELETE' : 'PUT', 'PUT']);
      parar();
    } finally {
      jest.useRealTimers();
    }
  });

  it('manter: ligar de novo pela tela apaga a escolha de desligar', async () => {
    const m = pronto();
    entrar(m, 'ana');
    await m.registrar.desligarAparelho();
    await m.registrar.registrarAparelho();
    expect(await m.armazem.getItem('lilica.push.desligado.ana')).toBeNull();
  });

  it('token novo que não chegou ao servidor volta a ser enviado no próximo registro', async () => {
    const m = pronto();
    await m.registrar.registrarAparelho();
    jest.mocked(m.cliente.pedir).mockRejectedValueOnce(new m.cliente.SemRede());
    jest.mocked(m.notif.addPushTokenListener).mock.calls[0][0]({ type: 'android', data: 'fcm-2' });
    await assentar();

    await m.registrar.registrarAparelho();
    expect(metodos(m)).toEqual(['PUT', 'PUT', 'PUT']);
  });
});

describe('toque', () => {
  it('toque: todo tipo do backend tem uma tela de destino que existe no sancho-telas', () => {
    const m = carregar();
    const tipos = rotasDoBackend();
    const caminhos = caminhosDasTelas();

    expect(tipos).toHaveLength(12);
    for (const tipo of tipos) {
      const rota = m.abrir.ROTAS_DO_AVISO.get(tipo);
      expect(rota).toBeDefined();
      expect(caminhos).toContain((rota ?? '').split(/[?#]/)[0]);
    }
  });

  it('toque: tipo desconhecido leva a Hoje', () => {
    const m = carregar();
    expect(m.abrir.rotaDoAviso('tipo_novo')).toBe('/');
  });

  it('toque: fora do Android não faz nada, porque na web o pacote lança erro', () => {
    const m = carregar();
    jest.replaceProperty(m.rn.Platform, 'OS', 'web');
    jest.mocked(m.notif.getLastNotificationResponse).mockImplementation(() => {
      throw new Error('indisponível na web');
    });
    const navegar = jest.fn();
    expect(() => m.abrir.ligarToqueDoAviso(navegar)()).not.toThrow();
    expect(m.notif.addNotificationResponseReceivedListener).not.toHaveBeenCalled();
  });

  it('toque: o toque que abriu o app fechado leva à tela do aviso', () => {
    const m = carregar();
    android(m);
    const navegar = jest.fn();
    jest.mocked(m.notif.getLastNotificationResponse).mockReturnValue(resposta('reposicao_parada'));

    m.abrir.ligarToqueDoAviso(navegar);

    expect(navegar).toHaveBeenCalledTimes(1);
    expect(navegar).toHaveBeenCalledWith('/reposicoes');
  });

  it('toque: o mesmo aviso não abre a tela duas vezes', () => {
    const m = carregar();
    android(m);
    const navegar = jest.fn();
    const aviso = resposta('dose_conflito');
    jest.mocked(m.notif.getLastNotificationResponse).mockReturnValue(aviso);
    m.abrir.ligarToqueDoAviso(navegar);
    const ouvinte = jest.mocked(m.notif.addNotificationResponseReceivedListener).mock.calls[0][0];

    ouvinte(aviso);

    expect(navegar).toHaveBeenCalledTimes(1);
  });

  it('toque: sem sessão dentro, espera e só navega quando ela chega', () => {
    const m = carregar();
    android(m);
    const navegar = jest.fn();
    jest.mocked(m.sessao.lerSessao).mockReturnValue({ estado: 'carregando' });
    jest.mocked(m.notif.getLastNotificationResponse).mockReturnValue(resposta('lembrete_dose'));

    m.abrir.ligarToqueDoAviso(navegar);
    expect(navegar).not.toHaveBeenCalled();

    jest.mocked(m.sessao.lerSessao).mockReturnValue({ estado: 'dentro' });
    jest.mocked(m.sessao.assinarSessao).mock.calls[0][0]();

    expect(navegar).toHaveBeenCalledWith('/');
  });

  it.each(['fora', 'desligado'])('toque: em espera é descartado quando fica %s', (caso) => {
    const m = carregar();
    android(m);
    const navegar = jest.fn();
    jest.mocked(m.sessao.lerSessao).mockReturnValue({ estado: 'carregando' });
    jest.mocked(m.notif.getLastNotificationResponse).mockReturnValue(resposta('lembrete_dose'));
    const { ouvintes, avisar } = assinaturaReal(m);
    const desligar = m.abrir.ligarToqueDoAviso(navegar);
    expect(ouvintes.size).toBe(1);

    if (caso === 'desligado') desligar();
    jest.mocked(m.sessao.lerSessao).mockReturnValue({ estado: 'fora' });
    if (caso === 'fora') avisar();
    jest.mocked(m.sessao.lerSessao).mockReturnValue({ estado: 'dentro' });
    avisar();

    expect(navegar).not.toHaveBeenCalled();
  });

  it('toque: religar com a sessão ainda carregando não perde o toque', () => {
    const m = carregar();
    android(m);
    const navegar = jest.fn();
    jest.mocked(m.sessao.lerSessao).mockReturnValue({ estado: 'carregando' });
    jest.mocked(m.notif.getLastNotificationResponse).mockReturnValue(resposta('lembrete_dose'));
    const { avisar } = assinaturaReal(m);
    m.abrir.ligarToqueDoAviso(navegar)();
    m.abrir.ligarToqueDoAviso(navegar);

    jest.mocked(m.sessao.lerSessao).mockReturnValue({ estado: 'dentro' });
    avisar();

    expect(navegar).toHaveBeenCalledTimes(1);
  });

  it('toque: resposta sem identificador não é aviso', () => {
    const m = carregar();
    android(m);
    const navegar = jest.fn();
    const semId = resposta('lembrete_dose');
    Object.assign(semId.notification.request, { identifier: null });
    jest.mocked(m.notif.getLastNotificationResponse).mockReturnValue(semId);

    m.abrir.ligarToqueDoAviso(navegar);

    expect(navegar).not.toHaveBeenCalled();
  });
});

function pronto(): Modulos {
  const m = carregar();
  android(m);
  permissaoAceita(m);
  jest.mocked(m.cliente.pedir).mockResolvedValue(undefined);
  return m;
}

function entrar(m: Modulos, id: string): void {
  const eu = { usuario: { id, nome: '', telefone: '' }, termo_aceito_em: null, pacientes: [] };
  jest.mocked(m.sessao.lerSessao).mockReturnValue({ estado: 'dentro', eu });
}

const sair = (m: Modulos) => jest.mocked(m.sessao.aoSair).mock.calls[0][0]();

// Como a sessão real: quem cancela a assinatura não é mais chamado.
function assinaturaReal(m: Modulos): { ouvintes: Set<() => void>; avisar: () => void } {
  const ouvintes = new Set<() => void>();
  jest.mocked(m.sessao.assinarSessao).mockImplementation((ouvinte) => {
    ouvintes.add(ouvinte);
    return () => void ouvintes.delete(ouvinte);
  });
  return { ouvintes, avisar: () => [...ouvintes].forEach((ouvinte) => ouvinte()) };
}

function pendente<T>(): { promessa: Promise<T>; resolver: (valor: T) => void } {
  let resolver!: (valor: T) => void;
  const promessa = new Promise<T>((r) => {
    resolver = r;
  });
  return { promessa, resolver };
}

const assentar = () => new Promise<void>((pronto) => setImmediate(pronto));
const metodos = (m: Modulos) => jest.mocked(m.cliente.pedir).mock.calls.map(([metodo]) => metodo);

function resposta(tipo: string) {
  return {
    actionIdentifier: 'expo.modules.notifications.actions.DEFAULT',
    notification: {
      request: {
        identifier: `aviso-${tipo}`,
        content: { data: { tipo } },
      },
    },
  } as unknown as import('expo-notifications').NotificationResponse;
}
