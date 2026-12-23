import { useEffect, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { tentarAgora, type Sessao } from '../api/sessao';
import { usarTema } from '../tema/tema';
import { tokens } from '../tema/tokens';
import { Botao } from './Botao';
import { RegiaoViva } from './RegiaoViva';
import { Texto } from './Texto';

const DITO = {
  rede: { titulo: 'Sem internet', frase: 'O app abre sozinho quando ela voltar. O que você salvou neste aparelho continua guardado.' },
  servidor: { titulo: 'O servidor não respondeu', frase: 'O app tenta de novo sozinho. O que você salvou neste aparelho continua guardado.' },
} as const;

export function AberturaSemResposta({ sessao }: { sessao: Sessao }) {
  const { cores } = usarTema();
  return (
    <View testID="abertura-sem-resposta" style={[estilo.centro, { backgroundColor: cores.fundo }]}>
      <ContaSemResposta sessao={sessao} />
    </View>
  );
}

// Cada tentativa que falha publica outra sessão, e é ela que solta o botão.
export function ContaSemResposta({ sessao }: { sessao: Sessao }) {
  const [tentando, setTentando] = useState(false);
  useEffect(() => setTentando(false), [sessao]);
  const { titulo, frase } = DITO[sessao.motivo ?? 'rede'];
  return (
    <View style={estilo.bloco}>
      <RegiaoViva>
        <Texto papel="titulo" forte>
          {titulo}
        </Texto>
        <Texto papel="base">{frase}</Texto>
      </RegiaoViva>
      <Botao
        tipo="cheio"
        rotulo="Tentar agora"
        ocupado={tentando}
        aoTocar={() => {
          setTentando(true);
          tentarAgora();
        }}
      />
    </View>
  );
}

const estilo = StyleSheet.create({
  centro: {
    flex: 1,
    justifyContent: 'center',
    alignSelf: 'center',
    width: '100%',
    maxWidth: tokens.medida.formulario,
    padding: tokens.espaco[4],
  },
  bloco: { gap: tokens.espaco[4] },
});
