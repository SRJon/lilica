import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native';
import { usarTema } from '../tema/tema';
import { tokens, type NomeCor } from '../tema/tokens';
import { usarFoco } from './foco';
import { Icone, type NomeIcone } from './Icone';

export type TipoBotao = 'cheio' | 'contorno' | 'texto';

export interface BotaoProps {
  rotulo: string;
  // Para botões repetidos numa lista. Contém o rótulo visível, senão o comando de voz não o acha.
  nomeAcessivel?: string;
  aoTocar: () => void;
  tipo?: TipoBotao;
  icone?: NomeIcone;
  // Rótulo e borda sobre fundo colorido, como no Aviso. Não vale para o cheio.
  cor?: NomeCor;
  ocupado?: boolean;
  desabilitado?: boolean;
  testID?: string;
}

// Cheio é a ação principal da tela: 52 px. Contorno e texto ficam no alvo de 48 px.
const ALTURA: Record<TipoBotao, number> = {
  cheio: tokens.medida.alvoCampo,
  contorno: tokens.medida.alvoToque,
  texto: tokens.medida.alvoToque,
};

const COR_DO_ROTULO: Record<TipoBotao, NomeCor> = {
  cheio: 'sobre-caneta',
  contorno: 'texto',
  texto: 'caneta',
};

export function Botao({
  rotulo,
  nomeAcessivel,
  aoTocar,
  tipo = 'contorno',
  icone,
  cor: corPedida,
  ocupado = false,
  desabilitado = false,
  testID,
}: BotaoProps) {
  const { cores } = usarTema();
  const foco = usarFoco();
  const bloqueado = ocupado || desabilitado;
  const corNome = tipo === 'cheio' ? COR_DO_ROTULO.cheio : (corPedida ?? COR_DO_ROTULO[tipo]);
  const cor = cores[corNome];
  const fundo = tipo === 'cheio' ? cores.caneta : 'transparent';
  const borda = tipo === 'texto' ? 'transparent' : tipo === 'cheio' ? cores.caneta : corPedida ? cor : cores.contorno;

  return (
    <Pressable
      testID={testID}
      role="button"
      aria-label={nomeAcessivel ?? rotulo}
      aria-disabled={desabilitado}
      aria-busy={ocupado}
      // Ocupado continua focável: desabilitar o <button> tira o foco de quem usa teclado.
      disabled={desabilitado}
      onPress={() => {
        if (!bloqueado) aoTocar();
      }}
      onFocus={foco.onFocus}
      onBlur={foco.onBlur}
      style={[
        estilo.base,
        {
          minHeight: ALTURA[tipo],
          backgroundColor: fundo,
          borderColor: borda,
          opacity: bloqueado ? 0.5 : 1,
        },
        foco.contorno,
      ]}
    >
      <View style={estilo.conteudo}>
        {ocupado ? <ActivityIndicator color={cor} /> : icone ? <Icone nome={icone} cor={corNome} /> : null}
        <Text style={[estilo.rotulo, { color: cor }]}>{rotulo}</Text>
      </View>
    </Pressable>
  );
}

const estilo = StyleSheet.create({
  base: {
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 2,
    borderRadius: tokens.raio.controle,
    paddingVertical: tokens.espaco[2],
    paddingHorizontal: tokens.espaco[4],
  },
  conteudo: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: tokens.espaco[2],
  },
  rotulo: {
    // Rótulo longo quebra linha em vez de sair do botão.
    flexShrink: 1,
    fontFamily: 'RedditSans_700Bold',
    fontSize: tokens.texto.base.tamanho,
    lineHeight: Math.round(tokens.texto.base.tamanho * tokens.texto.altura.titulo),
    textAlign: 'center',
  },
});
