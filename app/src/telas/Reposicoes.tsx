import { useCallback, useEffect, useRef, useState, type Ref } from 'react';
import { Platform, StyleSheet, View } from 'react-native';
import { useFocusEffect, useRouter } from 'expo-router';
import { useQueryClient } from '@tanstack/react-query';
import { FalhaDaApi, pedir, usarPaciente } from '../api/cliente';
import { deixaDuvida } from '../api/duvida';
import { usarReposicoes } from '../api/consultas';
import { usarSessao } from '../api/sessao';
import type { components } from '../api/tipos';
import { Aviso } from '../componentes/Aviso';
import { Botao } from '../componentes/Botao';
import { Estado } from '../componentes/Estado';
import { Folha } from '../componentes/Folha';
import { usarRecado } from '../componentes/Recado';
import { RegiaoViva } from '../componentes/RegiaoViva';
import { Tela, type RolagemDaTela } from '../componentes/Tela';
import { Texto } from '../componentes/Texto';
import { diaEHora, horaCurta } from '../formato/tempo';
import { usarLetraGrande } from '../tema/escala';
import { usarTema } from '../tema/tema';
import { tokens } from '../tema/tokens';
import { usarAgora } from './agora';
import { LARGURA_DO_PRAZO, prazoDe } from './Remedios';

type Reposicao = components['schemas']['Reposicao'];
type ListaDeReposicoes = components['schemas']['ListaDeReposicoes'];
type Pessoa = components['schemas']['Pessoa'];
type Acao = 'assumir' | 'receita';
type Destino = 'responsavel' | 'falha';
// `recado` é o texto de quem já saiu da tela, quando não é o da ação.
type Falha = Dito & { acao: Acao; responsavel?: string; fixa?: true; recado?: string };
type Dito = { titulo: string; frase: string };
// A que terminou fica no lugar dela até a pessoa sair, para dizer o que houve. Com uma tentativa sem
// resposta, ela também não some calada quando sai da lista.
type Acompanhada = { reposicao: Reposicao; indice: number; terminou: boolean };

const CONSULTAS = ['reposicoes'] as const;
const MUDAM_COM_A_REPOSICAO = ['reposicoes', 'remedios'] as const;
const DIA_MS = 86_400_000;
const SITUACAO: Record<Reposicao['situacao'], string> = {
  aberta: 'Aberta',
  receita_solicitada: 'Receita solicitada',
  comprada: 'Comprada',
  dispensada: 'Dispensada',
};
// O foco por código: na web pede tabIndex, e no Android, elemento acessível.
const RECEBE_FOCO = Platform.OS === 'web' ? ({ tabIndex: -1 } as const) : { accessible: true };

export function Reposicoes() {
  const { id: paciente, fuso } = usarPaciente();
  const roteador = useRouter();
  const eu = usarSessao().eu?.usuario.id;
  const reposicoes = usarReposicoes(paciente);
  const hoje = diaEHora(usarAgora(paciente, CONSULTAS), fuso).dia;
  const { rolagem, foco } = usarFocoDaTela();
  const [acompanhadas, setAcompanhadas] = useState<Acompanhada[]>([]);
  const naLista = new Set(reposicoes.data?.itens.map(({ id }) => id));
  const encerradas = acompanhadas.filter(({ reposicao, terminou }) => terminou || !naLista.has(reposicao.id));
  const acompanhar = (nova: Acompanhada) => setAcompanhadas((atuais) => [...atuais.filter(({ reposicao }) => reposicao.id !== nova.reposicao.id), nova]);
  const voltar = () => roteador.dismissTo('/remedios');
  const emCurso = (lista: ListaDeReposicoes) => lista.itens.filter(({ id }) => !encerradas.some(({ reposicao }) => reposicao.id === id));

  return (
    <Tela
      titulo="Reposição"
      apoio={reposicoes.data?.itens.length ? 'A reposição termina quando a compra entra no estoque.' : undefined}
      volta={{ rotulo: 'Remédios', aoTocar: voltar }}
      rolagem={rolagem}
    >
      <Estado consulta={reposicoes} fuso={fuso} vazio={{ quando: () => false, titulo: '', frase: '' }}>
        {(lista: ListaDeReposicoes) => (
          <View style={estilo.pilha}>
            {comEncerradas(emCurso(lista), encerradas).map((reposicao, indice) => (
              <Item
                key={reposicao.id}
                reposicao={reposicao}
                terminou={encerradas.some((encerrada) => encerrada.reposicao.id === reposicao.id)}
                eu={eu}
                contexto={{ fuso, hoje }}
                foco={foco}
                aoTerminar={() => acompanhar({ reposicao, indice, terminou: true })}
                aoDuvidar={() => acompanhar({ reposicao, indice, terminou: false })}
              />
            ))}
            {emCurso(lista).length === 0 ? (
              <View testID="reposicao-vazia" style={estilo.vazia}>
                <Texto papel="titulo" forte>
                  Nenhuma compra em curso
                </Texto>
                <Texto papel="base">O app abre uma quando um remédio chega ao prazo de aviso.</Texto>
                <Botao rotulo="Ver remédios" aoTocar={voltar} />
              </View>
            ) : null}
          </View>
        )}
      </Estado>
    </Tela>
  );
}

function comEncerradas(emCurso: Reposicao[], encerradas: Acompanhada[]): Reposicao[] {
  const todas = [...emCurso];
  for (const { reposicao, indice } of [...encerradas].sort((a, b) => a.indice - b.indice)) todas.splice(indice, 0, reposicao);
  return todas;
}

interface FocoDaTela {
  emFoco: () => boolean;
  tocou: (id: string) => void;
  // Só leva o foco se a pessoa continua nesta tela e neste item.
  levar: (id: string, trecho: View | null) => void;
}

function usarFocoDaTela() {
  const rolagem = useRef<RolagemDaTela>(null);
  const emFoco = useRef(false);
  const ultimoTocado = useRef<string | null>(null);
  useFocusEffect(
    useCallback(() => {
      emFoco.current = true;
      return () => {
        emFoco.current = false;
      };
    }, []),
  );
  const [foco] = useState<FocoDaTela>(() => ({
    emFoco: () => emFoco.current,
    tocou: (id) => {
      ultimoTocado.current = id;
    },
    levar: (id, trecho) => {
      if (trecho && emFoco.current && ultimoTocado.current === id) rolagem.current?.irAte(trecho);
    },
  }));
  return { rolagem, foco };
}

interface ItemProps {
  reposicao: Reposicao;
  terminou: boolean;
  eu: string | undefined;
  contexto: { fuso: string; hoje: string };
  foco: FocoDaTela;
  aoTerminar: () => void;
  aoDuvidar: () => void;
}

function Item({ reposicao, terminou, eu, contexto, foco, aoTerminar, aoDuvidar }: ItemProps) {
  const { cores } = usarTema();
  const focoDoItem = usarFocoDoItem(reposicao.id, foco);
  const envio = usarEnvio({ reposicao, eu, foco, irA: focoDoItem.irA, aoTerminar, aoDuvidar });
  return (
    <View testID="reposicao-item" style={[estilo.item, { backgroundColor: cores.superficie, borderColor: cores.linha }]}>
      <Cabecalho reposicao={reposicao} terminou={terminou} contexto={contexto} />
      {terminou ? null : (
        <>
          <Responsavel trecho={focoDoItem.responsavel} responsavel={reposicao.responsavel} eu={eu} />
          <Acoes reposicao={reposicao} eu={eu} envio={envio} foco={foco} folha={focoDoItem.folha} />
        </>
      )}
      {/* Embaixo dos botões: o aviso que entra não os empurra para baixo do dedo. */}
      <AvisoDoItem trecho={focoDoItem.falha} terminou={terminou} falha={envio.falha} />
    </View>
  );
}

function Cabecalho({ reposicao, terminou, contexto }: Pick<ItemProps, 'reposicao' | 'terminou' | 'contexto'>) {
  const { cores } = usarTema();
  const empilha = usarLetraGrande();
  const prazo = prazoDe(reposicao);
  const acabou = prazo?.numero === 0;
  const cor = acabou ? 'vermelha' : 'sobre-marca';
  const desde = `${SITUACAO[reposicao.situacao]} ${tempoDesde(reposicao.situacao_desde, contexto)}`;
  return (
    <View style={[estilo.cabecalho, empilha ? estilo.empilhado : null]}>
      {terminou ? null : (
        <View testID="reposicao-prazo" style={[estilo.prazo, { backgroundColor: cores[acabou ? 'vermelha-fraca' : 'marca'] }]}>
          {prazo ? (
            <Texto papel="dado" cor={cor}>
              {String(prazo.numero)}
            </Texto>
          ) : null}
          <Texto papel="menor" cor={cor}>
            {prazo?.unidade ?? 'Sem previsão'}
          </Texto>
        </View>
      )}
      <View style={empilha ? null : estilo.flexivel}>
        <Texto papel="titulo" forte>
          {reposicao.remedio_nome}
        </Texto>
        {terminou ? null : (
          <View testID="reposicao-situacao">
            <Texto papel="menor" cor="texto-2">
              {reposicao.exige_receita ? `${desde}. Exige receita` : desde}
            </Texto>
          </View>
        )}
      </View>
    </View>
  );
}

function tempoDesde(instante: string, { fuso, hoje }: ItemProps['contexto']): string {
  const { dia, hora } = diaEHora(instante, fuso);
  const dias = Math.round((Date.parse(hoje) - Date.parse(dia)) / DIA_MS);
  // Aparelho atrasado vê o futuro: para quem lê, ainda é hoje.
  if (dias <= 0) return `hoje, às ${horaCurta(hora)}`;
  return dias === 1 ? `ontem, às ${horaCurta(hora)}` : `há ${dias} dias`;
}

function quemAssumiu(responsavel: Pessoa | null, eu: string | undefined): string {
  if (!responsavel) return 'Ninguém assumiu a compra';
  return `${responsavel.id === eu ? 'Você' : responsavel.nome} assumiu a compra`;
}

function Responsavel({ trecho, responsavel, eu }: { trecho: Ref<View>; responsavel: Pessoa | null; eu: string | undefined }) {
  const { cores } = usarTema();
  return (
    <View
      ref={trecho}
      {...RECEBE_FOCO}
      testID="reposicao-responsavel"
      style={responsavel ? null : [estilo.ninguem, { backgroundColor: cores.marca }]}
    >
      <Texto papel="base" cor={responsavel ? 'texto' : 'sobre-marca'}>
        {quemAssumiu(responsavel, eu)}
      </Texto>
    </View>
  );
}

interface AcoesProps {
  reposicao: Reposicao;
  eu: string | undefined;
  envio: Envio;
  foco: FocoDaTela;
  folha: FolhaDoItem;
}

// `Assumir` fica por último: quando ele some, nenhum outro botão sobe para baixo do dedo.
function Acoes({ reposicao, eu, envio, foco, folha }: AcoesProps) {
  const roteador = useRouter();
  const { id, remedio_id, remedio_nome: nome, responsavel } = reposicao;
  const minha = responsavel !== null && responsavel.id === eu;
  const { enviando, enviar } = envio;
  return (
    <View style={estilo.acoes}>
      <Botao
        tipo={minha ? 'cheio' : 'contorno'}
        rotulo="Registrar compra"
        nomeAcessivel={`Registrar compra de ${nome}`}
        aoTocar={() => roteador.push(`/remedios/${encodeURIComponent(remedio_id)}/estoque?modo=entrada`)}
        testID={minha ? 'reposicao-acao' : 'reposicao-comprar'}
      />
      <Receita
        reposicao={reposicao}
        envio={envio}
        aoTocar={() => {
          foco.tocou(id);
          void enviar('receita');
        }}
      />
      {minha ? null : (
        <Assumir
          nome={nome}
          responsavel={responsavel}
          ocupado={enviando === 'assumir'}
          desabilitado={enviando === 'receita'}
          folha={folha}
          aoTocar={() => foco.tocou(id)}
          aoAssumir={() => void enviar('assumir')}
        />
      )}
    </View>
  );
}

function Receita({ reposicao, envio, aoTocar }: { reposicao: Reposicao; envio: Envio; aoTocar: () => void }) {
  if (reposicao.exige_receita && reposicao.situacao === 'aberta') {
    return (
      <Botao
        rotulo="Já pedi a receita"
        nomeAcessivel={`Já pedi a receita de ${reposicao.remedio_nome}`}
        ocupado={envio.enviando === 'receita'}
        desabilitado={envio.enviando === 'assumir'}
        aoTocar={aoTocar}
        testID="reposicao-receita"
      />
    );
  }
  // Ocupa o lugar do botão tocado: sem isto, `Assumir` subiria para baixo do dedo.
  if (!envio.pediuReceita) return null;
  return (
    <View testID="reposicao-receita-feita" style={estilo.receitaFeita}>
      <Texto papel="menor" cor="texto-2">
        Receita marcada como solicitada
      </Texto>
    </View>
  );
}

interface AssumirProps {
  nome: string;
  responsavel: Pessoa | null;
  ocupado: boolean;
  desabilitado: boolean;
  folha: FolhaDoItem;
  aoTocar: () => void;
  aoAssumir: () => void;
}

function Assumir({ nome, responsavel, ocupado, desabilitado, folha, aoTocar, aoAssumir }: AssumirProps) {
  if (!responsavel) {
    return (
      <Botao
        tipo="cheio"
        rotulo="Assumir"
        nomeAcessivel={`Assumir a compra de ${nome}`}
        ocupado={ocupado}
        desabilitado={desabilitado}
        aoTocar={() => {
          aoTocar();
          aoAssumir();
        }}
        testID="reposicao-acao"
      />
    );
  }
  return (
    <TomarOLugar
      // Outro responsável no meio da confirmação: a pergunta já não é a mesma, e a folha fecha.
      key={responsavel.id}
      nome={nome}
      responsavel={responsavel}
      ocupado={ocupado}
      desabilitado={desabilitado}
      folha={folha}
      aoTocar={aoTocar}
      aoAssumir={aoAssumir}
    />
  );
}

function TomarOLugar({ nome, responsavel, ocupado, desabilitado, folha, aoTocar, aoAssumir }: AssumirProps & { responsavel: Pessoa }) {
  const [aberta, setAberta] = useState(false);
  const rotulo = `Assumir no lugar de ${responsavel.nome}`;
  return (
    <>
      <Botao
        rotulo={rotulo}
        nomeAcessivel={`${rotulo} a compra de ${nome}`}
        ocupado={ocupado}
        desabilitado={desabilitado}
        aoTocar={() => {
          aoTocar();
          folha.abriu();
          setAberta(true);
        }}
        testID="reposicao-acao"
      />
      <Folha aberta={aberta} titulo="Assumir a compra" aoFechar={() => setAberta(false)} aoSair={folha.saiu}>
        <View style={estilo.pilha}>
          <Texto papel="base">
            {`${responsavel.nome} já assumiu a compra de ${nome}. Combine antes, para o remédio não ser comprado duas vezes.`}
          </Texto>
          <Botao rotulo={`Deixar com ${responsavel.nome}`} aoTocar={() => setAberta(false)} />
          <Botao
            tipo="cheio"
            rotulo={rotulo}
            aoTocar={() => {
              setAberta(false);
              aoAssumir();
            }}
          />
        </View>
      </Folha>
    </>
  );
}

function AvisoDoItem({ trecho, terminou, falha }: { trecho: Ref<View>; terminou: boolean; falha: Falha | null }) {
  const dito = terminou
    ? { titulo: 'Esta reposição já terminou', frase: 'A compra entrou no estoque, ou o remédio saiu do prazo de aviso.' }
    : falha;
  return (
    <View ref={trecho} testID="reposicao-falha" {...(dito ? RECEBE_FOCO : {})} style={dito ? estilo.aviso : null}>
      <RegiaoViva urgente>
        {dito ? (
          <Aviso tipo={terminou ? 'marca' : 'atraso'} titulo={dito.titulo}>
            {dito.frase}
          </Aviso>
        ) : null}
      </RegiaoViva>
    </View>
  );
}

interface FolhaDoItem {
  abriu: () => void;
  saiu: () => void;
}

// Ao fechar, a folha devolve o foco a quem a abriu. O pedido de foco espera por isso.
function usarFocoDoItem(id: string, foco: FocoDaTela) {
  const responsavel = useRef<View>(null);
  const falha = useRef<View>(null);
  const pendente = useRef<Destino | null>(null);
  const comFolha = useRef(false);
  const [pedido, setPedido] = useState(0);
  const cumprir = useCallback(() => {
    const destino = pendente.current;
    if (!destino || comFolha.current) return;
    pendente.current = null;
    foco.levar(id, (destino === 'falha' ? falha : responsavel).current);
  }, [foco, id]);
  // Depois de o texto novo entrar na tela.
  useEffect(cumprir, [cumprir, pedido]);
  const [folha] = useState<FolhaDoItem>(() => ({
    abriu: () => {
      comFolha.current = true;
    },
    saiu: () => {
      comFolha.current = false;
      cumprir();
    },
  }));
  const irA = useCallback((destino: Destino) => {
    pendente.current = destino;
    setPedido((antes) => antes + 1);
  }, []);
  return { responsavel, falha, folha, irA };
}

interface EnvioProps {
  reposicao: Reposicao;
  eu: string | undefined;
  foco: FocoDaTela;
  irA: (destino: Destino) => void;
  aoTerminar: () => void;
  aoDuvidar: () => void;
}

type Envio = ReturnType<typeof usarEnvio>;

function usarEnvio({ reposicao, eu, foco, irA, aoTerminar, aoDuvidar }: EnvioProps) {
  const { id: paciente } = usarPaciente();
  const consultas = useQueryClient();
  const mostraRecado = usarRecado();
  const [enviando, setEnviando] = useState<Acao | null>(null);
  const [falha, setFalha] = useState<Falha | null>(null);
  const [pediuReceita, setPediuReceita] = useState(false);
  // Trava síncrona: dois toques no mesmo instante não chegam a enviar duas vezes.
  const travado = useRef(false);
  // Ações com tentativa sem resposta: o servidor pode ter gravado.
  const incertas = useRef(new Set<Acao>());
  const montado = useRef(true);
  const nome = reposicao.remedio_nome;
  const rota = `/api/pacientes/${encodeURIComponent(paciente)}/reposicoes`;

  useEffect(() => {
    montado.current = true;
    return () => {
      montado.current = false;
    };
  }, []);

  // A consulta mostrou o que a tentativa não soube dizer: o aviso já não vale.
  const vencida = falha !== null && falhaVencida(falha, reposicao);
  useEffect(() => {
    if (!vencida) return;
    setFalha(null);
    irA('responsavel');
  }, [vencida, irA]);

  async function enviar(acao: Acao): Promise<void> {
    if (travado.current) return;
    travado.current = true;
    setFalha(null);
    setEnviando(acao);
    if (acao === 'receita') setPediuReceita(true);
    try {
      if (await confere(acao)) receber(acao, await pedir<Reposicao | undefined>('POST', `${rota}/${encodeURIComponent(reposicao.id)}/${acao}`));
    } catch (erro) {
      recusar(acao, erro);
    }
    travado.current = false;
    setEnviando(null);
    for (const chave of MUDAM_COM_A_REPOSICAO) void consultas.invalidateQueries({ queryKey: [paciente, chave] });
  }

  // A lista da tela pode ter um minuto, e o servidor troca o responsável sem perguntar. Sem reler, uma
  // pessoa tomaria o lugar de quem já saiu para comprar.
  async function confere(acao: Acao): Promise<boolean> {
    let lista: ListaDeReposicoes;
    try {
      lista = await pedir<ListaDeReposicoes>('GET', rota);
    } catch (erro) {
      falhar({ acao, ...(incertas.current.has(acao) ? falhaDoEnvio(acao, true) : falhaDaConferencia(erro)), responsavel: reposicao.responsavel?.id });
      return false;
    }
    const atual = lista.itens.find(({ id }) => id === reposicao.id);
    if (!atual) terminar(acao);
    // Só este item: a releitura pode ter saído antes de outro item gravar.
    trocarNaLista(atual);
    if (!atual) return false;
    if (acao === 'receita' || atual.responsavel?.id === reposicao.responsavel?.id) return true;
    // Uma tentativa sem resposta tinha gravado.
    if (atual.responsavel?.id === eu) receber(acao, atual);
    else falhar({ acao, ...RESPONSAVEL_MUDOU, fixa: true, recado: `${quemAssumiu(atual.responsavel, eu)} de ${nome}. A sua tentativa não foi enviada.` });
    return false;
  }

  // Sem `nova`, o item sai da lista.
  function trocarNaLista(nova: Reposicao | undefined): void {
    consultas.setQueryData<ListaDeReposicoes>([paciente, 'reposicoes'], (lista) =>
      lista ? { ...lista, itens: lista.itens.flatMap((item) => (item.id !== reposicao.id ? [item] : nova ? [nova] : [])) } : lista,
    );
  }

  // A tela diz o que o servidor devolveu, e não o que o toque pediu.
  function receber(acao: Acao, gravada: Reposicao | undefined): void {
    if (gravada?.id !== reposicao.id) throw new Error('Resposta sem a reposição');
    incertas.current.delete(acao);
    trocarNaLista(gravada);
    const feito = acao === 'assumir' ? gravada.responsavel?.id === eu : gravada.situacao === 'receita_solicitada';
    mostraRecado(
      acao === 'assumir'
        ? `${quemAssumiu(gravada.responsavel, eu)} de ${nome}`
        : feito
          ? `Receita de ${nome} solicitada`
          : `A receita de ${nome} ainda não aparece como solicitada`,
      feito ? 'feito' : 'atraso',
    );
    irA('responsavel');
  }

  function recusar(acao: Acao, erro: unknown): void {
    if (erro instanceof FalhaDaApi && erro.status === 404) return terminar(acao);
    if (deixaDuvida(erro)) incertas.current.add(acao);
    const incerta = incertas.current.has(acao);
    if (incerta) aoDuvidar();
    falhar({ acao, ...falhaDoEnvio(acao, incerta), responsavel: reposicao.responsavel?.id });
  }

  function terminar(acao: Acao): void {
    avisarDeFora(recadoDaFalha(acao, nome, true, false));
    if (!montado.current) return;
    aoTerminar();
    irA('falha');
  }

  function falhar(nova: Falha): void {
    avisarDeFora(nova.recado ?? recadoDaFalha(nova.acao, nome, false, incertas.current.has(nova.acao)));
    if (!montado.current) return;
    setFalha(nova);
    irA('falha');
  }

  // Quem já saiu, ou perdeu o item de vista, não vê o resultado nele.
  function avisarDeFora(texto: string): void {
    if (!foco.emFoco() || !montado.current) mostraRecado(texto, 'atraso');
  }

  return { enviando, falha: vencida ? null : falha, pediuReceita, enviar };
}

function falhaVencida({ acao, responsavel, fixa }: Falha, reposicao: Reposicao): boolean {
  if (fixa) return false;
  return acao === 'assumir' ? reposicao.responsavel?.id !== responsavel : reposicao.situacao !== 'aberta';
}

function falhaDaConferencia(erro: unknown): Dito {
  if (erro instanceof FalhaDaApi && (erro.status === 403 || erro.status === 404)) {
    return { titulo: 'Você não tem mais acesso a esta reposição', frase: 'O seu lugar na equipe mudou. Nada foi enviado.' };
  }
  return { titulo: 'Não deu para conferir a reposição', frase: 'Nada foi enviado. Confira a internet e tente de novo.' };
}

// Sem nome: a linha do responsável diz quem é, e acompanha as trocas seguintes.
const RESPONSAVEL_MUDOU: Dito = {
  titulo: 'O responsável mudou com esta tela aberta',
  frase: 'Nada foi enviado. Veja acima quem está com a compra antes de tocar de novo.',
};

// Os dois envios são idempotentes no servidor: repetir não muda o que já foi gravado.
function falhaDoEnvio(acao: Acao, incerta: boolean): Dito {
  if (incerta) {
    return {
      titulo: acao === 'assumir' ? 'Não deu para saber se a compra ficou com você' : 'Não deu para saber se a receita foi marcada',
      frase: 'Confira a internet e tente de novo. Repetir não atrapalha.',
    };
  }
  return {
    titulo: acao === 'assumir' ? 'A compra não ficou com você' : 'A receita não foi marcada',
    frase: 'Tente de novo em instantes.',
  };
}

function recadoDaFalha(acao: Acao, nome: string, terminou: boolean, incerta: boolean): string {
  if (terminou) return `A reposição de ${nome} já terminou.`;
  const oQue = acao === 'assumir' ? `assumir a compra de ${nome}` : `marcar a receita de ${nome}`;
  if (!incerta) return `Não deu para ${oQue}. Tente de novo em Reposição.`;
  const duvida = acao === 'assumir' ? `você assumiu a compra de ${nome}` : `a receita de ${nome} foi marcada`;
  return `Não deu para saber se ${duvida}. Confira em Reposição.`;
}

const estilo = StyleSheet.create({
  pilha: {
    gap: tokens.espaco[4],
  },
  vazia: {
    gap: tokens.espaco[3],
    alignItems: 'flex-start',
  },
  item: {
    borderWidth: 1,
    borderRadius: tokens.raio.controle,
    padding: tokens.espaco[3],
  },
  cabecalho: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: tokens.espaco[3],
    marginBottom: tokens.espaco[2],
  },
  empilhado: {
    flexDirection: 'column',
  },
  prazo: {
    minWidth: LARGURA_DO_PRAZO,
    flexShrink: 1,
    alignItems: 'center',
    paddingVertical: tokens.espaco[2],
    paddingHorizontal: tokens.espaco[1],
    borderRadius: tokens.raio.item,
  },
  flexivel: {
    flex: 1,
    minWidth: 0,
  },
  ninguem: {
    alignSelf: 'flex-start',
    paddingHorizontal: tokens.espaco[2],
    borderRadius: tokens.raio.item,
  },
  acoes: {
    gap: tokens.espaco[2],
    marginTop: tokens.espaco[3],
  },
  receitaFeita: {
    minHeight: tokens.medida.alvoToque,
    justifyContent: 'center',
  },
  aviso: {
    marginTop: tokens.espaco[3],
  },
});
