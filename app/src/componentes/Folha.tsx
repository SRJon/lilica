import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import {
  AccessibilityInfo,
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  useWindowDimensions,
  View,
} from 'react-native';
import { SafeAreaInsetsContext } from 'react-native-safe-area-context';
import { usarTema } from '../tema/tema';
import { tokens } from '../tema/tokens';
import { Icone } from './Icone';
import { usarFoco } from './foco';
import { Texto } from './Texto';

// Diz ao Seletor que ele já está numa folha: a lista abre no fluxo, sem folha sobre folha.
export const DentroDaFolha = createContext(false);
// Rola a folha até o trecho, para quem abre conteúdo no fluxo dela. Fora de folha, não faz nada.
export const RolarNaFolha = createContext<(trecho: View | null) => void>(() => undefined);

export interface FolhaProps {
  aberta: boolean;
  titulo: string;
  aoFechar: () => void;
  // Depois de aberta: a hora certa de mover o foco para dentro.
  aoAbrir?: () => void;
  // Depois da saída animada, com o foco já devolvido a quem abriu: a hora certa de mover o foco para outro lugar.
  aoSair?: () => void;
  children: ReactNode;
}

const DIALOGO_NATIVO = { role: 'dialog', 'aria-modal': true } as const;

// Sai junto com o conteúdo do Modal, que na web só desmonta no fim da animação.
function Saida({ aoSair }: Pick<FolhaProps, 'aoSair'>) {
  const atual = useRef(aoSair);
  useEffect(() => {
    atual.current = aoSair;
  });
  useEffect(() => () => atual.current?.(), []);
  return null;
}

// Modal do React Native Web: prende o Tab dentro da folha e devolve o foco a quem abriu.
// Esc fecha na web pelo onRequestClose; o botão voltar do Android usa o mesmo caminho.
// Celular: sobe de baixo, em largura total. Computador: centro, com a largura de formulário.
export function Folha({ aberta, titulo, aoFechar, aoAbrir, aoSair, children }: FolhaProps) {
  const { cores } = usarTema();
  const { width } = useWindowDimensions();
  const foco = usarFoco();
  const rolagem = useRef<ScrollView>(null);
  const miolo = useRef<View>(null);
  // Funções estáveis: quem consome o contexto não redesenha a cada letra.
  const rolarAte = useCallback((trecho: View | null) => {
    if (miolo.current) trecho?.measureLayout(miolo.current, (_x, y) => rolagem.current?.scrollTo({ y, animated: false }));
  }, []);
  const barraDoSistema = useContext(SafeAreaInsetsContext)?.bottom ?? 0;
  const [reduzMovimento, setReduzMovimento] = useState(false);

  useEffect(() => {
    let vivo = true;
    void AccessibilityInfo.isReduceMotionEnabled().then((ligado) => {
      if (vivo) setReduzMovimento(ligado);
    });
    return () => {
      vivo = false;
    };
  }, []);

  // O Modal solta o foco da folha de baixo no mesmo ciclo em que avisa que abriu. O efeito
  // roda depois disso, então o foco movido aqui não é puxado de volta.
  const [pronta, setPronta] = useState(false);
  if (!aberta && pronta) setPronta(false);
  const aoAbrirAtual = useRef(aoAbrir);
  useEffect(() => {
    aoAbrirAtual.current = aoAbrir;
  });
  useEffect(() => {
    if (pronta) aoAbrirAtual.current?.();
  }, [pronta]);

  const computador = width >= tokens.medida.quebraComputador;

  return (
    <Modal
      testID="folha"
      visible={aberta}
      transparent
      // Na web, o Modal já é o diálogo. No nativo, o papel fica na folha.
      aria-label={Platform.OS === 'web' ? titulo : undefined}
      animationType={reduzMovimento ? 'none' : 'slide'}
      onRequestClose={aoFechar}
      onShow={() => setPronta(true)}
    >
      <Saida aoSair={aoSair} />
      {/* Altura total: a conta do teclado usa a posição na tela, que só bate na raiz. */}
      <KeyboardAvoidingView
        behavior={Platform.OS === 'web' ? undefined : 'padding'}
        style={[estilo.raiz, computador && estilo.raizComputador]}
      >
        {/* Toque no fundo fecha. É View, e não Pressable, porque o Modal da web daria foco a ele. */}
        <View
          testID="fundo-folha"
          aria-hidden={true}
          importantForAccessibility="no-hide-descendants"
          onStartShouldSetResponder={() => true}
          onResponderRelease={aoFechar}
          style={[StyleSheet.absoluteFill, { backgroundColor: cores.veu }]}
        />
        <View
          {...(Platform.OS === 'web' ? {} : DIALOGO_NATIVO)}
          aria-label={Platform.OS === 'web' ? undefined : titulo}
          style={[
            estilo.folha,
            { backgroundColor: cores.elevada, paddingBottom: tokens.espaco[6] + barraDoSistema },
            computador && estilo.folhaComputador,
          ]}
        >
            <View style={estilo.topo}>
              <View style={estilo.titulo}>
                <Texto papel="titulo">{titulo}</Texto>
              </View>
              <Pressable
                role="button"
                aria-label="Fechar"
                onPress={aoFechar}
                onFocus={foco.onFocus}
                onBlur={foco.onBlur}
                style={[estilo.fechar, foco.contorno]}
              >
                <Icone nome="fechar" />
              </Pressable>
            </View>
            {/* Conteúdo rola quando passa da altura da folha. */}
            <ScrollView
              ref={rolagem}
              keyboardShouldPersistTaps="handled"
              style={[estilo.encolhe, estilo.rolagem]}
              contentContainerStyle={estilo.conteudo}
            >
              <View ref={miolo}>
                <DentroDaFolha.Provider value={true}>
                  <RolarNaFolha.Provider value={rolarAte}>{children}</RolarNaFolha.Provider>
                </DentroDaFolha.Provider>
              </View>
            </ScrollView>
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
}

const estilo = StyleSheet.create({
  raiz: {
    flex: 1,
    justifyContent: 'flex-end',
  },
  raizComputador: {
    justifyContent: 'center',
    alignItems: 'center',
    padding: tokens.medida.margemComputador,
  },
  folha: {
    maxHeight: '88%',
    width: '100%',
    borderTopLeftRadius: tokens.raio.controle,
    borderTopRightRadius: tokens.raio.controle,
    paddingHorizontal: tokens.espaco[4],
    paddingTop: tokens.espaco[4],
  },
  folhaComputador: {
    width: tokens.medida.formulario,
    maxWidth: '100%',
    borderRadius: tokens.raio.controle,
    paddingHorizontal: tokens.espaco[6],
    paddingTop: tokens.espaco[6],
  },
  encolhe: {
    flexShrink: 1,
  },
  // Respiro para o contorno de foco, que a rolagem cortaria na borda.
  rolagem: {
    marginHorizontal: -tokens.espaco[2],
  },
  conteudo: {
    paddingHorizontal: tokens.espaco[2],
    paddingVertical: tokens.espaco[2],
  },
  titulo: {
    flex: 1,
  },
  topo: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: tokens.espaco[2],
    marginBottom: tokens.espaco[3],
  },
  fechar: {
    minWidth: tokens.medida.alvoToque,
    minHeight: tokens.medida.alvoToque,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: tokens.raio.item,
  },
});
