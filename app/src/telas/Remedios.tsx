import { useState } from 'react';
import { PixelRatio, Pressable, StyleSheet, View } from 'react-native';
import { useRouter } from 'expo-router';
import { usarPaciente } from '../api/cliente';
import { usarRemedios, usarReposicoes } from '../api/consultas';
import type { components } from '../api/tipos';
import { Botao } from '../componentes/Botao';
import { Campo } from '../componentes/Campo';
import { Estado } from '../componentes/Estado';
import { usarFoco } from '../componentes/foco';
import { Folha } from '../componentes/Folha';
import { Icone } from '../componentes/Icone';
import { Recolhivel } from '../componentes/Recolhivel';
import { normalizar } from '../componentes/Seletor';
import { Tela } from '../componentes/Tela';
import { Texto } from '../componentes/Texto';
import { comUnidade } from '../formato/quantidade';
import { diaEHora } from '../formato/tempo';
import { usarLetraGrande } from '../tema/escala';
import { usarTema } from '../tema/tema';
import { tokens, type NomeCor } from '../tema/tokens';
import { usarAgora } from './agora';
import { paradosDe, quandoParou, type RemedioParado } from './parada';

type Remedio = components['schemas']['Remedio'];
type ListaDeRemedios = components['schemas']['ListaDeRemedios'];

// Coluna do prazo: os nomes começam no mesmo ponto em todas as linhas.
export const LARGURA_DO_PRAZO = 72;
const CONSULTAS = ['remedios', 'reposicoes'] as const;

export function Remedios() {
  const { id: paciente, fuso } = usarPaciente();
  const roteador = useRouter();
  const remedios = usarRemedios(paciente);
  // Sem esta consulta, a linha das compras não aparece. A lista não depende dela.
  const compras = usarReposicoes(paciente).data?.itens.length ?? 0;
  // Dose e entrada de outra pessoa alteram o saldo.
  const agora = usarAgora(paciente, CONSULTAS);
  const itens = remedios.data?.itens;
  const [escolhendo, setEscolhendo] = useState(false);
  const [paradosAbertos, setParadosAbertos] = useState(false);
  const hoje = diaEHora(agora, fuso).dia;
  const cadastrar = () => roteador.push('/remedios/novo');

  return (
    <Tela
      titulo="Remédios"
      apoio={itens?.some(({ dias_restantes }) => dias_restantes !== null) ? 'O que acaba primeiro vem primeiro' : undefined}
      // Sem remédio não há entrada a dar: a ação passa a ser o cadastro.
      acao={
        itens === undefined ? undefined : itens.length > 0 ? (
          <Botao tipo="cheio" rotulo="Chegou remédio" aoTocar={() => setEscolhendo(true)} testID="remedios-acao" />
        ) : (
          <Botao tipo="cheio" rotulo="Cadastrar remédio" aoTocar={cadastrar} testID="remedios-acao" />
        )
      }
    >
      <Estado consulta={remedios} fuso={fuso} vazio={{ quando: () => false, titulo: '', frase: '' }}>
        {(lista: ListaDeRemedios) => {
          const parados = paradosDe(lista);
          // Parado sai da lista em uso e não entra na folha: o servidor já manda as duas listas separadas.
          const grupo =
            parados.length > 0 ? (
              <GrupoDosParados
                parados={parados}
                fuso={fuso}
                hoje={hoje}
                aberto={paradosAbertos}
                aoAlternar={() => setParadosAbertos(!paradosAbertos)}
                aoTocar={(id) => roteador.push(`/remedios/${encodeURIComponent(id)}`)}
              />
            ) : null;
          return lista.itens.length === 0 ? (
            <View style={estilo.grupos}>
              <View testID="remedios-vazio" style={estilo.vazio}>
                <Texto papel="titulo" forte>
                  {parados.length > 0 ? 'Nenhum remédio em uso' : 'Nenhum remédio cadastrado'}
                </Texto>
                <Texto papel="base">
                  {parados.length > 0
                    ? 'Os que pararam estão em Parados, logo abaixo.'
                    : 'Comece pelo remédio da próxima dose. Tenha a receita e a caixa por perto.'}
                </Texto>
              </View>
              {grupo}
            </View>
          ) : (
            // A ordem é do servidor: o menor prazo vem primeiro.
            <View style={estilo.grupos}>
              {compras > 0 ? <LinhaDasCompras quantas={compras} aoTocar={() => roteador.push('/reposicoes')} /> : null}
              {gruposDe(lista.itens).map(({ titulo, remedios: doGrupo }) => (
                <View key={titulo ?? 'com-prazo'}>
                  {titulo ? (
                    <Texto papel="titulo" forte>
                      {titulo}
                    </Texto>
                  ) : null}
                  {doGrupo.map((remedio) => (
                    <LinhaDoRemedio
                      key={remedio.id}
                      remedio={remedio}
                      aoTocar={() => roteador.push(`/remedios/${encodeURIComponent(remedio.id)}`)}
                    />
                  ))}
                </View>
              ))}
              <Botao rotulo="Cadastrar remédio" aoTocar={cadastrar} testID="remedios-cadastrar" />
              {grupo}
            </View>
          );
        }}
      </Estado>
      <Folha aberta={escolhendo} titulo="Chegou remédio" aoFechar={() => setEscolhendo(false)}>
        <EscolhaDoRemedio
          remedios={itens ?? []}
          aoEscolher={({ id }) => {
            setEscolhendo(false);
            roteador.push(`/remedios/${encodeURIComponent(id)}/estoque?modo=entrada`);
          }}
          aoCadastrar={() => {
            setEscolhendo(false);
            cadastrar();
          }}
        />
      </Folha>
    </Tela>
  );
}

// Nasce fechado: parado é consulta, não lista de trabalho.
function GrupoDosParados({
  parados,
  fuso,
  hoje,
  aberto,
  aoAlternar,
  aoTocar,
}: {
  parados: RemedioParado[];
  fuso: string;
  hoje: string;
  aberto: boolean;
  aoAlternar: () => void;
  aoTocar: (id: string) => void;
}) {
  const quantos = parados.length;
  return (
    <Recolhivel
      testID="remedios-parados"
      titulo="Parados"
      apoio={`${quantos} ${quantos === 1 ? 'remédio' : 'remédios'}`}
      aberto={aberto}
      aoAlternar={aoAlternar}
    >
      <View style={estilo.parados}>
        {parados.map((remedio) => (
          <LinhaDoParado key={remedio.id} remedio={remedio} quando={quandoParou(remedio.parada, { fuso, hoje })} aoTocar={() => aoTocar(remedio.id)} />
        ))}
      </View>
    </Recolhivel>
  );
}

function LinhaDoParado({ remedio, quando, aoTocar }: { remedio: RemedioParado; quando: string; aoTocar: () => void }) {
  const { cores } = usarTema();
  const foco = usarFoco();
  const frase = `Parou de ser usado ${quando}, por ${remedio.parada.autor.nome}`;
  return (
    <Pressable
      testID="remedios-item"
      role="button"
      aria-label={`${remedio.nome}. ${frase}`}
      onPress={aoTocar}
      onFocus={foco.onFocus}
      onBlur={foco.onBlur}
      style={[estilo.linha, { borderBottomColor: cores.linha }, foco.contorno]}
    >
      <View style={estilo.flexivel}>
        <Texto papel="base" forte>
          {remedio.nome}
        </Texto>
        <Texto papel="menor" cor="texto-2">
          {frase}
        </Texto>
      </View>
      <Icone nome="proximo" cor="texto-2" />
    </Pressable>
  );
}

// O servidor manda para o fim quem não tem prazo em dias. Sem o título, a ordem pareceria errada.
function gruposDe(remedios: Remedio[]): { titulo?: string; remedios: Remedio[] }[] {
  const comPrazo = remedios.filter(({ dias_restantes }) => dias_restantes !== null);
  const semPrazo = remedios.filter(({ dias_restantes }) => dias_restantes === null);
  return [{ remedios: comPrazo }, { titulo: 'Sem prazo em dias', remedios: semPrazo }].filter((grupo) => grupo.remedios.length > 0);
}

interface EscolhaDoRemedioProps {
  remedios: Remedio[];
  aoEscolher: (remedio: Remedio) => void;
  aoCadastrar: () => void;
}

// A mesma linha e a mesma ordem da tela: o que está acabando é o que costuma chegar.
function EscolhaDoRemedio({ remedios, aoEscolher, aoCadastrar }: EscolhaDoRemedioProps) {
  const [busca, setBusca] = useState('');
  const termo = normalizar(busca.trim());
  const achados = remedios.filter(({ nome }) => normalizar(nome).includes(termo));
  return (
    <View style={estilo.escolha}>
      <Campo rotulo="Qual remédio chegou?" apoio="Escreva parte do nome, ou escolha na lista." valor={busca} aoAlterar={setBusca} testID="entrada-busca" />
      {/* Altura mínima: a folha não pula a cada letra. */}
      <View style={estilo.achados}>
        {achados.map((remedio) => (
          <LinhaDoRemedio key={remedio.id} testID="entrada-item" remedio={remedio} aoTocar={() => aoEscolher(remedio)} />
        ))}
        {achados.length === 0 ? (
          <View style={estilo.semAchado}>
            <Texto papel="base">{`Nenhum remédio com “${busca.trim()}”.`}</Texto>
            <Botao rotulo="Cadastrar remédio" aoTocar={aoCadastrar} testID="entrada-cadastrar" />
          </View>
        ) : null}
      </View>
    </View>
  );
}

function LinhaDasCompras({ quantas, aoTocar }: { quantas: number; aoTocar: () => void }) {
  const { cores } = usarTema();
  const foco = usarFoco();
  const texto = `${quantas} ${quantas === 1 ? 'compra' : 'compras'} em curso`;
  return (
    <Pressable
      testID="remedios-reposicoes"
      role="button"
      aria-label={`${texto}. Abrir Reposição`}
      onPress={aoTocar}
      onFocus={foco.onFocus}
      onBlur={foco.onBlur}
      style={[estilo.linha, estilo.compras, { borderBottomColor: cores.linha }, foco.contorno]}
    >
      <Icone nome="reposicao" />
      <View style={estilo.flexivel}>
        <Texto papel="base" forte>
          {texto}
        </Texto>
      </View>
      <Icone nome="proximo" cor="texto-2" />
    </Pressable>
  );
}

function LinhaDoRemedio({ remedio, aoTocar, testID = 'remedios-item' }: { remedio: Remedio; aoTocar: () => void; testID?: string }) {
  const { cores } = usarTema();
  const foco = usarFoco();
  const prazo = prazoDe(remedio);
  const situacao = situacaoDe(remedio);
  const acabou = remedio.baixo && prazo?.numero === 0;
  const cor: NomeCor = acabou ? 'vermelha' : remedio.baixo ? 'sobre-marca' : 'texto';
  const empilha = usarLetraGrande();
  const nome = (
    <View style={[estilo.flexivel, empilha ? estilo.linhaInteira : null]}>
      <Texto papel="base" forte>
        {remedio.nome}
      </Texto>
      <Texto papel="menor" cor={acabou ? 'vermelha' : 'texto-2'}>
        {situacao}
      </Texto>
    </View>
  );
  return (
    <Pressable
      testID={testID}
      role="button"
      aria-label={[remedio.nome, prazo ? `${prazo.numero} ${prazo.unidade}` : 'Sem previsão', situacao].join('. ')}
      onPress={aoTocar}
      onFocus={foco.onFocus}
      onBlur={foco.onBlur}
      style={[estilo.linha, empilha ? estilo.empilhada : null, { borderBottomColor: cores.linha }, foco.contorno]}
    >
      <View
        testID="remedios-prazo"
        style={[
          estilo.prazo,
          prazo ? null : estilo.semPrazo,
          remedio.baixo ? { backgroundColor: acabou ? cores['vermelha-fraca'] : cores.marca } : null,
        ]}
      >
        {prazo ? (
          <>
            <Texto papel="dado" cor={cor}>
              {String(prazo.numero)}
            </Texto>
            <Texto papel="menor" cor={cor}>
              {prazo.unidade}
            </Texto>
          </>
        ) : (
          <View style={{ width: LARGURA_DO_PRAZO * PixelRatio.getFontScale() }}>
            <Texto papel="menor" cor="texto-2">
              Sem previsão
            </Texto>
          </View>
        )}
      </View>
      {empilha ? null : nome}
      <Icone nome="proximo" cor="texto-2" />
      {empilha ? nome : null}
    </Pressable>
  );
}

// Só se necessário não tem consumo por dia: o que resta se conta em doses.
export function prazoDe({ dias_restantes: dias, doses_restantes: doses }: Pick<Remedio, 'dias_restantes' | 'doses_restantes'>): { numero: number; unidade: string } | null {
  if (dias !== null) return { numero: dias, unidade: dias === 1 ? 'dia' : 'dias' };
  if (doses !== null) return { numero: doses, unidade: doses === 1 ? 'dose' : 'doses' };
  return null;
}

function situacaoDe({ saldo, unidade, baixo, dias_restantes, doses_restantes }: Remedio): string {
  // Saiu mais do que entrou: falta uma entrada, ou o estoque nunca foi contado.
  if (saldo.startsWith('-')) return `Saldo negativo de ${comUnidade(saldo.slice(1), unidade)}. Conte o que tem.`;
  if (/^0(\.0+)?$/.test(saldo)) return 'Acabou';
  // Prazo zero com saldo é sobra menor que o consumo de um dia, ou que uma dose.
  const fim = dias_restantes === 0 ? 'Não chega a mais um dia' : doses_restantes === 0 ? 'Não chega a uma dose' : 'Está acabando';
  const partes = [
    baixo ? fim : '',
    `Saldo de ${comUnidade(saldo, unidade)}`,
    dias_restantes === null && doses_restantes !== null ? 'Só se necessário' : '',
  ];
  return partes.filter(Boolean).join('. ');
}

const estilo = StyleSheet.create({
  vazio: {
    gap: tokens.espaco[2],
  },
  grupos: {
    gap: tokens.espaco[6],
  },
  parados: {
    gap: tokens.espaco[2],
  },
  escolha: {
    gap: tokens.espaco[2],
  },
  achados: {
    minHeight: 280,
  },
  semAchado: {
    gap: tokens.espaco[3],
    paddingTop: tokens.espaco[3],
  },
  linha: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: tokens.espaco[3],
    paddingVertical: tokens.espaco[3],
    borderBottomWidth: 1,
  },
  empilhada: {
    flexWrap: 'wrap',
    justifyContent: 'space-between',
  },
  linhaInteira: {
    flexBasis: '100%',
  },
  compras: {
    minHeight: tokens.medida.alvoToque,
  },
  prazo: {
    minWidth: LARGURA_DO_PRAZO,
    alignItems: 'center',
    paddingVertical: tokens.espaco[2],
    paddingHorizontal: tokens.espaco[1],
    borderRadius: tokens.raio.item,
  },
  semPrazo: {
    paddingHorizontal: 0,
  },
  flexivel: {
    flex: 1,
    minWidth: 0,
  },
});
