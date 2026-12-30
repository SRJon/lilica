import { useCallback, useContext, useImperativeHandle, useRef, useState, type ReactNode, type Ref } from 'react';
import { KeyboardAvoidingView, Platform, Pressable, ScrollView, StyleSheet, useWindowDimensions, View } from 'react-native';
import { SafeAreaInsetsContext } from 'react-native-safe-area-context';
import { useFocusEffect } from 'expo-router';
import { usarTema } from '../tema/tema';
import { tokens } from '../tema/tokens';
import { focarTrecho, usarFoco } from './foco';
import { Icone } from './Icone';
import { AcimaDaNavegacao, DentroDasAbas } from './Navegacao';
import { usarAlturaDoRodape } from './Recado';
import { Texto } from './Texto';

// Leva a pessoa a um trecho da tela: rola até ele e põe o foco nele.
export interface RolagemDaTela {
  irAte(trecho: View): void;
}

export interface TelaProps {
  titulo: string;
  // Linha curta junto do título: nome da pessoa cuidada, ordem da lista.
  apoio?: string;
  apoioAntes?: boolean;
  // Ação sobre o que o título nomeia. Sem espaço ao lado, desce para baixo dele.
  aoLadoDoTitulo?: ReactNode;
  // Volta à tela de cima, com o nome dela.
  volta?: { rotulo: string; aoTocar: () => void };
  // Ação principal. No celular, fica fixa embaixo. No computador, vai para o topo à direita, ou para o
  // fim do conteúdo quando a tela é um formulário.
  acao?: ReactNode;
  formulario?: boolean;
  rolagem?: Ref<RolagemDaTela>;
  children: ReactNode;
}

// Moldura das telas de dentro do app. A ação ocupa o fluxo: nada fica por cima do conteúdo.
export function Tela({ titulo, apoio, apoioAntes = false, aoLadoDoTitulo, volta, acao, formulario = false, rolagem, children }: TelaProps) {
  const { cores } = usarTema();
  const insets = useContext(SafeAreaInsetsContext);
  const barra = usarBarraDoSistema();
  const { width } = useWindowDimensions();
  const computador = width >= tokens.medida.quebraComputador;
  const dentroDasAbas = useContext(DentroDasAbas);
  // Sem o menu ao lado, a coluna encostada à esquerda deixaria a tela vazia do outro lado.
  const centro = computador && !dentroDasAbas;
  const lugar = lugarDaAcao(Boolean(acao), computador, formulario);

  const { lista, conteudo } = usarRolagem(rolagem);

  return (
    <KeyboardAvoidingView
      style={[estilo.raiz, { backgroundColor: cores.fundo }]}
      behavior={Platform.OS === 'web' ? undefined : 'padding'}
    >
      <ScrollView
        ref={lista}
        style={estilo.rolagem}
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={[
          computador ? estilo.margemComputador : estilo.margemCelular,
          { paddingTop: (insets?.top ?? 0) + tokens.espaco[computador ? 8 : 4] },
          lugar === 'rodape' ? null : { paddingBottom: barra + tokens.espaco[12] },
        ]}
      >
        <View
          ref={conteudo}
          testID="tela-conteudo"
          style={[
            { width: '100%', maxWidth: formulario ? tokens.medida.formulario : tokens.medida.conteudoMaximo },
            centro ? estilo.centro : null,
          ]}
        >
          {volta ? <Volta rotulo={volta.rotulo} aoTocar={volta.aoTocar} /> : null}
          <View style={estilo.topo}>
            <Titulo titulo={titulo} apoio={apoio} apoioAntes={apoioAntes} aoLadoDoTitulo={aoLadoDoTitulo} />
            {lugar === 'topo' ? acao : null}
          </View>
          {children}
          {lugar === 'fim' ? <View style={estilo.acaoNoFim}>{acao}</View> : null}
        </View>
      </ScrollView>
      {lugar === 'rodape' ? <Rodape>{acao}</Rodape> : null}
    </KeyboardAvoidingView>
  );
}

function lugarDaAcao(temAcao: boolean, computador: boolean, formulario: boolean): 'rodape' | 'topo' | 'fim' | null {
  if (!temAcao) return null;
  if (!computador) return 'rodape';
  return formulario ? 'fim' : 'topo';
}

function usarRolagem(rolagem: Ref<RolagemDaTela> | undefined) {
  const lista = useRef<ScrollView>(null);
  const conteudo = useRef<View>(null);
  useImperativeHandle(rolagem, () => ({
    irAte(trecho) {
      if (Platform.OS !== 'web' && conteudo.current) {
        trecho.measureLayout(conteudo.current, (_x, y) => lista.current?.scrollTo({ y }));
      }
      focarTrecho(trecho);
    },
  }));
  return { lista, conteudo };
}

function Titulo({ titulo, apoio, apoioAntes, aoLadoDoTitulo }: Pick<TelaProps, 'titulo' | 'apoio' | 'apoioAntes' | 'aoLadoDoTitulo'>) {
  const linhaDeApoio = apoio ? (
    <Texto papel="menor" cor="texto-2">
      {apoio}
    </Texto>
  ) : null;
  const textos = (
    <View style={estilo.titulo}>
      {apoioAntes ? linhaDeApoio : null}
      <Texto papel="tela" forte>
        {titulo}
      </Texto>
      {apoioAntes ? null : linhaDeApoio}
    </View>
  );
  if (!aoLadoDoTitulo) return textos;
  return (
    <View style={estilo.comLado}>
      {textos}
      {aoLadoDoTitulo}
    </View>
  );
}

function usarBarraDoSistema(): number {
  const embaixo = useContext(SafeAreaInsetsContext)?.bottom ?? 0;
  return useContext(AcimaDaNavegacao) ? 0 : embaixo;
}

function Rodape({ children }: { children: ReactNode }) {
  const { cores } = usarTema();
  const barra = usarBarraDoSistema();
  const [altura, setAltura] = useState(0);
  const [emFoco, setEmFoco] = useState(true);
  // A tela de trás continua montada, e o rodapé dela não pode empurrar o recado da tela atual.
  useFocusEffect(
    useCallback(() => {
      setEmFoco(true);
      return () => setEmFoco(false);
    }, []),
  );
  usarAlturaDoRodape(emFoco ? Math.max(0, altura - barra) : 0);
  return (
    <View
      testID="rodape"
      onLayout={(evento) => setAltura(evento.nativeEvent.layout.height)}
      style={[estilo.rodape, { backgroundColor: cores.fundo, paddingBottom: barra + tokens.espaco[3] }]}
    >
      {children}
    </View>
  );
}

function Volta({ rotulo, aoTocar }: { rotulo: string; aoTocar: () => void }) {
  const foco = usarFoco();
  return (
    <Pressable
      // Botão, e não link: sem href, o react-native-web não responde ao Enter em role="link".
      role="button"
      aria-label={`Voltar para ${rotulo}`}
      onPress={aoTocar}
      onFocus={foco.onFocus}
      onBlur={foco.onBlur}
      style={[estilo.volta, foco.contorno]}
    >
      <Icone nome="anterior" cor="caneta" tamanho={20} />
      <Texto papel="base" cor="caneta" forte>
        {rotulo}
      </Texto>
    </Pressable>
  );
}

const estilo = StyleSheet.create({
  raiz: {
    flex: 1,
  },
  rolagem: {
    flex: 1,
  },
  margemCelular: {
    paddingHorizontal: tokens.medida.margemCelular,
    paddingBottom: tokens.espaco[6],
  },
  margemComputador: {
    paddingHorizontal: tokens.medida.margemComputador,
    paddingBottom: tokens.espaco[12],
  },
  centro: {
    alignSelf: 'center',
  },
  topo: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
    gap: tokens.espaco[4],
    marginBottom: tokens.espaco[4],
  },
  titulo: {
    flexShrink: 1,
  },
  comLado: {
    flex: 1,
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    columnGap: tokens.espaco[4],
    rowGap: tokens.espaco[2],
  },
  acaoNoFim: {
    marginTop: tokens.espaco[6],
  },
  rodape: {
    paddingHorizontal: tokens.medida.margemCelular,
    paddingTop: tokens.espaco[2],
  },
  volta: {
    alignSelf: 'flex-start',
    flexDirection: 'row',
    alignItems: 'center',
    gap: tokens.espaco[1],
    minHeight: tokens.medida.alvoToque,
    borderRadius: tokens.raio.item,
  },
});
