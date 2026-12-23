import { useContext, type ReactNode } from 'react';
import { KeyboardAvoidingView, Platform, ScrollView, StyleSheet, View } from 'react-native';
import { SafeAreaInsetsContext } from 'react-native-safe-area-context';
import { usarTema } from '../tema/tema';
import { tokens } from '../tema/tokens';
import { Texto } from './Texto';

// Largura da coluna no computador, como no desenho de acesso.
const COLUNA_MAXIMA = 440;

export interface MolduraDeAcessoProps {
  titulo: string;
  children: ReactNode;
}

// Moldura das telas de fora da navegação: entrar, convite e termo.
export function MolduraDeAcesso({ titulo, children }: MolduraDeAcessoProps) {
  const { cores } = usarTema();
  const insets = useContext(SafeAreaInsetsContext);
  return (
    <KeyboardAvoidingView
      style={[estilo.raiz, { backgroundColor: cores.fundo }]}
      behavior={Platform.OS === 'web' ? undefined : 'padding'}
    >
      <ScrollView
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={[
          estilo.rolagem,
          { paddingTop: (insets?.top ?? 0) + tokens.espaco[8], paddingBottom: (insets?.bottom ?? 0) + tokens.espaco[12] },
        ]}
      >
        <View style={estilo.coluna}>
          <View style={estilo.marca}>
            <View style={[estilo.pilula, { borderColor: cores.caneta }]}>
              <View style={[estilo.metade, { backgroundColor: cores.caneta }]} />
            </View>
            <View style={estilo.textoDaMarca}>
              <Texto papel="dado" forte>
                Lilica
              </Texto>
              <Texto papel="menor" cor="texto-2">
                cuidado com idoso
              </Texto>
            </View>
          </View>
          <Texto papel="tela" forte>
            {titulo}
          </Texto>
          {children}
        </View>
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

const estilo = StyleSheet.create({
  raiz: {
    flex: 1,
  },
  rolagem: {
    flexGrow: 1,
    paddingHorizontal: tokens.espaco[4],
  },
  coluna: {
    width: '100%',
    maxWidth: COLUNA_MAXIMA,
    alignSelf: 'center',
    gap: tokens.espaco[6],
  },
  marca: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: tokens.espaco[3],
    marginBottom: tokens.espaco[2],
  },
  pilula: {
    width: 44,
    height: 24,
    borderRadius: 12,
    borderWidth: 3,
    overflow: 'hidden',
  },
  metade: {
    position: 'absolute',
    left: 0,
    top: 0,
    bottom: 0,
    width: '50%',
  },
  textoDaMarca: {
    flexShrink: 1,
  },
});
