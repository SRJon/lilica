// A família inteira no navegador, contra a API real. Os casos dividem o mesmo
// banco e executam em ordem. Quem sobe o ambiente é o e2e.sh.
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { expect, test } from '@playwright/test';

const ORIGEM = 'http://127.0.0.1:8080';
const TELEFONE = '11900000001';
const SENHA = process.env.LILICA_E2E_SENHA;
const CUIDADORAS = ['Célia Brumalva', 'Beatriz Quintalegre', 'Rosa Sobralinda'];
const PESSOA = 'Dona Lúcia';

test.describe.configure({ mode: 'serial', timeout: 90_000 });
test.use({ trace: 'off' });

// No fuso escolhido é meio-dia. Assim a prova vale a qualquer hora: nenhuma dose cai no dia seguinte.
const atraso = new Date().getUTCHours() - 12;
const FUSO = `Etc/GMT${atraso > 0 ? `+${atraso}` : atraso || ''}`;
const horario = (minutos) =>
  new Date(Date.now() + minutos * 60_000).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit', timeZone: FUSO });

// 08:00 vira 8h, e 08:05 vira 8h05, como na tela.
const horaCurta = (hora) => hora.replace(/^0(?=\d)/, '').replace(':', 'h').replace(/h00$/, 'h');

const paginas = {};
const problemas = [];
let navegador;
let paciente;

async function abrir(nome, largura = 390) {
  const contexto = await navegador.newContext({
    baseURL: ORIGEM,
    viewport: { width: largura, height: 844 },
    locale: 'pt-BR',
    timezoneId: 'America/Sao_Paulo',
    acceptDownloads: true,
  });
  contexto.setDefaultTimeout(15_000);
  const pagina = await contexto.newPage();
  pagina.on('pageerror', (erro) => problemas.push(`${nome}: ${erro.message}`));
  pagina.on('response', (resposta) => {
    if (resposta.status() >= 500) problemas.push(`${nome}: ${resposta.status()} em ${new URL(resposta.url()).pathname}`);
  });
  paginas[nome] = pagina;
  return pagina;
}

// Só prepara dado e confere o que a tela não mostra. O ato provado passa sempre pela tela.
async function api(pagina, metodo, caminho, corpo) {
  const resposta = await pagina.request.fetch(`${ORIGEM}/api${caminho}`, { method: metodo, data: corpo, headers: { Origin: ORIGEM } });
  const texto = await resposta.text();
  expect(resposta.ok(), `${metodo} ${caminho}: ${resposta.status()} ${texto}`).toBe(true);
  return texto ? JSON.parse(texto) : null;
}

const dele = (caminho) => `/pacientes/${paciente}${caminho}`;

async function remedioChamado(nome) {
  const { itens } = await api(paginas.marina, 'GET', dele('/remedios'));
  return itens.find((item) => item.nome === nome);
}

async function rolaNaHorizontal(pagina) {
  await expect(pagina.getByRole('heading').first()).toBeVisible();
  // Rota que deixou de existir passaria sem provar nada.
  await expect(pagina.getByText('Endereço não encontrado')).toBeHidden();
  await pagina.waitForLoadState('networkidle');
  return pagina.evaluate(() => {
    const fora = [...document.querySelectorAll('[data-testid],[role=button],button,a,input')].filter((elemento) => {
      const { left, right, width } = elemento.getBoundingClientRect();
      return width > 0 && (right > innerWidth + 1 || left < -1);
    });
    return document.documentElement.scrollWidth > innerWidth || fora.length > 0;
  });
}

async function escolher(pagina, rotulo, opcao) {
  await pagina.getByRole('combobox', { name: rotulo }).click();
  await pagina.getByRole('option', { name: opcao, exact: true }).click();
}

async function cadastrarRemedio(pagina, nome, embalagem, prazo) {
  await pagina.goto('/remedios/novo');
  await pagina.getByLabel('Nome', { exact: true }).fill(nome);
  await escolher(pagina, /Unidade/, 'Comprimido');
  await escolher(pagina, /Como é dado/, 'Boca');
  await pagina.getByLabel(/^Quanto vem na embalagem/).fill(String(embalagem));
  await pagina.getByRole('button', { name: /^Mais opções/ }).click();
  await pagina.getByLabel(/^Avisar a compra/).fill(String(prazo));
  await pagina.getByTestId('remedio-form-acao').click();
  await expect.poll(async () => (await remedioChamado(nome))?.nome).toBe(nome);
  return remedioChamado(nome);
}

async function comprar(pagina, remedio, embalagens) {
  await pagina.goto(`/remedios/${remedio.id}`);
  await pagina.getByRole('button', { name: 'Chegou remédio' }).click();
  await darEntrada(pagina, embalagens);
}

async function darEntrada(pagina, embalagens) {
  await pagina.getByTestId('remedio-estoque-quantidade').fill(String(embalagens));
  const gravou = pagina.waitForResponse((resposta) => resposta.request().method() === 'POST' && resposta.url().endsWith('/entradas'));
  await pagina.getByTestId('remedio-estoque-acao').click();
  expect((await gravou).status()).toBe(201);
  await expect(pagina.getByTestId('remedio-estoque-acao')).toBeHidden();
}

async function adicionarHorario(pagina, hora) {
  await pagina.getByTestId('remedio-prescricao-adicionar').click();
  await pagina.getByLabel('Hora', { exact: true }).fill(hora);
  await pagina.getByTestId('remedio-prescricao-hora-adicionar').click();
  await expect(pagina.getByTestId('remedio-prescricao-hora-adicionar')).toBeHidden();
}

async function salvarPrescricao(pagina, rota) {
  await pagina.getByTestId('remedio-prescricao-acao').click();
  const gravou = pagina.waitForResponse((resposta) => resposta.request().method() === 'POST' && resposta.url().endsWith(rota));
  // A folha ignora o toque logo depois de abrir, para o toque duplo não salvar sem conferência.
  await pagina.waitForTimeout(1500);
  await pagina.getByTestId('remedio-prescricao-salvar').click();
  expect((await gravou).status()).toBe(201);
  await expect(pagina.getByTestId('remedio-ficha-prescricao')).toBeVisible();
}

async function prescrever(pagina, remedio, horarios) {
  await pagina.goto(`/remedios/${remedio.id}`);
  await pagina.getByTestId('remedio-ficha-acao').click();
  await pagina.getByRole('combobox', { name: 'Tipo de dose' }).click();
  await pagina.getByRole('option', { name: /^Fixa/ }).click();
  await pagina.getByTestId('remedio-prescricao-quantidade').fill('1');
  await pagina.getByRole('button', { name: 'Todos os dias' }).click();
  await pagina.getByRole('radio', { name: 'Uso contínuo' }).click();
  for (const hora of horarios) await adicionarHorario(pagina, hora);
  await salvarPrescricao(pagina, '/prescricoes');
}

async function abrirProximaDose(pagina) {
  await pagina.goto('/');
  await pagina.getByTestId('hoje-proxima-dose').getByRole('button', { name: /Registrar dose/ }).first().click();
  await expect(pagina.getByTestId('dose-acao')).toBeVisible();
}

async function registrarAlmoco(pagina, quanto) {
  await pagina.goto('/registrar');
  await pagina.getByTestId('registrar-tipos').getByRole('radio', { name: 'Refeição' }).click();
  await escolher(pagina, /Qual refeição/, 'Almoço');
  await pagina.getByRole('radio', { name: quanto, exact: true }).click();
  const gravou = pagina.waitForResponse((resposta) => resposta.request().method() === 'POST' && resposta.url().endsWith('/registros'));
  await pagina.getByTestId('registrar-acao').click();
  expect((await gravou).status()).toBe(201);
}

async function dosesDadas() {
  const { itens } = await api(paginas.marina, 'GET', dele('/registros?tipo=dose'));
  return itens;
}

test.beforeAll(async ({ browser }) => {
  navegador = browser;
});

test.afterEach(async ({}, info) => {
  if (info.status === info.expectedStatus) return;
  for (const [nome, pagina] of Object.entries(paginas)) {
    await pagina.screenshot({ path: info.outputPath(`${nome}.png`), timeout: 5_000 }).catch(() => undefined);
  }
});

test('familia: RF-01, o responsável convida e três cuidadoras entram pelo link', async () => {
  const marina = await abrir('marina');
  await marina.goto('/entrar');
  await marina.getByTestId('entrar-telefone').fill(TELEFONE);
  await marina.getByTestId('entrar-senha').fill(SENHA);
  await marina.getByTestId('entrar-acao').click();
  await marina.getByTestId('hoje-plantao').or(marina.getByTestId('termo-acao')).first().waitFor();
  if (await marina.getByTestId('termo-acao').isVisible()) await marina.getByTestId('termo-acao').click();
  await expect(marina.getByTestId('hoje-plantao')).toBeVisible();

  const { pacientes } = await api(marina, 'GET', '/eu');
  expect(pacientes).toHaveLength(1);
  paciente = pacientes[0].id;
  const ficha = await api(marina, 'GET', dele(''));
  const { nome, nascimento, alergias, hora_resumo } = ficha;
  await api(marina, 'PUT', dele(''), { nome, nascimento, alergias, hora_resumo, fuso: FUSO });

  for (const [indice, cuidadora] of CUIDADORAS.entries()) {
    await marina.goto('/equipe');
    await marina.getByTestId('equipe-acao').click();
    await marina.getByRole('radio', { name: /^Cuidadora/ }).click();
    const criado = marina.waitForResponse((resposta) => resposta.url().endsWith('/convites'));
    await marina.getByRole('button', { name: 'Gerar link' }).click();
    const { link } = await (await criado).json();
    await expect(marina.getByText(link)).toBeVisible();

    // O convite aberto só existe aqui: o caso `largura` não o alcança.
    const pagina = await abrir(cuidadora, 360);
    await pagina.goto(link);
    await expect(pagina.getByTestId('convite-nome')).toBeVisible();
    expect(await rolaNaHorizontal(pagina), 'o convite rola na horizontal').toBe(false);
    await pagina.getByTestId('convite-nome').fill(cuidadora);
    await pagina.getByTestId('convite-telefone').fill(`1190000001${indice}`);
    await pagina.getByTestId('convite-senha').fill(randomUUID());
    await pagina.getByRole('checkbox', { name: /Li e aceito/ }).click();
    await pagina.getByTestId('convite-acao').click();
    await expect(pagina.getByTestId('hoje-plantao')).toBeVisible();
    await expect(pagina).toHaveURL(`${ORIGEM}/`);
  }
  await marina.goto('/equipe');
  await expect(marina.getByTestId('equipe-pessoa')).toHaveCount(4);
  for (const cuidadora of CUIDADORAS) await expect(marina.getByText(cuidadora, { exact: true })).toBeVisible();
});

test('dose e estoque: RF-05 e RF-06, a segunda confirmação vira conflito, com uma baixa', async () => {
  const { marina } = paginas;
  const [celia, beatriz] = CUIDADORAS.map((nome) => paginas[nome]);
  const losartana = await cadastrarRemedio(marina, 'Losartana 50 mg', 30, 7);
  await comprar(marina, losartana, 2);
  await prescrever(marina, losartana, [horario(3), horario(60), horario(120)]);

  await celia.goto('/');
  await celia.getByTestId('hoje-assumir').click();
  await expect(celia.getByTestId('hoje-plantao')).toContainText('Você está de plantão');

  // As duas abrem a mesma dose antes de qualquer uma salvar.
  await abrirProximaDose(celia);
  await abrirProximaDose(beatriz);
  await celia.getByTestId('dose-acao').click();
  await expect(celia.getByTestId('dose-acao')).toBeHidden();
  await beatriz.getByTestId('dose-acao').click();
  await expect.poll(async () => (await dosesDadas()).length).toBe(2);
  expect((await remedioChamado(losartana.nome)).saldo).toBe('59');

  await marina.goto('/');
  await marina.getByTestId('hoje-conflito').getByRole('button').click();
  await expect(marina.getByTestId('conflito-relato')).toHaveCount(2);
  await marina.getByRole('radio', { name: /^Foi a mesma dose/ }).click();
  await marina.getByTestId('conflito-acao').click();
  await expect(marina.getByTestId('hoje-conflito')).toBeHidden();
  expect((await remedioChamado(losartana.nome)).saldo).toBe('59');

  // RF-20: quem não está de plantão vê a dose registrada, dá outra e responde na hora.
  await beatriz.goto('/');
  await beatriz.getByRole('button', { name: /^Registrar dose: .*Losartana 50 mg\. Dada/ }).click();
  await beatriz.getByRole('button', { name: 'Foi dada outra dose' }).click();
  await beatriz.getByTestId('dose-acao').click();
  await expect(beatriz.getByTestId('dose-acao')).toBeHidden();
  await expect.poll(async () => (await remedioChamado(losartana.nome)).saldo).toBe('58');
  await expect(marina.getByTestId('hoje-conflito')).toBeHidden();

  // "Não sei" deixa a dúvida na ficha, sem baixar, e a ficha mostra cada movimento com o saldo.
  await celia.goto('/');
  await celia.getByRole('button', { name: /^Registrar dose: .*Losartana 50 mg\. Dada/ }).click();
  await celia.getByRole('button', { name: 'Não sei' }).click();
  await celia.getByTestId('dose-acao').click();
  await expect(celia.getByTestId('dose-acao')).toBeHidden();
  await marina.goto(`/remedios/${losartana.id}`);
  await expect(marina.getByTestId('remedio-ficha-conferir')).toContainText('o saldo passa a ser de 57 comprimidos');
  await marina.getByRole('button', { name: /^Entradas e saídas/ }).click();
  // A dose tem hora sem segundos: a compra do mesmo minuto fica acima dela, com o saldo final.
  await expect(marina.getByTestId('movimento').first()).toContainText('Saldo: 58 comprimidos');
  await expect(marina.getByTestId('movimento').filter({ hasText: 'Dose a mais' })).toHaveCount(1);
  await marina.getByTestId('remedio-ficha-conferir').getByRole('button').click();
  await marina.getByRole('radio', { name: /^Foi a mesma dose/ }).click();
  await marina.getByTestId('conflito-acao').click();
  await expect(marina.getByTestId('remedio-ficha-conferir')).toBeHidden();
  expect((await remedioChamado(losartana.nome)).saldo).toBe('58');
});

test('sem internet: RF-07, a dose feita sem rede chega uma vez depois', async () => {
  const celia = paginas[CUIDADORAS[0]];
  const antes = (await dosesDadas()).length;
  await abrirProximaDose(celia);
  // O pior caso: o servidor grava, e a resposta se perde. O reenvio não pode repetir a dose.
  const perdida = Promise.withResolvers();
  await celia.route('**/doses', async (rota) => {
    if (rota.request().method() !== 'POST') return rota.fallback();
    const resposta = await rota.fetch();
    await celia.context().setOffline(true);
    await rota.abort('internetdisconnected');
    perdida.resolve(resposta.status());
  });
  await celia.getByTestId('dose-acao').click();
  expect(await perdida.promise).toBe(201);
  await expect(celia.getByTestId('hoje-nao-enviado')).toContainText('1 registro');
  await celia.unroute('**/doses');

  // Sem rede desde o começo.
  // A dose guardada tem marca na lista, e a folha avisa antes de repetir.
  await celia.getByRole('button', { name: /^Registrar dose: .*Registrada neste aparelho, falta enviar$/ }).click();
  await expect(celia.getByText(/^Dose dada já guardada neste aparelho/)).toBeVisible();
  await celia.getByRole('button', { name: 'É a mesma dose' }).click();
  await celia.getByRole('button', { name: /^Registrar dose: .*Losartana 50 mg/ }).last().click();
  await celia.getByTestId('dose-acao').click();
  await expect(celia.getByTestId('hoje-nao-enviado')).toContainText('2 registros');
  expect((await dosesDadas()).length).toBe(antes + 1);

  await celia.context().setOffline(false);
  await expect(celia.getByTestId('hoje-nao-enviado')).toBeHidden({ timeout: 45_000 });
  const doses = await dosesDadas();
  expect(doses.length).toBe(antes + 2);
  expect(doses.filter(({ conflito, anulacao }) => conflito?.resolucao === null && !anulacao)).toEqual([]);
  expect((await remedioChamado('Losartana 50 mg')).saldo).toBe('56');
});

test('almoco divergente: RF-24, dois relatos opostos têm marca na lista e no resumo', async () => {
  const [celia, beatriz] = CUIDADORAS.map((nome) => paginas[nome]);
  await registrarAlmoco(celia, 'Tudo');
  await registrarAlmoco(beatriz, 'Nada');
  const { marina } = paginas;
  // Os dois relatos podem cair no mesmo minuto, e aí a ordem dos nomes varia.
  const ambas = /Célia Brumalva e Beatriz Quintalegre|Beatriz Quintalegre e Célia Brumalva/;
  await marina.goto('/linha-do-tempo');
  const resumo = marina.getByTestId('linha-do-tempo-resumo');
  await expect(resumo.getByText(new RegExp(`^Almoço: relatos diferentes, (${ambas.source})$`))).toBeVisible();
  await marina.getByTestId('linha-do-tempo-completo').click();
  await expect(resumo.getByText('Célia Brumalva: comeu tudo')).toBeVisible();
  await expect(resumo.getByText('Beatriz Quintalegre: comeu nada')).toBeVisible();
  const divergentes = marina.getByTestId('linha-do-tempo-item').filter({ hasText: 'Relatos diferentes' });
  await expect(divergentes).toHaveCount(2);
  for (const item of await divergentes.all()) await expect(item).toContainText(ambas);

  // Anular um dos relatos tira a marca dos dois lugares, e o anulado continua na lista.
  await marina.getByRole('button', { name: /^Marcar como errado: Almoço: comeu nada/ }).click();
  await marina.getByTestId('anular-motivo').fill('Era o almoço de ontem');
  await marina.getByTestId('anular-acao').click();
  await expect(divergentes).toHaveCount(0);
  await expect(resumo.getByText(/relatos diferentes/)).toBeHidden();
  const anulado = marina.getByTestId('linha-do-tempo-item').filter({ hasText: 'Era o almoço de ontem' });
  await expect(anulado).toBeFocused();
  await expect(marina.getByText(/^Marcado como errado por Marina Valdoreste .*: Era o almoço de ontem$/)).toBeVisible();
});

test('comecar agora: RF-19, a dose já dada não volta como pendente', async () => {
  const { marina } = paginas;
  const nome = 'Enalapril 10 mg';
  const remedio = await cadastrarRemedio(marina, nome, 30, 7);
  await comprar(marina, remedio, 2);
  const [dada, depois] = [horario(3), horario(180)];
  await prescrever(marina, remedio, [dada]);
  await abrirProximaDose(marina);
  await expect(marina.getByTestId('folha')).toContainText(nome);
  await marina.getByTestId('dose-acao').click();
  await expect(marina.getByTestId('dose-acao')).toBeHidden();

  const doDia = async () => (await api(marina, 'GET', dele('/doses'))).doses.filter((dose) => dose.remedio_id === remedio.id);
  await expect.poll(async () => (await doDia()).map(({ situacao }) => situacao)).toEqual(['dada']);
  await marina.goto(`/remedios/${remedio.id}`);
  await marina.getByTestId('remedio-ficha-acao').click();
  await marina.getByTestId('remedio-prescricao-quantidade').fill('2');
  await adicionarHorario(marina, depois);
  await marina.getByRole('radio', { name: /^Começar agora/ }).click();
  await expect(marina.getByTestId('remedio-prescricao-dadas')).toContainText(horaCurta(dada));
  const faltam = marina.getByTestId('remedio-prescricao-faltam');
  await faltam.getByRole('checkbox', { name: new RegExp(`^${horaCurta(depois)}`) }).setChecked(true);
  await expect(faltam.getByRole('checkbox', { name: new RegExp(`^${horaCurta(dada)}`) })).not.toBeChecked();
  await marina.getByLabel('Motivo da alteração').fill('Médico dobrou a dose');
  await salvarPrescricao(marina, '/alterar');
  expect((await doDia()).map(({ situacao, quantidade }) => [situacao, quantidade])).toEqual([
    ['dada', '1'],
    ['pendente', '2'],
  ]);
  await marina.goto('/');
  const proxima = marina.getByTestId('hoje-proxima-dose');
  await expect(proxima).toContainText(nome);
  await expect(proxima.getByRole('button', { name: /Registrar dose/ })).toHaveCount(1);
  await expect(marina.getByTestId('hoje-atrasadas')).toContainText('Nenhuma dose atrasada');
});

test('reposicao: RF-09, remédio baixo abre uma reposição, alguém assume, e a compra encerra', async () => {
  const { marina } = paginas;
  const celia = paginas[CUIDADORAS[0]];
  const metformina = await cadastrarRemedio(marina, 'Metformina 850 mg', 4, 7);
  await comprar(marina, metformina, 1);
  await prescrever(marina, metformina, [horario(3), horario(240)]);
  const abertas = async () =>
    (await api(marina, 'GET', dele('/reposicoes'))).itens.filter(({ remedio_id }) => remedio_id === metformina.id);
  await expect.poll(async () => (await abertas()).length).toBe(1);
  const [{ id }] = await abertas();

  // A dose dada com o remédio já baixo continua na mesma reposição.
  await abrirProximaDose(celia);
  await expect(celia.getByTestId('folha')).toContainText('Metformina 850 mg');
  await celia.getByTestId('dose-acao').click();
  await expect(celia.getByTestId('dose-acao')).toBeHidden();
  expect((await abertas()).map((aberta) => aberta.id)).toEqual([id]);

  await celia.goto('/remedios');
  await celia.getByTestId('remedios-reposicoes').click();
  const compraDe = (pagina) => pagina.getByTestId('reposicao-item').filter({ hasText: 'Metformina 850 mg' });
  await compraDe(celia).getByRole('button', { name: 'Assumir a compra de Metformina 850 mg' }).click();
  await expect(compraDe(celia).getByTestId('reposicao-responsavel')).toHaveText('Você assumiu a compra');
  await marina.goto('/reposicoes');
  await expect(compraDe(marina).getByTestId('reposicao-responsavel')).toHaveText('Célia Brumalva assumiu a compra');

  // A compra encerra a primeira. Se ela não basta, outra abre, sem responsável.
  await comprar(marina, metformina, 1);
  await expect.poll(async () => (await abertas()).length).toBe(1);
  expect((await abertas())[0].id).not.toBe(id);
  await marina.goto('/reposicoes');
  await expect(compraDe(marina).getByTestId('reposicao-responsavel')).toHaveText('Ninguém assumiu a compra');
  await compraDe(marina).getByRole('button', { name: 'Registrar compra de Metformina 850 mg' }).click();
  await darEntrada(marina, 10);
  await expect.poll(async () => (await abertas()).length).toBe(0);
  await marina.goto('/reposicoes');
  await expect(marina.getByTestId('reposicao-vazia')).toBeVisible();
});

test('parar de usar: RF-39, RF-42, RF-44 e RF-47, a dose sem rede entra, e o remédio volta', async () => {
  const { marina } = paginas;
  const celia = paginas[CUIDADORAS[0]];
  const nome = 'Dipirona 500 mg';
  const [antes, depois] = [horario(60), horario(120)];
  const remedio = await cadastrarRemedio(marina, nome, 20, 5);
  await comprar(marina, remedio, 1);
  await prescrever(marina, remedio, [antes, depois]);
  const naLista = (pagina) => pagina.getByRole('button', { name: new RegExp(`^Registrar dose: .*${nome}`) });
  const parar = async (motivo) => {
    await marina.goto(`/remedios/${remedio.id}`);
    await marina.getByTestId('remedio-ficha-parar').click();
    // Sem motivo não para (RF-56).
    await marina.getByTestId('remedio-parar-acao').click();
    expect((await remedioChamado(nome))?.id).toBe(remedio.id);
    await marina.getByRole('radio', { name: motivo }).click();
    const gravou = marina.waitForResponse((resposta) => resposta.request().method() === 'POST' && resposta.url().endsWith('/paradas'));
    await marina.getByRole('button', { name: `Parar ${nome}` }).click();
    expect((await gravou).status()).toBe(201);
    await expect(marina.getByTestId('remedio-parado')).toContainText('Marina Valdoreste');
    await expect(marina.getByTestId('remedio-parado')).toContainText(motivo);
  };

  // A cuidadora dá a dose sem rede, e o remédio para antes de o registro chegar.
  await celia.goto('/');
  await expect(naLista(celia)).toHaveCount(2);
  await celia.context().setOffline(true);
  await naLista(celia).first().click();
  await celia.getByTestId('dose-acao').click();
  await expect(celia.getByTestId('hoje-nao-enviado')).toContainText('1 registro');
  await parar('O médico mandou parar');

  // Sai da lista em uso e de Hoje, e a equipe vê o que parou.
  expect(await remedioChamado(nome)).toBeUndefined();
  await marina.goto('/');
  await expect(marina.getByTestId('hoje-parado')).toContainText(nome);
  await expect(naLista(marina)).toHaveCount(0);

  // O registro atrasado entra uma vez e baixa uma vez.
  const registradas = async () => (await dosesDadas()).filter((dose) => JSON.stringify(dose).includes(nome)).length;
  await celia.context().setOffline(false);
  await expect(celia.getByTestId('hoje-nao-enviado')).toBeHidden({ timeout: 45_000 });
  await expect.poll(registradas).toBe(1);

  await marina.goto('/remedios');
  await marina.getByTestId('remedios-parados').getByRole('button', { name: /^Parados/ }).click();
  await marina.getByTestId('remedios-item').filter({ hasText: nome }).click();
  await marina.getByTestId('remedio-parado-desfazer').click();
  await expect(marina.getByTestId('remedio-parado')).toBeHidden();
  expect((await remedioChamado(nome)).saldo).toBe('19');
  await marina.goto('/');
  // A dose dada segue dada, e só a outra continua por registrar.
  await expect(marina.getByTestId('hoje-parado')).toBeHidden();
  await expect(naLista(marina).last()).toBeVisible();

  // De novo parado, volta com a dose nova.
  await parar('O tratamento acabou');
  await marina.getByTestId('remedio-parado-voltar').click();
  await marina.getByRole('combobox', { name: 'Tipo de dose' }).click();
  await marina.getByRole('option', { name: /^Fixa/ }).click();
  await marina.getByTestId('remedio-prescricao-quantidade').fill('2');
  await marina.getByRole('button', { name: 'Todos os dias' }).click();
  await marina.getByRole('radio', { name: 'Uso contínuo' }).click();
  await adicionarHorario(marina, depois);
  await salvarPrescricao(marina, '/prescricoes');
  expect((await remedioChamado(nome)).saldo).toBe('19');
  const ficha = await api(marina, 'GET', dele(`/remedios/${remedio.id}`));
  expect(ficha.parada).toBeNull();
  expect(ficha.prescricoes.filter(({ encerrada_em }) => encerrada_em === null)).toHaveLength(1);
});

test('largura: RF-18, nenhuma tela rola na horizontal em 360 px', async () => {
  const { marina } = paginas;
  await marina.setViewportSize({ width: 360, height: 740 });
  const estouros = [];
  const conferir = async (pagina, rota) => {
    await pagina.goto(rota);
    if (await rolaNaHorizontal(pagina)) estouros.push(rota);
  };
  const { id } = await remedioChamado('Losartana 50 mg');
  const doRemedio = ['', '/cadastro', '/prescricao?modo=nova', '/estoque?modo=entrada', '/estoque?modo=contagem', '/parar'];
  const ROTAS = ['/', '/linha-do-tempo', '/registrar', '/remedios', '/remedios/novo', '/reposicoes', '/mais', '/equipe', '/equipe/paciente', '/termo']
    .concat(doRemedio.map((final) => `/remedios/${id}${final}`));
  for (const rota of ROTAS) await conferir(marina, rota);
  const visita = await abrir('visita', 360);
  for (const rota of ['/entrar', '/convite#invalido']) await conferir(visita, rota);
  expect(estouros).toEqual([]);
});

test('removida: RF-13, a cuidadora removida cai em Entrar', async () => {
  const { marina } = paginas;
  const nome = CUIDADORAS[2];
  const rosa = paginas[nome];
  await rosa.goto('/');
  await expect(rosa.getByTestId('hoje-plantao')).toBeVisible();
  await marina.goto('/equipe');
  await marina.getByRole('button', { name: `Opções de ${nome}` }).click();
  await marina.getByRole('button', { name: 'Remover da equipe' }).click();
  await marina.getByRole('button', { name: 'Remover', exact: true }).click();
  await expect(marina.getByRole('button', { name: `Reativar ${nome}` })).toBeVisible();
  await rosa.reload();
  await expect(rosa.getByTestId('entrar-acao')).toBeVisible();
  await expect(rosa).toHaveURL(/\/entrar/);
});

test('exportar e apagar: RF-14, o arquivo baixa, e depois a pessoa some', async () => {
  const { marina } = paginas;
  await marina.goto('/equipe/paciente');
  const baixou = marina.waitForEvent('download');
  await marina.getByTestId('paciente-dados-exportar').click();
  const { tabelas } = JSON.parse(await readFile(await (await baixou).path(), 'utf8'));
  expect(tabelas.registros.length).toBeGreaterThanOrEqual(7);
  expect(tabelas.remedios.map(({ nome }) => nome).sort()).toEqual(['Dipirona 500 mg', 'Enalapril 10 mg', 'Losartana 50 mg', 'Metformina 850 mg']);
  // As duas paradas da Dipirona saem no arquivo, uma desfeita e uma encerrada por dose nova (RF-54).
  expect(tabelas.paradas.map(({ motivo, desfeita }) => [motivo, desfeita]).sort()).toEqual([['O médico mandou parar', true], ['O tratamento acabou', false]]);
  expect(JSON.stringify(tabelas)).not.toMatch(/senha|argon2|token/i);

  await marina.getByTestId('paciente-dados-apagar').click();
  await marina.getByLabel('Nome da pessoa cuidada').fill(PESSOA);
  await marina.getByLabel('Sua senha').fill(SENHA);
  await marina.getByRole('button', { name: 'Apagar para sempre' }).click();
  await expect(marina.getByRole('button', { name: 'Concluir' })).toBeVisible();
  // A conta pode cair junto. As duas respostas servem: sem sessão, ou sem a pessoa.
  for (const pagina of [marina, paginas[CUIDADORAS[0]]]) {
    const resposta = await pagina.request.get(`${ORIGEM}/api${dele('')}`);
    expect([401, 404]).toContain(resposta.status());
  }
  await marina.getByRole('button', { name: 'Concluir' }).click();
  await expect(marina.getByText(PESSOA)).toBeHidden();
});

test('nenhum erro de tela nem do servidor no caminho todo', () => {
  expect(problemas).toEqual([]);
});
