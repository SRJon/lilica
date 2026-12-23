import { useSyncExternalStore } from 'react';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { AppState, Platform } from 'react-native';
import { FalhaDaApi, pedir, éNaoAutenticado } from './cliente';
import { aoSair, assinarSessao, lerSessao, type Eu } from './sessao';

export type Envio = { id: string; rota: string; corpo: object; feitoEm: string };
export type Motivo = { status: number; codigo: string; detalhe?: string };
// `enviando` é o primeiro envio, com a pessoa ainda na tela.
// `gravado` é o que o servidor já aceitou e a tela ainda não releu. No primeiro envio, ele só passa a
// `pendente` se a releitura falhar: antes disso, não há o que avisar.
export type EnvioNaFila = Envio & { situacao: 'enviando' | 'pendente' | 'recusado'; motivo?: Motivo; gravado?: true };
export type Fila = {
  pendentes: EnvioNaFila[];
  repetir(): Promise<void>;
  descartar(id: string): void;
};

type Resultado = 'gravado' | 'pendente';
type Guardado = Envio & { ordem: number; situacao: 'pendente' | 'recusado'; motivo?: Motivo };
type Desfecho = Resultado | FalhaDaApi;
// `primeiro` só em item novo no aparelho. O que já estava pendente conta como repetição.
type EmCurso = { promessa?: Promise<Resultado>; primeiro?: boolean; desfecho?: Desfecho };

export class EnvioInvalido extends Error {
  constructor(campo: string) {
    super(`envio fora do contrato da fila: ${campo}`);
    Object.setPrototypeOf(this, EnvioInvalido.prototype);
    this.name = 'EnvioInvalido';
  }
}

// Uma chave por envio, com o dono nela. Duas abas nunca reescrevem o item uma da outra.
const PREFIXO = 'lilica_fila:';
const PREFIXO_ILEGIVEL = 'lilica_fila_ilegivel:';
const TRAVA = 'lilica_fila';
const ROTA = /^\/api\/pacientes\/[^/?#]+\/(doses|registros)$/;
const PEDEM_CONFIRMACAO = ['fora_do_limite', 'conferir_antes'];
const SERVIDOR_FORA = [429, 502, 503, 504];
// A pessoa não fica presa na tela por uma fila longa ou uma rede lenta.
const PRAZO_DO_PRIMEIRO_MS = 5_000;
const ESPERA_INICIAL_MS = 2_000;
const ESPERA_MAXIMA_MS = 60_000;

const VAZIA: Fila = { pendentes: [], repetir, descartar };

let retrato: { dono?: string; fila: Fila } = { fila: VAZIA };
let ligada = false;
let sessaoVista = '';
let ultimaOrdem = 0;
let falhas = 0;
let relogio: ReturnType<typeof setTimeout> | undefined;
let ultimaNoAparelho: Promise<unknown> = Promise.resolve();
let ultimaPassada: Promise<void> = Promise.resolve();
let proximaPassada: Promise<void> | undefined;
const emCurso = new Map<string, EmCurso>();
// O que o armazenamento ainda não aceitou, por chave: `null` tira o item, e o resto o substitui.
// Vale em toda leitura, e cada leitura tenta gravar de novo.
const porGravar = new Map<string, Guardado | null>();
// A última leitura boa, por chave. Item que o aparelho não leu agora continua valendo por ela.
let conhecidos = new Map<string, Guardado>();
let leituraCompleta = false;
const ouvintes = new Set<() => void>();
// O que saiu da fila e a tela ainda não releu. Continua à vista: sem isso, a dose que acabou de ser
// gravada pareceria pendente, e alguém poderia dar outra.
const porConferir = new Map<string, EnvioNaFila>();
// A fila da última leitura, sem os que esperam conferência. É com ela que a próxima se compara.
let ultimaFila: EnvioNaFila[] = [];
const descartados = new Set<string>();
let relogioDaConferencia: ReturnType<typeof setTimeout> | undefined;
let falhasDaConferencia = 0;
// Rotas que pedem consulta. O recusado está aqui e não em `porConferir`.
const rotasPorConferir = new Set<string>();
let conferencia: Promise<void> | undefined;
type Conferir = (rota: string) => Promise<void>;
const conferentes = new Set<Conferir>();

const web = () => Platform.OS === 'web';
const donoAtual = () => lerSessao().eu?.usuario.id;
const donoQuePodeEnviar = () => (lerSessao().estado === 'dentro' ? donoAtual() : undefined);
const chaveDe = (dono: string, id: string) => `${PREFIXO}${dono}:${id}`;

// Na web, sair apaga a fila de quem saiu. No aparelho, ela espera a pessoa voltar.
aoSair(async () => {
  const dono = donoAtual();
  if (!web() || !dono) return;
  await noAparelho(async () => {
    const dela = [`${PREFIXO}${dono}:`, `${PREFIXO_ILEGIVEL}${dono}:`];
    const chaves = await AsyncStorage.getAllKeys();
    await AsyncStorage.multiRemove(chaves.filter((c) => dela.some((prefixo) => c.startsWith(prefixo))));
    for (const chave of porGravar.keys()) if (chave.startsWith(dela[0])) porGravar.delete(chave);
    conhecidos.clear();
  });
});

// `gravado` só com a resposta do servidor. Recusa lança a FalhaDaApi, porque a tela precisa mostrar.
export function enviar(envio: Envio): Promise<Resultado> {
  const repetido = emCurso.get(envio.id)?.promessa;
  if (repetido) return repetido;
  descartados.delete(envio.id);
  const curso: EmCurso = {};
  emCurso.set(envio.id, curso);
  // A trava do item avisa as outras abas de que a pessoa ainda está nesta tela.
  curso.promessa = comTrava(`${TRAVA}:${envio.id}`, () => primeiroEnvio(envio, curso)).finally(() => {
    emCurso.delete(envio.id);
    return atualizar();
  });
  return curso.promessa;
}

// Avisa quando um envio guardado chega ao fim, gravado ou recusado, nesta aba ou em outra. Quem assina
// consulta de novo, e só resolve com a tela em dia. Se rejeita, a fila pede outra vez.
export function assinarChegada(conferir: Conferir): () => void {
  conferentes.add(conferir);
  return () => {
    conferentes.delete(conferir);
  };
}

export function usarFila(): Fila {
  return useSyncExternalStore(assinar, lerFila, lerFila);
}

async function primeiroEnvio(envio: Envio, curso: EmCurso): Promise<Resultado> {
  if (!ROTA.test(envio.rota)) throw new EnvioInvalido('rota');
  if ((envio.corpo as { id?: unknown }).id !== envio.id) throw new EnvioInvalido('id');
  const dono = donoAtual();
  if (!dono) throw new FalhaDaApi(401, 'nao_autenticado');
  ligar();
  try {
    await guardar(dono, envio, curso);
  } catch (erro) {
    // Aparelho sem espaço: tenta direto, e nunca promete que ficou pendente.
    if (!(await sessaoAindaE(dono))) throw erro;
    // Sem saber se o item já estava pendente, ele conta como repetição.
    await pedir('POST', envio.rota, curso.primeiro ? envio.corpo : corpoDeRepeticao(envio));
    if (donoAtual() === dono) esperarConferencia({ ...envio, situacao: 'enviando' });
    await marcar(dono, envio.id, null);
    void conferir();
    return 'gravado';
  }
  await atualizar(dono);
  await comPrazo(esvaziar());
  // Sem resposta no prazo, a tela segue, e o envio passa a valer como repetição.
  curso.primeiro = false;
  if (curso.desfecho instanceof FalhaDaApi) throw curso.desfecho;
  return curso.desfecho ?? 'pendente';
}

function comPrazo(tarefa: Promise<void>): Promise<void> {
  return new Promise((pronto) => {
    const prazo = setTimeout(pronto, PRAZO_DO_PRIMEIRO_MS);
    void tarefa.finally(() => {
      clearTimeout(prazo);
      pronto();
    });
  });
}

function repetir(): Promise<void> {
  falhas = 0;
  falhasDaConferencia = 0;
  void conferir();
  // Quem pediu quer saber o que ficou, e o que chegou só sai da lista depois da conferência.
  return esvaziar().then(() => conferencia);
}

function descartar(id: string): void {
  const dono = donoAtual();
  if (!dono) return;
  descartados.add(id);
  porConferir.delete(id);
  void noAparelho(async () => {
    const chave = chaveDe(dono, id);
    await AsyncStorage.removeItem(chave);
    porGravar.delete(chave);
  })
    .catch(() => undefined)
    .then(() => atualizar());
}

function assinar(ouvinte: () => void): () => void {
  ouvintes.add(ouvinte);
  ligar();
  return () => {
    ouvintes.delete(ouvinte);
  };
}

function lerFila(): Fila {
  return retrato.dono !== undefined && retrato.dono === donoAtual() ? retrato.fila : VAZIA;
}

function ligar(): void {
  if (ligada) return;
  ligada = true;
  assinarSessao(aoMudarSessao);
  AppState.addEventListener('change', (estado) => {
    if (estado === 'active') void repetir();
  });
  if (web()) {
    globalThis.addEventListener?.('online', () => void repetir());
    globalThis.addEventListener?.('storage', () => void atualizar());
  }
  aoMudarSessao();
}

function aoMudarSessao(): void {
  const vista = `${lerSessao().estado}:${donoAtual() ?? ''}`;
  if (vista === sessaoVista) return;
  sessaoVista = vista;
  esquecerConferencia();
  avisar();
  void atualizar();
  if (donoQuePodeEnviar()) void repetir();
}

// Uma passada por vez. Quem chama durante uma passada espera a seguinte, que vê o item novo.
function esvaziar(): Promise<void> {
  proximaPassada ??= ultimaPassada.then(() => {
    proximaPassada = undefined;
    clearTimeout(relogio);
    return comTrava(TRAVA, passada)
      .catch(() => {
        leituraCompleta = false;
      })
      .then(agendar);
  });
  ultimaPassada = proximaPassada;
  return proximaPassada;
}

async function passada(): Promise<void> {
  const tentados = new Set<string>();
  for (;;) {
    const dono = donoQuePodeEnviar();
    if (!dono) return;
    const itens = await noAparelho(() => ler(dono));
    const item = itens.find((i) => i.situacao === 'pendente' && !tentados.has(i.id));
    if (!item) return;
    if (!emCurso.has(item.id) && (await emOutraAba(item.id))) return;
    tentados.add(item.id);
    if (!(await tentar(dono, item.id))) return;
  }
}

// Devolve se a fila segue para o próximo item.
async function tentar(dono: string, id: string): Promise<boolean> {
  if (!(await sessaoAindaE(dono))) return false;
  const item = await relerPendente(dono, id);
  if (!item) return true;
  const naTela = noPrimeiroEnvio(item.id);
  try {
    await pedir('POST', item.rota, naTela ? item.corpo : corpoDeRepeticao(item));
  } catch (erro) {
    if (!(erro instanceof FalhaDaApi && éRecusa(erro))) {
      concluir(item.id, 'pendente');
      return éFalhaSoDoItem(erro);
    }
    // O prazo venceu com o pedido no ar. O servidor aceita como fila a dose que recusa na hora, então
    // só a resposta à repetição decide.
    if (naTela && !noPrimeiroEnvio(item.id) && éDose(item)) return true;
    concluir(item.id, erro);
    await marcar(dono, item.id, naTela && pedeConfirmacao(erro) ? null : recusado(item, erro));
    return true;
  }
  falhas = 0;
  const { ordem: _ordem, ...envio } = item;
  if (donoAtual() === dono && !descartados.has(item.id)) esperarConferencia({ ...envio, situacao: noPrimeiroEnvio(item.id) ? 'enviando' : 'pendente' });
  concluir(item.id, 'gravado');
  await marcar(dono, item.id, null);
  void conferir();
  return true;
}

function noPrimeiroEnvio(id: string): boolean {
  const curso = emCurso.get(id);
  return curso?.primeiro === true && curso.desfecho === undefined;
}

// Lê `emCurso` só aqui: a pessoa pode ter chamado `enviar` com o pedido já no ar.
function concluir(id: string, desfecho: Desfecho): void {
  const curso = emCurso.get(id);
  if (curso) curso.desfecho = desfecho;
}

function recusado(item: Guardado, erro: FalhaDaApi): Guardado {
  const motivo = { status: erro.status, codigo: erro.codigo, detalhe: erro.detalhe };
  return { ...item, situacao: 'recusado', motivo };
}

function éDose(item: Envio): boolean {
  return item.rota.endsWith('/doses');
}

function corpoDeRepeticao(item: Envio): object {
  return éDose(item) ? { ...item.corpo, origem: 'fila' } : item.corpo;
}

function éRecusa(erro: FalhaDaApi): boolean {
  return erro.status >= 400 && erro.status < 500 && erro.status !== 429 && !éNaoAutenticado(erro);
}

function pedeConfirmacao(erro: FalhaDaApi): boolean {
  return erro.status === 409 && PEDEM_CONFIRMACAO.includes(erro.codigo);
}

// Um 500 pode ser só daquele envio. Se prendesse a fila, um item ruim seguraria todo o cuidado.
function éFalhaSoDoItem(erro: unknown): boolean {
  return erro instanceof FalhaDaApi && erro.status >= 500 && !SERVIDOR_FORA.includes(erro.status);
}

// Na web, outra aba pode ter trocado o cookie. Só o servidor sabe de quem é a sessão.
async function sessaoAindaE(dono: string): Promise<boolean> {
  if (donoQuePodeEnviar() !== dono) return false;
  if (!web()) return true;
  try {
    const eu = await pedir<Eu>('GET', '/api/eu');
    return eu.usuario.id === dono && donoQuePodeEnviar() === dono;
  } catch {
    return false;
  }
}

// Leitura que falhou não diz se há item, então pede nova tentativa.
function agendar(): void {
  clearTimeout(relogio);
  if (!donoQuePodeEnviar()) return;
  if (leituraCompleta && ![...conhecidos.values()].some((i) => i.situacao === 'pendente')) return;
  const ms = Math.min(ESPERA_INICIAL_MS * 2 ** falhas, ESPERA_MAXIMA_MS);
  falhas++;
  relogio = setTimeout(() => void esvaziar(), ms);
}

// Sem Web Locks, vale só a ordem dentro da aba, e o mesmo id evita a duplicata no servidor.
function comTrava<T>(nome: string, tarefa: () => Promise<T>): Promise<T> {
  const travas = web() ? globalThis.navigator?.locks : undefined;
  return travas ? (travas.request(nome, tarefa) as Promise<T>) : tarefa();
}

async function emOutraAba(id: string): Promise<boolean> {
  const travas = web() ? globalThis.navigator?.locks : undefined;
  if (!travas) return false;
  return travas.request(`${TRAVA}:${id}`, { ifAvailable: true }, async (trava) => trava === null);
}

// Uma operação por vez no armazenamento, na ordem pedida.
function noAparelho<T>(tarefa: () => Promise<T>): Promise<T> {
  const feita = ultimaNoAparelho.then(tarefa);
  ultimaNoAparelho = feita.catch(() => undefined);
  return feita;
}

// Quem está pendente não muda: o servidor pode já ter gravado aquele corpo.
// Falha se não der para saber o que há na chave, ou se não houver espaço.
function guardar(dono: string, envio: Envio, curso: EmCurso): Promise<void> {
  return noAparelho(async () => {
    const { id, rota, corpo, feitoEm } = envio;
    const chave = chaveDe(dono, id);
    // Só para continuar a ordem. O que decide é a chave do próprio item.
    await ler(dono).catch(() => undefined);
    if ((await lerItem(chave, id))?.situacao === 'pendente') return;
    curso.primeiro = true;
    ultimaOrdem = Math.max(Date.now(), ultimaOrdem + 1);
    const novo: Guardado = { id, rota, corpo, feitoEm, ordem: ultimaOrdem, situacao: 'pendente' };
    await AsyncStorage.setItem(chave, JSON.stringify(novo));
    porGravar.delete(chave);
  });
}

// Nunca falha: o servidor já respondeu, e um aparelho cheio não pode prender os itens seguintes.
function marcar(dono: string, id: string, novo: Guardado | null): Promise<void> {
  porGravar.set(chaveDe(dono, id), novo);
  return atualizar(dono);
}

// O que sai é o item relido: a pessoa pode ter descartado ou corrigido. Sem conseguir ler, não envia.
async function relerPendente(dono: string, id: string): Promise<Guardado | undefined> {
  const item = await noAparelho(() => lerItem(chaveDe(dono, id), id)).catch(() => undefined);
  return item?.situacao === 'pendente' ? item : undefined;
}

function atualizar(dono = donoAtual()): Promise<void> {
  return noAparelho(async () => {
    if (dono) await ler(dono);
  }).catch(() => undefined);
}

// Chame só dentro de `noAparelho`. Toda leitura atualiza o retrato.
async function ler(dono: string): Promise<Guardado[]> {
  const prefixo = `${PREFIXO}${dono}:`;
  leituraCompleta = false;
  await gravarAtrasados(prefixo);
  const chaves = (await AsyncStorage.getAllKeys()).filter((c) => c.startsWith(prefixo));
  const lidos = new Map<string, Guardado>();
  let falhou = false;
  for (const chave of chaves) {
    const item = await lerItem(chave, chave.slice(prefixo.length)).catch(() => {
      falhou = true;
      return conhecidos.get(chave);
    });
    if (item) lidos.set(chave, item);
  }
  conhecidos = lidos;
  leituraCompleta = !falhou;
  const itens = [...lidos.values()].sort((a, b) => a.ordem - b.ordem || a.id.localeCompare(b.id));
  ultimaOrdem = Math.max(ultimaOrdem, itens.at(-1)?.ordem ?? 0);
  publicar(dono, itens);
  return itens;
}

// `undefined` quer dizer que o item não existe. Sem conseguir ler, lança: não sei é diferente de não há.
async function lerItem(chave: string, id: string): Promise<Guardado | undefined> {
  const atrasado = porGravar.get(chave);
  if (atrasado !== undefined) return atrasado ?? undefined;
  const texto = await AsyncStorage.getItem(chave);
  if (texto === null) return undefined;
  const item = interpretar(texto, id);
  if (!item) await separarIlegivel(chave, texto);
  return item;
}

async function gravarAtrasados(prefixo: string): Promise<void> {
  for (const [chave, novo] of [...porGravar]) {
    if (!chave.startsWith(prefixo)) continue;
    try {
      if (novo === null) await AsyncStorage.removeItem(chave);
      // Item descartado durante o envio não volta.
      else if ((await AsyncStorage.getItem(chave)) !== null) {
        await AsyncStorage.setItem(chave, JSON.stringify(novo));
      }
      porGravar.delete(chave);
    } catch {
      // Continua em `porGravar` até a próxima leitura.
    }
  }
}

// O original só sai do lugar depois da cópia. Sem espaço para copiar, ele fica onde está.
async function separarIlegivel(chave: string, texto: string): Promise<void> {
  try {
    await AsyncStorage.setItem(PREFIXO_ILEGIVEL + chave.slice(PREFIXO.length), texto);
    await AsyncStorage.removeItem(chave);
  } catch {
    // A próxima leitura tenta outra vez.
  }
}

function interpretar(texto: string, id: string): Guardado | undefined {
  try {
    const item = JSON.parse(texto) as Guardado;
    const valido =
      item.id === id &&
      ROTA.test(item.rota) &&
      (item.corpo as { id?: unknown }).id === id &&
      typeof item.feitoEm === 'string' &&
      Number.isFinite(item.ordem) &&
      (item.situacao === 'pendente' || (item.situacao === 'recusado' && typeof item.motivo?.codigo === 'string'));
    return valido ? item : undefined;
  } catch {
    return undefined;
  }
}

function publicar(dono: string, itens: Guardado[]): void {
  if (dono !== donoAtual()) return;
  const naFila = itens.map(({ ordem: _ordem, ...item }): EnvioNaFila =>
    noPrimeiroEnvio(item.id) ? { ...item, situacao: 'enviando' } : item,
  );
  separarChegadas(ultimaFila, naFila);
  ultimaFila = naFila;
  const pendentes = [...porConferir.values(), ...naFila];
  const igual =
    retrato.dono === dono && JSON.stringify(retrato.fila.pendentes) === JSON.stringify(pendentes);
  if (igual) return;
  retrato = { dono, fila: { ...VAZIA, pendentes } };
  avisar();
}

function separarChegadas(antes: EnvioNaFila[], agora: EnvioNaFila[]): void {
  const situacoes = new Map(agora.map(({ id, situacao }) => [id, situacao]));
  const chegadas = antes.filter((envio) => saiuDaEspera(envio, situacoes.get(envio.id)));
  for (const envio of chegadas) {
    // O recusado já aparece como recusado.
    if (situacoes.has(envio.id)) rotasPorConferir.add(envio.rota);
    else esperarConferencia(envio);
  }
  for (const id of situacoes.keys()) porConferir.delete(id);
  if (chegadas.length > 0) void conferir();
}

// O que esta aba gravou já está em `porConferir`. Aqui entra o que outra aba enviou.
function saiuDaEspera({ id, situacao }: EnvioNaFila, agora: EnvioNaFila['situacao'] | undefined): boolean {
  if (porConferir.has(id) || descartados.has(id)) return false;
  return situacao === 'pendente' && agora !== 'pendente' && agora !== 'enviando';
}

function esperarConferencia(envio: EnvioNaFila): void {
  porConferir.set(envio.id, { ...envio, gravado: true });
  rotasPorConferir.add(envio.rota);
}

// Uma conferência por vez: a segunda cancelaria a consulta da primeira.
function conferir(): Promise<void> {
  clearTimeout(relogioDaConferencia);
  if (rotasPorConferir.size > 0) conferencia ??= conferirTudo();
  return conferencia ?? Promise.resolve();
}

async function conferirTudo(): Promise<void> {
  while (rotasPorConferir.size > 0) {
    if (!(await conferirLote())) break;
  }
  // Na mesma volta do laço, para rota que chega agora não ficar sem conferência.
  conferencia = undefined;
}

// Devolve se dá para seguir. Sem conseguir ler, agenda outra tentativa.
async function conferirLote(): Promise<boolean> {
  const sessao = sessaoVista;
  const rotas = [...rotasPorConferir];
  rotasPorConferir.clear();
  // Item que chegar durante a consulta espera a próxima: esta pode ter saído antes dele.
  const lote = [...porConferir.keys()];
  const feita = await consultarRotas(rotas);
  // Outra pessoa entrou: o que se esperava era de quem saiu.
  if (sessao !== sessaoVista) return true;
  if (!feita) {
    rotas.forEach((rota) => rotasPorConferir.add(rota));
    for (const [id, envio] of porConferir) porConferir.set(id, { ...envio, situacao: 'pendente' });
    void atualizar();
    const ms = Math.min(ESPERA_INICIAL_MS * 2 ** falhasDaConferencia, ESPERA_MAXIMA_MS);
    falhasDaConferencia++;
    clearTimeout(relogioDaConferencia);
    relogioDaConferencia = setTimeout(() => void conferir(), ms);
    return false;
  }
  falhasDaConferencia = 0;
  for (const id of lote) porConferir.delete(id);
  await atualizar();
  return true;
}

async function consultarRotas(rotas: string[]): Promise<boolean> {
  try {
    await Promise.all([...conferentes].flatMap((conferente) => rotas.map((rota) => conferente(rota))));
    return true;
  } catch {
    return false;
  }
}

function esquecerConferencia(): void {
  clearTimeout(relogioDaConferencia);
  falhasDaConferencia = 0;
  porConferir.clear();
  rotasPorConferir.clear();
  descartados.clear();
  ultimaFila = [];
}

function avisar(): void {
  ouvintes.forEach((ouvinte) => ouvinte());
}
