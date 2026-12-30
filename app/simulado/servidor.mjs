// Servidor simulado: serve `app/dist` e responde `/api` com dados fictícios, só em 127.0.0.1.
// Ele existe para medir tela. Nenhum arquivo do app importa daqui.

import { createReadStream, readFileSync, realpathSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { extname, join, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CORPOS, REFEICOES, TIPOS_DE_REGISTRO } from './corpos.mjs';
import {
  CENARIOS,
  PACIENTE,
  buscarNoCatalogo,
  criarAlteracoes,
  criarMovimentos,
  criarDia,
  criarEstado,
  criarFicha,
  criarParada,
  criarParados,
  criarResumo,
  criarSeNecessario,
  diasDepois,
  doseNova,
  emUso,
  jaTerminou,
  FUSO,
  instante,
  prescricaoNova,
  registroNovo,
  remedioNovo,
} from './dados.mjs';

const APP = fileURLToPath(new URL('..', import.meta.url));
const LIMITE_DO_CORPO = 64 * 1024;
const POR_PAGINA = 50;
const TIPOS_DE_ARQUIVO = {
  '.css': 'text/css; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.ico': 'image/x-icon',
  '.jpg': 'image/jpeg',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.ttf': 'font/ttf',
  '.webmanifest': 'application/manifest+json',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
};

// --- erros do contrato ----------------------------------------------------------

class ErroDaApi extends Error {
  constructor(status, codigo, mensagem, detalhe = '') {
    super(mensagem);
    this.status = status;
    this.corpo = { codigo, mensagem, detalhe };
  }
}

const naoEncontrado = () => new ErroDaApi(404, 'nao_encontrado', 'Não encontrado.');
const conflito = (codigo, detalhe) => new ErroDaApi(409, codigo, 'Conflito com o estado atual.', detalhe);
const invalida = (campo) => new ErroDaApi(422, 'entrada_invalida', 'Entrada inválida.', campo);

function achar(lista, id, campo = 'id') {
  const item = lista.find((candidato) => candidato[campo] === id);
  if (!item) throw naoEncontrado();
  return item;
}

// --- leitura do pedido ------------------------------------------------------------

function lerDia(pedido, padrao) {
  const dia = pedido.busca.get('dia');
  if (dia === null) return padrao;
  const ms = /^\d{4}-\d{2}-\d{2}$/.test(dia) ? Date.parse(`${dia}T00:00:00Z`) : NaN;
  if (Number.isNaN(ms) || new Date(ms).toISOString().slice(0, 10) !== dia) throw invalida('dia');
  return dia;
}

function lerOpcao(pedido, nome, opcoes) {
  const valor = pedido.busca.get(nome);
  if (valor !== null && !opcoes.includes(valor)) throw invalida(nome);
  return valor;
}

function lerCursor(pedido) {
  const cursor = pedido.busca.get('cursor');
  if (cursor === null) return 0;
  if (!/^p\d{1,6}$/.test(cursor)) throw invalida('cursor');
  return Number(cursor.slice(1));
}

// --- respostas ----------------------------------------------------------------------

const ok = (corpo) => ({ status: 200, corpo });
const criado = (corpo) => ({ status: 201, corpo });
const semCorpo = () => ({ status: 204 });

function listarRegistros(pedido) {
  const { estado } = pedido;
  const dia = lerDia(pedido, null);
  const filtros = [
    ['tipo', lerOpcao(pedido, 'tipo', TIPOS_DE_REGISTRO), (r) => r.tipo],
    ['refeicao', lerOpcao(pedido, 'refeicao', REFEICOES), (r) => r.dados?.refeicao],
  ].filter(([, valor]) => valor !== null);
  const inicio = lerCursor(pedido);
  const dias = dia ? [dia] : [estado.relogio.hoje, estado.relogio.ontem];
  const todos = dias
    .flatMap((d) => criarDia(estado, d).registros)
    .filter((r) => filtros.every(([, valor, ler]) => ler(r) === valor));
  const fim = inicio + POR_PAGINA;
  return ok({
    itens: todos.slice(inicio, fim),
    proximo_cursor: fim < todos.length ? `p${fim}` : null,
  });
}

function listarMovimentos(pedido) {
  const { estado, ids } = pedido;
  const todos = criarMovimentos(estado, achar(estado.remedios, ids.remedio));
  const inicio = lerCursor(pedido);
  const fim = inicio + POR_PAGINA;
  return ok({ itens: todos.slice(inicio, fim), proximo_cursor: fim < todos.length ? `p${fim}` : null });
}

function registrosRecentes(estado) {
  const { hoje, ontem } = estado.relogio;
  return [...criarDia(estado, hoje).registros, ...criarDia(estado, ontem).registros];
}

function consultarConvite({ corpo }) {
  const convites = {
    'codigo-valido': { tipo: 'entrada', situacao: 'valido' },
    'codigo-vencido': { tipo: 'entrada', situacao: 'vencido' },
    'codigo-usado': { tipo: 'entrada', situacao: 'usado' },
    'codigo-redefinicao': { tipo: 'redefinicao', situacao: 'valido' },
  };
  const inexistente = { tipo: null, situacao: 'inexistente' };
  return ok(Object.hasOwn(convites, corpo.codigo) ? convites[corpo.codigo] : inexistente);
}

function usarConvite(pedido) {
  const { tipo, situacao } = consultarConvite(pedido).corpo;
  if (situacao !== 'valido') {
    throw new ErroDaApi(410, 'convite_invalido', 'Link vencido ou já usado.');
  }
  if (tipo === 'redefinicao') return semCorpo();
  return criado({});
}

function criarLink({ estado }) {
  return criado({
    id: '50000000-0000-4000-8000-000000000009',
    link: 'http://127.0.0.1:4310/convite#codigo-valido',
    expira_em: instante(estado.relogio.agora + 48 * 60 * 60_000),
  });
}

function fraseDaParada(estado, { parado_em, autor }) {
  const partes = new Intl.DateTimeFormat('pt-BR', {
    timeZone: FUSO, day: 'numeric', month: 'long', hour: 'numeric', minute: '2-digit', hourCycle: 'h23',
  }).formatToParts(new Date(parado_em));
  const ler = (tipo) => partes.find(({ type }) => type === tipo).value;
  const outroDia = new Intl.DateTimeFormat('en-CA', { timeZone: FUSO }).format(new Date(parado_em)) !== estado.relogio.hoje;
  return `Este remédio parou de ser usado ${outroDia ? `em ${ler('day')} de ${ler('month')}, ` : ''}às ${Number(ler('hour'))}h${ler('minute')}, por ${autor.nome}.`;
}

function conferirParada(estado, corpo, remedio) {
  const parada = estado.paradas[remedio];
  const depois = parada && Date.parse(corpo.ocorrido_em) >= Date.parse(parada.parado_em);
  const pergunta = corpo.resultado === 'dada' && corpo.origem === 'na_hora' && !corpo.confirmacoes.includes('fora_do_limite');
  if (depois && pergunta) throw conflito('fora_do_limite', fraseDaParada(estado, parada));
}

function registrarDose({ estado, corpo }) {
  const registro = doseNova(estado, corpo);
  if (!registro) throw naoEncontrado();
  conferirParada(estado, corpo, registro.dose.remedio_id);
  if (corpo.resultado === 'dada' && registro.dose.quantidade === null) throw invalida('quantidade');
  return criado(registro);
}

function resolverConflito({ estado, corpo, ids }) {
  const relato = achar(registrosRecentes(estado), ids.registro);
  if (!relato.conflito) throw naoEncontrado();
  const agora = instante(estado.relogio.agora);
  const autor = eu(estado);
  const mesma = corpo.resposta === 'mesma_dose';
  return ok({
    ...relato,
    conflito: {
      ...relato.conflito,
      resolucao: corpo.resposta,
      resolvido_por: autor,
      resolvido_em: agora,
    },
    anulacao: mesma ? { autor, anulado_em: agora, motivo: 'mesma dose' } : relato.anulacao,
  });
}

function anularRegistro({ estado, corpo, ids }) {
  const registro = achar(registrosRecentes(estado), ids.registro);
  if (registro.anulacao) {
    throw new ErroDaApi(409, 'registro_ja_anulado', 'Conflito com o estado atual.');
  }
  const anulado_em = instante(estado.relogio.agora);
  return ok({ ...registro, anulacao: { autor: eu(estado), anulado_em, motivo: corpo.motivo } });
}

/** Soma decimal com três casas, em inteiros, para não passar por ponto flutuante. */
function emMilesimos(texto) {
  const [inteiro, casas = ''] = String(texto).replace('-', '').split('.');
  const valor = BigInt(inteiro) * 1000n + BigInt(casas.padEnd(3, '0'));
  return String(texto).startsWith('-') ? -valor : valor;
}

function emTexto(milesimos) {
  const modulo = milesimos < 0n ? -milesimos : milesimos;
  const casas = String(modulo % 1000n).padStart(3, '0').replace(/0+$/, '');
  return `${milesimos < 0n ? '-' : ''}${modulo / 1000n}${casas && `.${casas}`}`;
}

function darEntrada({ estado, corpo, ids }) {
  const remedio = achar(estado.remedios, ids.remedio);
  const entrou = emMilesimos(remedio.rendimento) * BigInt(corpo.embalagens);
  return criado({
    id: corpo.id,
    quantidade: emTexto(entrou),
    saldo: emTexto(emMilesimos(remedio.saldo) + entrou),
    dias_restantes: remedio.dias_restantes,
  });
}

function contar({ estado, corpo, ids }) {
  const remedio = achar(estado.remedios, ids.remedio);
  const quartos = { cheio: 4n, tres_quartos: 3n, metade: 2n, um_quarto: 1n, vazio: 0n };
  let contado;
  if (corpo.quantidade !== undefined) {
    contado = emMilesimos(corpo.quantidade);
  } else {
    const rendimento = emMilesimos(remedio.rendimento);
    contado = rendimento * BigInt(corpo.fechadas) + (rendimento * quartos[corpo.fracao]) / 4n;
  }
  const quantidade = emTexto(contado);
  return criado({
    id: corpo.id,
    quantidade,
    diferenca: emTexto(contado - emMilesimos(remedio.saldo)),
    saldo: quantidade,
    dias_restantes: remedio.dias_restantes,
  });
}

function abrirEmbalagem({ estado, corpo, ids }) {
  const { validade_aberto_dias: validade } = achar(estado.remedios, ids.remedio);
  return criado({
    id: corpo.id,
    aberta_em: corpo.aberta_em,
    vence_em: validade === null ? null : diasDepois(corpo.aberta_em.slice(0, 10), validade),
    encerrada_em: null,
    autor: eu(estado),
  });
}

function atualizarReposicao({ estado, ids }, campos) {
  const reposicao = achar(estado.reposicoes, ids.reposicao);
  return ok({ ...reposicao, situacao_desde: instante(estado.relogio.agora), ...campos });
}

function assumirPlantao({ estado }) {
  const inicio = instante(estado.relogio.agora);
  const { plantao } = estado;
  return criado({
    plantao: {
      id: '60000000-0000-4000-8000-000000000002',
      cuidadora: eu(estado),
      inicio,
      fim: null,
    },
    turno_anterior: plantao && {
      plantao: { ...plantao, fim: inicio },
      registros: criarDia(estado, estado.relogio.hoje).registros.filter((r) => !r.anulacao),
    },
  });
}

function exportar({ estado }) {
  const { hoje, agora } = estado.relogio;
  return {
    ...ok({
      gerado_em: instante(agora),
      tabelas: {
        pacientes: [estado.paciente],
        remedios: estado.remedios,
        prescricoes: estado.prescricoes,
        registros: registrosRecentes(estado),
      },
    }),
    cabecalhos: { 'Content-Disposition': `attachment; filename="lilica-${hoje}.json"` },
  };
}

function eu(estado) {
  const { id, nome } = estado.usuario;
  return { id, nome };
}

function consultarEu({ estado }) {
  const { id, nome, fuso } = estado.paciente;
  return ok({
    usuario: estado.usuario,
    termo_aceito_em: instante(estado.relogio.agora - 90 * 24 * 60 * 60_000),
    pacientes: [{ id, nome, fuso, papel: 'responsavel' }],
  });
}

function pesquisarCatalogo({ busca }) {
  const trecho = busca.get('q');
  if (trecho === null || trecho.length > 100) throw invalida('q');
  return ok({ itens: buscarNoCatalogo(trecho) });
}

function parar({ estado, corpo, ids }) {
  const remedio = achar(estado.remedios, ids.remedio);
  if (estado.paradas[remedio.id]) return ok(criarFicha(estado, remedio));
  const parada = criarParada(estado, remedio.id, { ...corpo, autor: eu(estado), em: estado.relogio.agora });
  return criado(criarFicha({ ...estado, paradas: { ...estado.paradas, [remedio.id]: parada } }, remedio));
}

function conferirNome(estado, remedio, confirmado) {
  const igual = (outro) => outro.nome.trim().toLowerCase() === remedio.nome.trim().toLowerCase();
  if (!confirmado && emUso(estado).some(igual)) throw conflito('nome_repetido');
}

function desfazer({ estado, corpo, ids }) {
  const remedio = achar(estado.remedios, ids.remedio);
  if (jaTerminou(estado, remedio.id, ids.parada)) return ok(criarFicha(estado, remedio));
  const parada = estado.paradas[remedio.id];
  if (parada?.id !== ids.parada) throw naoEncontrado();
  if (Date.parse(parada.desfazer_ate) < estado.relogio.agora) throw conflito('prazo_encerrado');
  conferirNome(estado, remedio, corpo.confirma_nome);
  const { [remedio.id]: _desfeita, ...paradas } = estado.paradas;
  return ok(criarFicha({ ...estado, paradas }, remedio));
}

function novaPrescricao({ estado, corpo, ids }) {
  const remedio = achar(estado.remedios, ids.remedio);
  const parada = estado.paradas[remedio.id];
  if (parada && corpo.parada === undefined) throw conflito('remedio_parado');
  if (corpo.parada !== undefined) {
    if (jaTerminou(estado, remedio.id, corpo.parada)) throw conflito('remedio_em_uso');
    if (parada?.id !== corpo.parada) throw naoEncontrado();
    conferirNome(estado, remedio, corpo.confirma_nome);
  }
  return criarPrescricao(prescricaoNova(estado, corpo, remedio.id));
}

/** A prescrição que a pessoa quer trocar. A de remédio parado não aceita troca. */
function acharTrocavel(estado, id) {
  const atual = achar(estado.prescricoes, id);
  if (estado.paradas[atual.remedio_id]) throw conflito('remedio_parado');
  return atual;
}

function alterarPrescricao({ estado, corpo, ids }) {
  const atual = acharTrocavel(estado, ids.prescricao);
  return criarPrescricao(prescricaoNova(estado, corpo, atual.remedio_id, atual));
}

function criarPrescricao(nova) {
  if (nova.fim !== null && nova.fim < nova.inicio) throw invalida('fim');
  return criado(nova);
}

function voltarPrescricao({ estado, corpo, ids }) {
  const atual = acharTrocavel(estado, ids.prescricao);
  if (!atual.tem_anterior) throw invalida('prescricao');
  return criado({ ...atual, id: corpo.id, inicio: diasDepois(estado.relogio.hoje, 1) });
}

function alterarRemedio({ estado, corpo, ids }) {
  const { motivo = '', ...campos } = corpo;
  const atual = achar(estado.remedios, ids.remedio);
  const mudouOutro = Object.keys(campos).some((campo) => campo !== 'nome' && campos[campo] !== atual[campo]);
  if (mudouOutro && !/\S/.test(motivo)) throw invalida('motivo');
  return ok(criarFicha(estado, { ...atual, ...campos }));
}

function dosesDoDia(pedido) {
  const { estado } = pedido;
  const dia = lerDia(pedido, estado.relogio.hoje);
  return ok({
    dia,
    doses: criarDia(estado, dia).doses,
    se_necessario: criarSeNecessario(estado),
  });
}

/** 204 para uma pessoa da equipe, 404 para as outras. */
function daEquipe({ estado, ids }) {
  achar(estado.equipe.membros, ids.usuario, 'usuario_id');
  return semCorpo();
}

function redefinirSenha(pedido) {
  daEquipe(pedido);
  return criarLink(pedido);
}

// --- rotas ----------------------------------------------------------------------------

const P = '/api/pacientes/{paciente}';

/** Método, caminho do contrato, resposta e forma do corpo. */
const ROTAS = [
  ['GET', '/api/saude', () => ok({ situacao: 'ok' })],
  ['POST', '/api/sessoes', () => criado({}), CORPOS.sessao],
  ['DELETE', '/api/sessoes/atual', semCorpo],
  ['GET', '/api/eu', consultarEu],
  ['POST', '/api/eu/termo', semCorpo],
  ['POST', '/api/convites/consultar', consultarConvite, CORPOS.consultaDeConvite],
  ['POST', '/api/convites/usar', usarConvite, CORPOS.usoDeConvite],
  ['GET', '/api/catalogo', pesquisarCatalogo],
  ['PUT', '/api/dispositivos/{id}', semCorpo, CORPOS.dispositivo],
  ['DELETE', '/api/dispositivos/{id}', semCorpo],
  ['GET', P, ({ estado }) => ok(estado.paciente)],
  ['PUT', P, ({ estado, corpo }) => ok({ ...estado.paciente, ...corpo }), CORPOS.paciente],
  ['GET', `${P}/equipe`, ({ estado }) => ok(estado.equipe)],
  ['POST', `${P}/convites`, criarLink, CORPOS.convite],
  ['POST', `${P}/equipe/{usuario}/redefinicao`, redefinirSenha],
  ['POST', `${P}/equipe/{usuario}/remover`, daEquipe],
  ['POST', `${P}/equipe/{usuario}/reativar`, daEquipe],
  ['GET', `${P}/remedios`, ({ estado }) => ok({ itens: emUso(estado), parados: criarParados(estado) })],
  [
    'POST',
    `${P}/remedios`,
    ({ estado, corpo }) => criado(criarFicha(estado, remedioNovo(corpo))),
    CORPOS.remedioNovo,
  ],
  [
    'GET',
    `${P}/remedios/{remedio}`,
    ({ estado, ids }) => ok(criarFicha(estado, achar(estado.remedios, ids.remedio))),
  ],
  ['PUT', `${P}/remedios/{remedio}`, alterarRemedio, CORPOS.remedioAlterado],
  [
    'GET',
    `${P}/remedios/{remedio}/alteracoes`,
    ({ estado, ids }) =>
      ok({ itens: criarAlteracoes(estado, achar(estado.remedios, ids.remedio)) }),
  ],
  ['GET', `${P}/remedios/{remedio}/movimentos`, listarMovimentos],
  [
    'POST',
    `${P}/remedios/{remedio}/prescricoes`,
    novaPrescricao,
    CORPOS.prescricaoNova,
  ],
  ['POST', `${P}/remedios/{remedio}/paradas`, parar, CORPOS.parada],
  ['POST', `${P}/remedios/{remedio}/paradas/{parada}/desfazer`, desfazer, CORPOS.desfazer],
  [
    'POST',
    `${P}/prescricoes/{prescricao}/alterar`,
    alterarPrescricao,
    CORPOS.prescricaoAlterada,
  ],
  ['POST', `${P}/prescricoes/{prescricao}/voltar`, voltarPrescricao, CORPOS.volta],
  ['GET', `${P}/doses`, dosesDoDia],
  ['POST', `${P}/doses`, registrarDose, CORPOS.dose],
  ['POST', `${P}/doses/{registro}/resolver`, resolverConflito, CORPOS.respostaDeConflito],
  ['GET', `${P}/registros`, listarRegistros],
  [
    'POST',
    `${P}/registros`,
    ({ estado, corpo }) => criado(registroNovo(estado, corpo)),
    CORPOS.registro,
  ],
  ['POST', `${P}/registros/{registro}/anular`, anularRegistro, CORPOS.anulacao],
  [
    'GET',
    `${P}/resumo`,
    (pedido) => ok(criarResumo(pedido.estado, lerDia(pedido, pedido.estado.relogio.hoje))),
  ],
  ['POST', `${P}/remedios/{remedio}/entradas`, darEntrada, CORPOS.entrada],
  ['POST', `${P}/remedios/{remedio}/contagens`, contar, CORPOS.contagem],
  ['POST', `${P}/remedios/{remedio}/aberturas`, abrirEmbalagem, CORPOS.abertura],
  ['GET', `${P}/reposicoes`, ({ estado }) => ok({ itens: estado.reposicoes })],
  [
    'POST',
    `${P}/reposicoes/{reposicao}/assumir`,
    (pedido) => atualizarReposicao(pedido, { responsavel: eu(pedido.estado) }),
  ],
  [
    'POST',
    `${P}/reposicoes/{reposicao}/receita`,
    (pedido) => atualizarReposicao(pedido, { situacao: 'receita_solicitada' }),
  ],
  ['GET', `${P}/plantao`, ({ estado }) => ok(estado.plantao)],
  ['POST', `${P}/plantao/assumir`, assumirPlantao],
  ['GET', `${P}/exportacao`, exportar],
  ['POST', `${P}/apagar`, semCorpo, CORPOS.apagar],
].map(([metodo, modelo, responder, conferir = null]) => ({
  metodo,
  responder,
  conferir,
  padrao: new RegExp(`^${modelo.replace(/\{(\w+)\}/g, '(?<$1>[^/]+)')}$`),
}));

function acharRota(metodo, caminho) {
  for (const rota of ROTAS) {
    const casado = rota.metodo === metodo && rota.padrao.exec(caminho);
    if (casado) return { ...rota, ids: { ...casado.groups } };
  }
  throw naoEncontrado();
}

// --- HTTP -------------------------------------------------------------------------------

/** O cenário mora na URL da tela, que chega no Referer. */
function lerCenario(referer) {
  if (!referer || !URL.canParse(referer)) return null;
  const cenario = new URL(referer).searchParams.get('cenario');
  if (cenario !== null && !CENARIOS.includes(cenario)) throw invalida('cenario');
  return cenario;
}

async function lerCorpo(requisicao, conferir) {
  const partes = [];
  let tamanho = 0;
  for await (const parte of requisicao) {
    tamanho += parte.length;
    if (tamanho <= LIMITE_DO_CORPO) partes.push(parte);
  }
  if (tamanho > LIMITE_DO_CORPO) throw new ErroDaApi(413, 'corpo_grande', 'Corpo grande demais.');
  if (conferir === null) return null;
  let corpo;
  try {
    corpo = JSON.parse(Buffer.concat(partes).toString('utf8'));
  } catch {
    throw invalida('corpo');
  }
  if (corpo === null || typeof corpo !== 'object' || Array.isArray(corpo)) throw invalida('corpo');
  const errado = conferir(corpo);
  if (errado !== null) throw invalida(errado);
  return corpo;
}

async function responderApi(requisicao, url, agora) {
  const rota = acharRota(requisicao.method, url.pathname);
  const corpo = await lerCorpo(requisicao, rota.conferir);
  const cenario = lerCenario(requisicao.headers.referer);
  const { ids } = rota;
  if (ids.paciente !== undefined && ids.paciente !== PACIENTE) throw naoEncontrado();
  const semSessao = cenario === 'fora' || /(^|; )simulado_fora=1/.test(requisicao.headers.cookie ?? '');
  if (semSessao && url.pathname === '/api/eu') throw new ErroDaApi(401, 'nao_autenticado', 'Entre de novo.');
  // A sessão segue aberta no cenário de erro, para a tela chegar a pedir os dados.
  if (cenario === 'erro' && ids.paciente !== undefined) {
    throw new ErroDaApi(500, 'erro_interno', 'Erro interno.');
  }
  return rota.responder({ ids, corpo, busca: url.searchParams, estado: criarEstado(agora, cenario) });
}

function enviarJson(resposta, { status, corpo, cabecalhos = {} }) {
  if (corpo === undefined) {
    resposta.writeHead(status, { 'Cache-Control': 'no-store', ...cabecalhos }).end();
    return;
  }
  const tipo = { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' };
  resposta.writeHead(status, { ...tipo, ...cabecalhos }).end(JSON.stringify(corpo));
}

async function atenderApi(requisicao, resposta, url, agora) {
  try {
    enviarJson(resposta, await responderApi(requisicao, url, agora));
  } catch (erro) {
    if (!(erro instanceof ErroDaApi)) throw erro;
    enviarJson(resposta, { status: erro.status, corpo: erro.corpo });
  }
}

/** Caminho real de um arquivo de `raiz`, ou null. O link simbólico para fora também é recusado. */
function acharArquivo(raiz, caminho) {
  let real;
  try {
    real = realpathSync(join(raiz, decodeURIComponent(caminho)));
  } catch {
    return null;
  }
  return real.startsWith(raiz + sep) && statSync(real).isFile() ? real : null;
}

// O convite limpa a URL dele, e o cenário sai do Referer. O cookie guarda só o `fora`, até a próxima página.
const cookieDoCenario = (busca) => `simulado_fora=1; Path=/${new URLSearchParams(busca).get('cenario') === 'fora' ? '' : '; Max-Age=0'}`;

function enviarArquivo(resposta, raiz, { caminho, busca }, csp) {
  let arquivo = acharArquivo(raiz, caminho);
  if (!arquivo && !caminho.startsWith('/_expo/')) {
    arquivo = acharArquivo(raiz, `${caminho}.html`) ?? acharArquivo(raiz, '/index.html');
  }
  if (!arquivo) {
    resposta.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }).end('Não encontrado.');
    return;
  }
  resposta.writeHead(200, {
    'Content-Type': TIPOS_DE_ARQUIVO[extname(arquivo)] ?? 'application/octet-stream',
    'Cache-Control': 'no-store',
    'Content-Security-Policy': csp,
    // A produção usa no-referrer. Aqui o cenário precisa chegar à API.
    'Referrer-Policy': 'same-origin',
    'X-Content-Type-Options': 'nosniff',
    ...(extname(arquivo) === '.html' ? { 'Set-Cookie': cookieDoCenario(busca) } : {}),
  });
  createReadStream(arquivo).on('error', () => resposta.destroy()).pipe(resposta);
}

function lerCsp() {
  const nginx = readFileSync(join(APP, 'nginx.conf'), 'utf8');
  const linha = /^\s*add_header\s+Content-Security-Policy\s+"([^"]+)"/m.exec(nginx);
  if (!linha) throw new Error('Content-Security-Policy ausente em app/nginx.conf.');
  return linha[1];
}

function lerRaiz() {
  try {
    const raiz = realpathSync(join(APP, 'dist'));
    statSync(join(raiz, 'index.html'));
    return raiz;
  } catch {
    throw new Error('app/dist sem index.html. Execute: npm --prefix app run telas:atualizar');
  }
}

function lerPorta(texto = '4310') {
  const porta = Number(texto);
  if (!/^\d+$/.test(texto) || porta > 65535) throw new Error(`Porta inválida: ${texto}`);
  return porta;
}

/** Relógio do simulado. `SIMULADO_AGORA` fixa o instante para o teste e para comparar capturas. */
function criarRelogioDoSistema(texto) {
  if (texto === undefined) return () => Date.now();
  const fixo = Date.parse(texto);
  if (Number.isNaN(fixo)) throw new Error(`SIMULADO_AGORA inválido: ${texto}`);
  return () => fixo;
}

function iniciar() {
  const agora = criarRelogioDoSistema(process.env.SIMULADO_AGORA);
  const porta = lerPorta(process.env.SIMULADO_PORTA);
  const csp = lerCsp();
  const raiz = lerRaiz();

  const servidor = createServer(async (requisicao, resposta) => {
    try {
      // O caminho entra sem normalizar. Quem barra a saída de `dist` é acharArquivo.
      const [caminho, busca = ''] = requisicao.url.split('?', 2);
      if (caminho === '/api' || caminho.startsWith('/api/')) {
        const url = { pathname: caminho, searchParams: new URLSearchParams(busca) };
        await atenderApi(requisicao, resposta, url, agora());
      } else if (requisicao.method !== 'GET' && requisicao.method !== 'HEAD') {
        resposta.writeHead(405, { Allow: 'GET, HEAD' }).end();
      } else {
        enviarArquivo(resposta, raiz, { caminho, busca }, csp);
      }
    } catch (erro) {
      console.error(erro);
      if (resposta.headersSent) resposta.destroy();
      else {
        const corpo = { codigo: 'erro_interno', mensagem: 'Erro interno.', detalhe: '' };
        enviarJson(resposta, { status: 500, corpo });
      }
    }
  });
  servidor.on('error', (erro) => {
    console.error(`O simulado não abriu a porta ${porta}: ${erro.message}`);
    process.exit(1);
  });
  servidor.listen(porta, '127.0.0.1', () => {
    console.log(`Simulado em http://127.0.0.1:${servidor.address().port}`);
  });
}

try {
  iniciar();
} catch (erro) {
  console.error(erro.message);
  process.exit(1);
}
