import { useCallback, useRef, useState } from 'react';
import { Platform, Share, StyleSheet, View } from 'react-native';
import * as Clipboard from 'expo-clipboard';
import { useQueryClient } from '@tanstack/react-query';
import { useRouter } from 'expo-router';
import { FalhaDaApi, type Papel, pedir, usarPaciente } from '../api/cliente';
import { usarEquipe } from '../api/consultas';
import { usarSessao } from '../api/sessao';
import { AtivarAvisos } from '../componentes/AtivarAvisos';
import { Aviso } from '../componentes/Aviso';
import { Botao } from '../componentes/Botao';
import { Estado } from '../componentes/Estado';
import { Folha } from '../componentes/Folha';
import { type OpcaoRadio, Radio } from '../componentes/Radio';
import { RegiaoViva } from '../componentes/RegiaoViva';
import { usarRecado } from '../componentes/Recado';
import { Tela } from '../componentes/Tela';
import { Texto } from '../componentes/Texto';
import { diaEHoraPorExtenso } from '../formato/tempo';
import { usarLetraGrande } from '../tema/escala';
import { usarTema } from '../tema/tema';
import { tokens } from '../tema/tokens';
import { Conta } from './Conta';

type Dados = NonNullable<ReturnType<typeof usarEquipe>['data']>;
type Membro = Dados['membros'][number];
type Convite = Dados['convites'][number];
type Pedido = { id: string; link: string; expira_em: string };
type Painel =
  | { tipo: 'convidar' }
  | { tipo: 'opcoes'; membro: Membro }
  | { tipo: 'remover'; membro: Membro }
  | { tipo: 'link'; titulo: string; pedido: Pedido };

const ROTULO_PAPEL: Record<Papel, string> = { responsavel: 'Responsável', cuidadora: 'Cuidadora' };

const OPCOES_PAPEL: readonly OpcaoRadio<Papel>[] = [
  { valor: 'cuidadora', rotulo: 'Cuidadora', apoio: 'Registra doses e consulta a rotina.' },
  { valor: 'responsavel', rotulo: 'Responsável', apoio: 'Também altera remédios e a equipe.' },
];

const MSG = {
  generica: 'Não deu certo. Tente de novo.',
  ultimoResponsavel: 'É a única pessoa responsável. Convide outra antes de remover esta.',
  outraEquipe: 'Não dá para gerar nova senha para esta pessoa, porque há outra equipe na conta.',
  mudou: 'A equipe mudou. Atualize a lista e tente de novo.',
};

function mensagemDeErro(erro: unknown, redefinicao: boolean): string {
  if (!(erro instanceof FalhaDaApi)) return MSG.generica;
  if (erro.status === 409 && erro.codigo === 'ultimo_responsavel') return MSG.ultimoResponsavel;
  if (erro.status === 422 && redefinicao) return MSG.outraEquipe;
  if (erro.status === 404) return MSG.mudou;
  return MSG.generica;
}

function tituloDo(painel: Painel | null): string {
  if (!painel) return '';
  switch (painel.tipo) {
    case 'convidar':
      return 'Convidar pessoa';
    case 'opcoes':
      return `Opções de ${painel.membro.nome}`;
    case 'remover':
      return `Remover ${painel.membro.nome}?`;
    case 'link':
      return painel.titulo;
  }
}

function rotuloDoConvite(convite: Convite): string {
  if (convite.tipo === 'redefinicao') return `Nova senha de ${convite.usuario_destino?.nome ?? 'pessoa'}`;
  return `Convite para ${convite.papel ? ROTULO_PAPEL[convite.papel].toLowerCase() : 'pessoa'}`;
}

// Escrita com um pedido por vez. Trocar de folha muda a geração: resposta de folha fechada não reabre nada.
function usarEscrita(paciente: string) {
  const consultas = useQueryClient();
  const [ocupado, setOcupado] = useState(false);
  const emCurso = useRef(false);
  const geracao = useRef(0);
  const trocarFolha = useCallback(() => {
    geracao.current += 1;
  }, []);

  async function executar<T>(acao: () => Promise<T>, aoOk: (valor: T) => void, aoErro: (erro: unknown, naFolha: boolean) => void) {
    if (emCurso.current) return;
    emCurso.current = true;
    setOcupado(true);
    const minha = geracao.current;
    try {
      const valor = await acao();
      if (minha === geracao.current) aoOk(valor);
    } catch (erro) {
      aoErro(erro, minha === geracao.current);
    } finally {
      emCurso.current = false;
      setOcupado(false);
      void consultas.invalidateQueries({ queryKey: [paciente, 'equipe'] });
    }
  }

  return { ocupado, executar, trocarFolha };
}

// Compartilhar some na web sem navigator.share. Desistir não é erro.
function podeCompartilhar(): boolean {
  return Platform.OS !== 'web' || typeof (globalThis as { navigator?: { share?: unknown } }).navigator?.share === 'function';
}

async function compartilhar(link: string) {
  try {
    await Share.share({ message: link });
  } catch {
    // Quem desistiu da folha de compartilhar não recebe aviso.
  }
}

function ErroDaFolha({ erro }: { erro: string | null }) {
  if (!erro) return null;
  return (
    <RegiaoViva urgente>
      <Aviso tipo="atraso" titulo={erro} />
    </RegiaoViva>
  );
}

interface AcoesDaFolha {
  gerarConvite: (papel: Papel) => void;
  mostrarRemover: (membro: Membro) => void;
  gerarRedefinicao: (membro: Membro) => void;
  remover: (membro: Membro) => void;
  fechar: () => void;
}

interface ConteudoDaFolhaProps {
  painel: Painel | null;
  fuso: string;
  ocupado: boolean;
  erro: string | null;
  acoes: AcoesDaFolha;
}

function ConteudoDaFolha({ painel, fuso, ocupado, erro, acoes }: ConteudoDaFolhaProps) {
  if (!painel) return null;
  switch (painel.tipo) {
    case 'convidar':
      return <ConteudoConvidar ocupado={ocupado} erro={erro} aoGerar={acoes.gerarConvite} />;
    case 'opcoes':
      return (
        <ConteudoOpcoes
          membro={painel.membro}
          ocupado={ocupado}
          erro={erro}
          aoRedefinir={() => acoes.gerarRedefinicao(painel.membro)}
          aoRemover={() => acoes.mostrarRemover(painel.membro)}
        />
      );
    case 'remover':
      return (
        <ConteudoRemover
          ocupado={ocupado}
          erro={erro}
          aoConfirmar={() => acoes.remover(painel.membro)}
          aoManter={acoes.fechar}
        />
      );
    case 'link':
      return <ConteudoLink pedido={painel.pedido} fuso={fuso} />;
  }
}

function ConteudoConvidar({ ocupado, erro, aoGerar }: { ocupado: boolean; erro: string | null; aoGerar: (papel: Papel) => void }) {
  const [papel, setPapel] = useState<Papel | null>(null);
  return (
    <View style={estilo.pilha}>
      <Radio rotulo="Papel na equipe" opcoes={OPCOES_PAPEL} valor={papel} aoAlterar={setPapel} colunas={1} />
      <ErroDaFolha erro={erro} />
      <Botao
        tipo="cheio"
        rotulo="Gerar link"
        ocupado={ocupado}
        desabilitado={papel === null}
        aoTocar={() => {
          if (papel) aoGerar(papel);
        }}
      />
    </View>
  );
}

function ConteudoOpcoes({
  membro,
  ocupado,
  erro,
  aoRedefinir,
  aoRemover,
}: {
  membro: Membro;
  ocupado: boolean;
  erro: string | null;
  aoRedefinir: () => void;
  aoRemover: () => void;
}) {
  return (
    <View style={estilo.pilha}>
      <ErroDaFolha erro={erro} />
      {membro.papel === 'cuidadora' ? (
        <Botao tipo="contorno" rotulo="Gerar link de nova senha" ocupado={ocupado} aoTocar={aoRedefinir} />
      ) : null}
      <Botao tipo="contorno" rotulo="Remover da equipe" aoTocar={aoRemover} />
    </View>
  );
}

function ConteudoRemover({
  ocupado,
  erro,
  aoConfirmar,
  aoManter,
}: {
  ocupado: boolean;
  erro: string | null;
  aoConfirmar: () => void;
  aoManter: () => void;
}) {
  return (
    <View style={estilo.pilha}>
      <Texto papel="base">
        A pessoa sai agora de todos os aparelhos. Os registros já feitos ficam, e dá para reativar depois.
      </Texto>
      <ErroDaFolha erro={erro} />
      <Botao tipo="cheio" rotulo="Manter na equipe" desabilitado={ocupado} aoTocar={aoManter} />
      <Botao tipo="contorno" rotulo="Remover" ocupado={ocupado} aoTocar={aoConfirmar} />
    </View>
  );
}

function ConteudoLink({ pedido, fuso }: { pedido: Pedido; fuso: string }) {
  const [copia, setCopia] = useState<'feita' | 'falhou' | null>(null);
  const copiar = async () => {
    const copiou = await Clipboard.setStringAsync(pedido.link).catch(() => false);
    setCopia(copiou ? 'feita' : 'falhou');
  };
  return (
    <View style={estilo.pilha}>
      <Texto papel="base">
        {`Este link aparece só agora. Ele vale até ${diaEHoraPorExtenso(pedido.expira_em, fuso)} e serve uma vez.`}
      </Texto>
      <Texto papel="base" forte>
        {pedido.link}
      </Texto>
      <Botao tipo="cheio" icone="copiar" rotulo="Copiar link" aoTocar={copiar} />
      <RegiaoViva>
        {copia === 'feita' ? <Texto papel="menor">Link copiado</Texto> : null}
        {copia === 'falhou' ? <Aviso tipo="atraso" titulo="Não copiou. Tente de novo ou anote o link." /> : null}
      </RegiaoViva>
      {podeCompartilhar() ? (
        <Botao tipo="contorno" rotulo="Compartilhar" aoTocar={() => compartilhar(pedido.link)} />
      ) : null}
    </View>
  );
}

function LinhaDePessoa({
  membro,
  eu,
  souResponsavel,
  ocupado,
  aoOpcoes,
}: {
  membro: Membro;
  eu: string | undefined;
  souResponsavel: boolean;
  ocupado: boolean;
  aoOpcoes: (membro: Membro) => void;
}) {
  const { cores } = usarTema();
  const empilha = usarLetraGrande();
  const ehEu = membro.usuario_id === eu;
  return (
    <View style={[estilo.linha, empilha ? estilo.quebra : null, { borderColor: cores.linha }]}>
      <View style={[estilo.texto, empilha ? estilo.linhaInteira : null]}>
        <View testID="equipe-pessoa">
          <Texto papel="base" forte>
            {membro.nome}
          </Texto>
        </View>
        <View testID="equipe-papel">
          <Texto papel="menor">{`${ROTULO_PAPEL[membro.papel]}${ehEu ? ', você' : ''}`}</Texto>
        </View>
      </View>
      {/* Durante um pedido, abrir a folha esconderia o recado de erro atrás dela. */}
      {souResponsavel && !ehEu ? (
        <Botao tipo="contorno" rotulo="Opções" nomeAcessivel={`Opções de ${membro.nome}`} desabilitado={ocupado} aoTocar={() => aoOpcoes(membro)} />
      ) : null}
    </View>
  );
}

function Lista({
  dados,
  souResponsavel,
  eu,
  fuso,
  ocupado,
  aoOpcoes,
  aoReativar,
}: {
  dados: Dados;
  souResponsavel: boolean;
  eu: string | undefined;
  fuso: string;
  ocupado: boolean;
  aoOpcoes: (membro: Membro) => void;
  aoReativar: (membro: Membro) => void;
}) {
  const { cores } = usarTema();
  const empilha = usarLetraGrande();
  const ativas = dados.membros.filter((m) => m.situacao === 'ativo');
  const removidas = dados.membros.filter((m) => m.situacao === 'removido');
  const convites = souResponsavel ? dados.convites : [];
  return (
    <View style={estilo.pilha}>
      {ativas.map((m) => (
        <LinhaDePessoa key={m.usuario_id} membro={m} eu={eu} souResponsavel={souResponsavel} ocupado={ocupado} aoOpcoes={aoOpcoes} />
      ))}
      {convites.length > 0 ? (
        <View style={estilo.secao}>
          <Texto papel="titulo">Links pendentes</Texto>
          {convites.map((c) => (
            <View key={c.id} testID="equipe-convite-pendente" style={[estilo.linha, empilha ? estilo.quebra : null, { borderColor: cores.linha }]}>
              <View style={[estilo.texto, empilha ? estilo.linhaInteira : null]}>
                <Texto papel="base" forte>
                  {rotuloDoConvite(c)}
                </Texto>
                <Texto papel="menor">{`Vale até ${diaEHoraPorExtenso(c.expira_em, fuso)}`}</Texto>
              </View>
            </View>
          ))}
        </View>
      ) : null}
      {souResponsavel && removidas.length > 0 ? (
        <View style={estilo.secao}>
          <Texto papel="titulo">Removidas</Texto>
          {removidas.map((m) => (
            <View key={m.usuario_id} style={[estilo.linha, empilha ? estilo.quebra : null, { borderColor: cores.linha }]}>
              <View style={[estilo.texto, empilha ? estilo.linhaInteira : null]}>
                <Texto papel="base" forte>
                  {m.nome}
                </Texto>
              </View>
              <Botao tipo="contorno" rotulo="Reativar" nomeAcessivel={`Reativar ${m.nome}`} ocupado={ocupado} aoTocar={() => aoReativar(m)} />
            </View>
          ))}
        </View>
      ) : null}
    </View>
  );
}

export function Equipe() {
  const router = useRouter();
  const { id, papel, fuso } = usarPaciente();
  const eu = usarSessao().eu?.usuario.id;
  const consulta = usarEquipe(id);
  const souResponsavel = papel === 'responsavel';
  const [painel, setPainel] = useState<Painel | null>(null);
  const [erro, setErro] = useState<string | null>(null);
  const { ocupado, executar, trocarFolha } = usarEscrita(id);
  const recado = usarRecado();
  const base = `/api/pacientes/${id}`;

  const abrir = (novo: Painel) => {
    trocarFolha();
    setErro(null);
    setPainel(novo);
  };
  const fechar = () => {
    trocarFolha();
    setErro(null);
    setPainel(null);
  };
  // Quem já fechou a folha recebe o erro no recado.
  const falhar = (redefinicao: boolean) => (e: unknown, naFolha: boolean) => {
    if (naFolha) setErro(mensagemDeErro(e, redefinicao));
    else recado(mensagemDeErro(e, redefinicao), 'atraso');
  };

  const acoes: AcoesDaFolha = {
    gerarConvite: (p) =>
      void executar(
        () => pedir<Pedido>('POST', `${base}/convites`, { papel: p }),
        (pedido) => setPainel({ tipo: 'link', titulo: `Convite para ${ROTULO_PAPEL[p].toLowerCase()}`, pedido }),
        falhar(false),
      ),
    mostrarRemover: (membro) => abrir({ tipo: 'remover', membro }),
    gerarRedefinicao: (membro) =>
      void executar(
        () => pedir<Pedido>('POST', `${base}/equipe/${membro.usuario_id}/redefinicao`),
        (pedido) => setPainel({ tipo: 'link', titulo: `Nova senha de ${membro.nome}`, pedido }),
        falhar(true),
      ),
    remover: (membro) =>
      void executar(() => pedir('POST', `${base}/equipe/${membro.usuario_id}/remover`), fechar, falhar(false)),
    fechar,
  };

  const reativar = (membro: Membro) =>
    void executar(
      () => pedir('POST', `${base}/equipe/${membro.usuario_id}/reativar`),
      () => undefined,
      (e) => recado(mensagemDeErro(e, false), 'atraso'),
    );

  return (
    <Tela
      titulo="Equipe"
      acao={
        souResponsavel ? (
          <Botao
            tipo="cheio"
            icone="convidar"
            rotulo="Convidar pessoa"
            ocupado={ocupado}
            aoTocar={() => abrir({ tipo: 'convidar' })}
            testID="equipe-acao"
          />
        ) : undefined
      }
    >
      <Estado
        consulta={consulta}
        vazio={{ quando: (d) => d.membros.length === 0, titulo: 'Equipe vazia', frase: 'Convide uma pessoa para começar.' }}
      >
        {(dados) => (
          <Lista
            dados={dados}
            souResponsavel={souResponsavel}
            eu={eu}
            fuso={fuso}
            ocupado={ocupado}
            aoOpcoes={(membro) => abrir({ tipo: 'opcoes', membro })}
            aoReativar={reativar}
          />
        )}
      </Estado>
      <View style={estilo.secao}>
        <Texto papel="titulo">Pessoa cuidada</Texto>
        <Botao tipo="contorno" rotulo="Dados da pessoa cuidada" aoTocar={() => router.push('/equipe/paciente')} />
      </View>
      <AtivarAvisos />
      <Conta />
      <Folha aberta={painel !== null} titulo={tituloDo(painel)} aoFechar={fechar}>
        <ConteudoDaFolha
          painel={painel}
          fuso={fuso}
          ocupado={ocupado}
          erro={erro}
          acoes={acoes}
        />
      </Folha>
    </Tela>
  );
}

const estilo = StyleSheet.create({
  pilha: { gap: tokens.espaco[4] },
  secao: { gap: tokens.espaco[2], marginTop: tokens.espaco[6] },
  linha: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: tokens.espaco[3],
    minHeight: tokens.medida.alvoToque,
    paddingVertical: tokens.espaco[3],
    borderBottomWidth: 1,
  },
  quebra: { flexWrap: 'wrap' },
  texto: { flex: 1, flexShrink: 1, gap: tokens.espaco[1] },
  linhaInteira: { flexBasis: '100%' },
});
