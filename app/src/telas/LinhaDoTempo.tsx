import { useRef, useState } from 'react';
import { Pressable, StyleSheet, useWindowDimensions, View } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useQueryClient } from '@tanstack/react-query';
import { usarPaciente } from '../api/cliente';
import { usarLinhaDoTempo, usarResumo } from '../api/consultas';
import { usarFila } from '../api/fila';
import { usarSessao } from '../api/sessao';
import type { components } from '../api/tipos';
import { Botao } from '../componentes/Botao';
import { Data } from '../componentes/Data';
import { Estado } from '../componentes/Estado';
import { Folha } from '../componentes/Folha';
import { usarFoco } from '../componentes/foco';
import { Icone } from '../componentes/Icone';
import { Seletor, type OpcaoSeletor } from '../componentes/Seletor';
import { Tela } from '../componentes/Tela';
import { Texto } from '../componentes/Texto';
import { diaEHora, diaPorExtenso, somarDias } from '../formato/tempo';
import { tokens } from '../tema/tokens';
import { usarAgora } from './agora';
import { Anular } from './Anular';
import { ConflitoDoRegistro } from './ConflitoDoRegistro';
import { ItemDaLinha, type Registro } from './ItemDaLinha';
import { ResumoDoDia } from './ResumoDoDia';

type Tipo = components['schemas']['TipoDeRegistro'];
type Refeicoes = components['schemas']['ResumoDoDia']['refeicoes'];

const CONSULTAS = ['registros', 'resumo', 'doses'] as const;
const LARGURA_DO_RESUMO = 360;
const SEM_VAZIO = { quando: () => false, titulo: '', frase: '' };
const TIPOS: OpcaoSeletor<Tipo | 'todos'>[] = [
  { valor: 'todos', rotulo: 'Todos os cuidados' },
  { valor: 'dose', rotulo: 'Dose' },
  { valor: 'refeicao', rotulo: 'Refeição' },
  { valor: 'liquido', rotulo: 'Líquido' },
  { valor: 'sinal_vital', rotulo: 'Sinal vital' },
  { valor: 'higiene', rotulo: 'Higiene' },
  { valor: 'evacuacao', rotulo: 'Evacuação' },
  { valor: 'sono', rotulo: 'Sono' },
  { valor: 'diario', rotulo: 'Diário' },
  { valor: 'ocorrencia', rotulo: 'Ocorrência' },
];

export function LinhaDoTempo() {
  const { id: paciente, papel, fuso } = usarPaciente();
  const eu = usarSessao().eu?.usuario.id;
  const roteador = useRouter();
  const parametros = useLocalSearchParams<{ dia?: string }>();
  const hoje = diaEHora(usarAgora(paciente, CONSULTAS), fuso).dia;
  const dia = diaValido(parametros.dia, hoje);
  const [tipo, setTipo] = useState<Tipo | 'todos'>('todos');
  const [anulando, setAnulando] = useState<Registro | null>(null);
  const [emConflito, setEmConflito] = useState<Registro | null>(null);
  const anulado = useRef<string>(undefined);
  const [foco, setFoco] = useState<{ id: string; anulado?: boolean }>();
  function abrirAnular(registro: Registro): void {
    // Reaberta durante a saída, a folha não chama aoSair, e o id antigo levaria o foco ao item errado.
    anulado.current = undefined;
    setAnulando(registro);
  }
  const consultas = useQueryClient();
  const naFila = usarFila().pendentes.filter((envio) => !envio.gravado).length;
  const linha = usarLinhaDoTempo(paciente, tipo === 'todos' ? { dia } : { dia, tipo });
  const resumo = usarResumo(paciente, { dia });
  const lateral = useWindowDimensions().width >= tokens.medida.quebraComputador;

  const podeAnular = ({ anulacao, autor }: Registro) => !anulacao && (papel === 'responsavel' || autor.id === eu);
  // As doses em cache podem ser de antes do segundo registro.
  function verConflito(registro: Registro): void {
    setEmConflito(registro);
    void consultas.invalidateQueries({ queryKey: [paciente, 'doses'] });
  }

  // O botão some na última página. O foco vai para o primeiro registro que chegou.
  async function verMais(): Promise<void> {
    const antes = linha.data?.length ?? 0;
    const { data } = await linha.fetchNextPage();
    const primeiro = data?.[antes];
    if (primeiro) setFoco({ id: primeiro.id });
  }

  return (
    <Tela titulo="Linha do tempo">
      <View style={estilo.pagina}>
        <EscolhaDoDia dia={dia} hoje={hoje} aoAlterar={(novo) => roteador.setParams({ dia: novo === hoje ? undefined : novo })} />
        <View style={lateral ? estilo.colunas : estilo.pilha}>
          <View style={lateral ? estilo.resumo : null}>
            <Estado consulta={resumo} fuso={fuso} vazio={SEM_VAZIO}>
              {(dados) => <ResumoDoDia key={dia} resumo={dados} fuso={fuso} curto={!lateral} />}
            </Estado>
          </View>
          <View style={lateral ? estilo.lista : null}>
            {/* Filtra só a lista. O resumo é sempre do dia inteiro. */}
            <Seletor rotulo="Tipo de cuidado" opcoes={TIPOS} valor={tipo} aoAlterar={setTipo} />
            <Estado consulta={linha} vazio={SEM_VAZIO}>
              {(registros) => (
                <>
                  {naFila > 0 ? (
                    <Texto papel="base">
                      {`${naFila === 1 ? '1 registro deste aparelho ainda não foi enviado' : `${naFila} registros deste aparelho ainda não foram enviados`}. Veja em Hoje.`}
                    </Texto>
                  ) : null}
                  {registros.length === 0 ? (
                    <Vazia frase={fraseVazia(tipo, dia === hoje)} />
                  ) : (
                    <View role="list" aria-label="Registros, do mais novo para o mais antigo">
                      {registros.map((registro) => (
                        <ItemDaLinha
                          key={registro.id}
                          registro={registro}
                          fuso={fuso}
                          autores={autoresDaRefeicao(registro, resumo.data?.refeicoes)}
                          aoAnular={podeAnular(registro) ? () => abrirAnular(registro) : undefined}
                          aoVerConflito={() => verConflito(registro)}
                          // O botão Anular some quando a lista chega. Antes disso, a folha ainda devolve o foco a ele.
                          comFoco={foco?.id === registro.id && (!foco.anulado || registro.anulacao !== null)}
                          aoFocar={() => setFoco(undefined)}
                        />
                      ))}
                    </View>
                  )}
                  {linha.hasNextPage ? (
                    <View style={estilo.mais}>
                      <Botao
                        rotulo="Ver registros mais antigos"
                        ocupado={linha.isFetchingNextPage}
                        aoTocar={() => void verMais()}
                        testID="linha-do-tempo-mais"
                      />
                    </View>
                  ) : null}
                </>
              )}
            </Estado>
          </View>
        </View>
      </View>
      <Anular
        registro={anulando}
        aoFechar={() => setAnulando(null)}
        aoAnular={({ id }) => {
          setAnulando(null);
          anulado.current = id;
        }}
        aoSair={() => {
          // Antes da saída, a folha puxaria o foco de volta.
          if (anulado.current) setFoco({ id: anulado.current, anulado: true });
          anulado.current = undefined;
        }}
      />
      <Folha aberta={emConflito !== null} titulo={emConflito?.dose?.remedio_nome ?? ''} aoFechar={() => setEmConflito(null)}>
        {emConflito?.dose ? (
          <ConflitoDoRegistro key={emConflito.id} id={emConflito.id} dose={emConflito.dose} aoFechar={() => setEmConflito(null)} />
        ) : null}
      </Folha>
    </Tela>
  );
}

function EscolhaDoDia({ dia, hoje, aoAlterar }: { dia: string; hoje: string; aoAlterar: (dia: string) => void }) {
  return (
    <View testID="linha-do-tempo-acao" style={estilo.dia}>
      <BotaoDoDia nome="Dia anterior" icone="anterior" aoTocar={() => aoAlterar(somarDias(dia, -1))} />
      <View style={estilo.data}>
        <Data rotulo={dia === hoje ? 'Hoje' : 'Dia'} dia={dia} hoje={hoje} maximo={hoje} anoSoSeOutro aoAlterar={aoAlterar} />
      </View>
      <BotaoDoDia nome="Próximo dia" icone="proximo" desabilitado={dia >= hoje} aoTocar={() => aoAlterar(somarDias(dia, 1))} />
    </View>
  );
}

interface BotaoDoDiaProps {
  nome: string;
  icone: 'anterior' | 'proximo';
  desabilitado?: boolean;
  aoTocar: () => void;
}

function BotaoDoDia({ nome, icone, desabilitado = false, aoTocar }: BotaoDoDiaProps) {
  const foco = usarFoco();
  return (
    <Pressable
      role="button"
      aria-label={nome}
      aria-disabled={desabilitado}
      disabled={desabilitado}
      onPress={aoTocar}
      onFocus={foco.onFocus}
      onBlur={foco.onBlur}
      style={[estilo.passo, { opacity: desabilitado ? 0.5 : 1 }, foco.contorno]}
    >
      <Icone nome={icone} cor="caneta" />
    </Pressable>
  );
}

function Vazia({ frase }: { frase: string }) {
  return (
    <View testID="linha-do-tempo-vazia">
      <Texto papel="base">{frase}</Texto>
    </View>
  );
}

function fraseVazia(tipo: Tipo | 'todos', eHoje: boolean): string {
  const quando = eHoje ? 'hoje' : 'neste dia';
  if (tipo === 'todos') return `Nenhum registro ${quando}.`;
  return `Nenhum registro de ${TIPOS.find(({ valor }) => valor === tipo)?.rotulo.toLowerCase()} ${quando}.`;
}

// O endereço pode vir digitado ou de um link antigo. Dia impossível ou futuro volta para hoje.
function diaValido(dia: unknown, hoje: string): string {
  if (typeof dia !== 'string') return hoje;
  try {
    diaPorExtenso(dia);
  } catch {
    return hoje;
  }
  return dia > hoje ? hoje : dia;
}

// Os autores vêm do resumo: a lista pode estar filtrada, ou ter o outro relato em outra página.
function autoresDaRefeicao({ divergente, dados }: Registro, refeicoes: Refeicoes = []): string[] {
  if (!divergente || !dados || !('refeicao' in dados)) return [];
  const relatos = refeicoes.find(({ refeicao }) => refeicao === dados.refeicao)?.registros ?? [];
  return [...new Set(relatos.map(({ autor }) => autor.nome))];
}

const estilo = StyleSheet.create({
  pagina: {
    gap: tokens.espaco[4],
  },
  dia: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    maxWidth: LARGURA_DO_RESUMO,
  },
  data: {
    flex: 1,
    minWidth: 0,
  },
  passo: {
    width: tokens.medida.alvoToque,
    height: tokens.medida.alvoCampo,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: tokens.raio.item,
  },
  pilha: {
    gap: tokens.espaco[4],
  },
  colunas: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: tokens.espaco[8],
  },
  resumo: {
    width: LARGURA_DO_RESUMO,
  },
  lista: {
    flex: 1,
    minWidth: 0,
  },
  mais: {
    marginTop: tokens.espaco[4],
  },
});
