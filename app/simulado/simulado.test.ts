/** @jest-environment node */
import Ajv2020, { ValidateFunction } from 'ajv/dist/2020';
import { ChildProcess, spawn } from 'child_process';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'fs';
import { request } from 'http';
import { tmpdir } from 'os';
import { join } from 'path';
import { parse } from 'yaml';

// O teste executa os programas de verdade, numa cópia com um `dist` de mentira.

const APP = join(__dirname, '..');
const RAIZ = join(APP, '..');
const PACIENTE = '99999999-9999-4999-8999-999999999999';
const INSULINA = '11111111-1111-4111-8111-111111111111';
const MEIO_DIA = '2026-12-22T15:30:00Z';
const CENARIOS = ['', 'vazio', 'conflito'];

type Json = any;
interface Resposta {
  status: number;
  cabecalhos: Record<string, string | string[] | undefined>;
  texto: string;
  corpo: Json;
}
interface Operacao {
  metodo: string;
  modelo: string;
  definicao: Json;
}

const contrato: Json = parse(readFileSync(join(RAIZ, 'docs/api/openapi.yaml'), 'utf8'));

const operacoes: Operacao[] = Object.entries<Json>(contrato.paths).flatMap(([modelo, metodos]) =>
  Object.entries<Json>(metodos)
    .filter(([metodo]) => metodo !== 'parameters')
    .map(([metodo, definicao]) => ({ metodo: metodo.toUpperCase(), modelo, definicao })),
);
const leituras = operacoes.filter((operacao) => operacao.metodo === 'GET');

const resolver = (no: Json): Json =>
  no.$ref
    ? no.$ref
        .slice(2)
        .split('/')
        .reduce((atual: Json, parte: string) => atual[parte], contrato)
    : no;

/** O contrato aceita campo a mais na resposta. O simulado não pode inventar nenhum. */
function criarValidador(): (esquema: Json) => ValidateFunction {
  const schemas = structuredClone(contrato.components.schemas);
  for (const [nome, esquema] of Object.entries<Json>(schemas)) {
    if (esquema.properties && nome !== 'Remedio') esquema.additionalProperties ??= false;
  }
  schemas.FichaDoRemedio.unevaluatedProperties = false;
  const ajv = new Ajv2020({
    strict: false,
    allErrors: true,
    formats: {
      uuid: /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
      uri: (texto: string) => URL.canParse(texto),
      date: /^\d{4}-(0\d|1[0-2])-([0-2]\d|3[01])$/,
      'date-time': (texto: string) => !Number.isNaN(Date.parse(texto)),
    },
  });
  return (esquema) => ajv.compile({ ...esquema, components: { schemas } });
}
const validador = criarValidador();
const compilados = new Map<Json, ValidateFunction>();

function conferirContrato({ metodo, modelo, definicao }: Operacao, resposta: Resposta) {
  const onde = `${metodo} ${modelo}`;
  const declarada = definicao.responses[resposta.status];
  expect([onde, resposta.status, declarada !== undefined]).toEqual([onde, resposta.status, true]);
  const esquema = resolver(declarada).content?.['application/json'].schema;
  if (!esquema) {
    expect([onde, resposta.texto]).toEqual([onde, '']);
    return;
  }
  if (!compilados.has(esquema)) compilados.set(esquema, validador(esquema));
  const validar = compilados.get(esquema)!;
  validar(resposta.corpo);
  expect([onde, validar.errors ?? []]).toEqual([onde, []]);
}

type Troca = [descricao: string, corpo: Json, campo: string];

/** Trocas que tiram o corpo do contrato: chave a mais, exigido ausente e valor fora do enum. */
function estragar(esquema: Json, corpo: Json): Troca[] {
  const { oneOf, properties = {}, required = [] } = resolver(esquema);
  if (oneOf) {
    const forma = oneOf.find((opcao: Json) => validador(opcao)(corpo));
    return estragar(forma, corpo);
  }
  const trocas: Troca[] = [['chave a mais', { ...corpo, inventada: 1 }, 'inventada']];
  for (const campo of required) {
    const { [campo]: _fora, ...resto } = corpo;
    trocas.push([`sem ${campo}`, resto, campo]);
  }
  for (const [campo, regra] of Object.entries<Json>(properties)) {
    const forma = resolver(regra);
    if (forma.enum) trocas.push([`${campo} fora do enum`, { ...corpo, [campo]: 'x' }, campo]);
    if (forma.items && resolver(forma.items).enum) {
      trocas.push([`item de ${campo} fora do enum`, { ...corpo, [campo]: ['x'] }, campo]);
    }
    if (campo === 'dados') {
      for (const [nome, dados, interno] of estragar(regra, corpo.dados)) {
        trocas.push([`dados: ${nome}`, { ...corpo, dados }, interno]);
      }
    }
  }
  return trocas;
}

function exemplosDe(conteudo: Json): [string, Json][] {
  if (!conteudo) return [['', undefined]];
  if (!conteudo.examples) return [['', conteudo.example]];
  return Object.entries<Json>(conteudo.examples).map(([nome, { value }]) => [nome, value]);
}

// --- programas ---------------------------------------------------------------------

let pasta: string;
let copia: string;
const filhos: ChildProcess[] = [];

function criarCopia(nome: string): string {
  const destino = join(pasta, nome, 'app');
  mkdirSync(join(destino, 'simulado'), { recursive: true });
  for (const arquivo of ['servidor.mjs', 'corpos.mjs', 'dados.mjs', 'atualizar.mjs']) {
    const origem = join(APP, 'simulado', arquivo);
    if (!existsSync(origem)) throw new Error(`Cannot find module ${origem}`);
    copyFileSync(origem, join(destino, 'simulado', arquivo));
  }
  copyFileSync(join(APP, 'nginx.conf'), join(destino, 'nginx.conf'));
  return destino;
}

function executar(programa: string, env: Record<string, string> = {}) {
  const filho = spawn(process.execPath, [programa], { env: { ...process.env, ...env } });
  filhos.push(filho);
  let saida = '';
  filho.stdout.on('data', (parte) => (saida += parte));
  filho.stderr.on('data', (parte) => (saida += parte));
  const fim = new Promise<{ codigo: number | null; saida: string }>((pronto) =>
    filho.on('close', (codigo) => pronto({ codigo, saida })),
  );
  return { filho, fim, ler: () => saida };
}

async function subir(agora = MEIO_DIA): Promise<number> {
  const processo = executar(join(copia, 'simulado', 'servidor.mjs'), {
    SIMULADO_PORTA: '0',
    SIMULADO_AGORA: agora,
  });
  return new Promise((pronto, falhou) => {
    processo.filho.stdout.on('data', () => {
      const porta = /127\.0\.0\.1:(\d+)/.exec(processo.ler());
      if (porta) pronto(Number(porta[1]));
    });
    void processo.fim.then(({ saida }) => falhou(new Error(saida)));
  });
}

function pedir(
  porta: number,
  metodo: string,
  caminho: string,
  { cenario = '', corpo }: { cenario?: string; corpo?: Json } = {},
): Promise<Resposta> {
  const tela = `http://127.0.0.1:${porta}/${cenario && `?cenario=${cenario}`}`;
  return new Promise((pronto, falhou) => {
    const pedido = request(
      { host: '127.0.0.1', port: porta, method: metodo, path: caminho, headers: { Referer: tela } },
      (resposta) => {
        let texto = '';
        resposta.setEncoding('utf8');
        resposta.on('data', (parte) => (texto += parte));
        resposta.on('end', () => {
          const json = String(resposta.headers['content-type']).startsWith('application/json');
          pronto({
            status: resposta.statusCode!,
            cabecalhos: resposta.headers,
            texto,
            corpo: json ? JSON.parse(texto) : undefined,
          });
        });
      },
    );
    pedido.on('error', falhou);
    pedido.end(corpo === undefined ? undefined : JSON.stringify(corpo));
  });
}

const doPaciente = (resto = '') => `/api/pacientes/${PACIENTE}${resto}`;

async function ler(porta: number, resto: string, cenario = ''): Promise<Json> {
  const resposta = await pedir(porta, 'GET', doPaciente(resto), { cenario });
  expect([resto, resposta.status]).toEqual([resto, 200]);
  return resposta.corpo;
}

function preencher(modelo: string, ids: Record<string, string> = {}): string {
  const todos: Record<string, string> = { paciente: PACIENTE, remedio: INSULINA, ...ids };
  const caminho = modelo.replace(/\{(\w+)\}/g, (_, nome) => todos[nome] ?? INSULINA);
  return modelo === '/api/catalogo' ? `${caminho}?q=losart` : caminho;
}

beforeAll(() => {
  pasta = realpathSync(mkdtempSync(join(tmpdir(), 'lilica-simulado-')));
  copia = criarCopia('servidor');
  mkdirSync(join(copia, 'dist', '_expo'), { recursive: true });
  writeFileSync(join(copia, 'dist', 'index.html'), '<title>inicio</title>');
  writeFileSync(join(copia, 'dist', '_expo', 'app.js'), 'void 0;');
  symlinkSync(join(copia, 'nginx.conf'), join(copia, 'dist', 'fora.txt'));
});

afterEach(() => {
  for (const filho of filhos.splice(0)) filho.kill('SIGKILL');
});

afterAll(() => rmSync(pasta, { recursive: true, force: true }));

// --- casos ----------------------------------------------------------------------------

test('segue o contrato: leitura em cada cenário', async () => {
  const porta = await subir();
  for (const cenario of CENARIOS) {
    const { itens } = await ler(porta, '/remedios', cenario);
    for (const operacao of leituras) {
      const precisa = operacao.modelo.includes('{remedio}');
      const alvos = precisa ? itens.map((item: Json) => item.id) : [INSULINA];
      for (const remedio of alvos) {
        const caminho = preencher(operacao.modelo, { remedio });
        conferirContrato(operacao, await pedir(porta, 'GET', caminho, { cenario }));
      }
    }
  }
});

// Entrar e o convite só mostram o formulário para quem está sem conta aberta.
test('sem sessão: o Eu responde 401, e o convite continua valendo', async () => {
  const porta = await subir();
  const eu = await pedir(porta, 'GET', '/api/eu', { cenario: 'fora' });
  expect([eu.status, eu.corpo.codigo]).toEqual([401, 'nao_autenticado']);
  const convite = await pedir(porta, 'POST', '/api/convites/consultar', { cenario: 'fora', corpo: { codigo: 'codigo-valido' } });
  expect(convite.status).toBe(200);
  expect((await pedir(porta, 'GET', '/api/eu')).status).toBe(200);
  // O convite limpa a URL dele, e o cenário sai do Referer: a página deixa um cookie.
  const pagina = await pedir(porta, 'GET', '/convite?cenario=fora');
  expect(String(pagina.cabecalhos['set-cookie'])).toContain('simulado_fora=1');
  expect(String((await pedir(porta, 'GET', '/convite')).cabecalhos['set-cookie'])).toContain('Max-Age=0');
});

test('segue o contrato: escrita com os exemplos do contrato', async () => {
  const porta = await subir();
  const cenario = 'conflito';
  const { itens } = await ler(porta, '/registros', cenario);
  const reposicoes = (await ler(porta, '/reposicoes', cenario)).itens;
  const equipe = await ler(porta, '/equipe', cenario);
  const { prescricoes } = await ler(porta, `/remedios/${INSULINA}`, cenario);
  const emConflito = itens.find((item: Json) => item.conflito?.resolucao === null).id;
  const ids = {
    reposicao: reposicoes[0].id,
    usuario: equipe.membros[1].usuario_id,
    prescricao: prescricoes.find((item: Json) => item.tem_anterior).id,
    registro: emConflito,
  };
  const codigos: Record<string, string> = {
    entrada: 'codigo-valido',
    redefinicao: 'codigo-redefinicao',
  };

  const recusados: string[][] = [];
  for (const operacao of operacoes.filter(({ metodo }) => metodo !== 'GET')) {
    const caminho = preencher(operacao.modelo, ids);
    const conteudo = operacao.definicao.requestBody?.content['application/json'];
    for (const [nome, exemplo] of exemplosDe(conteudo)) {
      const corpo = exemplo && { ...exemplo };
      if (corpo?.prescricao_id) corpo.prescricao_id = ids.prescricao;
      if (operacao.modelo === '/api/convites/usar') corpo.codigo = codigos[nome];
      const resposta = await pedir(porta, operacao.metodo, caminho, { cenario, corpo });
      expect([caminho, nome, resposta.status < 300]).toEqual([caminho, nome, true]);
      conferirContrato(operacao, resposta);
      if (!conteudo) continue;
      const aceita = validador(conteudo.schema);
      expect([caminho, nome, aceita(corpo)]).toEqual([caminho, nome, true]);
      for (const [troca, errado, campo] of estragar(conteudo.schema, corpo)) {
        const onde = [caminho, nome, troca];
        expect([...onde, aceita(errado)]).toEqual([...onde, false]);
        const recusa = await pedir(porta, operacao.metodo, caminho, { cenario, corpo: errado });
        expect([...onde, recusa.status]).toEqual([...onde, 422]);
        conferirContrato(operacao, recusa);
        recusados.push([...onde, campo, recusa.corpo.detalhe]);
      }
    }
  }
  expect(recusados.length).toBeGreaterThan(100);
  expect(recusados.filter(([, , , campo, detalhe]) => campo !== detalhe)).toEqual([]);
  expect(await ler(porta, '/registros', cenario)).toEqual({
    itens,
    proximo_cursor: expect.any(String),
  });
});

test('rota do contrato: toda leitura responde, e o resto volta 404 no formato Erro', async () => {
  const porta = await subir();
  expect(leituras.length).toBeGreaterThan(10);
  for (const { modelo } of leituras) {
    const resposta = await pedir(porta, 'GET', preencher(modelo));
    expect([modelo, resposta.status]).toEqual([modelo, 200]);
  }
  const fora = ['/api', '/api/nada', doPaciente('/nada'), `/api/pacientes/${INSULINA}`];
  for (const caminho of [...fora, doPaciente(`/remedios/${PACIENTE}`)]) {
    const resposta = await pedir(porta, 'GET', caminho);
    expect([caminho, resposta.status, resposta.corpo]).toEqual([
      caminho,
      404,
      { codigo: 'nao_encontrado', mensagem: 'Não encontrado.', detalhe: '' },
    ]);
  }
});

test('cenarios: cada cenário devolve dados diferentes', async () => {
  const porta = await subir();
  const doses = await Promise.all(CENARIOS.map((cenario) => ler(porta, '/doses', cenario)));
  expect(new Set(doses.map((resposta) => JSON.stringify(resposta))).size).toBe(3);

  for (const rota of ['/remedios', '/registros', '/reposicoes']) {
    expect((await ler(porta, rota, 'vazio')).itens).toEqual([]);
    expect((await ler(porta, rota)).itens).not.toEqual([]);
  }
  expect((await ler(porta, '/resumo')).doses.em_conflito).toBe(0);
  expect((await ler(porta, '/resumo', 'conflito')).doses.em_conflito).toBe(1);

  const erro = await pedir(porta, 'GET', doPaciente('/doses'), { cenario: 'erro' });
  expect([erro.status, erro.corpo.codigo]).toEqual([500, 'erro_interno']);
  expect((await pedir(porta, 'GET', '/api/eu', { cenario: 'erro' })).status).toBe(200);
  const outro = await pedir(porta, 'GET', '/api/eu', { cenario: 'inventado' });
  expect([outro.status, outro.corpo.detalhe]).toEqual([422, 'cenario']);

  const consultar = async (codigo: string) =>
    (await pedir(porta, 'POST', '/api/convites/consultar', { corpo: { codigo } })).corpo.situacao;
  expect(await consultar('codigo-valido')).toBe('valido');
  expect(await consultar('codigo-vencido')).toBe('vencido');
  expect(await consultar('toString')).toBe('inexistente');
});

test('dados ficticios: todo telefone é da faixa reservada ao simulado', async () => {
  const porta = await subir();
  let telefones: string[] = [];
  for (const cenario of CENARIOS) {
    for (const { modelo } of leituras) {
      if (cenario === 'vazio' && modelo.includes('{remedio}')) continue;
      const { texto } = await pedir(porta, 'GET', preencher(modelo), { cenario });
      const achados = texto.match(/\+\d{6,}|\(\d{2}\)\s?\d{4,}|\b9\d{4}-\d{4}\b/g);
      telefones = telefones.concat(achados ?? []);
    }
  }
  expect(telefones.length).toBeGreaterThan(0);
  expect(telefones.filter((telefone) => !/^\+55000000000\d{2}$/.test(telefone))).toEqual([]);
});

test('prescricao: campo que não é do tipo volta 422', async () => {
  const porta = await subir();
  const id = PACIENTE;
  const comum = { id, horarios: ['08:00'] };
  const seNecessario = { id, quantidade: '1', intervalo_minimo_min: 60, maximo_dia: 2 };
  const variavel = { ...comum, tipo: 'variavel', orientacao: 'x', referencia_dia: '8' };
  const casos: [Json, string][] = [
    [{ ...comum, tipo: 'fixa' }, 'quantidade'],
    [{ ...comum, tipo: 'fixa', quantidade: '1', maximo_dia: 2 }, 'maximo_dia'],
    [{ ...variavel, quantidade: '1' }, 'quantidade'],
    [{ ...comum, tipo: 'variavel', orientacao: 'x' }, 'referencia_dia'],
    [{ ...seNecessario, tipo: 'se_necessario', horarios: ['08:00'] }, 'horarios'],
  ];
  const novas = doPaciente(`/remedios/${INSULINA}/prescricoes`);
  for (const [corpo, campo] of casos) {
    const recusa = await pedir(porta, 'POST', novas, { corpo });
    expect([corpo, recusa.status, recusa.corpo.detalhe]).toEqual([corpo, 422, campo]);
  }
  const { prescricoes } = await ler(porta, `/remedios/${INSULINA}`);
  const alterar = doPaciente(`/prescricoes/${prescricoes[0].id}/alterar`);
  const troca = { ...comum, tipo: 'fixa', quantidade: '1', motivo: 'x' };
  for (const corpo of [
    { ...troca, comecar_agora: true },
    { ...troca, comecar_agora: false, horarios_primeiro_dia: [] },
  ]) {
    const recusa = await pedir(porta, 'POST', alterar, { corpo });
    expect([recusa.status, recusa.corpo.detalhe]).toEqual([422, 'horarios_primeiro_dia']);
  }
});

test('prescricao: o fim entra, e antes do primeiro dia volta 422', async () => {
  const porta = await subir();
  const corpo = { id: PACIENTE, tipo: 'fixa', quantidade: '1', horarios: ['08:00'] };
  const novas = doPaciente(`/remedios/${INSULINA}/prescricoes`);
  const aceita = await pedir(porta, 'POST', novas, { corpo: { ...corpo, fim: '2099-01-10' } });
  expect([aceita.status, aceita.corpo.fim]).toEqual([201, '2099-01-10']);
  const recusa = await pedir(porta, 'POST', novas, { corpo: { ...corpo, fim: '2020-01-10' } });
  expect([recusa.status, recusa.corpo.detalhe]).toEqual([422, 'fim']);
});

/** Coluna `Sem rolar` da spec, em `data-testid`. O id sem dado mostra o estado no lugar dele. */
const PRIMEIRA_DOBRA: Record<string, string[]> = {
  entrar: ['entrar-telefone', 'entrar-senha'],
  convite: ['convite-nome', 'convite-telefone', 'convite-senha'],
  'convite-vencido': ['convite-vencido'],
  hoje: ['hoje-plantao', 'hoje-proxima-dose', 'hoje-atrasadas'],
  'hoje-vazio': ['hoje-plantao', 'hoje-proxima-dose', 'hoje-atrasadas'],
  'hoje-conflito': ['hoje-plantao', 'hoje-proxima-dose', 'hoje-atrasadas'],
  registrar: ['registrar-tipos'],
  'registrar-refeicao': ['registrar-tipos'],
  'linha-do-tempo': ['linha-do-tempo-resumo', 'linha-do-tempo-item'],
  'linha-do-tempo-vazia': ['linha-do-tempo-resumo', 'linha-do-tempo-vazia'],
  remedios: ['remedios-item', 'remedios-prazo'],
  'remedios-vazio': ['remedios-vazio'],
  'remedio-novo': ['remedio-form-nome'],
  'remedio-cadastro': ['remedio-form-nome'],
  'remedio-ficha': ['remedio-ficha-saldo', 'remedio-ficha-prazo', 'remedio-ficha-horarios'],
  'remedio-prescricao': ['remedio-prescricao-quantidade', 'remedio-prescricao-horarios'],
  'remedio-estoque': ['remedio-estoque-saldo', 'remedio-estoque-quantidade'],
  reposicao: ['reposicao-situacao', 'reposicao-responsavel'],
  'reposicao-vazia': ['reposicao-vazia'],
  equipe: ['equipe-pessoa', 'equipe-papel'],
  'paciente-dados': ['paciente-dados-nome', 'paciente-dados-alergias'],
};
const SEM_ACAO = ['convite-vencido', 'reposicao-vazia'];

test('ids de tela: os do JSON são os da tabela Contrato de tela', () => {
  const { telas, viewports } = JSON.parse(readFileSync(join(RAIZ, 'sancho-telas.json'), 'utf8'));
  const spec = readFileSync(join(RAIZ, 'docs/specs/2026-12-22-lilica-v1.md'), 'utf8');
  const secao = spec.split('## Contrato de tela')[1].split('\n## ')[0];
  const linhas = secao.split('\n').filter((linha) => linha.startsWith('| `'));
  const ids = linhas.flatMap((linha) =>
    [...linha.split('|')[1].matchAll(/`([^`]+)`/g)].map(([, id]) => id),
  );
  expect(ids.length).toBeGreaterThan(0);
  expect(Object.keys(telas).sort()).toEqual([...ids].sort());
  expect(viewports).toContain('360x740');
  for (const [id, tela] of Object.entries<Json>(telas)) {
    const seletores = [
      tela.esperar,
      ...(tela.acao_principal ?? []),
      ...tela.primeira_dobra,
      ...tela.essencial,
    ];
    const fora = seletores.filter((seletor) => !/^\[data-testid="[a-z-]+"\]$/.test(seletor));
    expect([id, fora]).toEqual([id, []]);
    const faltam = PRIMEIRA_DOBRA[id].filter(
      (nome) => !tela.primeira_dobra.includes(`[data-testid="${nome}"]`),
    );
    expect([id, faltam]).toEqual([id, []]);
    expect([id, (tela.acao_principal ?? []).length]).toEqual([id, SEM_ACAO.includes(id) ? 0 : 1]);
  }
});

test.each([
  ['00:00:00', '2026-12-22T03:00:00Z', false, true],
  ['00:00:30', '2026-12-22T03:00:30Z', true, true],
  ['00:05', '2026-12-22T03:05:00Z', true, true],
  ['06:30', '2026-12-22T09:30:00Z', true, true],
  ['12:30', MEIO_DIA, true, true],
  ['23:58:59', '2026-12-23T02:58:59Z', true, true],
  ['23:59:00', '2026-12-23T02:59:00Z', true, true],
  ['23:59:59', '2026-12-23T02:59:59Z', true, false],
])('relogio: às %s, a dose segue a hora de agora', async (_, agora, atrasa, falta) => {
  const porta = await subir(agora);
  const { dia, doses } = await ler(porta, '/doses');
  const { itens } = await ler(porta, `/registros?dia=${dia}`);
  const resumo = await ler(porta, `/resumo?dia=${dia}`);
  const local = new Intl.DateTimeFormat('sv-SE', { timeZone: 'America/Sao_Paulo' });
  const instante = (texto: string) => Date.parse(texto);
  const limite = instante(agora);

  expect(dia).toBe('2026-12-22');
  const daSituacao = (situacao: string) => doses.filter((d: Json) => d.situacao === situacao);
  expect(daSituacao('atrasada').length > 0).toBe(atrasa);
  expect(daSituacao('pendente').length > 0).toBe(falta);
  for (const dose of daSituacao('atrasada')) {
    expect(instante(dose.prevista_para)).toBeLessThan(limite);
  }
  for (const dose of daSituacao('pendente')) {
    expect(instante(dose.prevista_para)).toBeGreaterThanOrEqual(limite);
  }
  for (const dose of doses) expect(local.format(instante(dose.prevista_para))).toBe(dia);
  for (const registro of itens) {
    expect(local.format(instante(registro.ocorrido_em))).toBe(dia);
    expect(instante(registro.gravado_em)).toBeLessThanOrEqual(limite);
    expect(instante(registro.gravado_em)).toBeGreaterThanOrEqual(instante(registro.ocorrido_em));
  }
  expect(resumo.doses.previstas).toBe(doses.length);
  expect(resumo.doses.atrasadas).toBe(daSituacao('atrasada').length);
});

test('paginas: a lista não repete item e os filtros combinam', async () => {
  const porta = await subir();
  const primeira = await ler(porta, '/registros?dia=2026-12-21');
  expect(primeira.itens).toHaveLength(50);
  const cursor = primeira.proximo_cursor;
  const segunda = await ler(porta, `/registros?dia=2026-12-21&cursor=${cursor}`);
  expect(segunda.proximo_cursor).toBeNull();
  const todos = [...primeira.itens, ...segunda.itens];
  expect(new Set(todos.map((item: Json) => item.id)).size).toBe(todos.length);
  const horas = todos.map((item: Json) => item.ocorrido_em);
  expect(horas).toEqual([...horas].sort().reverse());

  const cafes = (await ler(porta, '/registros?dia=2026-12-22&tipo=refeicao&refeicao=cafe')).itens;
  expect(cafes.map((item: Json) => item.divergente)).toEqual([true, true]);
  const invalido = await pedir(porta, 'GET', doPaciente('/registros?dia=2026-02-30'));
  expect([invalido.status, invalido.corpo.detalhe]).toEqual([422, 'dia']);
});

test('arquivos: só o que está em dist sai, com a CSP da produção', async () => {
  const porta = await subir();
  const inicio = await pedir(porta, 'GET', '/linha-do-tempo?cenario=vazio');
  expect([inicio.status, inicio.texto]).toEqual([200, '<title>inicio</title>']);
  const nginx = readFileSync(join(APP, 'nginx.conf'), 'utf8');
  expect(inicio.cabecalhos['content-security-policy']).toMatch(/^default-src 'self'/);
  expect(nginx).toContain(`"${inicio.cabecalhos['content-security-policy']}"`);
  expect(inicio.cabecalhos['referrer-policy']).toBe('same-origin');

  const script = await pedir(porta, 'GET', '/_expo/app.js');
  expect(script.cabecalhos['content-type']).toMatch(/^text\/javascript/);
  expect((await pedir(porta, 'GET', '/_expo/nada.js')).status).toBe(404);
  const fugas = ['/../nginx.conf', '/%2e%2e/nginx.conf', '/..%2fnginx.conf', '/fora.txt', '/%00'];
  for (const caminho of fugas) {
    expect([caminho, (await pedir(porta, 'GET', caminho)).texto]).toEqual([
      caminho,
      '<title>inicio</title>',
    ]);
  }
  expect((await pedir(porta, 'GET', '/_expo/../../nginx.conf')).status).toBe(404);
});

describe('export', () => {
  const EXPO = `
    const { appendFileSync, mkdirSync, writeFileSync, existsSync } = require('fs');
    appendFileSync('chamadas.log', process.argv.slice(2).join(' ') + '\\n');
    if (existsSync('dist/em-curso')) process.exit(9);
    mkdirSync('dist', { recursive: true });
    writeFileSync('dist/em-curso', '');
    setTimeout(() => {
      require('fs').rmSync('dist/em-curso');
      writeFileSync('dist/index.html', '');
      process.exit(Number(process.env.CODIGO_DO_EXPO ?? 0));
    }, 1000);
  `;

  function preparar(nome: string) {
    const destino = criarCopia(nome);
    const cli = join(destino, 'node_modules', 'expo', 'bin');
    mkdirSync(cli, { recursive: true });
    writeFileSync(join(cli, 'cli'), EXPO);
    mkdirSync(join(destino, 'src'));
    const fonte = join(destino, 'src', 'tela.ts');
    writeFileSync(fonte, '');
    const antes = new Date(Date.now() - 60_000);
    for (const caminho of [fonte, join(destino, 'src'), join(destino, 'nginx.conf')]) {
      utimesSync(caminho, antes, antes);
    }
    return {
      destino,
      fonte,
      atualizar: (env = {}) => executar(join(destino, 'simulado', 'atualizar.mjs'), env),
      chamadas: () => readFileSync(join(destino, 'chamadas.log'), 'utf8').trim().split('\n'),
      travas: () => readdirSync(join(destino, '.expo')).filter((n) => n.includes('trava')),
    };
  }

  const ate = async (condicao: () => boolean) => {
    const limite = Date.now() + 5000;
    while (!condicao()) {
      if (Date.now() > limite) throw new Error('A condição não chegou em 5 s.');
      await new Promise((pronto) => setTimeout(pronto, 20));
    }
  };

  test('trava: o segundo espera e reaproveita, ou exporta de novo se algo mudou', async () => {
    for (const mudou of [false, true]) {
      const app = preparar(`export-${mudou}`);
      const primeiro = app.atualizar();
      await ate(() => existsSync(join(app.destino, 'dist', 'em-curso')));
      // O registro das chamadas do expo falso não é fonte do app.
      const antes = new Date(Date.now() - 60_000);
      utimesSync(join(app.destino, 'chamadas.log'), antes, antes);
      const segundo = app.atualizar();
      await ate(() => segundo.ler().includes('Aguardando'));
      if (mudou) writeFileSync(app.fonte, '// mudou');
      expect([(await primeiro.fim).codigo, (await segundo.fim).codigo]).toEqual([0, 0]);
      expect(app.chamadas()).toHaveLength(mudou ? 2 : 1);
      expect(app.chamadas()[0]).toBe('export -p web --output-dir dist --max-workers 2');
      expect(app.travas()).toEqual([]);
    }
  }, 20_000);

  test('trava de processo morto é retomada, e o código de saída passa adiante', async () => {
    const app = preparar('export-morto');
    const morto = executar(join(copia, 'simulado', 'nao-existe.mjs'));
    await morto.fim;
    mkdirSync(join(app.destino, '.expo'));
    writeFileSync(
      join(app.destino, '.expo', 'telas-export.trava'),
      JSON.stringify({ pid: morto.filho.pid }),
    );
    expect((await app.atualizar({ CODIGO_DO_EXPO: '7' }).fim).codigo).toBe(7);
    expect(app.travas()).toEqual([]);
  }, 20_000);
});
